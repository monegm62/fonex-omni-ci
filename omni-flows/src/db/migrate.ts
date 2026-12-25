import { pathToFileURL } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import { createDb } from './client.js';
import * as initMigration from './migrations/20261221000001_init_omni_flows.js';
import * as runStateMigration from './migrations/20261222000001_run_state.js';
import * as releasesMigration from './migrations/20261222000002_releases.js';
import * as observeMigration from './migrations/20261222000009_observe.js';
import type { Database } from './schema.js';

const MIGRATIONS: Record<string, Migration> = {
  '20261221000001_init_omni_flows': initMigration,
  '20261222000001_run_state': runStateMigration,
  '20261222000002_releases': releasesMigration,
  '20261222000009_observe': observeMigration,
};

const staticProvider: MigrationProvider = {
  async getMigrations() {
    return MIGRATIONS;
  },
};

function createMigrator(db: Kysely<Database>): Migrator {
  return new Migrator({
    db,
    provider: staticProvider,
    migrationTableSchema: 'omni_flows',
    migrationTableName: 'kysely_migration',
    migrationLockTableName: 'kysely_migration_lock',
  });
}

export async function migrateToLatest(db: Kysely<Database>): Promise<void> {
  await sql`CREATE SCHEMA IF NOT EXISTS omni_flows`.execute(db);
  const migrator = createMigrator(db);
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw error;
  }
  for (const result of results ?? []) {
    if (result.status === 'Error') {
      throw new Error(`Migration failed: ${result.migrationName}`);
    }
  }
}

export async function migrateDownAll(db: Kysely<Database>): Promise<void> {
  const migrator = createMigrator(db);
  // Revert step by step until no applied migrations remain
  for (;;) {
    const { error, results } = await migrator.migrateDown();
    if (error) {
      throw error;
    }
    if (!results || results.length === 0) {
      break;
    }
    for (const result of results) {
      if (result.status === 'Error') {
        throw new Error(`Rollback failed: ${result.migrationName}`);
      }
    }
  }
}

async function runCli(): Promise<void> {
  const direction = process.argv[2] ?? 'up';
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }
  const handle = createDb(databaseUrl);
  try {
    if (direction === 'up') {
      await migrateToLatest(handle.db);
      console.log('omni_flows migrations: up complete');
    } else if (direction === 'down') {
      await migrateDownAll(handle.db);
      console.log('omni_flows migrations: down complete');
    } else {
      throw new Error(`Unknown migration command: ${direction}`);
    }
  } finally {
    await handle.close();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  runCli().catch((err) => {
    console.error('Migration error:', err);
    process.exit(1);
  });
}
