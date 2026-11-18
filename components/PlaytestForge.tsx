'use client';

/**
 * Real games: this deck against up to three of your others, played by
 * Forge's AI with Forge's full rules - every card does what it says. Slower
 * than the autopilot (seconds to a minute a game), so it runs in the
 * background and lands in the jobs menu. Each game is read into numbers -
 * who won and how, when the commander landed and how often it died, damage,
 * knockouts - and any game can be watched turn by turn.
 */

import { useCallback, useEffect, useState } from 'react';

import CardName from './CardName';
import { C } from './PlanTab';
import { LineChart, SERIES_COLORS } from './PlaytestChart';
import Tip from './Tip';
import * as api from '@/lib/api';
import type { OtherDeck } from '@/lib/playtest-server';
import type { ForgeGame } from '@/lib/forge-log';
import type { ScryfallCard } from '@/lib/scryfall';
import { UPDATING_TITLE, useUpdating } from '@/lib/use-reach';

interface Props {
  listId: string;
  decks: OtherDeck[];
  deckName: string | null;
  /** False when the test plan picks the decks and starts the run: only progress and results show here. */
  controls?: boolean;
  /** Changed by the page after it starts a run, to read the runs again. */
  reloadKey?: number;
  byName: Map<string, ScryfallCard>;
  onOpen: (card: ScryfallCard) => void;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const one = (x: number | null) => (x === null ? '–' : x.toFixed(1));
const box = 'flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4';

export default function PlaytestForge({ listId, decks, byName, onOpen, controls = true, reloadKey = 0 }: Props) {
  const updating = useUpdating();
  const [state, setState] = useState<api.ForgeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [games, setGames] = useState(10);
  const [shown, setShown] = useState<api.ForgeRun | null>(null);
  const load = useCallback(() => api.forgeState(listId).then((s) => { setState(s); setShown((cur) => (cur && s.runs.some((r) => r.id === cur.id) ? cur : s.latest)); return s; }).catch((e) => { setError(e instanceof Error ? e.message : 'Couldn’t read Forge’s runs.'); return null; }), [listId]);
  useEffect(() => { void load(); }, [load, reloadKey]);
  const running = state?.job?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void load().then((s) => { if (s && s.job?.status !== 'running' && s.latest) setShown(s.latest); }); }, 3000);
    return () => clearInterval(t);
  }, [running, load]);

  const start = async () => {
    setError(null);
    try { await api.startForge(listId, picked, games); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'Forge couldn’t start.'); }
  };
  const open = async (id: string) => { try { setShown((await api.forgeRun(listId, id)).run); } catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t open that run.'); } };

  if (!state) return <p className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center text-sm text-[var(--muted)]">{error ?? 'Reading Forge’s runs…'}</p>;
  const perGame = picked.length >= 3 ? 25 : picked.length === 2 ? 15 : 3;
  return (
    <div className="flex flex-col gap-4">
      <section className={box}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 data-section="Real games" className="font-semibold">Real games against your other decks</h3>
          <Tip label="About Forge">Forge is an open-source Magic program with a full rules engine and computer players. The app hands it your decks and reads back every game. Its players are rule-based, not trained: they attack and block well and play combo badly, so use it for how the deck holds up and how fast it is, not as a power ranking.</Tip>
        </div>
        {!controls ? (
          <>
            {running && <p role="status" className="text-sm">{state.job?.detail || 'Starting Forge'}…{state.job?.total ? <span className="text-[var(--muted)]"> ({state.job.done ?? 0} of {state.job.total})</span> : null} You can leave the page; it shows in the jobs menu.</p>}
            {state.job?.status === 'failed' && <p role="alert" className="text-sm text-red-300">{state.job.error}</p>}
            {!running && !state.runs.length && <p className="text-sm text-[var(--muted)]">No real games yet. Pick the decks in step 1 and play.</p>}
          </>
        ) : !state.status.ready ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="text-[#fab219]">Forge isn&apos;t set up on this server yet.</p>
            <p className="text-[var(--muted)]">{state.status.why}</p>
            <p className="text-[var(--muted)]">Everything else on this tab works without it.</p>
          </div>
        ) : (
          <>
            <p className="text-[13px] text-[var(--muted)]">Pick up to three decks to sit at the table with this one. Forge plays them in the background; seats rotate so every deck goes first in turn.</p>
            {decks.length ? (
              <div className="flex flex-wrap gap-2">
                {decks.map((d) => {
                  const on = picked.includes(d.id);
                  return <button key={d.id} type="button" aria-pressed={on} disabled={!on && picked.length >= 3} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== d.id) : [...p, d.id]))} className={`${C.chip} ${on ? 'ring-id' : ''} disabled:opacity-40`}>{d.name}{d.commander && <span className="text-xs text-[var(--muted)]"> · {d.commander}</span>}</button>;
                })}
              </div>
            ) : <p className="text-sm text-[var(--muted)]">Your other decks show here once they have 40 cards or more.</p>}
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">Play
                <select className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value={games} onChange={(e) => setGames(Number(e.target.value))}>{[4, 10, 20, 50].map((n) => <option key={n} value={n}>{n} games</option>)}</select></label>
              <button type="button" className={C.go} disabled={!picked.length || running || state.busy || updating} title={updating ? UPDATING_TITLE : undefined} onClick={start}>{running ? 'Playing…' : 'Play the table'}</button>
              {picked.length > 0 && !running && <span className="text-[13px] text-[var(--muted)]">About {Math.max(1, Math.round((games * perGame) / 60))} minute{Math.round((games * perGame) / 60) > 1 ? 's' : ''} on this server. You can leave the page; it shows in the jobs menu.</span>}
            </div>
            {running && <p role="status" className="text-sm">{state.job?.detail || 'Starting Forge'}…{state.job?.total ? <span className="text-[var(--muted)]"> ({state.job.done ?? 0} of {state.job.total})</span> : null}</p>}
            {state.job?.status === 'failed' && <p role="alert" className="text-sm text-red-300">{state.job.error}</p>}
          </>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {state.runs.length > 1 && (
          <label className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">Earlier runs
            <select className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2 text-[var(--foreground)]" value={shown?.id ?? ''} onChange={(e) => void open(e.target.value)}>
              {state.runs.filter((r) => r.status === 'done').map((r) => <option key={r.id} value={r.id}>{new Date(r.at).toLocaleString()} · {r.games} games · {r.decks.map((d) => d.name).join(', ')}</option>)}
            </select></label>
        )}
      </section>
      {shown?.stats && shown.played && <RunView listId={listId} run={shown} byName={byName} onOpen={onOpen} />}
    </div>
  );
}

function RunView({ listId, run, byName, onOpen }: { listId: string; run: api.ForgeRun; byName: Map<string, ScryfallCard>; onOpen: (c: ScryfallCard) => void }) {
  const name = (key: string | null) => run.decks.find((d) => d.key === key)?.name ?? '—';
  const stats = run.stats!;
  const played = run.played!;
  const [game, setGame] = useState<number | null>(null);
  const me = stats.decks[0];
  const others = stats.decks.slice(1);
  const best = [...stats.decks].sort((a, b) => b.wins - a.wins)[0];
  const even = 1 / run.decks.length;
  const firstSkew = Math.max(...stats.decks.map((d) => d.wentFirst)) - Math.min(...stats.decks.map((d) => d.wentFirst));
  const kill = (out: string, by: string) => stats.kills.find((k) => k.out === out && k.by === by)?.n ?? 0;
  return (
    <>
      <section className={box}>
        <h3 className="font-semibold">{played.length} games · {new Date(run.at).toLocaleDateString()}</h3>
        <p className="text-[15px]">
          {name(me.key)} won <b>{me.wins} of {played.length}</b> ({pct(me.wins / (played.length || 1))}; an even table is {pct(even)}).
          {' '}{me.range[0] > even ? 'That is more than its share, beyond the dice.' : me.range[1] < even ? 'That is less than its share, beyond the dice.' : `With ${played.length} games that is within the dice: likely ${pct(me.range[0])}–${pct(me.range[1])}.`}
          {best.key !== me.key && <> {name(best.key)} won the most ({best.wins}).</>}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead><tr className="text-xs text-[var(--muted)]">
              <th className="py-1.5 pr-3 font-medium">Deck</th><th className="px-2 text-right font-medium">Wins</th><th className="px-2 text-right font-medium">Commander lands</th>
              <th className="px-2 text-right font-medium">Commander dies</th><th className="px-2 text-right font-medium">Damage a game</th><th className="px-2 text-right font-medium">Knockouts</th><th className="px-2 text-right font-medium">Out in round</th><th className="px-2 text-right font-medium">Short on lands</th>
            </tr></thead>
            <tbody>
              {[me, ...others].map((d) => (
                <tr key={d.key} className="border-t border-[var(--border)]">
                  <td className="py-2 pr-3">{d.key === me.key ? <b>{name(d.key)}</b> : name(d.key)}</td>
                  <td className="px-2 text-right tabular-nums">{d.wins} <span className="text-xs text-[var(--faint)]">{pct(d.range[0])}–{pct(d.range[1])}</span></td>
                  <td className="px-2 text-right tabular-nums">{d.commanderRound === null ? 'never' : `round ${one(d.commanderRound)}`}</td>
                  <td className="px-2 text-right tabular-nums">{one(d.commanderDied)} a game</td>
                  <td className="px-2 text-right tabular-nums">{Math.round(d.damage)}{d.commanderDamage >= 1 ? <span className="text-xs text-[var(--muted)]"> ({Math.round(d.commanderDamage)} by the commander)</span> : null}</td>
                  <td className="px-2 text-right tabular-nums">{d.knockouts}</td>
                  <td className="px-2 text-right tabular-nums">{one(d.outRound)}</td>
                  <td className="px-2 text-right tabular-nums">{pct(d.shortLands)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--muted)]">“Commander dies” counts it leaving the battlefield; it comes back with its tax. “Short on lands”: fewer than four lands played by round 4. The ranges after wins are where the true win rate most likely sits.</p>
        {firstSkew > played.length / 2 && <p className="text-xs text-[#fab219]">Seats were uneven in this run (an older run, before seats rotated): read the wins with care.</p>}
      </section>

      <div className="flex flex-wrap gap-4">
        <section className={`${box} min-w-0 flex-[1_1_20rem]`}>
          <h3 className="font-semibold">Who knocked out whom</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-center text-sm">
              <thead><tr className="text-xs text-[var(--muted)]"><th className="py-1 text-left font-medium">Knocked out ↓ by →</th>{run.decks.map((d) => <th key={d.key} className="px-2 font-medium">{d.name.length > 12 ? `${d.name.slice(0, 11)}…` : d.name}</th>)}</tr></thead>
              <tbody>{run.decks.map((v) => <tr key={v.key} className="border-t border-[var(--border)]"><td className="py-1.5 text-left">{v.name}</td>{run.decks.map((k) => <td key={k.key} className="px-2 tabular-nums">{v.key === k.key ? <span className="text-[var(--faint)]">–</span> : kill(v.key, k.key) || <span className="text-[var(--faint)]">0</span>}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </section>
        <section className={`${box} min-w-0 flex-[1_1_20rem]`}>
          <h3 className="font-semibold">What {name(me.key)} cast most</h3>
          <ol className="flex flex-col gap-1 text-sm">{me.topCast.slice(0, 8).map(([n, k]) => <li key={n} className="flex justify-between gap-3"><CardName name={n} card={byName.get(n)} onOpen={onOpen} className="truncate" /><span className="tabular-nums text-[var(--muted)]">{k}</span></li>)}</ol>
        </section>
      </div>

      <section className={box}>
        <h3 className="font-semibold">Every game</h3>
        <ul className="flex flex-col">
          {played.map((g, i) => (
            <li key={i} className="border-t border-[var(--border)]">
              <button type="button" className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-left text-sm hover:bg-[var(--surface-hover)]" aria-expanded={game === i} onClick={() => setGame(game === i ? null : i)}>
                <span className="w-8 tabular-nums text-[var(--muted)]">{i + 1}</span>
                <span className={`min-w-0 flex-1 ${g.winner === me.key ? 'font-semibold text-[#7fd1a8]' : ''}`}>{g.draw ? 'A draw (time ran out)' : `${name(g.winner)} won`} <span className="font-normal text-[var(--muted)]">in round {g.rounds}</span></span>
                <span className="text-xs text-[var(--muted)]">{name(g.first)} went first</span>
              </button>
              {game === i && <GameView listId={listId} runId={run.id} n={i} decks={run.decks} byName={byName} onOpen={onOpen} />}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function GameView({ listId, runId, n, decks, byName, onOpen }: { listId: string; runId: string; n: number; decks: api.ForgeRun['decks']; byName: Map<string, ScryfallCard>; onOpen: (c: ScryfallCard) => void }) {
  const [g, setG] = useState<ForgeGame | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => { api.forgeGame(listId, runId, n).then((r) => setG(r.game)).catch((e) => setErr(e instanceof Error ? e.message : 'Couldn’t read the game.')); }, [listId, runId, n]);
  const name = (key: string | null) => decks.find((d) => d.key === key)?.name ?? '—';
  if (err) return <p className="pb-3 text-sm text-red-300">{err}</p>;
  if (!g) return <p className="pb-3 text-sm text-[var(--muted)]">Reading the game…</p>;
  const turns = all ? g.turns : g.turns.filter((t) => t.cast.length || t.out.length || t.died.length || t.hits.some((h) => h.n >= 3));
  return (
    <div className="flex flex-col gap-3 pb-4">
      <LineChart title="Life by round" format={(v) => String(Math.round(v))} max={Math.max(40, ...Object.values(g.life).flat())} label={(i) => `Round ${i + 1}`}
        series={decks.map((d, i) => ({ name: d.name, color: SERIES_COLORS[i % SERIES_COLORS.length], values: (g.life[d.key] ?? []).map((v) => Math.max(0, v)) }))} />
      <p className="text-sm">{g.ko.map((k, i) => <span key={i}>{i ? ' · ' : ''}{name(k.deck)} out in round {k.round}{k.by ? `, by ${name(k.by)}` : ''}{k.cause === 'commander damage' ? ' (commander damage)' : ''}</span>)}</p>
      <ol className="flex flex-col gap-1.5 text-[13px]">
        {turns.map((t, i) => (
          <li key={i} className="rounded-lg border border-[var(--border)] px-3 py-2">
            <span className="font-semibold">Round {t.round} · {name(t.who)}</span>
            {t.land && <span className="text-[var(--muted)]"> · land: {t.land}</span>}
            {t.cast.length > 0 && <div>Cast {t.cast.map((c, k) => <span key={k}>{k ? ', ' : ''}<CardName name={c} card={byName.get(c)} onOpen={onOpen} /></span>)}</div>}
            {t.hits.length > 0 && <div className="text-[var(--muted)]">{Object.entries(t.hits.reduce<Record<string, number>>((m, h) => { m[h.to] = (m[h.to] ?? 0) + h.n; return m; }, {})).map(([to, k]) => `${name(to)} takes ${k}`).join(' · ')}</div>}
            {t.died.map((d, k) => <div key={k} className="text-[#c3a6e6]">{d} leaves the battlefield</div>)}
            {t.out.map((o) => <div key={o} className="text-[#ef8a74]">{name(o)} is out</div>)}
          </li>
        ))}
      </ol>
      <button type="button" className="self-start text-[13px] text-[var(--muted)] underline underline-offset-4" onClick={() => setAll((x) => !x)}>{all ? 'Only the turns where something happened' : `Every turn (${g.turns.length})`}</button>
    </div>
  );
}
