import { takeProviderSlot } from '@/lib/api/provider-limit';
import { extractDocumentRequirements, extractPdfBytes, extractPdfFromS3, IS_MOCK_AI } from '@/lib/api/bedrock';
import { requireUser } from '@/lib/api/identity';
import { routeErrorResponse } from '@/lib/api/routeError';
import {
  finishAnalysis, getNoticeByKey, noticeResponse, notices, publishNotice, reserveNotice, startAnalysis,
} from '@/lib/domain/documents';
import { isDomainError } from '@/lib/domain/errors';
import { readBlobPdf } from '@/lib/storage/blob-pdfs';
import { snapshotPdf } from '@/lib/storage/pdfs';

export const maxDuration = 180;

export async function GET(request: Request) {
  try {
    const userId = await requireUser(request);
    return Response.json({
      documents: (await notices.byOwner(userId)).filter((notice) => !notice.removedAt && notice.extraction).map(noticeResponse),
    });
  } catch (error) {
    return routeErrorResponse(error, 'Could not load notices.');
  }
}

export async function POST(request: Request) {
  try {
    const userId = await requireUser(request);
    if (IS_MOCK_AI && userId.startsWith('account_')) {
      return Response.json({ error: 'Document analysis is unavailable. You can build a journey from your own steps.' }, { status: 503 });
    }
    const { documentText, fileName, s3Key, draft } = await request.json() ?? {};
    if (s3Key !== undefined && (typeof s3Key !== 'string' || s3Key.length > 400)) {
      return Response.json({ error: 'Invalid document location.' }, { status: 400 });
    }
    if (!s3Key && (typeof documentText !== 'string' || !documentText.trim() || documentText.length > 75_000)) {
      return Response.json({ error: 'Enter between 1 and 75,000 characters of notice text.' }, { status: 400 });
    }

    let notice = s3Key
      ? await getNoticeByKey(s3Key, userId)
      : await reserveNotice(userId, typeof fileName === 'string' ? fileName.trim().slice(0, 180) || 'Notice' : 'Notice', null);

    if (!notice.extraction) {
      if (!IS_MOCK_AI && !await takeProviderSlot(userId, 'ai')) {
        return Response.json({ error: 'You have reached your daily AI planning limit.' }, { status: 429 });
      }
      const lease = await startAnalysis(notice.id, userId);
      try {
        const key = notice.uploadedToS3 ? await snapshotPdf(notice.key!, notice.size!) : notice.key;
        const extraction = notice.uploadedToBlob
          ? await extractPdfBytes(await readBlobPdf(notice.key!, notice.size!), notice.fileName)
          : key
            ? await extractPdfFromS3(key, notice.fileName)
            : await extractDocumentRequirements(documentText, notice.fileName);
        if (!extraction) throw new Error('No usable requirements were returned.');
        if (!notice.key && extraction.deadlineSource) {
          const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
          if (!normalize(documentText).includes(normalize(extraction.deadlineSource.excerpt))) {
            extraction.deadlineSource = undefined;
          }
        }
        notice = await finishAnalysis(notice.id, userId, lease, extraction);
      } catch (error) {
        if (!notice.key) await notices.delete(notice.id);
        else {
          try {
            await finishAnalysis(notice.id, userId, lease);
          } catch (releaseError) {
            if (!isDomainError(releaseError)) throw releaseError;
          }
        }
        if (isDomainError(error)) throw error;
        console.warn(JSON.stringify({ event: 'notice_analysis_failed', noticeId: notice.id, fromPdf: Boolean(notice.key) }));
        return Response.json({
          error: 'Raasta could not read this notice. Try again or paste the relevant text.',
        }, { status: 422 });
      }
    }

    if (draft === true) return Response.json({ success: true, ...noticeResponse(notice) });
    // Preserve the current browser's one-click flow. Extracted dates remain
    // unconfirmed for server reminders until the owner explicitly confirms them.
    const detail = await publishNotice(notice.id, userId, false);
    return Response.json({ success: true, ...noticeResponse(notice), journeyId: detail.journey.id, detail });
  } catch (error) {
    return routeErrorResponse(error, 'Document extraction failed.');
  }
}
