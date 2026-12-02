/**
 * One precon, for the preview before a deck is made from it: its commanders and cards, and how many of them the
 * profile already has.
 */

import { NextResponse } from 'next/server';

import { baseName, precon, preconCards } from '@/lib/precons';
import { requireProfile } from '@/lib/profile-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = requireProfile(request);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const p = precon(id);
  if (!p) return NextResponse.json({ error: 'That precon is not in the app' }, { status: 404 });
  try {
    const { commanders, cards, have, total } = await preconCards(p, who.profile);
    return NextResponse.json({
      precon: { id: p.id, name: baseName(p.name), setName: p.setName, releaseDate: p.releaseDate, collector: p.collector },
      commanders, cards, have, total,
    });
  } catch (error) {
    console.error('[precon] read failed', error);
    return NextResponse.json({ error: 'Could not read that precon' }, { status: 500 });
  }
}
