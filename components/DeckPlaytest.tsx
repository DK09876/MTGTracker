'use client';

/**
 * The Playtest tab. It opens on an answer - the deck played two thousand
 * times against goals taken from its Plan, said in one sentence with a
 * status word and what to try next - and then answers plain questions: is
 * it consistent, how does it compare with an earlier version or another
 * deck, what would a swap or more lands do, which cards pull their weight,
 * and what one game looked like. Goals read as a sentence; the ✦ helper
 * suggests more, accepted like the Plan's. Every setting lives under "How
 * it plays". Real games in Forge and playing a hand yourself sit beside.
 * The simulation runs in a worker, in the browser.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { lastGoodStartKey } from './DeckGlance';
import { C } from './PlanTab';
import PlaytestForge from './PlaytestForge';
import PlaytestGoals from './PlaytestGoals';
import PlaytestHelp from './PlaytestHelp';
import PlaytestSettings, { summary } from './PlaytestSettings';
import PlaytestTable from './PlaytestTable';
import { Cards, Compare, Consistency, refOf, TryAChange, Watch, type Ctx } from './PlaytestViews';
import { replaced, runJob } from './playtest-worker';
import * as api from '@/lib/api';
import type { ListedCard } from '@/lib/db';
import { DEFAULT_SETTINGS, simCard, type GoldfishReport, type GoldfishSettings as Settings } from '@/lib/goldfish';
import { describeGoal, type Goal } from '@/lib/playtest-goals';
import { answer, STATUS_WORD, type CardImpact } from '@/lib/playtest-stats';
import type { ScryfallCard } from '@/lib/scryfall';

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

type View = 'consistent' | 'compare' | 'change' | 'cards' | 'watch' | 'play' | 'forge';
const VIEWS: Array<{ id: View; label: string; tour?: string }> = [
  { id: 'consistent', label: 'Is it consistent?', tour: 'goldfish' },
  { id: 'compare', label: 'Compare it' },
  { id: 'change', label: 'Try a change' },
  { id: 'cards', label: 'Which cards pull their weight?' },
  { id: 'watch', label: 'Watch a game' },
  { id: 'play', label: 'Play a hand', tour: 'play' },
  { id: 'forge', label: 'Real games' },
];
const STATUS_STYLE = { steady: { icon: '✓', color: '#0ca30c' }, mixed: { icon: '◐', color: '#fab219' }, slow: { icon: '▲', color: '#fab219' }, none: { icon: '·', color: 'var(--muted)' } } as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

type Run = { state: 'idle' | 'running' } | { state: 'done'; report: GoldfishReport; impact: CardImpact[]; ms: number } | { state: 'failed'; error: string };

export default function DeckPlaytest({ listId, commander, cards, extras = [], onOpen = () => {}, onTab }: Props) {
  const [state, setState] = useState<api.PlaytestState | null>(() => api.peek<api.PlaytestState>(api.paths.playtest(listId)) ?? null);
  const [settings, setSettingsState] = useState<Settings | null>(state?.settings ?? null);
  const [view, setView] = useState<View>('consistent');
  const [changeMode, setChangeMode] = useState(0);
  const [run, setRun] = useState<Run>({ state: 'idle' });
  const before = useRef<number | null>(null);
  const [previous, setPrevious] = useState<number | null>(null);

  // Read once; keep the helper's part fresh while its job runs.
  const load = useCallback(() => api.deckPlaytest(listId).then((p) => { setState(p); return p; }), [listId]);
  useEffect(() => {
    let cancelled = false;
    load().then((p) => { if (!cancelled) setSettingsState((s) => s ?? p.settings); }).catch(() => {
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

  const save = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setSettings = (s: Settings) => {
    setSettingsState(s);
    if (save.current) clearTimeout(save.current);
    save.current = setTimeout(() => { void api.savePlaytest(listId, { settings: s }).catch(() => {}); }, 500);
  };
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

  // Play the games whenever the deck or the test changes (a moment after the last change).
  useEffect(() => {
    if (!settings || !state || deck.length < 7) return;
    const t = setTimeout(() => {
      setRun({ state: 'running' });
      const started = performance.now();
      // The same shuffles every run (seed 1), so a change in the numbers is a change in the deck or the test, not luck.
      runJob<{ report: GoldfishReport; impact: CardImpact[] }>('run', { kind: 'run', deck, commander: cmd, seed: 1, settings, commanderName })
        .then((r) => {
          setPrevious(before.current);
          before.current = r.report.goodStart;
          setRun({ state: 'done', ...r, ms: performance.now() - started });
          if (r.report.goodStart !== null) { try { localStorage.setItem(lastGoodStartKey(listId), JSON.stringify({ share: r.report.goodStart })); } catch { /* fine */ } }
        })
        .catch((e) => { if (!replaced(e)) setRun({ state: 'failed', error: e instanceof Error ? e.message : 'The simulation failed' }); });
    }, 350);
    return () => clearTimeout(t);
  }, [deck, cmd, settings, state, listId, commanderName]);

  if (!state || !settings) return <p className="mt-8 text-center text-[var(--muted)]">Reading the deck…</p>;
  const size = deck.length + (commander ? 1 : 0);
  const report = run.state === 'done' ? run.report : null;
  const a = report ? answer(report, commanderName, describe) : null;
  const shares: Record<string, number> = Object.fromEntries(report?.goals.map((g) => [g.goal.id, g.share]) ?? []);
  const ctx: Ctx = { listId, deck, commander: cmd, commanderCard: commander, settings, byName, cardTags: state.cardTags, cards, extras, onOpen };
  const lastRunText = () => !report ? '' : [
    `${settings.games} games of ${settings.turns} turns. Good start (every must goal, no failure): ${report.goodStart === null ? 'no must goals' : pct(report.goodStart)}.`,
    ...report.goals.map((g) => `- ${g.goal.weight}: ${describe(g.goal)}: ${pct(g.share)}`),
    `Commander out on average turn ${report.commanderAverage?.toFixed(1) ?? 'never'}. Missed a land drop by turn 4: ${pct(report.missedLandBy[4])}. Screw ${pct(report.screw)}, flood ${pct(report.flood)}. Nothing cast on turn 2: ${pct(report.nothingByTurn[1] ?? 0)}.`,
    report.stuck.length ? `Stuck in hand: ${report.stuck.slice(0, 5).map((s) => `${s.name} ${pct(s.share)}`).join(', ')}.` : '',
  ].filter(Boolean).join('\n');
  const stage = async (out: ScryfallCard, into: ScryfallCard, why: string): Promise<string | null> => {
    try {
      const r = await api.tuneAct<{ staged: number; capped: number; blocked?: number }>(listId, { action: 'stage', items: [{ key: `playtest:${out.name}>${into.name}`, cut: { ...refOf(out), from: 'main' }, add: refOf(into), why }] });
      return r.staged ? 'In Tune → Your changes. Nothing changes until you apply it there.' : 'Tune left it out: the card is marked never-cut, or the deck would go under its land range.';
    } catch (e) { return e instanceof Error ? e.message : 'Couldn’t add it to Tune.'; }
  };
  const statusStyle = a ? STATUS_STYLE[a.status] : STATUS_STYLE.none;
  const delta = report?.goodStart !== null && report?.goodStart !== undefined && previous !== null ? report.goodStart - previous : null;

  return (
    <section className="mt-5 flex flex-col gap-4">
      {size < 60 && (
        <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--muted)]">The deck has {size} cards; the numbers mean more once it is close to 100.</p>
      )}

      {/* The one bar that stays: the answer in a word, and the run. */}
      <div className="sticky top-[calc(env(safe-area-inset-top)+4rem)] z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 px-4 py-2.5 shadow-lg backdrop-blur" data-playtest-bar>
        <span className="flex items-center gap-1.5 font-semibold" style={{ color: statusStyle.color }}><span aria-hidden>{statusStyle.icon}</span>{a ? STATUS_WORD[a.status] : run.state === 'running' ? 'Playing…' : '—'}</span>
        {report?.goodStart !== null && report?.goodStart !== undefined && (
          <span className="text-sm">Good start <b className="tabular-nums">{pct(report.goodStart)}</b>
            {delta !== null && Math.abs(delta) >= 0.02 && <span className={delta > 0 ? 'text-[#7fd1a8]' : 'text-[#fab219]'}> {delta > 0 ? '▲' : '▼'} {Math.round(Math.abs(delta) * 100)} pts since the last change</span>}
          </span>
        )}
        <span className="ml-auto text-xs text-[var(--muted)]" role="status">
          {run.state === 'running' ? `Playing ${settings.games.toLocaleString()} games…` : run.state === 'done' ? `${settings.games.toLocaleString()} games · ${(run.ms / 1000).toFixed(1)} s · the same shuffles every run` : run.state === 'failed' ? <span className="text-red-300">{run.error}</span> : ''}
        </span>
      </div>

      {/* The answer. */}
      <section data-tour="goldfish-goals" className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        {a ? (
          <>
            <p className="font-display text-[19px] font-bold leading-snug">{a.line}</p>
            {a.miss && <p className="text-[15px] text-[var(--muted)]">{a.miss}</p>}
            {a.next && (
              <div className="flex flex-wrap gap-2">
                {a.next === 'lands' && <button type="button" className={C.go} onClick={() => { setView('change'); setChangeMode((n) => n + 1); }}>Try more lands</button>}
                {a.next === 'ramp' && <button type="button" className={C.go} onClick={() => { setView('change'); setChangeMode((n) => n + 1); }}>Try more lands or a swap</button>}
                {a.next === 'draw' && <button type="button" className={C.go} onClick={() => setView('change')}>Try a swap</button>}
                <button type="button" className={C.btn} onClick={() => setView('watch')}>Watch a game that missed</button>
              </div>
            )}
          </>
        ) : <p className="text-[15px] text-[var(--muted)]">{run.state === 'failed' ? 'The games couldn’t be played.' : `Playing the deck ${settings.games.toLocaleString()} times…`}</p>}

        <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-3">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">What you&apos;re looking for{report && <span className="normal-case tracking-normal">· tap a goal to change it</span>}</h3>
          <PlaytestGoals goals={settings.goals} commander={commanderName} shares={shares} tagNames={state.tagNames} deckNames={[...new Set(cards.map((c) => c.card.name))].sort()}
            planGoals={state.planGoals ?? []} onChange={(goals) => setSettings({ ...settings, goals })} />
          <PlaytestHelp listId={listId} help={state.help} job={state.helpJob} lastRun={lastRunText}
            onState={(s) => { setState((p) => (p ? { ...p, help: s.help, helpJob: s.helpJob } : p)); if (s.settings) setSettingsState(s.settings); }} />
        </div>
      </section>

      <details data-tour="how-it-plays" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <summary className="min-h-9 cursor-pointer py-1 text-sm"><span className="font-semibold">How it plays</span> <span className="text-[var(--muted)]">· {summary(settings)}</span></summary>
        <div className="mt-4">
          <PlaytestSettings settings={settings} presets={state.presets} cards={cards} cardTags={state.cardTags} tagNames={state.tagNames} hasCommander={!!commander}
            onChange={setSettings} onPresets={setPresets} />
        </div>
      </details>

      <nav data-tour="playtest-modes" aria-label="What to look at" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none] max-lg:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" aria-current={view === v.id ? 'page' : undefined} data-tour-mode={v.tour} onClick={() => setView(v.id)}
            className={`min-h-11 shrink-0 whitespace-nowrap rounded-full border px-3.5 text-sm ${view === v.id ? 'ring-id font-semibold' : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]'}`}>
            {v.label}
          </button>
        ))}
      </nav>

      {view === 'consistent' && (report ? <Consistency ctx={ctx} report={report} /> : <Waiting run={run} />)}
      {view === 'compare' && <Compare ctx={ctx} decks={state.decks} snapshots={state.snapshots} />}
      {view === 'change' && <TryAChange key={changeMode} ctx={ctx} onStage={stage} initial={changeMode ? 'lands' : 'swap'} />}
      {view === 'cards' && (run.state === 'done' ? <Cards ctx={ctx} impact={run.impact} games={settings.games} /> : <Waiting run={run} />)}
      {view === 'watch' && <Watch ctx={ctx} initial={a?.status === 'steady' ? 'any' : 'bad'} />}
      {view === 'play' && <PlaytestTable cards={cards} commander={commander} />}
      {view === 'forge' && <PlaytestForge listId={listId} decks={state.decks ?? []} deckName={null} onOpen={onOpen} byName={byName} />}
      {report && view !== 'play' && view !== 'forge' && (
        <p className="text-xs text-[var(--muted)]">
          The autopilot plays lands and casts what it can pay for; draw, tutors, rituals and Treasures do what they say, everything else is cast for its cost.{onTab ? <> The first goals come from <button type="button" className="underline underline-offset-4" onClick={() => onTab('plan')}>the Plan</button>.</> : null}
        </p>
      )}
    </section>
  );
}

function Waiting({ run }: { run: Run }) {
  return <p className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center text-sm text-[var(--muted)]">{run.state === 'failed' ? run.error : 'Playing the games…'}</p>;
}
