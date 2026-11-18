/**
 * What the Playtest tab reads from the server: the deck's saved test (its
 * goals, how it plays, the keep rule), each card's tags so goals and the
 * keep rule can name them, the Plan's facts the first goals come from, the
 * owner's other decks and this deck's snapshots to compare against, and the
 * cards of one of those when the page asks. Server only.
 */

import { categories } from './categories';
import { cardsInList, database, deckTags, getList, listLists, type List, type ListedCard } from './db';
import { snapshotState, snapshots } from './deck-history';
import { lastRun, planFor, playtestFor } from './deck-plan';
import { deckRoles, jobCards } from './deck-roles';
import { startingGoals, type PlanFacts } from './playtest-goals';
import type { ScryfallCard } from './scryfall';

/** Each card's tags by name - built-in roles and the owner's accepted tags - and every tag name in use. */
export async function cardTags(id: string, main: ListedCard[]): Promise<{ of: Record<string, string[]>; tagNames: string[] }> {
  const roles = await deckRoles(id, main).catch(() => []);
  const tags = deckTags(id);
  const names = new Map(tags.tags.filter((t) => t.status === 'accepted').map((t) => [t.id, t.name]));
  const byKey = new Map(main.map((c) => [c.card.oracle_id ?? c.card.id, c.card.name]));
  const of: Record<string, string[]> = {};
  const add = (name: string, tag: string) => { of[name] = [...new Set([...(of[name] ?? []), tag])]; };
  for (const r of roles) for (const n of r.cards) add(n, r.label);
  for (const ct of tags.cardTags) {
    const name = byKey.get(ct.key);
    if (ct.on && name && names.has(ct.tagId)) add(name, names.get(ct.tagId)!);
  }
  const builtIn = roles.filter((r) => r.count > 0).map((r) => r.label);
  return { of, tagNames: [...new Set([...names.values(), ...builtIn])] };
}

/** The Plan's facts the first goals are made from. */
export async function planFactsFor(list: Pick<List, 'id' | 'commander'>, main: ListedCard[], tagNames: string[]): Promise<PlanFacts> {
  const plan = planFor(list.id, '', list.commander, main);
  const cats = await categories(list, jobCards).catch(() => []);
  return {
    commander: list.commander ? { name: list.commander.name, mv: list.commander.cmc ?? 0 } : null,
    flip: plan.flip.value,
    keyCards: cats.find((c) => c.kind === 'key')?.cards.map((c) => c.name) ?? [],
    wins: cats.filter((c) => c.kind === 'win').map((c) => ({ name: c.name, cards: c.cards.map((x) => x.name) })),
    tags: tagNames,
  };
}

export interface OtherDeck { id: string; name: string; commander: string | null; art: string | null; size: number }
export interface SnapshotRef { id: string; name: string; at: string; auto: boolean; size: number }

export async function playtestPage(list: List, profile: string) {
  const main = cardsInList(list.id).filter((c) => c.board === 'main');
  const tags = await cardTags(list.id, main);
  const facts = await planFactsFor(list, main, tags.tagNames);
  const play = playtestFor(list.id, list.commander, main, () => startingGoals(facts));
  const decks: OtherDeck[] = listLists(profile, 'deck').filter((l) => l.id !== list.id && l.totalCards >= 40).map((l) => ({
    id: l.id, name: l.name, commander: l.commander?.name ?? null, size: l.totalCards,
    art: l.commander?.image_uris?.art_crop ?? l.commander?.card_faces?.[0]?.image_uris?.art_crop ?? null,
  }));
  const snaps: SnapshotRef[] = snapshots(list.id).slice(0, 30).map((s) => ({ id: s.id, name: s.name, at: s.at, auto: s.auto, size: s.size }));
  return { ...play, cardTags: tags.of, tagNames: tags.tagNames, plan: facts, planGoals: startingGoals(facts), decks, snapshots: snaps, lastRun: lastRun(list.id) };
}

/** Another of the owner's decks, to play against this one's goals. Null when it isn't theirs. */
export async function otherDeck(id: string, profile: string): Promise<{ name: string; commander: ScryfallCard | null; cards: Array<{ card: ScryfallCard; quantity: number }>; cardTags: Record<string, string[]> } | null> {
  const list = getList(id, profile);
  if (!list || list.kind !== 'deck') return null;
  const main = cardsInList(id).filter((c) => c.board === 'main');
  const tags = await cardTags(id, main);
  return { name: list.name, commander: list.commander, cards: main.map((c) => ({ card: c.card, quantity: c.quantity })), cardTags: tags.of };
}

/** This deck as a snapshot left it. Null when there is no such snapshot. */
export function snapshotDeck(listId: string, snapId: string): { name: string; commander: ScryfallCard | null; cards: Array<{ card: ScryfallCard; quantity: number }> } | null {
  const state = snapshotState(listId, snapId);
  if (!state) return null;
  const name = (database().get('SELECT name FROM deck_snapshots WHERE id = ?', [snapId]) as { name: string } | null)?.name ?? 'Snapshot';
  const rows = state.cards.filter((r) => (r.board ?? 'main') === 'main');
  const ids = [...new Set([...rows.map((r) => String(r.cardId)), ...(state.commander.id ? [state.commander.id] : [])])];
  const byId = new Map<string, ScryfallCard>();
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    for (const r of database().all(`SELECT id, data FROM cards WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk) as Array<{ id: string; data: string }>) byId.set(r.id, JSON.parse(r.data) as ScryfallCard);
  }
  return {
    name,
    commander: state.commander.id ? byId.get(state.commander.id) ?? null : null,
    cards: rows.flatMap((r) => { const card = byId.get(String(r.cardId)); return card ? [{ card, quantity: Number(r.quantity ?? 1) }] : []; }),
  };
}
