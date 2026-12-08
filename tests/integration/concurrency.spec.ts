import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { GraphQLError } from 'graphql';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  retryableTransactionError,
  withTransactionRetry,
} from '../../src/prisma/transaction-retry.js';
import { minorUnits } from '../../src/wallet/money.js';
import { WalletService } from '../../src/wallet/wallet.service.js';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://wallet:wallet_local_only@localhost:55432/wallet';
const prisma = new PrismaService();
const wallet = new WalletService(prisma);
const prefix = `audit-${randomUUID()}`;
const keys = new Set<string>();
function key(label: string): string {
  const value = `${prefix}:${label}`;
  keys.add(value);
  return value;
}
function signal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let userId: number;
let accounts: number[];

before(async () => {
  const user = await prisma.user.create({
    data: {
      name: prefix,
      accounts: {
        create: Array.from({ length: 8 }, () => ({ currency: 'USD' })),
      },
    },
    include: { accounts: { orderBy: { id: 'asc' } } },
  });
  userId = user.id;
  accounts = user.accounts.map((account) => account.id);
});
after(async () => {
  if (userId) {
    await prisma.transaction.deleteMany({
      where: {
        OR: [
          { accountFromId: { in: accounts } },
          { accountToId: { in: accounts } },
        ],
      },
    });
    await prisma.account.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.walletRequest.deleteMany({
      where: { key: { in: [...keys] } },
    });
  }
  await prisma.$disconnect();
});

void test('conflicting concurrent payloads under one full key commit only the winner', async () => {
  const shared = key('conflict');
  const results = await Promise.allSettled([
    wallet.mutate(null, accounts[0], '1.00', shared),
    wallet.mutate(null, accounts[1], '2.00', shared),
  ]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    1,
  );
  const rejected = results.find((result) => result.status === 'rejected');
  assert.ok(
    rejected?.status === 'rejected' && rejected.reason instanceof GraphQLError,
  );
  assert.equal(rejected.reason.extensions.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(
    await prisma.transaction.count({ where: { idempotencyKey: shared } }),
    1,
  );
  assert.equal(await prisma.walletRequest.count({ where: { key: shared } }), 1);
});

void test('distinct full-length keys remain distinct with common prefixes and case differences', async () => {
  const stem = prefix.padEnd(127, 'x');
  const variants = [stem + 'a', stem + 'A', stem + 'b'];
  variants.forEach((value) => keys.add(value));
  const results = await Promise.all(
    variants.map((value) => wallet.mutate(null, accounts[2], '0.01', value)),
  );
  assert.equal(new Set(results.map((result) => result.id)).size, 3);
  assert.equal(
    await prisma.walletRequest.count({ where: { key: { in: variants } } }),
    3,
  );
});

void test(
  'sustained contention has a bounded wait, rolls back the claim and permits a later retry',
  { timeout: 15_000 },
  async () => {
    const ready = signal();
    const release = signal();
    const requestKey = key('lock-timeout');
    const holder = prisma.$transaction(
      async (db) => {
        await db.$queryRaw`SELECT id FROM accounts WHERE id = ${accounts[3]} FOR UPDATE`;
        ready.resolve();
        await release.promise;
      },
      { timeout: 12_000 },
    );
    await ready.promise;
    try {
      await assert.rejects(
        wallet.mutate(null, accounts[3], '1.00', requestKey),
        (error: unknown) => {
          assert.ok(error instanceof GraphQLError);
          assert.equal(error.extensions.code, 'TEMPORARILY_UNAVAILABLE');
          assert.equal(error.extensions.retryable, true);
          return true;
        },
      );
      assert.equal(
        await prisma.walletRequest.count({ where: { key: requestKey } }),
        0,
      );
      assert.equal(
        await prisma.transaction.count({
          where: { idempotencyKey: requestKey },
        }),
        0,
      );
    } finally {
      release.resolve();
      await holder;
    }
    const receipt = await wallet.mutate(null, accounts[3], '1.00', requestKey);
    assert.equal(receipt.amount, '1.00');
  },
);

void test(
  'an actual PostgreSQL deadlock is retried and partial ledger inserts roll back',
  { timeout: 15_000 },
  async () => {
    const ready = [signal(), signal()];
    const attempts = [0, 0];
    let deadlocks = 0;
    const ids = accounts.slice(4, 6);
    const requestKeys = [key('deadlock-a'), key('deadlock-b')];
    await Promise.all(
      [0, 1].map((index) =>
        withTransactionRetry(async () => {
          attempts[index]++;
          try {
            return await prisma.$transaction(
              async (db) => {
                await db.$executeRaw`SET LOCAL deadlock_timeout = '50ms'`;
                await db.walletRequest.create({
                  data: { key: requestKeys[index] },
                });
                if (attempts[index] === 1) {
                  // Deliberately violate the application's lock order to create a real
                  // deadlock. The retry follows ascending order and skips the barrier.
                  await db.$queryRaw`SELECT id FROM accounts WHERE id = ${ids[index]} FOR NO KEY UPDATE`;
                  await db.transaction.create({
                    data: {
                      accountToId: ids[index],
                      amount: '1.00',
                      status: 'COMPLETED',
                      idempotencyKey: requestKeys[index],
                    },
                  });
                  ready[index].resolve();
                  await Promise.all(ready.map((item) => item.promise));
                  await db.$queryRaw`SELECT id FROM accounts WHERE id = ${ids[1 - index]} FOR NO KEY UPDATE`;
                } else {
                  await db.$queryRaw`SELECT id FROM accounts WHERE id IN (${ids[0]}, ${ids[1]}) ORDER BY id FOR NO KEY UPDATE`;
                  await db.transaction.create({
                    data: {
                      accountToId: ids[index],
                      amount: '1.00',
                      status: 'COMPLETED',
                      idempotencyKey: requestKeys[index],
                    },
                  });
                }
              },
              { timeout: 10_000 },
            );
          } catch (error) {
            assert.equal(retryableTransactionError(error), true);
            deadlocks++;
            throw error;
          }
        }),
      ),
    );
    assert.ok(deadlocks >= 1);
    assert.ok(attempts[0] + attempts[1] >= 3);
    assert.equal(
      await prisma.transaction.count({
        where: { idempotencyKey: { in: requestKeys } },
      }),
      2,
    );
    assert.equal(
      await prisma.walletRequest.count({ where: { key: { in: requestKeys } } }),
      2,
    );
  },
);

void test('three-account transfer cycles preserve balances without a lock cycle', async () => {
  const ids = [accounts[0], accounts[1], accounts[6]];
  await Promise.all(
    ids.map((id, index) =>
      wallet.mutate(null, id, '100.00', key(`ring-fund-${index}`)),
    ),
  );
  const before = await prisma.transaction.aggregate({
    where: { accountToId: { in: ids }, accountFromId: null },
    _sum: { amount: true },
  });
  await Promise.all(
    Array.from({ length: 30 }, (_, index) =>
      wallet.mutate(
        ids[index % 3],
        ids[(index + 1) % 3],
        '0.10',
        key(`ring-${index}`),
      ),
    ),
  );
  const user = await wallet.getUser(prefix, 0);
  assert.ok(user);
  const balances = user.accounts.filter((account) => ids.includes(account.id));
  assert.equal(
    balances.reduce((sum, account) => sum + minorUnits(account.balance), 0n),
    minorUnits(before._sum.amount?.toFixed(2) ?? '0.00'),
  );
  assert.ok(balances.every((account) => account.balance === account.available));
});

void test('database constraints reject NaN even through raw SQL', async () => {
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO transactions (account_to, amount, status) VALUES (${accounts[7]}, 'NaN'::numeric, 'COMPLETED')`,
  );
  assert.equal(
    await prisma.transaction.count({ where: { accountToId: accounts[7] } }),
    0,
  );
});
