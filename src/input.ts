import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** An error whose message is safe and useful to show to the person using the site. */
export class UserError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
  ) {
    super(message);
  }
}

export const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/i;

export type Body = Record<string, unknown>;

export function text(value: unknown, label: string, max: number, required = true): string {
  const result = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (required && !result) throw new UserError(400, `Please enter ${label}.`);
  if (result.length > max) throw new UserError(400, `Please shorten ${label} to ${max} characters.`);
  return result;
}

export function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Math.abs(value as number) > 2 ** 31 - 1) {
    throw new UserError(400, `Please choose ${label}.`);
  }
  return value as number;
}
