import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Module, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { encryptSecret } from '@neurovideo/configuration';
import { applyCreditEntry, Prisma, type User } from '@neurovideo/database';
import {
  adminCreditAdjustmentSchema,
  adminModelSchema,
  adminProviderSchema,
  adminSystemConfigSchema,
  adminUpdateUserSchema,
  paginationSchema,
} from '@neurovideo/shared';
import { z } from 'zod';
import { AuthModule, AuthService } from '../auth/auth.module';
import { ClientInfo, CurrentUser, GlobalRoles } from '../common/decorators';
import { publicUser, type ClientMeta } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, SettingsService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';

const searchSchema = paginationSchema.extend({ search: z.string().trim().max(120).optional() });
const generationsSchema = paginationSchema.extend({
  status: z.enum(['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED']).optional(),
  organizationId: z.string().max(64).optional(),
});
const modelsSchema = searchSchema.extend({ category: z.enum(['TEXT', 'IMAGE', 'VIDEO', 'AUDIO']).optional() });
const orgUpdateSchema = z.object({ suspended: z.boolean() });

function page<T>(items: T[], total: number, q: { page: number; pageSize: number }) {
  return { items, total, page: q.page, pageSize: q.pageSize };
}

@ApiTags('Administration')
@GlobalRoles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('stats')
  async stats() {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [users, organizations, generations, byStatus, revenue, consumed, providerCost, renders] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.organization.count({ where: { deletedAt: null } }),
      this.prisma.generation.count(),
      this.prisma.generation.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.invoice.aggregate({ where: { status: 'paid' }, _sum: { amountCents: true } }),
      this.prisma.creditTransaction.aggregate({ where: { type: 'CONSUMPTION', createdAt: { gte: since } }, _sum: { amount: true } }),
      this.prisma.generationUsage.aggregate({ where: { createdAt: { gte: since } }, _sum: { providerCostUsd: true } }),
      this.prisma.renderJob.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    ]);
    return {
      users,
      organizations,
      generations,
      generations30d: Object.fromEntries(byStatus.map((g) => [g.status, g._count._all])),
      renders30d: Object.fromEntries(renders.map((g) => [g.status, g._count._all])),
      revenueCents: revenue._sum.amountCents ?? 0,
      creditsConsumed30d: -(consumed._sum.amount ?? 0),
      providerCostUsd30d: providerCost._sum.providerCostUsd?.toString() ?? '0',
    };
  }

  @Get('users')
  @ApiZodQuery(searchSchema)
  async users(@Query(new ZodPipe(searchSchema)) q: z.infer<typeof searchSchema>) {
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(q.search ? { OR: [{ email: { contains: q.search, mode: 'insensitive' } }, { name: { contains: q.search, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, include: { _count: { select: { memberships: true, generations: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.user.count({ where }),
    ]);
    return page(
      items.map((u) => ({ ...publicUser(u), suspended: Boolean(u.suspendedAt), lastLoginAt: u.lastLoginAt, organizations: u._count.memberships, generations: u._count.generations })),
      total,
      q,
    );
  }

  @Patch('users/:id')
  @ApiZodBody(adminUpdateUserSchema)
  async updateUser(@CurrentUser() actor: User, @Param('id') id: string, @Body(new ZodPipe(adminUpdateUserSchema)) body: z.infer<typeof adminUpdateUserSchema>, @ClientInfo() client: ClientMeta) {
    if (id === actor.id) throw new ForbiddenException('Vous ne pouvez pas modifier votre propre compte depuis l’administration');
    const target = await this.prisma.user.findFirst({ where: { id, deletedAt: null } });
    if (!target) throw new NotFoundException('Utilisateur introuvable');
    if ((body.role || target.role === 'SUPER_ADMIN') && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException('Réservé aux super-administrateurs');
    const updated = await this.prisma.user.update({
      where: { id },
      data: { role: body.role, suspendedAt: body.suspended === undefined ? undefined : body.suspended ? new Date() : null },
    });
    if (body.suspended) await this.auth.revokeAllSessions(id);
    await this.audit.log({ actorId: actor.id, action: 'admin.user.update', targetType: 'user', targetId: id, ...client, metadata: body });
    return { ...publicUser(updated), suspended: Boolean(updated.suspendedAt) };
  }

  @Get('organizations')
  @ApiZodQuery(searchSchema)
  async organizations(@Query(new ZodPipe(searchSchema)) q: z.infer<typeof searchSchema>) {
    const where: Prisma.OrganizationWhereInput = { deletedAt: null, ...(q.search ? { name: { contains: q.search, mode: 'insensitive' } } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.organization.findMany({
        where,
        include: { creditAccount: true, subscription: true, _count: { select: { members: true, projects: true, generations: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.organization.count({ where }),
    ]);
    return page(
      items.map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        suspended: Boolean(o.suspendedAt),
        plan: o.subscription?.plan ?? 'free',
        credits: { balance: o.creditAccount?.balance ?? 0, reserved: o.creditAccount?.reserved ?? 0 },
        counts: o._count,
        createdAt: o.createdAt,
      })),
      total,
      q,
    );
  }

  @Patch('organizations/:id')
  @ApiZodBody(orgUpdateSchema)
  async updateOrganization(@CurrentUser() actor: User, @Param('id') id: string, @Body(new ZodPipe(orgUpdateSchema)) body: z.infer<typeof orgUpdateSchema>, @ClientInfo() client: ClientMeta) {
    const res = await this.prisma.organization.updateMany({ where: { id, deletedAt: null }, data: { suspendedAt: body.suspended ? new Date() : null } });
    if (res.count === 0) throw new NotFoundException('Organisation introuvable');
    await this.audit.log({ actorId: actor.id, organizationId: id, action: 'admin.org.update', ...client, metadata: body });
    return { ok: true };
  }

  @Post('credits/adjust')
  @ApiZodBody(adminCreditAdjustmentSchema)
  async adjust(@CurrentUser() actor: User, @Body(new ZodPipe(adminCreditAdjustmentSchema)) body: z.infer<typeof adminCreditAdjustmentSchema>, @ClientInfo() client: ClientMeta) {
    const org = await this.prisma.organization.findFirst({ where: { id: body.organizationId, deletedAt: null } });
    if (!org) throw new NotFoundException('Organisation introuvable');
    if (body.type !== 'ADJUSTMENT' && body.amount < 0) throw new BadRequestException('Seul un ajustement peut être négatif');
    const { transaction } = await applyCreditEntry(this.prisma, {
      organizationId: org.id,
      type: body.type,
      amount: body.amount,
      idempotencyKey: `admin:${randomUUID()}`,
      description: body.reason,
      createdById: actor.id,
      requireAvailable: body.amount < 0 ? -body.amount : undefined,
    });
    await this.audit.log({ actorId: actor.id, organizationId: org.id, action: 'admin.credits.adjust', targetType: 'creditTransaction', targetId: transaction.id, ...client, metadata: { amount: body.amount, type: body.type } });
    return { transactionId: transaction.id, balance: transaction.balanceAfter, reserved: transaction.reservedAfter };
  }

  @Get('generations')
  @ApiZodQuery(generationsSchema)
  async generations(@Query(new ZodPipe(generationsSchema)) q: z.infer<typeof generationsSchema>) {
    const where: Prisma.GenerationWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.organizationId ? { organizationId: q.organizationId } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.generation.findMany({
        where,
        select: {
          id: true,
          type: true,
          status: true,
          error: true,
          estimatedCredits: true,
          actualCredits: true,
          createdAt: true,
          completedAt: true,
          organization: { select: { id: true, name: true } },
          user: { select: { id: true, email: true } },
          model: { select: { name: true, externalId: true } },
          provider: { select: { slug: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.generation.count({ where }),
    ]);
    return page(items, total, q);
  }

  @Get('providers')
  async providers() {
    const providers = await this.prisma.aIProvider.findMany({ include: { _count: { select: { models: true, generations: true } } }, orderBy: { name: 'asc' } });
    return providers.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      type: p.type,
      enabled: p.enabled,
      platformKey: p.keyLast4 ? `••••${p.keyLast4}` : null,
      environmentKey: p.slug === 'openrouter' && Boolean(this.env.OPENROUTER_API_KEY),
      catalogSyncedAt: p.catalogSyncedAt,
      counts: p._count,
    }));
  }

  @Patch('providers/:slug')
  @ApiZodBody(adminProviderSchema)
  async updateProvider(@CurrentUser() actor: User, @Param('slug') slug: string, @Body(new ZodPipe(adminProviderSchema)) body: z.infer<typeof adminProviderSchema>, @ClientInfo() client: ClientMeta) {
    const provider = await this.prisma.aIProvider.findUnique({ where: { slug } });
    if (!provider) throw new NotFoundException('Fournisseur introuvable');
    await this.prisma.aIProvider.update({
      where: { id: provider.id },
      data: {
        enabled: body.enabled,
        ...(body.apiKey ? { encryptedApiKey: encryptSecret(body.apiKey, this.env.ENCRYPTION_KEY), keyLast4: body.apiKey.slice(-4) } : {}),
      },
    });
    await this.audit.log({ actorId: actor.id, action: 'admin.provider.update', targetType: 'provider', targetId: slug, ...client, metadata: { enabled: body.enabled ?? null, keyChanged: Boolean(body.apiKey) } });
    return { ok: true };
  }

  @Get('models')
  @ApiZodQuery(modelsSchema)
  async models(@Query(new ZodPipe(modelsSchema)) q: z.infer<typeof modelsSchema>) {
    const where: Prisma.AIModelWhereInput = {
      ...(q.category ? { category: q.category } : {}),
      ...(q.search ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { externalId: { contains: q.search, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.aIModel.findMany({
        where,
        select: { id: true, externalId: true, name: true, vendor: true, category: true, status: true, enabled: true, syncedAt: true, provider: { select: { slug: true } } },
        orderBy: [{ category: 'asc' }, { name: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.aIModel.count({ where }),
    ]);
    return page(items, total, q);
  }

  @Patch('models/:id')
  @ApiZodBody(adminModelSchema)
  async updateModel(@CurrentUser() actor: User, @Param('id') id: string, @Body(new ZodPipe(adminModelSchema)) body: z.infer<typeof adminModelSchema>, @ClientInfo() client: ClientMeta) {
    const res = await this.prisma.aIModel.updateMany({ where: { id }, data: { enabled: body.enabled } });
    if (res.count === 0) throw new NotFoundException('Modèle introuvable');
    await this.audit.log({ actorId: actor.id, action: 'admin.model.update', targetType: 'model', targetId: id, ...client, metadata: body });
    return { ok: true };
  }

  @Get('costs')
  async costs() {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await this.prisma.$queryRaw<{ provider: string; organization: string; generations: bigint; credits: bigint; cost: Prisma.Decimal | null }[]>(Prisma.sql`
      SELECT p.slug AS provider, o.name AS organization, count(*)::bigint AS generations,
             coalesce(sum(u.credits), 0)::bigint AS credits, sum(u."providerCostUsd") AS cost
      FROM "GenerationUsage" u
      JOIN "Generation" g ON g.id = u."generationId"
      JOIN "AIProvider" p ON p.id = g."providerId"
      JOIN "Organization" o ON o.id = u."organizationId"
      WHERE u."createdAt" >= ${since}
      GROUP BY p.slug, o.name ORDER BY credits DESC LIMIT 200`);
    return rows.map((r) => ({ provider: r.provider, organization: r.organization, generations: Number(r.generations), credits: Number(r.credits), providerCostUsd: r.cost?.toString() ?? null }));
  }

  @Get('audit-logs')
  @ApiZodQuery(searchSchema)
  async auditLogs(@Query(new ZodPipe(searchSchema)) q: z.infer<typeof searchSchema>) {
    const where: Prisma.AuditLogWhereInput = q.search ? { action: { contains: q.search } } : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        include: { actor: { select: { id: true, email: true } }, organization: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return page(items, total, q);
  }

  @Get('provider-calls')
  @ApiZodQuery(paginationSchema)
  async providerCalls(@Query(new ZodPipe(paginationSchema)) q: z.infer<typeof paginationSchema>) {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.providerCallLog.findMany({
        include: { provider: { select: { slug: true } }, organization: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.providerCallLog.count(),
    ]);
    return page(items, total, q);
  }

  @Get('config')
  config() {
    return this.prisma.systemConfig.findMany({ orderBy: { key: 'asc' } });
  }

  @Put('config')
  @GlobalRoles('SUPER_ADMIN')
  @ApiZodBody(adminSystemConfigSchema)
  async setConfig(@CurrentUser() actor: User, @Body(new ZodPipe(adminSystemConfigSchema)) body: z.infer<typeof adminSystemConfigSchema>, @ClientInfo() client: ClientMeta) {
    if (body.value === undefined) throw new BadRequestException('Valeur requise');
    await this.settings.set(body.key, body.value as Prisma.InputJsonValue);
    await this.audit.log({ actorId: actor.id, action: 'admin.config.set', targetType: 'config', targetId: body.key, ...client });
    return { ok: true };
  }
}

@Module({ imports: [AuthModule], controllers: [AdminController] })
export class AdminModule {}
