import { routeErrorResponse } from '@/lib/api/routeError';
import { requireUser } from '@/lib/api/identity';
import { MAX_PDF_BYTES, notices, reserveNotice } from '@/lib/domain/documents';
import { signPdfUpload } from '@/lib/storage/pdfs';

export async function POST(request: Request) {
  try {
    const userId = await requireUser(request);
    if (process.env.MOCK_AI !== 'false' && userId.startsWith('account_')) {
      return Response.json({ error: 'Document analysis is unavailable. You can build a journey from your own steps.' }, { status: 503 });
    }
    const { fileName, contentType, size } = await request.json() ?? {};
    if (typeof fileName !== 'string' || fileName.length > 180 || !/\.pdf$/i.test(fileName) ||
      (contentType && contentType !== 'application/pdf')) {
      return Response.json({ error: 'Only PDF notices can be uploaded.' }, { status: 400 });
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PDF_BYTES) {
      return Response.json({ error: 'PDF must be smaller than 10 MB.' }, { status: 400 });
    }

    const live = process.env.MOCK_AI === 'false';
    if (live && !process.env.RAASTA_DOCUMENTS_BUCKET) {
      // The existing browser treats a 503 as an instruction to use its sample.
      return Response.json({ error: 'Private PDF storage is unavailable.' }, { status: 422 });
    }
    const notice = await reserveNotice(userId, fileName, size, live);
    if (!live) return Response.json({ uploadUrl: null, key: notice.key, mode: 'mock', expiresInSeconds: 0 });
    try {
      const uploadUrl = await signPdfUpload(notice.key!, size);
      return Response.json({ uploadUrl, key: notice.key, expiresInSeconds: 300 });
    } catch (error) {
      await notices.delete(notice.id);
      throw error;
    }
  } catch (error) {
    return routeErrorResponse(error, 'Could not prepare private upload.');
  }
}
