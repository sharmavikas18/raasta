import { setTimeout } from 'node:timers/promises';

const secret = process.env.RAASTA_JOB_SECRET;
const upstream = process.env.RAASTA_INTERNAL_URL || 'http://127.0.0.1:3000';

if (!secret || secret.length < 32) throw new Error('Set RAASTA_JOB_SECRET to at least 32 characters.');

const delay = new AbortController();
process.on('SIGINT', () => delay.abort());
process.on('SIGTERM', () => delay.abort());

while (!delay.signal.aborted) {
  try {
    const response = await fetch(new URL('/api/internal/jobs', upstream), {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) throw new Error(`Job endpoint returned HTTP ${response.status}`);
    console.log(JSON.stringify({ event: 'background_jobs_finished', ...await response.json() }));
  } catch {
    console.error(JSON.stringify({ event: 'background_jobs_request_failed' }));
  }
  if (!delay.signal.aborted) {
    await setTimeout(60_000, undefined, { signal: delay.signal }).catch((error) => {
      if (error.name !== 'AbortError') throw error;
    });
  }
}
