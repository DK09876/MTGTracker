import { describe, expect, it } from 'vitest';

import { optionsOf, playMany, report, simDeck } from './goldfish';
import type { Goal } from './playtest-goals';
import type { ScryfallCard } from './scryfall';
import { answer, cardImpact, compare, inTen, measures, pairedDiff, swapped, typicalSpell, withLands } from './playtest-stats';

const card = (name: string, extra: Partial<ScryfallCard>): ScryfallCard => ({ id: name, name, ...extra }) as ScryfallCard;
const forest = card('Forest', { type_line: 'Basic Land — Forest', produced_mana: ['G'], cmc: 0 });
const bear = card('Grizzly Bears', { type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2 });
const big = card('Craterhoof Behemoth', { type_line: 'Creature — Beast', mana_cost: '{5}{G}{G}{G}', cmc: 8 });
const elves = card('Llanowar Elves', { type_line: 'Creature — Elf Druid', mana_cost: '{G}', cmc: 1, oracle_text: '{T}: Add {G}.', produced_mana: ['G'] });
const goals: Goal[] = [{ id: 'm', conds: [{ kind: 'mana', amount: 5 }], join: 'all', by: 5, weight: 'must' }];

describe('plain words', () => {
  it('says shares as out of ten', () => {
    expect([inTen(0.2), inTen(0.97), inTen(0.01), inTen(0.04 + 0.02)]).toEqual(['about 2 in 10', 'almost always', 'rarely', 'about 1 in 10']);
  });
  it('leads with a status and the usual miss', () => {
    const deck = simDeck([{ card: forest, quantity: 30 }, { card: bear, quantity: 69 }]);
    const r = report(playMany(deck, null, 400, 1, optionsOf({ turns: 6, goals })), 6, goals);
    const a = answer(r, null, () => '5 mana by turn 5');
    expect(a.status).not.toBe('none');
    expect(a.line).toMatch(/^Gets going the way you want (about \d in 10|almost always|rarely) games\.$/);
    if (r.goodStart! < 0.9) expect(a.miss).toMatch(/5 mana by turn 5/);
    expect(answer({ ...r, goodStart: null }).status).toBe('none');
  });
});

describe('comparing', () => {
  it('calls a difference only when its range clears zero', () => {
    expect(pairedDiff([0, 0, 0, 0], [1, 1, 1, 1]).verdict).toBe('better');
    expect(pairedDiff([0, 1, 0, 1], [1, 0, 1, 0]).verdict).toBe('same');
    expect(pairedDiff([5, 5, 5], [6, 6, 6], false).verdict).toBe('worse');
  });
  it('the same deck against itself is no different, game for game', () => {
    const deck = simDeck([{ card: forest, quantity: 36 }, { card: bear, quantity: 63 }]);
    const a = playMany(deck, null, 300, 3, optionsOf({ turns: 6, goals }));
    const b = playMany([...deck], null, 300, 3, optionsOf({ turns: 6, goals }));
    for (const row of compare(a, b, measures(goals, 6, false, () => 'g'))) { expect(row.diff.mean).toBe(0); expect(row.diff.verdict).toBe('same'); }
  });
  it('sees more ramp as better on a mana goal', () => {
    const base = simDeck([{ card: forest, quantity: 36 }, { card: bear, quantity: 63 }]);
    const ramp = simDeck([{ card: forest, quantity: 36 }, { card: bear, quantity: 51 }, { card: elves, quantity: 12 }]);
    const ms = measures(goals, 6, false, () => 'g');
    const rows = compare(playMany(base, null, 800, 2, optionsOf({ turns: 6, goals })), playMany(ramp, null, 800, 2, optionsOf({ turns: 6, goals })), ms);
    expect(rows.find((r) => r.id === 'good')!.diff.verdict).toBe('better');
  });
});

describe('changing the deck', () => {
  const deck = simDeck([{ card: forest, quantity: 36 }, { card: bear, quantity: 60 }, { card: big, quantity: 3 }]);
  it('more lands replace the most expensive spells; fewer become a typical spell', () => {
    const more = withLands(deck, 2);
    expect(more.filter((c) => c.kind === 'land')).toHaveLength(38);
    expect(more.filter((c) => c.name === 'Craterhoof Behemoth')).toHaveLength(1);
    const fewer = withLands(deck, -3);
    expect(fewer.filter((c) => c.kind === 'land')).toHaveLength(33);
    expect(fewer.filter((c) => c.name === 'A typical spell')).toHaveLength(3);
    expect(typicalSpell(deck).mv).toBe(2);
    expect(withLands(deck, 2, new Set(['Craterhoof Behemoth'])).filter((c) => c.name === 'Craterhoof Behemoth')).toHaveLength(3);
  });
  it('a swap keeps the size and the place in the deck', () => {
    const s = swapped(deck, 'Craterhoof Behemoth', simDeck([{ card: elves, quantity: 1 }])[0])!;
    expect(s).toHaveLength(deck.length);
    expect(s.indexOf(s.find((c) => c.name === 'Llanowar Elves')!)).toBe(deck.findIndex((c) => c.name === 'Craterhoof Behemoth'));
    expect(swapped(deck, 'Nothing', deck[0])).toBeNull();
  });
  it('a card that makes mana helps a mana goal when drawn early', () => {
    const d = simDeck([{ card: forest, quantity: 34 }, { card: bear, quantity: 60 }, { card: elves, quantity: 1 }, { card: big, quantity: 4 }]);
    const logs = playMany(d, null, 3000, 5, optionsOf({ turns: 6, goals }));
    const elf = cardImpact(logs, d, 3, 100).find((c) => c.name === 'Llanowar Elves');
    expect(elf).toBeDefined();
    expect(elf!.delta).toBeGreaterThan(0);
  });
});
