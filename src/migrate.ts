import { readFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { transaction } from './db';

export async function migrate(folder = resolve('migrations')) {
  const files = (await readdir(folder)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
  if (!files.length) throw new Error('No migration files found');
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(6315902)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await db.query<{version:string}>('SELECT version FROM schema_migrations')).rows.map(({version}) => version));
    for (const file of files) {
      if (applied.has(file)) continue;
      await db.query(await readFile(join(folder,file),'utf8'));
      await db.query('INSERT INTO schema_migrations (version) VALUES ($1)',[file]);
    }
  });
}
