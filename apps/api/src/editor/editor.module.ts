import { Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createEmptyProject,
  editorProjectSchema,
  EDITOR_SCHEMA_VERSION,
  parseEditorProject,
  projectFromRows,
  rowsFromProject,
  type EditorProject,
} from '@neurovideo/editor-core';
import type { Prisma, User } from '@neurovideo/database';
import { WsEvent } from '@neurovideo/shared';
import { z } from 'zod';
import { CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

const saveSchema = z.object({ revision: z.number().int().min(0), project: editorProjectSchema });
const versionSchema = z.object({ label: z.string().trim().max(120).optional() });

type Tx = Prisma.TransactionClient;

@Injectable()
export class EditorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  /** Projet de l'organisation (jamais d'accès inter-organisations). */
  async getProject(orgId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, organizationId: orgId, deletedAt: null } });
    if (!project) throw new NotFoundException('Projet introuvable');
    return project;
  }

  async load(orgId: string, projectId: string): Promise<{ revision: number; project: EditorProject; updatedAt: Date | null }> {
    const project = await this.getProject(orgId, projectId);
    return this.loadWith(this.prisma, project);
  }

  private async loadWith(db: Tx | PrismaService, project: { id: string; aspectRatio: string; fps: number }) {
    const state = await db.editorState.findUnique({ where: { projectId: project.id } });
    if (!state) return { revision: 0, project: createEmptyProject(project.aspectRatio, project.fps), updatedAt: null };
    const tracks = await db.track.findMany({ where: { projectId: project.id }, include: { clips: true }, orderBy: { position: 'asc' } });
    const editorProject = projectFromRows(state, tracks);
    return { revision: state.revision, project: editorProject, updatedAt: state.updatedAt };
  }

  /**
   * Enregistre l'état complet de la timeline. Verrou optimiste : la révision envoyée doit être la
   * révision courante, sinon 409 (un autre onglet ou un autre membre a modifié le projet).
   */
  async save(orgId: string, projectId: string, userId: string, revision: number, raw: unknown) {
    const project = await this.getProject(orgId, projectId);
    const data = parseEditorProject(raw);
    const mediaIds = [...new Set(data.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)).filter((id): id is string => Boolean(id)))];
    if (mediaIds.length) {
      const owned = await this.prisma.mediaAsset.count({ where: { id: { in: mediaIds }, organizationId: orgId, deletedAt: null } });
      if (owned !== mediaIds.length) throw new NotFoundException('Un média référencé est introuvable');
    }

    const next = await this.prisma.$transaction(async (tx) => {
      const settings = data.settings as unknown as Prisma.InputJsonValue;
      if (revision === 0) {
        const created = await tx.editorState.createMany({
          data: [{ projectId, schemaVersion: EDITOR_SCHEMA_VERSION, revision: 1, settings, updatedById: userId }],
          skipDuplicates: true,
        });
        if (created.count === 0) throw new ConflictException('Le projet a été modifié ailleurs. Rechargez la dernière version.');
      } else {
        const updated = await tx.editorState.updateMany({
          where: { projectId, revision },
          data: { revision: { increment: 1 }, settings, schemaVersion: EDITOR_SCHEMA_VERSION, updatedById: userId },
        });
        if (updated.count === 0) throw new ConflictException('Le projet a été modifié ailleurs. Rechargez la dernière version.');
      }
      await this.writeTracks(tx, projectId, data);
      await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date(), status: project.status === 'DRAFT' ? 'IN_PROGRESS' : undefined } });
      return revision + 1;
    });
    this.realtime.toOrg(orgId, WsEvent.PROJECT_UPDATED, { projectId, revision: next, updatedById: userId });
    return { revision: next };
  }

  private async writeTracks(tx: Tx, projectId: string, data: EditorProject) {
    await tx.track.deleteMany({ where: { projectId } });
    for (const [position, { clips, ...t }] of rowsFromProject(data).entries()) {
      const track = await tx.track.create({ data: { projectId, position, ...t } });
      if (clips.length) {
        await tx.clip.createMany({
          data: clips.map((c) => ({
            ...c,
            trackId: track.id,
            properties: c.properties as Prisma.InputJsonValue,
            effects: c.effects as Prisma.InputJsonValue,
            transitions: c.transitions as Prisma.InputJsonValue,
          })),
        });
      }
    }
  }

  async createVersion(orgId: string, projectId: string, userId: string, label?: string) {
    const { project } = await this.load(orgId, projectId);
    const last = await this.prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
    return this.prisma.projectVersion.create({
      data: { projectId, version: (last?.version ?? 0) + 1, label, snapshot: project as unknown as Prisma.InputJsonValue, createdById: userId },
      select: { id: true, version: true, label: true, createdAt: true },
    });
  }

  async restoreVersion(orgId: string, projectId: string, userId: string, version: number) {
    await this.getProject(orgId, projectId);
    const v = await this.prisma.projectVersion.findUnique({ where: { projectId_version: { projectId, version } } });
    if (!v) throw new NotFoundException('Version introuvable');
    const state = await this.prisma.editorState.findUnique({ where: { projectId } });
    return this.save(orgId, projectId, userId, state?.revision ?? 0, v.snapshot);
  }
}

@ApiTags('Éditeur')
@Controller()
export class EditorController {
  constructor(
    private readonly editor: EditorService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('editor/:projectId')
  @OrgRoles('VIEWER')
  load(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string) {
    return this.editor.load(org.id, projectId);
  }

  @Put('editor/:projectId')
  @OrgRoles('EDITOR')
  @ApiZodBody(saveSchema)
  save(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('projectId') projectId: string, @Body(new ZodPipe(saveSchema)) body: z.infer<typeof saveSchema>) {
    return this.editor.save(org.id, projectId, user.id, body.revision, body.project);
  }

  @Get('projects/:projectId/versions')
  @OrgRoles('VIEWER')
  async versions(@CurrentOrg() org: OrgContext, @Param('projectId') projectId: string) {
    await this.editor.getProject(org.id, projectId);
    return this.prisma.projectVersion.findMany({
      where: { projectId },
      select: { id: true, version: true, label: true, createdAt: true, createdById: true },
      orderBy: { version: 'desc' },
    });
  }

  @Post('projects/:projectId/versions')
  @OrgRoles('EDITOR')
  @ApiZodBody(versionSchema)
  createVersion(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('projectId') projectId: string, @Body(new ZodPipe(versionSchema)) body: z.infer<typeof versionSchema>) {
    return this.editor.createVersion(org.id, projectId, user.id, body.label);
  }

  @Post('projects/:projectId/versions/:version/restore')
  @OrgRoles('EDITOR')
  restore(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('projectId') projectId: string, @Param('version', ParseIntPipe) version: number) {
    return this.editor.restoreVersion(org.id, projectId, user.id, version);
  }
}

@Module({ controllers: [EditorController], providers: [EditorService], exports: [EditorService] })
export class EditorModule {}
