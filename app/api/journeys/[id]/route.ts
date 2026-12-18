// RAASTA API — GET /api/journeys/:id — PRD §24, §25, AT-08
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/api/identity';
import { normalizeExplicitDeadline } from '@/lib/api/validation';
import { getJourneyNotice, removeJourneyAndNotice } from '@/lib/domain/documents';
import { journeyStore } from '@/lib/domain/journeyStore';
import { routeErrorResponse } from '@/lib/api/routeError';

export async function GET(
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

    return NextResponse.json({ ...detail, notice: await getJourneyNotice(id, userId) });
  } catch (error: unknown) {
    return routeErrorResponse(error, 'Failed to retrieve journey');
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    const { id } = await params;
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return Response.json({ error: 'Provide a title or deadline to update.' }, { status: 400 });
    }
    const updates: Parameters<typeof journeyStore.editJourney>[2] = {};
    if ('title' in body) {
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 250) {
        return Response.json({ error: 'Provide a title between 1 and 250 characters.' }, { status: 400 });
      }
      updates.title = body.title.trim();
    }
    if ('deadline' in body) {
      const deadline = normalizeExplicitDeadline(body.deadline);
      if (deadline === undefined || (deadline && body.deadlineConfirmed !== true)) {
        return Response.json({ error: 'Confirm the new ISO deadline with an explicit time zone, or provide null.' }, { status: 400 });
      }
      updates.deadline = deadline;
      updates.deadlineConfirmed = deadline !== null;
    } else if (body.deadlineConfirmed === true) {
      updates.deadlineConfirmed = true;
    }
    if (Object.keys(updates).length === 0) {
      return Response.json({ error: 'Provide a title or deadline to update.' }, { status: 400 });
    }
    return Response.json(await journeyStore.editJourney(id, userId, updates));
  } catch (error) {
    return routeErrorResponse(error, 'Could not update journey.');
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUser(request);
    await removeJourneyAndNotice((await params).id, userId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return routeErrorResponse(error, 'Could not delete journey.');
  }
}
