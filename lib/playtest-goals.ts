/**
 * What a playtest looks for in each game: goals the owner reads as
 * sentences - "Fire Lord Azula cast by turn 5", "any of Longshot or an
 * Archmage on the battlefield by turn 6", "casting nothing on a turn, turns
 * 2-4". Each goal is one or more conditions, joined by all or any, met by a
 * turn; a must goal makes up a good start, a nice one is reported on its
 * own, and a failure goal spoils a good start when it happens.
 *
 * The first goals come from the deck's Plan, in code (startingGoals); the
 * owner and the ✦ helper add to them. Pure: the page, the worker and the
 * server all read it.
 */

export type Zone = 'hand' | 'cast' | 'battlefield';

export type Cond =
  /** The commander cast (at least once). */
  | { kind: 'commander' }
  /** At least this much mana to spend in a turn's main phase. */
  | { kind: 'mana'; amount: number }
  /** At least this many lands on the battlefield. */
  | { kind: 'lands'; atLeast: number }
  /** Cards with a tag, or any of these names: at least `atLeast` of them in the zone. "hand" means drawn and still had (in hand or already cast). */
  | { kind: 'cards'; tag?: string; names?: string[]; atLeast: number; zone: Zone }
  /** This many spells cast in a single turn. */
  | { kind: 'spells'; atLeast: number }
  /** A turn on which nothing was cast (for a failure goal). */
  | { kind: 'nothing' };

export type Weight = 'must' | 'nice' | 'fail';

export interface Goal {
  id: string;
  conds: Cond[];
  /** All of the conditions, or any one of them. */
  join: 'all' | 'any';
  /** All of them on the same turn (only with join all). */
  sameTurn?: boolean;
  /** Met by this turn (inclusive). */
  by: number;
  /** For a failure goal: the first turn it counts from. */
  from?: number;
  weight: Weight;
  /** Who wrote it: the Plan (code), the ✦ helper, or the owner. */
  source?: 'plan' | 'ai' | 'yours';
  /** The ✦ helper's reason, kept to show beside it. */
  why?: string;
}

export const MAX_GOALS = 10;
const ZONE_WORDS: Record<Zone, string> = { hand: 'in hand', cast: 'cast', battlefield: 'on the battlefield' };

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

export function describeCond(c: Cond, commander?: string | null): string {
  switch (c.kind) {
    case 'commander': return `${commander ?? 'the commander'} cast`;
    case 'mana': return `${c.amount} mana`;
    case 'lands': return `${c.atLeast} lands`;
    case 'spells': return `${c.atLeast} spells in one turn`;
    case 'nothing': return 'casting nothing on a turn';
    case 'cards': {
      const what = c.names?.length
        ? (c.names.length === 1 ? c.names[0] : `${c.atLeast > 1 ? `${c.atLeast} of` : 'any of'} ${list(c.names)}`)
        : `${c.atLeast > 1 ? `${c.atLeast} cards` : 'a card'} tagged ${c.tag}`;
      return `${what} ${ZONE_WORDS[c.zone]}`;
    }
  }
}

/** The goal as one plain sentence: "Fire Lord Azula cast by turn 5". */
export function describeGoal(g: Goal, commander?: string | null): string {
  const parts = g.conds.map((c) => describeCond(c, commander));
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ${g.join === 'any' ? 'or' : 'and'} ${parts[parts.length - 1]}` : parts[0] ?? '';
  if (g.weight === 'fail' && g.conds.some((c) => c.kind === 'nothing')) return `${joined}, turns ${g.from ?? 1}–${g.by}`;
  return `${joined}${g.sameTurn && g.conds.length > 1 ? ' on the same turn' : ''} by turn ${g.by}`;
}

// --- checking a game ------------------------------------------------------------

/** What a game looked like at the end of each turn: enough to check every condition. */
export interface TurnState {
  turn: number;
  mana: number;
  lands: number;
  /** Spells cast this turn. */
  spells: number;
  commanderCast: boolean;
  /** Names seen so far (drawn into hand, opening hand included). */
  seen: string[];
  /** Names cast so far. */
  cast: string[];
  /** Names on the battlefield now. */
  battlefield: string[];
}

export type TagsOf = (name: string) => string[];

const front = (n: string) => n.split(' // ')[0];
const matchCard = (c: Extract<Cond, { kind: 'cards' }>, tagsOf: TagsOf) => (name: string) =>
  c.names?.length ? c.names.some((n) => n === name || front(n) === front(name)) : !!c.tag && tagsOf(name).includes(c.tag);

/** Whether a condition holds at this turn's state. */
export function condHolds(c: Cond, s: TurnState, tagsOf: TagsOf): boolean {
  switch (c.kind) {
    case 'commander': return s.commanderCast;
    case 'mana': return s.mana >= c.amount;
    case 'lands': return s.lands >= c.atLeast;
    case 'spells': return s.spells >= c.atLeast;
    case 'nothing': return s.spells === 0;
    case 'cards': {
      const m = matchCard(c, tagsOf);
      const pool = c.zone === 'hand' ? s.seen : c.zone === 'cast' ? s.cast : s.battlefield;
      // Count copies: a name seen twice counts twice (pool keeps one entry per copy).
      return pool.filter(m).length >= c.atLeast;
    }
  }
}

/**
 * The turn each goal was met in this game, or null. Conditions are counted as
 * met from the first turn they held ("by turn N"); on the same turn means one
 * turn where all of them held. A failure goal is "met" on the first turn in
 * its window where it happened.
 */
export function goalTurns(goals: Goal[], states: TurnState[], tagsOf: TagsOf): Array<number | null> {
  return goals.map((g) => {
    const from = g.from ?? 1;
    const inWindow = states.filter((s) => s.turn <= g.by && (g.weight !== 'fail' || s.turn >= from));
    if (g.sameTurn && g.join === 'all') return inWindow.find((s) => g.conds.every((c) => condHolds(c, s, tagsOf)))?.turn ?? null;
    const firsts = g.conds.map((c) => inWindow.find((s) => condHolds(c, s, tagsOf))?.turn ?? null);
    if (g.join === 'any') { const met = firsts.filter((t): t is number => t !== null); return met.length ? Math.min(...met) : null; }
    return firsts.every((t) => t !== null) ? Math.max(...(firsts as number[])) : null;
  });
}

/** A good start: every must goal met, and no failure. Null when there is no must goal. */
export function goodStart(goals: Goal[], met: Array<number | null>): boolean | null {
  if (!goals.some((g) => g.weight === 'must')) return null;
  return goals.every((g, i) => (g.weight === 'must' ? met[i] !== null : g.weight === 'fail' ? met[i] === null : true));
}

// --- keeping what the page sends sane -------------------------------------------------

const int = (v: unknown, lo: number, hi: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : null);
const str = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function cleanCond(raw: unknown): Cond | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  switch (r.kind) {
    case 'commander': return { kind: 'commander' };
    case 'nothing': return { kind: 'nothing' };
    case 'mana': { const a = int(r.amount, 1, 30); return a ? { kind: 'mana', amount: a } : null; }
    case 'lands': { const a = int(r.atLeast, 1, 20); return a ? { kind: 'lands', atLeast: a } : null; }
    case 'spells': { const a = int(r.atLeast, 1, 20); return a ? { kind: 'spells', atLeast: a } : null; }
    case 'cards': {
      const names = Array.isArray(r.names) ? r.names.map((n) => str(n)).filter((n): n is string => !!n).slice(0, 12) : [];
      const tag = str(r.tag, 80);
      const zone = r.zone === 'cast' || r.zone === 'battlefield' ? r.zone : 'hand';
      if (!names.length && !tag) return null;
      return { kind: 'cards', ...(names.length ? { names } : { tag: tag! }), atLeast: int(r.atLeast, 1, 10) ?? 1, zone };
    }
    default: return null;
  }
}

export function cleanGoal(raw: unknown, i = 0): Goal | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const conds = (Array.isArray(r.conds) ? r.conds : []).map(cleanCond).filter((c): c is Cond => !!c).slice(0, 4);
  const by = int(r.by, 1, 12);
  if (!conds.length || !by) return null;
  const weight: Weight = r.weight === 'nice' || r.weight === 'fail' ? r.weight : 'must';
  const from = int(r.from, 1, 12);
  return {
    id: str(r.id, 40) ?? `g${i}`, conds, join: r.join === 'any' ? 'any' : 'all', by, weight,
    ...(r.sameTurn === true ? { sameTurn: true } : {}),
    ...(from && from <= by ? { from } : {}),
    ...(r.source === 'plan' || r.source === 'ai' || r.source === 'yours' ? { source: r.source } : {}),
    ...(str(r.why, 300) ? { why: str(r.why, 300)! } : {}),
  };
}

export function cleanGoals(raw: unknown): Goal[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).map(cleanGoal).filter((g): g is Goal => !!g).slice(0, MAX_GOALS)
    .map((g, i) => { let id = g.id; while (seen.has(id)) id = `${g.id}-${i}`; seen.add(id); return { ...g, id }; });
}

/** The old goal shape (before 18 Nov 2026), as saved settings still carry it. */
export type LegacyCheck =
  | { kind: 'commander'; turn: number; good?: boolean }
  | { kind: 'mana'; amount: number; turn: number; good?: boolean }
  | { kind: 'card'; tag?: string; name?: string; how: 'hand' | 'cast'; turn: number; good?: boolean };

export function fromLegacy(checks: unknown): Goal[] {
  return cleanGoals((Array.isArray(checks) ? checks : []).map((c: LegacyCheck, i) => {
    const weight = c?.good ? 'must' : 'nice';
    if (c?.kind === 'commander') return { id: `old${i}`, conds: [{ kind: 'commander' }], join: 'all', by: c.turn, weight };
    if (c?.kind === 'mana') return { id: `old${i}`, conds: [{ kind: 'mana', amount: c.amount }], join: 'all', by: c.turn, weight };
    if (c?.kind === 'card') return { id: `old${i}`, conds: [{ kind: 'cards', ...(c.name ? { names: [c.name] } : { tag: c.tag }), atLeast: 1, zone: c.how }], join: 'all', by: c.turn, weight };
    return null;
  }));
}

// --- the first goals, from the Plan -------------------------------------------------------

export interface PlanFacts {
  commander: { name: string; mv: number } | null;
  /** The mana the deck needs before it starts doing its thing. */
  flip: number;
  /** Key cards, by name, the commander left out. */
  keyCards: string[];
  /** Ways to win, each with its cards. */
  wins: Array<{ name: string; cards: string[] }>;
  /** Tags on the deck's cards, built-in and the owner's. */
  tags: string[];
}

const clampTurn = (t: number) => Math.min(10, Math.max(2, Math.round(t)));

/**
 * The goals a deck starts with, from its Plan: the commander on curve, the
 * flip turn's mana on time, a draw spell early, a key card out once the deck
 * flips, and no blank turns early on. Made in code, so they cost nothing.
 */
export function startingGoals(f: PlanFacts): Goal[] {
  const goals: Goal[] = [];
  if (f.commander) goals.push({ id: 'plan-commander', conds: [{ kind: 'commander' }], join: 'all', by: clampTurn(f.commander.mv + 1), weight: 'must', source: 'plan' });
  goals.push({ id: 'plan-flip', conds: [{ kind: 'mana', amount: Math.max(3, f.flip) }], join: 'all', by: clampTurn(f.flip), weight: 'must', source: 'plan' });
  if (f.tags.includes('Card draw')) goals.push({ id: 'plan-draw', conds: [{ kind: 'cards', tag: 'Card draw', atLeast: 1, zone: 'hand' }], join: 'all', by: 3, weight: 'nice', source: 'plan' });
  const keys = f.keyCards.filter((n) => n !== f.commander?.name).slice(0, 6);
  if (keys.length) goals.push({ id: 'plan-key', conds: [{ kind: 'cards', names: keys, atLeast: 1, zone: 'cast' }], join: 'all', by: clampTurn(f.flip + 2), weight: 'nice', source: 'plan' });
  goals.push({ id: 'plan-blank', conds: [{ kind: 'nothing' }], join: 'all', from: 2, by: 4, weight: 'fail', source: 'plan' });
  return goals;
}
