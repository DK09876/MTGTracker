/**
 * The Playtest tab (lib/playtest-server.ts, lib/playtest-help.ts).
 *
 * GET: the deck's saved test (goals, how it plays, keep rule), presets, each
 * card's tags, the Plan's facts and the goals it suggests, the owner's other
 * decks and this deck's snapshots, and the ✦ helper's last run.
 *   ?deck=<id>      another of the owner's decks, to compare against
 *   ?snapshot=<id>  this deck as a snapshot left it
 * PUT {settings?, presets?, lastRun?}: save any of them (lastRun: the run the page just played).
 * POST {action: 'suggest', lastRun?, message?}: ask the ✦ helper in the
 *   background (Opus); 503 with no Claude key. Any other action is an answer
 *   to a suggestion (HelpAction). Both answer the helper's view.
 */

import { NextResponse } from 'next/server';

import { modelById, ModelError } from '@/lib/ai';
import { cardsInList } from '@/lib/db';
import { playtestFor, savePlaytest, saveRun } from '@/lib/deck-plan';
import { latestJob, startJob } from '@/lib/jobs';
import { startingGoals } from '@/lib/playtest-goals';
import { actOnHelp, helpView, PLAYTEST_HELP_MODEL, runPlaytestHelp, type HelpAction } from '@/lib/playtest-help';
import { cardTags, otherDeck, planFactsFor, playtestPage, snapshotDeck } from '@/lib/playtest-server';
import { requireList } from '@/lib/profile-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = requireList(request, id);
  if (owned instanceof NextResponse) return owned;
  const q = new URL(request.url).searchParams;
  if (q.get('deck')) {
    const other = await otherDeck(q.get('deck')!, owned.profile);
    return other ? NextResponse.json(other) : NextResponse.json({ error: 'That deck isn’t one of yours.' }, { status: 404 });
  }
  if (q.get('snapshot')) {
    const snap = await snapshotDeck(id, q.get('snapshot')!);
    return snap ? NextResponse.json(snap) : NextResponse.json({ error: 'That snapshot is gone.' }, { status: 404 });
  }
  const page = await playtestPage(owned.list, owned.profile);
  return NextResponse.json({ ...page, help: helpView(owned.list), helpJob: latestJob('playtesthelp', id) });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = requireList(request, id);
  if (owned instanceof NextResponse) return owned;
  const body = await request.json().catch(() => ({})) as { settings?: unknown; presets?: unknown; lastRun?: unknown };
  if (body.lastRun !== undefined) {
    if (!saveRun(id, body.lastRun)) return NextResponse.json({ error: 'That run couldn’t be kept.' }, { status: 400 });
    if (body.settings === undefined && body.presets === undefined) return NextResponse.json({ ok: true });
  }
  const main = cardsInList(id).filter((c) => c.board === 'main');
  const tags = await cardTags(id, main);
  const facts = await planFactsFor(owned.list, main, tags.tagNames);
  const current = playtestFor(id, owned.list.commander, main, () => startingGoals(facts));
  return NextResponse.json(savePlaytest(id, body, current));
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = requireList(request, id);
  if (owned instanceof NextResponse) return owned;
  const { list, profile } = owned;
  const b = await request.json().catch(() => ({})) as ({ action: 'suggest'; lastRun?: string; message?: string } | HelpAction);
  if (b.action === 'suggest') {
    const model = modelById(PLAYTEST_HELP_MODEL, [], { profile, feature: 'tagging', label: list.name });
    if (!model) return NextResponse.json({ error: 'No Claude key is set on the server. Everything else on this page works without one.' }, { status: 503 });
    const job = startJob({ kind: 'playtesthelp', label: 'AI playtest suggestions', subject: list.name, profileId: profile, listId: id, errorLevel: (e) => (e instanceof ModelError ? 'warn' : 'error') },
      async ({ progress }) => ({ runId: await runPlaytestHelp(model, list, profile, { lastRun: typeof b.lastRun === 'string' ? b.lastRun : undefined, message: typeof b.message === 'string' ? b.message : undefined }, progress) }));
    return NextResponse.json({ help: helpView(list), helpJob: job });
  }
  await actOnHelp(list, b);
  const main = cardsInList(id).filter((c) => c.board === 'main');
  const tags = await cardTags(id, main);
  const facts = await planFactsFor(list, main, tags.tagNames);
  const play = playtestFor(id, list.commander, main, () => startingGoals(facts));
  return NextResponse.json({ help: helpView(list), helpJob: latestJob('playtesthelp', id), settings: play.settings });
}
