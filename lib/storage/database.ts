import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClient, type Client } from '@libsql/client/web';
import { DomainError } from '@/lib/domain/errors';

type Value = string | number | null;
type Row = Record<string, unknown>;
type Query = (sql: string, ...args: Value[]) => Promise<Row[]>;

const context = new AsyncLocalStorage<Query>();
let local: DatabaseSync | undefined;
let localQueue = Promise.resolve();
let hosted: Promise<Client> | undefined;

const schema = [
  `CREATE TABLE IF NOT EXISTS records (
    collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (collection, id)
  )`,
  `CREATE INDEX IF NOT EXISTS records_by_owner
    ON records (collection, json_extract(value, '$.userId'))`,
  `CREATE TABLE IF NOT EXISTS provider_usage (
    user_id TEXT NOT NULL, action TEXT NOT NULL, day INTEGER NOT NULL,
    count INTEGER NOT NULL, PRIMARY KEY (user_id, action, day)
  )`,
  `CREATE TABLE IF NOT EXISTS reminder_attempts (
    id TEXT PRIMARY KEY, payload TEXT NOT NULL, retry_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'pending'
  )`,
];

function usesHostedStorage(): boolean {
  if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) return true;
  if (process.env.VERCEL === '1' || process.env.TURSO_DATABASE_URL || process.env.TURSO_AUTH_TOKEN) {
    throw new DomainError('SERVICE_UNAVAILABLE', 'Raasta storage is not configured.');
  }
  return false;
}

function hostedDatabase(): Promise<Client> {
  if (!hosted) {
    const db = createClient({
      url: process.env.TURSO_DATABASE_URL!,
      authToken: process.env.TURSO_AUTH_TOKEN!,
    });
    hosted = db.batch(schema, 'write').then(() => db).catch((error) => {
      db.close();
      hosted = undefined;
      throw error;
    });
  }
  return hosted;
}

function localDatabase(): DatabaseSync {
  if (local) return local;
  const path = process.env.RAASTA_DATABASE_PATH || resolve('.raasta', 'raasta.sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  for (const statement of schema) db.exec(statement);
  local = db;
  return db;
}

async function withLocalLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = localQueue;
  let release!: () => void;
  localQueue = new Promise((resolve) => { release = resolve; });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

function localQuery(db: DatabaseSync): Query {
  return async (sql, ...args) => {
    const statement = db.prepare(sql);
    if (statement.columns().length) return statement.all(...args);
    statement.run(...args);
    return [];
  };
}

export async function query(sql: string, ...args: Value[]): Promise<Row[]> {
  const scoped = context.getStore();
  if (scoped) return scoped(sql, ...args);
  if (usesHostedStorage()) {
    const db = await hostedDatabase();
    return (await db.execute({ sql, args })).rows;
  }
  return withLocalLock(() => localQuery(localDatabase())(sql, ...args));
}

/** A request-scoped transaction shares its connection with nested store calls. */
export async function transaction<T>(work: () => Promise<T>, write = true): Promise<T> {
  if (context.getStore()) return work();
  if (usesHostedStorage()) {
    const db = await hostedDatabase();
    const tx = await db.transaction(write ? 'write' : 'read');
    try {
      const result = await context.run(async (sql, ...args) => (await tx.execute({ sql, args })).rows, work);
      await tx.commit();
      return result;
    } finally {
      tx.close();
    }
  }

  return withLocalLock(async () => {
    const db = localDatabase();
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = await context.run(localQuery(db), work);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

export class Collection<T> {
  constructor(private readonly name: string) {}

  async get(id: string): Promise<T | undefined> {
    const [row] = await query('SELECT value FROM records WHERE collection = ? AND id = ?', this.name, id);
    return row ? JSON.parse(String(row.value)) as T : undefined;
  }

  async set(id: string, item: T): Promise<void> {
    await query(`
      INSERT INTO records (collection, id, value) VALUES (?, ?, ?)
      ON CONFLICT(collection, id) DO UPDATE SET value = excluded.value
    `, this.name, id, JSON.stringify(item));
  }

  async delete(id: string): Promise<void> {
    await query('DELETE FROM records WHERE collection = ? AND id = ?', this.name, id);
  }

  async values(): Promise<T[]> {
    const rows = await query('SELECT value FROM records WHERE collection = ?', this.name);
    return rows.map((row) => JSON.parse(String(row.value)) as T);
  }

  async byOwner(userId: string): Promise<T[]> {
    const rows = await query(`
      SELECT value FROM records WHERE collection = ? AND json_extract(value, '$.userId') = ?
    `, this.name, userId);
    return rows.map((row) => JSON.parse(String(row.value)) as T);
  }
}
