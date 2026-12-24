import { env } from 'cloudflare:workers';

export type Param = string | number | null;

export const sql = (text: string, params: Param[] = []): D1PreparedStatement => env.DB.prepare(text).bind(...params);

export async function q<T>(text: string, params: Param[] = []): Promise<T[]> {
  return (await sql(text, params).all<T>()).results;
}

/** Runs one change and returns how many rows it touched. */
export async function run(text: string, params: Param[] = []): Promise<number> {
  return (await sql(text, params).run()).meta.changes;
}

/**
 * Runs the statements in order as one transaction: everything they change is saved, or nothing is.
 * D1 cannot pause a transaction to run code, so every statement has to be ready before the first one runs.
 */
export async function batch<T extends unknown[] = unknown[]>(statements: D1PreparedStatement[]): Promise<{ [K in keyof T]: T[K][] }> {
  return (await env.DB.batch(statements)).map((result) => result.results) as { [K in keyof T]: T[K][] };
}

/** Whether a unique rule refused the change. Give the columns, as in 'bookings.child_id', to ask about one rule. */
export function isDuplicate(error: unknown, columns = ''): boolean {
  return error instanceof Error && error.message.includes(`UNIQUE constraint failed: ${columns}`);
}

/** Whether the change points at something that does not exist, or removes something still in use. */
export function isBrokenReference(error: unknown): boolean {
  return error instanceof Error && error.message.includes('FOREIGN KEY constraint failed');
}
