import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { WalletService } from './wallet.service.js';
import { MoneyScalar } from './money.scalar.js';
import { WalletTransaction, WalletUser } from './wallet.types.js';

@Resolver()
export class WalletResolver {
  constructor(private readonly wallet: WalletService) {}

  @Query(() => WalletUser, { nullable: true })
  user(
    @Args('name') name: string,
    @Args('transactionLimit', { type: () => Int, defaultValue: 100 })
    transactionLimit: number,
  ): Promise<WalletUser | null> {
    return this.wallet.getUser(name, transactionLimit);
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
