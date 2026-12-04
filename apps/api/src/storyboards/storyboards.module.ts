import { BadRequestException, Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import type { Prisma, User } from '@neurovideo/database';
import {
  createStoryboardSchema,
  idSchema,
  imageGenerationSchema,
  paginationSchema,
  regenerateSceneSchema,
  storyboardContentSchema,
  updateStoryboardSchema,
  videoGenerationSchema,
  type StoryboardContent,
} from '@neurovideo/shared';
import { z } from 'zod';
import { CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { GenerationsModule, GenerationsService } from '../generations/generations.module';
import { PrismaService } from '../prisma/prisma.service';

const fromGenerationSchema = z.object({ generationId: idSchema, title: z.string().trim().min(1).max(200).optional() });
const sceneVideoSchema = videoGenerationSchema.omit({ prompt: true, storyboardId: true, sceneId: true }).extend({ prompt: z.string().trim().max(4000).optional() });
const sceneImageSchema = imageGenerationSchema.omit({ prompt: true, storyboardId: true, sceneId: true }).extend({ prompt: z.string().trim().max(4000).optional() });

@ApiTags('Storyboards')
@Controller('storyboards')
export class StoryboardsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly generations: GenerationsService,
  ) {}

  private async find(orgId: string, id: string) {
    const sb = await this.prisma.storyboard.findFirst({ where: { id, organizationId: orgId, deletedAt: null } });
    if (!sb) throw new NotFoundException('Storyboard introuvable');
    return { ...sb, content: storyboardContentSchema.parse(sb.content) };
  }

  private scene(content: StoryboardContent, sceneId: string) {
    const scene = content.scenes.find((s) => s.id === sceneId);
    if (!scene) throw new NotFoundException('Scène introuvable');
    return scene;
  }

  private async assertProject(orgId: string, projectId?: string) {
    if (!projectId) return;
    const p = await this.prisma.project.findFirst({ where: { id: projectId, organizationId: orgId, deletedAt: null } });
    if (!p) throw new NotFoundException('Projet introuvable');
  }

  @Get()
  @OrgRoles('VIEWER')
  @ApiZodQuery(paginationSchema)
  async list(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(paginationSchema.extend({ projectId: idSchema.optional() }))) q: z.infer<typeof paginationSchema> & { projectId?: string }) {
    const where: Prisma.StoryboardWhereInput = { organizationId: org.id, deletedAt: null, ...(q.projectId ? { projectId: q.projectId } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.storyboard.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.storyboard.count({ where }),
    ]);
    return {
      items: items.map((s) => {
        const content = storyboardContentSchema.parse(s.content);
        return { id: s.id, title: s.title, projectId: s.projectId, sceneCount: content.scenes.length, totalDuration: content.scenes.reduce((a, sc) => a + sc.duration, 0), updatedAt: s.updatedAt, createdAt: s.createdAt };
      }),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  @Post()
  @OrgRoles('EDITOR')
  @ApiZodBody(createStoryboardSchema)
  async create(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(createStoryboardSchema)) body: z.infer<typeof createStoryboardSchema>) {
    await this.assertProject(org.id, body.projectId);
    const content = storyboardContentSchema.parse(body.content ?? { title: body.title });
    return this.prisma.storyboard.create({
      data: { organizationId: org.id, projectId: body.projectId, createdById: user.id, title: body.title, content: content as Prisma.InputJsonValue },
    });
  }

  /** Crée un storyboard à partir du résultat d'une génération de script terminée. */
  @Post('from-generation')
  @OrgRoles('EDITOR')
  @ApiZodBody(fromGenerationSchema)
  async fromGeneration(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(fromGenerationSchema)) body: z.infer<typeof fromGenerationSchema>) {
    const g = await this.prisma.generation.findFirst({ where: { id: body.generationId, organizationId: org.id, type: 'SCRIPT', status: 'COMPLETED' } });
    if (!g) throw new NotFoundException('Script terminé introuvable');
    const parsed = storyboardContentSchema.safeParse((g.result as { storyboard?: unknown } | null)?.storyboard);
    if (!parsed.success) throw new BadRequestException('Le résultat de cette génération ne contient pas de storyboard exploitable');
    return this.prisma.storyboard.create({
      data: {
        organizationId: org.id,
        projectId: g.projectId,
        createdById: user.id,
        title: body.title ?? (parsed.data.title || 'Storyboard'),
        content: parsed.data as Prisma.InputJsonValue,
      },
    });
  }

  @Get(':id')
  @OrgRoles('VIEWER')
  get(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    return this.find(org.id, id);
  }

  @Patch(':id')
  @OrgRoles('EDITOR')
  @ApiZodBody(updateStoryboardSchema)
  async update(@CurrentOrg() org: OrgContext, @Param('id') id: string, @Body(new ZodPipe(updateStoryboardSchema)) body: z.infer<typeof updateStoryboardSchema>) {
    await this.find(org.id, id);
    if (body.content) {
      const ids = body.content.scenes.map((s) => s.id);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Identifiants de scène en double');
      const mediaIds = body.content.scenes.flatMap((s) => [s.imageMediaId, s.videoMediaId]).filter((m): m is string => Boolean(m));
      if (mediaIds.length) {
        const count = await this.prisma.mediaAsset.count({ where: { id: { in: [...new Set(mediaIds)] }, organizationId: org.id } });
        if (count !== new Set(mediaIds).size) throw new NotFoundException('Média de scène introuvable');
      }
      // Ordre normalisé selon la position dans le tableau.
      body.content.scenes.forEach((s, i) => (s.order = i));
    }
    return this.prisma.storyboard.update({
      where: { id },
      data: { title: body.title, content: body.content ? (body.content as Prisma.InputJsonValue) : undefined },
    });
  }

  @Delete(':id')
  @OrgRoles('EDITOR')
  async remove(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    await this.find(org.id, id);
    await this.prisma.storyboard.update({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  /** Régénère le texte d'une scène via un modèle de texte (asynchrone, appliqué par le worker). */
  @Post(':id/scenes/:sceneId/regenerate')
  @OrgRoles('EDITOR')
  @ApiZodBody(regenerateSceneSchema)
  async regenerate(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('sceneId') sceneId: string,
    @Body(new ZodPipe(regenerateSceneSchema)) body: z.infer<typeof regenerateSceneSchema>,
  ) {
    const sb = await this.find(org.id, id);
    const scene = this.scene(sb.content, sceneId);
    const idea = [
      `Storyboard : ${sb.content.title || sb.title}. ${sb.content.concept}`,
      `Scène à réécrire : ${JSON.stringify(scene)}`,
      body.instructions ? `Consignes : ${body.instructions}` : '',
    ].join('\n');
    return this.generations.createScript(
      org,
      user,
      { modelId: body.modelId, idea: idea.slice(0, 4000), targetDuration: Math.max(5, Math.round(scene.duration)), language: 'fr', projectId: sb.projectId ?? undefined },
      { kind: 'scene', storyboardId: id, sceneId },
    );
  }

  @Post(':id/scenes/:sceneId/video')
  @OrgRoles('EDITOR')
  @ApiZodBody(sceneVideoSchema)
  async sceneVideo(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('sceneId') sceneId: string,
    @Body(new ZodPipe(sceneVideoSchema)) body: z.infer<typeof sceneVideoSchema>,
  ) {
    const sb = await this.find(org.id, id);
    const scene = this.scene(sb.content, sceneId);
    const prompt = body.prompt || scene.videoPrompt || scene.description;
    if (prompt.length < 3) throw new BadRequestException('La scène n’a pas de prompt vidéo');
    const referenceMediaIds = body.referenceMediaIds.length ? body.referenceMediaIds : body.mode === 'IMAGE_TO_VIDEO' && scene.imageMediaId ? [scene.imageMediaId] : [];
    return this.generations.createVideo(org, user, {
      ...body,
      prompt,
      referenceMediaIds,
      projectId: body.projectId ?? sb.projectId ?? undefined,
      storyboardId: id,
      sceneId,
      idempotencyKey: body.idempotencyKey ?? randomUUID(),
    });
  }

  @Post(':id/scenes/:sceneId/image')
  @OrgRoles('EDITOR')
  @ApiZodBody(sceneImageSchema)
  async sceneImage(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('sceneId') sceneId: string,
    @Body(new ZodPipe(sceneImageSchema)) body: z.infer<typeof sceneImageSchema>,
  ) {
    const sb = await this.find(org.id, id);
    const scene = this.scene(sb.content, sceneId);
    const prompt = body.prompt || scene.imagePrompt || scene.description;
    if (prompt.length < 3) throw new BadRequestException('La scène n’a pas de prompt image');
    return this.generations.createImage(org, user, { ...body, prompt, projectId: body.projectId ?? sb.projectId ?? undefined, storyboardId: id, sceneId });
  }
}

@Module({ imports: [GenerationsModule], controllers: [StoryboardsController] })
export class StoryboardsModule {}
