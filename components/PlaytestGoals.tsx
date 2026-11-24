'use client';

/**
 * What the playtest looks for, as one line you can read: "I want Fire Lord
 * Azula cast by turn 5, 5 mana by turn 4, and to avoid a blank turn on
 * turns 2-4." Each goal is a chip with how often it was met; tapping one
 * opens it to change in place. The Plan's goals are a tap away, and the
 * more involved ways to set a goal (several conditions, any or all, the
 * same turn) sit under "More ways to set a goal".
 */

import { useState } from 'react';

import CardText from './CardText';
import { C } from './PlanTab';
import Tip from './Tip';
import { describeGoal, MAX_GOALS, type Cond, type Goal, type Weight, type Zone } from '@/lib/playtest-goals';

interface Props {
  goals: Goal[];
  commander: string | null;
  /** How often each goal was met in the last run, by id. */
  shares: Record<string, number>;
  tagNames: string[];
  deckNames: string[];
  planGoals: Goal[];
  onChange: (goals: Goal[]) => void;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const WEIGHT: Record<Weight, { label: string; tip: string }> = {
  must: { label: 'Must', tip: 'Part of a good start: a game counts as one when every must goal is met.' },
  nice: { label: 'Nice to have', tip: 'Reported on its own; it doesn\'t decide a good start.' },
  fail: { label: 'Avoid', tip: 'Spoils a good start when it happens.' },
};
const sel = 'min-h-11 min-w-0 max-w-full rounded-xl border border-[#4a443b] bg-[var(--background)] px-2 text-sm';
const turns = Array.from({ length: 10 }, (_, i) => i + 1);

const blank = (n: number): Goal => ({ id: `yours-${Date.now().toString(36)}-${n}`, conds: [{ kind: 'mana', amount: 4 }], join: 'all', by: 4, weight: 'must', source: 'yours' });

export default function PlaytestGoals({ goals, commander, shares, tagNames, deckNames, planGoals, onChange }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const describe = (g: Goal) => describeGoal(g, commander);
  const wants = goals.filter((g) => g.weight !== 'fail');
  const avoids = goals.filter((g) => g.weight === 'fail');
  const missing = planGoals.filter((p) => !goals.some((g) => g.id === p.id || describe(g) === describe(p)));
  const set = (g: Goal) => onChange(goals.map((x) => (x.id === g.id ? g : x)));

  const chip = (g: Goal) => {
    const share = shares[g.id];
    const on = open === g.id;
    return (
      <button key={g.id} type="button" onClick={() => setOpen(on ? null : g.id)} aria-expanded={on}
        className={`inline-flex max-w-full items-baseline gap-1.5 rounded-lg border px-2 py-1 text-left align-baseline text-[15px] leading-snug ${on ? 'ring-id' : 'border-[var(--border)] bg-[var(--background)] hover:bg-[var(--surface-hover)]'}`}>
        {g.source === 'ai' && <span className="text-xs text-[#c3a6e6]" title="Suggested by AI, accepted by you">✦</span>}
        <span className="min-w-0 underline decoration-[var(--c1)] decoration-dotted underline-offset-4">{describe(g)}</span>
        {g.weight === 'nice' && <span className="text-xs text-[var(--muted)]">nice to have</span>}
        {share !== undefined && <span className={`text-xs font-semibold tabular-nums ${g.weight === 'fail' ? (share > 0.2 ? 'text-[#fab219]' : 'text-[var(--muted)]') : share >= 0.6 ? 'text-[#7fd1a8]' : share < 0.35 ? 'text-[#fab219]' : 'text-[var(--muted)]'}`}>{pct(share)}</span>}
      </button>
    );
  };
  const joinList = (items: React.ReactNode[]) => items.flatMap((x, i) => [i === 0 ? null : i === items.length - 1 ? <span key={`and${i}`}> and </span> : <span key={`c${i}`}>, </span>, x]);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[15px] leading-loose">
        {wants.length ? <>I want {joinList(wants.map(chip))}</> : <span className="text-[var(--muted)]">No goals yet.</span>}
        {avoids.length > 0 && <>{wants.length ? ', and to avoid ' : 'I want to avoid '}{joinList(avoids.map(chip))}</>}
        {(wants.length || avoids.length) ? '.' : ''}
      </p>
      {open && goals.some((g) => g.id === open) && (
        <GoalEditor key={open} goal={goals.find((g) => g.id === open)!} commander={commander} tagNames={tagNames} deckNames={deckNames}
          onChange={set} onRemove={() => { onChange(goals.filter((g) => g.id !== open)); setOpen(null); }} onDone={() => setOpen(null)} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {goals.length < MAX_GOALS && (
          <button type="button" className={C.btn} onClick={() => { const g = blank(goals.length); onChange([...goals, g]); setOpen(g.id); }}>＋ Add a goal</button>
        )}
        {missing.length > 0 && goals.length < MAX_GOALS && (
          <button type="button" className={`${C.btn} text-[#8cc0ee]`} aria-expanded={planOpen} onClick={() => setPlanOpen((x) => !x)}>From your Plan · {missing.length} {planOpen ? '▴' : '▾'}</button>
        )}
      </div>
      {planOpen && missing.length > 0 && goals.length < MAX_GOALS && (
        <div className="flex flex-wrap gap-2">
          {missing.map((p) => (
            <button key={p.id} type="button" className={`${C.chip} text-[#8cc0ee]`} onClick={() => onChange([...goals, p])}>＋ {describe(p)}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// --- one goal, in place ---------------------------------------------------------------

const KINDS: Array<{ kind: Cond['kind']; label: string }> = [
  { kind: 'commander', label: 'The commander cast' },
  { kind: 'mana', label: 'Mana to spend' },
  { kind: 'cards', label: 'Cards with a tag, or by name' },
  { kind: 'lands', label: 'Lands on the battlefield' },
  { kind: 'spells', label: 'Spells cast in one turn' },
  { kind: 'nothing', label: 'A turn with nothing cast' },
];
const fresh = (kind: Cond['kind'], tagNames: string[]): Cond => {
  switch (kind) {
    case 'commander': return { kind };
    case 'nothing': return { kind };
    case 'mana': return { kind, amount: 4 };
    case 'lands': return { kind, atLeast: 4 };
    case 'spells': return { kind, atLeast: 3 };
    case 'cards': return { kind, tag: tagNames[0] ?? 'Ramp', atLeast: 1, zone: 'hand' };
  }
};

function GoalEditor({ goal, commander, tagNames, deckNames, onChange, onRemove, onDone }: { goal: Goal; commander: string | null; tagNames: string[]; deckNames: string[]; onChange: (g: Goal) => void; onRemove: () => void; onDone: () => void }) {
  const [more, setMore] = useState(goal.conds.length > 1 || !!goal.sameTurn);
  const set = (patch: Partial<Goal>) => onChange({ ...goal, ...patch, source: goal.source === 'plan' ? 'yours' : goal.source });
  const setCond = (i: number, c: Cond) => set({ conds: goal.conds.map((x, j) => (j === i ? c : x)) });
  const isFail = goal.weight === 'fail';
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-[var(--border)] bg-[#141210] p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="How much it matters">
        {(Object.keys(WEIGHT) as Weight[]).map((w) => (
          <button key={w} type="button" role="radio" aria-checked={goal.weight === w} onClick={() => set({ weight: w, ...(w === 'fail' ? { from: goal.from ?? 2 } : {}) })}
            className={`${C.pill} ${goal.weight === w ? C.on : C.off}`}>{WEIGHT[w].label}</button>
        ))}
        <Tip label="About must, nice to have and avoid">{WEIGHT[goal.weight].tip}</Tip>
      </div>
      {goal.conds.map((c, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          {i > 0 && <span className="text-xs font-semibold uppercase tracking-wide text-[var(--c1)]">{goal.join === 'any' ? 'or' : 'and'}</span>}
          <select aria-label="What to look for" className={sel} value={c.kind} onChange={(e) => setCond(i, fresh(e.target.value as Cond['kind'], tagNames))}>
            {KINDS.filter((k) => (k.kind === 'commander' ? !!commander : true)).map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
          <CondFields cond={c} tagNames={tagNames} deckNames={deckNames} onChange={(x) => setCond(i, x)} />
          {goal.conds.length > 1 && <button type="button" aria-label="Remove this condition" className="min-h-11 px-2 text-[var(--muted)] hover:text-red-400" onClick={() => set({ conds: goal.conds.filter((_, j) => j !== i) })}>×</button>}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {isFail ? (
          <>on any of turns
            <select aria-label="From turn" className={sel} value={goal.from ?? 1} onChange={(e) => set({ from: Number(e.target.value) })}>{turns.map((t) => <option key={t}>{t}</option>)}</select> to
            <select aria-label="To turn" className={sel} value={goal.by} onChange={(e) => set({ by: Number(e.target.value) })}>{turns.map((t) => <option key={t}>{t}</option>)}</select></>
        ) : (
          <>by turn <select aria-label="By turn" className={sel} value={goal.by} onChange={(e) => set({ by: Number(e.target.value) })}>{turns.map((t) => <option key={t}>{t}</option>)}</select></>
        )}
      </div>
      {goal.why && <p className="text-xs text-[#c3a6e6]">✦ <CardText text={goal.why} /></p>}
      <p className="text-[13px] text-[var(--muted)]">Reads: <span className="text-[var(--foreground)]"><CardText text={describeGoal(goal, commander)} /></span></p>
      {more ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3">
          {goal.conds.length < 3 && <button type="button" className={C.btn} onClick={() => set({ conds: [...goal.conds, fresh('cards', tagNames)] })}>＋ Another condition</button>}
          {goal.conds.length > 1 && (
            <>
              <label className="flex min-h-11 items-center gap-2"><span>Needs</span>
                <select className={sel} value={goal.join} onChange={(e) => set({ join: e.target.value as Goal['join'], ...(e.target.value === 'any' ? { sameTurn: false } : {}) })}>
                  <option value="all">all of them</option><option value="any">any one of them</option>
                </select></label>
              {goal.join === 'all' && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!goal.sameTurn} onChange={(e) => set({ sameTurn: e.target.checked })} /> on the same turn</label>}
            </>
          )}
        </div>
      ) : (
        <button type="button" className="self-start text-[13px] text-[var(--muted)] underline underline-offset-4 hover:text-[var(--foreground)]" onClick={() => setMore(true)}>More ways to set a goal</button>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={C.go} onClick={onDone}>Done</button>
        <button type="button" className={C.btn} onClick={onRemove}>Remove this goal</button>
      </div>
    </div>
  );
}

function CondFields({ cond, tagNames, deckNames, onChange }: { cond: Cond; tagNames: string[]; deckNames: string[]; onChange: (c: Cond) => void }) {
  const num = (v: number, lo: number, hi: number, f: (n: number) => void, label: string) => (
    <select aria-label={label} className={sel} value={v} onChange={(e) => f(Number(e.target.value))}>{Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((n) => <option key={n}>{n}</option>)}</select>
  );
  const [byName, setByName] = useState(cond.kind === 'cards' && !!cond.names?.length);
  const [typed, setTyped] = useState('');
  switch (cond.kind) {
    case 'commander': case 'nothing': return null;
    case 'mana': return <>{num(cond.amount, 1, 15, (amount) => onChange({ ...cond, amount }), 'Mana')}<span>or more</span></>;
    case 'lands': return <>{num(cond.atLeast, 1, 12, (atLeast) => onChange({ ...cond, atLeast }), 'Lands')}<span>or more</span></>;
    case 'spells': return <>{num(cond.atLeast, 2, 10, (atLeast) => onChange({ ...cond, atLeast }), 'Spells')}<span>or more</span></>;
    case 'cards': {
      const zone = (
        <select aria-label="Where" className={sel} value={cond.zone} onChange={(e) => onChange({ ...cond, zone: e.target.value as Zone })}>
          <option value="hand">drawn (in hand)</option><option value="cast">cast</option><option value="battlefield">on the battlefield</option>
        </select>
      );
      return (
        <span className="flex flex-wrap items-center gap-2">
          {num(cond.atLeast, 1, 6, (atLeast) => onChange({ ...cond, atLeast }), 'How many')}
          <select aria-label="Tag or names" className={sel} value={byName ? 'names' : 'tag'} onChange={(e) => {
            const names = e.target.value === 'names';
            setByName(names);
            onChange(names ? { kind: 'cards', names: cond.names ?? [], atLeast: cond.atLeast, zone: cond.zone } : { kind: 'cards', tag: cond.tag ?? tagNames[0] ?? 'Ramp', atLeast: cond.atLeast, zone: cond.zone });
          }}>
            <option value="tag">tagged</option><option value="names">of these cards</option>
          </select>
          {byName ? (
            <span className="flex flex-wrap items-center gap-1.5">
              {(cond.names ?? []).map((n) => (
                <span key={n} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[var(--border)] px-2 text-[13px]">{n}
                  <button type="button" aria-label={`Remove ${n}`} className="px-1 text-[var(--muted)] hover:text-red-400" onClick={() => onChange({ ...cond, names: (cond.names ?? []).filter((x) => x !== n) })}>×</button></span>
              ))}
              <input list="playtest-deck-names" aria-label="Add a card by name" placeholder="Add a card…" className={`${C.input} w-48 max-w-full`} value={typed}
                onChange={(e) => {
                  const v = e.target.value;
                  if (deckNames.includes(v) && !(cond.names ?? []).includes(v)) { onChange({ ...cond, names: [...(cond.names ?? []), v].slice(0, 12) }); setTyped(''); } else setTyped(v);
                }} />
              <datalist id="playtest-deck-names">{deckNames.map((n) => <option key={n} value={n} />)}</datalist>
            </span>
          ) : (
            <select aria-label="Tag" className={sel} value={cond.tag ?? ''} onChange={(e) => onChange({ ...cond, tag: e.target.value, names: undefined })}>
              {[...new Set([cond.tag ?? '', ...tagNames])].filter(Boolean).map((t) => <option key={t}>{t}</option>)}
            </select>
          )}
          {zone}
        </span>
      );
    }
  }
}
