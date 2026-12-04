import { BadRequestException, Body, Controller, Get, HttpCode, Logger, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { finalizeCredits, reserveCredits, type Prisma, type RenderJob, type User } from '@neurovideo/database';
import { projectDuration } from '@neurovideo/editor-core';
import { idSchema, paginationSchema, renderRequestSchema, WsEvent } from '@neurovideo/shared';
import { z } from 'zod';
import { CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { EditorModule, EditorService } from '../editor/editor.module';
import { QueueService, SettingsService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

const RESOLUTION_FACTOR: Record<string, number> = { '720p': 1, '1080p': 1, '4k': 2 };

/** Coût d'un export : forfait par minute entamée (×2 en 4K). */
export function renderCost(durationSeconds: number, perMinute: number, resolution: string) {
  return Math.max(1, Math.ceil(durationSeconds / 60) * perMinute * (RESOLUTION_FACTOR[resolution] ?? 1));
}

function serialize(job: RenderJob) {
  return {
    id: job.id,
    projectId: job.projectId,
    status: job.status,
    progress: job.progress,
    resolution: job.resolution,
    error: job.error,
    durationSeconds: job.durationSeconds,
    renderTimeMs: job.renderTimeMs,
    outputMediaId: job.outputMediaId,
    outputUrl: job.outputMediaId ? `/api/media/${job.outputMediaId}/file?download=1` : null,
    cancelRequested: job.cancelRequested,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  };
}

const listSchema = paginationSchema.extend({ projectId: idSchema.optional() });

@ApiTags('Rendu')
@Controller('render')
export class RenderingController {
  private readonly logger = new Logger('Rendering');

  constructor(
    private readonly prisma: PrismaService,
    private readonly editor: EditorService,
    private readonly queues: QueueService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeService,
  ) {}

  @Post()
  @OrgRoles('EDITOR')
  @ApiZodBody(renderRequestSchema)
  async create(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(renderRequestSchema)) body: z.infer<typeof renderRequestSchema>) {
    const idempotencyKey = body.idempotencyKey ?? randomUUID();
    const existing = await this.prisma.renderJob.findUnique({ where: { organizationId_idempotencyKey: { organizationId: org.id, idempotencyKey } } });
    if (existing) return serialize(existing);

    const { project, revision } = await this.editor.load(org.id, body.projectId);
    const duration = projectDuration(project);
    if (duration <= 0) throw new BadRequestException('La timeline est vide : ajoutez au moins un clip avant d’exporter');
    if (revision === 0) throw new BadRequestException('Enregistrez le projet avant de l’exporter');
    const perMinute = await this.settings.get<number>('credits.render.perMinute', 5);
    const cost = renderCost(duration, perMinute, body.resolution);

    let job = await this.prisma.renderJob.create({
      data: { organizationId: org.id, projectId: body.projectId, userId: user.id, resolution: body.resolution, editorRevision: revision, idempotencyKey, durationSeconds: duration },
    });
    try {
      await reserveCredits(this.prisma, { organizationId: org.id, amount: cost, kind: 'render', refId: job.id, userId: user.id, description: `Réservation — export ${body.resolution}` });
    } catch (err) {
      await this.prisma.renderJob.delete({ where: { id: job.id } }).catch(() => undefined);
      throw err;
    }
    try {
      await this.queues.enqueueRender(job.id);
    } catch (err) {
      this.logger.error(`Mise en file impossible : ${(err as Error).message}`);
      await finalizeCredits(this.prisma, { organizationId: org.id, kind: 'render', refId: job.id, charge: 0, description: 'Libération — mise en file impossible' });
      job = await this.prisma.renderJob.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'File de rendu indisponible' } });
    }
    return { ...serialize(job), estimatedCredits: cost };
  }

  @Get()
  @OrgRoles('VIEWER')
  @ApiZodQuery(listSchema)
  async list(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>) {
    const where: Prisma.RenderJobWhereInput = { organizationId: org.id, ...(q.projectId ? { projectId: q.projectId } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.renderJob.findMany({ where, include: { project: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.renderJob.count({ where }),
    ]);
    return { items: items.map((j) => ({ ...serialize(j), project: j.project })), total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @OrgRoles('VIEWER')
  async get(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const job = await this.prisma.renderJob.findFirst({ where: { id, organizationId: org.id } });
    if (!job) throw new NotFoundException('Rendu introuvable');
    return serialize(job);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @OrgRoles('EDITOR')
  async cancel(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const job = await this.prisma.renderJob.findFirst({ where: { id, organizationId: org.id } });
    if (!job) throw new NotFoundException('Rendu introuvable');
    if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) return serialize(job);
    const removed = await this.queues.removeIfWaiting(this.queues.renders, id);
    if (removed) {
      const res = await this.prisma.renderJob.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'CANCELLED', cancelRequested: true, completedAt: new Date() } });
      if (res.count) await finalizeCredits(this.prisma, { organizationId: org.id, kind: 'render', refId: id, charge: 0, description: 'Libération — export annulé' });
    } else {
      // En cours : le worker interrompt FFmpeg, nettoie et libère les crédits.
      await this.prisma.renderJob.update({ where: { id }, data: { cancelRequested: true } });
    }
    const fresh = serialize(await this.prisma.renderJob.findUniqueOrThrow({ where: { id } }));
    this.realtime.toOrg(org.id, fresh.status === 'CANCELLED' ? WsEvent.RENDER_FAILED : WsEvent.RENDER_PROGRESS, fresh);
    return fresh;
  }
}

@Module({ imports: [EditorModule], controllers: [RenderingController] })
export class RenderingModule {}
