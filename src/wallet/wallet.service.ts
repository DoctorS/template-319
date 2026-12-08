import { Injectable } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import type { Transaction } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { withTransactionRetry } from '../prisma/transaction-retry.js';
import { minorUnits, money, positiveAmount } from './money.js';
import type { WalletTransaction, WalletUser } from './wallet.types.js';

type Db = Prisma.TransactionClient;
type BalanceRow = {
  id: number;
  currency: string;
  balance: Prisma.Decimal;
  available: Prisma.Decimal;
};
type HistoryRow = Transaction & { accountId: number };
type StatRow = {
  month: string;
  currency: string;
  income: Prisma.Decimal;
  expense: Prisma.Decimal;
  count: number;
};

function invalid(message: string, code = 'BAD_USER_INPUT'): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function receipt(row: Transaction): WalletTransaction {
  return { ...row, amount: row.amount.toFixed(2) };
}

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  private balances(db: Db, ids: number[]): Promise<BalanceRow[]> {
    return db.$queryRaw<BalanceRow[]>(Prisma.sql`
      SELECT a.id, a.currency,
        COALESCE(s.balance, 0) AS balance,
        COALESCE(s.balance, 0) - COALESCE(s.held, 0) AS available
      FROM accounts a
      LEFT JOIN LATERAL (
        SELECT SUM(CASE WHEN t.status = 'COMPLETED'
          THEN CASE WHEN t.account_to = a.id THEN t.amount ELSE -t.amount END
          ELSE 0 END) AS balance,
          SUM(CASE WHEN t.status = 'HELD' AND t.account_from = a.id
            AND NOT EXISTS (SELECT 1 FROM transactions c WHERE c.parent_id = t.id
              AND c.status IN ('COMPLETED', 'FAILED'))
            THEN t.amount ELSE 0 END) AS held
        FROM transactions t WHERE t.account_from = a.id OR t.account_to = a.id
      ) s ON true
      WHERE a.id IN (${Prisma.join(ids)}) ORDER BY a.id
    `);
  }

  async getUser(
    name: string,
    transactionLimit: number,
  ): Promise<WalletUser | null> {
    if (!name || name.length > 100)
      invalid('Name must contain 1 to 100 characters');
    if (transactionLimit < 0 || transactionLimit > 500)
      invalid('transactionLimit must be between 0 and 500');
    return this.prisma.$transaction(
      async (db) => {
        const user = await db.user.findUnique({
          where: { name },
          include: { accounts: { orderBy: { id: 'asc' } } },
        });
        if (!user) return null;
        if (!user.accounts.length)
          return { ...user, accounts: [], monthlyStats: [] };
        const balances = await this.balances(
          db,
          user.accounts.map((account) => account.id),
        );
        const history =
          transactionLimit === 0
            ? []
            : await db.$queryRaw<HistoryRow[]>(Prisma.sql`
        SELECT a.id AS "accountId", t.id, t.account_from AS "accountFromId",
          t.account_to AS "accountToId", t.amount, t.status, t.parent_id AS "parentId",
          t.created_at AS "createdAt", t.idempotency_key AS "idempotencyKey"
        FROM accounts a CROSS JOIN LATERAL (
          SELECT * FROM transactions WHERE account_from = a.id OR account_to = a.id
          ORDER BY created_at DESC, id DESC LIMIT ${transactionLimit}
        ) t WHERE a.user_id = ${user.id} ORDER BY a.id, t.created_at DESC, t.id DESC
      `);
        const stats = await db.$queryRaw<StatRow[]>(Prisma.sql`
        SELECT to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
          CASE WHEN dest.user_id = ${user.id} THEN dest.currency ELSE src.currency END AS currency,
          SUM(CASE WHEN dest.user_id = ${user.id} THEN t.amount ELSE 0 END) AS income,
          SUM(CASE WHEN src.user_id = ${user.id} THEN t.amount ELSE 0 END) AS expense,
          count(*)::integer AS count
        FROM transactions t
        LEFT JOIN accounts src ON src.id = t.account_from
        LEFT JOIN accounts dest ON dest.id = t.account_to
        WHERE t.status = 'COMPLETED'
          AND (src.user_id = ${user.id} OR dest.user_id = ${user.id})
          AND NOT (COALESCE(src.user_id = ${user.id}, false) AND COALESCE(dest.user_id = ${user.id}, false))
        GROUP BY 1, 2 ORDER BY 1, 2
      `);
        return {
          id: user.id,
          name: user.name,
          accounts: balances.map((account) => ({
            id: account.id,
            currency: account.currency,
            balance: account.balance.toFixed(2),
            available: account.available.toFixed(2),
            transactions: history
              .filter((row) => row.accountId === account.id)
              .map((row) => ({
                ...receipt(row),
                amount: money(
                  (row.accountFromId === account.id ? -1n : 1n) *
                    minorUnits(row.amount.toFixed(2)),
                ),
              })),
          })),
          monthlyStats: stats.map((stat) => ({
            ...stat,
            income: stat.income.toFixed(2),
            expense: stat.expense.toFixed(2),
          })),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async mutate(
    from: number | null,
    to: number | null,
    rawAmount: string,
    key: string,
  ): Promise<WalletTransaction> {
    const ids = [
      ...new Set([from, to].filter((id): id is number => id !== null)),
    ].sort((a, b) => a - b);
    if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0))
      invalid('Account ids must be positive integers');
    if (from !== null && from === to)
      invalid('Transfer accounts must be different');
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key))
      invalid(
        'Idempotency key must contain 8 to 128 letters, digits, dots, underscores, colons or hyphens',
      );
    let amount: string;
    try {
      amount = positiveAmount(rawAmount);
    } catch (error) {
      invalid(error instanceof Error ? error.message : 'Invalid amount');
    }
    return withTransactionRetry(() =>
      this.prisma.$transaction(
        async (db) => {
          // ON CONFLICT waits for an uncommitted matching key before the next
          // READ COMMITTED statement checks its committed receipt. A failed
          // attempt rolls the claim back along with every other change.
          await db.$executeRaw`SET LOCAL lock_timeout = '1s'`;
          await db.$executeRaw`SET LOCAL statement_timeout = '3s'`;
          await db.$executeRaw`INSERT INTO wallet_requests (key) VALUES (${key}) ON CONFLICT (key) DO NOTHING`;
          const previous = await db.transaction.findUnique({
            where: { idempotencyKey: key },
          });
          if (previous) {
            if (
              previous.accountFromId !== from ||
              previous.accountToId !== to ||
              previous.amount.toFixed(2) !== amount
            ) {
              invalid(
                'Idempotency key already belongs to a different operation',
                'IDEMPOTENCY_CONFLICT',
              );
            }
            return receipt(previous);
          }
          const accounts = await db.$queryRaw<
            { id: number; currency: string }[]
          >(Prisma.sql`
        SELECT id, currency FROM accounts WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR NO KEY UPDATE
      `);
          if (accounts.length !== ids.length)
            invalid('Account not found', 'NOT_FOUND');
          if (
            accounts.length === 2 &&
            accounts[0].currency !== accounts[1].currency
          )
            invalid('Cross-currency transfers are not supported');
          if (from !== null) {
            const [balance] = await this.balances(db, [from]);
            if (!balance || balance.available.lessThan(amount))
              invalid('Insufficient available funds', 'INSUFFICIENT_FUNDS');
          }
          const transaction = await db.transaction.create({
            data: {
              accountFromId: from,
              accountToId: to,
              amount,
              status: 'COMPLETED',
              idempotencyKey: key,
            },
          });
          return receipt(transaction);
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 2_000,
          timeout: 5_000,
        },
      ),
    );
  }
}
