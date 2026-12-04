import { Global, Inject, Injectable, Logger, Module, type OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import IORedis, { type Redis } from 'ioredis';
import { createTransport, type Transporter } from 'nodemailer';
import type { Prisma } from '@neurovideo/database';
import { QUEUE_NAMES } from '@neurovideo/shared';
import { createStorage, type StorageDriver } from '@neurovideo/storage';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';

export const REDIS = Symbol('REDIS');
export const STORAGE = Symbol('STORAGE');

/** Files BullMQ ; le jobId est toujours l'identifiant métier pour dédupliquer les envois. */
@Injectable()
export class QueueService implements OnModuleDestroy {
  readonly generations: Queue;
  readonly renders: Queue;
  readonly media: Queue;

  constructor(@Inject(REDIS) connection: Redis) {
    const defaults: JobsOptions = { removeOnComplete: { age: 86_400, count: 1000 }, removeOnFail: { age: 7 * 86_400 } };
    this.generations = new Queue(QUEUE_NAMES.GENERATIONS, {
      connection,
      defaultJobOptions: { ...defaults, attempts: 3, backoff: { type: 'exponential', delay: 5_000 } },
    });
    this.renders = new Queue(QUEUE_NAMES.RENDERS, { connection, defaultJobOptions: { ...defaults, attempts: 2, backoff: { type: 'fixed', delay: 5_000 } } });
    this.media = new Queue(QUEUE_NAMES.MEDIA, { connection, defaultJobOptions: { ...defaults, attempts: 3, backoff: { type: 'exponential', delay: 2_000 } } });
  }

  async enqueueGeneration(generationId: string) {
    await this.generations.add('generate', { generationId }, { jobId: generationId });
  }
  async enqueueRender(renderJobId: string) {
    await this.renders.add('render', { renderJobId }, { jobId: renderJobId });
  }
  async enqueueMediaProcessing(mediaId: string) {
    await this.media.add('process', { mediaId }, { jobId: `media-${mediaId}` });
  }
  /** Retire un travail encore en attente ; renvoie false s'il est déjà actif. */
  async removeIfWaiting(queue: Queue, jobId: string): Promise<boolean> {
    const job = await queue.getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    if (state === 'waiting' || state === 'delayed' || state === 'prioritized') {
      await job.remove();
      return true;
    }
    return false;
  }
  async onModuleDestroy() {
    await Promise.all([this.generations.close(), this.renders.close(), this.media.close()]);
  }
}

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  private readonly transport?: Transporter;
  /** Derniers e-mails envoyés (utile en développement et pour les tests automatisés). */
  readonly outbox: { to: string; subject: string; text: string }[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.SMTP_URL) this.transport = createTransport(env.SMTP_URL);
  }

  async send(to: string, subject: string, text: string) {
    this.outbox.push({ to, subject, text });
    if (this.outbox.length > 50) this.outbox.shift();
    if (this.transport) {
      await this.transport.sendMail({ from: this.env.MAIL_FROM, to, subject, text });
    } else if (this.env.NODE_ENV === 'development') {
      // Pas de SMTP en développement : l'e-mail (et ses liens) est affiché dans les logs.
      this.logger.log(`E-mail pour ${to} — ${subject}\n${text}`);
    } else if (this.env.NODE_ENV === 'production') {
      // Jamais de lien à jeton dans les journaux de production.
      this.logger.warn(`SMTP_URL non configuré : e-mail « ${subject} » non envoyé`);
    }
  }
}

export interface AuditEntry {
  actorId?: string | null;
  organizationId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}
  async log(entry: AuditEntry) {
    try {
      await this.prisma.auditLog.create({ data: { ...entry, metadata: entry.metadata ?? {} } });
    } catch (err) {
      // L'audit ne doit jamais faire échouer l'action métier.
      this.logger.error(`Échec d'écriture du journal d'audit : ${(err as Error).message}`);
    }
  }
}

@Injectable()
export class SettingsService {
  private cache = new Map<string, { value: unknown; at: number }>();
  constructor(private readonly prisma: PrismaService) {}
  async get<T>(key: string, fallback: T): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 30_000) return hit.value as T;
    const row = await this.prisma.systemConfig.findUnique({ where: { key } });
    const value = (row?.value ?? fallback) as T;
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }
  async set(key: string, value: Prisma.InputJsonValue) {
    await this.prisma.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
    this.cache.delete(key);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ENV],
      useFactory: (env: Env) => new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null }),
    },
    { provide: STORAGE, inject: [ENV], useFactory: (env: Env): StorageDriver => createStorage(env) },
    QueueService,
    MailService,
    AuditService,
    SettingsService,
  ],
  exports: [REDIS, STORAGE, QueueService, MailService, AuditService, SettingsService],
})
export class InfraModule implements OnModuleDestroy {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}
  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }
}
