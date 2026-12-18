import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LibsqlDialect } from '@libsql/kysely-libsql';
import { betterAuth } from 'better-auth';
import { getSessionCookie } from 'better-auth/cookies';
import { getMigrations } from 'better-auth/db/migration';
import { emailDeliveryConfig, sendVerificationLink } from '@/lib/api/email';
import { journeyStore } from '@/lib/domain/journeyStore';
import { DomainError } from '@/lib/domain/errors';

function makeAuth() {
  const hostedUrl = process.env.TURSO_DATABASE_URL;
  const hostedToken = process.env.TURSO_AUTH_TOKEN;
  if ((!hostedUrl || !hostedToken) && (process.env.VERCEL === '1' || hostedUrl || hostedToken)) {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Account storage is not configured.');
  }
  const secret = process.env.BETTER_AUTH_SECRET ||
    (process.env.NODE_ENV !== 'production' && !process.env.VERCEL ? 'raasta-local-development-only-29b2bf46' : '');
  if (secret.length < 32) throw new DomainError('SERVICE_UNAVAILABLE', 'Account sign-in is not configured.');

  const database = hostedUrl && hostedToken ? {
    type: 'sqlite' as const,
    dialect: new LibsqlDialect({ url: hostedUrl, authToken: hostedToken }),
  } : openLocalDatabase();

  const origin = process.env.BETTER_AUTH_URL || process.env.RAASTA_ORIGIN;
  const hosts = [origin ? new URL(origin).host : null, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL];
  if (!process.env.VERCEL) hosts.push('localhost:*', '127.0.0.1:*', 'localhost', '127.0.0.1');
  const delivery = emailDeliveryConfig();
  return betterAuth({
    appName: 'Raasta',
    secret,
    database,
    baseURL: { allowedHosts: hosts.filter((host): host is string => Boolean(host)), fallback: origin },
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128 },
    emailVerification: delivery ? {
      sendVerificationEmail: async ({ user, url }) => sendVerificationLink(delivery, user.email, url),
      afterEmailVerification: async user => journeyStore.ensureAccount(`account_${user.id}`, user.email, user.name),
    } : undefined,
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: { '/sign-up/email': { window: 60, max: 5 }, '/sign-in/email': { window: 60, max: 10 } },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: process.env.VERCEL ? ['x-vercel-forwarded-for'] : ['x-forwarded-for'] },
    },
  });
}

function openLocalDatabase() {
  const path = process.env.RAASTA_DATABASE_PATH || resolve('.raasta', 'raasta.sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(path);
  database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return database;
}

let initialized: Promise<ReturnType<typeof makeAuth>> | undefined;

export function getAuth() {
  initialized ??= (async () => {
    const auth = makeAuth();
    const migration = await getMigrations(auth.options);
    if (migration.toBeCreated.length || migration.toBeAdded.length) {
      try {
        await migration.runMigrations();
      } catch (error) {
        // A second serverless instance may have applied the same migration.
        const pending = await getMigrations(auth.options);
        if (pending.toBeCreated.length || pending.toBeAdded.length) throw error;
      }
    }
    return auth;
  })().catch((error) => {
    initialized = undefined;
    throw error;
  });
  return initialized;
}

export async function getRaastaSession(headers: Headers) {
  if (!getSessionCookie(headers)) return null;
  return (await getAuth()).api.getSession({ headers });
}
