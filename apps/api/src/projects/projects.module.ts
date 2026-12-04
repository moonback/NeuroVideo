import { Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Prisma, User } from '@neurovideo/database';
import { createProjectSchema, projectQuerySchema, updateProjectSchema, WsEvent } from '@neurovideo/shared';
import { z } from 'zod';
import { ClientInfo, CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { ClientMeta, OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { AuditService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

const projectSelect = {
  id: true,
  name: true,
  description: true,
  status: true,
  aspectRatio: true,
  fps: true,
  workspaceId: true,
  thumbnailKey: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, name: true } },
  _count: { select: { media: true, generations: true, renderJobs: true } },
} satisfies Prisma.ProjectSelect;

@ApiTags('Projets')
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  private async assertWorkspace(orgId: string, workspaceId?: string | null) {
    if (!workspaceId) return;
    const ws = await this.prisma.workspace.findFirst({ where: { id: workspaceId, organizationId: orgId, deletedAt: null } });
    if (!ws) throw new NotFoundException('Espace de travail introuvable');
  }

  @Get()
  @OrgRoles('VIEWER')
  @ApiZodQuery(projectQuerySchema)
  async list(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(projectQuerySchema)) q: z.infer<typeof projectQuerySchema>) {
    const where: Prisma.ProjectWhereInput = {
      organizationId: org.id,
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.search ? { name: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.project.findMany({ where, select: projectSelect, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.project.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Post()
  @OrgRoles('EDITOR')
  @ApiZodBody(createProjectSchema)
  async create(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Body(new ZodPipe(createProjectSchema)) body: z.infer<typeof createProjectSchema>,
    @ClientInfo() client: ClientMeta,
  ) {
    await this.assertWorkspace(org.id, body.workspaceId);
    const project = await this.prisma.project.create({ data: { ...body, organizationId: org.id, createdById: user.id }, select: projectSelect });
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'project.create', targetType: 'project', targetId: project.id, ...client });
    return project;
  }

  @Get(':id')
  @OrgRoles('VIEWER')
  async get(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const project = await this.prisma.project.findFirst({ where: { id, organizationId: org.id, deletedAt: null }, select: projectSelect });
    if (!project) throw new NotFoundException('Projet introuvable');
    return project;
  }

  @Patch(':id')
  @OrgRoles('EDITOR')
  @ApiZodBody(updateProjectSchema)
  async update(@CurrentOrg() org: OrgContext, @Param('id') id: string, @Body(new ZodPipe(updateProjectSchema)) body: z.infer<typeof updateProjectSchema>) {
    await this.get(org, id);
    await this.assertWorkspace(org.id, body.workspaceId);
    const project = await this.prisma.project.update({ where: { id }, data: body, select: projectSelect });
    this.realtime.toOrg(org.id, WsEvent.PROJECT_UPDATED, { projectId: id });
    return project;
  }

  @Delete(':id')
  @OrgRoles('EDITOR')
  async remove(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('id') id: string, @ClientInfo() client: ClientMeta) {
    const res = await this.prisma.project.updateMany({ where: { id, organizationId: org.id, deletedAt: null }, data: { deletedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('Projet introuvable');
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'project.delete', targetType: 'project', targetId: id, ...client });
    return { ok: true };
  }
}

@Module({ controllers: [ProjectsController] })
export class ProjectsModule {}
