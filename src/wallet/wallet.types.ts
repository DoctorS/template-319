import { Field, GraphQLISODateTime, Int, ObjectType } from '@nestjs/graphql';
import { MoneyScalar } from './money.scalar.js';

@ObjectType()
export class WalletTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => MoneyScalar)
  amount!: string;

  @Field(() => String)
  status!: string;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;

  @Field(() => Int, { nullable: true })
  accountFromId!: number | null;

  @Field(() => Int, { nullable: true })
  accountToId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class WalletAccount {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  currency!: string;

  @Field(() => MoneyScalar)
  balance!: string;

  @Field(() => MoneyScalar)
  available!: string;

  @Field(() => [WalletTransaction])
  transactions!: WalletTransaction[];
}

@ObjectType()
export class MonthlyStat {
  @Field(() => String)
  month!: string;

  @Field(() => String)
  currency!: string;

  @Field(() => MoneyScalar)
  income!: string;

  @Field(() => MoneyScalar)
  expense!: string;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class WalletUser {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  name!: string;

  @Field(() => [WalletAccount])
  accounts!: WalletAccount[];

  @Field(() => [MonthlyStat])
  monthlyStats!: MonthlyStat[];
}
