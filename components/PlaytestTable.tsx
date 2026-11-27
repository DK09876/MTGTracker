'use client';

/**
 * Play a hand yourself: draw a seven, mulligan, play lands and spells, tap
 * and untap, cast the commander (with its tax), and go turn by turn.
 * Nothing here changes the deck.
 */

import Image from 'next/image';
import { useState } from 'react';

import type { ListedCard } from '@/lib/db';
import { replaced, runJob } from './playtest-worker';
import type { GoldfishSettings, HandVerdict, SimCard } from '@/lib/goldfish';
import { imageOf, type ScryfallCard } from '@/lib/scryfall';


interface TCard { uid: number; card: ScryfallCard; tapped: boolean }
interface Game {
  library: TCard[];
  hand: TCard[];
  battlefield: TCard[];
  graveyard: TCard[];
  /** Commander in the command zone, and how many times it has been cast (for the tax). */
  inCommandZone: boolean;
  casts: number;
  turn: number;
  life: number;
  landPlayed: boolean;
  mulligans: number;
  /** After a mulligan: how many cards still go to the bottom. */
  toBottom: number;
}

const isLand = (c: ScryfallCard) => /\bLand\b/.test((c.type_line ?? '').split('//')[0]);

function newGame(cards: ListedCard[]): Game {
  let uid = 0;
  const all = cards.flatMap((c) => Array.from({ length: c.quantity }, () => ({ uid: uid++, card: c.card, tapped: false })));
  const library = shuffle(all);
  return { library: library.slice(7), hand: library.slice(0, 7), battlefield: [], graveyard: [], inCommandZone: true, casts: 0, turn: 1, life: 40, landPlayed: false, mulligans: 0, toBottom: 0 };
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** What the hand judge needs: the deck as the simulator sees it, the test's settings, and the deck's usual good-start rate. */
export interface HandJudge { deck: SimCard[]; commander: SimCard | null; settings: GoldfishSettings; average: number | null }

export default function PlaytestTable({ cards, commander, judge }: { cards: ListedCard[]; commander: ScryfallCard | null; judge?: HandJudge }) {
  const [game, setGame] = useState<Game | null>(null);
  const [showGraveyard, setShowGraveyard] = useState(false);
  // "How good is this hand?": this seven played out a few hundred times against the deck's goals.
  const [verdict, setVerdict] = useState<{ for: string; v: HandVerdict | 'running' | Error } | null>(null);
  const handKey = game ? game.hand.map((c) => c.uid).join(',') : '';
  const judgeHand = () => {
    if (!judge || !game) return;
    const key = handKey;
    setVerdict({ for: key, v: 'running' });
    runJob<HandVerdict>('hand', { kind: 'hand', deck: judge.deck, commander: judge.commander, settings: judge.settings, hand: game.hand.map((c) => c.card.name) })
      .then((v) => setVerdict({ for: key, v })).catch((e) => { if (!replaced(e)) setVerdict({ for: key, v: e instanceof Error ? e : new Error('That didn’t work') }); });
  };
  const shownVerdict = verdict && verdict.for === handKey ? verdict.v : null;

  if (!game) {
    return (
      <div data-tour="play-table" className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm">
        <p>Draw a seven and play the deck by hand: mulligan, play lands and spells, tap and untap, and move to the next turn. Nothing here changes the deck.</p>
        <div><button data-tour="play-draw" onClick={() => setGame(newGame(cards))} disabled={cards.length === 0} className="btn-go rounded-full px-4 py-1.5 text-sm font-semibold disabled:opacity-50">Draw a hand</button></div>
      </div>
    );
  }

  const g = game;
  const lands = g.battlefield.filter((c) => isLand(c.card));
  const others = g.battlefield.filter((c) => !isLand(c.card));
  const untapped = lands.filter((c) => !c.tapped).length;
  const update = (f: (g: Game) => Game) => setGame((prev) => (prev ? f(prev) : prev));

  const mulligan = () => update((p) => {
    const library = shuffle([...p.library, ...p.hand]);
    // London mulligan: draw seven, then put one on the bottom per mulligan; the first is free.
    return { ...p, library: library.slice(7), hand: library.slice(0, 7), mulligans: p.mulligans + 1, toBottom: p.mulligans };
  });
  const fromHand = (c: TCard) => update((p) => {
    const hand = p.hand.filter((x) => x.uid !== c.uid);
    if (p.toBottom > 0) return { ...p, hand, library: [...p.library, c], toBottom: p.toBottom - 1 };
    if (isLand(c.card) && p.landPlayed) return p;
    return { ...p, hand, battlefield: [...p.battlefield, { ...c, tapped: false }], landPlayed: p.landPlayed || isLand(c.card) };
  });
  const toggle = (c: TCard) => update((p) => ({ ...p, battlefield: p.battlefield.map((x) => (x.uid === c.uid ? { ...x, tapped: !x.tapped } : x)) }));
  const toGraveyard = (c: TCard) => update((p) => ({ ...p, battlefield: p.battlefield.filter((x) => x.uid !== c.uid), graveyard: [...p.graveyard, c] }));
  const draw = () => update((p) => (p.library.length ? { ...p, hand: [...p.hand, p.library[0]], library: p.library.slice(1) } : p));
  const nextTurn = () => update((p) => ({
    ...p, turn: p.turn + 1, landPlayed: false,
    battlefield: p.battlefield.map((x) => ({ ...x, tapped: false })),
    hand: p.library.length ? [...p.hand, p.library[0]] : p.hand, library: p.library.slice(1),
  }));
  const castCommander = () => update((p) => ({ ...p, inCommandZone: false, casts: p.casts + 1 }));
  const commanderHome = () => update((p) => ({ ...p, inCommandZone: true }));

  const btn = 'rounded-full border border-[var(--border)] px-3 py-1 text-sm hover:bg-[var(--surface-hover)] disabled:opacity-50';
  return (
    <div data-tour="play-table" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm">
        <span className="font-semibold">Turn {g.turn}</span>
        <span className="text-[var(--muted)]">· {g.library.length} in library · {untapped}/{lands.length} lands untapped{g.landPlayed ? ' · land played' : ''}</span>
        <span className="flex items-center gap-1" aria-label="Life">
          <button className={btn} aria-label="Lose a life" onClick={() => update((p) => ({ ...p, life: p.life - 1 }))}>−</button>
          <span className="w-10 text-center font-semibold tabular-nums">{g.life}</span>
          <button className={btn} aria-label="Gain a life" onClick={() => update((p) => ({ ...p, life: p.life + 1 }))}>+</button>
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          {g.turn === 1 && !g.battlefield.length && g.toBottom === 0 && <button className={btn} onClick={mulligan}>Mulligan</button>}
          {judge && g.turn === 1 && !g.battlefield.length && g.toBottom === 0 && <button className={btn} onClick={judgeHand} disabled={shownVerdict === 'running'}>{shownVerdict === 'running' ? 'Judging…' : 'How good is this hand?'}</button>}
          <button className={btn} onClick={draw} disabled={!g.library.length}>Draw</button>
          <button className="btn-go rounded-full px-3 py-1 text-sm font-semibold disabled:opacity-50" onClick={nextTurn} disabled={g.toBottom > 0}>Next turn</button>
          <button className={btn} onClick={() => { setGame(newGame(cards)); setShowGraveyard(false); }}>New game</button>
        </span>
      </div>

      {shownVerdict && shownVerdict !== 'running' && (
        shownVerdict instanceof Error ? <p role="alert" className="text-sm text-red-300">{shownVerdict.message}</p> : (
          <p role="status" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm">
            {shownVerdict.goodStart !== null
              ? <>Kept, this hand is a good start in <b className="tabular-nums">{Math.round(shownVerdict.goodStart * 100)}%</b> of {shownVerdict.trials} games{judge?.average != null && <> (the deck&apos;s usual: {Math.round(judge.average * 100)}%)</>}. {judge?.average != null && (shownVerdict.goodStart >= judge.average + 0.1 ? <b className="text-[#7fd1a8]">A keep.</b> : shownVerdict.goodStart <= judge.average - 0.1 ? <b className="text-[#fab219]">Worse than a fresh seven on average: think about a mulligan.</b> : 'About average.')}</>
              : <>Add a must goal to judge hands against it.</>}
            {shownVerdict.commanderAverage !== null && <span className="text-[var(--muted)]"> The commander comes down on turn {shownVerdict.commanderAverage.toFixed(1)} on average from it.</span>}
          </p>
        )
      )}
      {g.toBottom > 0 && (
        <p role="status" className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-4 py-2 text-sm">
          Mulligan {g.mulligans}: pick {g.toBottom} card{g.toBottom === 1 ? '' : 's'} from your hand to put on the bottom.
        </p>
      )}

      <Zone title="Battlefield" empty="Click a card in your hand to play it.">
        {others.map((c) => <TableCard key={c.uid} c={c} onClick={() => toggle(c)} onRemove={() => toGraveyard(c)} hint="Tap or untap" />)}
        {!g.inCommandZone && commander && <TableCard c={{ uid: -1, card: commander, tapped: false }} onClick={commanderHome} hint="Back to the command zone" commander />}
      </Zone>
      <Zone title={`Lands (${lands.length})`} empty="No lands yet.">
        {lands.map((c) => <TableCard key={c.uid} c={c} onClick={() => toggle(c)} onRemove={() => toGraveyard(c)} hint="Tap or untap" small />)}
      </Zone>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 flex-[999_1_24rem]">
          <Zone title={`Hand (${g.hand.length})`} empty="Your hand is empty.">
            {g.hand.map((c) => (
              <TableCard key={c.uid} c={c} onClick={() => fromHand(c)} hint={g.toBottom > 0 ? 'Put on the bottom' : isLand(c.card) && g.landPlayed ? 'Already played a land this turn' : 'Play'} dim={g.toBottom === 0 && isLand(c.card) && g.landPlayed} />
            ))}
          </Zone>
        </div>
        <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-3">
          {commander && (
            <Zone title={`Command zone${g.casts ? ` · tax ${g.casts * 2}` : ''}`} empty="Commander is on the battlefield.">
              {g.inCommandZone && <TableCard c={{ uid: -1, card: commander, tapped: false }} onClick={castCommander} hint="Cast" commander />}
            </Zone>
          )}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm">
            <button className="text-[var(--muted)] hover:text-[var(--foreground)]" onClick={() => setShowGraveyard((v) => !v)} aria-expanded={showGraveyard}>
              Graveyard ({g.graveyard.length}) {showGraveyard ? '▴' : '▾'}
            </button>
            {showGraveyard && <ul className="mt-1 text-xs text-[var(--muted)]">{g.graveyard.map((c) => <li key={c.uid}>{c.card.name}</li>)}</ul>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Zone({ title, empty, children }: { title: string; empty: string; children: React.ReactNode }) {
  const items = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{title}</h3>
      {items.length ? <div className="flex flex-wrap gap-2">{children}</div> : <p className="py-2 text-sm text-[var(--muted)]">{empty}</p>}
    </div>
  );
}

function TableCard({ c, onClick, onRemove, hint, small, dim, commander }: { c: TCard; onClick: () => void; onRemove?: () => void; hint: string; small?: boolean; dim?: boolean; commander?: boolean }) {
  const img = imageOf(c.card, 'normal');
  const w = small ? 64 : 92;
  return (
    <div className="relative" style={{ width: c.tapped ? w * 1.4 : w, height: w * 1.4 }}>
      <button
        onClick={onClick}
        title={`${c.card.name} - ${hint}`}
        aria-label={`${c.card.name}${c.tapped ? ' (tapped)' : ''}: ${hint}`}
        className={`absolute left-0 top-0 origin-center transition-transform motion-reduce:transition-none ${dim ? 'opacity-50' : ''} ${commander ? 'rounded-lg ring-2 ring-[var(--accent)]' : ''}`}
        style={{ width: w, height: w * 1.4, transform: c.tapped ? `translate(${w * 0.2}px, 0) rotate(90deg)` : undefined }}
      >
        {img ? <Image src={img} alt="" width={w} height={Math.round(w * 1.4)} className="h-full w-full rounded-lg" unoptimized /> : <span className="flex h-full w-full items-center justify-center rounded-lg bg-[var(--surface-hover)] p-1 text-center text-[10px]">{c.card.name}</span>}
      </button>
      {onRemove && (
        <button onClick={onRemove} aria-label={`${c.card.name} to the graveyard`} title="To the graveyard" className="absolute right-0.5 top-0.5 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-xs text-white hover:bg-black">
          ×
        </button>
      )}
    </div>
  );
}
