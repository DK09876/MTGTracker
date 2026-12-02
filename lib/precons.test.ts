/**
 * Precons: reading MTGJSON's deck files, listing them with Collector's Editions folded in, the decklist a deck is
 * made from, and fetching only the precons not kept yet.
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseDecklist } from './decklist';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mtg-precons-'));
  vi.stubEnv('MTG_DB_PATH', join(dir, 'mtg.db'));
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const card = (name: string, extra: Record<string, unknown> = {}) => ({
  name, count: 1, isFoil: false, isEtched: false, setCode: 'TRC', number: '1',
  identifiers: { scryfallId: `id-${name}`, scryfallOracleId: `o-${name}` }, ...extra,
});

const borgFile = (foil = false) => ({
  data: {
    commander: [card('The Borg Queen', { isFoil: foil, colorIdentity: ['U', 'B'] })],
    mainBoard: [
      card('Sol Ring', { number: '250', setCode: 'TRK', isFoil: foil }),
      card('Island', { count: 30, number: '300', isFoil: foil }),
      card('Arcane Denial', { setCode: 'PLST', number: 'OTC-89', isFoil: foil }),
      card('Never // Return', { number: '42', isFoil: foil, side: 'a' }),
      { name: 'No id', count: 1, setCode: 'TRC', number: '9' },
    ],
  },
});

describe('reading a deck file', () => {
  it('keeps the commander, the cards, their printings and finishes', async () => {
    const { readDeck } = await import('./precons');
    const p = readDeck({ fileName: 'WeAreTheBorgCollectorSEdition_TRC', name: "We Are the Borg Collector's Edition", code: 'TRC', releaseDate: '2026-11-13' }, 'Star Trek Commander', borgFile(true));
    expect(p.collector).toBe(true);
    expect(p.commanders).toEqual([expect.objectContaining({ name: 'The Borg Queen', finish: 'foil', colorIdentity: ['U', 'B'] })]);
    expect(p.cards.map((c) => c.name)).toEqual(['Sol Ring', 'Island', 'Arcane Denial', 'Never // Return']);
    expect(p.cards[0]).toMatchObject({ id: 'id-Sol Ring', set: 'trk', number: '250', count: 1, finish: 'foil' });
  });

  it('names the regular edition', async () => {
    const { baseName } = await import('./precons');
    expect(baseName("We Are the Borg Collector's Edition")).toBe('We Are the Borg');
    expect(baseName("Counter Blitz Collector's Edition (FINAL FANTASY X)")).toBe('Counter Blitz (FINAL FANTASY X)');
  });
});

describe('the decklist a deck is made from', () => {
  it('reads back as the commander and the 99, with printings and foil', async () => {
    const { preconDecklist, readDeck } = await import('./precons');
    const p = readDeck({ fileName: 'x', name: 'We Are the Borg', code: 'TRC', releaseDate: '2026-11-13' }, 'Star Trek Commander', borgFile(true));
    const { entries, unreadable } = parseDecklist(preconDecklist(p));
    expect(unreadable).toEqual([]);
    expect(entries.filter((e) => e.section === 'commander').map((e) => e.name)).toEqual(['The Borg Queen']);
    expect(entries.find((e) => e.name === 'Island')).toMatchObject({ quantity: 30, section: 'main', set: 'trc', collectorNumber: '300', finish: 'foil' });
    expect(entries.find((e) => e.name === 'Arcane Denial')).toMatchObject({ set: 'plst', collectorNumber: 'OTC-89' });
    expect(entries.reduce((n, e) => n + (e.section === 'main' ? e.quantity : 0), 0)).toBe(33);
  });
});

describe('fetching and listing', () => {
  const index = {
    data: [
      { code: 'TRC', fileName: 'WeAreTheBorg_TRC', name: 'We Are the Borg', releaseDate: '2026-11-13', type: 'Commander Deck' },
      { code: 'TRC', fileName: 'WeAreTheBorgCollectorSEdition_TRC', name: "We Are the Borg Collector's Edition", releaseDate: '2026-11-13', type: 'Commander Deck' },
      { code: 'FDC', fileName: 'CallingAllAngels_FDC', name: 'Calling All Angels', releaseDate: '2026-10-02', type: 'Commander Deck' },
      { code: 'XYZ', fileName: 'Theme_XYZ', name: 'A theme deck', releaseDate: '2026-12-01', type: 'Theme Deck' },
    ],
  };

  function stubFetch() {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      const body = url.endsWith('DeckList.json') ? index
        : url.includes('/cards/collection') ? { data: [] }
        : url.endsWith('/sets') ? { data: [{ code: 'trc', name: 'Star Trek Commander' }, { code: 'fdc', name: 'Foundations Commander' }] }
          : url.includes('CollectorSEdition') ? borgFile(true) : borgFile();
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    return asked;
  }

  it('downloads each Commander precon once, and lists the Collector’s Edition with its regular one', async () => {
    const asked = stubFetch();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as never);
    const { precons, refreshPrecons } = await import('./precons');
    expect(await refreshPrecons()).toEqual({ precons: 3, added: 3 });
    expect(asked.filter((u) => u.includes('/decks/'))).toHaveLength(3);
    expect(asked.some((u) => u.includes('Theme_XYZ'))).toBe(false);

    const list = precons();
    expect(list.map((p) => p.name)).toEqual(['We Are the Borg', 'Calling All Angels']);
    expect(list[0]).toMatchObject({ setName: 'Star Trek Commander', collectorId: 'WeAreTheBorgCollectorSEdition_TRC' });
    expect(list[0].commanders[0]).toMatchObject({ name: 'The Borg Queen', colorIdentity: ['U', 'B'] });
    expect(list[1].collectorId).toBeNull();

    asked.length = 0;
    expect(await refreshPrecons()).toEqual({ precons: 3, added: 0 });
    expect(asked.filter((u) => u.includes('/decks/'))).toHaveLength(0);
  });

  it('remembers which precon a deck came from', async () => {
    const { deckPrecon, readDeck, rememberPrecon } = await import('./precons');
    const p = readDeck({ fileName: 'WeAreTheBorgCollectorSEdition_TRC', name: "We Are the Borg Collector's Edition", code: 'TRC', releaseDate: '2026-11-13' }, 'Star Trek Commander', borgFile(true));
    expect(deckPrecon('deck-1')).toBeNull();
    rememberPrecon('deck-1', p);
    expect(deckPrecon('deck-1')).toEqual({ id: 'WeAreTheBorgCollectorSEdition_TRC', name: 'We Are the Borg', setName: 'Star Trek Commander', releaseDate: '2026-11-13', collector: true });
  });
});
