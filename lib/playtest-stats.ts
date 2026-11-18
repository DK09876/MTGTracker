/**
 * What a playtest says, in plain words and in numbers: the one-line answer
 * the page leads with, comparisons between two runs that played the same
 * shuffles (a deck and another, a deck before and after a change), how much
 * each card helps when it shows up early, and decks with more or fewer
 * lands. Every difference carries a range; it is only called better or
 * worse when the range clears zero. Pure.
 */

import { goodStart as isGood, type Goal } from './playtest-goals';
import type { GameLog, GoldfishReport, SimCard } from './goldfish';

// --- plain words --------------------------------------------------------------------

/** "about 2 in 10", "almost always", "rarely". */
export function inTen(share: number): string {
  if (share >= 0.95) return 'almost always';
  if (share < 0.05) return 'rarely';
  const n = Math.round(share * 10);
  return `about ${Math.max(1, Math.min(9, n))} in 10`;
}

export type Status = 'steady' | 'mixed' | 'slow' | 'none';
export const STATUS_WORD: Record<Status, string> = { steady: 'Steady', mixed: 'Hit and miss', slow: 'Starts slow', none: 'No goals yet' };

export interface Answer {
  status: Status;
  /** "Gets going on time in about 2 in 10 games." */
  line: string;
  /** "The usual miss: 5 mana by turn 4 (met in about 3 in 10)." */
  miss: string | null;
  /** What to try next, if anything stands out. */
  next: 'lands' | 'ramp' | 'draw' | null;
}

export function answer(r: GoldfishReport, commander?: string | null, describe?: (g: Goal) => string): Answer {
  if (r.goodStart === null) return { status: 'none', line: 'Add a goal to see how often the deck does what you want.', miss: null, next: null };
  const status: Status = r.goodStart >= 0.6 ? 'steady' : r.goodStart >= 0.35 ? 'mixed' : 'slow';
  const musts = r.goals.filter((g) => g.goal.weight === 'must').sort((a, b) => a.share - b.share);
  const fails = r.goals.filter((g) => g.goal.weight === 'fail').sort((a, b) => b.share - a.share);
  const worstMust = musts[0];
  const worstFail = fails[0];
  let miss: string | null = null;
  let culprit: Goal | null = null;
  // The biggest single reason a game is not a good start.
  if (worstMust && (!worstFail || 1 - worstMust.share >= worstFail.share)) {
    if (worstMust.share < 0.9) { miss = `The usual miss: ${describe?.(worstMust.goal) ?? 'a goal'} (met ${inTen(worstMust.share)}).`; culprit = worstMust.goal; }
  } else if (worstFail && worstFail.share > 0.1) {
    miss = `The usual miss: ${describe?.(worstFail.goal) ?? 'a blank turn'} (happens ${inTen(worstFail.share)}).`; culprit = worstFail.goal;
  }
  let next: Answer['next'] = null;
  if (status !== 'steady') {
    const conds = culprit?.conds ?? [];
    if (r.missedLandBy[4] >= 0.25) next = 'lands';
    else if (conds.some((c) => c.kind === 'mana' || c.kind === 'commander' || c.kind === 'nothing')) next = 'ramp';
    else if (conds.some((c) => c.kind === 'cards')) next = 'draw';
  }
  void commander;
  return { status, line: `Gets going the way you want ${inTen(r.goodStart)} games.`, miss, next };
}

// --- comparing two runs -----------------------------------------------------------------

export interface Diff {
  /** B minus A: points for a share (0-100), turns or mana otherwise. */
  mean: number;
  lo: number;
  hi: number;
  /** Which way is better for this measure. */
  higherIsBetter: boolean;
  verdict: 'better' | 'worse' | 'same';
}

/** Mean and 95% range of paired differences (the same game, two decks). */
export function pairedDiff(a: number[], b: number[], higherIsBetter = true, scale = 1): Diff {
  const n = Math.min(a.length, b.length);
  if (!n) return { mean: 0, lo: 0, hi: 0, higherIsBetter, verdict: 'same' };
  const d = Array.from({ length: n }, (_, i) => (b[i] - a[i]) * scale);
  const mean = d.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, n - 1));
  const half = (1.96 * sd) / Math.sqrt(n);
  const lo = mean - half, hi = mean + half;
  const up = lo > 0, down = hi < 0;
  const verdict = up ? (higherIsBetter ? 'better' : 'worse') : down ? (higherIsBetter ? 'worse' : 'better') : 'same';
  return { mean, lo, hi, higherIsBetter, verdict };
}

export interface Measure { id: string; label: string; higherIsBetter: boolean; unit: 'pts' | 'turns' | 'mana'; of: (l: GameLog) => number }

/** The measures a comparison reports, for these goals and turns. */
export function measures(goals: Goal[], turns: number, hasCommander: boolean, describe: (g: Goal) => string): Measure[] {
  const out: Measure[] = [];
  if (goals.some((g) => g.weight === 'must')) out.push({ id: 'good', label: 'Good start', higherIsBetter: true, unit: 'pts', of: (l) => Number(isGood(goals, l.goals) === true) });
  goals.forEach((g, i) => out.push({ id: `goal:${g.id}`, label: describe(g), higherIsBetter: g.weight !== 'fail', unit: 'pts', of: (l) => Number(l.goals[i] !== null) }));
  if (hasCommander) out.push({ id: 'cmd', label: 'Turn the commander comes down', higherIsBetter: false, unit: 'turns', of: (l) => l.commanderTurn ?? turns + 1 });
  out.push({ id: 'missed4', label: 'Missed a land drop by turn 4', higherIsBetter: false, unit: 'pts', of: (l) => Number((l.lands[3] ?? 0) < 4) });
  out.push({ id: 'mana4', label: 'Mana on turn 4', higherIsBetter: true, unit: 'mana', of: (l) => l.mana[3] ?? 0 });
  out.push({ id: 'spent6', label: 'Mana spent by turn 6', higherIsBetter: true, unit: 'mana', of: (l) => l.spent.slice(0, 6).reduce((a, b) => a + b, 0) });
  return out;
}

export interface Compared { id: string; label: string; unit: Measure['unit']; a: number; b: number; diff: Diff }

export function compare(a: GameLog[], b: GameLog[], ms: Measure[]): Compared[] {
  return ms.map((m) => {
    const va = a.map(m.of), vb = b.map(m.of);
    const scale = m.unit === 'pts' ? 100 : 1;
    const avg = (xs: number[]) => (xs.reduce((s, x) => s + x, 0) / (xs.length || 1)) * scale;
    return { id: m.id, label: m.label, unit: m.unit, a: avg(va), b: avg(vb), diff: pairedDiff(va, vb, m.higherIsBetter, scale) };
  });
}

// --- which cards pull their weight ------------------------------------------------------------

export interface CardImpact {
  name: string;
  /** Games where it was seen by the turn (in the opening hand or drawn). */
  seen: number;
  /** Good-start points with it early minus without, and the 95% range. */
  delta: number;
  lo: number;
  hi: number;
}

/**
 * For each spell: the good-start rate in games where it showed up by `byTurn`
 * against games where it didn't. Like a "games in hand" win rate, with the
 * owner's goals in place of wins. Cards seen in fewer than `min` games
 * either way are left out: too few to say.
 */
export function cardImpact(logs: GameLog[], deck: SimCard[], byTurn = 3, min = 120): CardImpact[] {
  const names = [...new Set(deck.filter((c) => c.kind !== 'land').map((c) => c.name))];
  const out: CardImpact[] = [];
  for (const name of names) {
    let k1 = 0, n1 = 0, k0 = 0, n0 = 0;
    for (const l of logs) {
      if (l.good === null) continue;
      const early = l.seen[name] !== undefined && l.seen[name] <= byTurn;
      if (early) { n1 += 1; if (l.good) k1 += 1; } else { n0 += 1; if (l.good) k0 += 1; }
    }
    if (n1 < min || n0 < min) continue;
    const p1 = k1 / n1, p0 = k0 / n0;
    const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p0 * (1 - p0)) / n0);
    const delta = (p1 - p0) * 100;
    out.push({ name, seen: n1, delta, lo: delta - 196 * se, hi: delta + 196 * se });
  }
  return out.sort((a, b) => b.delta - a.delta);
}

// --- more or fewer lands -------------------------------------------------------------------------

/** A spell of the deck's usual cost, standing in for a cut land: it does nothing but cost mana. */
export function typicalSpell(deck: SimCard[]): SimCard {
  const mvs = deck.filter((c) => c.kind !== 'land').map((c) => c.mv).sort((a, b) => a - b);
  const mv = Math.round(mvs[Math.floor(mvs.length / 2)] ?? 3);
  return { name: 'A typical spell', kind: 'spell', mv, pips: {}, generic: mv, makes: 0, colors: [], tapped: false, fetches: 0, tags: [], permanent: false };
}

/**
 * The deck with `delta` more lands (or fewer), the same size: more lands
 * take the place of its most expensive spells that aren't mana or key
 * cards; fewer lands become a typical spell each. The added land is the
 * deck's most common basic, or its most common land.
 */
export function withLands(deck: SimCard[], delta: number, keep: Set<string> = new Set()): SimCard[] {
  const out = [...deck];
  const lands = deck.filter((c) => c.kind === 'land');
  if (delta < 0) {
    const basics = out.map((c, i) => ({ c, i })).filter(({ c }) => c.kind === 'land').sort((a, b) => Number(/Basic|^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/.test(b.c.name)) - Number(/Basic|^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/.test(a.c.name)));
    const filler = typicalSpell(deck);
    for (const { i } of basics.slice(0, -delta)) out[i] = filler;
    return out;
  }
  if (delta > 0) {
    const count = new Map<string, { c: SimCard; n: number }>();
    for (const c of lands) count.set(c.name, { c, n: (count.get(c.name)?.n ?? 0) + 1 });
    const land = [...count.values()].sort((a, b) => b.n - a.n)[0]?.c;
    if (!land) return out;
    const spells = out.map((c, i) => ({ c, i })).filter(({ c }) => c.kind === 'spell' && !keep.has(c.name) && !c.draws && !c.engine && !c.tutor && !c.ritual && !c.treasures)
      .sort((a, b) => b.c.mv - a.c.mv);
    for (const { i } of spells.slice(0, delta)) out[i] = land;
  }
  return out;
}

/** The deck with one copy of `out` replaced by `in`. Null when `out` isn't in it. */
export function swapped(deck: SimCard[], out: string, into: SimCard): SimCard[] | null {
  const i = deck.findIndex((c) => c.name === out);
  if (i < 0) return null;
  const next = [...deck];
  next[i] = into;
  return next;
}
