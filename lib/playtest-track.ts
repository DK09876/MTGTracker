/**
 * The numbers a deck's owner chooses to watch, beside its goals. Every deck
 * cares about different things - when the commander lands, whether a cheap
 * deck stumbles on turn 2, which expensive cards rot in hand - so none is
 * shown unless it is pinned. The Plan picks the first ones; the owner and
 * the ✦ helper add and remove them. Pure.
 */

import type { GoldfishReport } from './goldfish';

export type Track =
  /** When the commander comes down, and how often on curve. */
  | { kind: 'commander' }
  /** A land drop missed by this turn. */
  | { kind: 'missedLand'; turn: number }
  /** Two lands or fewer on turn 4. */
  | { kind: 'screw' }
  /** Three or more lands stuck in hand on turn 6. */
  | { kind: 'flood' }
  /** Mana to spend on this turn. */
  | { kind: 'mana'; turn: number }
  /** Mana value cast by the end of this turn. */
  | { kind: 'spent'; turn: number }
  /** Turns where nothing was cast. */
  | { kind: 'blank' }
  /** Cards still in hand at the end. */
  | { kind: 'stuck' }
  /** Sevens the keep rule throws back. */
  | { kind: 'mulligans' };

export const TRACKS: Array<{ kind: Track['kind']; label: string; what: string; turn?: number }> = [
  { kind: 'commander', label: 'When the commander lands', what: 'Its average turn, and how often it comes down on curve.' },
  { kind: 'missedLand', label: 'Missed land drops', what: 'Games that miss a land drop by a turn.', turn: 4 },
  { kind: 'screw', label: 'Mana screw', what: 'Two lands or fewer on turn 4.' },
  { kind: 'flood', label: 'Flood', what: 'Three or more lands stuck in hand on turn 6.' },
  { kind: 'mana', label: 'Mana on a turn', what: 'How much mana there is to spend on a turn, on average.', turn: 4 },
  { kind: 'spent', label: 'Mana spent by a turn', what: 'Mana value cast by the end of a turn: how much of the deck gets played.', turn: 6 },
  { kind: 'blank', label: 'Blank turns', what: 'Turns where nothing was cast: gaps in the curve.' },
  { kind: 'stuck', label: 'Cards stuck in hand', what: 'Cards still in hand at the end in a good share of the games they were drawn.' },
  { kind: 'mulligans', label: 'Mulligans', what: 'Sevens the keep rule throws back.' },
];

export const trackKey = (t: Track) => ('turn' in t ? `${t.kind}:${t.turn}` : t.kind);

export function describeTrack(t: Track): string {
  const base = TRACKS.find((x) => x.kind === t.kind)!.label;
  return t.kind === 'missedLand' ? `Missed a land drop by turn ${t.turn}` : t.kind === 'mana' ? `Mana on turn ${t.turn}` : t.kind === 'spent' ? `Mana spent by turn ${t.turn}` : base;
}

export function cleanTrack(raw: unknown): Track | null {
  const r = (raw ?? {}) as { kind?: unknown; turn?: unknown };
  const turn = Number.isInteger(r.turn) && (r.turn as number) >= 1 && (r.turn as number) <= 12 ? r.turn as number : null;
  switch (r.kind) {
    case 'commander': case 'screw': case 'flood': case 'blank': case 'stuck': case 'mulligans': return { kind: r.kind };
    case 'missedLand': case 'mana': case 'spent': return { kind: r.kind, turn: turn ?? TRACKS.find((x) => x.kind === r.kind)!.turn! };
    default: return null;
  }
}

export function cleanTracks(raw: unknown): Track[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).map(cleanTrack).filter((t): t is Track => !!t && !seen.has(trackKey(t)) && !!seen.add(trackKey(t))).slice(0, 8);
}

/** The first numbers to watch: when the commander lands (if there is one), and what gets stuck in hand. */
export function startingTracks(hasCommander: boolean): Track[] {
  return [...(hasCommander ? [{ kind: 'commander' as const }] : []), { kind: 'stuck' }];
}

/** A tracked number's headline from a run: "turn 4.4", "13%", "5.1". */
export function trackValue(t: Track, r: GoldfishReport): { value: string; note: string; high?: boolean } | null {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const at = (xs: number[] | undefined, turn: number) => xs?.[Math.min(xs.length, turn) - 1] ?? 0;
  switch (t.kind) {
    case 'commander': return r.commanderAverage === null ? { value: 'never', note: 'not cast in these turns' } : { value: `turn ${r.commanderAverage.toFixed(1)}`, note: 'on average, in games it was cast' };
    case 'missedLand': { const v = at(r.missedByTurn, t.turn); return { value: pct(v), note: `of games miss a land drop by turn ${t.turn}`, high: v >= 0.3 }; }
    case 'screw': return { value: pct(r.screw), note: '2 lands or fewer on turn 4', high: r.screw >= 0.1 };
    case 'flood': return { value: pct(r.flood), note: '3+ lands stuck in hand on turn 6', high: r.flood >= 0.15 };
    case 'mana': return { value: at(r.manaByTurn, t.turn).toFixed(1), note: `mana to spend on turn ${t.turn}, on average` };
    case 'spent': return { value: at(r.spentByTurn, t.turn).toFixed(1), note: `mana value cast by the end of turn ${t.turn}` };
    case 'mulligans': return { value: pct(r.mulliganRate), note: 'of sevens thrown back', high: r.mulliganRate >= 0.35 };
    // Shown as a list or columns, not one number.
    case 'blank': case 'stuck': return null;
  }
}
