/**
 * Goldfishing: playing a deck alone to see how it runs - what turn the
 * commander comes down, how often land drops are missed, how much mana
 * there is by turn three, four, five, which cards get stuck in hand, and
 * how often the owner's goals are met. Every cutting video
 * (docs/deckbuilding-reference.md, Cutting to 100) says this is how to
 * really judge a deck. No AI; pure and seeded, so it runs in the browser
 * and in tests alike.
 *
 * The autopilot plays a land (an untapped one if the mana is needed now),
 * then casts in the owner's order - by default mana first, then the
 * commander, then the biggest spell it can pay for. Cards do the simple
 * things their text says: draw spells draw, draw engines draw each turn,
 * tutors fetch what a goal is missing, rituals and Treasures make mana.
 * Everything else is played as its cost; the report lists those cards.
 *
 * A pretend table can take part: removal on the best permanent, counters
 * on big spells, a board wipe around a turn. It is not an opponent, only
 * chances, and the commander comes back with its tax.
 *
 * Every game has its own seed, so two decks (or a deck before and after a
 * swap) play the same shuffles and a difference is the deck, not luck.
 */

import { cleanKeep, DEFAULT_KEEP, keeps, type KeepRule } from './keep';
import { cleanGoals, fromLegacy, goalTurns, goodStart as isGoodStart, type Goal, type TurnState } from './playtest-goals';
import { cleanTracks, type Track } from './playtest-track';
import type { ScryfallCard } from './scryfall';

const COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
type Color = (typeof COLORS)[number];

// --- reading the cards ----------------------------------------------------

export interface SimCard {
  name: string;
  /** Land, mana rock or dork, land-fetching ramp spell, or anything else. */
  kind: 'land' | 'rock' | 'dork' | 'landRamp' | 'spell';
  mv: number;
  /** Coloured pips by colour, and generic mana. */
  pips: Partial<Record<Color, number>>;
  generic: number;
  /** For mana makers: how much, and which colours ('C' for colourless). */
  makes: number;
  colors: string[];
  tapped: boolean;
  /** Land-fetching ramp: how many lands it puts onto the battlefield. */
  fetches: number;
  /** Its tags - built-in (Ramp, Card advantage) and the owner's - for the keep rule, play order and goals. */
  tags: string[];
  /** Stays on the battlefield once cast (artifacts, creatures, enchantments, planeswalkers, battles). */
  permanent?: boolean;
  creature?: boolean;
  instant?: boolean;
  /** Cards drawn when it is cast (or enters). */
  draws?: number;
  /** Throws its hand away first (a wheel). */
  discardsHand?: boolean;
  /** Draws a card each turn while on the battlefield. */
  engine?: boolean;
  /** Fetches a card from the library to the hand. */
  tutor?: boolean;
  /** Mana it adds once, the turn it is cast (a ritual), and of which colours. */
  ritual?: number;
  /** Treasures it makes: one-use mana for later. */
  treasures?: number;
}

/** Whether the autopilot does more with a card than pay its cost. */
export const modelled = (c: SimCard) => c.kind !== 'spell' || !!(c.draws || c.engine || c.tutor || c.ritual || c.treasures);

// --- what the owner can set -------------------------------------------------

/** One step of the autopilot's order: what it casts first, each turn. */
export type PlayStep = { kind: 'mana' } | { kind: 'commander' } | { kind: 'draw' } | { kind: 'tag'; tag: string } | { kind: 'biggest' } | { kind: 'cheapest' };

/** The pretend table: chances, not an opponent. */
export interface Table {
  /** Chance each turn that your best permanent (the commander first) is removed. */
  removal: number;
  /** Chance a spell of 4 or more mana is countered. */
  counter: number;
  /** A board wipe on this turn, or none. */
  wipe: number | null;
}
export const NO_TABLE: Table = { removal: 0, counter: 0, wipe: null };
export const TABLES: Record<'goldfish' | 'casual' | 'focused', Table> = {
  goldfish: NO_TABLE,
  casual: { removal: 0.1, counter: 0.05, wipe: 7 },
  focused: { removal: 0.2, counter: 0.15, wipe: 6 },
};

/** Old saved settings still carry goals in this shape. */
export type Check =
  | { kind: 'commander'; turn: number; good?: boolean }
  | { kind: 'mana'; amount: number; turn: number; good?: boolean }
  | { kind: 'card'; tag?: string; name?: string; how: 'hand' | 'cast'; turn: number; good?: boolean };

export interface GoldfishSettings {
  games: number;
  turns: number;
  drawFirst: boolean;
  keep: KeepRule;
  maxMulligans: number;
  /** The first mulligan costs no card (multiplayer Commander). */
  freeFirst: boolean;
  /** What goes to the bottom after a mulligan. */
  bottom: 'expensive' | 'lands';
  order: PlayStep[];
  /** Keep this much mana open from this turn, and use it on instants at the end of the turn. */
  hold: { mana: number; from: number } | null;
  table: Table;
  /** What to look for in each game. */
  goals: Goal[];
  /** The numbers the owner watches beside the goals (lib/playtest-track.ts). */
  track: Track[];
  /** What this test is for: the question, and what it needs (a snapshot, decks, a swap). */
  test: TestPlan;
}

/** The question a test plan asks; each runs differently and shows its own results. */
export type Question = 'consistent' | 'changes' | 'compare' | 'swap' | 'lands' | 'forge';
export interface TestPlan {
  question: Question;
  /** Did my changes help: against this snapshot, or (none) the last run. */
  snapshot?: string | null;
  /** Compare and real games: the other decks. */
  decks?: string[];
  /** Swap: the card out of the deck, and the card in. */
  out?: string;
  into?: string;
  /** Real games: how many. */
  forgeGames?: number;
}
export const QUESTIONS: Array<{ id: Question; label: string; what: string }> = [
  { id: 'consistent', label: 'How consistent is it?', what: 'How often it does what you want, and by when.' },
  { id: 'changes', label: 'Did my changes help?', what: 'This deck now against the last run, a saved snapshot, or the changes waiting in Tune.' },
  { id: 'compare', label: 'How does it compare with my other decks?', what: 'The same goals, played by up to three of your decks.' },
  { id: 'swap', label: 'Should I swap a card?', what: 'One card out, one in, on the same shuffles.' },
  { id: 'lands', label: 'How many lands should it run?', what: 'Three lands fewer to three more, side by side.' },
  { id: 'forge', label: 'How does it do in real games?', what: 'Full games against your other decks, every card played for real (Forge).' },
];
export function cleanTest(raw: unknown): TestPlan {
  const r = (raw ?? {}) as Partial<TestPlan>;
  const question: Question = QUESTIONS.some((q) => q.id === r.question) ? r.question! : 'consistent';
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
  return {
    question,
    ...(str(r.snapshot) ? { snapshot: str(r.snapshot) } : {}),
    ...(Array.isArray(r.decks) ? { decks: r.decks.filter((d): d is string => typeof d === 'string').slice(0, 3) } : {}),
    ...(str(r.out) ? { out: str(r.out) } : {}),
    ...(str(r.into) ? { into: str(r.into) } : {}),
    ...([4, 10, 20, 50].includes(Number(r.forgeGames)) ? { forgeGames: Number(r.forgeGames) } : {}),
  };
}

export const DEFAULT_ORDER: PlayStep[] = [{ kind: 'mana' }, { kind: 'commander' }, { kind: 'biggest' }];
export const DEFAULT_SETTINGS: GoldfishSettings = {
  games: 2000, turns: 8, drawFirst: true, keep: DEFAULT_KEEP, maxMulligans: 2, freeFirst: true, bottom: 'expensive',
  order: DEFAULT_ORDER, hold: null, table: NO_TABLE, goals: [], track: [{ kind: 'commander' }, { kind: 'stuck' }], test: { question: 'consistent' },
};

/** The ways the autopilot can play, by name. Custom is any other order. */
export const PILOTS: Array<{ id: string; label: string; what: string; order: PlayStep[]; hold?: { mana: number; from: number } }> = [
  { id: 'ramp', label: 'Ramp first', what: 'Ramp and rocks, then the commander, then the biggest spell it can pay for.', order: DEFAULT_ORDER },
  { id: 'draw', label: 'Dig for cards', what: 'Ramp, then draw spells, then the commander, then the biggest spell.', order: [{ kind: 'mana' }, { kind: 'draw' }, { kind: 'commander' }, { kind: 'biggest' }] },
  { id: 'commander', label: 'Commander first', what: 'The commander as soon as it can, then ramp, then the biggest spell.', order: [{ kind: 'commander' }, { kind: 'mana' }, { kind: 'biggest' }] },
  { id: 'wide', label: 'Cast the most spells', what: 'Ramp, the commander, then the cheapest spells first, to cast as many as it can.', order: [{ kind: 'mana' }, { kind: 'commander' }, { kind: 'cheapest' }] },
  { id: 'hold', label: 'Hold up mana', what: 'Ramp first, but from turn 4 keep 2 mana open and use it on instants at the end of the turn.', order: DEFAULT_ORDER, hold: { mana: 2, from: 4 } },
];

export function pilotOf(s: Pick<GoldfishSettings, 'order' | 'hold'>): string {
  const same = (a: PlayStep[], b: PlayStep[]) => JSON.stringify(a) === JSON.stringify(b);
  return PILOTS.find((p) => same(p.order, s.order) && JSON.stringify(p.hold ?? null) === JSON.stringify(s.hold ?? null))?.id ?? 'custom';
}

const textOf = (c: ScryfallCard) => [c.oracle_text, ...(c.card_faces ?? []).map((f) => f.oracle_text)].filter(Boolean).join('\n');
const typeOf = (c: ScryfallCard) => (c.type_line ?? c.card_faces?.[0]?.type_line ?? '').split('//')[0];

function parseCost(cost: string): { pips: Partial<Record<Color, number>>; generic: number } {
  const pips: Partial<Record<Color, number>> = {};
  let generic = 0;
  for (const [, sym] of cost.matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(sym)) generic += Number(sym);
    else if ((COLORS as readonly string[]).includes(sym)) pips[sym as Color] = (pips[sym as Color] ?? 0) + 1;
    else if (/^[WUBRG]\/[WUBRG]$/.test(sym) || /\/P$/.test(sym) || sym === 'C') generic += 1;
    // X counts as nothing: cast with X at 0 for the curve.
  }
  return { pips, generic };
}

/** The coloured mana a land or rock makes, from Scryfall's list or its text. */
function colorsMade(card: ScryfallCard): string[] {
  if (card.produced_mana?.length) return card.produced_mana;
  const text = textOf(card);
  if (/any colou?r/i.test(text)) return [...COLORS];
  const found = ['W', 'U', 'B', 'R', 'G', 'C'].filter((c) => new RegExp(`Add[^.]*\\{${c}\\}`).test(text));
  // Fetch lands make what they fetch.
  const fetched = COLORS.filter((c) => new RegExp(`\\b${({ W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' })[c]}\\b`).test(text) && /search your library/i.test(text));
  return [...new Set([...found, ...fetched])];
}

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, x: 0 };

/** What a non-mana card does that the autopilot can play out. */
function effects(text: string, type: string, tags: string[]): Pick<SimCard, 'draws' | 'discardsHand' | 'engine' | 'tutor' | 'ritual' | 'treasures'> {
  const out: Pick<SimCard, 'draws' | 'discardsHand' | 'engine' | 'tutor' | 'ritual' | 'treasures'> = {};
  const permanent = /\b(Artifact|Creature|Enchantment|Planeswalker|Battle)\b/.test(type);
  const spell = /\b(Instant|Sorcery)\b/.test(type);
  // Draw engines: a permanent that keeps drawing (upkeep, triggers, a tap ability).
  if (permanent && (tags.includes('Draw engines') || /(At the beginning of (your|each) (upkeep|draw step|end step)[^.]*draw|Whenever [^.]*, (you may )?draw a card|\{T\}[^:]*: Draw a card)/i.test(text))) out.engine = true;
  // One-off draws: a spell, or a permanent's "when it enters".
  const draw = text.match(/\b(?:you )?draws? (a|an|one|two|three|four|five|six|seven|X) cards?\b/i);
  if (draw && (spell || /When [^.]*enters[^.]*draw/i.test(text)) && !/each opponent draws|target opponent draws/i.test(text.slice(Math.max(0, (draw.index ?? 0) - 20), (draw.index ?? 0) + 10))) {
    out.draws = NUM[draw[1].toLowerCase()] ?? 1;
    if (/discards? (their|your) hand/i.test(text)) out.discardsHand = true;
  }
  if (/search your library for (a|an|up to one) (?!basic land|land)[^.]*card/i.test(text) && !/onto the battlefield/i.test(text.match(/search your library[^.]*\./i)?.[0] ?? '')) out.tutor = true;
  else if (tags.includes('Tutors') && /search your library/i.test(text)) out.tutor = true;
  const ritual = spell ? text.match(/\bAdd ((?:\{[WUBRGC]\})+)/) : null;
  if (ritual && !/\{T\}/.test(text)) out.ritual = (ritual[1].match(/\{/g) ?? []).length;
  const treasure = text.match(/create (a|an|one|two|three|four|X) Treasure/i);
  if (treasure && (spell || /When [^.]*enters/i.test(text))) out.treasures = NUM[treasure[1].toLowerCase()] || 1;
  return out;
}

export function simCard(card: ScryfallCard, tags: string[] = []): SimCard {
  const front = card.card_faces?.[0];
  const type = typeOf(card);
  const text = textOf(card);
  const { pips, generic } = parseCost(card.mana_cost ?? front?.mana_cost ?? '');
  const base: SimCard = {
    name: card.name, kind: 'spell', mv: card.cmc ?? 0, pips, generic, makes: 0, colors: [] as string[], tapped: false, fetches: 0, tags,
    permanent: /\b(Artifact|Creature|Enchantment|Planeswalker|Battle)\b/.test(type), creature: /\bCreature\b/.test(type), instant: /\bInstant\b/.test(type) || /\bFlash\b/.test(text),
  };
  // A land, or a modal card whose back is a land: played as a land.
  const landBack = (card.card_faces ?? []).some((f) => /\bLand\b/.test(f.type_line ?? ''));
  if (/\bLand\b/.test(type) || landBack) {
    const tapped = /enters (the battlefield )?tapped/i.test(text) && !/unless|you may pay/i.test(text);
    return { ...base, kind: 'land', mv: 0, pips: {}, generic: 0, makes: 1, colors: colorsMade(card), tapped, permanent: true, creature: false, instant: false };
  }
  const tapsFor = text.match(/\{T\}[^:]*: Add ((?:\{[^}]+\})+)/);
  // "Add one mana of any colour (in your commander's colour identity)": Arcane Signet, Fellwar Stone, Birds.
  const anyOne = /\{T\}[^:]*: Add one mana of any (colou?r|type)/i.test(text);
  if ((tapsFor || anyOne) && /\b(Artifact|Creature)\b/.test(type)) {
    // A Signet's {1} to activate comes back out of what it makes.
    const toActivate = Number(text.match(/\{(\d)\}, \{T\}[^:]*: Add/)?.[1] ?? 0);
    const amount = tapsFor ? (tapsFor[1].match(/\{/g) ?? []).length - toActivate : 1;
    const anyColor = anyOne || /any colou?r|one mana of any/i.test(text);
    return {
      ...base, kind: /\bCreature\b/.test(type) ? 'dork' : 'rock', makes: anyColor ? 1 : Math.max(1, amount),
      colors: anyColor ? [...COLORS] : colorsMade(card),
    };
  }
  const putLands = /search your library for[^.]*\bland/i.test(text) && /onto the battlefield/i.test(text);
  if (putLands && /\b(Sorcery|Instant)\b/.test(type)) {
    const fetches = /two basic land|up to two/i.test(text) ? (/one onto the battlefield/i.test(text) ? 1 : 2) : 1;
    return { ...base, kind: 'landRamp', fetches, colors: [...COLORS] };
  }
  return { ...base, ...effects(text, type, tags) };
}

// --- playing a game -------------------------------------------------------

/** A small, seeded random generator, so a run can be repeated. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/** The seed of game `g` in a run seeded `seed` (and of its table, stream 1): the same for any deck. */
export function gameSeed(seed: number, g: number, stream = 0): number {
  let h = (seed * 2654435761) ^ (g * 2246822519) ^ (stream * 3266489917);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0 || 1;
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

interface Source { colors: string[]; makes: number; ready: boolean; from?: string; creature?: boolean; once?: boolean; temp?: boolean }

/**
 * Can these sources pay for this card? Coloured pips first, then generic
 * from what is left. Returns the indexes of the sources it taps.
 */
export function canPay(card: Pick<SimCard, 'pips' | 'generic'>, sources: Source[]): number[] | null {
  const free = sources.map((s) => ({ ...s, left: s.ready ? s.makes : 0 }));
  const used = new Set<number>();
  // Colours with the fewest sources first, so a dual is not spent where a basic would do.
  const need = (Object.entries(card.pips) as Array<[Color, number]>).sort((a, b) =>
    free.filter((s) => s.colors.includes(a[0])).length - free.filter((s) => s.colors.includes(b[0])).length);
  for (const [color, n] of need) {
    for (let k = 0; k < n; k++) {
      // One-use mana (Treasures) last.
      const options = free.map((s, i) => ({ s, i })).filter(({ s }) => s.left > 0 && s.colors.includes(color))
        .sort((a, b) => Number(!!a.s.once) - Number(!!b.s.once) || a.s.colors.length - b.s.colors.length);
      if (!options.length) return null;
      options[0].s.left -= 1;
      used.add(options[0].i);
    }
  }
  let generic = card.generic;
  const order = free.map((s, i) => ({ s, i })).sort((a, b) => Number(!!a.s.once) - Number(!!b.s.once));
  for (const { s, i } of order) {
    while (generic > 0 && s.left > 0) { s.left -= 1; generic -= 1; used.add(i); }
  }
  if (generic > 0) return null;
  // Whole sources are tapped: leftover mana does not carry between spells here.
  return [...used];
}

/** One turn of one game, for watching it. */
export interface TurnRecord {
  turn: number;
  drew: string[];
  land: string | null;
  cast: string[];
  mana: number;
  spent: number;
  /** What happened besides: "Tutored for X", "Removed: Y", "Countered: Z", "Board wipe". */
  events: string[];
  hand: string[];
  battlefield: string[];
}

export interface GameLog {
  /** Turn the commander was first cast, or null if not by the last turn played. */
  commanderTurn: number | null;
  /** Lands on the battlefield after each turn. */
  lands: number[];
  /** Mana available at the start of each turn's main phase. */
  mana: number[];
  /** Mana value cast each turn. */
  spent: number[];
  /** Spells cast each turn. */
  spells: number[];
  /** Cards still in hand at the end. */
  stuck: string[];
  /** Lands still in hand at the end of turn 6 (flood). */
  landsInHand6: number;
  mulligans: number;
  /** What the opening hand was, by name. */
  hand: string[];
  /** Every card seen: the opening hand and each draw. */
  drawn: string[];
  /** The turn each card name was first seen (0 = the opening hand). */
  seen: Record<string, number>;
  /** Whether each legacy check was met, in the order they were asked. */
  checks: boolean[];
  /** The turn each goal was met, or null. */
  goals: Array<number | null>;
  /** The turn each goal would be met with no deadline (for the by-turn curves), or null. */
  goalsAny: Array<number | null>;
  /** Every must goal met and no failure; null without must goals. */
  good: boolean | null;
  /** Times the commander was removed or countered. */
  commanderLost: number;
  countered: number;
  /** Turn by turn, when asked for. */
  record?: TurnRecord[];
}

export interface GameOptions {
  turns: number;
  /** London mulligan by the keep rule. */
  mulligan: boolean;
  /** Play first (no draw on turn one)? In multiplayer most people draw. */
  drawFirst: boolean;
  /** A fixed opening hand to play from (best-hand search). */
  hand?: SimCard[];
  keep?: KeepRule;
  maxMulligans?: number;
  freeFirst?: boolean;
  bottom?: 'expensive' | 'lands';
  order?: PlayStep[];
  hold?: { mana: number; from: number } | null;
  table?: Table;
  /** The table's own random stream, so it does the same to two decks. */
  tableRand?: () => number;
  checks?: Check[];
  goals?: Goal[];
  /** Keep a turn-by-turn record. */
  record?: boolean;
}

const asKeep = (c: SimCard) => ({ land: c.kind === 'land', tags: c.tags });

export function playGame(deck: SimCard[], commander: SimCard | null, rand: () => number, opts: GameOptions): GameLog {
  let library: SimCard[];
  let hand: SimCard[];
  let mulligans = 0;
  if (opts.hand) {
    const rest = [...deck];
    for (const c of opts.hand) rest.splice(rest.indexOf(c), 1);
    library = shuffle(rest, rand);
    hand = [...opts.hand];
  } else {
    library = shuffle(deck, rand);
    hand = library.splice(0, 7);
    // London mulligan by the keep rule; in multiplayer Commander the first is free.
    const rule = opts.keep ?? DEFAULT_KEEP;
    while (opts.mulligan && !keeps(hand.map(asKeep), rule) && mulligans < (opts.maxMulligans ?? 2)) {
      mulligans += 1;
      library = shuffle([...library, ...hand], rand);
      hand = library.splice(0, 7);
      const bottom = Math.max(0, mulligans - ((opts.freeFirst ?? true) ? 1 : 0));
      // Put back what helps least: the most expensive non-lands, or extra lands.
      const lands = hand.filter((c) => c.kind === 'land').length;
      const landsFirst = opts.bottom === 'lands' || lands > rule.lands[1];
      const order = [...hand].sort((a, b) => (landsFirst ? Number(b.kind === 'land') - Number(a.kind === 'land') || b.mv - a.mv : b.mv - a.mv));
      for (const c of order.slice(0, bottom)) { hand.splice(hand.indexOf(c), 1); library.push(c); }
    }
  }

  const table = opts.table ?? NO_TABLE;
  const trand = opts.tableRand ?? rand;
  const goals = opts.goals ?? [];
  const sources: Source[] = [];
  const log: GameLog = {
    commanderTurn: null, lands: [], mana: [], spent: [], spells: [], stuck: [], landsInHand6: 0, mulligans, hand: hand.map((c) => c.name),
    drawn: hand.map((c) => c.name), seen: {}, checks: [], goals: [], goalsAny: [], good: null, commanderLost: 0, countered: 0, ...(opts.record ? { record: [] } : {}),
  };
  for (const c of hand) log.seen[c.name] ??= 0;
  let commanderOut = false;
  let commanderCasts = 0;
  let lands = 0;
  const checks = opts.checks ?? [];
  const met = checks.map(() => false);
  const cast: SimCard[] = [];
  const battlefield: SimCard[] = [];
  const states: TurnState[] = [];
  const seenNames: string[] = hand.map((c) => c.name);
  const steps = opts.order?.length ? opts.order : DEFAULT_ORDER;
  const draw = (n: number, turn: number, into: string[]) => {
    for (let k = 0; k < n; k++) {
      const d = library.shift();
      if (!d) return;
      hand.push(d); log.drawn.push(d.name); seenNames.push(d.name); into.push(d.name);
      log.seen[d.name] ??= turn;
    }
  };
  // Where a card falls in the owner's order: the first step it matches, then the rest by size.
  const stepOf = (c: SimCard, fromHand: boolean) => {
    const i = steps.findIndex((s) => (s.kind === 'mana' && (c.kind === 'rock' || c.kind === 'dork' || c.kind === 'landRamp' || !!c.ritual || !!c.treasures))
      || (s.kind === 'commander' && !fromHand)
      || (s.kind === 'draw' && !!(c.draws || c.engine))
      || (s.kind === 'tag' && c.tags.includes(s.tag))
      || s.kind === 'biggest' || s.kind === 'cheapest');
    return i < 0 ? steps.length : i;
  };
  const tieBreak = (c: SimCard, step: number) => (steps[step]?.kind === 'cheapest' ? -c.mv : c.mv);
  // A tutor fetches what an unmet goal names, or else the most expensive card it could cast next turn.
  const tutorFor = (): SimCard | null => {
    const want = goals.filter((g) => g.weight !== 'fail' && (states.length ? goalTurns([g], states, (n) => tagsByName.get(n) ?? [])[0] === null : true))
      .flatMap((g) => g.conds).flatMap((c) => (c.kind === 'cards' ? [c] : []));
    for (const c of want) {
      const hit = library.find((x) => (c.names?.length ? c.names.includes(x.name) : !!c.tag && x.tags.includes(c.tag)));
      if (hit) return hit;
    }
    const mana = sources.reduce((n, s) => n + s.makes, 0) + 1;
    return [...library].filter((x) => x.kind !== 'land' && x.mv <= mana).sort((a, b) => b.mv - a.mv)[0] ?? null;
  };
  const tagsByName = new Map<string, string[]>([...deck, ...(commander ? [commander] : [])].map((c) => [c.name, c.tags]));
  const commanderCost = () => (commander ? { pips: commander.pips, generic: commander.generic + 2 * commanderCasts } : { pips: {}, generic: 0 });
  const removeFromBattlefield = (c: SimCard | 'commander') => {
    if (c === 'commander') { commanderOut = false; log.commanderLost += 1; return; }
    battlefield.splice(battlefield.indexOf(c), 1);
    const si = sources.findIndex((s) => s.from === c.name);
    if (si >= 0) sources.splice(si, 1);
  };

  for (let turn = 1; turn <= opts.turns; turn++) {
    const rec: TurnRecord = { turn, drew: [], land: null, cast: [], mana: 0, spent: 0, events: [], hand: [], battlefield: [] };
    if (turn > 1 || opts.drawFirst) draw(1, turn, rec.drew);
    // Draw engines on the battlefield draw at the start of the turn.
    const engines = battlefield.filter((c) => c.engine).length;
    if (engines) { draw(engines, turn, rec.drew); rec.events.push(`Drew ${engines} from ${engines === 1 ? 'an engine' : 'engines'}`); }
    for (const s of sources) s.ready = true;
    for (let i = sources.length - 1; i >= 0; i--) if (sources[i].temp) sources.splice(i, 1);

    // The table acts before your turn: a wipe on its turn, removal by chance.
    if (table.wipe !== null && turn === table.wipe) {
      const hit = battlefield.filter((c) => c.creature);
      for (const c of hit) removeFromBattlefield(c);
      if (commanderOut && commander?.creature !== false) removeFromBattlefield('commander');
      rec.events.push(`Board wipe${hit.length || commanderOut ? '' : ' (nothing to hit)'}`);
    }
    if (table.removal > 0 && trand() < table.removal) {
      const target = commanderOut ? 'commander' : [...battlefield].filter((c) => c.kind !== 'land').sort((a, b) => b.mv - a.mv)[0];
      if (target) { removeFromBattlefield(target); rec.events.push(`Removed: ${target === 'commander' ? commander!.name : target.name}`); }
    }

    let spent = 0;
    let spells = 0;
    // Land: an untapped one if it lets something be cast now, else a tapped one first.
    const handLands = hand.filter((c) => c.kind === 'land');
    if (handLands.length) {
      const tapped = handLands.find((c) => c.tapped);
      const untapped = handLands.find((c) => !c.tapped);
      const mana = sources.filter((s) => s.ready).reduce((n, s) => n + s.makes, 0);
      const wantsNow = hand.some((c) => c.kind !== 'land' && c.mv === mana + 1);
      const land = (wantsNow && untapped) || tapped || untapped!;
      hand.splice(hand.indexOf(land), 1);
      sources.push({ colors: land.colors.length ? land.colors : ['C'], makes: 1, ready: !land.tapped, from: land.name });
      battlefield.push(land);
      lands += 1;
      rec.land = land.name;
    }
    const manaNow = sources.filter((s) => s.ready).reduce((n, s) => n + s.makes, 0);
    log.mana.push(manaNow);
    rec.mana = manaNow;
    const holding = opts.hold && turn >= opts.hold.from ? opts.hold.mana : 0;

    const castOne = (pick: { c: SimCard; fromHand: boolean }, cost: Pick<SimCard, 'pips' | 'generic'>) => {
      const paid = canPay(cost, sources)!;
      for (const i of paid) sources[i].ready = false;
      // One-use mana is gone once used.
      for (const i of [...paid].sort((a, b) => b - a)) if (sources[i].once) sources.splice(i, 1);
      spent += pick.c.mv; spells += 1;
      rec.cast.push(pick.c.name);
      // The table may counter a big spell.
      if (table.counter > 0 && pick.c.mv >= 4 && trand() < table.counter) {
        log.countered += 1;
        rec.events.push(`Countered: ${pick.c.name}`);
        if (pick.fromHand) hand.splice(hand.indexOf(pick.c), 1);
        else { commanderCasts += 1; log.commanderLost += 1; log.commanderTurn ??= turn; }
        return;
      }
      if (pick.fromHand) { hand.splice(hand.indexOf(pick.c), 1); cast.push(pick.c); } else { commanderOut = true; commanderCasts += 1; log.commanderTurn ??= turn; }
      const c = pick.c;
      if (c.kind === 'rock') sources.push({ colors: c.colors.length ? c.colors : ['C'], makes: c.makes, ready: true, from: c.name });
      if (c.kind === 'dork') sources.push({ colors: c.colors.length ? c.colors : ['C'], makes: c.makes, ready: false, from: c.name, creature: true });
      if (c.kind === 'landRamp') {
        for (let k = 0; k < c.fetches; k++) sources.push({ colors: [...COLORS], makes: 1, ready: false });
        lands += c.fetches;
      }
      if (pick.fromHand && (c.permanent || c.kind === 'rock' || c.kind === 'dork')) battlefield.push(c);
      if (c.ritual) sources.push({ colors: c.colors.length ? c.colors : [...COLORS], makes: c.ritual, ready: true, temp: true });
      for (let k = 0; k < (c.treasures ?? 0); k++) sources.push({ colors: [...COLORS], makes: 1, ready: true, once: true });
      if (c.discardsHand) { rec.events.push(`Wheeled away ${hand.length}`); hand.length = 0; }
      if (c.draws) draw(c.draws, turn, rec.drew);
      if (c.tutor) {
        const got = tutorFor();
        if (got) { library.splice(library.indexOf(got), 1); hand.push(got); seenNames.push(got.name); log.seen[got.name] ??= turn; rec.events.push(`Tutored for ${got.name}`); }
      }
    };

    // Cast in the owner's order while anything can be paid for.
    for (;;) {
      const free = sources.filter((s) => s.ready).reduce((n, s) => n + s.makes, 0);
      const castable = [
        ...hand.filter((c) => c.kind !== 'land').map((c) => ({ c, fromHand: true, cost: c as Pick<SimCard, 'pips' | 'generic'> })),
        ...(!commanderOut && commander ? [{ c: commander, fromHand: false, cost: commanderCost() }] : []),
      ].filter(({ c, cost }) => canPay(cost, sources) && (holding === 0 || c.kind === 'rock' || c.kind === 'dork' || free - (cost.generic + Object.values(cost.pips).reduce((a, b) => a + (b ?? 0), 0)) >= holding));
      if (!castable.length) break;
      const rank = ({ c, fromHand }: { c: SimCard; fromHand: boolean }) => { const step = stepOf(c, fromHand); return -step * 1000 + tieBreak(c, step); };
      const pick = castable.sort((a, b) => rank(b) - rank(a))[0];
      castOne(pick, pick.cost);
    }
    // Held mana: instants at the end of the turn (opponents' turns), cheapest first.
    if (holding) {
      for (;;) {
        const inst = hand.filter((c) => c.kind !== 'land' && c.instant && canPay(c, sources)).sort((a, b) => a.mv - b.mv)[0];
        if (!inst) break;
        castOne({ c: inst, fromHand: true }, inst);
        rec.events.push(`Held mana: cast ${inst.name} at the end of the turn`);
      }
    }
    log.lands.push(lands);
    log.spent.push(spent);
    log.spells.push(spells);
    if (turn === 6) log.landsInHand6 = hand.filter((c) => c.kind === 'land').length;
    states.push({
      turn, mana: manaNow, lands, spells, commanderCast: log.commanderTurn !== null, seen: [...seenNames],
      cast: [...cast.map((c) => c.name), ...(log.commanderTurn !== null && commander ? [commander.name] : [])],
      battlefield: [...battlefield.map((c) => c.name), ...(commanderOut && commander ? [commander.name] : [])],
    });
    // Legacy checks, as the old settings asked them.
    checks.forEach((c, i) => {
      if (met[i] || turn > c.turn) return;
      if (c.kind === 'commander') met[i] = log.commanderTurn !== null && log.commanderTurn <= c.turn;
      else if (c.kind === 'mana') met[i] = turn === c.turn && manaNow >= c.amount;
      else met[i] = (c.how === 'hand' ? hand : cast).some((x) => (c.name ? x.name === c.name || x.name.split(' // ')[0] === c.name : !!c.tag && x.tags.includes(c.tag))) || (c.how === 'hand' && cast.some((x) => (c.name ? x.name === c.name : !!c.tag && x.tags.includes(c.tag))));
    });
    if (log.record) {
      rec.spent = spent;
      rec.hand = hand.map((c) => c.name);
      rec.battlefield = [...(commanderOut && commander ? [commander.name] : []), ...battlefield.filter((c) => c.kind !== 'land').map((c) => c.name)];
      log.record.push(rec);
    }
  }
  log.stuck = hand.filter((c) => c.kind !== 'land').map((c) => c.name);
  log.checks = met;
  log.goals = goalTurns(goals, states, (n) => tagsByName.get(n) ?? []);
  log.goalsAny = goalTurns(goals.map((g) => (g.weight === 'fail' ? g : { ...g, by: opts.turns })), states, (n) => tagsByName.get(n) ?? []);
  log.good = isGoodStart(goals, log.goals);
  return log;
}

// --- many games -----------------------------------------------------------

export interface GoldfishReport {
  games: number;
  /** Share of games the commander was cast by each turn (index 0 = turn 1). */
  commanderBy: number[];
  /** Average turn the commander came down, in games where it did. */
  commanderAverage: number | null;
  /** Share of games with a land drop missed by turn 3, 4 and 5. */
  missedLandBy: { 3: number; 4: number; 5: number };
  /** Share of games with a land drop missed by each turn (index 0 = turn 1). */
  missedByTurn: number[];
  /** Two lands or fewer on turn 4. */
  screw: number;
  /** Three or more lands stuck in hand at the end of turn 6. */
  flood: number;
  /** Average mana available on each turn. */
  manaByTurn: number[];
  /** Average mana value cast by the end of turn 4 and turn 6. */
  spentBy: { 4: number; 6: number };
  /** Average mana value cast by the end of each turn. */
  spentByTurn: number[];
  /** Share of games that cast nothing on each turn. */
  nothingByTurn: number[];
  mulliganRate: number;
  /** Each legacy check, and the share of games it was met in. */
  checks: Array<{ check: Check; share: number }>;
  /** Each goal: the share met by its turn, and the share met by each turn with no deadline (index 0 = turn 1). */
  goals: Array<{ goal: Goal; share: number; byTurn: number[] }>;
  /** Share of games meeting every must goal with no failure: a "good start". Null with no must goal. */
  goodStart: number | null;
  /** Cards most often still in hand at the end, as a share of the games they were drawn in. */
  stuck: Array<{ name: string; share: number }>;
  /** With the table on: average times the commander was removed or countered, and spells countered. */
  commanderLost: number;
  countered: number;
}

export function report(logs: GameLog[], turns: number, goals: Goal[] = [], checks: Check[] = []): GoldfishReport {
  const games = logs.length || 1;
  const share = (f: (l: GameLog) => boolean) => logs.filter(f).length / games;
  const cmdTurns = logs.map((l) => l.commanderTurn).filter((t): t is number => t !== null);
  const stuckCount = new Map<string, number>();
  const drawnCount = new Map<string, number>();
  for (const l of logs) {
    for (const n of new Set(l.stuck)) stuckCount.set(n, (stuckCount.get(n) ?? 0) + 1);
    for (const n of new Set(l.drawn)) drawnCount.set(n, (drawnCount.get(n) ?? 0) + 1);
  }
  const anyGood = logs.some((l) => l.good !== null);
  return {
    games: logs.length,
    commanderBy: Array.from({ length: turns }, (_, t) => share((l) => l.commanderTurn !== null && l.commanderTurn <= t + 1)),
    commanderAverage: cmdTurns.length ? cmdTurns.reduce((a, b) => a + b, 0) / cmdTurns.length : null,
    missedLandBy: {
      3: share((l) => l.lands[2] < 3), 4: share((l) => l.lands[3] < 4), 5: share((l) => l.lands[4] < 5),
    },
    missedByTurn: Array.from({ length: turns }, (_, t) => share((l) => (l.lands[t] ?? 0) < t + 1)),
    screw: share((l) => (l.lands[3] ?? 0) <= 2),
    flood: share((l) => l.landsInHand6 >= 3),
    manaByTurn: Array.from({ length: turns }, (_, t) => logs.reduce((n, l) => n + (l.mana[t] ?? 0), 0) / games),
    spentBy: {
      4: logs.reduce((n, l) => n + l.spent.slice(0, 4).reduce((a, b) => a + b, 0), 0) / games,
      6: logs.reduce((n, l) => n + l.spent.slice(0, 6).reduce((a, b) => a + b, 0), 0) / games,
    },
    spentByTurn: Array.from({ length: turns }, (_, t) => logs.reduce((n, l) => n + l.spent.slice(0, t + 1).reduce((a, b) => a + b, 0), 0) / games),
    nothingByTurn: Array.from({ length: turns }, (_, t) => share((l) => (l.spells[t] ?? 0) === 0)),
    mulliganRate: share((l) => l.mulligans > 0),
    checks: checks.map((check, i) => ({ check, share: share((l) => l.checks[i]) })),
    goals: goals.map((goal, i) => ({
      goal,
      share: share((l) => l.goals[i] !== null),
      byTurn: Array.from({ length: turns }, (_, t) => share((l) => (l.goalsAny[i] ?? null) !== null && l.goalsAny[i]! <= t + 1)),
    })),
    goodStart: anyGood ? share((l) => l.good === true) : null,
    stuck: [...stuckCount.entries()]
      // Only cards drawn often enough to say.
      .filter(([name]) => (drawnCount.get(name) ?? 0) >= games * 0.05)
      .map(([name, n]) => ({ name, share: n / drawnCount.get(name)! }))
      .filter((s) => s.share >= 0.25)
      .sort((a, b) => b.share - a.share)
      .slice(0, 8),
    commanderLost: logs.reduce((n, l) => n + l.commanderLost, 0) / games,
    countered: logs.reduce((n, l) => n + l.countered, 0) / games,
  };
}

/** The options a run's settings give one game. */
export function optionsOf(settings: Partial<GoldfishSettings>, turns = settings.turns ?? 8): GameOptions {
  return {
    turns, mulligan: true, drawFirst: settings.drawFirst ?? true, keep: settings.keep, maxMulligans: settings.maxMulligans,
    freeFirst: settings.freeFirst, bottom: settings.bottom, order: settings.order, hold: settings.hold ?? null, table: settings.table ?? NO_TABLE,
    goals: settings.goals ?? [],
  };
}

/** Play game `g` of a run: its own shuffles and its own table, the same for any deck. */
export function playNth(deck: SimCard[], commander: SimCard | null, seed: number, g: number, opts: GameOptions): GameLog {
  return playGame(deck, commander, rng(gameSeed(seed, g)), { ...opts, tableRand: rng(gameSeed(seed, g, 1)) });
}

/** Play a whole run and keep every game. */
export function playMany(deck: SimCard[], commander: SimCard | null, games: number, seed: number, opts: GameOptions): GameLog[] {
  const logs: GameLog[] = [];
  for (let g = 0; g < games; g++) logs.push(playNth(deck, commander, seed, g, opts));
  return logs;
}

export function goldfish(deck: SimCard[], commander: SimCard | null, games = 2000, seed = 1, turns = 8, settings?: Partial<GoldfishSettings> & { checks?: Check[] }): GoldfishReport {
  const opts = { ...optionsOf(settings ?? {}, turns), checks: settings?.checks ?? [] };
  return report(playMany(deck, commander, games, seed, opts), turns, opts.goals, opts.checks);
}

// --- the best opening hand --------------------------------------------------

/**
 * How good a start is. With goals: how many of them it meets (the must ones
 * count double, a failure takes away), mana spent only breaking ties.
 * Without: the commander early, mana spent by turn four, no land drops missed.
 */
function startScore(logs: GameLog[], goals: Goal[]): number {
  let score = 0;
  for (const l of logs) {
    const spent = l.spent.slice(0, 4).reduce((a, b) => a + b, 0);
    score += goals.length
      ? goals.reduce((n, g, i) => n + (l.goals[i] !== null ? (g.weight === 'must' ? 20 : g.weight === 'fail' ? -15 : 10) : 0), 0) + spent * 0.2
      : spent + (l.commanderTurn ? Math.max(0, 6 - l.commanderTurn) * 2 : 0) - (l.lands[3] < 4 ? 3 : 0);
  }
  return score / logs.length;
}

export interface BestHand {
  cards: string[];
  /** In games from this hand: the commander's average turn, and mana spent by turn four. */
  commanderAverage: number | null;
  spentBy4: number;
  /** Each goal, and how often games from this hand meet it. */
  goals: Array<{ goal: Goal; share: number }>;
  /** Games from this hand that are a good start. */
  goodStart: number | null;
}

/**
 * The strongest opening seven this deck can draw: built a card at a time,
 * keeping the few best partial hands at each step (a beam search), each
 * judged by playing it out against many shuffled libraries.
 */
export function bestHand(deck: SimCard[], commander: SimCard | null, opts: { beam?: number; trials?: number; seed?: number; settings?: Partial<GoldfishSettings> } = {}): BestHand {
  const goals = opts.settings?.goals ?? [];
  const play = { ...optionsOf(opts.settings ?? {}), mulligan: false, table: NO_TABLE };
  const turnsFor = Math.max(5, ...goals.map((g) => g.by));
  const beamWidth = opts.beam ?? 5;
  const trials = opts.trials ?? 40;
  const rand = rng(opts.seed ?? 7);
  // One of each card is enough to choose from.
  const unique = [...new Map(deck.map((c) => [c.name, c])).values()];
  const judge = (hand: SimCard[]) => {
    // Fill a partial hand's empty places from the library, as draws would.
    const logs: GameLog[] = [];
    for (let t = 0; t < trials; t++) {
      const rest = shuffle(deck.filter((c) => !hand.includes(c)), rand);
      const full = [...hand, ...rest.slice(0, 7 - hand.length)];
      logs.push(playGame(deck, commander, rand, { ...play, turns: turnsFor, hand: full }));
    }
    return startScore(logs, goals);
  };
  let beam: Array<{ hand: SimCard[]; score: number }> = [{ hand: [], score: 0 }];
  for (let size = 1; size <= 7; size++) {
    const next: Array<{ hand: SimCard[]; score: number }> = [];
    const tried = new Set<string>();
    for (const { hand } of beam) {
      for (const c of unique) {
        const copies = deck.filter((x) => x.name === c.name).length;
        if (hand.filter((x) => x.name === c.name).length >= copies) continue;
        const pick = deck.find((x) => x.name === c.name && !hand.includes(x))!;
        const h = [...hand, pick];
        const key = h.map((x) => x.name).sort().join('|');
        if (tried.has(key)) continue;
        tried.add(key);
        next.push({ hand: h, score: judge(h) });
      }
    }
    beam = next.sort((a, b) => b.score - a.score).slice(0, beamWidth);
  }
  const best = beam[0].hand;
  const logs = Array.from({ length: 300 }, () => playGame(deck, commander, rand, { ...play, turns: Math.max(6, turnsFor), hand: best }));
  const cmd = logs.map((l) => l.commanderTurn).filter((t): t is number => t !== null);
  const anyGood = logs.some((l) => l.good !== null);
  return {
    cards: best.map((c) => c.name),
    commanderAverage: cmd.length ? cmd.reduce((a, b) => a + b, 0) / cmd.length : null,
    spentBy4: logs.reduce((n, l) => n + l.spent.slice(0, 4).reduce((a, b) => a + b, 0), 0) / logs.length,
    goals: goals.map((goal, i) => ({ goal, share: logs.filter((l) => l.goals[i] !== null).length / logs.length })),
    goodStart: anyGood ? logs.filter((l) => l.good === true).length / logs.length : null,
  };
}

/** How one opening seven plays: games kept from exactly this hand, against the owner's goals. */
export interface HandVerdict { trials: number; goodStart: number | null; goals: Array<{ id: string; share: number }>; commanderAverage: number | null; landsInHand: number }

export function judgeHand(deck: SimCard[], commander: SimCard | null, hand: string[], settings: Partial<GoldfishSettings>, trials = 400, seed = 11): HandVerdict {
  // The hand's cards, one copy each from the deck as named.
  const pool = [...deck];
  const cards: SimCard[] = [];
  for (const n of hand) { const i = pool.findIndex((c) => c.name === n); if (i >= 0) cards.push(pool.splice(i, 1)[0]); }
  const opts = { ...optionsOf(settings), mulligan: false, table: settings.table ?? NO_TABLE, hand: cards };
  const logs: GameLog[] = [];
  for (let t = 0; t < trials; t++) logs.push(playGame(deck, commander, rng(gameSeed(seed, t)), { ...opts, tableRand: rng(gameSeed(seed, t, 1)) }));
  const goals = settings.goals ?? [];
  const cmd = logs.map((l) => l.commanderTurn).filter((x): x is number => x !== null);
  return {
    trials, goodStart: goals.some((g) => g.weight === 'must') ? logs.filter((l) => l.good === true).length / trials : null,
    goals: goals.map((g, i) => ({ id: g.id, share: logs.filter((l) => l.goals[i] !== null).length / trials })),
    commanderAverage: cmd.length ? cmd.reduce((a, b) => a + b, 0) / cmd.length : null,
    landsInHand: cards.filter((c) => c.kind === 'land').length,
  };
}

/** A deck's cards as the simulator sees them, one entry per copy. */
export function simDeck(cards: Array<{ card: ScryfallCard; quantity: number }>, tagsOf: (card: ScryfallCard) => string[] = () => []): SimCard[] {
  return cards.flatMap(({ card, quantity }) => Array.from({ length: quantity }, () => simCard(card, tagsOf(card))));
}

const clampP = (v: unknown, hi = 0.6) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(0, Math.round(v * 100) / 100)) : 0);

/** Settings as sent by the page, kept to what makes sense. Old saved checks become goals. */
export function cleanGoldfishSettings(raw: unknown): GoldfishSettings {
  const r = (raw ?? {}) as Partial<GoldfishSettings> & { checks?: unknown };
  const int = (v: unknown, lo: number, hi: number, d: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : d);
  const order = (Array.isArray(r.order) ? r.order : []).filter((s): s is PlayStep => !!s && (['mana', 'commander', 'draw', 'biggest', 'cheapest'].includes(s.kind) || (s.kind === 'tag' && typeof (s as { tag?: unknown }).tag === 'string')))
    .slice(0, 10);
  const goals = Array.isArray(r.goals) ? cleanGoals(r.goals) : fromLegacy(r.checks);
  const t = (r.table ?? {}) as Partial<Table>;
  const hold = r.hold && typeof r.hold === 'object' ? { mana: int(r.hold.mana, 1, 8, 2), from: int(r.hold.from, 1, 12, 4) } : null;
  return {
    games: [500, 1000, 2000, 5000, 10000].includes(r.games as number) ? r.games! : DEFAULT_SETTINGS.games,
    turns: int(r.turns, 4, 12, DEFAULT_SETTINGS.turns),
    drawFirst: r.drawFirst !== false,
    keep: cleanKeep(r.keep),
    maxMulligans: int(r.maxMulligans, 0, 4, DEFAULT_SETTINGS.maxMulligans),
    freeFirst: r.freeFirst !== false,
    bottom: r.bottom === 'lands' ? 'lands' : 'expensive',
    order: order.length ? order : DEFAULT_ORDER,
    hold,
    table: { removal: clampP(t.removal), counter: clampP(t.counter), wipe: Number.isInteger(t.wipe) && (t.wipe as number) >= 2 && (t.wipe as number) <= 12 ? t.wipe as number : null },
    goals,
    track: r.track === undefined ? DEFAULT_SETTINGS.track : cleanTracks(r.track),
    test: cleanTest(r.test),
  };
}
