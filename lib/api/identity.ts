import { createHash, timingSafeEqual } from 'node:crypto';
import { getRaastaSession } from '@/lib/auth';
import { DomainError } from '@/lib/domain/errors';
import { journeyStore } from '@/lib/domain/journeyStore';

export const DEMO_USER_ID = 'usr_demo_antigravity_01';

export function demoEnabled(): boolean {
  return process.env.MOCK_AI !== 'false' && process.env.NODE_ENV !== 'production' &&
    process.env.RAASTA_TEST_IDENTITIES === 'true' && !process.env.RAASTA_GATEWAY_SECRET;
}

export function validSecret(actual: string | null, expected: string | undefined): boolean {
  if (!actual || !expected || expected.length < 32) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

/** The identity gateway authenticates the browser before forwarding these headers. */
export async function requireUser(request: Request): Promise<string> {
  if (!['GET', 'HEAD'].includes(request.method)) {
    const origin = request.headers.get('origin');
    const url = new URL(request.url);
    const host = request.headers.get('host') || url.host;
    const appOrigin = process.env.RAASTA_ORIGIN || `${url.protocol}//${host}`;
    if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== appOrigin)) {
      throw new DomainError('FORBIDDEN_OWNERSHIP_MISMATCH', 'Cross-origin writes are forbidden.');
    }
  }

  if (demoEnabled()) {
    return request.headers.get('x-user-id') || DEMO_USER_ID;
  }

  const session = await getRaastaSession(request.headers);
  if (session) {
    const { id, name, email, emailVerified } = session.user;
    const userId = `account_${id}`;
    await journeyStore.ensureAccount(userId, emailVerified ? email : null, name);
    return userId;
  }

  const subject = request.headers.get('x-raasta-subject');
  if (!subject || subject.length > 512 ||
    !validSecret(request.headers.get('x-raasta-gateway-secret'), process.env.RAASTA_GATEWAY_SECRET)) {
    throw new DomainError('AUTH_REQUIRED', 'Sign in to access Raasta.');
  }

  const userId = `usr_${createHash('sha256').update(subject).digest('hex')}`;
  const candidateEmail = request.headers.get('x-raasta-verified-email');
  const email = candidateEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail) && candidateEmail.length <= 254
    ? candidateEmail : null;
  await journeyStore.ensureAccount(userId, email);
  return userId;
}
