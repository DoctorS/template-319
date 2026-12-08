import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { PrismaModule } from './prisma/prisma.module.js';
import { WalletResolver } from './wallet/wallet.resolver.js';
import { WalletService } from './wallet/wallet.service.js';
import { HealthController } from './health.controller.js';
import { queryLimits } from './wallet/query-limits.js';

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      introspection: process.env.NODE_ENV !== 'production',
      validationRules: [queryLimits],
      allowBatchedHttpRequests: false,
      includeStacktraceInErrorResponses: false,
      formatError: (error) =>
        error.extensions?.code === 'INTERNAL_SERVER_ERROR'
          ? {
              message: 'Internal server error',
              extensions: { code: 'INTERNAL_SERVER_ERROR' },
            }
          : error,
    }),
    PrismaModule,
  ],
  controllers: [HealthController],
  providers: [WalletResolver, WalletService],
})
export class AppModule {}
