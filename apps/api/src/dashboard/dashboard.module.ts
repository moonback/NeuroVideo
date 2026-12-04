import { Controller, Get, Inject, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import { getCreditBalance, Prisma } from '@neurovideo/database';
import { CurrentOrg, OrgRoles, Public } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { REDIS } from '../infra/infra.module';
import { serializeMedia } from '../media/media.module';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('Tableau de bord')
@Controller()
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Statistiques calculées uniquement à partir des données réelles de l'organisation. */
  @Get('dashboard')
  @OrgRoles('VIEWER')
  async dashboard(@CurrentOrg() org: OrgContext) {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const orgId = org.id;
    const [credits, projects, mediaCount, storage, generationsByStatus, consumed, activeRenders, recentProjects, recentGenerations, recentMedia, daily, videosGenerated, inProgress, renders, activity] =
      await Promise.all([
        getCreditBalance(this.prisma, orgId),
        this.prisma.project.count({ where: { organizationId: orgId, deletedAt: null } }),
        this.prisma.mediaAsset.count({ where: { organizationId: orgId, deletedAt: null } }),
        this.prisma.mediaAsset.aggregate({ where: { organizationId: orgId, deletedAt: null }, _sum: { size: true } }),
        this.prisma.generation.groupBy({ by: ['status'], where: { organizationId: orgId, createdAt: { gte: since } }, _count: { _all: true } }),
        this.prisma.creditTransaction.aggregate({ where: { organizationId: orgId, type: 'CONSUMPTION', createdAt: { gte: since } }, _sum: { amount: true } }),
        this.prisma.renderJob.count({ where: { organizationId: orgId, status: { in: ['QUEUED', 'PROCESSING'] } } }),
        this.prisma.project.findMany({
          where: { organizationId: orgId, deletedAt: null },
          select: { id: true, name: true, status: true, aspectRatio: true, updatedAt: true },
          orderBy: { updatedAt: 'desc' },
          take: 6,
        }),
        this.prisma.generation.findMany({
          where: { organizationId: orgId },
          select: { id: true, type: true, status: true, prompt: true, progress: true, createdAt: true, model: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 6,
        }),
        this.prisma.mediaAsset.findMany({ where: { organizationId: orgId, deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 8 }),
        this.prisma.$queryRaw<{ day: Date; count: bigint }[]>(Prisma.sql`
          SELECT date_trunc('day', "createdAt") AS day, count(*)::bigint AS count
          FROM "Generation" WHERE "organizationId" = ${orgId} AND "createdAt" >= ${new Date(Date.now() - 14 * 86_400_000)}
          GROUP BY 1 ORDER BY 1`),
        this.prisma.generation.count({ where: { organizationId: orgId, type: 'VIDEO', status: 'COMPLETED' } }),
        this.prisma.generation.count({ where: { organizationId: orgId, status: { in: ['PENDING', 'QUEUED', 'PROCESSING'] } } }),
        this.prisma.renderJob.aggregate({ where: { organizationId: orgId, status: 'COMPLETED' }, _sum: { renderTimeMs: true }, _count: { _all: true } }),
        this.prisma.auditLog.findMany({
          where: { organizationId: orgId },
          select: { id: true, action: true, targetType: true, createdAt: true, actor: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 8,
        }),
      ]);
    return {
      credits,
      counts: {
        projects,
        media: mediaCount,
        activeRenders,
        storageBytes: Number(storage._sum.size ?? 0),
        videosGenerated,
        generationsInProgress: inProgress,
        rendersCompleted: renders._count._all,
        renderTimeMs: renders._sum.renderTimeMs ?? 0,
      },
      generations30d: Object.fromEntries(generationsByStatus.map((g) => [g.status, g._count._all])),
      creditsConsumed30d: -(consumed._sum.amount ?? 0),
      generationsPerDay: daily.map((d) => ({ day: d.day.toISOString().slice(0, 10), count: Number(d.count) })),
      recentProjects,
      recentGenerations,
      recentMedia: recentMedia.map(serializeMedia),
      activity,
    };
  }

  @Public()
  @Get('health')
  async health() {
    const checks = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
      this.redis.ping().then((r) => r === 'PONG').catch(() => false),
    ]);
    const result = { status: checks.every(Boolean) ? 'ok' : 'degraded', database: checks[0], redis: checks[1] };
    if (result.status !== 'ok') throw new ServiceUnavailableException(result);
    return result;
  }
}

@Module({ controllers: [DashboardController] })
export class DashboardModule {}
