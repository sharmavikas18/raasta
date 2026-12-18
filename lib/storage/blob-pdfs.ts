import { del, get, issueSignedToken, presignUrl } from '@vercel/blob';
import { DomainError } from '@/lib/domain/errors';

export const blobPdfAvailable = Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);

export async function signBlobPdfUpload(pathname: string, size: number, validUntil: number): Promise<string> {
  const limits = { allowedContentTypes: ['application/pdf'], maximumSizeInBytes: size, validUntil };
  const token = await issueSignedToken({ pathname, operations: ['put'], ...limits });
  const result = await presignUrl(token, { pathname, operation: 'put', access: 'private', ...limits });
  return result.presignedUrl;
}

export async function readBlobPdf(pathname: string, size: number): Promise<Uint8Array> {
  const result = await get(pathname, { access: 'private', useCache: false, abortSignal: AbortSignal.timeout(15_000) });
  if (!result || result.statusCode !== 200 || result.blob.size !== size || result.blob.contentType !== 'application/pdf') {
    await result?.stream?.cancel();
    throw new DomainError('INVALID_UPDATE', 'The upload does not match the selected PDF.');
  }
  const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
  if (bytes.length !== size || Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-') {
    throw new DomainError('INVALID_UPDATE', 'The uploaded file is not a PDF.');
  }
  return bytes;
}

export async function deleteBlobPdf(pathname: string): Promise<void> {
  await del(pathname, { abortSignal: AbortSignal.timeout(15_000) });
}
