import { describe, expect, it } from 'vitest';

import { cleanGoals, describeGoal, fromLegacy, goalTurns, goodStart, startingGoals, type Goal, type TurnState } from './playtest-goals';

const st = (turn: number, s: Partial<TurnState> = {}): TurnState => ({ turn, mana: turn, lands: turn, spells: 1, commanderCast: false, seen: [], cast: [], battlefield: [], ...s });
const tags = (n: string) => (n === 'Opt' || n === 'Brainstorm' ? ['Card draw'] : []);
const g = (conds: Goal['conds'], by: number, extra: Partial<Goal> = {}): Goal => ({ id: 'x', conds, join: 'all', by, weight: 'must', ...extra });

describe('reading goals as sentences', () => {
  it('says each kind plainly', () => {
    expect(describeGoal(g([{ kind: 'commander' }], 5), 'Fire Lord Azula')).toBe('Fire Lord Azula cast by turn 5');
    expect(describeGoal(g([{ kind: 'mana', amount: 5 }], 4))).toBe('5 mana by turn 4');
    expect(describeGoal(g([{ kind: 'cards', tag: 'Card draw', atLeast: 1, zone: 'hand' }], 3))).toBe('a card tagged Card draw in hand by turn 3');
    expect(describeGoal(g([{ kind: 'cards', names: ['Longshot', 'Archmage of Runes'], atLeast: 1, zone: 'battlefield' }], 6))).toBe('any of Longshot or Archmage of Runes on the battlefield by turn 6');
    expect(describeGoal(g([{ kind: 'nothing' }], 4, { weight: 'fail', from: 2 }))).toBe('casting nothing on a turn, turns 2–4');
    expect(describeGoal(g([{ kind: 'commander' }, { kind: 'cards', tag: 'Protection', atLeast: 1, zone: 'hand' }], 6, { sameTurn: true }), 'Azula'))
      .toBe('Azula cast and a card tagged Protection in hand on the same turn by turn 6');
  });
});

describe('checking a game', () => {
  const states = [
    st(1, { seen: ['Island', 'Opt'] }),
    st(2, { seen: ['Island', 'Opt', 'Sol Ring'], cast: ['Opt'], spells: 0 }),
    st(3, { seen: ['Island', 'Opt', 'Sol Ring', 'Brainstorm'], cast: ['Opt', 'Sol Ring'], battlefield: ['Sol Ring'], mana: 5 }),
    st(4, { commanderCast: true, cast: ['Opt', 'Sol Ring', 'Azula'], battlefield: ['Sol Ring', 'Azula'], spells: 3 }),
  ];
  it('finds the turn each goal was met', () => {
    expect(goalTurns([
      g([{ kind: 'mana', amount: 5 }], 4),
      g([{ kind: 'commander' }], 3),
      g([{ kind: 'cards', tag: 'Card draw', atLeast: 2, zone: 'hand' }], 4),
      g([{ kind: 'cards', names: ['Sol Ring'], atLeast: 1, zone: 'battlefield' }], 4),
      g([{ kind: 'spells', atLeast: 3 }], 4),
    ], states, tags)).toEqual([3, null, 3, 3, 4]);
  });
  it('joins conditions by all, any, or on the same turn', () => {
    const cmd = { kind: 'commander' } as const;
    const mana5 = { kind: 'mana', amount: 5 } as const;
    expect(goalTurns([g([cmd, mana5], 4)], states, tags)).toEqual([4]);
    expect(goalTurns([g([cmd, mana5], 4, { join: 'any' })], states, tags)).toEqual([3]);
    // Five mana only on turn 3, the commander only on turn 4: never on the same turn.
    expect(goalTurns([g([cmd, mana5], 4, { sameTurn: true })], states, tags)).toEqual([null]);
  });
  it('counts a failure only inside its window', () => {
    expect(goalTurns([g([{ kind: 'nothing' }], 4, { weight: 'fail', from: 2 })], states, tags)).toEqual([2]);
    expect(goalTurns([g([{ kind: 'nothing' }], 4, { weight: 'fail', from: 3 })], states, tags)).toEqual([null]);
  });
  it('a good start is every must goal and no failure', () => {
    const goals = [g([{ kind: 'commander' }], 4), g([{ kind: 'nothing' }], 4, { weight: 'fail', from: 2 }), g([{ kind: 'mana', amount: 9 }], 4, { weight: 'nice' })];
    expect(goodStart(goals, [4, null, null])).toBe(true);
    expect(goodStart(goals, [4, 2, null])).toBe(false);
    expect(goodStart(goals, [null, null, 3])).toBe(false);
    expect(goodStart([goals[2]], [3])).toBeNull();
  });
});

describe('keeping goals sane', () => {
  it('drops what makes no sense and gives every goal its own id', () => {
    const out = cleanGoals([
      { id: 'a', conds: [{ kind: 'mana', amount: 99 }], by: 3 },
      { id: 'a', conds: [{ kind: 'commander' }], by: 4, weight: 'odd' },
      { id: 'a', conds: [{ kind: 'cards', names: ['Opt'], zone: 'library' }], by: 3, weight: 'nice', from: 9 },
      { conds: [], by: 3 },
    ]);
    expect(out).toEqual([
      { id: 'a', conds: [{ kind: 'commander' }], join: 'all', by: 4, weight: 'must' },
      { id: 'a-1', conds: [{ kind: 'cards', names: ['Opt'], atLeast: 1, zone: 'hand' }], join: 'all', by: 3, weight: 'nice' },
    ]);
  });
  it('turns the old checks into goals', () => {
    expect(fromLegacy([{ kind: 'commander', turn: 5, good: true }, { kind: 'mana', amount: 4, turn: 4 }])).toEqual([
      { id: 'old0', conds: [{ kind: 'commander' }], join: 'all', by: 5, weight: 'must' },
      { id: 'old1', conds: [{ kind: 'mana', amount: 4 }], join: 'all', by: 4, weight: 'nice' },
    ]);
  });
});

describe('the first goals, from the Plan', () => {
  it('puts the commander on curve and the flip turn on time, with key cards and no blank turns', () => {
    const goals = startingGoals({ commander: { name: 'Fire Lord Azula', mv: 4 }, flip: 4, keyCards: ['Fire Lord Azula', 'Longshot, Rebel Bowman'], wins: [], tags: ['Card draw'] });
    expect(goals.map((x) => [x.id, x.weight, x.by])).toEqual([
      ['plan-commander', 'must', 5], ['plan-flip', 'must', 4], ['plan-draw', 'nice', 3], ['plan-key', 'nice', 6], ['plan-blank', 'fail', 4],
    ]);
    expect(goals.find((x) => x.id === 'plan-key')!.conds).toEqual([{ kind: 'cards', names: ['Longshot, Rebel Bowman'], atLeast: 1, zone: 'cast' }]);
  });
  it('leaves out what the deck has nothing for', () => {
    expect(startingGoals({ commander: null, flip: 3, keyCards: [], wins: [], tags: [] }).map((x) => x.id)).toEqual(['plan-flip', 'plan-blank']);
  });
});
