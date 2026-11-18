/**
 * The ✦ helper on the Playtest tab: Claude reads the deck, its Plan and the
 * last run, and suggests what is worth testing for this deck - goals, how
 * the autopilot should play, the keep rule, the pretend table - each with a
 * one-line reason. Nothing is used until the owner accepts it. Rethink asks
 * again with the owner's reason on that line; Not for me is remembered for
 * the deck and never suggested again; Send reruns with all of it. The same
 * loop as the Plan helper and Upgrades.
 *
 *   deck_playtest_helps  one row per run: what it was sent and what came back
 *   deck_playtest_marks  per deck: each suggestion's state and reason, and the
 *                        owner's Not-for-me list
 *
 * Server only.
 */

import { randomUUID } from 'node:crypto';

import { type JsonModel } from './ai';
import { estimateCost } from './ai-estimate';
import { cardsInList, database, type List } from './db';
import { deckContext } from './deck-context';
import { playtestFor, savePlaytest } from './deck-plan';
import { cleanGoldfishSettings, PILOTS, type GoldfishSettings } from './goldfish';
import { planFacts } from './plan-facts';
import { cleanKeep } from './keep';
import { cleanGoal, describeGoal, MAX_GOALS, startingGoals, type Cond, type Goal } from './playtest-goals';
import { cardTags, planFactsFor } from './playtest-server';
import { cleanTrack, describeTrack, TRACKS, trackKey, type Track } from './playtest-track';
import { PROMPT_VERSIONS } from './prompt-versions';

export const PLAYTEST_HELP_MODEL = 'claude-opus-5-5';
export const PLAYTEST_HELP_STEP = 'playtest suggestions';

let ready = false;
function db() {
  const d = database();
  if (!ready) {
    d.run(`CREATE TABLE IF NOT EXISTS deck_playtest_helps (
      id TEXT PRIMARY KEY, listId TEXT NOT NULL, profileId TEXT, at TEXT NOT NULL, model TEXT, promptVersion TEXT, input TEXT NOT NULL, output TEXT NOT NULL)`);
    d.run('CREATE INDEX IF NOT EXISTS idx_playtest_helps_list ON deck_playtest_helps (listId, at)');
    d.run(`CREATE TABLE IF NOT EXISTS deck_playtest_marks (listId TEXT PRIMARY KEY, marks TEXT NOT NULL, updatedAt TEXT NOT NULL)`);
    ready = true;
  }
  return d;
}

// --- what a suggestion is ---------------------------------------------------------------

export type Suggestion =
  | { key: string; type: 'goal'; goal: Goal; why: string }
  | { key: string; type: 'pilot'; pilot: string; hold: { mana: number; from: number } | null; why: string }
  | { key: string; type: 'keep'; keep: GoldfishSettings['keep']; why: string }
  | { key: string; type: 'table'; table: GoldfishSettings['table']; why: string }
  | { key: string; type: 'track'; track: Track; why: string };

export type MarkState = 'accepted' | 'skipped' | 'rethink' | 'no';
export interface Marks {
  /** The run the marks are for. */
  runId: string | null;
  items: Record<string, { state: MarkState; reason?: string }>;
  /** Suggestions the owner said Not for me to, with why: never again on this deck. */
  notForMe: Array<{ text: string; reason?: string }>;
}

export interface HelpView {
  run: { id: string; at: string; read: string; suggestions: Array<Suggestion & { text: string; state: MarkState | 'open'; reason?: string }> } | null;
  notForMe: Marks['notForMe'];
  cost: { usd: number; measured: boolean };
}

const marksOf = (listId: string): Marks => {
  const r = db().get('SELECT marks FROM deck_playtest_marks WHERE listId = ?', [listId]) as { marks: string } | null;
  return r ? JSON.parse(r.marks) as Marks : { runId: null, items: {}, notForMe: [] };
};
const saveMarks = (listId: string, m: Marks) => db().run(
  `INSERT INTO deck_playtest_marks (listId, marks, updatedAt) VALUES (?, ?, ?) ON CONFLICT(listId) DO UPDATE SET marks = excluded.marks, updatedAt = excluded.updatedAt`,
  [listId, JSON.stringify(m), new Date().toISOString()],
);

interface Run { id: string; at: string; output: { read: string; suggestions: Suggestion[] } }
function latestRun(listId: string): Run | null {
  const r = db().get('SELECT id, at, output FROM deck_playtest_helps WHERE listId = ? ORDER BY at DESC LIMIT 1', [listId]) as { id: string; at: string; output: string } | null;
  return r ? { id: r.id, at: r.at, output: JSON.parse(r.output) } : null;
}

/** A suggestion as the owner reads it. */
export function suggestionText(s: Suggestion, commander: string | null): string {
  switch (s.type) {
    case 'goal': return `Goal: ${describeGoal(s.goal, commander)}${s.goal.weight === 'nice' ? ' (nice to have)' : s.goal.weight === 'fail' ? ' (counts against a good start)' : ''}`;
    case 'pilot': return `How it plays: ${PILOTS.find((p) => p.id === s.pilot)?.label ?? s.pilot}${s.hold ? `, keeping ${s.hold.mana} mana open from turn ${s.hold.from}` : ''}`;
    case 'keep': return `Keep: ${s.keep.lands[0]}–${s.keep.lands[1]} lands${s.keep.needs.map((n) => ` + ${n.atLeast} ${n.tag}`).join('')}`;
    case 'table': return `The table: ${Math.round(s.table.removal * 100)}% removal a turn, ${Math.round(s.table.counter * 100)}% counters on big spells${s.table.wipe ? `, a wipe on turn ${s.table.wipe}` : ''}`;
    case 'track': return `Watch: ${describeTrack(s.track)}`;
  }
}

export function helpView(list: Pick<List, 'id' | 'commander'>): HelpView {
  const run = latestRun(list.id);
  const marks = marksOf(list.id);
  const commander = list.commander?.name ?? null;
  return {
    run: run ? {
      id: run.id, at: run.at, read: run.output.read,
      suggestions: run.output.suggestions.map((s) => {
        const m = marks.runId === run.id ? marks.items[s.key] : undefined;
        return { ...s, text: suggestionText(s, commander), state: m?.state ?? 'open', ...(m?.reason ? { reason: m.reason } : {}) };
      }),
    } : null,
    notForMe: marks.notForMe,
    cost: estimateCost(list.id, PLAYTEST_HELP_STEP),
  };
}

// --- asking ------------------------------------------------------------------------------

export const PLAYTEST_HELP_SYSTEM = `You help a Magic: The Gathering Commander player decide what to playtest. The app plays their deck thousands of times on autopilot (a land a turn, then what it can pay for, in an order the owner sets) and checks goals each game. You suggest what is worth checking for THIS deck, and how the autopilot should play it. You never run anything and never give numbers of your own: the app measures.

What the autopilot can do: play lands; cast spells it can pay for; ramp and mana rocks make mana; draw spells draw; draw engines draw each turn; tutors fetch a card a goal is missing; rituals and Treasures make mana. Everything else is cast for its cost and does nothing more (no combat, no combos going off, no targets). A pretend table can remove the best permanent, counter big spells, and wipe the board on a turn.

A goal is met by a turn. Conditions:
- {"kind":"commander"}: the commander cast
- {"kind":"mana","amount":N}: N mana available in a main phase
- {"kind":"lands","atLeast":N}
- {"kind":"cards","tag":"<a tag from the list>","atLeast":N,"zone":"hand"|"cast"|"battlefield"} or {"kind":"cards","names":["<exact card names from the deck>"],"atLeast":N,"zone":...}. "hand" means drawn by then.
- {"kind":"spells","atLeast":N}: N spells cast in one turn
- {"kind":"nothing"}: a turn with nothing cast (only for weight "fail", with "from")
Goal fields: conds (1-3), join "all"|"any", sameTurn (true only when the conditions must hold on one turn), by (turn 2-10), from (fail only), weight "must" (part of a good start) | "nice" (reported on its own) | "fail" (spoils a good start when it happens).

How it plays: pilot one of ${PILOTS.map((p) => `"${p.id}" (${p.what})`).join('; ')}. For "hold" give holdMana and holdFrom.
Keep rule: lands [low, high] in the opening seven, and needs [{tag, atLeast}] from the tag list.
The table: removal 0-0.6 (chance each turn), counter 0-0.6 (spells of 4+ mana), wipe (a turn number or null). Suggest it only when the deck's plan depends on surviving interaction (a commander it leans on, a fragile engine).
Numbers to watch beside the goals (the page shows only the ones pinned): ${TRACKS.map((t) => `"${t.kind}"${t.turn ? ' (with a turn)' : ''}: ${t.what}`).join('; ')}. Suggest one only when it tells this deck's owner something their goals don't.

Rules:
- Read the deck's cards and its plan. Goals must fit how THIS deck wins: its commander, key cards, engines, packages, combos. Never invent a theme from the deck's name.
- Use only exact card names from the deck list and only tags from the tag list.
- Do not repeat a goal the test already has, nor anything on the owner's Not-for-me list.
- When the owner gave a reason on a suggestion (Rethink) or a message, follow it, and let it shape the rest.
- At most 6 suggestions, the most useful first. Each "why" is one short sentence in plain words, naming the cards behind it. No source names, no rule numbers.

Answer only JSON: {"read": "<one sentence: what this deck's test should check>", "suggestions": [{"type":"goal", "goal": {...}, "why": "..."} | {"type":"pilot", "pilot": "...", "holdMana"?: N, "holdFrom"?: N, "why": "..."} | {"type":"keep", "lands": [lo, hi], "needs": [...], "why": "..."} | {"type":"table", "removal": x, "counter": x, "wipe": N|null, "why": "..."} | {"type":"track", "kind": "...", "turn"?: N, "why": "..."}]}`;

export interface AskInput {
  /** The last run, as the page summarised it. */
  lastRun?: string;
  /** The owner's message about the whole test. */
  message?: string;
}

/** Keep what the model sent to what the app can run, on this deck. */
export function parseSuggestions(data: unknown, deckNames: Set<string>, tagNames: Set<string>, have: Goal[], notForMe: string[], commander: string | null, tracks: Track[] = []): { read: string; suggestions: Suggestion[] } {
  const d = (data ?? {}) as { read?: unknown; suggestions?: unknown };
  const out: Suggestion[] = [];
  const seen = new Set([...have.map((g) => describeGoal(g, commander)), ...notForMe]);
  for (const raw of Array.isArray(d.suggestions) ? d.suggestions.slice(0, 8) : []) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const why = typeof r.why === 'string' ? r.why.trim().slice(0, 240) : '';
    if (!why) continue;
    let s: Suggestion | null = null;
    if (r.type === 'goal') {
      const g = cleanGoal({ ...(r.goal as object), id: `ai-${randomUUID().slice(0, 6)}`, source: 'ai', why }, 0);
      if (!g) continue;
      // Names that aren't in the deck go; a card condition left with none goes too.
      g.conds = g.conds.flatMap((c): Cond[] => {
        if (c.kind !== 'cards') return [c];
        if (c.names) { const names = c.names.filter((n) => deckNames.has(n)); return names.length ? [{ ...c, names }] : []; }
        return c.tag && tagNames.has(c.tag) ? [c] : [];
      });
      if (!g.conds.length) continue;
      s = { key: '', type: 'goal', goal: g, why };
    } else if (r.type === 'pilot' && PILOTS.some((p) => p.id === r.pilot)) {
      const hold = r.pilot === 'hold' ? { mana: Math.min(8, Math.max(1, Number(r.holdMana) || 2)), from: Math.min(10, Math.max(2, Number(r.holdFrom) || 4)) } : null;
      s = { key: '', type: 'pilot', pilot: r.pilot as string, hold, why };
    } else if (r.type === 'keep') {
      const keep = cleanKeep({ lands: r.lands, needs: Array.isArray(r.needs) ? (r.needs as Array<{ tag?: string }>).filter((n) => !!n?.tag && tagNames.has(n.tag)) : [] });
      s = { key: '', type: 'keep', keep, why };
    } else if (r.type === 'track') {
      const t = cleanTrack({ kind: r.kind, turn: r.turn });
      if (t && !tracks.some((x) => trackKey(x) === trackKey(t))) s = { key: '', type: 'track', track: t, why };
    } else if (r.type === 'table') {
      const t = cleanGoldfishSettings({ table: { removal: r.removal, counter: r.counter, wipe: r.wipe } }).table;
      if (t.removal || t.counter || t.wipe) s = { key: '', type: 'table', table: t, why };
    }
    if (!s) continue;
    const text = suggestionText(s, commander);
    if (seen.has(text) || (s.type === 'goal' && seen.has(describeGoal(s.goal, commander)))) continue;
    seen.add(text);
    out.push({ ...s, key: `s${out.length}` } as Suggestion);
    if (out.length >= 6) break;
  }
  return { read: typeof d.read === 'string' ? d.read.trim().slice(0, 300) : '', suggestions: out };
}

export async function runPlaytestHelp(model: JsonModel, list: List, profileId: string | null, ask: AskInput, progress: (s: string) => void = () => {}): Promise<string> {
  progress('Gathering the deck’s facts');
  const main = cardsInList(list.id).filter((c) => c.board === 'main');
  const commanders = [list.commander?.name, ...main.filter((c) => c.slot === 'partner').map((c) => c.card.name)].filter((x): x is string => !!x);
  const [{ md }, plan] = await Promise.all([planFacts(list, list.id, list.name, commanders), deckContext(list)]);
  const tags = await cardTags(list.id, main);
  const facts = await planFactsFor(list, main, tags.tagNames);
  const play = playtestFor(list.id, list.commander, main, () => startingGoals(facts));
  const marks = marksOf(list.id);
  const last = latestRun(list.id);
  const commander = list.commander?.name ?? null;
  const reasons = last && marks.runId === last.id
    ? last.output.suggestions.flatMap((s) => { const m = marks.items[s.key]; return m && (m.state === 'rethink' || m.state === 'no' || m.state === 'accepted' || m.state === 'skipped') ? [`- ${suggestionText(s, commander)} → ${m.state === 'rethink' ? 'Rethink' : m.state === 'no' ? 'Not for me' : m.state === 'accepted' ? 'Accepted' : 'Skipped'}${m.reason ? `: "${m.reason}"` : ''}`] : []; })
    : [];
  const user = [
    md, '', plan, '',
    `Tags in use on this deck: ${tags.tagNames.join('; ') || 'none'}`,
    '', 'The test as it stands:',
    ...play.settings.goals.map((g) => `- ${g.weight}: ${describeGoal(g, commander)}`),
    `- Numbers watched: ${play.settings.track.map(describeTrack).join('; ') || 'none'}`,
    `- How it plays: ${PILOTS.find((p) => JSON.stringify(p.order) === JSON.stringify(play.settings.order) && JSON.stringify(p.hold ?? null) === JSON.stringify(play.settings.hold))?.label ?? 'a custom order'}; keeps ${play.settings.keep.lands[0]}–${play.settings.keep.lands[1]} lands`,
    ...(ask.lastRun ? ['', 'The last run:', ask.lastRun.slice(0, 2500)] : []),
    ...(reasons.length ? ['', 'What the owner said about your last suggestions:', ...reasons] : []),
    ...(marks.notForMe.length ? ['', 'Not for me (never suggest again):', ...marks.notForMe.map((n) => `- ${n.text}${n.reason ? ` ("${n.reason}")` : ''}`)] : []),
    ...(ask.message?.trim() ? ['', `The owner's message: "${ask.message.trim().slice(0, 600)}"`] : []),
  ].join('\n');
  progress('AI is reading the deck');
  const answer = await model({ step: PLAYTEST_HELP_STEP, system: PLAYTEST_HELP_SYSTEM, user, schema: { type: 'OBJECT' }, promptOnly: true, thinking: 'medium', timeoutMs: 4 * 60_000 }, { maxBusy: 1 });
  const deckNames = new Set([...commanders, ...main.map((c) => c.card.name)]);
  const output = parseSuggestions(answer.data, deckNames, new Set(tags.tagNames), play.settings.goals, marks.notForMe.map((n) => n.text), commander, play.settings.track);
  const id = randomUUID();
  db().run('INSERT INTO deck_playtest_helps (id, listId, profileId, at, model, promptVersion, input, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, list.id, profileId, new Date().toISOString(), answer.model, PROMPT_VERSIONS.playtestHelp, JSON.stringify({ user }), JSON.stringify(output)]);
  // A new run starts its marks afresh; the Not-for-me list stays.
  saveMarks(list.id, { runId: id, items: {}, notForMe: marks.notForMe });
  return id;
}

// --- the owner's answers --------------------------------------------------------------------

export type HelpAction =
  | { action: 'accept'; key: string }
  | { action: 'acceptAll' }
  | { action: 'skip'; key: string }
  | { action: 'rethink'; key: string; reason: string }
  | { action: 'no'; key: string; reason?: string }
  | { action: 'undo'; key: string }
  | { action: 'forget'; text: string };

/** Apply one answer; accepting changes the deck's saved test. */
export async function actOnHelp(list: Pick<List, 'id' | 'commander'>, a: HelpAction): Promise<void> {
  const run = latestRun(list.id);
  const marks = marksOf(list.id);
  if (a.action === 'forget') { marks.notForMe = marks.notForMe.filter((n) => n.text !== a.text); saveMarks(list.id, marks); return; }
  if (!run) return;
  if (marks.runId !== run.id) { marks.runId = run.id; marks.items = {}; }
  const commander = list.commander?.name ?? null;
  const keys = a.action === 'acceptAll' ? run.output.suggestions.filter((s) => !marks.items[s.key]).map((s) => s.key) : [a.key];
  const main = cardsInList(list.id).filter((c) => c.board === 'main');
  const tags = await cardTags(list.id, main);
  const facts = await planFactsFor(list, main, tags.tagNames);
  const current = playtestFor(list.id, list.commander, main, () => startingGoals(facts));
  let settings = current.settings;
  for (const key of keys) {
    const s = run.output.suggestions.find((x) => x.key === key);
    if (!s) continue;
    const before = marks.items[key];
    if (a.action === 'undo') { delete marks.items[key]; continue; }
    if (a.action === 'skip') marks.items[key] = { state: 'skipped' };
    else if (a.action === 'rethink') marks.items[key] = { state: 'rethink', reason: a.reason.trim().slice(0, 300) };
    else if (a.action === 'no') {
      marks.items[key] = { state: 'no', ...(a.reason?.trim() ? { reason: a.reason.trim().slice(0, 300) } : {}) };
      const text = suggestionText(s, commander);
      if (!marks.notForMe.some((n) => n.text === text)) marks.notForMe.push({ text, ...(a.reason?.trim() ? { reason: a.reason.trim().slice(0, 300) } : {}) });
    } else if (before?.state !== 'accepted') {
      marks.items[key] = { state: 'accepted' };
      if (s.type === 'goal' && settings.goals.length < MAX_GOALS) settings = { ...settings, goals: [...settings.goals, { ...s.goal, source: 'ai', why: s.why }] };
      if (s.type === 'pilot') { const p = PILOTS.find((x) => x.id === s.pilot)!; settings = { ...settings, order: p.order, hold: s.hold ?? p.hold ?? null }; }
      if (s.type === 'keep') settings = { ...settings, keep: s.keep };
      if (s.type === 'table') settings = { ...settings, table: s.table };
      if (s.type === 'track' && !settings.track.some((t) => trackKey(t) === trackKey(s.track))) settings = { ...settings, track: [...settings.track, s.track].slice(0, 8) };
    }
  }
  if (settings !== current.settings) savePlaytest(list.id, { settings }, current);
  saveMarks(list.id, marks);
}
