import { createHash } from 'node:crypto';
import { query, transaction } from '@/lib/storage/database';
import { deletePdf } from '@/lib/storage/pdfs';
import { notices } from './documents';
import { DomainError } from './errors';
import type { Journey, User } from '@/types/domain';

const DAY_MS = 86_400_000;
const CLAIM_MS = 60_000;

interface Candidate {
  id: string;
  title: string;
  deadline: string;
  email: string;
}

interface Email {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

type Config = { apiKey: string; from: string; origin: string; endpoint: string };

function config(): Config | null {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RAASTA_EMAIL_FROM;
  const origin = process.env.RAASTA_ORIGIN;
  if (!apiKey && !from) return null;
  if (!apiKey || !from || !origin) {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Email reminders are not fully configured.');
  }
  return {
    apiKey, from, origin,
    endpoint: process.env.NODE_ENV !== 'production' && process.env.RAASTA_TEST_IDENTITIES === 'true' && process.env.RAASTA_TEST_EMAIL_ENDPOINT
      ? process.env.RAASTA_TEST_EMAIL_ENDPOINT
      : 'https://api.resend.com/emails',
  };
}

async function eligible(now: number, journeyId: string | null = null): Promise<Candidate[]> {
  const rows = await query(`
    SELECT j.value AS journey, u.value AS account
    FROM records j JOIN records u ON u.collection = 'users'
      AND u.id = json_extract(j.value, '$.userId')
    WHERE j.collection = 'journeys'
      AND (? IS NULL OR j.id = ?)
      AND json_extract(j.value, '$.status') = 'ACTIVE'
      AND json_extract(j.value, '$.deadlineConfirmed') = 1
      AND json_extract(j.value, '$.deadline') > ?
      AND json_extract(j.value, '$.deadline') <= ?
      AND json_extract(u.value, '$.notificationPreferences.deadlineReminders') = 1
      AND json_extract(u.value, '$.verifiedEmail') IS NOT NULL
    ORDER BY json_extract(j.value, '$.deadline')
  `, journeyId, journeyId, new Date(now).toISOString(), new Date(now + DAY_MS).toISOString());
  return rows.map((row) => {
    const journey: Journey = JSON.parse(String(row.journey));
    const user: User = JSON.parse(String(row.account));
    return { id: journey.id, title: journey.title, deadline: journey.deadline!, email: user.verifiedEmail! };
  });
}

function claim(candidate: Candidate, settings: Config, now: number) {
  const id = createHash('sha256').update(JSON.stringify([candidate.id, candidate.deadline])).digest('hex');
  return transaction(async () => {
    // A new deadline, completed journey or opt-out may have arrived after the scan.
    const [current] = await eligible(now, candidate.id);
    if (!current || current.deadline !== candidate.deadline) return null;

    const [row] = await query('SELECT payload, attempts, retry_at, state FROM reminder_attempts WHERE id = ?', id);
    if (row) {
      const email = JSON.parse(String(row.payload)) as Email;
      if (row.state !== 'pending' || Number(row.retry_at) > now) return null;
      if (email.to[0] !== current.email) {
        // An earlier send could have been accepted. Keep its original idempotency key
        // and stop retrying to the former address.
        await query("UPDATE reminder_attempts SET state = 'cancelled', payload = '{}' WHERE id = ?", id);
        return null;
      }
      await query('UPDATE reminder_attempts SET retry_at = ?, attempts = attempts + 1 WHERE id = ?', now + CLAIM_MS, id);
      return { id, payload: String(row.payload), attempt: Number(row.attempts) + 1 };
    }

    const email: Email = {
      from: settings.from,
      to: [current.email],
      subject: `Raasta deadline reminder: ${current.title.replace(/[\r\n]/g, ' ').slice(0, 150)}`,
      text: `${current.title} is due within 24 hours.\n\nConfirmed deadline: ${current.deadline} (UTC).\n\nOpen your plan: ${new URL(`/journeys/${current.id}`, settings.origin)}`,
    };
    const payload = JSON.stringify(email);
    await query('INSERT INTO reminder_attempts (id, payload, retry_at) VALUES (?, ?, ?)', id, payload, now + CLAIM_MS);
    return { id, payload, attempt: 1 };
  });
}

export async function runReminderJobs() {
  const settings = config();
  const stopAt = Date.now() + 240_000;
  const results = { sent: 0, deferred: 0, failed: 0, purged: 0, purgeFailed: 0 };
  if (settings) {
    let processed = 0;
    for (const candidate of await eligible(Date.now())) {
      if (processed >= 20 || Date.now() + 10_000 > stopAt) break;
      const job = await claim(candidate, settings, Date.now());
      if (!job) continue;
      processed += 1;
      try {
        const response = await fetch(settings.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${settings.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': job.id,
          },
          body: job.payload,
          signal: AbortSignal.timeout(8_000),
        });
        await response.body?.cancel();
        if (response.ok) {
          await query("UPDATE reminder_attempts SET state = 'sent', payload = '{}' WHERE id = ?", job.id);
          results.sent += 1;
          continue;
        }
        if (response.status < 500 && ![408, 409, 429].includes(response.status)) {
          await query("UPDATE reminder_attempts SET state = 'failed', payload = '{}' WHERE id = ?", job.id);
          console.warn(JSON.stringify({ event: 'reminder_delivery_rejected', status: response.status, jobId: job.id }));
          results.failed += 1;
          continue;
        }
      } catch {
        // Retry uncertain delivery with the exact same payload and idempotency key.
      }
      const delay = Math.min(3_600_000, 60_000 * 2 ** Math.min(job.attempt, 6));
      await query("UPDATE reminder_attempts SET retry_at = ? WHERE id = ? AND state = 'pending'", Date.now() + delay, job.id);
      console.warn(JSON.stringify({ event: 'reminder_delivery_deferred', jobId: job.id, attempt: job.attempt }));
      results.deferred += 1;
    }
  }

  const now = Date.now();
  const expired = (await notices.values()).filter((notice) => notice.key && notice.uploadExpiresAt <= now &&
    (notice.removedAt || (!notice.extraction && (notice.leaseUntil ?? 0) <= now && notice.createdAt < now - DAY_MS)));
  for (const notice of expired.slice(0, 20)) {
    if (Date.now() + 30_000 > stopAt) break;
    try {
      if (notice.uploadedToS3) {
        await deletePdf(notice.key!);
        await deletePdf(`${notice.key}.analysis.pdf`);
      }
      await notices.delete(notice.id);
      results.purged += 1;
    } catch {
      results.purgeFailed += 1;
      console.warn(JSON.stringify({ event: 'notice_purge_failed', noticeId: notice.id }));
    }
  }

  await query(`
    UPDATE reminder_attempts SET state = 'expired', payload = '{}'
    WHERE state = 'pending' AND retry_at < ?
  `, now - DAY_MS);
  return results;
}
