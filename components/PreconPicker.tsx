'use client';

/**
 * New deck → From a precon: find one of Wizards' Commander precons, look at its list, and make the deck from it
 * (lib/precons.ts). A precon with a Collector's Edition is one row; the edition is picked in the preview.
 */

import { useEffect, useMemo, useState } from 'react';

import { CardLink } from '@/components/CardText';
import ManaCost, { IdentitySymbols } from '@/components/ManaCost';
import * as api from '@/lib/api';
import { rememberCards } from '@/lib/card-cache';
import { MANA } from '@/lib/identity';
import type { ImportSummary } from '@/lib/import-into';
import { imageOf, type ScryfallCard } from '@/lib/scryfall';

const COLOURS = ['W', 'U', 'B', 'R', 'G'] as const;
const FIRST = 8;
const ORDER = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'] as const;
const PLURAL: Record<string, string> = {
  Creature: 'Creatures', Planeswalker: 'Planeswalkers', Battle: 'Battles', Instant: 'Instants', Sorcery: 'Sorceries',
  Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other',
};

const month = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
const kindOf = (card: ScryfallCard) => {
  const front = (card.type_line ?? card.card_faces?.[0]?.type_line ?? '').split(' // ')[0];
  return front.includes('Land') ? 'Land' : ORDER.find((k) => front.includes(k)) ?? 'Other';
};
const identity = (p: api.PreconSummary) => [...new Set(p.commanders.flatMap((c) => c.colorIdentity))].join('');

export interface PreconMade { id: string; imported: ImportSummary; added: number; have: boolean; collector: boolean }

export default function PreconPicker({ onMade, onCancel }: { onMade: (made: PreconMade) => void; onCancel: () => void }) {
  const [all, setAll] = useState<api.PreconSummary[]>(() => api.peekPrecons()?.precons ?? []);
  const [loading, setLoading] = useState(() => !api.peekPrecons());
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [colours, setColours] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [pick, setPick] = useState<api.PreconSummary | null>(null);

  // The first time, the Pi downloads the lists: ask again until they are there.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () => api.fetchPrecons().then((r) => {
      if (stop) return;
      setAll(r.precons);
      setLoading(r.loading);
      if (r.loading) timer = setTimeout(read, 5000);
    }).catch((e) => { if (!stop) { setError(e instanceof Error ? e.message : 'Could not read the precons'); setLoading(false); } });
    read();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, []);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((p) => (!q || [p.name, p.setName, p.code, ...p.commanders.map((c) => c.name)].some((s) => s.toLowerCase().includes(q)))
      && colours.every((c) => identity(p).includes(c)));
  }, [all, query, colours]);
  const narrowed = !!query.trim() || colours.length > 0;
  const shown = more || narrowed ? found : found.slice(0, FIRST);

  if (pick) return <PreconPreview summary={pick} onBack={() => setPick(null)} onMade={onMade} onCancel={onCancel} />;

  return (
    <div className="flex flex-col gap-3">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus
        placeholder="Find a precon, a set or a commander"
        aria-label="Find a precon"
        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-base outline-none focus:border-[var(--accent)]"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Colours" className="flex items-center gap-1">
          {COLOURS.map((c) => {
            const on = colours.includes(c);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                aria-label={`Has ${c}`}
                title={`Has ${c}`}
                onClick={() => setColours(on ? colours.filter((x) => x !== c) : [...colours, c])}
                style={on ? { borderColor: MANA[c], background: `color-mix(in srgb, ${MANA[c]} 26%, var(--surface))` } : undefined}
                className={`rounded-full border p-1 transition ${on ? '' : 'border-transparent opacity-55 hover:opacity-100'}`}
              >
                <ManaCost cost={`{${c}}`} size={18} />
              </button>
            );
          })}
        </div>
        {all.length > 0 && <span className="text-xs text-[var(--muted)] tabular-nums">Newest first · {narrowed ? `${found.length} of ${all.length} match` : `${all.length} precons`}</span>}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {!all.length && loading && !error && (
        <p className="text-sm text-[var(--muted)]">Getting the precon lists for the first time. This takes a few minutes, once; you can leave this open.</p>
      )}
      {all.length > 0 && !found.length && <p className="text-sm text-[var(--muted)]">No precon matches. Try the commander&apos;s name or the set.</p>}

      {shown.length > 0 && (
        <ul className="overflow-hidden rounded-2xl border border-[var(--border)]">
          {shown.map((p) => (
            <li key={p.id} className="border-t border-[var(--border)] first:border-t-0">
              <button
                type="button"
                onClick={() => setPick(p)}
                className="grid w-full grid-cols-[52px_1fr] items-center gap-3 px-2 py-2 text-left hover:bg-[var(--surface-hover)] sm:grid-cols-[64px_1fr_auto] sm:pr-3"
              >
                {p.commanders[0]?.art
                  ? <img src={p.commanders[0].art} alt="" loading="lazy" className="h-10 w-[52px] rounded-lg object-cover object-[50%_25%] sm:h-12 sm:w-16" />
                  : <span className="h-10 w-[52px] rounded-lg bg-[var(--surface)] sm:h-12 sm:w-16" />}
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{p.name}</span>
                  <span className="block truncate text-xs text-[var(--muted)]">{p.commanders.map((c) => c.name).join(' & ')} · {p.setName} · {month(p.releaseDate)}</span>
                </span>
                <span className="col-start-2 sm:col-start-auto"><IdentitySymbols identity={identity(p)} size={15} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {shown.length < found.length && (
        <button type="button" onClick={() => setMore(true)} className="self-start text-sm text-[var(--accent)] underline">Show all {found.length}</button>
      )}
    </div>
  );
}

function PreconPreview({ summary, onBack, onMade, onCancel }: {
  summary: api.PreconSummary;
  onBack: () => void;
  onMade: (made: PreconMade) => void;
  onCancel: () => void;
}) {
  const [collector, setCollector] = useState(false);
  const id = collector && summary.collectorId ? summary.collectorId : summary.id;
  const [preview, setPreview] = useState<api.PreconPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [have, setHave] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stop = false;
    api.fetchPrecon(id).then((p) => {
      if (stop) return;
      rememberCards([...p.commanders, ...p.cards].map((x) => x.card));
      setPreview(p);
    }).catch((e) => { if (!stop) setError(e instanceof Error ? e.message : 'Could not read that precon'); });
    return () => { stop = true; };
  }, [id]);

  const groups = useMemo(() => {
    const by = new Map<string, Array<{ card: ScryfallCard; count: number }>>();
    for (const x of preview?.cards ?? []) by.set(kindOf(x.card), [...(by.get(kindOf(x.card)) ?? []), x]);
    return [...ORDER, 'Other'].filter((k) => by.has(k)).map((k) => ({
      kind: k,
      cards: by.get(k)!.sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0) || a.card.name.localeCompare(b.card.name)),
    }));
  }, [preview]);

  const total = preview?.total ?? 100;
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.createDeckFromPrecon(id, name.trim(), have);
      onMade({ id: r.list.id, imported: r.imported, added: r.precon.added, have, collector: collector && !!summary.collectorId });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the deck');
      setBusy(false);
    }
  };
  const commander = preview?.commanders[0]?.card;

  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={onBack} className="self-start text-sm text-[var(--accent)]">← All precons</button>
      <div className="grid gap-5 sm:grid-cols-[200px_1fr]">
        <div className="flex flex-col gap-2">
          {preview
            ? preview.commanders.map(({ card }) => {
              const src = imageOf(card);
              return src ? <img key={card.id} src={src} alt={card.name} className="mx-auto w-full max-w-[200px] rounded-[10px]" /> : null;
            })
            : <div className="mx-auto aspect-[5/7] w-full max-w-[200px] animate-pulse rounded-[10px] bg-[var(--surface)]" />}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <h3 className="font-display text-xl font-extrabold">{summary.name}</h3>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-[var(--muted)]">
              {summary.setName} · {month(summary.releaseDate)} · <IdentitySymbols identity={identity(summary)} size={15} /> · led by{' '}
              {summary.commanders.map((c, i) => <span key={c.name}>{i > 0 && ' & '}<CardLink name={c.name} /></span>)}
            </p>
          </div>

          {summary.collectorId && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-[var(--muted)]">Edition</span>
              <div role="group" aria-label="Edition" className="inline-flex gap-0.5 self-start rounded-full border border-[var(--border)] p-[3px] text-sm">
                {([[false, 'Regular'], [true, 'Collector’s Edition']] as const).map(([on, label]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={collector === on}
                    onClick={() => { if (collector !== on) { setCollector(on); setPreview(null); } }}
                    className={`rounded-full px-3.5 py-1.5 ${collector === on ? 'bg-[var(--surface-hover)] text-[var(--foreground)]' : 'text-[var(--muted)]'}`}
                  >{label}</button>
                ))}
              </div>
              <span className="text-xs text-[var(--muted)]">
                {collector ? 'The same cards, every one foil, some with other art. The deck gets those printings.' : 'The printings in the regular box.'}
              </span>
            </div>
          )}

          <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm">
            {preview
              ? preview.have === 0 ? <>You have none of these {total} cards yet.</>
                : preview.have >= total ? <>You have all {total} of these cards in your collection.</>
                  : <>You have <b>{preview.have}</b> of these {total} cards in your collection; {total - preview.have} you don&apos;t.</>
              : <span className="text-[var(--muted)]">Reading the list…</span>}
          </p>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-[var(--muted)]">Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={summary.name}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-base outline-none focus:border-[var(--accent)]"
            />
          </label>

          <label className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
            <input type="checkbox" checked={have} onChange={(e) => setHave(e.target.checked)} className="mt-1" />
            <span>
              I have this precon
              <span className="block text-xs text-[var(--muted)]">
                Add its {total} cards to your collection too, as copies this deck holds{collector ? ' (foil)' : ''}. Leave it off to just make the deck.
              </span>
            </span>
          </label>

          {error && <p className="text-sm text-red-400">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={create} disabled={busy || !preview} className="btn-go rounded-full px-5 py-2 text-sm font-semibold disabled:opacity-60">
              {busy ? 'Making the deck…' : 'Create deck'}
            </button>
            <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--foreground)]">Cancel</button>
          </div>
        </div>
      </div>

      {preview && (
        <div>
          <p className="mb-2 text-sm text-[var(--muted)]">
            The {total} cards{commander ? <>, with <CardLink name={commander.name} /> as commander</> : ''}
          </p>
          <div className="gap-5 text-sm sm:columns-2">
            {groups.map((g) => (
              <div key={g.kind} className="mb-3 break-inside-avoid">
                <h4 className="mb-1 text-xs font-semibold text-[var(--muted)] tabular-nums">{PLURAL[g.kind]} ({g.cards.reduce((n, x) => n + x.count, 0)})</h4>
                <ul>
                  {g.cards.map(({ card, count }) => (
                    <li key={card.id} className="flex items-center justify-between gap-2 py-px">
                      <span className="min-w-0 truncate"><span className="inline-block w-5 text-[var(--muted)] tabular-nums">{count}</span><CardLink name={card.name} /></span>
                      <ManaCost cost={card.mana_cost ?? card.card_faces?.[0]?.mana_cost} size={14} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
