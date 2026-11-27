import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mtg-forge-'));
  vi.stubEnv('MTG_DB_PATH', join(dir, 'mtg.db'));
  // No Forge on "this server": games go to a runner.
  vi.stubEnv('MTG_FORGE_DIR', join(dir, 'no-forge'));
  vi.stubEnv('MTG_FORGE_TOKEN', 'runner-secret');
  vi.resetModules();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('a Forge runner', () => {
  it('needs the same token as the server', async () => {
    const { runnerAllowed } = await import('./forge');
    expect(runnerAllowed('Bearer runner-secret')).toBe(true);
    expect(runnerAllowed('Bearer wrong')).toBe(false);
    expect(runnerAllowed(null)).toBe(false);
    vi.stubEnv('MTG_FORGE_TOKEN', '');
    expect(runnerAllowed('Bearer ')).toBe(false);
  });

  it('is online for 90 seconds after hello, and the server says so', async () => {
    const { forgeStatus, runnerHello } = await import('./forge');
    expect(forgeStatus()).toMatchObject({ ready: false });
    runnerHello("DK's MacBook", {});
    expect(forgeStatus()).toMatchObject({ ready: true, where: 'runner', runner: { name: "DK's MacBook" } });
  });

  it('takes the oldest waiting table once, reports progress, and hands back its games', async () => {
    const { database } = await import('./db');
    const { forgeRun, runnerClaim, runnerProgress, runnerResult } = await import('./forge');
    const { forgeStatus } = await import('./forge');
    forgeStatus(); // makes the tables
    const decks = [{ id: 'a', name: 'Deck A', commander: null, key: 'D0' }, { id: 'b', name: 'Deck B', commander: null, key: 'D1' }];
    const table = decks.map((d) => ({ key: d.key, dck: `[metadata]\nName=${d.key}`, info: { key: d.key, commander: '', types: {} } }));
    database().run('INSERT INTO forge_runs (id, listId, profileId, at, status, games, decks, tableDecks, done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
      ['run1', 'list1', 'dk', new Date().toISOString(), 'queued', 2, JSON.stringify(decks), JSON.stringify(table)]);
    const got = runnerClaim('Mac');
    expect(got).toMatchObject({ id: 'run1', games: 2 });
    expect(got!.decks.map((d) => d.key)).toEqual(['D0', 'D1']);
    expect(runnerClaim('Another')).toBeNull();
    runnerProgress('run1', 1);
    const game = { first: 'D0', winner: 'D0', rounds: 8, ms: 1000, draw: false, ko: [{ deck: 'D1', round: 8, cause: 'life', by: 'D0' }], commander: {}, dmg: { D0: 40, D1: 0 }, cmdDmg: {}, landsBy4: { D0: 4, D1: 3 }, casts: {}, life: {}, turns: [] };
    expect(runnerResult('nope', [game])).toBe(false);
    expect(runnerResult('run1', [game, game])).toBe(true);
    const run = forgeRun('list1', 'run1')!;
    expect(run.status).toBe('done');
    expect(run.stats!.decks[0]).toMatchObject({ key: 'D0', wins: 2, knockouts: 2 });
    // A finished table can't be answered again.
    expect(runnerResult('run1', [game])).toBe(false);
  });
});
