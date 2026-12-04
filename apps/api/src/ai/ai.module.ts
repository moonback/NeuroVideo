import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  ServiceUnavailableException,
  type OnModuleInit,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { encryptSecret, maskSecret } from '@neurovideo/configuration';
import { recordProviderCall, resolveProviderApiKey, type AIProvider, type Prisma, type User } from '@neurovideo/database';
import { ProviderRegistry, type AIProviderAdapter, type OpenRouterOptions, type ProviderContext } from '@neurovideo/provider-adapters';
import { ModelCategory, paginationSchema, providerKeySchema } from '@neurovideo/shared';
import { z } from 'zod';
import { ClientInfo, CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { ClientMeta, OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, SettingsService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';

const PROVIDER_TYPES: Record<string, AIProvider['type']> = { openrouter: 'OPENROUTER', mock: 'MOCK' };

/** Registre des fournisseurs + lignes AIProvider correspondantes en base. */
@Injectable()
export class ProvidersService implements OnModuleInit {
  readonly registry: ProviderRegistry;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.registry = new ProviderRegistry({
      openrouter: { origin: env.OPENROUTER_API_ORIGIN as OpenRouterOptions['origin'], appUrl: env.FRONTEND_URL },
      enableMock: env.ENABLE_MOCK_PROVIDER,
      nodeEnv: env.NODE_ENV,
    });
  }

  async onModuleInit() {
    for (const adapter of this.registry.list()) {
      await this.prisma.aIProvider.upsert({
        where: { slug: adapter.slug },
        create: { slug: adapter.slug, name: adapter.name, type: PROVIDER_TYPES[adapter.slug] ?? 'DIRECT_VIDEO' },
        update: {},
      });
    }
  }

  async getProvider(slug: string) {
    const provider = await this.prisma.aIProvider.findUnique({ where: { slug } });
    const adapter = this.registry.get(slug);
    if (!provider || !adapter) throw new NotFoundException('Fournisseur introuvable');
    return { provider, adapter };
  }

  /** Contexte d'appel : clé déchiffrée en mémoire + journalisation des appels. */
  async context(provider: AIProvider, organizationId: string | null, operation?: string): Promise<ProviderContext & { keySource: string }> {
    const { apiKey, source } = await resolveProviderApiKey(this.prisma, {
      organizationId,
      provider,
      encryptionKey: this.env.ENCRYPTION_KEY,
      envKeys: { openrouter: this.env.OPENROUTER_API_KEY },
    });
    return {
      apiKey,
      keySource: source,
      onCall: (log) =>
        void recordProviderCall(this.prisma, { providerId: provider.id, organizationId, ...log, operation: operation ?? log.operation }),
    };
  }
}

/** Catalogue des modèles : synchronisé depuis les fournisseurs, mis en cache en base. */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger('Catalog');
  private inflight = new Map<string, Promise<number>>();
  private failedAt = new Map<string, { at: number; message: string }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProvidersService,
    private readonly settings: SettingsService,
  ) {}

  async sync(slug: string, organizationId: string | null, force = false): Promise<number> {
    const { provider, adapter } = await this.providers.getProvider(slug);
    if (!provider.enabled) return 0;
    const cacheMinutes = await this.settings.get<number>('catalog.cacheMinutes', 60);
    if (!force && provider.catalogSyncedAt && Date.now() - provider.catalogSyncedAt.getTime() < cacheMinutes * 60_000) return -1;
    // Après un échec, pas de nouvelle tentative automatique avant 5 minutes (le bouton « Rafraîchir » force).
    const failed = this.failedAt.get(slug);
    if (!force && failed && Date.now() - failed.at < 5 * 60_000) throw new Error(failed.message);
    const running = this.inflight.get(slug);
    if (running) return running;
    const job = this.doSync(provider, adapter, organizationId)
      .then((n) => (this.failedAt.delete(slug), n))
      .catch((err: Error) => {
        this.failedAt.set(slug, { at: Date.now(), message: err.message });
        throw err;
      })
      .finally(() => this.inflight.delete(slug));
    this.inflight.set(slug, job);
    return job;
  }

  private async doSync(provider: AIProvider, adapter: AIProviderAdapter, organizationId: string | null) {
    const ctx = await this.providers.context(provider, organizationId, 'catalog.sync');
    const models = await adapter.listModels(ctx);
    const now = new Date();
    for (const m of models) {
      const data = {
        name: m.name,
        vendor: m.vendor,
        description: m.description ?? null,
        capabilities: m.capabilities as unknown as Prisma.InputJsonValue,
        pricing: (m.pricing ?? undefined) as Prisma.InputJsonValue | undefined,
        status: m.status,
        syncedAt: now,
      };
      await this.prisma.aIModel.upsert({
        where: { providerId_externalId_category: { providerId: provider.id, externalId: m.id, category: m.category } },
        create: { providerId: provider.id, externalId: m.id, category: m.category, ...data },
        update: data,
      });
    }
    // Les modèles retirés par le fournisseur ne sont jamais présentés comme disponibles.
    await this.prisma.aIModel.updateMany({ where: { providerId: provider.id, syncedAt: { lt: now } }, data: { status: 'unavailable' } });
    await this.prisma.aIProvider.update({ where: { id: provider.id }, data: { catalogSyncedAt: now } });
    this.logger.log(`${provider.slug} : ${models.length} modèles synchronisés`);
    return models.length;
  }

  /** Synchronise les fournisseurs dont le cache a expiré ; les erreurs sont renvoyées, pas masquées. */
  async ensureFresh(organizationId: string | null) {
    const errors: { provider: string; message: string }[] = [];
    for (const adapter of this.providers.registry.list()) {
      try {
        await this.sync(adapter.slug, organizationId);
      } catch (err) {
        errors.push({ provider: adapter.slug, message: (err as Error).message });
      }
    }
    return errors;
  }
}

const modelQuerySchema = paginationSchema.extend({
  category: z.enum(['TEXT', 'IMAGE', 'VIDEO', 'AUDIO']).optional(),
  provider: z.string().max(50).optional(),
  search: z.string().trim().max(120).optional(),
  capability: z.enum(['textToVideo', 'imageToVideo', 'videoToVideo', 'audioGeneration', 'negativePrompt', 'seed']).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
const defaultsSchema = z.object({
  defaultTextModelId: z.string().max(64).nullable().optional(),
  defaultImageModelId: z.string().max(64).nullable().optional(),
  defaultVideoModelId: z.string().max(64).nullable().optional(),
  defaultAudioModelId: z.string().max(64).nullable().optional(),
});
const DEFAULT_CATEGORY: Record<keyof z.infer<typeof defaultsSchema>, ModelCategory> = {
  defaultTextModelId: 'TEXT',
  defaultImageModelId: 'IMAGE',
  defaultVideoModelId: 'VIDEO',
  defaultAudioModelId: 'AUDIO',
};

@ApiTags('IA — fournisseurs et modèles')
@Controller('ai')
export class AiController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProvidersService,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('providers')
  @OrgRoles('VIEWER')
  async listProviders(@CurrentOrg() org: OrgContext) {
    const providers = await this.prisma.aIProvider.findMany({
      where: { slug: { in: this.providers.registry.list().map((a) => a.slug) } },
      include: { configs: { where: { organizationId: org.id } }, _count: { select: { models: { where: { enabled: true, status: 'available' } } } } },
      orderBy: { name: 'asc' },
    });
    return providers.map((p) => {
      const config = p.configs[0];
      const adapter = this.providers.registry.require(p.slug);
      return {
        slug: p.slug,
        name: p.name,
        type: p.type,
        enabled: p.enabled,
        requiresApiKey: adapter.requiresApiKey,
        categories: adapter.categories,
        catalogSyncedAt: p.catalogSyncedAt,
        modelCount: p._count.models,
        organizationKey: config?.keyLast4 ? maskSecret(`xxxx${config.keyLast4}`) : null,
        platformKeyAvailable: Boolean(p.encryptedApiKey || (p.slug === 'openrouter' && this.env.OPENROUTER_API_KEY)),
        defaults: {
          defaultTextModelId: config?.defaultTextModelId ?? null,
          defaultImageModelId: config?.defaultImageModelId ?? null,
          defaultVideoModelId: config?.defaultVideoModelId ?? null,
          defaultAudioModelId: config?.defaultAudioModelId ?? null,
        },
        lastTest: config?.lastTestedAt ? { at: config.lastTestedAt, ok: config.lastTestOk, message: config.lastTestMessage } : null,
      };
    });
  }

  @Put('providers/:slug/key')
  @OrgRoles('ADMIN')
  @ApiZodBody(providerKeySchema)
  async setKey(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Param('slug') slug: string,
    @Body(new ZodPipe(providerKeySchema)) body: z.infer<typeof providerKeySchema>,
    @ClientInfo() client: ClientMeta,
  ) {
    const { provider } = await this.providers.getProvider(slug);
    const data = { encryptedApiKey: encryptSecret(body.apiKey, this.env.ENCRYPTION_KEY), keyLast4: body.apiKey.slice(-4), lastTestedAt: null, lastTestOk: null, lastTestMessage: null };
    await this.prisma.aIConfiguration.upsert({
      where: { organizationId_providerId: { organizationId: org.id, providerId: provider.id } },
      create: { organizationId: org.id, providerId: provider.id, ...data },
      update: data,
    });
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'ai.key.set', targetType: 'provider', targetId: slug, ...client });
    return { ok: true, organizationKey: maskSecret(body.apiKey) };
  }

  @Delete('providers/:slug/key')
  @OrgRoles('ADMIN')
  async deleteKey(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('slug') slug: string, @ClientInfo() client: ClientMeta) {
    const { provider } = await this.providers.getProvider(slug);
    await this.prisma.aIConfiguration.updateMany({
      where: { organizationId: org.id, providerId: provider.id },
      data: { encryptedApiKey: null, keyLast4: null, lastTestedAt: null, lastTestOk: null, lastTestMessage: null },
    });
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'ai.key.delete', targetType: 'provider', targetId: slug, ...client });
    return { ok: true };
  }

  @Post('providers/:slug/test')
  @HttpCode(200)
  @OrgRoles('ADMIN')
  async test(@CurrentOrg() org: OrgContext, @Param('slug') slug: string) {
    const { provider, adapter } = await this.providers.getProvider(slug);
    const ctx = await this.providers.context(provider, org.id, 'connection.test');
    if (adapter.requiresApiKey && !ctx.apiKey) return { ok: false, message: 'Aucune clé API configurée pour ce fournisseur', keySource: 'none' };
    let result: { ok: boolean; message: string; details?: Record<string, unknown> };
    try {
      result = await adapter.testConnection(ctx);
    } catch (err) {
      result = { ok: false, message: (err as Error).message };
    }
    await this.prisma.aIConfiguration.upsert({
      where: { organizationId_providerId: { organizationId: org.id, providerId: provider.id } },
      create: { organizationId: org.id, providerId: provider.id, lastTestedAt: new Date(), lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 500) },
      update: { lastTestedAt: new Date(), lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 500) },
    });
    return { ...result, keySource: ctx.keySource };
  }

  @Put('providers/:slug/defaults')
  @OrgRoles('ADMIN')
  @ApiZodBody(defaultsSchema)
  async setDefaults(@CurrentOrg() org: OrgContext, @Param('slug') slug: string, @Body(new ZodPipe(defaultsSchema)) body: z.infer<typeof defaultsSchema>) {
    const { provider } = await this.providers.getProvider(slug);
    for (const [field, category] of Object.entries(DEFAULT_CATEGORY) as [keyof typeof DEFAULT_CATEGORY, ModelCategory][]) {
      const id = body[field];
      if (!id) continue;
      const model = await this.prisma.aIModel.findFirst({ where: { id, providerId: provider.id, category, enabled: true } });
      if (!model) throw new BadRequestException(`Modèle par défaut invalide pour la catégorie ${category}`);
    }
    await this.prisma.aIConfiguration.upsert({
      where: { organizationId_providerId: { organizationId: org.id, providerId: provider.id } },
      create: { organizationId: org.id, providerId: provider.id, ...body },
      update: body,
    });
    return { ok: true };
  }

  @Get('models')
  @OrgRoles('VIEWER')
  @ApiZodQuery(modelQuerySchema)
  async models(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(modelQuerySchema)) q: z.infer<typeof modelQuerySchema>) {
    const syncErrors = await this.catalog.ensureFresh(org.id);
    const where: Prisma.AIModelWhereInput = {
      enabled: true,
      status: { in: ['available', 'deprecated'] },
      provider: { enabled: true, slug: q.provider ?? { in: this.providers.registry.list().map((a) => a.slug) } },
      ...(q.category ? { category: q.category } : {}),
      ...(q.search
        ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { externalId: { contains: q.search, mode: 'insensitive' } }, { vendor: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
      ...(q.capability ? { capabilities: { path: [q.capability], equals: true } } : {}),
    };
    const [items, total, syncedAt] = await this.prisma.$transaction([
      this.prisma.aIModel.findMany({
        where,
        include: { provider: { select: { slug: true, name: true } } },
        orderBy: [{ category: 'asc' }, { vendor: 'asc' }, { name: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.aIModel.count({ where }),
      this.prisma.aIProvider.findMany({ select: { slug: true, catalogSyncedAt: true } }),
    ]);
    return {
      items: items.map((m) => ({
        id: m.id,
        externalId: m.externalId,
        provider: m.provider,
        category: m.category,
        name: m.name,
        vendor: m.vendor,
        description: m.description,
        capabilities: m.capabilities,
        pricing: m.pricing,
        status: m.status,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
      syncedAt: Object.fromEntries(syncedAt.map((p) => [p.slug, p.catalogSyncedAt])),
      syncErrors,
    };
  }

  @Post('models/refresh')
  @HttpCode(200)
  @OrgRoles('ADMIN')
  async refresh(@CurrentOrg() org: OrgContext) {
    const results: Record<string, { ok: boolean; count?: number; error?: string }> = {};
    for (const adapter of this.providers.registry.list()) {
      try {
        results[adapter.slug] = { ok: true, count: await this.catalog.sync(adapter.slug, org.id, true) };
      } catch (err) {
        results[adapter.slug] = { ok: false, error: (err as Error).message };
      }
    }
    if (Object.values(results).every((r) => !r.ok)) throw new ServiceUnavailableException({ message: 'Impossible de rafraîchir le catalogue', results });
    return results;
  }

  @Get('calls')
  @OrgRoles('ADMIN')
  @ApiZodQuery(paginationSchema)
  async calls(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(paginationSchema)) q: z.infer<typeof paginationSchema>) {
    const where = { organizationId: org.id };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.providerCallLog.findMany({
        where,
        include: { provider: { select: { slug: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.providerCallLog.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}

@Module({ controllers: [AiController], providers: [ProvidersService, CatalogService], exports: [ProvidersService, CatalogService] })
export class AiModule {}
