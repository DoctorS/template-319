import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import type { FormattedExecutionResult } from 'graphql';
import { AppModule } from '../../dist/app.module.js';
import { PrismaService } from '../../dist/prisma/prisma.service.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';

const queries: string[] = [];
const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString:
      process.env.TEST_DATABASE_URL ??
      'postgresql://wallet:wallet_local_only@localhost:55432/wallet',
  }),
  log: [{ emit: 'event', level: 'query' }],
});
prisma.$on('query', (event) => queries.push(event.query));
let app: INestApplication;
let url: string;

before(async () => {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();
  app = module.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  url = `${await app.getUrl()}/graphql`;
});
after(async () => {
  await app?.close();
  await prisma.$disconnect();
});
async function execute<T>(
  query: string,
  variables = {},
): Promise<FormattedExecutionResult<T>> {
  queries.length = 0;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  assert.ok(response.status === 200 || response.status === 400);
  return (await response.json()) as FormattedExecutionResult<T>;
}

void test('name-only queries perform one user lookup without loading nested data', async () => {
  const result = await execute<{ user: { name: string } }>(
    '{ user(name: "Alice") { name } }',
  );
  assert.deepEqual(result, { data: { user: { name: 'Alice' } } });
  assert.equal(queries.length, 1);
  assert.ok(queries.every((query) => !/accounts|transactions/i.test(query)));
});

void test('GraphQL handles aliases, fragments and skipped fields without fetching the ledger', async () => {
  const result = await execute<{ wallet: { own: { id: number }[] } }>(
    `
    query($history: Boolean!) {
      wallet: user(name: "Alice") {
        own: accounts { id currency ...History }
        monthlyStats @skip(if: true) { month income }
      }
    }
    fragment History on WalletAccount { transactions @include(if: $history) { id } }
  `,
    { history: false },
  );
  assert.equal(result.errors, undefined);
  assert.equal(result.data?.wallet.own.length, 4);
  assert.ok(queries.every((query) => !query.includes('transactions')));
});

void test('balance, available and history aliases are batched with independent per-field limits', async () => {
  type Data = {
    user: {
      accounts: {
        balance: string;
        available: string;
        first: { id: number }[];
        second: { id: number }[];
      }[];
    };
  };
  const result = await execute<Data>(`{
    user(name: "Alice") { accounts {
      balance available
      first: transactions(limit: 1) { id }
      second: transactions(limit: 2) { id }
    } }
  }`);
  assert.equal(result.errors, undefined);
  const account = result.data?.user.accounts[0];
  assert.equal(account?.balance, '5723.68');
  assert.equal(account?.available, '5423.68');
  assert.equal(account?.first.length, 1);
  assert.equal(account?.second.length, 2);
  assert.equal(account?.first[0].id, account?.second[0].id);
  assert.equal(queries.filter((query) => query.includes('SUM(')).length, 1);
  assert.equal(
    queries.filter((query) => query.includes('page_limit')).length,
    1,
  );
  assert.equal(queries.length, 4);
});

void test('monthly statistics for several users use a single batch', async () => {
  const result = await execute(`{
    a: user(name: "Alice") { monthlyStats { month currency income expense count } }
    b: user(name: "Bob") { monthlyStats { month currency income expense count } }
    c: user(name: "Charlie") { monthlyStats { month currency income expense count } }
  }`);
  assert.equal(result.errors, undefined);
  assert.equal(queries.filter((query) => query.includes('SUM(')).length, 1);
  assert.ok(queries.every((query) => !query.includes('page_limit')));
});

void test('Apollo rejects excessive expanded selections before querying the database', async () => {
  const fields = Array.from({ length: 20 }, (_, id) => `f${id}: name`).join(
    ' ',
  );
  const roots = Array.from(
    { length: 11 },
    (_, id) => `u${id}: user(name: "Alice") { ...Names }`,
  ).join(' ');
  const result = await execute(
    `{ ${roots} } fragment Names on WalletUser { ${fields} }`,
  );
  assert.ok(result.errors?.length);
  assert.equal(queries.length, 0);
});
