import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { minorUnits } from '../../src/wallet/money.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString:
      process.env.TEST_DATABASE_URL ??
      'postgresql://wallet:wallet_local_only@localhost:55432/wallet',
  }),
});
const api = process.env.API_URL ?? 'http://localhost:3917/graphql';
const replicas = new Set<string>();
const userIds: number[] = [];
const prefix = `integration-${randomUUID()}`;
let source: number;
let target: number;
let euro: number;

type Result = {
  data?: {
    user?: {
      name: string;
      accounts: {
        id: number;
        balance: string;
        available: string;
        transactions: { amount: string; status: string }[];
      }[];
      monthlyStats: {
        month: string;
        currency: string;
        income: string;
        expense: string;
        count: number;
      }[];
    };
    result?: { id: number; amount: string } | null;
  };
  errors?: { message: string; extensions?: { code: string } }[];
};
async function gql(
  query: string,
  variables: Record<string, unknown> = {},
): Promise<Result> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(api, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.WALLET_API_TOKEN
          ? { authorization: `Bearer ${process.env.WALLET_API_TOKEN}` }
          : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
    if (response.status === 429) {
      await setTimeout(250);
      continue;
    }
    assert.ok(
      response.ok || response.status === 400,
      `HTTP ${response.status}: ${await response.clone().text()}`,
    );
    const replica = response.headers.get('x-replica');
    if (replica) replicas.add(replica);
    return (await response.json()) as Result;
  }
  throw new Error('Rate limit did not clear');
}
function mutation(
  kind: 'deposit' | 'withdraw' | 'transfer',
  amount: string,
  key = randomUUID(),
  from = source,
  to = target,
): Promise<Result> {
  const args =
    kind === 'transfer'
      ? 'fromAccountId: $from, toAccountId: $to'
      : 'accountId: $from';
  const vars = kind === 'transfer' ? '$from: Int!, $to: Int!,' : '$from: Int!,';
  return gql(
    `mutation(${vars} $amount: Money!, $key: String!) { result: ${kind}(${args}, amount: $amount, idempotencyKey: $key) { id amount } }`,
    { from, ...(kind === 'transfer' ? { to } : {}), amount, key },
  );
}
async function wallet(
  name: string,
): Promise<NonNullable<NonNullable<Result['data']>['user']>> {
  const result = await gql(
    'query($name: String!) { user(name: $name) { name accounts { id balance available transactions { amount status } } monthlyStats { month currency income expense count } } }',
    { name },
  );
  assert.equal(result.errors, undefined);
  assert.ok(result.data?.user);
  return result.data.user;
}

before(async () => {
  const user = await prisma.user.create({
    data: {
      name: prefix,
      accounts: {
        create: [{ currency: 'USD' }, { currency: 'USD' }, { currency: 'EUR' }],
      },
    },
    include: { accounts: { orderBy: { id: 'asc' } } },
  });
  userIds.push(user.id);
  [source, target, euro] = user.accounts.map((account) => account.id) as [
    number,
    number,
    number,
  ];
});
after(async () => {
  const accounts = await prisma.account.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const ids = accounts.map((account) => account.id);
  const requests = await prisma.transaction.findMany({
    where: {
      OR: [{ accountFromId: { in: ids } }, { accountToId: { in: ids } }],
    },
    select: { idempotencyKey: true },
  });
  // Children must be removed before referenced parents (FK RESTRICT).
  await prisma.transaction.deleteMany({
    where: {
      parentId: { not: null },
      OR: [{ accountFromId: { in: ids } }, { accountToId: { in: ids } }],
    },
  });
  await prisma.transaction.deleteMany({
    where: {
      OR: [{ accountFromId: { in: ids } }, { accountToId: { in: ids } }],
    },
  });
  await prisma.walletRequest.deleteMany({
    where: {
      key: {
        in: requests.flatMap((row) =>
          row.idempotencyKey ? [row.idempotencyKey] : [],
        ),
      },
    },
  });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

void test('seed balances account for settled holds, refunds, exact names and empty accounts', async () => {
  const alice = await wallet('Alice');
  assert.deepEqual(
    alice.accounts.map((account) => [
      account.id,
      account.balance,
      account.available,
    ]),
    [
      [101, '5723.68', '5423.68'],
      [102, '501.23', '301.23'],
      [103, '972.62', '972.62'],
      [104, '0.00', '0.00'],
    ],
  );
  const bob = await wallet('Bob');
  assert.deepEqual(
    bob.accounts.map((account) => [
      account.id,
      account.balance,
      account.available,
    ]),
    [
      [201, '620.57', '560.57'],
      [202, '309.40', '309.40'],
      [203, '150.00', '116.67'],
    ],
  );
  const charlie = await wallet('Charlie');
  assert.deepEqual(
    charlie.accounts.map((account) => [
      account.id,
      account.balance,
      account.available,
    ]),
    [
      [301, '1047.23', '1047.23'],
      [302, '0.00', '0.00'],
    ],
  );
  assert.notDeepEqual((await wallet('alice')).accounts, alice.accounts);
  assert.deepEqual((await wallet('Dave')).accounts, []);
  assert.deepEqual(await gql('{ user(name: "ALICE") { name } }'), {
    data: { user: null },
  });
});

void test('monthly stats use UTC, exclude internal transfers and keep currencies separate', async () => {
  const alice = await wallet('Alice');
  assert.deepEqual(
    alice.monthlyStats.find(
      (s) => s.month === '2026-01' && s.currency === 'USD',
    ),
    {
      month: '2026-01',
      currency: 'USD',
      income: '2550.40',
      expense: '265.66',
      count: 7,
    },
  );
  assert.deepEqual(
    alice.monthlyStats.find(
      (s) => s.month === '2026-02' && s.currency === 'USD',
    ),
    {
      month: '2026-02',
      currency: 'USD',
      income: '226.77',
      expense: '1212.33',
      count: 10,
    },
  );
  assert.ok(alice.monthlyStats.some((s) => s.currency === 'EUR'));
  assert.ok(alice.accounts[0].transactions.some((t) => t.status === 'FAILED'));
});

void test('concurrent idempotent deposits execute once across both replicas', async () => {
  const key = randomUUID();
  const results = await Promise.all(
    Array.from({ length: 12 }, () => mutation('deposit', '10.00', key)),
  );
  for (const result of results) assert.equal(result.errors, undefined);
  assert.equal(
    new Set(results.map((result) => result.data?.result?.id)).size,
    1,
  );
  assert.equal((await wallet(prefix)).accounts[0].balance, '10.00');
  assert.ok(
    replicas.size >= 2,
    `Expected two replicas, saw ${[...replicas].join(', ')}`,
  );
  assert.equal(
    (await mutation('deposit', '11.00', key)).errors?.[0]?.extensions?.code,
    'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(
    (await mutation('deposit', '10.00', key, target)).errors?.[0]?.extensions
      ?.code,
    'IDEMPOTENCY_CONFLICT',
  );
});

void test('concurrent withdrawals cannot spend the same available funds', async () => {
  const results = await Promise.all(
    Array.from({ length: 12 }, () => mutation('withdraw', '3.00')),
  );
  assert.equal(results.filter((result) => !result.errors).length, 3);
  assert.equal(
    results.filter(
      (result) => result.errors?.[0]?.extensions?.code === 'INSUFFICIENT_FUNDS',
    ).length,
    9,
  );
  assert.equal((await wallet(prefix)).accounts[0].balance, '1.00');
});

void test('transfers conserve money, replay safely and avoid opposite-direction deadlocks', async () => {
  assert.equal((await mutation('deposit', '100.00')).errors, undefined);
  assert.equal(
    (await mutation('deposit', '100.00', randomUUID(), target)).errors,
    undefined,
  );
  const key = randomUUID();
  const transfers = await Promise.all(
    Array.from({ length: 6 }, () => mutation('transfer', '1.00', key)),
  );
  assert.equal(
    new Set(transfers.map((result) => result.data?.result?.id)).size,
    1,
  );
  assert.ok(transfers.every((result) => !result.errors));
  const results = await Promise.all(
    Array.from({ length: 16 }, (_, index) =>
      mutation(
        'transfer',
        '0.10',
        randomUUID(),
        index % 2 ? target : source,
        index % 2 ? source : target,
      ),
    ),
  );
  assert.ok(
    results.every((result) => !result.errors),
    JSON.stringify(results),
  );
  const user = await wallet(prefix);
  assert.equal(
    user.accounts
      .slice(0, 2)
      .reduce((sum, account) => sum + minorUnits(account.balance), 0n),
    20100n,
  );
  assert.equal(user.accounts[0].balance, '100.00');
  assert.equal(user.accounts[1].balance, '101.00');
  const count = await prisma.transaction.count({
    where: { OR: [{ accountFromId: source }, { accountToId: source }] },
  });
  assert.equal(
    (await mutation('transfer', '1.00', randomUUID(), source, euro)).errors?.[0]
      ?.extensions?.code,
    'BAD_USER_INPUT',
  );
  assert.equal(
    (await mutation('transfer', '1.00', randomUUID(), source, source))
      .errors?.[0]?.extensions?.code,
    'BAD_USER_INPUT',
  );
  assert.equal(
    (await mutation('transfer', '9999.00')).errors?.[0]?.extensions?.code,
    'INSUFFICIENT_FUNDS',
  );
  assert.equal(
    await prisma.transaction.count({
      where: { OR: [{ accountFromId: source }, { accountToId: source }] },
    }),
    count,
  );
});

void test('holds reserve outgoing funds, terminal children release the full hold, incoming holds are not spendable', async () => {
  const held = await prisma.transaction.create({
    data: {
      accountFromId: source,
      accountToId: target,
      amount: '90',
      status: 'HELD',
    },
  });
  assert.equal((await wallet(prefix)).accounts[0].available, '10.00');
  assert.equal(
    (await mutation('withdraw', '11.00')).errors?.[0]?.extensions?.code,
    'INSUFFICIENT_FUNDS',
  );
  await prisma.transaction.create({
    data: {
      accountFromId: source,
      accountToId: target,
      amount: '60',
      status: 'COMPLETED',
      parentId: held.id,
    },
  });
  assert.equal((await wallet(prefix)).accounts[0].available, '40.00');
  await prisma.transaction.create({
    data: { accountToId: euro, amount: '300', status: 'HELD' },
  });
  assert.equal((await wallet(prefix)).accounts[2].available, '0.00');
});

void test('mutation validation and database constraints reject bad ledger entries', async () => {
  for (const value of ['0', '-1', '1.001', '1e3'])
    assert.ok((await mutation('deposit', value)).errors);
  assert.ok((await mutation('deposit', '1', 'short')).errors);
  assert.equal(
    (await mutation('deposit', '1', randomUUID(), 2147483647)).errors?.[0]
      ?.extensions?.code,
    'NOT_FOUND',
  );
  await assert.rejects(
    prisma.transaction.create({
      data: { accountToId: source, amount: '-1', status: 'COMPLETED' },
    }),
  );
  await assert.rejects(
    prisma.transaction.create({ data: { amount: '1', status: 'COMPLETED' } }),
  );
  await assert.rejects(
    prisma.transaction.create({
      data: {
        accountFromId: source,
        accountToId: source,
        amount: '1',
        status: 'COMPLETED',
      },
    }),
  );
  const response = await gql(
    '{ user(name: "Alice") { accounts { transactions(limit: 0) { amount } } } }',
  );
  assert.ok(
    response.data?.user?.accounts.every(
      (account) => account.transactions.length === 0,
    ),
  );
  assert.ok(
    (
      await gql(
        '{ user(name: "Alice") { accounts { transactions(limit: 501) { id } } } }',
      )
    ).errors,
  );
});

void test('rejected operations can retry after funding, with exact cents and idempotent withdrawal', async () => {
  const key = randomUUID();
  assert.equal(
    (await mutation('withdraw', '0.30', key, euro)).errors?.[0]?.extensions
      ?.code,
    'INSUFFICIENT_FUNDS',
  );
  const deposits = await Promise.all([
    mutation('deposit', '0.10', randomUUID(), euro),
    mutation('deposit', '0.20', randomUUID(), euro),
  ]);
  assert.ok(deposits.every((result) => !result.errors));
  assert.equal((await wallet(prefix)).accounts[2].balance, '0.30');
  const withdrawals = await Promise.all([
    mutation('withdraw', '0.3', key, euro),
    mutation('withdraw', '0.30', key, euro),
  ]);
  assert.ok(withdrawals.every((result) => !result.errors));
  assert.equal(
    withdrawals[0].data?.result?.id,
    withdrawals[1].data?.result?.id,
  );
  assert.equal((await wallet(prefix)).accounts[2].balance, '0.00');
  assert.ok(
    (
      await gql(
        'mutation { deposit(accountId: 101, amount: 0.1, idempotencyKey: "numeric-input-rejected") { id } }',
      )
    ).errors,
  );
});
