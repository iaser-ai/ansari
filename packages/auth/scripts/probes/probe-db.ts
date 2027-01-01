/**
 * Shared setup for the operator-run probes (specs 329 and 483) against a throwaway local
 * Postgres: the URL guard, a fresh auth schema from the journal, and
 * the env createAuth() needs. Never pointed at a real database.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { resetEnvCache } from '../../src/index';
import { setAuthEnv } from '../../tests/helpers/auth-db';

const DRIZZLE_DIR = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/**
 * The probe's URL argument (the first, unless `position` says otherwise), refused unless it names 127.0.0.1 or localhost.
 * The URL is an argument, never read from the environment, so an inherited
 * variable can never point a probe at a real database.
 */
export function localUrlFromArgs(usage: string, position = 1): { url: string; host: string } {
  const url = process.argv[1 + position];
  if (!url) {
    console.error(`Usage: ${usage} <postgres URL of a throwaway local container>`);
    process.exit(2);
  }
  const host = new URL(url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.error(`Refusing to run against ${host}: this probe drops the auth schema. Local containers only.`);
    process.exit(2);
  }
  return { url, host };
}

export async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

export async function serverVersion(url: string): Promise<string> {
  const server = await connect(url);
  try {
    const { rows } = await server.query<{ server_version: string }>('SHOW server_version');
    return rows[0]!.server_version;
  } finally {
    await server.end();
  }
}

/** The journal's migrations, in order. */
function journalTags(): string[] {
  const journal = JSON.parse(readFileSync(`${DRIZZLE_DIR}meta/_journal.json`, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  return [...journal.entries].sort((a, b) => a.idx - b.idx).map(({ tag }) => tag);
}

async function applyWith(client: Client, tag: string): Promise<void> {
  const text = readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8');
  for (const stmt of text.split('--> statement-breakpoint')) if (stmt.trim()) await client.query(stmt);
}

/** Applies one migration of the journal to a database that has those before it. */
export async function applyMigration(url: string, tag: string): Promise<void> {
  const client = await connect(url);
  try {
    await applyWith(client, tag);
  } finally {
    await client.end();
  }
}

/** Drop the auth schema and rebuild it from the journal, in order, stopping after `through` when it is given. */
export async function resetSchema(url: string, through?: string): Promise<void> {
  const tags = journalTags();
  const end = through === undefined ? tags.length : tags.indexOf(through) + 1;
  if (end === 0) throw new Error(`migration ${through} is not in the auth journal`);
  const client = await connect(url);
  try {
    await client.query('DROP SCHEMA IF EXISTS auth CASCADE');
    for (const tag of tags.slice(0, end)) await applyWith(client, tag);
  } finally {
    await client.end();
  }
}

/**
 * The tests' own env (`setAuthEnv`, the adjudicated placeholders in
 * .gitleaks.toml), with only the database URL pointed at the probe's container.
 * Never invent new placeholder secrets here: each one is a gitleaks finding.
 */
export function setProbeEnv(url: string): void {
  setAuthEnv('http://localhost:3100');
  process.env.DATABASE_URL = url;
  resetEnvCache();
}
