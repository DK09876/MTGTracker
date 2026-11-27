/// <reference lib="webworker" />
/**
 * Runs the playtest off the main thread, so the page keeps scrolling while
 * thousands of games are played: a run, comparisons against other decks or
 * changes, more or fewer lands, one game to watch, and the best opening seven.
 */

import { bestHand, judgeHand, optionsOf, playMany, playNth, report, type GoldfishSettings, type SimCard } from './goldfish';
import { describeGoal } from './playtest-goals';
import { cardImpact, compare, measures, withLands } from './playtest-stats';

interface Side { deck: SimCard[]; commander: SimCard | null }
export type WatchFilter = 'any' | 'good' | 'bad' | 'mulligan' | `goal:${string}`;

export type GoldfishJob =
  | ({ kind: 'run'; seed: number; settings: GoldfishSettings; commanderName: string | null } & Side)
  | ({ kind: 'compare'; seed: number; settings: GoldfishSettings; commanderName: string | null; variants: Array<{ id: string; label: string } & Side> } & Side)
  | ({ kind: 'sweep'; seed: number; settings: GoldfishSettings; deltas: number[]; keep: string[] } & Side)
  | ({ kind: 'game'; seed: number; settings: GoldfishSettings; start: number; filter: WatchFilter } & Side)
  | ({ kind: 'best'; seed: number; settings: GoldfishSettings } & Side)
  | ({ kind: 'hand'; settings: GoldfishSettings; hand: string[] } & Side);

function work(job: GoldfishJob): unknown {
  const s = job.settings;
  const opts = optionsOf(s);
  switch (job.kind) {
    case 'run': {
      const logs = playMany(job.deck, job.commander, s.games, job.seed, opts);
      return { report: report(logs, s.turns, s.goals), impact: cardImpact(logs, job.deck) };
    }
    case 'compare': {
      const base = playMany(job.deck, job.commander, s.games, job.seed, opts);
      const ms = measures(s.goals, s.turns, !!job.commander, (g) => describeGoal(g, job.commanderName));
      return {
        base: report(base, s.turns, s.goals),
        variants: job.variants.map((v) => {
          const logs = playMany(v.deck, v.commander, s.games, job.seed, opts);
          return { id: v.id, label: v.label, report: report(logs, s.turns, s.goals), rows: compare(base, logs, ms) };
        }),
      };
    }
    case 'sweep': {
      const keep = new Set(job.keep);
      const base = playMany(job.deck, job.commander, s.games, job.seed, opts);
      const ms = measures(s.goals, s.turns, !!job.commander, () => '').filter((m) => m.id === 'good' || m.id === 'missed4');
      return job.deltas.map((delta) => {
        const logs = delta === 0 ? base : playMany(withLands(job.deck, delta, keep), job.commander, s.games, job.seed, opts);
        return { delta, lands: job.deck.filter((c) => c.kind === 'land').length + delta, rows: compare(base, logs, ms) };
      });
    }
    case 'game': {
      // The next game from `start` that matches, played again with its turn-by-turn record.
      for (let g = job.start; g < job.start + s.games; g++) {
        const i = g % s.games;
        const log = playNth(job.deck, job.commander, job.seed, i, opts);
        const f = job.filter;
        const hit = f === 'any' || (f === 'good' && log.good === true) || (f === 'bad' && log.good === false) || (f === 'mulligan' && log.mulligans > 0)
          || (f.startsWith('goal:') && (() => { const gi = s.goals.findIndex((x) => `goal:${x.id}` === f); return gi >= 0 && log.goals[gi] === null; })());
        if (hit) return { index: i, log: playNth(job.deck, job.commander, job.seed, i, { ...opts, record: true }) };
      }
      return { index: null, log: null };
    }
    case 'best':
      return bestHand(job.deck, job.commander, { seed: job.seed, settings: s });
    case 'hand':
      return judgeHand(job.deck, job.commander, job.hand, s);
  }
}

self.onmessage = (e: MessageEvent<GoldfishJob>) => {
  const job = e.data;
  try {
    self.postMessage({ ok: true, kind: job.kind, result: work(job) });
  } catch (err) {
    self.postMessage({ ok: false, kind: job.kind, error: err instanceof Error ? err.message : 'The simulation failed' });
  }
};
