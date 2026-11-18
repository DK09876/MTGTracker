'use client';

/**
 * How it plays: one line you can read, and under it every setting the
 * autopilot uses - who pilots it (ramp first, dig for cards, hold up mana…),
 * the keep rule and mulligans, the pretend table, how many games and turns -
 * with named presets. Someone who never opens it gets sensible defaults.
 */

import { useState } from 'react';

import KeepRule from './KeepRule';
import { C } from './PlanTab';
import Tip from './Tip';
import type { ListedCard } from '@/lib/db';
import { NO_TABLE, PILOTS, pilotOf, TABLES, type GoldfishSettings, type PlayStep, type Table } from '@/lib/goldfish';
import { describeKeep } from '@/lib/keep';

interface Props {
  settings: GoldfishSettings;
  presets: Array<{ name: string; settings: GoldfishSettings }>;
  cards: ListedCard[];
  cardTags: Record<string, string[]>;
  tagNames: string[];
  hasCommander: boolean;
  onChange: (settings: GoldfishSettings) => void;
  onPresets: (presets: Array<{ name: string; settings: GoldfishSettings }>) => void;
  /** The test plan names and saves plans itself: leave the presets out here. */
  showPresets?: boolean;
}

const sel = 'min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2 text-sm';
const H = ({ children, tip }: { children: React.ReactNode; tip?: React.ReactNode }) => (
  <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{children}{tip && <Tip label="About this">{tip}</Tip>}</h4>
);
const stepName = (s: PlayStep) => (s.kind === 'mana' ? 'Ramp and mana rocks' : s.kind === 'commander' ? 'The commander, as soon as it can' : s.kind === 'draw' ? 'Draw spells'
  : s.kind === 'tag' ? `Cards tagged ${s.tag}` : s.kind === 'biggest' ? 'The biggest spell it can pay for' : 'The cheapest spell first');

export function tableOf(t: Table): 'goldfish' | 'casual' | 'focused' | 'custom' {
  const same = (a: Table, b: Table) => a.removal === b.removal && a.counter === b.counter && a.wipe === b.wipe;
  return same(t, TABLES.goldfish) ? 'goldfish' : same(t, TABLES.casual) ? 'casual' : same(t, TABLES.focused) ? 'focused' : 'custom';
}
const TABLE_LABEL = { goldfish: 'No opponents', casual: 'A casual table', focused: 'A focused table', custom: 'Your table' } as const;

/** The one line: "Ramp first · keeps 2–5 lands · on the draw · no opponents · 2,000 games". */
export function summary(s: GoldfishSettings): string {
  const pilot = PILOTS.find((p) => p.id === pilotOf(s))?.label ?? 'Your own order';
  return [pilot, `keeps ${describeKeep(s.keep)}`, s.drawFirst ? 'draws on turn 1' : 'skips the first draw', TABLE_LABEL[tableOf(s.table)].toLowerCase(), `${s.games.toLocaleString()} games of ${s.turns} turns`].join(' · ');
}

export default function PlaytestSettings({ settings, presets, cards, cardTags, tagNames, hasCommander, onChange, onPresets, showPresets = true }: Props) {
  const [presetName, setPresetName] = useState('');
  const [newStep, setNewStep] = useState(tagNames[0] ?? '');
  const set = (patch: Partial<GoldfishSettings>) => onChange({ ...settings, ...patch });
  const pilot = pilotOf(settings);
  const table = tableOf(settings.table);
  const move = (i: number, by: number) => {
    const order = [...settings.order];
    const [x] = order.splice(i, 1);
    order.splice(i + by, 0, x);
    set({ order });
  };
  const pctSel = (v: number, f: (n: number) => void, label: string) => (
    <select aria-label={label} className={sel} value={Math.round(v * 100)} onChange={(e) => f(Number(e.target.value) / 100)}>
      {[0, 5, 10, 15, 20, 30, 40, 50].map((n) => <option key={n} value={n}>{n}%</option>)}
    </select>
  );

  return (
    <div data-tour="goldfish-settings" className="flex flex-col gap-6 text-sm">
      <section className="flex flex-col gap-2">
        <H tip="Who plays the deck. Each turn it plays a land, then casts what it can pay for in this order. Draw spells draw, tutors fetch what a goal is missing, rituals and Treasures make mana; anything else is cast for its cost.">How it plays the cards</H>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Pilot">
          {PILOTS.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={pilot === p.id} onClick={() => set({ order: p.order, hold: p.hold ?? null })} className={`${C.pill} ${pilot === p.id ? C.on : C.off}`}>{p.label}</button>
          ))}
          <span className={`${C.pill} inline-flex items-center ${pilot === 'custom' ? C.on : 'border-dashed border-[var(--border)] text-[var(--muted)]'}`}>Your own order</span>
        </div>
        <p className="text-[13px] text-[var(--muted)]">{PILOTS.find((p) => p.id === pilot)?.what ?? 'The order below, top first.'}</p>
        {settings.hold && (
          <div className="flex flex-wrap items-center gap-2">Keep
            <select aria-label="Mana to keep open" className={sel} value={settings.hold.mana} onChange={(e) => set({ hold: { ...settings.hold!, mana: Number(e.target.value) } })}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select>
            mana open from turn
            <select aria-label="From turn" className={sel} value={settings.hold.from} onChange={(e) => set({ hold: { ...settings.hold!, from: Number(e.target.value) } })}>{[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n}>{n}</option>)}</select>
          </div>
        )}
        <details className="rounded-xl border border-[var(--border)] px-3 py-2">
          <summary className="min-h-9 cursor-pointer py-1 text-[13px] text-[var(--muted)]">Change the order</summary>
          <ol className="mt-2 flex flex-col gap-1.5">
            {settings.order.map((s, i) => (
              <li key={`${s.kind}-${i}`} className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-1">
                <span className="w-5 tabular-nums text-[var(--muted)]">{i + 1}</span>
                <span className="min-w-0 flex-1">{stepName(s)}</span>
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="min-h-11 min-w-11 rounded-lg border border-[var(--border)] disabled:opacity-30">↑</button>
                <button type="button" aria-label="Move down" disabled={i === settings.order.length - 1} onClick={() => move(i, 1)} className="min-h-11 min-w-11 rounded-lg border border-[var(--border)] disabled:opacity-30">↓</button>
                {settings.order.length > 1 && <button type="button" aria-label="Remove this step" onClick={() => set({ order: settings.order.filter((_, j) => j !== i) })} className="min-h-11 px-2 text-[var(--muted)] hover:text-red-400">×</button>}
              </li>
            ))}
          </ol>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select aria-label="Tag to add to the order" className={sel} value={newStep} onChange={(e) => setNewStep(e.target.value)}>
              {tagNames.map((t) => <option key={t}>{t}</option>)}
            </select>
            <button type="button" disabled={!newStep} className={C.btn} onClick={() => set({ order: [...settings.order.slice(0, -1), { kind: 'tag', tag: newStep }, ...settings.order.slice(-1)] })}>＋ Cast these early</button>
            {!settings.order.some((s) => s.kind === 'draw') && <button type="button" className={C.btn} onClick={() => set({ order: [...settings.order.slice(0, -1), { kind: 'draw' }, ...settings.order.slice(-1)] })}>＋ Draw spells</button>}
            {!settings.order.some((s) => s.kind === 'commander') && hasCommander && <button type="button" className={C.btn} onClick={() => set({ order: [{ kind: 'commander' }, ...settings.order] })}>＋ The commander</button>}
            <button type="button" className={C.btn} onClick={() => set({ hold: settings.hold ? null : { mana: 2, from: 4 } })}>{settings.hold ? 'Stop holding mana' : 'Hold up mana'}</button>
          </div>
        </details>
      </section>

      <section className="flex flex-col gap-2">
        <H tip="London mulligan: draw a fresh seven, then put a card on the bottom for each mulligan. In multiplayer Commander the first one usually costs nothing. Health counts the same keep rule.">Opening hands</H>
        <KeepRule rule={settings.keep} cards={cards} cardTags={cardTags} tagNames={tagNames} mulligans={settings.maxMulligans} onChange={(keep) => set({ keep })} />
        <div className="flex flex-wrap items-center gap-2">
          Mulligan at most
          <select aria-label="Most mulligans" className={sel} value={settings.maxMulligans} onChange={(e) => set({ maxMulligans: Number(e.target.value) })}>{[0, 1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select>
          times; the first is
          <select aria-label="First mulligan" className={sel} value={settings.freeFirst ? 'free' : 'paid'} onChange={(e) => set({ freeFirst: e.target.value === 'free' })}><option value="free">free</option><option value="paid">not free</option></select>
          ; put back
          <select aria-label="What goes to the bottom" className={sel} value={settings.bottom} onChange={(e) => set({ bottom: e.target.value as GoldfishSettings['bottom'] })}><option value="expensive">the most expensive spells</option><option value="lands">extra lands first</option></select>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <H tip="Not an opponent: chances each turn, so you can see whether the deck still gets there when the table answers it. The commander comes back from the command zone with its tax.">The table</H>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="The table">
          {(['goldfish', 'casual', 'focused'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={table === t} onClick={() => set({ table: TABLES[t] })} className={`${C.pill} ${table === t ? C.on : C.off}`}>{TABLE_LABEL[t]}</button>
          ))}
          {table === 'custom' && <span className={`${C.pill} inline-flex items-center ${C.on}`}>{TABLE_LABEL.custom}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2">Removal on your best permanent, each turn {pctSel(settings.table.removal, (removal) => set({ table: { ...settings.table, removal } }), 'Removal chance')}</label>
          <label className="flex items-center gap-2">Counters on spells of 4+ mana {pctSel(settings.table.counter, (counter) => set({ table: { ...settings.table, counter } }), 'Counter chance')}</label>
          <label className="flex items-center gap-2">A board wipe on turn
            <select aria-label="Wipe turn" className={sel} value={settings.table.wipe ?? ''} onChange={(e) => set({ table: { ...settings.table, wipe: e.target.value ? Number(e.target.value) : null } })}>
              <option value="">never</option>{[4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n}>{n}</option>)}
            </select></label>
          {table !== 'goldfish' && <button type="button" className="text-[13px] text-[var(--muted)] underline underline-offset-4" onClick={() => set({ table: NO_TABLE })}>No opponents</button>}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <H tip="More games give steadier numbers: 2,000 is enough to see a change of about 3 points. In multiplayer Commander nobody skips the first draw.">The games</H>
        <div className="flex flex-wrap items-center gap-2">
          Play
          <select aria-label="Games" className={sel} value={settings.games} onChange={(e) => set({ games: Number(e.target.value) })}>{[500, 1000, 2000, 5000, 10000].map((n) => <option key={n} value={n}>{n.toLocaleString()}</option>)}</select>
          games of
          <select aria-label="Turns" className={sel} value={settings.turns} onChange={(e) => set({ turns: Number(e.target.value) })}>{[4, 5, 6, 7, 8, 9, 10, 12].map((n) => <option key={n}>{n}</option>)}</select>
          turns, and
          <select aria-label="Play or draw" className={sel} value={settings.drawFirst ? 'draw' : 'play'} onChange={(e) => set({ drawFirst: e.target.value === 'draw' })}><option value="draw">draw on turn one (multiplayer)</option><option value="play">skip the first draw</option></select>
        </div>
      </section>

      {showPresets && <section className="flex flex-col gap-2">
        <H tip="A preset keeps every setting and goal under a name, to come back to: a fast-table test, a combo-hunting one.">Presets</H>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Load a preset" className={sel} value="" onChange={(e) => { const p = presets.find((x) => x.name === e.target.value); if (p) onChange(p.settings); }}>
            <option value="">{presets.length ? 'Load a preset…' : 'No presets yet'}</option>
            {presets.map((p) => <option key={p.name}>{p.name}</option>)}
          </select>
          <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Name this setup" aria-label="Preset name" className={`${C.input} w-44 max-w-full`} />
          <button type="button" disabled={!presetName.trim()} className={C.btn} onClick={() => { onPresets([...presets.filter((p) => p.name !== presetName.trim()), { name: presetName.trim(), settings }]); setPresetName(''); }}>Save as preset</button>
          {presets.length > 0 && (
            <select aria-label="Delete a preset" className={sel} value="" onChange={(e) => onPresets(presets.filter((p) => p.name !== e.target.value))}>
              <option value="">Delete a preset…</option>
              {presets.map((p) => <option key={p.name}>{p.name}</option>)}
            </select>
          )}
        </div>
      </section>}
    </div>
  );
}
