// RAASTA API — POST /api/journeys/:id/recalculate — PRD §25
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/api/identity';
import { journeyStore } from '@/lib/domain/journeyStore';
import { routeErrorResponse } from '@/lib/api/routeError';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const userId = await requireUser(request);

    const detail = await journeyStore.getJourneyDetail(id, userId);
    if (!detail) {
      return NextResponse.json({ error: 'Journey not found' }, { status: 404 });
    }

    return NextResponse.json(detail);
  } catch (error: unknown) {
    return routeErrorResponse(error, 'Recalculation failed');
  }
}
