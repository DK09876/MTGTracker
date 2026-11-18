'use client';

/**
 * The answers Playtest gives, one per question: is it consistent, how does
 * it compare (an earlier version, another deck), what would a change do (a
 * swap, more or fewer lands), which cards pull their weight, and one game
 * turn by turn. Plain words on top; the ranges behind a How?.
 */

import Image from 'next/image';
import { useEffect, useMemo, useRef, useState } from 'react';

import CardName from './CardName';
import { C } from './PlanTab';
import { Columns, LineChart, RangeBar, SERIES_COLORS } from './PlaytestChart';
import { replaced, runJob } from './playtest-worker';
import Tip from './Tip';
import * as api from '@/lib/api';
import type { ListedCard } from '@/lib/db';
import { modelled, simCard, simDeck, type BestHand, type GameLog, type GoldfishReport, type GoldfishSettings, type SimCard } from '@/lib/goldfish';
import type { WatchFilter } from '@/lib/goldfish.worker';
import { describeGoal, type Goal } from '@/lib/playtest-goals';
import { cleanTrack, describeTrack, TRACKS, trackKey, trackValue, type Track } from '@/lib/playtest-track';
import type { CardImpact, Compared } from '@/lib/playtest-stats';
import { imageOf, type ScryfallCard } from '@/lib/scryfall';
import type { CardRef } from '@/lib/tune-shared';

export interface Ctx {
  listId: string;
  deck: SimCard[];
  commander: SimCard | null;
  commanderCard: ScryfallCard | null;
  settings: GoldfishSettings;
  byName: Map<string, ScryfallCard>;
  cardTags: Record<string, string[]>;
  /** The main board, and the maybe and side boards (swap candidates). */
  cards: ListedCard[];
  extras: ListedCard[];
  onOpen: (card: ScryfallCard) => void;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const one = (x: number) => x.toFixed(1);
const STATUS = { good: '#0ca30c', warn: '#fab219', bad: '#d03b3b' };
const box = 'flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4';

export function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: 'warn' | null }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <span className="text-xs text-[var(--muted)]">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value}{tone === 'warn' && <span className="ml-1.5 align-middle text-xs font-semibold text-[#fab219]">▲ high</span>}</span>
      {note && <span className="text-xs text-[var(--muted)]">{note}</span>}
    </div>
  );
}

const verdictWord = (v: Compared['diff']['verdict']) => (v === 'better' ? { icon: '▲', word: 'Better', color: STATUS.good } : v === 'worse' ? { icon: '▼', word: 'Worse', color: STATUS.bad } : { icon: '=', word: 'No real difference', color: 'var(--muted)' });
const unitOf = (r: Compared) => (r.unit === 'pts' ? ' pts' : r.unit === 'turns' ? ' turns' : ' mana');
const fmt = (r: Compared, v: number) => (r.unit === 'pts' ? `${Math.round(v)}%` : one(v));
const signed = (v: number, digits = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits)}`;

/** A comparison as rows: what it is, both values, and the verdict - the range behind How?. */
export function CompareTable({ rows, a, b }: { rows: Compared[]; a: string; b: string }) {
  const [how, setHow] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <thead><tr className="text-xs text-[var(--muted)]"><th className="py-1.5 pr-3 font-medium">Measure</th><th className="px-2 py-1.5 text-right font-medium">{a}</th><th className="px-2 py-1.5 text-right font-medium">{b}</th><th className="px-2 py-1.5 font-medium">Verdict</th>{how && <th className="px-2 py-1.5 font-medium">Difference and range</th>}</tr></thead>
          <tbody>
            {rows.map((r) => {
              const v = verdictWord(r.diff.verdict);
              const digits = r.unit === 'pts' ? 0 : 1;
              return (
                <tr key={r.id} className="border-t border-[var(--border)]">
                  <td className="py-2 pr-3">{r.id === 'good' ? <b>{r.label}</b> : r.label}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(r, r.a)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(r, r.b)}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-semibold" style={{ color: v.color }}>{v.icon} {v.word}</td>
                  {how && <td className="px-2 py-2"><span className="flex items-center gap-2 tabular-nums"><span className="w-28 text-xs text-[var(--muted)]">{signed(r.diff.mean, digits)}{unitOf(r)} [{signed(r.diff.lo, digits)}, {signed(r.diff.hi, digits)}]</span><span className="w-32"><RangeBar mean={r.diff.mean} lo={r.diff.lo} hi={r.diff.hi} span={r.unit === 'pts' ? 15 : 1.5} good={r.diff.verdict === 'same' ? null : r.diff.verdict === 'better'} /></span></span></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={() => setHow((x) => !x)} aria-expanded={how} className="self-start text-[13px] text-[var(--muted)] underline underline-offset-4 hover:text-[var(--foreground)]">{how ? 'Hide the ranges' : 'How?'}</button>
      {how && <p className="text-xs text-[var(--muted)]">Both decks played the same shuffles, game for game, so a difference is the cards, not luck. Each range is where the true difference most likely sits (95%); it is only called better or worse when the whole range is on one side of zero.</p>}
    </div>
  );
}

// --- is it consistent? ---------------------------------------------------------------------

export function Consistency({ ctx, report, stale, before = {}, onTrack, onWatch }: { ctx: Ctx; report: GoldfishReport; stale: boolean; before?: Record<string, number>; onTrack: (t: Track[]) => void; onWatch: (goalId: string | null) => void }) {
  const commanderName = ctx.commanderCard?.name ?? null;
  const unmodelled = useMemo(() => [...new Set(ctx.deck.filter((c) => c.kind === 'spell' && !modelled(c)).map((c) => c.name))].sort(), [ctx.deck]);
  const tableOn = ctx.settings.table.removal > 0 || ctx.settings.table.counter > 0 || ctx.settings.table.wipe !== null;
  const tracks = ctx.settings.track.filter((t) => t.kind !== 'commander' || !!ctx.commander);
  return (
    <div className={`flex flex-col gap-4 ${stale ? 'opacity-75' : ''}`}>
      {report.goals.length > 0 ? (
        <div data-section="Your goals" className="grid gap-3 md:grid-cols-2">
          {report.goals.map(({ goal, share, byTurn }, i) => {
            const fail = goal.weight === 'fail';
            const tone = fail ? (share > 0.2 ? '#fab219' : '#7fd1a8') : share >= 0.6 ? '#7fd1a8' : share < 0.35 ? '#fab219' : 'var(--foreground)';
            return (
              <section key={goal.id} className={box}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 font-semibold leading-snug">{goal.source === 'ai' && <span className="mr-1 text-[#c3a6e6]">✦</span>}{describeGoal(goal, commanderName)}</h3>
                  <span className="shrink-0 text-xs text-[var(--muted)]">{goal.weight === 'must' ? 'must' : goal.weight === 'nice' ? 'nice to have' : 'avoid'}</span>
                </div>
                <p className="text-sm"><span className="font-display text-[28px] font-bold tabular-nums" style={{ color: tone }}>{pct(share)}</span> <span className="text-[var(--muted)]">{fail ? 'of games had it' : `of games, by turn ${goal.by}`}</span>
                  {before[goal.id] !== undefined && Math.abs(share - before[goal.id]) >= 0.02 && (() => {
                    const better = fail ? share < before[goal.id] : share > before[goal.id];
                    return <span className={`ml-2 text-xs font-semibold ${better ? 'text-[#7fd1a8]' : 'text-[#fab219]'}`}>{share > before[goal.id] ? '▲' : '▼'} from {pct(before[goal.id])}</span>;
                  })()}</p>
                {!fail && <LineChart table={false} title={`${describeGoal(goal, commanderName)}, met by each turn`} height={130} series={[{ name: 'Met by this turn', color: SERIES_COLORS[i % SERIES_COLORS.length], values: byTurn }]} marks={[{ i: goal.by - 1, color: 'var(--muted)' }]} />}
                {goal.why && <p className="text-xs text-[#c3a6e6]">✦ {goal.why}</p>}
                {!fail && share < 0.95 && <button type="button" className="self-start text-[13px] text-[var(--muted)] underline underline-offset-4 hover:text-[var(--foreground)]" onClick={() => onWatch(goal.id)}>Watch a game that missed it</button>}
              </section>
            );
          })}
        </div>
      ) : <p className={`${box} text-sm text-[var(--muted)]`}>No goals yet. Add one above, or take the Plan&apos;s.</p>}

      <section data-section="Numbers you watch" className={box}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Numbers you watch</h3>
          <Tip label="About these numbers">Only the numbers you pin show here, so each deck watches what matters to it. The Plan picked the first ones; ✦ can suggest more. They don&apos;t change the run, only what it shows.</Tip>
        </div>
        {tracks.length === 0 && <p className="text-sm text-[var(--muted)]">None pinned.</p>}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] sm:gap-3">
          {tracks.filter((t) => t.kind !== 'stuck' && t.kind !== 'blank').map((t) => {
            const v = trackValue(t, report);
            if (!v) return null;
            return (
              <div key={trackKey(t)} className="relative flex flex-col gap-0.5 rounded-xl border border-[var(--border)] bg-[var(--background)]/40 px-4 py-3">
                <span className="pr-6 text-xs text-[var(--muted)]">{describeTrack(t)}</span>
                <span className="text-xl font-semibold tabular-nums">{v.value}{v.high && <span className="ml-1.5 align-middle text-xs font-semibold text-[#fab219]">▲ high</span>}</span>
                <span className="text-xs text-[var(--muted)]">{v.note}{t.kind === 'commander' && ctx.commander ? ` · on curve (turn ${Math.max(1, Math.round(ctx.commander.mv))}) in ${pct(report.commanderBy[Math.max(1, Math.round(ctx.commander.mv)) - 1] ?? 0)}` : ''}</span>
                <button type="button" aria-label={`Stop watching ${describeTrack(t)}`} className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center text-[var(--muted)] hover:text-red-400" onClick={() => onTrack(ctx.settings.track.filter((x) => trackKey(x) !== trackKey(t)))}>×</button>
              </div>
            );
          })}
        </div>
        {tracks.some((t) => t.kind === 'blank') && (
          <div className="relative flex flex-col gap-2 rounded-xl border border-[var(--border)] px-4 py-3">
            <span className="text-xs text-[var(--muted)]">Turns where nothing was cast</span>
            <button type="button" aria-label="Stop watching blank turns" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center text-[var(--muted)] hover:text-red-400" onClick={() => onTrack(ctx.settings.track.filter((x) => x.kind !== 'blank'))}>×</button>
            <Columns title="Share of games that cast nothing, by turn" values={report.nothingByTurn.slice(0, Math.min(8, ctx.settings.turns))} label={(i) => `T${i + 1}`} highlight={(i) => i > 0 && (report.nothingByTurn[i] ?? 0) >= 0.25} />
            <p className="text-xs text-[var(--muted)]">Turn 1 is usually blank. A high column on turns 2 to 4 usually means a gap in the curve at that cost.</p>
          </div>
        )}
        {tracks.some((t) => t.kind === 'stuck') && (
          <div className="relative flex flex-col gap-2 rounded-xl border border-[var(--border)] px-4 py-3">
            <span className="text-xs text-[var(--muted)]">Cards stuck in hand after turn {ctx.settings.turns}</span>
            <button type="button" aria-label="Stop watching stuck cards" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center text-[var(--muted)] hover:text-red-400" onClick={() => onTrack(ctx.settings.track.filter((x) => x.kind !== 'stuck'))}>×</button>
            {report.stuck.length ? (
              <ul className="flex flex-col gap-1.5">
                {report.stuck.map((s) => {
                  const card = ctx.byName.get(s.name);
                  const img = card ? imageOf(card, 'small') : null;
                  return (
                    <li key={s.name} className="flex items-center gap-3 text-sm">
                      {img ? <Image src={img} alt="" width={32} height={45} className="rounded" unoptimized /> : <span className="h-[45px] w-8 rounded bg-[var(--surface-hover)]" />}
                      <CardName name={s.name} card={card} onOpen={ctx.onOpen} className="min-w-0 flex-1 truncate" />
                      <span className="tabular-nums text-[var(--muted)]">{pct(s.share)} of games drawn</span>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="text-sm text-[var(--muted)]">Nothing is regularly stuck in hand: the curve and colours keep up.</p>}
          </div>
        )}
        <TrackPicker have={ctx.settings.track} hasCommander={!!ctx.commander} onAdd={(t) => onTrack([...ctx.settings.track, t])} />
      </section>

      {tableOn && (
        <section className={box}>
          <h3 className="font-semibold">Against the table</h3>
          <p className="text-sm">{ctx.commander ? <>Your commander was removed or countered <b className="tabular-nums">{one(report.commanderLost)}</b> times a game on average, and came back with its tax. </> : null}<b className="tabular-nums">{one(report.countered)}</b> spells a game were countered.</p>
        </section>
      )}

      <BestSeven ctx={ctx} />

      <details className="rounded-xl border border-[var(--border)] px-4 py-3 text-[13px]">
        <summary className="min-h-9 cursor-pointer py-1 text-[var(--muted)]">What this run doesn&apos;t model: {unmodelled.length} cards are cast for their cost only, and nothing interacts with you{tableOn ? ' beyond the table you set' : ''}.</summary>
        <p className="mt-2 text-[var(--muted)]">Draw spells draw, engines draw each turn, tutors fetch, rituals and Treasures make mana. These cards do nothing more than cost their mana here: no combat, no triggers, no copies. Real games in Forge play them for real.</p>
        <p className="mt-2 leading-relaxed">{unmodelled.map((n, i) => <span key={n}>{i ? ' · ' : ''}<CardName name={n} card={ctx.byName.get(n)} onOpen={ctx.onOpen} /></span>)}</p>
      </details>
    </div>
  );
}

function TrackPicker({ have, hasCommander, onAdd }: { have: Track[]; hasCommander: boolean; onAdd: (t: Track) => void }) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Record<string, number>>({});
  const free = TRACKS.filter((t) => (t.kind !== 'commander' || hasCommander) && (t.turn !== undefined || !have.some((h) => h.kind === t.kind)));
  if (have.length >= 8) return null;
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className={`${C.btn} self-start`} aria-expanded={open} onClick={() => setOpen((x) => !x)}>＋ Watch another number</button>
      {open && (
        <ul className="flex flex-col">
          {free.map((t) => {
            const turn = turns[t.kind] ?? t.turn;
            const track = cleanTrack({ kind: t.kind, turn })!;
            const already = have.some((h) => trackKey(h) === trackKey(track));
            return (
              <li key={t.kind} className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] py-2 text-sm">
                <span className="min-w-0 flex-[1_1_14rem]"><b className="font-semibold">{t.label}</b> <span className="text-[var(--muted)]">· {t.what}</span></span>
                {t.turn !== undefined && (
                  <label className="flex items-center gap-1.5">turn
                    <select className="min-h-11 rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value={turn} onChange={(e) => setTurns((x) => ({ ...x, [t.kind]: Number(e.target.value) }))}>
                      {Array.from({ length: 10 }, (_, k) => k + 1).map((n) => <option key={n}>{n}</option>)}
                    </select></label>
                )}
                <button type="button" className={C.btn} disabled={already} onClick={() => { onAdd(track); setOpen(false); }}>{already ? 'Watching' : 'Watch'}</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function BestSeven({ ctx }: { ctx: Ctx }) {
  const [state, setState] = useState<'idle' | 'running' | BestHand | Error>('idle');
  const find = () => {
    setState('running');
    runJob<BestHand>('best', { kind: 'best', deck: ctx.deck, commander: ctx.commander, seed: 7, settings: ctx.settings }).then(setState).catch((e) => { if (!replaced(e)) setState(e instanceof Error ? e : new Error('The search failed')); });
  };
  const r = typeof state === 'object' && !(state instanceof Error) ? state : null;
  return (
    <section data-tour="best-hand" className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 data-section="Best seven" className="font-semibold">The best opening seven</h3>
        <button data-tour="best-find" type="button" className={C.btn} onClick={find} disabled={state === 'running' || ctx.deck.length < 7}>{state === 'running' ? 'Searching… a few seconds' : r ? 'Search again' : 'Find it'}</button>
      </div>
      <p className="text-[13px] text-[var(--muted)]">The seven that meets your goals most often, built a card at a time and played out against shuffled libraries. You&apos;ll almost never draw it, but it shows which cards make this deck&apos;s ideal start.</p>
      {state instanceof Error && <p role="alert" className="text-sm text-red-300">{state.message}</p>}
      {r && (
        <>
          <ul data-tour="best-hand-cards" className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
            {r.cards.map((name, i) => {
              const card = ctx.byName.get(name);
              const img = card ? imageOf(card, 'normal') : null;
              return <li key={`${name}-${i}`}>{img ? <button type="button" onClick={() => card && ctx.onOpen(card)} className="block w-full"><Image src={img} alt={name} width={146} height={204} className="h-auto w-full rounded-lg" unoptimized /></button> : <span className="flex aspect-[5/7] items-center justify-center rounded-lg bg-[var(--surface-hover)] p-2 text-center text-xs">{name}</span>}</li>;
            })}
          </ul>
          <p className="text-sm">{r.goodStart !== null && <>From this hand a game is a good start <b>{pct(r.goodStart)}</b> of the time. </>}{ctx.commander && r.commanderAverage !== null && <>The commander comes down on turn <b>{one(r.commanderAverage)}</b> on average. </>}It spends <b>{one(r.spentBy4)}</b> mana by the end of turn four.</p>
        </>
      )}
    </section>
  );
}

// --- comparing ------------------------------------------------------------------------------

interface CompareResult { base: GoldfishReport; variants: Array<{ id: string; label: string; report: GoldfishReport; rows: Compared[] }> }

export function Compare({ ctx, decks, snapshots }: { ctx: Ctx; decks: api.PlaytestState['decks']; snapshots: api.PlaytestState['snapshots'] }) {
  const [source, setSource] = useState<'version' | 'deck'>(snapshots?.length ? 'version' : 'deck');
  const [snap, setSnap] = useState(snapshots?.[0]?.id ?? '');
  const [picked, setPicked] = useState<string[]>([]);
  const [state, setState] = useState<'idle' | 'running' | CompareResult | Error>('idle');
  const run = async () => {
    setState('running');
    try {
      const sides = source === 'version'
        ? [{ id: snap, ...(await api.playtestSnapshot(ctx.listId, snap)) }]
        : await Promise.all(picked.map(async (id) => ({ id, ...(await api.playtestDeck(ctx.listId, id)) })));
      const variants = sides.map((s) => {
        const tags = s.cardTags ?? ctx.cardTags;
        return { id: s.id, label: source === 'version' ? `As “${s.name}”` : s.name, deck: simDeck(s.cards, (c) => tags[c.name] ?? []), commander: s.commander ? simCard(s.commander, tags[s.commander.name] ?? []) : null };
      });
      const r = await runJob<CompareResult>('compare', { kind: 'compare', deck: ctx.deck, commander: ctx.commander, seed: 1, settings: ctx.settings, commanderName: ctx.commanderCard?.name ?? null, variants });
      setState(r);
    } catch (e) { if (!replaced(e)) setState(e instanceof Error ? e : new Error('The comparison failed')); }
  };
  const r = typeof state === 'object' && !(state instanceof Error) ? state : null;
  const can = source === 'version' ? !!snap : picked.length > 0;
  return (
    <div className="flex flex-col gap-4">
      <section className={box}>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Compare with">
          <button type="button" role="radio" aria-checked={source === 'version'} className={`${C.pill} ${source === 'version' ? C.on : C.off}`} onClick={() => setSource('version')}>An earlier version of this deck</button>
          <button type="button" role="radio" aria-checked={source === 'deck'} className={`${C.pill} ${source === 'deck' ? C.on : C.off}`} onClick={() => setSource('deck')}>Another of your decks</button>
        </div>
        {source === 'version' ? (
          snapshots?.length ? (
            <label className="flex flex-wrap items-center gap-2 text-sm">This deck now against
              <select className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value={snap} onChange={(e) => setSnap(e.target.value)}>
                {snapshots.map((s) => <option key={s.id} value={s.id}>{s.name} · {new Date(s.at).toLocaleDateString()} · {s.size} cards{s.auto ? ' (automatic)' : ''}</option>)}
              </select>
            </label>
          ) : <p className="text-sm text-[var(--muted)]">No snapshots yet. The deck takes one before each big change (Tune, Finish, an import), and you can take one from Cards → ⋯ → History.</p>
        ) : (
          decks?.length ? (
            <div className="flex flex-wrap gap-2">
              {decks.map((d) => {
                const on = picked.includes(d.id);
                return <button key={d.id} type="button" aria-pressed={on} disabled={!on && picked.length >= 3} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== d.id) : [...p, d.id]))} className={`${C.chip} ${on ? 'ring-id' : ''} disabled:opacity-40`}>{d.name}{d.commander && <span className="text-xs text-[var(--muted)]"> · {d.commander}</span>}</button>;
              })}
            </div>
          ) : <p className="text-sm text-[var(--muted)]">Your other decks show here once they have 40 cards or more.</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={C.go} disabled={!can || state === 'running'} onClick={run}>{state === 'running' ? 'Playing…' : 'Compare'}</button>
          <span className="text-[13px] text-[var(--muted)]">Same goals, same pilot, the same {ctx.settings.games.toLocaleString()} shuffles for each{source === 'deck' ? ' (up to three decks)' : ''}.</span>
        </div>
        {state instanceof Error && <p role="alert" className="text-sm text-red-300">{state.message}</p>}
      </section>
      {r?.variants.map((v) => {
        const good = v.rows.find((x) => x.id === 'good');
        const better = v.rows.filter((x) => x.diff.verdict === 'better' && x.id !== 'good').map((x) => x.label);
        const worse = v.rows.filter((x) => x.diff.verdict === 'worse' && x.id !== 'good').map((x) => x.label);
        const word = good ? verdictWord(good.diff.verdict) : null;
        return (
          <section key={v.id} className={box}>
            <h3 className="font-semibold">{v.label} against this deck</h3>
            {word && good && <p className="text-[15px]"><span className="font-semibold" style={{ color: word.color }}>{word.icon} {good.diff.verdict === 'same' ? 'No real difference overall' : `${word.word} overall`}</span>: a good start {fmt(good, good.b)} of the time against {fmt(good, good.a)} for this deck.</p>}
            {(better.length > 0 || worse.length > 0) && <p className="text-sm text-[var(--muted)]">{better.length > 0 && <>Better at: {better.join('; ')}. </>}{worse.length > 0 && <>Worse at: {worse.join('; ')}.</>}</p>}
            <CompareTable rows={v.rows} a="This deck" b={v.label.length > 22 ? 'That one' : v.label} />
          </section>
        );
      })}
    </div>
  );
}

// --- try a change ---------------------------------------------------------------------------------

interface Tested { out: string; into: ScryfallCard; rows: Compared[]; blind: boolean }
const refOf = (c: ScryfallCard): CardRef => ({ id: c.id, name: c.name, cmc: c.cmc ?? 0, manaCost: c.mana_cost ?? c.card_faces?.[0]?.mana_cost ?? '', typeLine: c.type_line ?? '', image: imageOf(c, 'small') });

export function TryAChange({ ctx, onStage, initial = 'swap' }: { ctx: Ctx; onStage: (out: ScryfallCard, into: ScryfallCard, why: string) => Promise<string | null>; initial?: 'swap' | 'lands' }) {
  const [mode, setMode] = useState<'swap' | 'lands'>(initial);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What to try">
        <button type="button" role="radio" aria-checked={mode === 'swap'} className={`${C.pill} ${mode === 'swap' ? C.on : C.off}`} onClick={() => setMode('swap')}>Swap a card</button>
        <button type="button" role="radio" aria-checked={mode === 'lands'} className={`${C.pill} ${mode === 'lands' ? C.on : C.off}`} onClick={() => setMode('lands')}>More or fewer lands</button>
      </div>
      {mode === 'swap' ? <Swap ctx={ctx} onStage={onStage} /> : <Lands ctx={ctx} />}
    </div>
  );
}

function Swap({ ctx, onStage }: { ctx: Ctx; onStage: (out: ScryfallCard, into: ScryfallCard, why: string) => Promise<string | null> }) {
  const outs = useMemo(() => [...new Set(ctx.cards.map((c) => c.card.name))].sort(), [ctx.cards]);
  const candidates = useMemo(() => [...new Map(ctx.extras.map((c) => [c.card.name, c.card])).values()], [ctx.extras]);
  const [out, setOut] = useState('');
  const [into, setInto] = useState('');
  const [state, setState] = useState<'idle' | 'running' | Error>('idle');
  const [tests, setTests] = useState<Tested[]>([]);
  const [staged, setStaged] = useState<Record<number, string>>({});
  const test = async () => {
    setState('running');
    try {
      let card = candidates.find((c) => c.name.toLowerCase() === into.trim().toLowerCase()) ?? null;
      if (!card) {
        const found = await api.search(`!"${into.trim().replace(/"/g, '')}"`);
        card = found.cards?.[0] ?? null;
      }
      if (!card) throw new Error(`Couldn’t find a card called “${into.trim()}”.`);
      const tags = ctx.cardTags[card.name] ?? [];
      const variantDeck = [...ctx.deck];
      const i = variantDeck.findIndex((c) => c.name === out);
      if (i < 0) throw new Error('Pick a card from the deck to take out.');
      const inSim = simCard(card, tags);
      variantDeck[i] = inSim;
      const r = await runJob<CompareResult>('swap', { kind: 'compare', deck: ctx.deck, commander: ctx.commander, seed: 1, settings: ctx.settings, commanderName: ctx.commanderCard?.name ?? null, variants: [{ id: 'swap', label: 'swap', deck: variantDeck, commander: ctx.commander }] });
      const named = new Set(ctx.settings.goals.flatMap((g) => g.conds.flatMap((c) => (c.kind === 'cards' ? [...(c.names ?? []), ...(c.tag ? ctx.deck.filter((x) => x.tags.includes(c.tag!)).map((x) => x.name) : [])] : []))));
      const blind = !modelled(ctx.deck[i]) && !modelled(inSim) && !named.has(out) && !named.has(card.name) && !(tags.some((t) => ctx.settings.goals.some((g) => g.conds.some((c) => c.kind === 'cards' && c.tag === t))));
      setTests((t) => [{ out, into: card!, rows: r.variants[0].rows, blind }, ...t].slice(0, 8));
      setState('idle');
    } catch (e) { if (!replaced(e)) setState(e instanceof Error ? e : new Error('The test failed')); }
  };
  return (
    <>
      <section className={box}>
        <h3 className="font-semibold">Try a swap before you make it</h3>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Take out</span>
          <select aria-label="Card to take out" className="min-h-11 max-w-[16rem] rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value={out} onChange={(e) => setOut(e.target.value)}>
            <option value="">a card in the deck…</option>{outs.map((n) => <option key={n}>{n}</option>)}
          </select>
          <span>put in</span>
          <input list="playtest-swap-in" aria-label="Card to put in" placeholder="Any card, or one from your Maybeboard" className={`${C.input} w-64 max-w-full`} value={into} onChange={(e) => setInto(e.target.value)} />
          <datalist id="playtest-swap-in">{candidates.map((c) => <option key={c.id} value={c.name} />)}</datalist>
          <button type="button" className={C.go} disabled={!out || !into.trim() || state === 'running'} onClick={test}>{state === 'running' ? 'Playing…' : 'Test it'}</button>
        </div>
        <p className="text-[13px] text-[var(--muted)]">The same {ctx.settings.games.toLocaleString()} shuffles with one card changed, so the only difference is the card. Cards from your Maybeboard and Sideboard are suggested as you type.</p>
        {state instanceof Error && <p role="alert" className="text-sm text-red-300">{state.message}</p>}
      </section>
      {tests.map((t, k) => {
        const good = t.rows.find((r) => r.id === 'good');
        const word = good ? verdictWord(good.diff.verdict) : null;
        return (
          <section key={`${t.out}-${t.into.name}-${k}`} className={box}>
            <h3 className="font-semibold">−{t.out} · +{t.into.name}</h3>
            {t.blind
              ? <p className="text-sm text-[#fab219]">This test can only see the two cards&apos; costs: neither one makes mana, draws, tutors or is named in a goal, so the autopilot plays them alike. Real games in Forge can tell them apart.</p>
              : word && good && <p className="text-[15px]"><span className="font-semibold" style={{ color: word.color }}>{word.icon} {good.diff.verdict === 'same' ? 'No real difference' : word.word}</span>: a good start {fmt(good, good.b)} of the time, against {fmt(good, good.a)} now.</p>}
            <CompareTable rows={t.rows} a="Now" b="With the swap" />
            <div className="flex flex-wrap items-center gap-3">
              {staged[k] ? <span className="text-sm text-[#7fd1a8]">{staged[k]}</span> : (
                <button type="button" className={C.btn} onClick={async () => {
                  const outCard = ctx.byName.get(t.out);
                  if (!outCard) return;
                  const msg = await onStage(outCard, t.into, `Playtest: ${good ? `good start ${fmt(good, good.a)} → ${fmt(good, good.b)}` : 'tested'} over ${ctx.settings.games.toLocaleString()} games.`);
                  setStaged((s) => ({ ...s, [k]: msg ?? 'In Tune → Your changes. Nothing changes until you apply it there.' }));
                }}>Add to Your changes in Tune</button>
              )}
            </div>
          </section>
        );
      })}
    </>
  );
}

interface SweepRow { delta: number; lands: number; rows: Compared[] }

function Lands({ ctx }: { ctx: Ctx }) {
  const [state, setState] = useState<'idle' | 'running' | SweepRow[] | Error>('idle');
  const keep = useMemo(() => ctx.settings.goals.flatMap((g) => g.conds.flatMap((c) => (c.kind === 'cards' && c.names ? c.names : []))), [ctx.settings.goals]);
  const run = () => {
    setState('running');
    runJob<SweepRow[]>('sweep', { kind: 'sweep', deck: ctx.deck, commander: ctx.commander, seed: 1, settings: ctx.settings, deltas: [-3, -2, -1, 0, 1, 2, 3], keep })
      .then(setState).catch((e) => { if (!replaced(e)) setState(e instanceof Error ? e : new Error('The test failed')); });
  };
  const rows = Array.isArray(state) ? state : null;
  const now = ctx.deck.filter((c) => c.kind === 'land').length;
  return (
    <section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">More or fewer lands</h3>
        <button type="button" className={C.go} disabled={state === 'running'} onClick={run}>{state === 'running' ? 'Playing…' : rows ? 'Play again' : `Try ${now - 3} to ${now + 3} lands`}</button>
      </div>
      <p className="text-[13px] text-[var(--muted)]">
        The deck with up to three lands more or fewer, the same size. <Tip label="How the lands change">A land added takes the place of the most expensive spell that isn&apos;t mana, draw or named in a goal; a land cut becomes a spell of the deck&apos;s usual cost that does nothing else. The added land is your most common one.</Tip>
      </p>
      {state instanceof Error && <p role="alert" className="text-sm text-red-300">{state.message}</p>}
      {rows && (() => {
        const good = rows.map((r) => r.rows.find((x) => x.id === 'good'));
        const missed = rows.map((r) => r.rows.find((x) => x.id === 'missed4'));
        const best = rows.filter((r, i) => good[i]?.diff.verdict === 'better').sort((a, b) => (good[rows.indexOf(b)]?.b ?? 0) - (good[rows.indexOf(a)]?.b ?? 0))[0];
        return (
          <>
            <LineChart title="Good start and missed land drops, by land count" label={(i) => `${rows[i].lands} lands`} format={(v) => `${Math.round(v * 100)}%`}
              max={Math.min(1, Math.ceil(Math.max(0.05, ...good.map((g) => (g?.b ?? 0) / 100), ...missed.map((m) => (m?.b ?? 0) / 100)) * 1.25 * 20) / 20)}
              series={[
                ...(good[0] ? [{ name: 'Good start', color: '#e8c558', values: good.map((g) => (g?.b ?? 0) / 100) }] : []),
                { name: 'Missed a land drop by turn 4', color: '#d03b3b', values: missed.map((m) => (m?.b ?? 0) / 100), dashed: true },
              ]}
              marks={[{ i: 3, color: 'var(--muted)' }]} />
            <p className="text-sm">{best ? <>At <b>{best.lands} lands</b> the deck gets a good start more often than at {now}, and the range clears zero. </> : <>No land count from {now - 3} to {now + 3} beats {now} by more than the dice. </>}
              <span className="text-[var(--muted)]">Lands are set on the Plan; Tune&apos;s Lands adds or cuts them.</span></p>
          </>
        );
      })()}
    </section>
  );
}

// --- which cards pull their weight ------------------------------------------------------------------

export function Cards({ ctx, impact, games }: { ctx: Ctx; impact: CardImpact[]; games: number }) {
  const [all, setAll] = useState(false);
  const top = impact.slice(0, 8), bottom = impact.slice(-8).reverse();
  const rows = all ? impact : [...top, ...bottom.filter((b) => !top.some((t) => t.name === b.name))];
  const span = Math.max(10, ...impact.map((c) => Math.min(30, Math.max(Math.abs(c.lo), Math.abs(c.hi)))));
  return (
    <section className={box}>
      <h3 data-section="Cards" className="font-semibold">Which cards pull their weight</h3>
      <p className="text-[13px] text-[var(--muted)]">How much more often a game is a good start when the card shows up by turn 3 than when it doesn&apos;t, with its range. Like a &ldquo;games in hand&rdquo; win rate, with your goals in place of wins.</p>
      {impact.length === 0 ? <p className="text-sm text-[var(--muted)]">Add a must goal, or play more games: each card needs enough games either way to say anything.</p> : (
        <ul className="flex flex-col">
          {rows.map((c) => {
            const good = c.lo > 0 ? true : c.hi < 0 ? false : null;
            return (
              <li key={c.name} className="grid grid-cols-[minmax(0,1fr)_7rem_4.5rem] items-center gap-3 border-t border-[var(--border)] py-1.5 text-sm sm:grid-cols-[minmax(0,1fr)_12rem_5rem]">
                <span className="min-w-0 truncate"><CardName name={c.name} card={ctx.byName.get(c.name)} onOpen={ctx.onOpen} /> <span className="text-xs text-[var(--faint)]">· {c.seen} games</span></span>
                <RangeBar mean={c.delta} lo={c.lo} hi={c.hi} span={span} good={good} />
                <span className="text-right tabular-nums" style={{ color: good === null ? 'var(--muted)' : good ? STATUS.good : STATUS.bad }}>{signed(c.delta)} pts</span>
              </li>
            );
          })}
        </ul>
      )}
      {impact.length > 16 && <button type="button" className="self-start text-[13px] text-[var(--muted)] underline underline-offset-4" onClick={() => setAll((x) => !x)}>{all ? 'Show the top and bottom only' : `Show all ${impact.length}`}</button>}
      <p className="text-xs text-[var(--muted)]">Hints, not verdicts: at {games.toLocaleString()} games most ranges are several points wide, and a card the autopilot only casts for its cost can look worse just for taking a mana card&apos;s place. Green or red means the whole range is on one side of zero.</p>
    </section>
  );
}

// --- one game, turn by turn -------------------------------------------------------------------------

export function Watch({ ctx, initial = 'any', autoplay = false }: { ctx: Ctx; initial?: WatchFilter; autoplay?: boolean }) {
  const [filter, setFilter] = useState<WatchFilter>(initial);
  const [start, setStart] = useState(0);
  const [state, setState] = useState<'idle' | 'running' | { index: number | null; log: GameLog | null } | Error>('idle');
  const commanderName = ctx.commanderCard?.name ?? null;
  const go = (from: number, f = filter) => {
    setState('running');
    runJob<{ index: number | null; log: GameLog | null }>('watch', { kind: 'game', deck: ctx.deck, commander: ctx.commander, seed: 1, settings: ctx.settings, start: from, filter: f })
      .then((r) => { setState(r); if (r.index !== null) setStart(r.index); }).catch((e) => { if (!replaced(e)) setState(e instanceof Error ? e : new Error('That didn’t work')); });
  };
  // Opened from a goal's "watch a game that missed it": show one at once.
  const first = useRef(autoplay);
  useEffect(() => { if (first.current) { first.current = false; go(0); } });
  const r = typeof state === 'object' && !(state instanceof Error) ? state : null;
  const name = (n: string) => <CardName key={n} name={n} card={ctx.byName.get(n) ?? (ctx.commanderCard?.name === n ? ctx.commanderCard : undefined)} onOpen={ctx.onOpen} />;
  const list = (ns: string[]) => (ns.length ? ns.map((n, i) => <span key={`${n}-${i}`}>{i ? ', ' : ''}{name(n)}</span>) : <span className="text-[var(--faint)]">nothing</span>);
  return (
    <section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 data-section="Watch a game" className="font-semibold">{r?.index !== null && r?.index !== undefined ? `Game ${r.index + 1} of ${ctx.settings.games.toLocaleString()}` : 'Watch one game'}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Which games" className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2 text-sm" value={filter} onChange={(e) => { const f = e.target.value as WatchFilter; setFilter(f); go(0, f); }}>
            <option value="any">Any game</option><option value="bad">Games that weren&apos;t a good start</option><option value="good">Good starts</option><option value="mulligan">Games with a mulligan</option>
            {ctx.settings.goals.filter((g) => g.weight === 'must').map((g) => <option key={g.id} value={`goal:${g.id}`}>Games that missed: {describeGoal(g, commanderName)}</option>)}
          </select>
          <button type="button" className={C.btn} aria-label="Previous match" disabled={state === 'running' || start === 0} onClick={() => go(Math.max(0, start - 1))}>◀</button>
          <button type="button" className={C.go} disabled={state === 'running'} onClick={() => go(r?.index !== null && r?.index !== undefined ? r.index + 1 : 0)}>{r ? 'Next ▶' : 'Show a game'}</button>
        </div>
      </div>
      <p className="text-[13px] text-[var(--muted)]">One of the games the numbers come from, turn by turn, with what the autopilot drew, played and cast. A quick way to see why a goal is missed.</p>
      {state instanceof Error && <p role="alert" className="text-sm text-red-300">{state.message}</p>}
      {r && !r.log && <p className="text-sm text-[var(--muted)]">No game in this run matches.</p>}
      {r?.log && (
        <>
          <p className="text-sm">Kept {r.log.hand.length}{r.log.mulligans ? ` after ${r.log.mulligans} mulligan${r.log.mulligans > 1 ? 's' : ''}` : ''}: {list(r.log.hand)}.</p>
          <ol className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">
            {r.log.record?.map((t) => {
              const missed = ctx.settings.goals.filter((g, i) => g.weight === 'must' && g.by === t.turn && r.log!.goals[i] === null);
              return (
                <li key={t.turn} className={`flex flex-col gap-1 rounded-xl border p-3 text-[13px] ${missed.length ? 'border-[#d03b3b]/70' : 'border-[var(--border)]'}`}>
                  <span className="font-semibold">Turn {t.turn} <span className="font-normal text-[var(--muted)]">· {t.mana} mana · spent {t.spent}</span></span>
                  <span><span className="text-[var(--muted)]">Drew </span>{list(t.drew)}</span>
                  <span><span className="text-[var(--muted)]">Land </span>{t.land ? name(t.land) : <span className="text-[#fab219]">none</span>}</span>
                  <span><span className="text-[var(--muted)]">Cast </span>{list(t.cast)}</span>
                  {t.events.map((e) => <span key={e} className="text-[#c3a6e6]">{e}</span>)}
                  {missed.map((g) => <span key={g.id} className="text-[#ef8a74]">✗ Missed: {describeGoal(g, commanderName)}</span>)}
                </li>
              );
            })}
          </ol>
          <ul className="flex flex-col gap-1 text-sm">
            {ctx.settings.goals.map((g, i) => {
              const at = r.log!.goals[i];
              const ok = g.weight === 'fail' ? at === null : at !== null;
              return <li key={g.id}><span style={{ color: ok ? STATUS.good : STATUS.bad }}>{ok ? '✓' : '✗'}</span> {describeGoal(g, commanderName)}{at !== null ? <span className="text-[var(--muted)]"> · turn {at}</span> : null}</li>;
            })}
          </ul>
        </>
      )}
    </section>
  );
}

export type { Goal };
export { refOf };
