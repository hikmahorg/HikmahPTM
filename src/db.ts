import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import mysql, { type PoolConnection, type ResultSetHeader } from 'mysql2/promise';

export const pool = mysql.createPool({
  uri: Bun.env.MYSQL_URL || 'mysql://root@127.0.0.1:3306/consultations',
  timezone: 'Z',
  connectionLimit: 8,
  // Newer mysql2 versions refuse MySQL 8's password exchange without this when the server has not
  // cached the password yet. On Railway the database is only reachable on the private network.
  allowPublicKeyRetrieval: true,
} as mysql.PoolOptions);

export type Param = string | number | null;
type Runner = Pick<PoolConnection, 'query'>;

export async function q<T>(sql: string, params: Param[] = [], on: Runner = pool): Promise<T[]> {
  const [rows] = await on.query(sql, params);
  return rows as T[];
}

export async function run(sql: string, params: Param[] = [], on: Runner = pool): Promise<ResultSetHeader> {
  const [result] = await on.query(sql, params);
  return result as ResultSetHeader;
}

/** Runs the work in one transaction: everything it changes is saved, or nothing is. */
export async function transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      // MySQL cancels one of two transactions that wait on each other, and expects it to be tried again.
      if (errorCode(error) === 'ER_LOCK_DEADLOCK' && attempt < 5) continue;
      throw error;
    } finally {
      connection.release();
    }
  }
}

export function errorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? '';
}

/** Applies any migrations/*.sql files that have not run yet, in name order. */
export async function migrate(): Promise<void> {
  await run(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(120) PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)',
  );
  const done = new Set((await q<{ name: string }>('SELECT name FROM schema_migrations')).map((row) => row.name));
  const directory = join(import.meta.dir, '..', 'migrations');
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(directory, file), 'utf8').replace(/^\s*--.*$/gm, '');
    for (const statement of sql.split(/;\s*(?:\n|$)/).map((part) => part.trim()).filter(Boolean)) await run(statement);
    await run('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    console.log(`Applied migration ${file}`);
  }
}
