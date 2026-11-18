import { describe, expect, it } from 'vitest';

import { parseSuggestions, suggestionText } from './playtest-help';
import type { Goal } from './playtest-goals';

const deck = new Set(['Fire Lord Azula', 'Longshot, Rebel Bowman', 'Archmage of Runes', 'Swiftfoot Boots']);
const tags = new Set(['Card draw', 'Protection', 'Ramp']);
const have: Goal[] = [{ id: 'plan-commander', conds: [{ kind: 'commander' }], join: 'all', by: 5, weight: 'must' }];

describe('what the ✦ helper may suggest', () => {
  it('keeps goals that name real cards and tags, and drops the rest', () => {
    const out = parseSuggestions({
      read: 'Check that an engine lands and Azula survives.',
      suggestions: [
        { type: 'goal', goal: { conds: [{ kind: 'cards', names: ['Longshot, Rebel Bowman', 'Archmage of Runes', 'Made Up Card'], atLeast: 1, zone: 'battlefield' }], by: 6, weight: 'nice' }, why: 'Every win came after one landed.' },
        { type: 'goal', goal: { conds: [{ kind: 'cards', names: ['Not In The Deck'], atLeast: 1, zone: 'hand' }], by: 3 }, why: 'Invented.' },
        { type: 'goal', goal: { conds: [{ kind: 'cards', tag: 'Discard outlet', atLeast: 1, zone: 'hand' }], by: 3 }, why: 'From the deck name.' },
        { type: 'goal', goal: { conds: [{ kind: 'commander' }], by: 5 }, why: 'Already there.' },
        { type: 'goal', goal: { conds: [{ kind: 'commander' }, { kind: 'cards', tag: 'Protection', atLeast: 1, zone: 'hand' }], sameTurn: true, by: 6 }, why: 'She dies a lot.' },
        { type: 'goal', goal: { conds: [{ kind: 'mana', amount: 5 }], by: 4 }, why: '' },
      ],
    }, deck, tags, have, [], 'Fire Lord Azula');
    expect(out.read).toBe('Check that an engine lands and Azula survives.');
    expect(out.suggestions.map((s) => suggestionText(s, 'Fire Lord Azula'))).toEqual([
      'Goal: any of Longshot, Rebel Bowman or Archmage of Runes on the battlefield by turn 6 (nice to have)',
      'Goal: Fire Lord Azula cast and a card tagged Protection in hand on the same turn by turn 6',
    ]);
    expect(out.suggestions.every((s) => s.type !== 'goal' || s.goal.source === 'ai')).toBe(true);
  });

  it('reads pilots, keep rules and the table, and never repeats a Not-for-me', () => {
    const out = parseSuggestions({
      suggestions: [
        { type: 'pilot', pilot: 'hold', holdMana: 2, holdFrom: 5, why: 'Nine counterspells.' },
        { type: 'pilot', pilot: 'teleport', why: 'Not a pilot.' },
        { type: 'keep', lands: [3, 5], needs: [{ tag: 'Ramp', atLeast: 1 }, { tag: 'Nonsense', atLeast: 1 }], why: 'Needs early mana.' },
        { type: 'table', removal: 0.2, counter: 0.1, wipe: 6, why: 'Azula is a magnet.' },
        { type: 'table', removal: 0, counter: 0, wipe: null, why: 'Nothing.' },
      ],
    }, deck, tags, [], ['How it plays: Hold up mana, keeping 2 mana open from turn 5'], null);
    expect(out.suggestions.map((s) => s.type)).toEqual(['keep', 'table']);
    expect(out.suggestions[0]).toMatchObject({ keep: { lands: [3, 5], needs: [{ tag: 'Ramp', atLeast: 1 }] } });
    expect(out.suggestions[1]).toMatchObject({ table: { removal: 0.2, counter: 0.1, wipe: 6 } });
  });

  it('suggests numbers to watch that aren\'t pinned yet', () => {
    const out = parseSuggestions({ suggestions: [
      { type: 'track', kind: 'missedLand', turn: 3, why: 'A cheap deck that needs its third land.' },
      { type: 'track', kind: 'stuck', why: 'Already pinned.' },
      { type: 'track', kind: 'nonsense', why: 'Not a number.' },
    ] }, deck, tags, [], [], null, [{ kind: 'stuck' }]);
    expect(out.suggestions.map((s) => suggestionText(s, null))).toEqual(['Watch: Missed a land drop by turn 3']);
  });

  it('stops at six', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ type: 'goal', goal: { conds: [{ kind: 'mana', amount: i + 2 }], by: 8 }, why: `Mana ${i}` }));
    expect(parseSuggestions({ suggestions: many }, deck, tags, [], [], null).suggestions).toHaveLength(6);
  });
});
