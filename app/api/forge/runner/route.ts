/**
 * Where a Forge runner (scripts/forge-runner.mts, on a computer the owner
 * keeps on) talks to the app: it says hello, takes the oldest waiting table,
 * reports games as they end, and sends back what Forge played (lib/forge.ts).
 *
 * Every request carries `Authorization: Bearer <MTG_FORGE_TOKEN>`; with no
 * token set on the server, runners are off and this answers 404.
 *
 * POST {action: 'hello', name, info?}
 * POST {action: 'claim', name}               -> {table: {id, games, decks} | null}
 * POST {action: 'progress', id, done}
 * POST {action: 'result', id, games?, error?}
 */

import { NextResponse } from 'next/server';

import { runnerAllowed, runnerClaim, runnerHello, runnerProgress, runnerResult } from '@/lib/forge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!process.env.MTG_FORGE_TOKEN) return NextResponse.json({ error: 'Runners are off on this server.' }, { status: 404 });
  if (!runnerAllowed(request.headers.get('authorization'))) return NextResponse.json({ error: 'Wrong runner token.' }, { status: 401 });
  const b = await request.json().catch(() => ({})) as { action?: string; name?: string; info?: unknown; id?: string; done?: number; games?: unknown; error?: string };
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : 'A runner';
  switch (b.action) {
    case 'hello': runnerHello(name, b.info); return NextResponse.json({ ok: true });
    case 'claim': return NextResponse.json({ table: runnerClaim(name) });
    case 'progress': if (typeof b.id === 'string') runnerProgress(b.id, Number(b.done) || 0); return NextResponse.json({ ok: true });
    case 'result':
      if (typeof b.id !== 'string') return NextResponse.json({ error: 'Which table?' }, { status: 400 });
      return runnerResult(b.id, b.games, b.error) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'That table isn’t waiting for games.' }, { status: 409 });
    default: return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  }
}
