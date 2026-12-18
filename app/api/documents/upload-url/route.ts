import { takeProviderSlot } from '@/lib/api/provider-limit';
import { routeErrorResponse } from '@/lib/api/routeError';
import { requireUser } from '@/lib/api/identity';
import { MAX_PDF_BYTES, notices, reserveNotice } from '@/lib/domain/documents';
import { blobPdfAvailable, signBlobPdfUpload } from '@/lib/storage/blob-pdfs';
import { signPdfUpload } from '@/lib/storage/pdfs';

export async function POST(request: Request) {
  try {
    const userId = await requireUser(request);
    const { fileName, contentType, size } = await request.json() ?? {};
    if (typeof fileName !== 'string' || fileName.length > 180 || !/\.pdf$/i.test(fileName) ||
      (contentType && contentType !== 'application/pdf')) {
      return Response.json({ error: 'Only PDF notices can be uploaded.' }, { status: 400 });
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PDF_BYTES) {
      return Response.json({ error: 'PDF must be smaller than 10 MB.' }, { status: 400 });
    }

    const storage = blobPdfAvailable ? 'blob'
      : process.env.MOCK_AI === 'false' && process.env.RAASTA_DOCUMENTS_BUCKET ? 's3' : undefined;
    if (!storage && (userId.startsWith('account_') || process.env.MOCK_AI === 'false')) {
      return Response.json({ error: 'Private PDF storage is unavailable.' }, { status: 503 });
    }
    if (storage && !await takeProviderSlot(userId, 'pdf-upload')) {
      return Response.json({ error: 'You have reached your daily PDF upload limit.' }, { status: 429 });
    }
    const notice = await reserveNotice(userId, fileName, size, storage);
    if (!storage) return Response.json({ uploadUrl: null, key: notice.key, mode: 'mock', expiresInSeconds: 0 });
    try {
      const uploadUrl = storage === 'blob'
        ? await signBlobPdfUpload(notice.key!, size, notice.uploadExpiresAt)
        : await signPdfUpload(notice.key!, size);
      return Response.json({ uploadUrl, key: notice.key, expiresInSeconds: 300 });
    } catch (error) {
      await notices.delete(notice.id);
      throw error;
    }
  } catch (error) {
    return routeErrorResponse(error, 'Could not prepare private upload.');
  }
}
