import { setTimeout } from 'node:timers/promises';
import { randomInt } from 'node:crypto';
import { GraphQLError } from 'graphql';

// Prisma's raw SQL and query-engine errors wrap SQLSTATE differently. Inspect
// only structured error fields; never infer retry safety from an error message.
function databaseCodes(error: unknown): Set<string> {
  const codes = new Set<string>();
  const visited = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      depth > 6 ||
      typeof value !== 'object' ||
      value === null ||
      visited.has(value)
    )
      return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    for (const field of ['code', 'sqlState', 'originalCode']) {
      if (typeof record[field] === 'string') codes.add(record[field]);
    }
    for (const field of [
      'cause',
      'meta',
      'driverAdapterError',
      'originalError',
    ])
      visit(record[field], depth + 1);
  }
  visit(error, 0);
  return codes;
}

export function retryableTransactionError(error: unknown): boolean {
  const codes = databaseCodes(error);
  return ['P2034', '40001', '40P01', '55P03'].some((code) => codes.has(code));
}

function temporaryDatabaseError(error: unknown): boolean {
  const codes = databaseCodes(error);
  return (
    retryableTransactionError(error) ||
    ['57014', 'P2024', 'P2028'].some((code) => codes.has(code))
  );
}

/** Retry the entire transaction, only when the previous attempt was aborted. */
export async function withTransactionRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (retryableTransactionError(error) && attempt < 2) {
        await setTimeout(randomInt(25, 76) * 2 ** attempt);
        continue;
      }
      if (temporaryDatabaseError(error)) {
        throw new GraphQLError(
          'Database is temporarily busy; retry with the same idempotency key',
          {
            extensions: { code: 'TEMPORARILY_UNAVAILABLE', retryable: true },
          },
        );
      }
      throw error;
    }
  }
}
