import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from './scryfall';
import { bestHand, canPay, gameSeed, goldfish, modelled, optionsOf, playGame, playMany, playNth, rng, simCard, simDeck, NO_TABLE } from './goldfish';
import type { Goal } from './playtest-goals';

const card = (name: string, extra: Partial<ScryfallCard>): ScryfallCard => ({ id: name, name, ...extra }) as ScryfallCard;

const forest = card('Forest', { type_line: 'Basic Land — Forest', produced_mana: ['G'], cmc: 0 });
const island = card('Island', { type_line: 'Basic Land — Island', produced_mana: ['U'], cmc: 0 });
const tapland = card('Thornwood Falls', { type_line: 'Land', produced_mana: ['G', 'U'], oracle_text: 'Thornwood Falls enters tapped.\nWhen it enters, you gain 1 life.\n{T}: Add {G} or {U}.' });
const checkland = card('Hinterland Harbor', { type_line: 'Land', produced_mana: ['G', 'U'], oracle_text: 'Hinterland Harbor enters tapped unless you control a Forest or an Island.' });
const solRing = card('Sol Ring', { type_line: 'Artifact', mana_cost: '{1}', cmc: 1, oracle_text: '{T}: Add {C}{C}.' });
const signet = card('Simic Signet', { type_line: 'Artifact', mana_cost: '{2}', cmc: 2, oracle_text: '{1}, {T}: Add {G}{U}.', produced_mana: ['G', 'U'] });
const elves = card('Llanowar Elves', { type_line: 'Creature — Elf Druid', mana_cost: '{G}', cmc: 1, oracle_text: '{T}: Add {G}.', produced_mana: ['G'] });
const cultivate = card('Cultivate', { type_line: 'Sorcery', mana_cost: '{2}{G}', cmc: 3, oracle_text: 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.' });
const bear = card('Grizzly Bears', { type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2 });
const counter = card('Counterspell', { type_line: 'Instant', mana_cost: '{U}{U}', cmc: 2 });
const big = card('Craterhoof Behemoth', { type_line: 'Creature — Beast', mana_cost: '{5}{G}{G}{G}', cmc: 8 });
const mdfc = card('Turntimber Symbiosis', { type_line: 'Sorcery // Land', mana_cost: '{4}{G}{G}{G}', cmc: 7, card_faces: [
  { name: 'Turntimber Symbiosis', type_line: 'Sorcery', mana_cost: '{4}{G}{G}{G}' },
  { name: 'Turntimber, Serpentine Wood', type_line: 'Land', oracle_text: 'As Turntimber, Serpentine Wood enters, you may pay 3 life. If you don\'t, it enters tapped.' },
] as ScryfallCard['card_faces'] });
const commander = simCard(card('Tatyova, Benthic Druid', { type_line: 'Legendary Creature', mana_cost: '{3}{G}{U}', cmc: 5 }));

describe('reading cards', () => {
  it('sorts lands, rocks, dorks and land ramp', () => {
    expect(simCard(forest)).toMatchObject({ kind: 'land', colors: ['G'], tapped: false });
    expect(simCard(tapland).tapped).toBe(true);
    expect(simCard(checkland).tapped).toBe(false);
    expect(simCard(mdfc).kind).toBe('land');
    expect(simCard(solRing)).toMatchObject({ kind: 'rock', makes: 2 });
    expect(simCard(elves)).toMatchObject({ kind: 'dork', colors: ['G'] });
    expect(simCard(cultivate)).toMatchObject({ kind: 'landRamp', fetches: 1 });
    expect(simCard(counter)).toMatchObject({ kind: 'spell', pips: { U: 2 }, generic: 0 });
  });
});

describe('paying for spells', () => {
  const src = (colors: string[], makes = 1) => ({ colors, makes, ready: true });
  it('needs the right colours, not just enough mana', () => {
    expect(canPay(simCard(counter), [src(['G']), src(['G'])])).toBeNull();
    expect(canPay(simCard(counter), [src(['U']), src(['G', 'U'])])).not.toBeNull();
  });
  it('spends a basic before a dual for a single colour', () => {
    const paid = canPay(simCard(bear), [src(['G', 'U']), src(['G']), src(['G', 'U'])]);
    expect(paid).toContain(1);
    expect(paid).toHaveLength(2);
  });
  it('counts a rock that makes two', () => {
    expect(canPay(simCard(bear), [src(['C'], 2), src(['G'])])).toHaveLength(2);
    expect(canPay(simCard(bear), [src(['C'], 2)])).toBeNull();
  });
});

describe('a game', () => {
  const deck = simDeck([
    { card: forest, quantity: 20 }, { card: island, quantity: 14 }, { card: tapland, quantity: 3 },
    { card: solRing, quantity: 1 }, { card: signet, quantity: 1 }, { card: elves, quantity: 4 }, { card: cultivate, quantity: 4 },
    { card: bear, quantity: 30 }, { card: counter, quantity: 15 }, { card: big, quantity: 7 },
  ]);

  it('plays a land a turn and casts the commander when it can', () => {
    const log = playGame(deck, commander, rng(3), { turns: 8, mulligan: true, drawFirst: true });
    expect(log.lands).toHaveLength(8);
    for (let t = 1; t < 8; t++) expect(log.lands[t]).toBeGreaterThanOrEqual(log.lands[t - 1]);
    expect(log.commanderTurn).not.toBeNull();
  });

  it('is repeatable from a seed', () => {
    expect(goldfish(deck, commander, 200, 9)).toEqual(goldfish(deck, commander, 200, 9));
  });

  it('reports sensible numbers for a normal deck', () => {
    const r = goldfish(deck, commander, 1000, 1);
    expect(r.commanderAverage!).toBeGreaterThan(3);
    expect(r.commanderAverage!).toBeLessThan(6.5);
    expect(r.commanderBy[7]).toBeGreaterThan(0.85);
    expect(r.manaByTurn[2]).toBeGreaterThan(2.5);
    expect(r.missedLandBy[3]).toBeLessThan(0.3);
    expect(r.stuck[0]?.name).toBe('Craterhoof Behemoth');
  });

  it('a land-light deck misses more land drops', () => {
    const light = simDeck([{ card: forest, quantity: 25 }, { card: bear, quantity: 74 }]);
    const heavy = simDeck([{ card: forest, quantity: 40 }, { card: bear, quantity: 59 }]);
    expect(goldfish(light, null, 600, 2).missedLandBy[4]).toBeGreaterThan(goldfish(heavy, null, 600, 2).missedLandBy[4]);
  });
});

describe('the best hand', () => {
  it('picks lands and early mana over expensive cards', () => {
    const deck = simDeck([
      { card: forest, quantity: 20 }, { card: island, quantity: 16 }, { card: solRing, quantity: 1 }, { card: elves, quantity: 2 },
      { card: bear, quantity: 20 }, { card: big, quantity: 20 }, { card: counter, quantity: 20 },
    ]);
    const best = bestHand(deck, commander, { beam: 3, trials: 15 });
    expect(best.cards).toHaveLength(7);
    expect(best.cards).toContain('Sol Ring');
    expect(best.cards).not.toContain('Craterhoof Behemoth');
    const lands = best.cards.filter((n) => n === 'Forest' || n === 'Island').length;
    expect(lands).toBeGreaterThanOrEqual(2);
    expect(lands).toBeLessThanOrEqual(5);
    expect(best.commanderAverage!).toBeLessThan(4);
  });
});

describe('the owner\'s settings', () => {
  const tagged = (card: ScryfallCard, tags: string[]) => simCard(card, tags);
  // All green, so a deck of Forests can cast everything.
  const outlet = card('Wild Discard', { type_line: 'Sorcery', mana_cost: '{G}', cmc: 1 });
  const commander = simCard(card('Green Boss', { type_line: 'Legendary Creature', mana_cost: '{3}{G}', cmc: 4 }));
  const deck = [
    ...simDeck([{ card: forest, quantity: 37 }, { card: bear, quantity: 50 }]),
    ...Array.from({ length: 12 }, () => tagged(outlet, ['Discard outlet'])),
  ];

  const goal = (id: string, conds: Goal['conds'], by: number, weight: Goal['weight'] = 'must', extra: Partial<Goal> = {}): Goal => ({ id, conds, join: 'all', by, weight, ...extra });

  it('checks goals each game, and a good start is every must goal', () => {
    const r = goldfish(deck, commander, 400, 3, 6, {
      goals: [
        goal('cmd', [{ kind: 'commander' }], 6),
        goal('mana', [{ kind: 'mana', amount: 4 }], 4),
        goal('hand', [{ kind: 'cards', tag: 'Discard outlet', atLeast: 1, zone: 'hand' }], 3, 'nice'),
        goal('cast', [{ kind: 'cards', tag: 'Discard outlet', atLeast: 1, zone: 'cast' }], 3, 'nice'),
      ],
    });
    const [cmd, mana, inHand, cast] = r.goals.map((c) => c.share);
    // Twelve outlets in 99, eleven cards seen by turn 3 (seven plus a draw a turn): about 79%.
    expect(inHand).toBeGreaterThan(0.7);
    expect(inHand).toBeLessThan(0.88);
    expect(cast).toBeLessThanOrEqual(inHand);
    expect(r.goodStart!).toBeLessThanOrEqual(Math.min(cmd, mana));
    expect(r.goodStart!).toBeGreaterThan(0);
    // By-turn curves rise to the share at the goal's turn.
    expect(r.goals[0].byTurn[5]).toBeCloseTo(cmd);
    // Past its turn a goal's curve keeps rising: the mana goal is met more often by turn 6 than by its turn 4.
    expect(r.goals[1].byTurn[5]).toBeGreaterThanOrEqual(mana);
    for (let t = 1; t < 6; t++) expect(r.goals[0].byTurn[t]).toBeGreaterThanOrEqual(r.goals[0].byTurn[t - 1]);
  });

  it('still reads the old goal shape', () => {
    const r = goldfish(deck, commander, 200, 3, 6, { checks: [{ kind: 'commander', turn: 6, good: true }] });
    expect(r.checks[0].share).toBeGreaterThan(0.5);
  });

  it('casts what the order puts first', () => {
    const g = [goal('c', [{ kind: 'cards', tag: 'Discard outlet', atLeast: 1, zone: 'cast' }], 2)];
    const first = goldfish(deck, commander, 300, 5, 4, { order: [{ kind: 'tag', tag: 'Discard outlet' }, { kind: 'biggest' }], goals: g });
    const last = goldfish(deck, commander, 300, 5, 4, { order: [{ kind: 'biggest' }], goals: g });
    expect(first.goals[0].share).toBeGreaterThan(last.goals[0].share);
  });

  it('mulligans by the keep rule', () => {
    const loose = goldfish(deck, commander, 400, 2, 4, { keep: { lands: [0, 7], needs: [] } });
    const strict = goldfish(deck, commander, 400, 2, 4, { keep: { lands: [3, 4], needs: [{ tag: 'Discard outlet', atLeast: 1 }] } });
    expect(loose.mulliganRate).toBe(0);
    expect(strict.mulliganRate).toBeGreaterThan(0.5);
  });

  it('keeps sent settings to what makes sense, and old checks become goals', async () => {
    const { cleanGoldfishSettings } = await import('./goldfish');
    const s = cleanGoldfishSettings({ games: 7, turns: 99, order: [{ kind: 'tag' }, { kind: 'mana' }], checks: [{ kind: 'mana', amount: 5, turn: 40 }, { kind: 'card', tag: 'Ramp', how: 'cast', turn: 3, good: 1 }] });
    expect([s.games, s.turns, s.order]).toEqual([2000, 8, [{ kind: 'mana' }]]);
    expect(s.goals).toEqual([{ id: 'old1', conds: [{ kind: 'cards', tag: 'Ramp', atLeast: 1, zone: 'cast' }], join: 'all', by: 3, weight: 'must' }]);
    expect(s.table).toEqual({ removal: 0, counter: 0, wipe: null });
    expect(cleanGoldfishSettings({ table: { removal: 3, counter: 0.15, wipe: 1 } }).table).toEqual({ removal: 0.6, counter: 0.15, wipe: null });
  });
});

describe('judging one hand', () => {
  it('a hand with lands and early mana beats a hand of big spells', async () => {
    const { judgeHand } = await import('./goldfish');
    const deck = simDeck([{ card: forest, quantity: 36 }, { card: elves, quantity: 8 }, { card: bear, quantity: 40 }, { card: big, quantity: 15 }]);
    const goals: Goal[] = [{ id: 'm', conds: [{ kind: 'mana', amount: 5 }], join: 'all', by: 5, weight: 'must' }];
    const good = judgeHand(deck, null, ['Forest', 'Forest', 'Forest', 'Llanowar Elves', 'Llanowar Elves', 'Grizzly Bears', 'Grizzly Bears'], { goals, turns: 6 }, 200);
    const bad = judgeHand(deck, null, ['Forest', 'Craterhoof Behemoth', 'Craterhoof Behemoth', 'Craterhoof Behemoth', 'Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears'], { goals, turns: 6 }, 200);
    expect(good.goodStart!).toBeGreaterThan(bad.goodStart! + 0.3);
    expect([good.landsInHand, bad.landsInHand]).toEqual([3, 1]);
  });
});

describe('what cards do', () => {
  const arcane = card('Arcane Signet', { type_line: 'Artifact', mana_cost: '{2}', cmc: 2, oracle_text: "{T}: Add one mana of any color in your commander's color identity." });
  const divination = card('Divination', { type_line: 'Sorcery', mana_cost: '{2}{U}', cmc: 3, oracle_text: 'Draw two cards.' });
  const arena = card('Phyrexian Arena', { type_line: 'Enchantment', mana_cost: '{1}{B}{B}', cmc: 3, oracle_text: 'At the beginning of your upkeep, you draw a card and you lose 1 life.' });
  const tutor = card('Demonic Tutor', { type_line: 'Sorcery', mana_cost: '{1}{B}', cmc: 2, oracle_text: 'Search your library for a card, put that card into your hand, then shuffle.' });
  const ritual = card('Dark Ritual', { type_line: 'Instant', mana_cost: '{B}', cmc: 1, oracle_text: 'Add {B}{B}{B}.' });
  const treasure = card('Big Score', { type_line: 'Instant', mana_cost: '{3}{R}', cmc: 4, oracle_text: 'As an additional cost to cast this spell, discard a card.\nDraw two cards and create two Treasure tokens.' });
  const wheel = card('Wheel of Fortune', { type_line: 'Sorcery', mana_cost: '{2}{R}', cmc: 3, oracle_text: 'Each player discards their hand, then draws seven cards.' });

  it('reads a Signet that makes any colour of the commander as a rock', () => {
    expect(simCard(arcane)).toMatchObject({ kind: 'rock', makes: 1, colors: ['W', 'U', 'B', 'R', 'G'] });
  });
  it('reads draw, engines, tutors, rituals, Treasures and wheels', () => {
    expect(simCard(divination)).toMatchObject({ kind: 'spell', draws: 2 });
    expect(simCard(arena)).toMatchObject({ engine: true, permanent: true });
    expect(simCard(tutor)).toMatchObject({ tutor: true });
    expect(simCard(ritual)).toMatchObject({ ritual: 3, instant: true });
    expect(simCard(treasure)).toMatchObject({ draws: 2, treasures: 2 });
    expect(simCard(wheel)).toMatchObject({ draws: 7, discardsHand: true });
    expect(modelled(simCard(bear))).toBe(false);
    expect(modelled(simCard(divination))).toBe(true);
  });

  it('draws more cards with draw spells in the deck', () => {
    const lean = simDeck([{ card: island, quantity: 38 }, { card: bear, quantity: 61 }]);
    const drawing = simDeck([{ card: island, quantity: 38 }, { card: bear, quantity: 41 }, { card: divination, quantity: 20 }]);
    const seen = (d: typeof lean) => playMany(d, null, 200, 4, optionsOf({ turns: 6 })).reduce((n, l) => n + l.drawn.length, 0) / 200;
    expect(seen(drawing)).toBeGreaterThan(seen(lean) + 1);
  });

  it('a tutor fetches the card a goal is missing', () => {
    const key = card('The Key', { type_line: 'Artifact', mana_cost: '{3}', cmc: 3 });
    const base = [{ card: island, quantity: 38 }, { card: bear, quantity: 50 }, { card: key, quantity: 1 }];
    const g: Goal[] = [{ id: 'k', conds: [{ kind: 'cards', names: ['The Key'], atLeast: 1, zone: 'hand' }], join: 'all', by: 5, weight: 'must' }];
    const without = goldfish(simDeck([...base, { card: bear, quantity: 10 }]), null, 300, 2, 6, { goals: g });
    const withTutors = goldfish(simDeck([...base, { card: card('Any Tutor', { type_line: 'Sorcery', mana_cost: '{1}{U}', cmc: 2, oracle_text: 'Search your library for a card, put it into your hand, then shuffle.' }), quantity: 10 }]), null, 300, 2, 6, { goals: g });
    expect(withTutors.goals[0].share).toBeGreaterThan(without.goals[0].share + 0.15);
  });

  it('the table removes the commander, which comes back with its tax', () => {
    const deck = simDeck([{ card: forest, quantity: 20 }, { card: island, quantity: 18 }, { card: bear, quantity: 61 }]);
    const calm = goldfish(deck, commander, 300, 6, 8, {});
    const rough = goldfish(deck, commander, 300, 6, 8, { table: { removal: 0.5, counter: 0, wipe: null } });
    expect(calm.commanderLost).toBe(0);
    expect(rough.commanderLost).toBeGreaterThan(0.5);
    // The commander is cast first on the same turn either way: removal comes later.
    expect(rough.commanderBy[4]).toBeCloseTo(calm.commanderBy[4], 1);
  });

  it('holding mana up casts instants at the end of the turn and spends less on its own turn', () => {
    const deck = simDeck([{ card: island, quantity: 38 }, { card: bear, quantity: 31 }, { card: counter, quantity: 30 }]);
    const tapOut = playMany(deck, null, 200, 3, optionsOf({ turns: 8 }));
    const hold = playMany(deck, null, 200, 3, optionsOf({ turns: 8, hold: { mana: 2, from: 3 } }));
    const counters = (ls: typeof hold) => ls.reduce((n, l) => n + l.spells.slice(2).reduce((a, b) => a + b, 0), 0);
    expect(counters(hold)).toBeGreaterThan(0);
    expect(hold[0].mana).toEqual(tapOut[0].mana);
  });

  it('gives each game its own seed, the same for any deck', () => {
    expect(gameSeed(1, 5)).toBe(gameSeed(1, 5));
    expect(gameSeed(1, 5)).not.toBe(gameSeed(1, 6));
    expect(gameSeed(1, 5, 1)).not.toBe(gameSeed(1, 5));
    const deck = simDeck([{ card: forest, quantity: 38 }, { card: bear, quantity: 61 }]);
    expect(playNth(deck, null, 1, 7, optionsOf({ turns: 5 }))).toEqual(playNth(deck, null, 1, 7, optionsOf({ turns: 5 })));
  });

  it('keeps a turn-by-turn record when asked', () => {
    const deck = simDeck([{ card: forest, quantity: 38 }, { card: bear, quantity: 61 }]);
    const log = playNth(deck, commander, 1, 0, { ...optionsOf({ turns: 5 }), record: true, table: NO_TABLE });
    expect(log.record).toHaveLength(5);
    expect(log.record![0].land).toBe('Forest');
  });
});
