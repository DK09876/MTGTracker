/**
 * Real games in Forge: up to four of the owner's decks played against each
 * other by Forge's AI, with Forge's full rules engine, in the background.
 *
 * Forge (https://github.com/Card-Forge/forge, GPL-3.0) is a separate program
 * this app runs, never a library it links: the app writes the decks as
 * Forge .dck files, starts `java -jar forge-gui-desktop-…-jar-with-dependencies.jar
 * sim -f commander`, and reads the log it prints (lib/forge-log.ts).
 *
 * Where it looks: MTG_FORGE_DIR (else data/forge under the app) for the
 * unpacked Forge release, and MTG_JAVA (else Homebrew's openjdk, else
 * `java`) for Java 17 or newer. Without them the tab says how to set it up.
 *
 * Forge seats the decks in the order given and its first player is not
 * random enough (one test pod sat the same deck first 16 games in 20), so a
 * run is split into one batch per deck with the order rotated.
 *
 *   forge_runs  one row per run: the decks, how many games, and what came back
 *
 * Server only. One run at a time across the server: Forge takes a few GB.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { cardsInList, database, getList } from './db';
import { forgeStats, parseForgeLog, type ForgeDeckInfo, type ForgeGame } from './forge-log';
import type { ScryfallCard } from './scryfall';

export interface ForgeStatus { ready: boolean; why?: string; java?: string; jar?: string }

const home = () => process.env.MTG_FORGE_DIR || join(process.cwd(), 'data', 'forge');
const JAVAS = () => [process.env.MTG_JAVA, '/opt/homebrew/opt/openjdk@21/bin/java', '/opt/homebrew/opt/openjdk@17/bin/java', '/usr/lib/jvm/default-java/bin/java', 'java'].filter((x): x is string => !!x);

let cachedJava: { at: number; java: string | null } | null = null;
function findJava(): string | null {
  if (cachedJava && Date.now() - cachedJava.at < 60_000) return cachedJava.java;
  let found: string | null = null;
  for (const j of JAVAS()) {
    if (j !== 'java' && !existsSync(j)) continue;
    const r = spawnSync(j, ['-version'], { encoding: 'utf8', timeout: 8000 });
    const v = /version "(\d+)/.exec(`${r.stderr}${r.stdout}`);
    if (r.status === 0 && v && Number(v[1]) >= 17) { found = j; break; }
  }
  cachedJava = { at: Date.now(), java: found };
  return found;
}

export function forgeStatus(): ForgeStatus {
  const dir = home();
  if (!existsSync(dir)) return { ready: false, why: `Forge isn’t on this server yet. Unpack a Forge release into ${dir} (or set MTG_FORGE_DIR).` };
  const jar = readdirSync(dir).find((f) => /^forge-gui-desktop-.*-jar-with-dependencies\.jar$/.test(f));
  if (!jar) return { ready: false, why: `No forge-gui-desktop jar in ${dir}.` };
  const java = findJava();
  if (!java) return { ready: false, why: 'Forge needs Java 17 or newer. Install it (for example `brew install openjdk@21`) or set MTG_JAVA.' };
  return { ready: true, java, jar: join(dir, jar) };
}

// --- the decks -----------------------------------------------------------------------------

/** The name Forge knows a card by: the front face, except split cards ("Fire // Ice"). */
const forgeName = (c: ScryfallCard) => (c.layout === 'split' ? c.name : c.name.split(' // ')[0]);

export interface PodDeck { id: string; name: string; commander: string | null; key: string }

function deckFile(key: string, listId: string): { text: string; info: ForgeDeckInfo } {
  const list = database().get('SELECT commanderId FROM lists WHERE id = ?', [listId]) as { commanderId: string | null } | null;
  const main = cardsInList(listId).filter((c) => c.board === 'main');
  const cmdRow = list?.commanderId ? database().get('SELECT data FROM cards WHERE id = ?', [list.commanderId]) as { data: string } | null : null;
  const commander = cmdRow ? JSON.parse(cmdRow.data) as ScryfallCard : null;
  const partners = main.filter((c) => c.slot === 'partner');
  const rest = main.filter((c) => c.slot !== 'partner');
  const types: Record<string, string> = {};
  for (const c of [...main.map((x) => x.card), ...(commander ? [commander] : [])]) types[forgeName(c)] = (c.type_line ?? c.card_faces?.[0]?.type_line ?? '').split('//')[0].trim();
  const text = [
    '[metadata]', `Name=${key}`,
    '[Commander]', ...(commander ? [`1 ${forgeName(commander)}`] : []), ...partners.map((c) => `1 ${forgeName(c.card)}`),
    '[Main]', ...rest.map((c) => `${c.quantity} ${forgeName(c.card)}`),
  ].join('\n');
  return { text, info: { key, commander: commander ? forgeName(commander) : '', types } };
}

// --- storing runs ------------------------------------------------------------------------------

let ready = false;
function db() {
  const d = database();
  if (!ready) {
    d.run(`CREATE TABLE IF NOT EXISTS forge_runs (
      id TEXT PRIMARY KEY, listId TEXT NOT NULL, profileId TEXT, at TEXT NOT NULL, status TEXT NOT NULL,
      games INTEGER NOT NULL, decks TEXT NOT NULL, result TEXT, error TEXT)`);
    d.run('CREATE INDEX IF NOT EXISTS idx_forge_runs_list ON forge_runs (listId, at)');
    ready = true;
  }
  return d;
}

export interface ForgeRunSummary {
  id: string; at: string; status: 'running' | 'done' | 'failed'; games: number; decks: PodDeck[]; error: string | null;
  /** Games played, in order: who went first, who won, rounds, knockouts. */
  played?: Array<Pick<ForgeGame, 'first' | 'winner' | 'rounds' | 'ms' | 'draw' | 'ko'>>;
  stats?: ReturnType<typeof forgeStats>;
}

interface Stored { games: ForgeGame[]; stats: ReturnType<typeof forgeStats> }

function rowToRun(r: { id: string; at: string; status: string; games: number; decks: string; result: string | null; error: string | null }, full: boolean): ForgeRunSummary {
  const res = r.result ? JSON.parse(r.result) as Stored : null;
  return {
    id: r.id, at: r.at, status: r.status as ForgeRunSummary['status'], games: r.games, decks: JSON.parse(r.decks), error: r.error,
    ...(res && full ? { played: res.games.map((g) => ({ first: g.first, winner: g.winner, rounds: g.rounds, ms: g.ms, draw: g.draw, ko: g.ko })), stats: res.stats } : {}),
  };
}

export function forgeRuns(listId: string): ForgeRunSummary[] {
  return (db().all('SELECT id, at, status, games, decks, NULL AS result, error FROM forge_runs WHERE listId = ? ORDER BY at DESC LIMIT 12', [listId]) as Array<Parameters<typeof rowToRun>[0]>).map((r) => rowToRun(r, false));
}
export function forgeRun(listId: string, id: string): ForgeRunSummary | null {
  const r = db().get('SELECT * FROM forge_runs WHERE listId = ? AND id = ?', [listId, id]) as Parameters<typeof rowToRun>[0] | null;
  return r ? rowToRun(r, true) : null;
}
export function forgeGame(listId: string, id: string, n: number): ForgeGame | null {
  const r = db().get('SELECT result FROM forge_runs WHERE listId = ? AND id = ?', [listId, id]) as { result: string | null } | null;
  return r?.result ? (JSON.parse(r.result) as Stored).games[n] ?? null : null;
}

// --- running -------------------------------------------------------------------------------------

const busy = ((globalThis as { __mtgForge?: { on: boolean } }).__mtgForge ??= { on: false });
export const forgeBusy = () => busy.on;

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

/** Play a pod in the background: one batch per seat order, each a Forge process. Answers the run's id. */
export async function runPod(listId: string, profile: string | null, decks: PodDeck[], games: number, progress: (detail: string, done?: number, total?: number) => void): Promise<string> {
  const status = forgeStatus();
  if (!status.ready) throw new Error(status.why ?? 'Forge isn’t set up.');
  if (busy.on) throw new Error('Forge is already playing a pod. Try again when it finishes.');
  busy.on = true;
  const id = randomUUID();
  const dir = join(home(), '..', 'forge-runs', id);
  db().run('INSERT INTO forge_runs (id, listId, profileId, at, status, games, decks) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, listId, profile, new Date().toISOString(), 'running', games, JSON.stringify(decks)]);
  try {
    mkdirSync(dir, { recursive: true });
    const infos = decks.map((d) => {
      const f = deckFile(d.key, d.id);
      writeFileSync(join(dir, `${d.key}.dck`), f.text);
      return f.info;
    });
    // One batch per seat order, so each deck sits first in turn.
    const batches = decks.length > 1 ? decks.length : 1;
    const per = Math.ceil(games / batches);
    let done = 0;
    const all: ForgeGame[] = [];
    progress(`Starting Forge`, 0, games);
    for (let b = 0; b < batches && done < games; b++) {
      const n = Math.min(per, games - done);
      const order = [...decks.slice(b), ...decks.slice(0, b)].map((d) => `${d.key}.dck`);
      const text = await runForge(status, dir, order, n, (k) => progress(`Game ${done + k} of ${games}`, done + k, games));
      const parsed = parseForgeLog(text, infos);
      all.push(...parsed);
      done += n;
    }
    const result: Stored = { games: all, stats: forgeStats(all, decks.map((d) => d.key)) };
    db().run('UPDATE forge_runs SET status = ?, result = ? WHERE id = ?', ['done', JSON.stringify(result), id]);
    return id;
  } catch (e) {
    db().run('UPDATE forge_runs SET status = ?, error = ? WHERE id = ?', ['failed', e instanceof Error ? e.message : String(e), id]);
    throw e;
  } finally {
    busy.on = false;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* left for the next clean-up */ }
  }
}

function runForge(status: ForgeStatus, dir: string, files: string[], games: number, onGame: (k: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ['-Xmx4096m', '-Dio.netty.tryReflectionSetAccessible=true', '-Dfile.encoding=UTF-8', '-Djava.awt.headless=true', '-jar', status.jar!,
      'sim', '-D', dir, '-d', ...files, '-f', 'commander', '-n', String(games), '-c', '240'];
    const child = spawn(status.java!, args, { cwd: home(), stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: string[] = [];
    let finished = 0;
    let tail = '';
    const limit = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Forge took too long and was stopped.')); }, (games * 90 + 90) * 1000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      chunks.push(d);
      const lines = (tail + d).split('\n');
      tail = lines.pop() ?? '';
      for (const l of lines) if (l.startsWith('Game Result:')) onGame(++finished);
    });
    child.stderr.on('data', () => { /* Forge's warnings; the log is on stdout */ });
    child.on('error', (e) => { clearTimeout(limit); reject(e); });
    child.on('close', (code) => {
      clearTimeout(limit);
      if (!finished && code !== 0) reject(new Error(`Forge stopped (exit ${code}) before finishing a game.`));
      else resolve(chunks.join(''));
    });
  });
}
