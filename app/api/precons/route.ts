/**
 * Wizards' Commander precons to start a deck from, newest first (lib/precons.ts).
 *
 *   GET → { precons, loading }
 *
 * Before the first download has finished, `loading` is true and the download is started as a job.
 */

import { NextResponse } from 'next/server';

import { precons, startPreconRefresh } from '@/lib/precons';
import { recentJobs } from '@/lib/jobs';
import { requireProfile } from '@/lib/profile-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const who = requireProfile(request);
  if (who instanceof NextResponse) return who;
  try {
    const list = precons();
    const running = recentJobs(null).some((j) => j.kind === 'precons' && j.status === 'running');
    if (!list.length && !running) startPreconRefresh();
    return NextResponse.json({ precons: list, loading: !list.length || running });
  } catch (error) {
    console.error('[precons] read failed', error);
    return NextResponse.json({ error: 'Could not read the precons' }, { status: 500 });
  }
}
