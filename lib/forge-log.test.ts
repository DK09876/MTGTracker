import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { forgeStats, parseForgeLog, wilson } from './forge-log';

// A real one-on-one game from Forge 2.0.16: the owner's Azula Madness against Azula Storm (sample).
const log = readFileSync(join(__dirname, 'fixtures', 'forge-1v1.log'), 'utf8');
const decks: Array<{ key: string; commander: string; types: Record<string, string> }> = [
  { key: 'AzulaMadness', commander: 'Fire Lord Azula', types: { 'Fire Lord Azula': 'Legendary Creature — Human Noble', 'Swiftfoot Boots': 'Artifact — Equipment', 'Sol Ring': 'Artifact' } },
  { key: 'AzulaStormsample', commander: 'Fire Lord Azula', types: { 'Fire Lord Azula': 'Legendary Creature — Human Noble' } },
];

describe('reading a Forge log', () => {
  const games = parseForgeLog(log, decks);
  it('finds the game, its winner, how it ended and its rounds', () => {
    expect(games).toHaveLength(1);
    expect(games[0].winner).toBe('AzulaMadness');
    expect(games[0].first).toBe('AzulaMadness');
    expect(games[0].ko).toEqual([{ deck: 'AzulaStormsample', round: 12, cause: 'commander damage', by: 'AzulaMadness' }]);
    expect(games[0].rounds).toBe(12);
  });
  it('tells the two Azulas apart by who cast each', () => {
    expect(games[0].commander.AzulaMadness.casts).toBeGreaterThan(0);
    expect(games[0].cmdDmg.AzulaMadness).toBeGreaterThanOrEqual(21);
    expect(games[0].cmdDmg.AzulaStormsample).toBeLessThan(21);
    expect(games[0].casts.AzulaMadness['Swiftfoot Boots']).toBe(1);
  });
  it('keeps life by round and the turns', () => {
    expect(games[0].life.AzulaStormsample[0]).toBe(40);
    expect(games[0].life.AzulaStormsample.length).toBe(12);
    expect(games[0].turns.length).toBeGreaterThan(20);
    expect(games[0].turns.some((t) => t.land)).toBe(true);
  });
  it('adds up per deck', () => {
    const s = forgeStats(games, ['AzulaMadness', 'AzulaStormsample']);
    expect(s.decks[0]).toMatchObject({ wins: 1, wentFirst: 1, knockouts: 1 });
    expect(s.kills).toEqual([{ out: 'AzulaStormsample', by: 'AzulaMadness', n: 1 }]);
  });
  it('gives a range for a share', () => {
    const [lo, hi] = wilson(14, 20);
    expect(lo).toBeCloseTo(0.481, 2);
    expect(hi).toBeCloseTo(0.855, 2);
  });
});
