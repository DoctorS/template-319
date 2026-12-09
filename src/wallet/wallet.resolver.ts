import {
  Args,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import type { User } from '../generated/prisma/client.js';
import { WalletLoader } from './wallet.loader.js';
import { WalletService } from './wallet.service.js';
import { MoneyScalar } from './money.scalar.js';
import {
  MonthlyStat,
  WalletAccount,
  WalletTransaction,
  WalletUser,
} from './wallet.types.js';

@Resolver(() => WalletUser)
export class WalletResolver {
  constructor(
    private readonly wallet: WalletService,
    private readonly loader: WalletLoader,
  ) {}

  @Query(() => WalletUser, { nullable: true })
  user(@Args('name') name: string) {
    return this.wallet.findUser(name);
  }

  @ResolveField(() => [WalletAccount])
  accounts(@Parent() user: User) {
    return this.loader.accounts.load(user.id);
  }

  @ResolveField(() => [MonthlyStat])
  monthlyStats(@Parent() user: User) {
    return this.loader.monthlyStats.load(user.id);
  }

  @Mutation(() => WalletTransaction)
  deposit(
    @Args('accountId', { type: () => Int }) id: number,
    @Args('amount', { type: () => MoneyScalar }) amount: string,
    @Args('idempotencyKey') key: string,
  ): Promise<WalletTransaction> {
    return this.wallet.mutate(null, id, amount, key);
  }

  @Mutation(() => WalletTransaction)
  withdraw(
    @Args('accountId', { type: () => Int }) id: number,
    @Args('amount', { type: () => MoneyScalar }) amount: string,
    @Args('idempotencyKey') key: string,
  ): Promise<WalletTransaction> {
    return this.wallet.mutate(id, null, amount, key);
  }

  @Mutation(() => WalletTransaction)
  transfer(
    @Args('fromAccountId', { type: () => Int }) from: number,
    @Args('toAccountId', { type: () => Int }) to: number,
    @Args('amount', { type: () => MoneyScalar }) amount: string,
    @Args('idempotencyKey') key: string,
  ): Promise<WalletTransaction> {
    return this.wallet.mutate(from, to, amount, key);
  }
}
