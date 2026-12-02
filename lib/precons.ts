/**
 * Wizards' Commander precons, to start a deck from (New deck → From a precon).
 *
 * The lists come from MTGJSON (mtgjson.com, MIT licence), taken from Wizards' own decklist announcements: an index of
 * every product deck, and one file per deck with its commander, its 99 and each card's Scryfall id. A precon's list
 * never changes, so each is downloaded once and kept slim beside the card copy (cards.db): its name, set and date, and
 * each card's name, ids, count, finish and printing. The weekly card refresh reads the index again and fetches only
 * the precons it hasn't seen (the first time, all of them: a background job).
 *
 * A Collector's Edition is the same cards, every one foil, some with other art. It is kept as a precon of its own and
 * listed as an edition of the regular one.
 *
 * A deck made from a precon remembers which (`deck_precons`, in the app's database), for the tag under its name.
 * Server only.
 */

import { cardStore, localCardsByOracle } from './card-store';
import { cardsById, storedCardsById } from './cards';
import { addToCollection, ownedCounts, pullExact, UNSORTED } from './collection';
import { database, type List } from './db';
import { recordError } from './errors';
import { recentJobs, startJob, type Job } from './jobs';
import type { Finish, ScryfallCard } from './scryfall';

const INDEX = 'https://mtgjson.com/api/v5/DeckList.json';
const DECK = (file: string) => `https://mtgjson.com/api/v5/decks/${encodeURIComponent(file)}.json`;
const SETS = 'https://api.scryfall.com/sets';
const HEADERS = { 'User-Agent': 'MTGTracker/0.1 (https://github.com/DK09876/MTGTracker)', Accept: 'application/json' };

export interface PreconCard {
  name: string;
  /** The printing in the box (Scryfall id). */
  id: string;
  oracleId: string;
  count: number;
  finish: Finish;
  set: string;
  number: string;
  colorIdentity?: string[];
}

export interface Precon {
  /** MTGJSON's file name: "WeAreTheBorg_TRC". */
  id: string;
  name: string;
  /** The set code ("TRC") and its name ("Star Trek Commander"). */
  code: string;
  setName: string;
  releaseDate: string;
  collector: boolean;
  commanders: PreconCard[];
  cards: PreconCard[];
}

/** One precon in the list to pick from: the regular edition, with its Collector's Edition if there is one. */
export interface PreconSummary {
  id: string;
  name: string;
  code: string;
  setName: string;
  releaseDate: string;
  commanders: Array<{ name: string; colorIdentity: string[]; art: string | null }>;
  /** The Collector's Edition's id, or null when there is none. */
  collectorId: string | null;
}

const COLLECTOR = /\s*Collector['’]s Edition/i;

/** The regular edition's name for a Collector's Edition: "We Are the Borg Collector's Edition" → "We Are the Borg". */
export const baseName = (name: string) => name.replace(COLLECTOR, '').replace(/\s+/g, ' ').trim();

// --- reading MTGJSON --------------------------------------------------------------------------------------------------

interface IndexEntry { code: string; fileName: string; name: string; releaseDate: string; type: string }

interface DeckCard {
  name: string;
  count?: number;
  isFoil?: boolean;
  isEtched?: boolean;
  setCode: string;
  number: string;
  colorIdentity?: string[];
  identifiers?: { scryfallId?: string; scryfallOracleId?: string };
}

const slimCard = (c: DeckCard, withIdentity = false): PreconCard | null => {
  const id = c.identifiers?.scryfallId;
  if (!id) return null;
  return {
    name: c.name, id, oracleId: c.identifiers?.scryfallOracleId ?? '', count: c.count ?? 1,
    finish: c.isEtched ? 'etched' : c.isFoil ? 'foil' : 'nonfoil', set: c.setCode.toLowerCase(), number: c.number,
    ...(withIdentity ? { colorIdentity: c.colorIdentity ?? [] } : {}),
  };
};

/** One MTGJSON deck file, read into a precon. Exported for tests. */
export function readDeck(entry: Pick<IndexEntry, 'fileName' | 'name' | 'code' | 'releaseDate'>, setName: string, file: unknown): Precon {
  const d = (file as { data?: { commander?: DeckCard[]; mainBoard?: DeckCard[] } }).data ?? {};
  const keep = (cards: DeckCard[] | undefined, withIdentity = false) => (cards ?? []).map((c) => slimCard(c, withIdentity)).filter((c): c is PreconCard => !!c);
  return {
    id: entry.fileName, name: entry.name, code: entry.code, setName, releaseDate: entry.releaseDate,
    collector: COLLECTOR.test(entry.name), commanders: keep(d.commander, true), cards: keep(d.mainBoard),
  };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url} did not download (${res.status})`);
  return res.json();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fetch the precons not kept yet. Answers how many there are and how many were added. */
export async function refreshPrecons(progress: (detail: string, done?: number, total?: number) => void = () => {}): Promise<{ precons: number; added: number }> {
  try {
    const index = (await getJson(INDEX) as { data: IndexEntry[] }).data.filter((e) => e.type === 'Commander Deck');
    const db = cardStore();
    const have = new Set((db.all('SELECT id FROM precons') as Array<{ id: string }>).map((r) => r.id));
    const missing = index.filter((e) => !have.has(e.fileName));
    const sets = !missing.length ? new Map<string, string>() : new Map(((await getJson(SETS)) as { data: Array<{ code: string; name: string }> }).data.map((s) => [s.code.toLowerCase(), s.name]));
    let added = 0;
    const failed: string[] = [];
    for (const [i, entry] of missing.entries()) {
      progress('Downloading precon lists', i, missing.length);
      try {
        const p = readDeck(entry, sets.get(entry.code.toLowerCase()) ?? entry.code, await getJson(DECK(entry.fileName)));
        if (!p.commanders.length || !p.cards.length) throw new Error('no commander or no cards');
        db.run('INSERT OR REPLACE INTO precons (id, name, code, setName, releaseDate, data) VALUES (?, ?, ?, ?, ?, ?)',
          [p.id, p.name, p.code, p.setName, p.releaseDate, JSON.stringify({ collector: p.collector, commanders: p.commanders, cards: p.cards })]);
        added += 1;
      } catch (error) {
        failed.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // MTGJSON is a free service: one file at a time.
      await sleep(100);
    }
    // Each commander's own printing, stored once, for its picture in the list.
    progress('Getting the commanders\' pictures');
    const commanders = (db.all('SELECT data FROM precons') as Array<{ data: string }>)
      .flatMap((r) => (JSON.parse(r.data) as Pick<Precon, 'commanders'>).commanders.map((c) => c.id));
    await cardsById(commanders).catch((error) => recordError({ source: 'Precon lists', level: 'warn', message: 'The commanders\' pictures did not load; they are tried again next week.', detail: error }));
    if (failed.length) recordError({ source: 'Precon lists', level: 'warn', message: `${failed.length} precon list${failed.length === 1 ? '' : 's'} did not download; they are tried again next week.`, detail: failed.join('\n') });
    return { precons: have.size + added, added };
  } catch (error) {
    recordError({ source: 'Precon lists', message: `${error instanceof Error ? error.message : String(error)}. The precons already kept stay.`, detail: error });
    throw error;
  }
}

/** The download as a background job: the first time precons are asked for, before any weekly refresh has fetched them. */
export function startPreconRefresh(): Job {
  const running = recentJobs(null).find((j) => j.kind === 'precons' && j.status === 'running');
  if (running) return running;
  return startJob({ kind: 'precons', label: 'Downloading precon lists', subject: 'Commander precons', profileId: null, listId: null, errorLevel: () => 'warn' },
    async ({ progress }) => refreshPrecons(progress));
}

// --- reading what is kept ---------------------------------------------------------------------------------------------

type Row = { id: string; name: string; code: string; setName: string; releaseDate: string; data: string };

const fromRow = (r: Row): Precon => {
  const data = JSON.parse(r.data) as Pick<Precon, 'collector' | 'commanders' | 'cards'>;
  return { id: r.id, name: r.name, code: r.code, setName: r.setName, releaseDate: r.releaseDate, ...data };
};

export function precon(id: string): Precon | null {
  const r = cardStore().get('SELECT * FROM precons WHERE id = ?', [id]) as Row | null;
  return r ? fromRow(r) : null;
}

const artOf = (c: ScryfallCard | undefined) => c?.image_uris?.art_crop ?? c?.card_faces?.[0]?.image_uris?.art_crop ?? null;

/** Every precon kept, newest first, a Collector's Edition folded into its regular edition. */
export function precons(): PreconSummary[] {
  const all = (cardStore().all('SELECT * FROM precons ORDER BY releaseDate DESC, name') as Row[]).map(fromRow);
  const regular = all.filter((p) => !p.collector);
  const collectorOf = new Map(all.filter((p) => p.collector).map((p) => [`${p.code}|${baseName(p.name)}`, p]));
  // The commander's own printing (stored when the precon was downloaded), else its card in the weekly copy.
  const printing = storedCardsById(all.flatMap((p) => p.commanders.map((c) => c.id)));
  const oracle = new Map(localCardsByOracle([...new Set(all.flatMap((p) => p.commanders.map((c) => c.oracleId)).filter(Boolean))]).map((c) => [c.oracle_id, c]));
  const summary = (p: Precon, collectorId: string | null): PreconSummary => ({
    id: p.id, name: baseName(p.name), code: p.code, setName: p.setName, releaseDate: p.releaseDate, collectorId,
    commanders: p.commanders.map((c) => ({ name: c.name, colorIdentity: c.colorIdentity ?? [], art: artOf(printing.get(c.id)) ?? artOf(oracle.get(c.oracleId)) })),
  });
  const out = regular.map((p) => summary(p, collectorOf.get(`${p.code}|${p.name}`)?.id ?? null));
  // A Collector's Edition with no regular edition kept is listed on its own.
  const folded = new Set(out.map((p) => p.collectorId));
  for (const p of all) if (p.collector && !folded.has(p.id)) out.push(summary(p, null));
  return out.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.name.localeCompare(b.name));
}

/** A precon's cards as the app knows them, for the preview: the copy's card for each, and how many the profile has. */
export async function preconCards(p: Precon, profileId: string | null): Promise<{
  commanders: Array<{ card: ScryfallCard; count: number }>;
  cards: Array<{ card: ScryfallCard; count: number }>;
  have: number;
  total: number;
}> {
  const entries = [...p.commanders, ...p.cards];
  const byOracle = new Map(localCardsByOracle([...new Set(entries.map((e) => e.oracleId).filter(Boolean))]).map((c) => [c.oracle_id, c]));
  // A card newer than the weekly copy: its own printing, from the stored cards or Scryfall.
  const missing = entries.filter((e) => !byOracle.has(e.oracleId));
  const byId = missing.length ? await cardsById(missing.map((e) => e.id)) : new Map<string, ScryfallCard>();
  const cardOf = (e: PreconCard) => byOracle.get(e.oracleId) ?? byId.get(e.id);
  // A card the box has in two printings (basic lands, often) is one line, with both counts.
  const pair = (list: PreconCard[]) => {
    const out = new Map<string, { card: ScryfallCard; count: number }>();
    for (const e of list) {
      const card = cardOf(e);
      if (!card) continue;
      const had = out.get(card.id);
      out.set(card.id, { card, count: (had?.count ?? 0) + e.count });
    }
    return [...out.values()];
  };
  const commanders = pair(p.commanders);
  const cards = pair(p.cards);
  const owned = ownedCounts(profileId, [...commanders, ...cards].map((x) => x.card));
  const have = [...commanders, ...cards].reduce((n, x) => n + Math.min(x.count, owned[x.card.id] ?? 0), 0);
  return { commanders, cards, have, total: entries.reduce((n, e) => n + e.count, 0) };
}

/** The precon as a decklist, with its printings and finishes, for the deck import. */
export function preconDecklist(p: Precon): string {
  const line = (c: PreconCard) => `${c.count} ${c.name} (${c.set}) ${c.number}${c.finish === 'foil' ? ' *F*' : c.finish === 'etched' ? ' *E*' : ''}`;
  return ['Commander', ...p.commanders.map(line), '', 'Deck', ...p.cards.map(line)].join('\n');
}

/**
 * "I have this precon": its cards go into the collection, as copies this deck holds (unsorted, so a card the deck
 * lets go of later lands with the rest). Answers how many copies were added.
 */
export async function addPreconCopies(list: Pick<List, 'id'>, profileId: string, p: Precon): Promise<number> {
  const entries = [...p.commanders, ...p.cards];
  const cards = await cardsById(entries.map((e) => e.id));
  const db = database();
  db.run('BEGIN');
  try {
    let added = 0;
    for (const e of entries) {
      const card = cards.get(e.id);
      if (!card) continue;
      addToCollection(profileId, card, e.count, e.finish, UNSORTED);
      added += pullExact(list.id, { cardId: card.id, finish: e.finish, location: UNSORTED }, e.count);
    }
    db.run('COMMIT');
    return added;
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
}

// --- which precon a deck came from ------------------------------------------------------------------------------------

export interface DeckPrecon { id: string; name: string; setName: string; releaseDate: string; collector: boolean }

function deckPreconTable() {
  const db = database();
  db.run('CREATE TABLE IF NOT EXISTS deck_precons (listId TEXT PRIMARY KEY, preconId TEXT NOT NULL, name TEXT NOT NULL, setName TEXT NOT NULL, releaseDate TEXT NOT NULL, collector INTEGER NOT NULL DEFAULT 0)');
  return db;
}

export function rememberPrecon(listId: string, p: Precon): void {
  deckPreconTable().run('INSERT OR REPLACE INTO deck_precons (listId, preconId, name, setName, releaseDate, collector) VALUES (?, ?, ?, ?, ?, ?)',
    [listId, p.id, baseName(p.name), p.setName, p.releaseDate, p.collector ? 1 : 0]);
}

export function deckPrecon(listId: string): DeckPrecon | null {
  const r = deckPreconTable().get('SELECT preconId, name, setName, releaseDate, collector FROM deck_precons WHERE listId = ?', [listId]) as
    { preconId: string; name: string; setName: string; releaseDate: string; collector: number } | null;
  return r ? { id: r.preconId, name: r.name, setName: r.setName, releaseDate: r.releaseDate, collector: !!r.collector } : null;
}
