'use client';

/**
 * One worker per job, off the main thread. A newer job in the same lane
 * replaces an older one still running (the page changed its mind): the old
 * one stops and its promise rejects with REPLACED, which callers ignore, so
 * a stale answer never lands.
 */

import type { GoldfishJob } from '@/lib/goldfish.worker';

export const REPLACED = 'replaced';
const live = new Map<string, { w: Worker; reject: (e: Error) => void }>();

export function stopLane(lane: string) {
  const cur = live.get(lane);
  if (!cur) return;
  cur.w.terminate();
  live.delete(lane);
  cur.reject(new Error(REPLACED));
}

export function runJob<T>(lane: string, job: GoldfishJob): Promise<T> {
  stopLane(lane);
  const w = new Worker(new URL('../lib/goldfish.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<T>((resolve, reject) => {
    live.set(lane, { w, reject });
    const done = () => { w.terminate(); if (live.get(lane)?.w === w) live.delete(lane); };
    w.onmessage = (e: MessageEvent<{ ok: boolean; result?: T; error?: string }>) => {
      done();
      if (e.data.ok) resolve(e.data.result as T); else reject(new Error(e.data.error ?? 'The simulation failed'));
    };
    w.onerror = () => { done(); reject(new Error('The simulation failed')); };
    w.postMessage(job);
  });
}

export const replaced = (e: unknown) => e instanceof Error && e.message === REPLACED;
