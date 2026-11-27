/**
 * Real games in Forge: up to four of the owner's decks played against each
 * other by Forge's AI, with Forge's full rules engine, in the background.
 *
 * Forge (https://github.com/Card-Forge/forge, GPL-3.0) is a separate program
 * the app runs, never a library it links: the app writes the decks as Forge
 * .dck files, Forge plays them (`sim -f commander`), and the app reads the
 * log it prints (lib/forge-log.ts, lib/forge-run.ts).
 *
 * Where it plays, in order:
 *   - here, when Forge and Java are on this server (a Mac, or a Pi set up for
 *     it: lib/forge-run.ts);
 *   - else on a runner: a computer the owner keeps on (their MacBook) running
 *     scripts/forge-runner.mts, which asks this server for tables over the
 *     tailnet, plays them, and sends back the games. It says hello every 30
 *     seconds; one seen in the last 90 counts as online. MTG_FORGE_TOKEN must
 *     be the same on both.
 *
 *   forge_runs     one row per table: the decks (with their .dck text for a
 *                  runner), the status, the games that came back
 *   forge_runners  each runner: its name and when it was last seen
 *
 * Server only. One table at a time: Forge takes a few GB.
 */

import { randomUUID, timingSafeEqual } from 'node:crypto';

import { cardById } from './cards';
import { cardsInList, database, getList } from './db';
import { forgeStats, type ForgeDeckInfo, type ForgeGame } from './forge-log';
import { localForge, playTable, type TableDeck } from './forge-run';
import type { ScryfallCard } from './scryfall';

export interface ForgeStatus {
  ready: boolean;
  /** Where the games are played: on this server, or on a runner. */
  where?: 'here' | 'runner';
  runner?: { name: string; seen: string } | null;
  why?: string;
}

const ONLINE_MS = 90_000;

// --- storing runs and runners -----------------------------------------------------------------

let ready = false;
function db() {
  const d = database();
  if (!ready) {
    d.run(`CREATE TABLE IF NOT EXISTS forge_runs (
      id TEXT PRIMARY KEY, listId TEXT NOT NULL, profileId TEXT, at TEXT NOT NULL, status TEXT NOT NULL,
      games INTEGER NOT NULL, decks TEXT NOT NULL, result TEXT, error TEXT)`);
    d.run('CREATE INDEX IF NOT EXISTS idx_forge_runs_list ON forge_runs (listId, at)');
    // For a runner: the table to play, who took it and how far it has got.
    for (const col of ['tableDecks TEXT', 'runner TEXT', 'claimedAt TEXT', 'done INTEGER']) {
      try { d.run(`ALTER TABLE forge_runs ADD COLUMN ${col}`); } catch { /* already there */ }
    }
    d.run('CREATE TABLE IF NOT EXISTS forge_runners (name TEXT PRIMARY KEY, seenAt TEXT NOT NULL, info TEXT NOT NULL DEFAULT \'{}\')');
    ready = true;
  }
  return d;
}

/** The runner seen most recently, if it was in the last 90 seconds. */
function onlineRunner(): { name: string; seen: string } | null {
  const r = db().get('SELECT name, seenAt FROM forge_runners ORDER BY seenAt DESC LIMIT 1') as { name: string; seenAt: string } | null;
  return r && Date.now() - new Date(r.seenAt).getTime() < ONLINE_MS ? { name: r.name, seen: r.seenAt } : null;
}

export function forgeStatus(): ForgeStatus {
  const here = localForge();
  if (here.ready) return { ready: true, where: 'here', runner: null };
  const runner = onlineRunner();
  if (runner) return { ready: true, where: 'runner', runner };
  const seen = db().get('SELECT name, seenAt FROM forge_runners ORDER BY seenAt DESC LIMIT 1') as { name: string; seenAt: string } | null;
  return {
    ready: false, runner: null,
    why: seen
      ? `Forge plays on ${seen.name}, which was last seen ${new Date(seen.seenAt).toLocaleString()}. Start the runner on it again (README, Real games in Forge).`
      : 'Forge plays on a computer you keep on, such as your Mac: start the runner there (README, Real games in Forge). Forge can also be installed on this server.',
  };
}

// --- the decks -----------------------------------------------------------------------------

/** The name Forge knows a card by: the front face, except split cards ("Fire // Ice"). */
const forgeName = (c: ScryfallCard) => (c.layout === 'split' ? c.name : c.name.split(' // ')[0]);

export interface PodDeck { id: string; name: string; commander: string | null; key: string }

async function tableDeck(key: string, listId: string): Promise<TableDeck> {
  const list = database().get('SELECT commanderId FROM lists WHERE id = ?', [listId]) as { commanderId: string | null } | null;
  const main = cardsInList(listId).filter((c) => c.board === 'main');
  const commander = list?.commanderId ? await cardById(list.commanderId) : null;
  const partners = main.filter((c) => c.slot === 'partner');
  const rest = main.filter((c) => c.slot !== 'partner');
  const types: Record<string, string> = {};
  for (const c of [...main.map((x) => x.card), ...(commander ? [commander] : [])]) types[forgeName(c)] = (c.type_line ?? c.card_faces?.[0]?.type_line ?? '').split('//')[0].trim();
  const dck = [
    '[metadata]', `Name=${key}`,
    '[Commander]', ...(commander ? [`1 ${forgeName(commander)}`] : []), ...partners.map((c) => `1 ${forgeName(c.card)}`),
    '[Main]', ...rest.map((c) => `${c.quantity} ${forgeName(c.card)}`),
  ].join('\n');
  const info: ForgeDeckInfo = { key, commander: commander ? forgeName(commander) : '', types };
  return { key, dck, info };
}

export interface ForgeRunSummary {
  id: string; at: string; status: 'queued' | 'running' | 'done' | 'failed'; games: number; decks: PodDeck[]; error: string | null;
  /** Games played, in order: who went first, who won, rounds, knockouts. */
  played?: Array<Pick<ForgeGame, 'first' | 'winner' | 'rounds' | 'ms' | 'draw' | 'ko'>>;
  stats?: ReturnType<typeof forgeStats>;
}

interface Stored { games: ForgeGame[]; stats: ReturnType<typeof forgeStats> }
type Row = { id: string; at: string; status: string; games: number; decks: string; result: string | null; error: string | null };

function rowToRun(r: Row, full: boolean): ForgeRunSummary {
  const res = r.result ? JSON.parse(r.result) as Stored : null;
  return {
    id: r.id, at: r.at, status: r.status as ForgeRunSummary['status'], games: r.games, decks: JSON.parse(r.decks), error: r.error,
    ...(res && full ? { played: res.games.map((g) => ({ first: g.first, winner: g.winner, rounds: g.rounds, ms: g.ms, draw: g.draw, ko: g.ko })), stats: res.stats } : {}),
  };
}

export function forgeRuns(listId: string): ForgeRunSummary[] {
  return (db().all('SELECT id, at, status, games, decks, NULL AS result, error FROM forge_runs WHERE listId = ? ORDER BY at DESC LIMIT 12', [listId]) as Row[]).map((r) => rowToRun(r, false));
}
export function forgeRun(listId: string, id: string): ForgeRunSummary | null {
  const r = db().get('SELECT id, at, status, games, decks, result, error FROM forge_runs WHERE listId = ? AND id = ?', [listId, id]) as Row | null;
  return r ? rowToRun(r, true) : null;
}
export function forgeGame(listId: string, id: string, n: number): ForgeGame | null {
  const r = db().get('SELECT result FROM forge_runs WHERE listId = ? AND id = ?', [listId, id]) as { result: string | null } | null;
  return r?.result ? (JSON.parse(r.result) as Stored).games[n] ?? null : null;
}

// --- running -------------------------------------------------------------------------------------

const busy = ((globalThis as { __mtgForge?: { on: boolean } }).__mtgForge ??= { on: false });
/** A table is being played here, or one is waiting for or being played by a runner. */
export const forgeBusy = () => busy.on || !!db().get("SELECT 1 FROM forge_runs WHERE status IN ('queued', 'running') AND at > ?", [new Date(Date.now() - 6 * 3600_000).toISOString()]);

/** The decks for a pod: this one first, then up to three more of the owner's. Null if one isn't theirs. */
export function podDecks(listId: string, others: string[], profile: string): PodDeck[] | null {
  const ids = [listId, ...others.filter((x) => x !== listId)].slice(0, 4);
  const out: PodDeck[] = [];
  for (const [i, id] of ids.entries()) {
    const l = getList(id, profile);
    if (!l || l.kind !== 'deck') return null;
    out.push({ id, name: l.name, commander: l.commander?.name ?? null, key: `D${i}` });
  }
  return out;
}

const finish = (id: string, games: ForgeGame[], decks: PodDeck[]) => {
  const result: Stored = { games, stats: forgeStats(games, decks.map((d) => d.key)) };
  db().run('UPDATE forge_runs SET status = ?, result = ?, done = ? WHERE id = ?', ['done', JSON.stringify(result), games.length, id]);
};

/**
 * Play a table in the background: here when Forge is on this server, else by
 * handing it to a runner and waiting for its games. Answers the run's id.
 */
export async function runPod(listId: string, profile: string | null, decks: PodDeck[], games: number, progress: (detail: string, done?: number, total?: number) => void): Promise<string> {
  const status = forgeStatus();
  if (!status.ready) throw new Error(status.why ?? 'Forge isn’t set up.');
  const id = randomUUID();
  const table = await Promise.all(decks.map((d) => tableDeck(d.key, d.id)));
  const where = status.where === 'here' ? 'running' : 'queued';
  db().run('INSERT INTO forge_runs (id, listId, profileId, at, status, games, decks, tableDecks, done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
    [id, listId, profile, new Date().toISOString(), where, games, JSON.stringify(decks), status.where === 'runner' ? JSON.stringify(table) : null]);
  if (status.where === 'here') {
    if (busy.on) { db().run('UPDATE forge_runs SET status = ?, error = ? WHERE id = ?', ['failed', 'Forge was busy.', id]); throw new Error('Forge is already playing a table. Try again when it finishes.'); }
    busy.on = true;
    try {
      progress('Starting Forge', 0, games);
      finish(id, await playTable(table, games, (done, total) => progress(`Game ${done} of ${total}`, done, total)), decks);
      return id;
    } catch (e) {
      db().run('UPDATE forge_runs SET status = ?, error = ? WHERE id = ?', ['failed', e instanceof Error ? e.message : String(e), id]);
      throw e;
    } finally { busy.on = false; }
  }
  // A runner plays it: wait for it to be picked up, then for the games.
  progress(`Waiting for ${status.runner?.name ?? 'the runner'}`, 0, games);
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const row = db().get('SELECT status, done, runner, error FROM forge_runs WHERE id = ?', [id]) as { status: string; done: number | null; runner: string | null; error: string | null } | null;
    if (!row) throw new Error('The run is gone.');
    if (row.status === 'done') return id;
    if (row.status === 'failed') throw new Error(row.error ?? 'The runner couldn’t play it.');
    if (row.status === 'queued' && Date.now() - started > 5 * 60_000) {
      db().run("UPDATE forge_runs SET status = 'failed', error = ? WHERE id = ?", ['No runner picked it up in five minutes.', id]);
      throw new Error('No runner picked it up in five minutes. Is it still running on your computer?');
    }
    if (Date.now() - started > (games * 120 + 600) * 1000) {
      db().run("UPDATE forge_runs SET status = 'failed', error = ? WHERE id = ?", ['The runner took too long.', id]);
      throw new Error('The runner took too long.');
    }
    if (row.status === 'running') progress(`${row.runner ?? 'The runner'}: game ${row.done ?? 0} of ${games}`, row.done ?? 0, games);
  }
}

// --- the runner's side -----------------------------------------------------------------------------

/** Whether a request carries the runner token. Runners are off when MTG_FORGE_TOKEN isn't set. */
export function runnerAllowed(header: string | null): boolean {
  const token = process.env.MTG_FORGE_TOKEN;
  const given = header?.replace(/^Bearer\s+/i, '') ?? '';
  if (!token || !given) return false;
  const a = Buffer.from(token), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function runnerHello(name: string, info: unknown): void {
  db().run('INSERT INTO forge_runners (name, seenAt, info) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET seenAt = excluded.seenAt, info = excluded.info',
    [name.slice(0, 60), new Date().toISOString(), JSON.stringify(info ?? {}).slice(0, 2000)]);
}

/** The oldest waiting table, now this runner's. Null when nothing waits. */
export function runnerClaim(name: string): { id: string; games: number; decks: TableDeck[] } | null {
  runnerHello(name, {});
  const r = db().get("SELECT id, games, tableDecks FROM forge_runs WHERE status = 'queued' ORDER BY at LIMIT 1") as { id: string; games: number; tableDecks: string | null } | null;
  if (!r?.tableDecks) return null;
  const took = db().run("UPDATE forge_runs SET status = 'running', runner = ?, claimedAt = ? WHERE id = ? AND status = 'queued'", [name.slice(0, 60), new Date().toISOString(), r.id]) as { changes?: number } | undefined;
  if (took && took.changes === 0) return null;
  return { id: r.id, games: r.games, decks: JSON.parse(r.tableDecks) as TableDeck[] };
}

export function runnerProgress(id: string, done: number): void {
  db().run("UPDATE forge_runs SET done = ? WHERE id = ? AND status = 'running'", [Math.max(0, Math.trunc(done)), id]);
}

/** The runner's games for a table, or its error. False when the table isn't one it holds. */
export function runnerResult(id: string, games: unknown, error?: string): boolean {
  const r = db().get("SELECT decks FROM forge_runs WHERE id = ? AND status = 'running'", [id]) as { decks: string } | null;
  if (!r) return false;
  if (error || !Array.isArray(games)) { db().run("UPDATE forge_runs SET status = 'failed', error = ? WHERE id = ?", [String(error ?? 'No games came back.').slice(0, 300), id]); return true; }
  finish(id, games as ForgeGame[], JSON.parse(r.decks) as PodDeck[]);
  return true;
}
