import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { DomainError } from '@/lib/domain/errors';
import { MAX_PDF_BYTES } from '@/lib/domain/documents';

function storage() {
  const bucket = process.env.RAASTA_DOCUMENTS_BUCKET;
  if (!bucket) throw new DomainError('SERVICE_UNAVAILABLE', 'Private PDF storage is unavailable.');
  return { bucket, client: new S3Client({ region: process.env.AWS_REGION || 'ap-south-1' }) };
}

export async function signPdfUpload(key: string, size: number): Promise<string> {
  const { bucket, client } = storage();
  return getSignedUrl(client, new PutObjectCommand({
    Bucket: bucket, Key: key, ContentType: 'application/pdf', ContentLength: size,
    ServerSideEncryption: 'AES256',
  }), { expiresIn: 300, signableHeaders: new Set(['content-length', 'content-type']) });
}

async function inspectPdf(key: string, size: number): Promise<string> {
  const { bucket, client } = storage();
  const options = { abortSignal: AbortSignal.timeout(15_000) };
  const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), options);
  if (!head.ETag || head.ContentLength !== size || size > MAX_PDF_BYTES || head.ContentType !== 'application/pdf') {
    throw new DomainError('INVALID_UPDATE', 'The upload does not match the selected PDF.');
  }
  const object = await client.send(new GetObjectCommand({
    Bucket: bucket, Key: key, Range: 'bytes=0-4', IfMatch: head.ETag,
  }), options);
  const bytes = await object.Body?.transformToByteArray();
  if (!bytes || Buffer.from(bytes).toString('ascii') !== '%PDF-') {
    throw new DomainError('INVALID_UPDATE', 'The uploaded file is not a PDF.');
  }
  return head.ETag;
}

/** Bedrock reads only the snapshot, which never has a browser upload URL. */
export async function snapshotPdf(key: string, size: number): Promise<string> {
  const tag = await inspectPdf(key, size);
  const { bucket, client } = storage();
  const snapshot = `${key}.analysis.pdf`;
  const source = `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  await client.send(new CopyObjectCommand({
    Bucket: bucket, Key: snapshot, CopySource: source, CopySourceIfMatch: tag,
    ServerSideEncryption: 'AES256',
  }), { abortSignal: AbortSignal.timeout(15_000) });
  return snapshot;
}

export async function readPrivatePdf(key: string): Promise<Uint8Array> {
  const { bucket, client } = storage();
  const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
    abortSignal: AbortSignal.timeout(15_000),
  });
  if (!Body || !ContentLength || ContentLength > MAX_PDF_BYTES) {
    throw new DomainError('INVALID_UPDATE', 'The private PDF is missing or too large.');
  }
  return Body.transformToByteArray();
}

export async function deletePdf(key: string): Promise<void> {
  const { bucket, client } = storage();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
    abortSignal: AbortSignal.timeout(15_000),
  });
}
