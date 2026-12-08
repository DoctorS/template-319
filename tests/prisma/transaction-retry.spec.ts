import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  retryableTransactionError,
  withTransactionRetry,
} from '../../src/prisma/transaction-retry.js';

void test('recognizes structured Prisma and adapter SQLSTATE errors without matching messages', () => {
  for (const error of [
    { code: 'P2034' },
    { code: 'P2010', meta: { code: '40P01' } },
    { meta: { driverAdapterError: { cause: { originalCode: '40001' } } } },
    { cause: { code: '55P03' } },
  ])
    assert.equal(retryableTransactionError(error), true);
  for (const error of [
    new Error('deadlock 40P01'),
    { code: 'P2002' },
    { code: '57014' },
    { code: 'ECONNRESET' },
    null,
  ]) {
    assert.equal(retryableTransactionError(error), false);
  }
  const cycle: { cause?: unknown } = {};
  cycle.cause = cycle;
  assert.equal(retryableTransactionError(cycle), false);
});

void test('retries the whole aborted operation, with a limit of three attempts', async () => {
  let attempts = 0;
  const result = await withTransactionRetry(() => {
    attempts++;
    if (attempts < 3)
      return Promise.reject(
        Object.assign(new Error('Write conflict'), { code: 'P2034' }),
      );
    return Promise.resolve('committed');
  });
  assert.equal(result, 'committed');
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(
    withTransactionRetry(() => {
      attempts++;
      return Promise.reject(
        Object.assign(new Error('Lock timeout'), {
          code: 'P2010',
          meta: { code: '55P03' },
        }),
      );
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error && 'extensions' in error);
      assert.deepEqual(error.extensions, {
        code: 'TEMPORARILY_UNAVAILABLE',
        retryable: true,
      });
      return true;
    },
  );
  assert.equal(attempts, 3);
});

void test('does not retry domain errors, constraints or ambiguous network failures', async () => {
  for (const error of [
    Object.assign(new Error('Unique violation'), { code: 'P2002' }),
    new Error('Insufficient funds'),
    Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }),
  ]) {
    let attempts = 0;
    await assert.rejects(
      withTransactionRetry(() => {
        attempts++;
        return Promise.reject(error);
      }),
      (caught: unknown) => caught === error,
    );
    assert.equal(attempts, 1);
  }
});
