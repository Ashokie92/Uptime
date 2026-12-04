import { Pool, type PoolClient } from 'pg';

const cache = globalThis as typeof globalThis & { monitorPool?: Pool };

export function database() {
  if (!cache.monitorPool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    cache.monitorPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 14,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
      application_name: 'uptime-desk',
    });
    cache.monitorPool.on('error', (error) => log('database_connection_error', { code: errorCode(error) }));
  }
  return cache.monitorPool;
}

export async function transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await database().connect();
  try {
    await client.query('BEGIN');
    const value = await run(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function errorCode(error: unknown) {
  return (error as { code?: string })?.code ?? 'unexpected';
}

export function log(event: string, details: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...details }));
}
