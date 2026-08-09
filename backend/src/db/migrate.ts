import { readdir, readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import { pool } from './pool.js';
import { logger } from '../utils/logger.js';

/**
 * Minimal, dependency-free SQL migration runner.
 *
 * Migration files live in src/db/migrations/ and are named:
 *   0001_description.up.sql
 *   0001_description.down.sql
 *
 * Applied migrations are tracked in the `schema_migrations` table. Running
 * `npm run migrate` applies all pending `.up.sql` files in filename order.
 * Running `npm run migrate:down` rolls back the single most recently
 * applied migration using its `.down.sql` file.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function ensureMigrationsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

async function getAppliedMigrations(): Promise<Set<string>> {
  const result = await pool.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY id');
  return new Set(result.rows.map((r) => r.name));
}

async function listMigrationFiles(): Promise<string[]> {
  const files = await readdir(MIGRATIONS_DIR);
  return files.filter((f) => f.endsWith('.up.sql')).sort();
}

async function up() {
  await ensureMigrationsTable();
  const applied = await getAppliedMigrations();
  const files = await listMigrationFiles();

  let appliedCount = 0;
  for (const file of files) {
    const name = file.replace(/\.up\.sql$/, '');
    if (applied.has(name)) continue;

    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf-8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
      logger.info({ migration: name }, 'Applied migration');
      appliedCount += 1;
    } catch (err) {
      await client.query('ROLLBACK');
      logger.error({ err, migration: name }, 'Migration failed — rolled back');
      throw err;
    } finally {
      client.release();
    }
  }

  if (appliedCount === 0) {
    logger.info('No pending migrations. Database is up to date.');
  } else {
    logger.info({ appliedCount }, 'Migrations complete');
  }
}

async function down() {
  await ensureMigrationsTable();
  const result = await pool.query<{ name: string }>(
    'SELECT name FROM schema_migrations ORDER BY id DESC LIMIT 1'
  );
  if (result.rows.length === 0) {
    logger.info('No migrations to roll back.');
    return;
  }
  const name = result.rows[0].name;
  const downFile = path.join(MIGRATIONS_DIR, `${name}.down.sql`);
  const sql = await readFile(downFile, 'utf-8');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('DELETE FROM schema_migrations WHERE name = $1', [name]);
    await client.query('COMMIT');
    logger.info({ migration: name }, 'Rolled back migration');
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error({ err, migration: name }, 'Rollback failed');
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const direction = process.argv[2] === 'down' ? 'down' : 'up';
  if (direction === 'down') {
    await down();
  } else {
    await up();
  }
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'Migration runner failed');
  process.exitCode = 1;
});
