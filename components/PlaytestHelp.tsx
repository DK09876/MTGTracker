'use client';

/**
 * The ✦ helper on Playtest, the way the Plan and Upgrades ask: Claude
 * suggests what to test for this deck, each line with its reason. Accept
 * puts it in the test; Rethink asks again with your reason on that line;
 * Not for me leaves it out on this deck for good. Send reruns with all of it
 * and anything you type, at the price shown on the button.
 */

import { useEffect, useRef, useState } from 'react';

import CardText from './CardText';
import { useCardCheck } from './CardChoice';
import { C } from './PlanTab';
import Tip from './Tip';
import * as api from '@/lib/api';
import { withoutMarks } from '@/lib/chat-text';
import type { Job } from '@/lib/jobs';
import type { HelpView } from '@/lib/playtest-help';
import { UPDATING_TITLE, useUpdating } from '@/lib/use-reach';

interface Props {
  /** The deck's card names: the card check reads typed words against them first. */
  deckNames?: string[];
  listId: string;
  help: HelpView | undefined;
  job: Job | null | undefined;
  /** The last run in a few lines, for Claude to read. */
  lastRun: () => string;
  onState: (s: { help: HelpView; helpJob: Job | null; settings?: import('@/lib/goldfish').GoldfishSettings }) => void;
}

const cents = (usd: number) => (usd < 0.01 ? 'under 1¢' : `about ${Math.round(usd * 100)}¢`);

export default function PlaytestHelp({ listId, help, job, lastRun, onState, deckNames = [] }: Props) {
  // Only cards the owner meant reach the AI: what they type is checked first (AGENTS.md, CardChoice).
  const cardCheck = useCardCheck();
  const checked = async (text: string) => (text.trim() ? cardCheck.check(text, { known: deckNames }) : '');
  const updating = useUpdating();
  const [message, setMessage] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = job?.status === 'running';
  // Folded to one line unless asked, or a new batch has just come in.
  const [shown, setShown] = useState(false);
  const seenRun = useRef(help?.run?.id ?? null);
  useEffect(() => { const id = help?.run?.id ?? null; if (id && id !== seenRun.current) setShown(true); seenRun.current = id; }, [help?.run?.id]);
  const act = async (a: api.PlaytestHelpAction) => {
    setBusy(true); setError(null);
    try { onState(await api.playtestHelp(listId, a)); } catch (e) { setError(e instanceof Error ? e.message : 'That didn’t work.'); } finally { setBusy(false); }
  };
  const run = help?.run;
  const open = run?.suggestions.filter((s) => s.state === 'open') ?? [];
  const asks = run?.suggestions.filter((s) => s.state === 'rethink' || s.state === 'no') ?? [];
  const cost = help ? cents(help.cost.usd) : '';
  const send = async () => { const m = await checked(message); if (m === null) return; await act({ action: 'suggest', lastRun: lastRun(), message: m }); };

  if (!run && !running) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={C.aiBtn} disabled={busy || updating} title={updating ? UPDATING_TITLE : undefined} onClick={send}>✦ Suggest goals for this deck{cost ? ` · ${cost}` : ''}</button>
        <span className="text-[13px] text-[var(--muted)]">Claude reads the deck and its Plan and drafts goals, numbers to watch and how it should play. Nothing changes until you accept.</span>
        {error && <span role="alert" className="text-[13px] text-red-300">{error}</span>}
      </div>
    );
  }

  if (!shown && !running) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={C.aiBtn} aria-expanded={false} onClick={() => setShown(true)}>✦ {open.length ? `${open.length} suggestion${open.length > 1 ? 's' : ''} for this deck · Review` : 'Suggestions for this deck · Show'}</button>
        {!open.length && <span className="text-[13px] text-[var(--muted)]">All answered. Open to ask for more.</span>}
      </div>
    );
  }

  return (
    <section className={`${C.aiBox} flex flex-col gap-3`} aria-label="Suggested by AI">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={`font-bold ${C.ai}`} aria-expanded onClick={() => setShown(false)}>✦ Suggested for this deck ▴</button>
        {open.length > 1 && <span className="flex gap-2"><button type="button" className={C.btn} disabled={busy} onClick={() => act({ action: 'acceptAll' })}>Accept all {open.length}</button></span>}
      </div>
      {running && <p role="status" className="text-[13px] text-[var(--muted)]">{(job?.detail || 'Working').replace(/[.…\s]+$/, '')}. This takes about a minute; you can keep using the page.</p>}
      {job?.status === 'failed' && job.error && <p role="alert" className="text-[13px] text-red-300">{job.error}</p>}
      {run?.read && <p className="text-[13px]"><CardText text={run.read} /></p>}
      <ul className="flex flex-col">
        {run?.suggestions.map((s) => {
          const reason = reasons[s.key] ?? s.reason ?? '';
          return (
            <li key={s.key} className="flex flex-col gap-2 border-t border-[#3a3046] py-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-[1_1_18rem]">
                  <p className={`font-semibold ${s.state === 'skipped' || s.state === 'no' ? 'text-[var(--muted)] line-through' : ''}`}><CardText text={s.text} /></p>
                  <p className="text-[13px] text-[var(--muted)]"><CardText text={s.why} /></p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {s.state === 'open' || s.state === 'rethink' ? (
                    <>
                      <button type="button" className={C.btn} disabled={busy} onClick={() => act({ action: 'accept', key: s.key })}>Accept</button>
                      <button type="button" className={`${C.btn} ${s.state === 'rethink' ? 'border-[#fab219] text-[#fab219]' : ''}`} disabled={busy} aria-pressed={s.state === 'rethink'}
                        onClick={() => (s.state === 'rethink' ? act({ action: 'undo', key: s.key }) : setReasons((r) => ({ ...r, [s.key]: r[s.key] ?? '' })))}>Rethink</button>
                      <button type="button" className={C.btn} disabled={busy} onClick={async () => { const r = await checked(reasons[s.key] ?? ''); if (r !== null) await act({ action: 'no', key: s.key, reason: r }); }}>Not for me</button>
                    </>
                  ) : (
                    <span className="flex items-center gap-2 text-[13px]">
                      <span className={s.state === 'accepted' ? 'text-[#7fd1a8]' : 'text-[var(--muted)]'}>{s.state === 'accepted' ? '✓ In your test' : s.state === 'skipped' ? 'Skipped' : 'Not for me'}</span>
                      <button type="button" className="min-h-11 px-2 text-[var(--muted)] underline underline-offset-4" disabled={busy} onClick={() => act({ action: 'undo', key: s.key })}>undo</button>
                    </span>
                  )}
                </div>
              </div>
              {(reasons[s.key] !== undefined || s.state === 'rethink') && s.state !== 'accepted' && s.state !== 'no' && (
                <div className="flex flex-wrap items-center gap-2">
                  <input className={`${C.input} min-w-0 flex-[1_1_16rem]`} placeholder="Why? For example: count copied spells too, and make it turn 7" value={reason}
                    onChange={(e) => setReasons((r) => ({ ...r, [s.key]: e.target.value }))} aria-label={`Your reason for ${withoutMarks(s.text)}`} />
                  <button type="button" className={C.btn} disabled={busy || !reason.trim()} onClick={async () => { const r = await checked(reason); if (r) await act({ action: 'rethink', key: s.key, reason: r }); }}>Save reason</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-2 border-t border-[#3a3046] pt-3">
        <textarea className={`${C.input} min-h-16 py-2`} value={message} onChange={(e) => setMessage(e.target.value)} aria-label="Anything about the whole test"
          placeholder="Anything about the whole test? For example: my group is fast, test for turn 6. Or mark lines Rethink or Not for me and say why on them." />
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-[1_1_14rem] text-[13px] text-[var(--muted)]">
            Accept puts it in your test. Not for me leaves it out on this deck for good. Rethink asks again with your reason.
            {asks.length > 0 && <> {asks.length} marked to send.</>}
          </p>
          <button type="button" className={C.aiBtn} disabled={busy || running || updating || (!message.trim() && !asks.length && !!open.length)} title={updating ? UPDATING_TITLE : undefined} onClick={send}>✦ Send · {cost}</button>
          <Tip label="About the price">{help?.cost.measured ? 'From what this step has cost on this deck lately.' : 'A guess until it has run a few times; the header shows today’s AI spending as it happens.'}</Tip>
        </div>
        {cardCheck.panel}
        {error && <p role="alert" className="text-[13px] text-red-300">{error}</p>}
        {help && help.notForMe.length > 0 && (
          <details className="text-[13px]">
            <summary className="min-h-9 cursor-pointer py-1 text-[var(--muted)]">Not for me on this deck · {help.notForMe.length} Claude won’t suggest again</summary>
            <ul className="mt-1 flex flex-col gap-1">
              {help.notForMe.map((n) => (
                <li key={n.text} className="flex flex-wrap items-center gap-2"><span><CardText text={n.text} />{n.reason && <span className="text-[var(--muted)]"> · “<CardText text={n.reason} />”</span>}</span>
                  <button type="button" className="min-h-9 px-2 text-[var(--muted)] underline underline-offset-4" onClick={() => act({ action: 'forget', text: n.text })}>allow again</button></li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
