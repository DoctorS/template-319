import { Injectable, Scope } from '@nestjs/common';
import DataLoader from 'dataloader';
import { PrismaService } from '../prisma/prisma.service.js';
import { WalletService } from './wallet.service.js';
import type { TransactionPage } from './wallet.service.js';

@Injectable({ scope: Scope.REQUEST })
export class WalletLoader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
  ) {}

  readonly accounts = new DataLoader(async (ids: readonly number[]) => {
    const rows = await this.prisma.account.findMany({
      where: { userId: { in: [...ids] } },
      orderBy: { id: 'asc' },
    });
    return ids.map((id) => rows.filter((row) => row.userId === id));
  });

  readonly balances = new DataLoader(async (ids: readonly number[]) => {
    const rows = new Map(
      (await this.wallet.balances(this.prisma, ids)).map((row) => [
        row.id,
        row,
      ]),
    );
    return ids.map((id) => rows.get(id) ?? new Error('Account not found'));
  });

  readonly transactions = new DataLoader(
    (pages: readonly TransactionPage[]) => this.wallet.transactions(pages),
    { cacheKeyFn: (page) => `${page.accountId}:${page.limit}` },
  );

  readonly monthlyStats = new DataLoader((ids: readonly number[]) =>
    this.wallet.monthlyStats(ids),
  );
}
