import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { inject } from 'vitest';
import { loadEnv, resetEnvCache } from '@neurovideo/configuration';
import { createPrismaClient, type DbClient } from '@neurovideo/database';
import { resetDatabase } from '@neurovideo/database/dist/testing';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import type { Redis } from 'ioredis';
import { MailService, REDIS } from '../src/infra/infra.module';

export interface TestContext {
  app: NestExpressApplication;
  prisma: DbClient;
  mail: MailService;
  close: () => Promise<void>;
}

/** Application complète (vrais modules, vraie base de test) avec le fournisseur simulé. */
export async function createTestApp(): Promise<TestContext> {
  loadEnv(); // charge le .env racine dans process.env
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    ENABLE_MOCK_PROVIDER: 'true',
    STORAGE_DRIVER: 'local',
    STORAGE_PATH: mkdtempSync(join(tmpdir(), 'nv-api-test-')),
    STRIPE_SECRET_KEY: '',
    STRIPE_WEBHOOK_SECRET: '',
    SMTP_URL: '',
  });
  resetEnvCache();
  const prisma = createPrismaClient(process.env.DATABASE_URL!);
  await resetDatabase(prisma);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: ['error'] });
  configureApp(app);
  await app.init();
  // Aucun appel réseau réel pendant les tests : seul le fournisseur simulé reste actif.
  await prisma.aIProvider.updateMany({ where: { slug: { not: 'mock' } }, data: { enabled: false } });
  await app.get<Redis>(REDIS).flushdb();
  return {
    app,
    prisma,
    mail: app.get(MailService),
    close: async () => {
      await app.close();
      await prisma.$disconnect();
    },
  };
}

/** Client HTTP avec cookies de session, jeton CSRF et organisation active. */
export class ApiClient {
  readonly agent: ReturnType<typeof request.agent>;
  csrf = '';
  orgId = '';
  userId = '';

  constructor(app: NestExpressApplication) {
    this.agent = request.agent(app.getHttpServer());
  }

  private headers(withOrg = true) {
    const h: Record<string, string> = {};
    if (this.csrf) h['x-csrf-token'] = this.csrf;
    if (withOrg && this.orgId) h['x-organization-id'] = this.orgId;
    return h;
  }

  get(url: string) {
    return this.agent.get(url).set(this.headers());
  }
  post(url: string, body?: object) {
    return this.agent.post(url).set(this.headers()).send(body ?? {});
  }
  put(url: string, body?: object) {
    return this.agent.put(url).set(this.headers()).send(body ?? {});
  }
  patch(url: string, body?: object) {
    return this.agent.patch(url).set(this.headers()).send(body ?? {});
  }
  delete(url: string) {
    return this.agent.delete(url).set(this.headers());
  }

  async register(email: string, name = 'Utilisateur Test', password = 'MotDePasse123') {
    const res = await this.agent.post('/api/auth/register').send({ email, name, password });
    if (res.status !== 201) throw new Error(`register ${res.status}: ${JSON.stringify(res.body)}`);
    this.csrf = res.body.csrfToken;
    this.orgId = res.body.organizations[0].id;
    this.userId = res.body.user.id;
    return res;
  }

  async login(email: string, password = 'MotDePasse123') {
    const res = await this.agent.post('/api/auth/login').send({ email, password });
    if (res.status === 200) {
      this.csrf = res.body.csrfToken;
      this.orgId = res.body.organizations[0]?.id ?? '';
      this.userId = res.body.user.id;
    }
    return res;
  }
}

export function tokenFromMail(text: string): string {
  const m = /token=([A-Za-z0-9_-]+)/.exec(text);
  if (!m) throw new Error('Jeton introuvable dans l’e-mail');
  return m[1];
}
