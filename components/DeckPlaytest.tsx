'use client';

/**
 * The Playtest tab, built around a test plan, the way the Plan tab is built
 * around the deck's plan:
 *
 *   1  What do you want to find out?  consistency, did my changes help, a
 *      comparison with other decks, a swap, the land count, real games
 *   2  What counts as a good game?     goals as a sentence, from the Plan,
 *      the owner, or the ✦ helper
 *   3  How should it play?            pilot, keep rule, pretend table (folded)
 *   4  Run                             named for what it does
 *
 * Nothing plays until Run. A plan can be saved under a name and picked again.
 * After a run the plan folds to one line and the results lead: the answer,
 * what changed since the run before, one card per goal, the numbers the
 * owner pins, then tools to dig deeper (cards that pull their weight, one
 * game turn by turn, a hand to play). The last consistency run is kept with
 * the deck and marked out of date when the deck or the plan changes.
 * Simulations run in a worker, in the browser; real games run in Forge on
 * the server.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { lastGoodStartKey } from './DeckGlance';
import CardText from './CardText';
import { C } from './PlanTab';
import PlaytestForge from './PlaytestForge';
import PlaytestGoals from './PlaytestGoals';
import PlaytestHelp from './PlaytestHelp';
import PlaytestSettings, { summary } from './PlaytestSettings';
import PlaytestTable from './PlaytestTable';
import {
  Cards, compareRun, CompareResults, Consistency, DeckPick, LandsResult, landsRun, refOf, SnapshotPick, SwapPick, SwapResults, swapRun, Watch,
  type CompareResult, type Ctx, type SweepRow, type Tested,
} from './PlaytestViews';
import { replaced, runJob } from './playtest-worker';
import Tip from './Tip';
import * as api from '@/lib/api';
import { lookCard } from '@/lib/card-cache';
import type { ListedCard } from '@/lib/db';
import type { SavedRun } from '@/lib/deck-plan';
import { DEFAULT_SETTINGS, QUESTIONS, simCard, type GoldfishReport, type GoldfishSettings as Settings, type TestPlan } from '@/lib/goldfish';
import type { WatchFilter } from '@/lib/goldfish.worker';
import { describeGoal, type Goal } from '@/lib/playtest-goals';
import { answer, STATUS_WORD, type CardImpact } from '@/lib/playtest-stats';
import type { ScryfallCard } from '@/lib/scryfall';
import { UPDATING_TITLE, useUpdating } from '@/lib/use-reach';

interface Props {
  listId: string;
  commander: ScryfallCard | null;
  /** The main board. */
  cards: ListedCard[];
  /** The Maybeboard and Sideboard: cards to try in a swap. */
  extras?: ListedCard[];
  onOpen?: (card: ScryfallCard) => void;
  onTab?: (tab: string) => void;
}

const STATUS_STYLE = { steady: { icon: '✓', color: '#0ca30c' }, mixed: { icon: '◐', color: '#fab219' }, slow: { icon: '▲', color: '#fab219' }, none: { icon: '·', color: 'var(--muted)' } } as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

type Previous = NonNullable<SavedRun['previous']>;
type Run = { state: 'idle' | 'running' } | { state: 'done'; report: GoldfishReport; impact: CardImpact[]; ms: number; at: string; deckKey: string; settingsKey: string; cards: string[]; previous: Previous | null } | { state: 'failed'; error: string };
const fromSaved = (r: SavedRun): Run => ({ state: 'done', report: r.report as GoldfishReport, impact: (r.impact ?? []) as CardImpact[], ms: r.ms, at: r.at, deckKey: r.deckKey, settingsKey: r.settingsKey, cards: r.cards ?? [], previous: r.previous ?? null });

/** A short hash, to tell whether the deck or the test changed since a run. */
function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
/** What a run depends on: the cards (and their tags) and every setting but the numbers on show and the question. */
const deckKeyOf = (commander: ScryfallCard | null, cards: ListedCard[], tags: Record<string, string[]> | undefined) =>
  hash(JSON.stringify([commander?.id ?? null, cards.map((c) => `${c.quantity}x${c.card.id}`).sort(), tags ?? {}]));
const settingsKeyOf = (s: Settings) => hash(JSON.stringify({ ...s, track: undefined, test: undefined, goals: s.goals.map(({ why: _w, source: _s, ...g }) => { void _w; void _s; return g; }) }));
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 60 * 24 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};
/** Cards in `now` and not in `then` (by copies), and the other way round: "2 Island" lines. */
function cardDiff(then: string[], now: string[]): { added: string[]; removed: string[] } {
  const count = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) { const [, q, n] = /^(\d+) (.+)$/.exec(x) ?? [, '1', x]; m.set(n!, (m.get(n!) ?? 0) + Number(q)); } return m; };
  const a = count(then), b = count(now);
  const added: string[] = [], removed: string[] = [];
  for (const [n, q] of b) for (let k = a.get(n) ?? 0; k < q; k++) added.push(n);
  for (const [n, q] of a) for (let k = b.get(n) ?? 0; k < q; k++) removed.push(n);
  return { added, removed };
}
const listNames = (xs: string[], sign: string) => (xs.length > 6 ? `${xs.slice(0, 6).map((x) => sign + x).join(', ')} and ${xs.length - 6} more` : xs.map((x) => sign + x).join(', '));
const changedLine = (d: { added: string[]; removed: string[] }) => [listNames(d.added, '+'), listNames(d.removed, '−')].filter(Boolean).join(', ');

/** One numbered step of the plan, styled like the Plan tab's sections. */
function Step({ n, title, done, children, tip }: { n: number; title: string; done?: string | null; children: React.ReactNode; tip?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-[var(--border)] pt-4 first:border-t-0 first:pt-0">
      <h3 className="flex flex-wrap items-center gap-2 font-display text-[17px] font-bold">
        <span className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] text-[13px] font-semibold text-[var(--muted)]">{n}</span>
        {title}{tip && <Tip label={`About step ${n}`}>{tip}</Tip>}
        {done && <span className="text-[13px] font-normal text-[var(--muted)]">· {done}</span>}
      </h3>
      {children}
    </section>
  );
}

export default function DeckPlaytest({ listId, commander, cards, extras = [], onOpen = () => {}, onTab }: Props) {
  const updating = useUpdating();
  const [state, setState] = useState<api.PlaytestState | null>(() => api.peek<api.PlaytestState>(api.paths.playtest(listId)) ?? null);
  const [settings, setSettingsState] = useState<Settings | null>(state?.settings ?? null);
  const [run, setRun] = useState<Run>(() => (state?.lastRun ? fromSaved(state.lastRun) : { state: 'idle' }));
  // The other questions' results, this visit.
  const [compared, setCompared] = useState<{ key: string; result: CompareResult } | null>(null);
  const [swaps, setSwaps] = useState<Tested[]>([]);
  const [sweep, setSweep] = useState<{ key: string; rows: SweepRow[] } | null>(null);
  const [forgeKey, setForgeKey] = useState(0);
  const [forge, setForge] = useState<api.ForgeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState<boolean | null>(null);
  const [dig, setDig] = useState<'cards' | 'watch' | 'play' | null>(null);
  const [watchFilter, setWatchFilter] = useState<WatchFilter | null>(null);
  const [presetName, setPresetName] = useState('');

  // Read once (the last run comes with it); keep the helper's part fresh while its job runs.
  const load = useCallback(() => api.deckPlaytest(listId).then((p) => { setState(p); return p; }), [listId]);
  useEffect(() => {
    let cancelled = false;
    load().then((p) => {
      if (cancelled) return;
      setSettingsState((s) => s ?? p.settings);
      if (p.lastRun) setRun((cur) => (cur.state === 'running' ? cur : fromSaved(p.lastRun!)));
    }).catch(() => {
      if (!cancelled) { const fallback: api.PlaytestState = { settings: DEFAULT_SETTINGS, presets: [], saved: false, cardTags: {}, tagNames: [] }; setState(fallback); setSettingsState((s) => s ?? fallback.settings); }
    });
    return () => { cancelled = true; };
  }, [load]);
  const helpRunning = state?.helpJob?.status === 'running';
  useEffect(() => {
    if (!helpRunning) return;
    const t = setInterval(() => { void load().then((p) => { if (p.helpJob?.status !== 'running') setSettingsState(p.settings); }); }, 2500);
    return () => clearInterval(t);
  }, [helpRunning, load]);
  const question = settings?.test.question ?? 'consistent';
  // Did my changes help: Tune's staged changes are one of the things to measure against.
  const [tuneCount, setTuneCount] = useState<{ add: number; cut: number } | null>(null);
  useEffect(() => {
    if (question !== 'changes') return;
    let off = false;
    api.tune(listId).then((t) => { if (!off) setTuneCount({ add: t.changes.add.reduce((n, a) => n + a.quantity, 0), cut: t.changes.cut.reduce((n, c) => n + c.quantity, 0) }); }).catch(() => {});
    return () => { off = true; };
  }, [question, listId]);
  useEffect(() => { if (question === 'forge' && !forge) void api.forgeState(listId).then(setForge).catch(() => {}); }, [question, forge, listId]);

  const [saveTimer, setSaveTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  const setSettings = (s: Settings) => {
    setSettingsState(s);
    if (saveTimer) clearTimeout(saveTimer);
    setSaveTimer(setTimeout(() => { void api.savePlaytest(listId, { settings: s }).catch(() => {}); }, 500));
  };
  const setTest = (patch: Partial<TestPlan>) => settings && setSettings({ ...settings, test: { ...settings.test, ...patch } });
  const setPresets = (presets: api.PlaytestState['presets']) => {
    setState((p) => (p ? { ...p, presets } : p));
    void api.savePlaytest(listId, { presets }).catch(() => {});
  };

  const tags = state?.cardTags;
  const byName = useMemo(() => new Map([...cards, ...extras].map((c) => [c.card.name, c.card] as const).concat(commander ? [[commander.name, commander]] : [])), [cards, extras, commander]);
  const deck = useMemo(() => cards.flatMap((c) => Array.from({ length: c.quantity }, () => simCard(c.card, tags?.[c.card.name] ?? []))), [cards, tags]);
  const cmd = useMemo(() => (commander ? simCard(commander, tags?.[commander.name] ?? []) : null), [commander, tags]);
  const commanderName = commander?.name ?? null;
  const describe = useCallback((g: Goal) => describeGoal(g, commanderName), [commanderName]);
  const deckKey = useMemo(() => deckKeyOf(commander, cards, tags), [commander, cards, tags]);
  const cardLines = useMemo(() => [...new Map(cards.map((c) => [c.card.name, 0])).keys()].map((n) => `${cards.filter((c) => c.card.name === n).reduce((q, c) => q + c.quantity, 0)} ${n}`).sort(), [cards]);
  const settingsKey = useMemo(() => (settings ? settingsKeyOf(settings) : ''), [settings]);

  if (!state || !settings) return <p className="mt-8 text-center text-[var(--muted)]">Reading the deck…</p>;
  const test = settings.test;
  const ctx: Ctx = { listId, deck, commander: cmd, commanderCard: commander, settings, byName, cardTags: state.cardTags, cards, extras, onOpen };
  const size = deck.length + (commander ? 1 : 0);
  const runKey = `${deckKey}:${settingsKey}`;
  const stale = run.state === 'done' && (run.deckKey !== deckKey || run.settingsKey !== settingsKey);
  const report = run.state === 'done' ? run.report : null;
  const a = report ? answer(report, commanderName, describe) : null;
  const shares: Record<string, number> = Object.fromEntries(report?.goals.map((g) => [g.goal.id, g.share]) ?? []);
  const sinceRun = run.state === 'done' && run.cards.length ? cardDiff(run.cards, cardLines) : { added: [], removed: [] };
  const why = run.state === 'done' ? (run.deckKey !== deckKey
    ? (sinceRun.added.length || sinceRun.removed.length ? `Since this run: ${changedLine(sinceRun)}.` : 'The deck changed since this run.')
    : run.settingsKey !== settingsKey ? 'Your goals or settings changed since this run.' : '') : '';
  const prev = run.state === 'done' && !stale ? run.previous : null;
  const prevDiff = prev && run.state === 'done' ? cardDiff(prev.cards, run.cards) : null;
  const prevShares: Record<string, number> = Object.fromEntries(prev?.goals.map((g) => [g.id, g.share]) ?? []);
  const snapshotName = state.snapshots?.find((s) => s.id === test.snapshot)?.name ?? null;
  const deckNames = (ids: string[] | undefined) => (ids ?? []).map((id) => state.decks?.find((d) => d.id === id)?.name ?? 'a deck');
  const lands = deck.filter((c) => c.kind === 'land').length;

  // --- what Run does, for the question asked ---
  const playConsistency = async () => {
    // The run this one is measured against: the last one with a different deck or test.
    const previous: Previous | null = run.state !== 'done' ? null : run.deckKey !== deckKey || run.settingsKey !== settingsKey
      ? { at: run.at, cards: run.cards, goodStart: run.report.goodStart, goals: run.report.goals.map((g) => ({ id: g.goal.id, share: g.share })) }
      : run.previous;
    setRun({ state: 'running' });
    const started = performance.now();
    // The same shuffles every run (seed 1), so a change in the numbers is a change in the deck or the test, not luck.
    const r = await runJob<{ report: GoldfishReport; impact: CardImpact[] }>('run', { kind: 'run', deck, commander: cmd, seed: 1, settings, commanderName });
    const ms = performance.now() - started;
    setRun({ state: 'done', ...r, ms, at: new Date().toISOString(), deckKey, settingsKey, cards: cardLines, previous });
    void api.savePlaytest(listId, { lastRun: { deckKey, settingsKey, ms, report: r.report, impact: r.impact, cards: cardLines } }).catch(() => {});
    if (r.report.goodStart !== null) { try { localStorage.setItem(lastGoodStartKey(listId), JSON.stringify({ share: r.report.goodStart })); } catch { /* fine */ } }
  };
  const go = async () => {
    setBusy(true); setError(null);
    try {
      if (test.question === 'consistent' || (test.question === 'changes' && !test.snapshot)) await playConsistency();
      else if (test.question === 'changes' && test.snapshot === 'tune') {
        // The deck as it would be with the changes staged in Tune applied: cuts out by name, adds looked up.
        const t = await api.tune(listId);
        // Copy by copy, in the deck's order: each card coming in takes the place of one going out, so both decks
        // play the same shuffles card for card (a card in two printings is two rows, and both count).
        const adds = (await Promise.all(t.changes.add.map(async (a) => { const st = await lookCard(a.card.name); return st.status === 'found' ? Array.from({ length: a.quantity }, () => st.card) : []; }))).flat();
        const copies: Array<ScryfallCard | null> = cards.flatMap((c) => Array.from({ length: c.quantity }, () => c.card));
        for (const cut of t.changes.cut) {
          for (let n = cut.quantity, i = 0; n > 0 && i < copies.length; i++) {
            if (copies[i]?.name !== cut.card.name) continue;
            copies[i] = adds.shift() ?? null;
            n -= 1;
          }
        }
        const variant = [...copies.filter((c): c is ScryfallCard => !!c), ...adds].map((card) => ({ card, quantity: 1 }));
        const data: api.PlaytestDeck = { name: 'your changes in Tune', commander, cards: variant, cardTags: state.cardTags };
        setCompared({ key: `${runKey}:snap:tune:${t.changes.add.length}:${t.changes.cut.length}`, result: await compareRun(ctx, [{ id: 'tune', label: 'With your changes in Tune', data }]) });
      } else if (test.question === 'changes') {
        const snap = await api.playtestSnapshot(listId, test.snapshot!);
        setCompared({ key: `${runKey}:snap:${test.snapshot}`, result: await compareRun(ctx, [{ id: test.snapshot!, label: `As “${snap.name}”`, data: snap }]) });
      } else if (test.question === 'compare') {
        const sides = await Promise.all((test.decks ?? []).map(async (id) => { const d = await api.playtestDeck(listId, id); return { id, label: d.name, data: d }; }));
        setCompared({ key: `${runKey}:decks:${(test.decks ?? []).join(',')}`, result: await compareRun(ctx, sides) });
      } else if (test.question === 'swap') {
        const t = await swapRun(ctx, test.out!, test.into!);
        setSwaps((s) => [t, ...s.filter((x) => !(x.out === t.out && x.into.name === t.into.name))].slice(0, 6));
      } else if (test.question === 'lands') setSweep({ key: runKey, rows: await landsRun(ctx) });
      else if (test.question === 'forge') {
        await api.startForge(listId, test.decks ?? [], test.forgeGames ?? 10);
        setForgeKey((k) => k + 1);
        void api.forgeState(listId).then(setForge).catch(() => {});
      }
      setPlanOpen(false);
      setDig(null);
    } catch (e) {
      if (!replaced(e)) { setError(e instanceof Error ? e.message : 'That didn’t work.'); setRun((r) => (r.state === 'running' ? { state: 'failed', error: e instanceof Error ? e.message : 'The simulation failed' } : r)); }
    } finally { setBusy(false); }
  };
  const stage = async (out: ScryfallCard, into: ScryfallCard, why: string): Promise<string | null> => {
    try {
      const r = await api.tuneAct<{ staged: number; capped: number; blocked?: number }>(listId, { action: 'stage', items: [{ key: `playtest:${out.name}>${into.name}`, cut: { ...refOf(out), from: 'main' }, add: refOf(into), why }] });
      return r.staged ? 'In Tune → Your changes. Nothing changes until you apply it there.' : 'Tune left it out: the card is marked never-cut, or the deck would go under its land range.';
    } catch (e) { return e instanceof Error ? e.message : 'Couldn’t add it to Tune.'; }
  };

  // --- the Run button: named for what it does, and why it can't yet ---
  const forgeReady = forge?.status.ready ?? true;
  const label = busy || run.state === 'running' ? 'Playing…'
    : test.question === 'consistent' ? (run.state === 'done' ? (stale ? 'Run again' : 'Play again') : `Play ${settings.games.toLocaleString()} games`)
      : test.question === 'changes' ? (test.snapshot === 'tune' ? 'Test your changes in Tune' : test.snapshot ? `Compare with “${snapshotName ?? 'the snapshot'}”` : `Play ${settings.games.toLocaleString()} games`)
        : test.question === 'compare' ? (test.decks?.length ? `Compare with ${deckNames(test.decks).join(', ')}` : 'Compare')
          : test.question === 'swap' ? (test.out && test.into ? `Test −${test.out} +${test.into}` : 'Test the swap')
            : test.question === 'lands' ? `Try ${lands - 3} to ${lands + 3} lands`
              : `Play ${test.forgeGames ?? 10} real games`;
  const blocked = deck.length < 7 ? 'The deck needs at least seven cards.'
    : test.question === 'compare' && !test.decks?.length ? 'Pick a deck to compare with in step 1.'
      : test.question === 'swap' && (!test.out || !test.into?.trim()) ? 'Pick a card to take out and one to put in, in step 1.'
        : test.question === 'forge' && !forgeReady ? forge?.status.why ?? 'Forge isn’t set up on this server.'
          : test.question === 'forge' && !test.decks?.length ? 'Pick at least one deck to play against in step 1.'
            : test.question === 'forge' && forge?.busy ? 'Forge is already playing a table.' : null;
  const estimate = test.question === 'forge' ? `About ${Math.max(1, Math.round(((test.forgeGames ?? 10) * ((test.decks?.length ?? 1) >= 3 ? 25 : (test.decks?.length ?? 1) === 2 ? 15 : 3)) / 60))} min, on the server; it shows in the jobs menu.` : 'A moment, in your browser.';

  // Whether this question has a result to show now.
  const hasResult = test.question === 'consistent' || (test.question === 'changes' && !test.snapshot) ? run.state === 'done'
    : test.question === 'changes' || test.question === 'compare' ? !!compared && compared.key.startsWith(runKey) && (test.question === 'compare' ? compared.key.includes(':decks:') : compared.key.includes(':snap:'))
      : test.question === 'swap' ? swaps.length > 0 : test.question === 'lands' ? !!sweep : true;
  const open = planOpen ?? !hasResult;
  const goalsLine = settings.goals.length ? `${settings.goals.length} goal${settings.goals.length > 1 ? 's' : ''}` : 'no goals yet';
  const q = QUESTIONS.find((x) => x.id === test.question)!;
  const usesGoals = test.question !== 'forge';
  const statusStyle = a ? STATUS_STYLE[a.status] : STATUS_STYLE.none;
  const runButton = (big = true) => (
    <button type="button" className={big ? C.go : `${C.go} min-h-9 px-3`} disabled={busy || run.state === 'running' || !!blocked || updating} title={updating ? UPDATING_TITLE : blocked ?? undefined} onClick={go} data-tour="goldfish-play">{label}</button>
  );

  return (
    <section className="mt-5 flex flex-col gap-4">
      {size < 60 && <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--muted)]">The deck has {size} cards; the numbers mean more once it is close to 100.</p>}

      {/* ---------------- the test plan ---------------- */}
      <section data-tour="goldfish-goals" data-section="Test plan" className="flex flex-col gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-[19px] font-bold">Test plan</h2>
          <div className="flex flex-wrap items-center gap-2">
            {state.presets.length > 0 && (
              <select aria-label="Open a saved plan" className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2 text-sm" value="" onChange={(e) => { const p = state.presets.find((x) => x.name === e.target.value); if (p) { setSettings(p.settings); setPlanOpen(true); } }}>
                <option value="">Saved plans…</option>{state.presets.map((p) => <option key={p.name}>{p.name}</option>)}
              </select>
            )}
            {!open && <button type="button" aria-label="Edit plan" className={C.btn} onClick={() => setPlanOpen(true)}>Edit plan</button>}
          </div>
        </div>

        {!open ? (
          <p className="text-[15px]"><span className="text-[var(--muted)]">Testing</span> <b>{q.label}</b> <span className="text-[var(--muted)]">· {usesGoals ? `${goalsLine} · ${summary(settings).split(' · ').slice(0, 2).join(' · ')}` : `${deckNames(test.decks).join(', ') || 'no decks picked'} · ${test.forgeGames ?? 10} games`}</span></p>
        ) : (
          <>
            {!hasResult && (
              <p className="rounded-xl border border-[#8cc0ee]/40 bg-[#0f1a22] px-3 py-2.5 text-sm">
                <span className="text-[#8cc0ee]">Ready to go.</span> This plan is filled in from your deck&apos;s Plan: what to find out, what a good game looks like and how it plays.
                {' '}Change any step, or <button type="button" className="font-semibold underline underline-offset-4" onClick={() => document.getElementById('playtest-run')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>go straight to Run</button>.
              </p>
            )}
            <Step n={1} title="What do you want to find out?">
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="What to find out">
                {QUESTIONS.map((x) => {
                  const on = test.question === x.id;
                  return (
                    <button key={x.id} type="button" role="radio" aria-checked={on} onClick={() => setTest({ question: x.id })}
                      className={`flex min-h-11 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left ${on ? 'ring-id' : 'border-[var(--border)] hover:bg-[var(--surface-hover)]'}`}>
                      <span className="font-semibold">{x.label}</span><span className="text-[13px] text-[var(--muted)]">{x.what}</span>
                    </button>
                  );
                })}
              </div>
              {test.question === 'changes' && <SnapshotPick snapshots={state.snapshots} value={test.snapshot ?? null} hasLastRun={run.state === 'done'} tuneChanges={tuneCount} onChange={(snapshot) => setTest({ snapshot })} />}
              {test.question === 'compare' && <DeckPick decks={state.decks} picked={test.decks ?? []} onChange={(decks) => setTest({ decks })} />}
              {test.question === 'swap' && <SwapPick ctx={ctx} out={test.out ?? ''} into={test.into ?? ''} onChange={(v) => setTest(v)} />}
              {test.question === 'lands' && <p className="text-sm text-[var(--muted)]">This deck runs {lands} lands. The test plays {lands - 3} to {lands + 3}, the same size each time.</p>}
              {test.question === 'forge' && (
                forge && !forge.status.ready
                  ? <p className="rounded-xl border border-[#fab219]/50 bg-[#fab219]/10 px-3 py-2 text-sm"><b>Real games need a computer running Forge.</b> <span className="text-[var(--muted)]">{forge.status.why}</span></p>
                  : <div className="flex flex-col gap-2">
                    {forge?.status.where === 'runner' && forge.status.runner && <p className="text-sm text-[var(--muted)]"><span className="text-[#7fd1a8]">●</span> Forge plays on <b className="text-[var(--foreground)]">{forge.status.runner.name}</b>, online now.</p>}
                    <DeckPick decks={state.decks} picked={test.decks ?? []} onChange={(decks) => setTest({ decks })} />
                    <label className="flex flex-wrap items-center gap-2 text-sm">Play
                      <select className="min-h-11 rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value={test.forgeGames ?? 10} onChange={(e) => setTest({ forgeGames: Number(e.target.value) })}>{[4, 10, 20, 50].map((n) => <option key={n} value={n}>{n} games</option>)}</select></label>
                  </div>
              )}
            </Step>

            <Step n={2} title="What counts as a good game?" done={usesGoals ? null : 'real games count wins and knockouts'}
              tip="A must goal is part of a good start; nice to have is reported on its own; avoid spoils a good start. The first goals come from the Plan.">
              {usesGoals ? (
                <>
                  <PlaytestGoals goals={settings.goals} commander={commanderName} shares={stale ? {} : shares} tagNames={state.tagNames} deckNames={[...new Set(cards.map((c) => c.card.name))].sort()}
                    planGoals={state.planGoals ?? []} onChange={(goals) => setSettings({ ...settings, goals })} />
                  <PlaytestHelp listId={listId} deckNames={[...new Set(cards.map((c) => c.card.name))]} help={state.help} job={state.helpJob} lastRun={() => !report ? '' : [
                    `Good start: ${report.goodStart === null ? 'no must goals' : pct(report.goodStart)}.`, ...report.goals.map((g) => `- ${g.goal.weight}: ${describe(g.goal)}: ${pct(g.share)}`),
                    `Commander out on average turn ${report.commanderAverage?.toFixed(1) ?? 'never'}. Missed a land drop by turn 4: ${pct(report.missedLandBy[4])}. Screw ${pct(report.screw)}, flood ${pct(report.flood)}.`,
                    report.stuck.length ? `Stuck in hand: ${report.stuck.slice(0, 5).map((s) => `${s.name} ${pct(s.share)}`).join(', ')}.` : '',
                  ].filter(Boolean).join('\n')}
                    onState={(s) => { setState((p) => (p ? { ...p, help: s.help, helpJob: s.helpJob } : p)); if (s.settings) setSettingsState(s.settings); }} />
                </>
              ) : <p className="text-sm text-[var(--muted)]">Forge plays whole games, so they&apos;re judged by who wins and how: knockouts, damage, when each commander lands.</p>}
            </Step>

            {usesGoals && (
              <Step n={3} title="How should it play?">
                <details data-tour="how-it-plays" className="rounded-xl border border-[var(--border)] px-3 py-2">
                  <summary className="min-h-9 cursor-pointer py-1 text-sm">{summary(settings)} <span className="text-[var(--muted)] underline underline-offset-4">Change</span></summary>
                  <div className="mt-4">
                    <PlaytestSettings settings={settings} presets={state.presets} cards={cards} cardTags={state.cardTags} tagNames={state.tagNames} hasCommander={!!commander} onChange={setSettings} onPresets={setPresets} showPresets={false} />
                  </div>
                </details>
              </Step>
            )}

            <Step n={usesGoals ? 4 : 3} title="Run it">
              <div id="playtest-run" className="flex flex-wrap items-center gap-3">
                {runButton()}
                <span className="text-[13px] text-[var(--muted)]">{blocked ?? estimate}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Name this plan to keep it" aria-label="Plan name" className={`${C.input} w-56 max-w-full`} />
                <button type="button" className={C.btn} disabled={!presetName.trim()} onClick={() => { setPresets([...state.presets.filter((p) => p.name !== presetName.trim()), { name: presetName.trim(), settings }]); setPresetName(''); }}>Save plan</button>
                {state.presets.length > 0 && (
                  <select aria-label="Delete a saved plan" className="min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2" value="" onChange={(e) => setPresets(state.presets.filter((p) => p.name !== e.target.value))}>
                    <option value="">Delete a saved plan…</option>{state.presets.map((p) => <option key={p.name}>{p.name}</option>)}
                  </select>
                )}
              </div>
              {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            </Step>
          </>
        )}
      </section>

      {/* ---------------- results ---------------- */}
      {(test.question === 'consistent' || (test.question === 'changes' && !test.snapshot)) && (
        run.state === 'done' ? (
          <>
            <div className="sticky top-[calc(env(safe-area-inset-top)+4rem)] z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 px-4 py-2.5 shadow-lg backdrop-blur" data-playtest-bar>
              {a && <span className="flex items-center gap-1.5 font-semibold" style={{ color: stale ? 'var(--muted)' : statusStyle.color }}><span aria-hidden>{statusStyle.icon}</span>{STATUS_WORD[a.status]}</span>}
              {report?.goodStart !== null && report?.goodStart !== undefined && <span className="flex items-center gap-1 text-sm">Good start <b className="tabular-nums">{pct(report.goodStart)}</b><Tip label="What a good start is">A game where every goal marked must was met, and nothing you said to avoid happened. It is the deck doing what you want, on time.</Tip></span>}
              <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]" role="status">
                {stale ? <span className="font-semibold text-[#fab219]">Out of date</span> : <span>Played {ago(run.at)} · {(run.ms / 1000).toFixed(1)} s</span>}
                {runButton(false)}
              </span>
            </div>
            <section className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
              {stale && <p className="rounded-xl border border-[#fab219]/50 bg-[#fab219]/10 px-3 py-2 text-sm"><b>Out of date.</b> <CardText text={why} /> The numbers below are from {ago(run.at)}.</p>}
              {prev && run.report.goodStart !== null && prev.goodStart !== null && (
                <p className="rounded-xl border border-[var(--border)] bg-[var(--background)]/40 px-3 py-2 text-sm">
                  <span className="text-[var(--muted)]">Since the run before ({ago(prev.at)}){prevDiff && (prevDiff.added.length || prevDiff.removed.length) ? <>: <CardText text={changedLine(prevDiff)} /></> : ', your goals or settings changed'}. </span>
                  Good start <b className="tabular-nums">{pct(prev.goodStart)} → {pct(run.report.goodStart)}</b>{' '}
                  {(() => {
                    const pts = Math.round(run.report.goodStart * 100) - Math.round(prev.goodStart * 100);
                    return pts === 0 ? <span className="text-[var(--muted)]">no change</span> : pts > 0 ? <span className="font-semibold text-[#7fd1a8]">▲ {pts} pts</span> : <span className="font-semibold text-[#fab219]">▼ {-pts} pts</span>;
                  })()}
                  <span className="text-[var(--muted)]"> · the same shuffles both times, so the difference is {prevDiff && (prevDiff.added.length || prevDiff.removed.length) ? 'the cards' : 'the test'}{Math.abs(Math.round(run.report.goodStart * 100) - Math.round(prev.goodStart * 100)) <= 2 ? ', and a couple of points is within the dice' : ''}.</span>
                </p>
              )}
              {test.question === 'changes' && !prev && !stale && <p className="text-sm text-[var(--muted)]">This is the first run to measure against. Change the deck, come back, and run again: this space will say what changed and what it did.</p>}
              {a && <p className={`font-display text-[19px] font-bold leading-snug ${stale ? 'opacity-60' : ''}`}>{a.line}</p>}
              {a?.miss && <p className="text-[15px] text-[var(--muted)]"><CardText text={a.miss} /></p>}
              {a?.next && !stale && (
                <div className="flex flex-wrap gap-2">
                  {(a.next === 'lands' || a.next === 'ramp') && <button type="button" className={C.btn} onClick={() => { setSettings({ ...settings, test: { question: 'lands' } }); setPlanOpen(true); }}>Test the land count</button>}
                  <button type="button" className={C.btn} onClick={() => { setSettings({ ...settings, test: { question: 'swap' } }); setPlanOpen(true); }}>Test a swap</button>
                  <button type="button" className={C.btn} onClick={() => { setWatchFilter('bad'); setDig('watch'); }}>Watch a game that missed</button>
                </div>
              )}
            </section>
            <Consistency ctx={ctx} report={run.report} stale={stale} before={prevShares} onTrack={(track) => setSettings({ ...settings, track })} onWatch={(goalId) => { setWatchFilter(goalId ? `goal:${goalId}` : 'bad'); setDig('watch'); }} />
          </>
        ) : run.state === 'failed' ? <p role="alert" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center text-sm text-red-300">{run.error}</p> : null
      )}
      {(test.question === 'compare' || (test.question === 'changes' && test.snapshot)) && compared && hasResult && (
        <CompareResults result={compared.result} title={test.question === 'changes' ? (label) => (label.startsWith('With your changes') ? `${label}, against the deck as it is` : `This deck now against it ${label.toLowerCase()}`) : undefined} />
      )}
      {test.question === 'swap' && <SwapResults ctx={ctx} tests={swaps} onStage={stage} />}
      {test.question === 'lands' && sweep && <LandsResult ctx={ctx} rows={sweep.rows} />}
      {test.question === 'forge' && <PlaytestForge listId={listId} decks={state.decks ?? []} deckName={null} controls={false} reloadKey={forgeKey} />}

      {/* ---------------- dig deeper ---------------- */}
      {test.question !== 'forge' && (
        <section className="flex flex-col gap-3">
          <nav data-tour="playtest-modes" aria-label="Dig deeper" className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Dig deeper</span>
            {([['cards', 'Which cards pull their weight?'], ['watch', 'Watch a game'], ['play', 'Play a hand']] as const).map(([id, l]) => (
              <button key={id} type="button" aria-pressed={dig === id} data-tour-mode={id === 'play' ? 'play' : undefined} onClick={() => { setDig(dig === id ? null : id); if (id === 'watch') setWatchFilter(null); }}
                className={`min-h-11 rounded-full border px-3.5 text-sm ${dig === id ? 'ring-id font-semibold' : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]'}`}>{l}</button>
            ))}
          </nav>
          {dig === 'cards' && (run.state === 'done' ? <Cards impact={run.impact} games={settings.games} /> : <p className="text-sm text-[var(--muted)]">Play the games first (How consistent is it?).</p>)}
          {dig === 'watch' && <Watch key={watchFilter ?? 'any'} ctx={ctx} initial={watchFilter ?? 'any'} autoplay={!!watchFilter} />}
          {dig === 'play' && <PlaytestTable cards={cards} commander={commander} judge={{ deck, commander: cmd, settings, average: run.state === 'done' ? run.report.goodStart : null }} />}
        </section>
      )}
      {usesGoals && (
        <p className="text-xs text-[var(--muted)]">
          The autopilot plays lands and casts what it can pay for; draw, tutors, rituals and Treasures do what they say, everything else is cast for its cost.{onTab ? <> The first goals come from <button type="button" className="underline underline-offset-4" onClick={() => onTab('plan')}>the Plan</button>.</> : null}
        </p>
      )}
    </section>
  );
}
