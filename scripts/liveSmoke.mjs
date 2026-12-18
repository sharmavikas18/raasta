import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { RAASTA_SMOKE_URL, RAASTA_SMOKE_EMAIL, RAASTA_GATEWAY_SECRET, CRON_SECRET, RAASTA_JOB_SECRET } = process.env;
const jobSecret = CRON_SECRET || RAASTA_JOB_SECRET;
if (!RAASTA_SMOKE_URL || !RAASTA_SMOKE_EMAIL || !RAASTA_GATEWAY_SECRET || !jobSecret) {
  throw new Error('Supply the dedicated smoke deployment, authorized test inbox, gateway secret, and job secret.');
}
const origin = new URL(RAASTA_SMOKE_URL).origin;
if (!origin.startsWith('https://')) throw new Error('Use HTTPS for live smoke testing.');

const bypassSecret = process.env.RAASTA_SMOKE_VERCEL_BYPASS;
const bypass = bypassSecret ? { 'x-vercel-protection-bypass': bypassSecret } : {};
const testId = randomUUID();
const account = {
  'x-raasta-gateway-secret': RAASTA_GATEWAY_SECRET,
  'x-raasta-subject': `raasta-smoke-${testId}`,
  'x-raasta-verified-email': RAASTA_SMOKE_EMAIL,
};

async function api(path, method, body, headers = account) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { ...bypass, ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(200_000),
  });
  if (!response.ok) throw new Error(`${method} ${path} returned HTTP ${response.status}.`);
  return response.status === 204 ? null : response.json();
}

function makePdf(lines) {
  const literals = lines.map((line) => line.replace(/[\\()]/g, '\\$&'));
  const stream = `BT /F1 12 Tf 18 TL 55 740 Td ${literals.map((line) => `(${line}) Tj T*`).join('\n')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset.toString().padStart(10, '0') + ' 00000 n \n';
  });
  const xref = Buffer.byteLength(pdf);
  return Buffer.from(`${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

let documentId;
try {
  const deadline = new Date(Math.ceil((Date.now() + 2 * 3_600_000) / 60_000) * 60_000).toISOString();
  const label = `Raasta smoke scholarship ${testId.slice(0, 8)}`;
  const pdf = makePdf([
    label,
    `Application deadline: ${deadline} UTC.`,
    'Eligibility: enrolled university students.',
    'Required document: a current enrollment certificate.',
    'Step 1: Obtain the enrollment certificate.',
    'Step 2: Submit the application after obtaining the certificate.',
  ]);
  const upload = await api('/api/documents/upload-url', 'POST', {
    fileName: 'smoke-notice.pdf', size: pdf.length, contentType: 'application/pdf',
  });
  documentId = upload.key.split('/')[2].slice(0, 36);
  assert(upload.uploadUrl && upload.mode !== 'mock', 'The deployment returned a mock upload.');
  const put = await fetch(upload.uploadUrl, {
    method: 'PUT', body: pdf, headers: { 'Content-Type': 'application/pdf' },
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  assert(put.ok, `S3 PUT failed with HTTP ${put.status}.`);
  const result = await api('/api/documents', 'POST', { s3Key: upload.key, draft: true });
  assert.equal(result.extraction.deadline, deadline);
  assert(result.extraction.title.includes(testId.slice(0, 8)));
  assert(result.extraction.required_documents.some((item) => /enrollment certificate/i.test(item)));
  console.log('Real PDF stored in S3 and interpreted by Bedrock.');

  await api(`/api/documents/${documentId}`, 'POST', { confirmed: true });
  await api('/api/profile', 'PATCH', { notificationPreferences: { deadlineReminders: true } });
  const worker = { Authorization: `Bearer ${jobSecret}` };
  const first = await api('/api/internal/jobs', 'POST', undefined, worker);
  const repeat = await api('/api/internal/jobs', 'POST', undefined, worker);
  assert.equal(first.sent, 1, 'The isolated worker must send one reminder.');
  assert.equal(repeat.sent, 0, 'A repeated run must not send a second reminder.');
  console.log('The email provider accepted one reminder. Check the authorized inbox for delivery.');
} finally {
  if (documentId) {
    await api('/api/profile', 'PATCH', { notificationPreferences: { deadlineReminders: false } })
      .catch(() => console.error('Could not disable the smoke test account reminders.'));
    await api(`/api/documents/${documentId}`, 'DELETE')
      .catch(() => console.error('Could not remove the smoke test notice.'));
  }
}
