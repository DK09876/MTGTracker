/**
 * Real games in Forge (lib/forge.ts).
 *
 * GET: whether Forge is set up, this deck's recent runs, the newest finished
 *   run in full, and the job if one is running.
 *   ?run=<id>            one run in full
 *   ?run=<id>&game=<n>   one game of it, turn by turn
 * POST {decks: [ids], games}: play this deck against up to three of the
 *   owner's other decks in the background.
 */

import { NextResponse } from 'next/server';

import { forgeBusy, forgeGame, forgeRun, forgeRuns, forgeStatus, podDecks, runPod } from '@/lib/forge';
import { latestJob, startJob } from '@/lib/jobs';
import { requireList } from '@/lib/profile-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = requireList(request, id);
  if (owned instanceof NextResponse) return owned;
  const q = new URL(request.url).searchParams;
  const run = q.get('run');
  if (run && q.get('game') !== null) {
    const game = forgeGame(id, run, Number(q.get('game')));
    return game ? NextResponse.json({ game }) : NextResponse.json({ error: 'No such game.' }, { status: 404 });
  }
  if (run) {
    const r = forgeRun(id, run);
    return r ? NextResponse.json({ run: r }) : NextResponse.json({ error: 'No such run.' }, { status: 404 });
  }
  const runs = forgeRuns(id);
  const latest = runs.find((r) => r.status === 'done');
  return NextResponse.json({ status: forgeStatus(), runs, latest: latest ? forgeRun(id, latest.id) : null, job: latestJob('forge', id), busy: forgeBusy() });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = requireList(request, id);
  if (owned instanceof NextResponse) return owned;
  const b = await request.json().catch(() => ({})) as { decks?: unknown; games?: unknown };
  const status = forgeStatus();
  if (!status.ready) return NextResponse.json({ error: status.why }, { status: 503 });
  if (forgeBusy()) return NextResponse.json({ error: 'Forge is already playing a pod. Try again when it finishes.' }, { status: 409 });
  const others = Array.isArray(b.decks) ? b.decks.filter((x): x is string => typeof x === 'string').slice(0, 3) : [];
  const decks = podDecks(id, others, owned.profile);
  if (!decks) return NextResponse.json({ error: 'Those aren’t all your decks.' }, { status: 400 });
  if (decks.length < 2) return NextResponse.json({ error: 'Pick at least one other deck to play against.' }, { status: 400 });
  const games = [4, 10, 20, 50].includes(Number(b.games)) ? Number(b.games) : 10;
  const job = startJob({ kind: 'forge', label: `Forge: ${games} games`, subject: owned.list.name, profileId: owned.profile, listId: id, errorLevel: () => 'warn' },
    async ({ progress }) => ({ runId: await runPod(id, owned.profile, decks, games, progress) }));
  return NextResponse.json({ job });
}
