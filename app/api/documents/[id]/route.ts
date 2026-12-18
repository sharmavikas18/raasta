import { requireUser } from '@/lib/api/identity';
import { routeErrorResponse } from '@/lib/api/routeError';
import { normalizeExplicitDeadline } from '@/lib/api/validation';
import { getNotice, noticeResponse, publishNotice, removeNotice, saveReview } from '@/lib/domain/documents';

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const userId = await requireUser(request);
    return Response.json(noticeResponse(await getNotice((await params).id, userId)));
  } catch (error) {
    return routeErrorResponse(error, 'Could not load notice.');
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const userId = await requireUser(request);
    const { id } = await params;
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return Response.json({ error: 'Provide notice fields to correct.' }, { status: 400 });
    }
    if ('deadline' in body && normalizeExplicitDeadline(body.deadline) === undefined) {
      return Response.json({ error: 'Provide an ISO deadline with an explicit time zone, or null.' }, { status: 400 });
    }
    return Response.json(noticeResponse(await saveReview(id, userId, body)));
  } catch (error) {
    return routeErrorResponse(error, 'Could not save the notice review.');
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const userId = await requireUser(request);
    const body = await request.json();
    if (body?.confirmed !== true) {
      return Response.json({ error: 'Confirm that you checked the notice and its deadline.' }, { status: 400 });
    }
    const detail = await publishNotice((await params).id, userId, true);
    return Response.json({ journeyId: detail.journey.id, detail });
  } catch (error) {
    return routeErrorResponse(error, 'Could not confirm the notice.');
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const userId = await requireUser(request);
    await removeNotice((await params).id, userId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return routeErrorResponse(error, 'Could not delete notice.');
  }
}
