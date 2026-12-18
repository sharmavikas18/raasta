import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const directory = await mkdtemp(join(tmpdir(), 'raasta-engine-'));
const gatewaySecret = 'raasta-local-gateway-integration-test';
const jobSecret = 'raasta-local-job-worker-integration-test';
const port = process.env.RAASTA_TEST_PORT || '3188';
const origin = `http://127.0.0.1:${port}`;
const useBrevo = process.env.RAASTA_TEST_BREVO === 'true';
const mail = [];
const provider = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const payload = JSON.parse(body);
  if (useBrevo) {
    assert.equal(request.headers['api-key'], 'local-test-only');
    assert.equal(payload.sender.email, 'test@example.com');
  }
  mail.push(useBrevo ? {
    key: payload.headers?.idempotencyKey,
    body: { ...payload, to: (payload.messageVersions?.[0].to ?? payload.to).map(({ email }) => email), text: payload.textContent },
  } : { key: request.headers['idempotency-key'], body: payload });
  // First delivery for a candidate can be configured to return a transient error.
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ id: 'local-only-mail' }));
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');

let child;
let logs = '';
async function start() {
  child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', port], {
    env: {
      ...process.env,
      MOCK_AI: 'true',
      NEXT_TELEMETRY_DISABLED: '1',
      RAASTA_DATABASE_PATH: join(directory, 'app.sqlite'),
      RAASTA_ORIGIN: origin,
      RAASTA_GATEWAY_SECRET: gatewaySecret,
      RAASTA_JOB_SECRET: jobSecret,
      RAASTA_TEST_IDENTITIES: 'true',
      RAASTA_TEST_EMAIL_ENDPOINT: `http://127.0.0.1:${provider.address().port}/emails`,
      RESEND_API_KEY: 'local-test-only',
      BREVO_API_KEY: 'local-test-only',
      RAASTA_EMAIL_PROVIDER: useBrevo ? 'brevo' : 'resend',
      RAASTA_EMAIL_FROM: useBrevo ? 'test@example.com' : 'Raasta <test@example.com>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => { logs += data; });
  child.stderr.on('data', (data) => { logs += data; });
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) break;
    try {
      const result = await fetch(origin + '/api/journeys', { signal: AbortSignal.timeout(10_000) });
      if (result.status === 401) return;
      throw new Error(`Expected a protected API, received ${result.status}`);
    } catch (error) {
      if (error.message.startsWith('Expected')) throw error;
      await setTimeout(250);
    }
  }
  throw new Error(`Raasta did not start.\n${logs}`);
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
}

const owner = { 'x-raasta-gateway-secret': gatewaySecret, 'x-raasta-subject': 'owner', 'x-raasta-verified-email': 'owner@example.com' };
const other = { ...owner, 'x-raasta-subject': 'other', 'x-raasta-verified-email': 'other@example.com' };

async function api(path, { method = 'GET', body, headers = owner, expect = 200 } = {}) {
  const response = await fetch(origin + '/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expect, `${method} ${path} returned ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

const runJobs = () => api('/internal/jobs', { method: 'POST', headers: { Authorization: `Bearer ${jobSecret}` } });

try {
  await start();
  await api('/journeys', { headers: { 'x-user-id': 'system_admin' }, expect: 401 });
  await api('/profile', { method: 'PATCH', body: {}, headers: { ...owner, origin: 'https://other.example' }, expect: 403 });
  await api('/internal/jobs', { method: 'POST', expect: 401 });
  assert.deepEqual((await api('/journeys')).journeys, []);

  const { key } = await api('/documents/upload-url', {
    method: 'POST', body: { fileName: 'notice.pdf', contentType: 'application/pdf', size: 512 },
  });
  await api('/documents', { method: 'POST', body: { s3Key: key, draft: true }, headers: other, expect: 404 });

  const draft = await api('/documents', { method: 'POST', body: { s3Key: key, draft: true } });
  assert.equal(draft.extraction.deadline, '2026-10-15T18:29:00.000Z');
  assert.match(draft.extraction.deadlineSource.excerpt, /23:59 IST/);
  assert.equal(draft.journeyId, null);
  assert.equal((await api('/journeys')).journeys.length, 0);
  const doc = `/documents/${draft.id}`;
  await api(doc, { headers: other, expect: 404 });
  await api(doc, { method: 'PATCH', body: { deadline: '2026-12-30' }, expect: 400 });
  await api(doc, { method: 'PATCH', body: { deadline: '2027-02-30T18:00:00Z' }, expect: 400 });

  const nearDeadline = new Date(Date.now() + 3_600_000).toISOString();
  const farDeadline = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await api(doc, { method: 'PATCH', body: { title: 'Reviewed scholarship', deadline: nearDeadline } });
  const [confirmed, repeated] = await Promise.all(
    Array.from({ length: 2 }, () => api(doc, { method: 'POST', body: { confirmed: true } }))
  );
  assert.equal(confirmed.journeyId, repeated.journeyId);
  const journey = `/journeys/${confirmed.journeyId}`;
  assert.equal(confirmed.detail.journey.deadlineConfirmed, true);
  assert.equal(confirmed.detail.journey.deadline, nearDeadline);
  assert.equal((await api(journey)).notice.extraction.required_documents.length, draft.extraction.required_documents.length);
  await api(journey, { headers: other, expect: 403 });
  await api(journey, { method: 'DELETE', headers: other, expect: 403 });

  assert.equal((await runJobs()).sent, 0, 'Reminders require an opt-in');
  const { user } = await api('/profile', { method: 'PATCH', body: { notificationPreferences: { deadlineReminders: true } } });
  assert.equal(user.notificationPreferences.deadlineReminders, true);
  assert.equal(user.notificationPreferences.newInsights, false);
  await api(journey, { method: 'PATCH', body: { deadline: farDeadline, deadlineConfirmed: true } });
  assert.equal((await runJobs()).sent, 0, 'Moving the deadline suppresses its old reminder');
  await api(journey, { method: 'PATCH', body: { deadline: nearDeadline, deadlineConfirmed: true } });
  const workerRuns = await Promise.all([runJobs(), runJobs()]);
  assert.equal(workerRuns.reduce((count, run) => count + run.sent, 0), 1);
  assert.equal(mail.length, 1);
  assert.deepEqual(mail[0].body.to, ['owner@example.com']);
  assert(mail[0].key);

  await stop();
  await start();
  const persisted = await api(journey);
  assert.equal(persisted.journey.title, 'Reviewed scholarship');
  assert.equal((await api('/profile')).user.notificationPreferences.deadlineReminders, true);
  assert.equal((await runJobs()).sent, 0, 'Worker remembers successful delivery across restarts');
  assert.equal(mail.length, 1);

  await api(journey, { method: 'DELETE', expect: 204 });
  await api(doc, { expect: 404 });
  await api(journey, { expect: 404 });
  assert.equal((await runJobs()).sent, 0);
  const email = `reminder-${randomUUID()}@example.com`;
  const registered = await fetch(origin + '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ name: 'Email test account', email, password: `Local-${randomUUID()}` }),
  });
  assert.equal(registered.status, 200);
  const headers = { Cookie: registered.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; '), Origin: origin };
  const personal = await api('/journeys', {
    method: 'POST', headers, body: { intent: 'Send my application', deadline: nearDeadline, steps: ['Check form', 'Submit form'] },
  });
  const optedIn = await api('/profile', {
    method: 'PATCH', headers, body: { notificationPreferences: { deadlineReminders: true } },
  });
  assert.equal(optedIn.verificationPending, true);
  assert.equal((await runJobs()).sent, 0, 'Do not remind an unverified user.');
  const verification = mail.find(item => item.body.to[0] === email);
  assert.equal(verification?.body.subject, 'Verify your Raasta email');
  const verificationUrl = verification.body.text.match(/https?:\/\/[^\s]+/)[0];
  const verified = await fetch(verificationUrl, { redirect: 'manual', headers });
  assert.equal(verified.status, 302);
  assert.equal((await api('/profile', { headers })).user.verifiedEmail, email);
  assert.equal((await runJobs()).sent, 1);
  assert.equal((await runJobs()).sent, 0);
  assert.equal(mail.filter(item => item.body.to[0] === email).length, 2);
  await api(`/journeys/${personal.journeyId}`, { method: 'DELETE', headers, expect: 204 });
  console.log('Passed email verification and one reminder for a real Raasta account.');
  console.log('Passed gateway identity, notice review, concurrent confirmation, persistence, reminder rescheduling and deduplication, and deletion.');
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await stop();
  await new Promise((resolve) => provider.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
