import type { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { createAdapter } from '@socket.io/redis-adapter';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import type { ServerOptions } from 'socket.io';
import type { Env } from '@neurovideo/configuration';
import { ENV } from './config/config.module';
import { REDIS } from './infra/infra.module';

/** Adaptateur Socket.IO partagé via Redis (plusieurs instances API + émissions du worker). */
class RedisIoAdapter extends IoAdapter {
  constructor(
    app: INestApplication,
    private readonly redis: Redis,
    private readonly origin: string,
  ) {
    super(app);
  }
  override createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, { ...options, cors: { origin: this.origin, credentials: true } });
    server.adapter(createAdapter(this.redis.duplicate(), this.redis.duplicate()));
    return server;
  }
}

/** Configuration commune à l'exécution et aux tests d'intégration. */
export function configureApp(app: NestExpressApplication) {
  const env = app.get<Env>(ENV);
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(cookieParser());
  app.enableCors({ origin: env.FRONTEND_URL, credentials: true });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  app.useWebSocketAdapter(new RedisIoAdapter(app, app.get<Redis>(REDIS), env.FRONTEND_URL));

  {
    const config = new DocumentBuilder()
      .setTitle('NeuroVideo API')
      .setDescription('API REST de la plateforme NeuroVideo. Authentification par cookie de session ; en-têtes X-CSRF-Token (mutations) et X-Organization-Id (ressources d’organisation).')
      .setVersion('1.0')
      .addCookieAuth('nv_session')
      .addApiKey({ type: 'apiKey', in: 'header', name: 'x-csrf-token' }, 'csrf')
      .addApiKey({ type: 'apiKey', in: 'header', name: 'x-organization-id' }, 'organization')
      .build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config));
  }
  return app;
}
