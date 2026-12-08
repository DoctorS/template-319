import 'dotenv/config';
import { timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.enableShutdownHooks();
  app.use(json({ limit: '32kb' }));
  const token = process.env.WALLET_API_TOKEN;
  app.use(
    '/graphql',
    (request: Request, response: Response, next: NextFunction) => {
      if (token) {
        const expected = Buffer.from(`Bearer ${token}`);
        const actual = Buffer.from(request.headers.authorization ?? '');
        if (
          actual.length !== expected.length ||
          !timingSafeEqual(actual, expected)
        ) {
          response.status(401).json({ error: 'Unauthorized' });
          return;
        }
      }
      next();
    },
  );
  const port = Number(process.env.PORT ?? 3917);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid PORT');
  await app.listen(port, '0.0.0.0');
  Logger.log(
    `Wallet API listening on http://0.0.0.0:${port}/graphql`,
    'Bootstrap',
  );
}

await bootstrap();
