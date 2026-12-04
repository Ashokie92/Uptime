import { database, errorCode, log } from '../src/db';
import { migrate } from '../src/migrate';

migrate().then(() => log('migrations_complete')).catch((error) => {
  log('migration_error', { code: errorCode(error) });
  process.exitCode = 1;
}).finally(async () => { if (process.env.DATABASE_URL) await database().end(); });
