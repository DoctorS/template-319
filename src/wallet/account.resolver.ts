import { Args, Int, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { GraphQLError } from 'graphql';
import type { Account } from '../generated/prisma/client.js';
import { MoneyScalar } from './money.scalar.js';
import { WalletLoader } from './wallet.loader.js';
import { WalletAccount, WalletTransaction } from './wallet.types.js';

@Resolver(() => WalletAccount)
export class AccountResolver {
  constructor(private readonly loader: WalletLoader) {}

  @ResolveField(() => MoneyScalar)
  async balance(@Parent() account: Account): Promise<string> {
    return (await this.loader.balances.load(account.id)).balance.toFixed(2);
  }

  @ResolveField(() => MoneyScalar)
  async available(@Parent() account: Account): Promise<string> {
    return (await this.loader.balances.load(account.id)).available.toFixed(2);
  }

  @ResolveField(() => [WalletTransaction])
  transactions(
    @Parent() account: Account,
    @Args('limit', { type: () => Int, defaultValue: 100 }) limit: number,
  ) {
    if (limit < 0 || limit > 500)
      throw new GraphQLError('limit must be between 0 and 500', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    return limit === 0
      ? []
      : this.loader.transactions.load({ accountId: account.id, limit });
  }
}
