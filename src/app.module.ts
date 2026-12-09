import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { PrismaModule } from './prisma/prisma.module.js';
import { AppResolver } from './app.resolver.js';
import { WalletModule } from './wallet/wallet.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      introspection: process.env.NODE_ENV !== 'production',
      maxRecursiveSelections: 200,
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
    WalletModule,
  ],
  controllers: [HealthController],
  providers: [AppResolver],
})
export class AppModule {}
