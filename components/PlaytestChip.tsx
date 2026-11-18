'use client';

/**
 * "Test it" on a suggested swap (Upgrades): the deck played a thousand
 * times with and without the swap, on the same shuffles and the deck's own
 * Playtest goals, said in a word - better, no real difference, worse - with
 * the numbers on hover. One small line that stays where it is.
 */

import { useState } from 'react';

import { replaced, runJob } from './playtest-worker';
import * as api from '@/lib/api';
import { modelled, simCard, simDeck, type GoldfishReport, type SimCard } from '@/lib/goldfish';
import type { Compared } from '@/lib/playtest-stats';
import type { ScryfallCard } from '@/lib/scryfall';

/** The deck, its playtest settings and tags: read once per deck per visit. */
const decks = new Map<string, Promise<{ deck: SimCard[]; commander: SimCard | null; commanderName: string | null; settings: api.PlaytestState['settings']; tags: Record<string, string[]> }>>();
function deckOf(listId: string) {
  if (!decks.has(listId)) {
    decks.set(listId, Promise.all([api.fetchList(listId), api.deckPlaytest(listId)]).then(([page, play]) => {
      const main = page.cards.filter((c) => c.board === 'main');
      const tags = play.cardTags;
      return {
        deck: simDeck(main, (c) => tags[c.name] ?? []), commander: page.list.commander ? simCard(page.list.commander, tags[page.list.commander.name] ?? []) : null,
        commanderName: page.list.commander?.name ?? null, settings: { ...play.settings, games: 1000 }, tags,
      };
    }).catch((e) => { decks.delete(listId); throw e; }));
  }
  return decks.get(listId)!;
}

export interface ChipCard { name: string; manaCost: string; typeLine: string; text: string; cmc: number }

export default function PlaytestChip({ listId, into, out }: { listId: string; into: ChipCard; out: string }) {
  const [state, setState] = useState<'idle' | 'running' | { row: Compared | null; blind: boolean } | Error>('idle');
  const test = async () => {
    setState('running');
    try {
      const d = await deckOf(listId);
      const i = d.deck.findIndex((c) => c.name === out);
      if (i < 0) throw new Error('That card isn’t in the deck now.');
      const inSim = simCard({ id: into.name, name: into.name, mana_cost: into.manaCost, type_line: into.typeLine, oracle_text: into.text, cmc: into.cmc } as ScryfallCard, d.tags[into.name] ?? []);
      const variant = [...d.deck];
      variant[i] = inSim;
      const r = await runJob<{ base: GoldfishReport; variants: Array<{ rows: Compared[] }> }>(`chip:${into.name}`, { kind: 'compare', deck: d.deck, commander: d.commander, seed: 1, settings: d.settings, commanderName: d.commanderName, variants: [{ id: 'v', label: 'v', deck: variant, commander: d.commander }] });
      setState({ row: r.variants[0].rows.find((x) => x.id === 'good') ?? null, blind: !modelled(d.deck[i]) && !modelled(inSim) });
    } catch (e) { if (!replaced(e)) setState(e instanceof Error ? e : new Error('The test failed')); }
  };
  const base = 'inline-flex min-h-7 items-center gap-1 text-[12px]';
  if (state === 'idle') return <button type="button" className={`${base} text-[var(--muted)] underline underline-offset-4 hover:text-[var(--foreground)]`} onClick={test} title="Play the deck a thousand times with and without this swap, against its Playtest goals">Test it in Playtest</button>;
  if (state === 'running') return <span className={`${base} text-[var(--muted)]`} role="status">Testing…</span>;
  if (state instanceof Error) return <span className={`${base} text-red-300`}>{state.message}</span>;
  if (state.blind) return <span className={`${base} text-[var(--muted)]`} title="Neither card makes mana, draws or tutors, so the autopilot plays them alike. Real games in Forge can tell them apart.">Tested: the autopilot can&apos;t tell these apart</span>;
  if (!state.row) return <span className={`${base} text-[var(--muted)]`}>Tested: add a must goal on Playtest to judge it</span>;
  const r = state.row;
  const word = r.diff.verdict === 'better' ? ['▲', 'better', '#0ca30c'] : r.diff.verdict === 'worse' ? ['▼', 'worse', '#d03b3b'] : ['=', 'no real difference', 'var(--muted)'];
  return (
    <span className={base} style={{ color: word[2] }} title={`Good start ${Math.round(r.a)}% → ${Math.round(r.b)}% over 1,000 games (range ${r.diff.lo >= 0 ? '+' : ''}${r.diff.lo.toFixed(1)} to ${r.diff.hi >= 0 ? '+' : ''}${r.diff.hi.toFixed(1)} points)`}>
      Tested: {word[0]} {word[1]} <span className="text-[var(--muted)]">({Math.round(r.a)}% → {Math.round(r.b)}% good starts)</span>
    </span>
  );
}
