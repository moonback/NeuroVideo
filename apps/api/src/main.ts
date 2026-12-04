import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { loadEnv } from '@neurovideo/configuration';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';

async function main() {
  const env = loadEnv();
  // rawBody : nécessaire à la vérification de signature des webhooks Stripe.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: false });
  configureApp(app);
  await app.listen(env.PORT, '0.0.0.0');
  Logger.log(`API NeuroVideo prête sur http://localhost:${env.PORT}/api (documentation : /api/docs)`, 'Bootstrap');
}

main().catch((err) => {
  // Message seul : jamais de dump de configuration (secrets).
  console.error(`Démarrage impossible : ${(err as Error).message}`);
  process.exit(1);
});
