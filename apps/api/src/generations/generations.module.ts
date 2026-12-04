import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import {
  finalizeCredits,
  InsufficientCreditsError,
  modelRowToInfo,
  reserveCredits,
  type AIModel,
  type AIProvider,
  type Generation,
  type Prisma,
  type User,
} from '@neurovideo/database';
import { estimateImageCostUsd, estimateTextCostUsd, estimateVideoCostUsd, usdToCredits } from '@neurovideo/provider-adapters';
import {
  generationQuerySchema,
  imageGenerationSchema,
  scriptGenerationSchema,
  VIDEO_PRESETS,
  videoGenerationSchema,
  WsEvent,
  type AIModelCapabilities,
  type GenerationType,
  type ModelCategory,
} from '@neurovideo/shared';
import { z } from 'zod';
import { CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { QueueService, SettingsService } from '../infra/infra.module';
import { serializeMedia } from '../media/media.module';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';
import { AiModule, ProvidersService } from '../ai/ai.module';

type VideoInput = z.infer<typeof videoGenerationSchema>;
type ImageInput = z.infer<typeof imageGenerationSchema>;
type ScriptInput = z.infer<typeof scriptGenerationSchema>;

export interface CreateGenerationArgs {
  org: OrgContext;
  user: User;
  type: GenerationType;
  category: ModelCategory;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  mode?: string;
  params: Record<string, unknown>;
  projectId?: string;
  idempotencyKey?: string;
  estimate: (model: AIModel, caps: AIModelCapabilities) => number | undefined;
  validate?: (model: AIModel, caps: AIModelCapabilities) => Promise<void> | void;
}

function unsupported(message: string): never {
  throw new BadRequestException(message);
}

@Injectable()
export class GenerationsService {
  private readonly logger = new Logger('Generations');

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProvidersService,
    private readonly queues: QueueService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Modèle actif de la bonne catégorie, fournisseur disponible et clé utilisable. */
  private async resolveModel(modelId: string, category: ModelCategory, organizationId: string): Promise<{ model: AIModel; provider: AIProvider }> {
    const model = await this.prisma.aIModel.findFirst({
      where: { id: modelId, category, enabled: true, status: { in: ['available', 'deprecated'] } },
      include: { provider: true },
    });
    if (!model || !model.provider.enabled || !this.providers.registry.get(model.provider.slug)) {
      throw new BadRequestException('Modèle indisponible pour ce type de génération');
    }
    const adapter = this.providers.registry.require(model.provider.slug);
    if (adapter.requiresApiKey) {
      const ctx = await this.providers.context(model.provider, organizationId);
      if (!ctx.apiKey) throw new BadRequestException(`Aucune clé API ${model.provider.name} configurée. Ajoutez-la dans Paramètres › Modèles IA.`);
    }
    return { model, provider: model.provider };
  }

  async create(args: CreateGenerationArgs) {
    const { org, user } = args;
    const idempotencyKey = args.idempotencyKey ?? randomUUID();
    const existing = await this.prisma.generation.findUnique({ where: { organizationId_idempotencyKey: { organizationId: org.id, idempotencyKey } } });
    if (existing) return this.serialize(existing);

    if (args.projectId) {
      const project = await this.prisma.project.findFirst({ where: { id: args.projectId, organizationId: org.id, deletedAt: null } });
      if (!project) throw new NotFoundException('Projet introuvable');
    }
    const { model, provider } = await this.resolveModel(args.modelId, args.category, org.id);
    const caps = model.capabilities as unknown as AIModelCapabilities;
    await args.validate?.(model, caps);

    const usd = args.estimate(model, caps);
    const fallback = await this.settings.get<number>(`credits.fallback.${args.category.toLowerCase()}`, args.category === 'VIDEO' ? 100 : 10);
    const count = Number(args.params.count ?? 1);
    const estimatedCredits = usd !== undefined ? usdToCredits(usd, this.env.CREDITS_PER_USD) : fallback * count;

    let generation: Generation;
    try {
      generation = await this.prisma.generation.create({
        data: {
          organizationId: org.id,
          userId: user.id,
          projectId: args.projectId ?? null,
          providerId: provider.id,
          modelId: model.id,
          type: args.type,
          mode: args.mode,
          prompt: args.prompt,
          negativePrompt: args.negativePrompt,
          params: { ...args.params, externalModelId: model.externalId, pricingSource: usd !== undefined ? 'provider' : 'fallback' } as Prisma.InputJsonValue,
          estimatedCredits,
          idempotencyKey,
        },
      });
    } catch (err) {
      // Requête concurrente avec la même clé d'idempotence : on renvoie la génération existante.
      if ((err as { code?: string }).code === 'P2002') {
        const again = await this.prisma.generation.findUniqueOrThrow({ where: { organizationId_idempotencyKey: { organizationId: org.id, idempotencyKey } } });
        return this.serialize(again);
      }
      throw err;
    }

    try {
      await reserveCredits(this.prisma, {
        organizationId: org.id,
        amount: estimatedCredits,
        kind: 'gen',
        refId: generation.id,
        userId: user.id,
        description: `Réservation — génération ${args.type.toLowerCase()} (${model.name})`,
      });
    } catch (err) {
      // Rien n'a été lancé ni réservé : la demande est simplement refusée.
      await this.prisma.generation.delete({ where: { id: generation.id } }).catch(() => undefined);
      if (err instanceof InsufficientCreditsError) throw err;
      throw err;
    }

    try {
      generation = await this.prisma.generation.update({ where: { id: generation.id }, data: { status: 'QUEUED' } });
      await this.queues.enqueueGeneration(generation.id);
    } catch (err) {
      this.logger.error(`Mise en file impossible pour ${generation.id} : ${(err as Error).message}`);
      await finalizeCredits(this.prisma, { organizationId: org.id, kind: 'gen', refId: generation.id, charge: 0, description: 'Libération — mise en file impossible' });
      generation = await this.prisma.generation.update({ where: { id: generation.id }, data: { status: 'FAILED', error: 'File de traitement indisponible' } });
    }
    const payload = this.serialize(generation);
    this.realtime.toOrg(org.id, WsEvent.GENERATION_CREATED, payload);
    return payload;
  }

  serialize(g: Generation & { assets?: { index: number; media: Parameters<typeof serializeMedia>[0] }[]; model?: { name: string; externalId: string } }) {
    return {
      id: g.id,
      type: g.type,
      mode: g.mode,
      status: g.status,
      progress: g.progress,
      prompt: g.prompt,
      negativePrompt: g.negativePrompt,
      params: g.params,
      result: g.result,
      error: g.error,
      projectId: g.projectId,
      modelId: g.modelId,
      model: g.model ?? undefined,
      estimatedCredits: g.estimatedCredits,
      actualCredits: g.actualCredits,
      cancelRequested: g.cancelRequested,
      createdAt: g.createdAt,
      startedAt: g.startedAt,
      completedAt: g.completedAt,
      assets: g.assets?.sort((a, b) => a.index - b.index).map((a) => serializeMedia(a.media)),
    };
  }

  /** Médias de référence : appartiennent à l'organisation, prêts, du bon type. */
  async referenceMedia(orgId: string, ids: string[]) {
    if (!ids.length) return [];
    const media = await this.prisma.mediaAsset.findMany({ where: { id: { in: ids }, organizationId: orgId, deletedAt: null, status: 'READY' } });
    if (media.length !== new Set(ids).size) throw new NotFoundException('Média de référence introuvable ou en cours de traitement');
    return ids.map((id) => media.find((m) => m.id === id)!);
  }

  async createVideo(org: OrgContext, user: User, input: VideoInput) {
    const refs = await this.referenceMedia(org.id, input.referenceMediaIds);
    await this.assertScene(org.id, input.storyboardId, input.sceneId);
    const prompt = input.preset ? `${input.prompt}. ${VIDEO_PRESETS[input.preset].suffix}` : input.prompt;
    return this.create({
      org,
      user,
      type: 'VIDEO',
      category: 'VIDEO',
      modelId: input.modelId,
      prompt,
      negativePrompt: input.negativePrompt,
      mode: input.mode,
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
      params: {
        duration: input.duration,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        count: input.count,
        seed: input.seed,
        generateAudio: input.generateAudio,
        preset: input.preset,
        referenceMediaIds: input.referenceMediaIds,
        storyboardId: input.storyboardId,
        sceneId: input.sceneId,
      },
      validate: (_model, caps) => {
        if (input.mode === 'TEXT_TO_VIDEO' && !caps.textToVideo) unsupported('Ce modèle ne prend pas en charge le texte vers vidéo');
        if (input.mode === 'IMAGE_TO_VIDEO') {
          if (!caps.imageToVideo) unsupported('Ce modèle ne prend pas en charge l’image vers vidéo');
          if (refs[0]?.type !== 'IMAGE') unsupported('Le mode image vers vidéo exige une image de référence');
        }
        if (input.mode === 'VIDEO_TO_VIDEO') {
          if (!caps.videoToVideo) unsupported('Ce modèle ne prend pas en charge la vidéo vers vidéo');
          if (refs[0]?.type !== 'VIDEO') unsupported('Le mode vidéo vers vidéo exige une vidéo source');
        }
        if (refs.some((m) => m.type !== 'IMAGE' && m.type !== 'VIDEO')) unsupported('Seules des images ou vidéos peuvent servir de référence');
        if (input.mode === 'TEXT_TO_VIDEO' && refs.length && !(caps.maxReferenceImages ?? 0)) unsupported('Ce modèle n’accepte pas d’images de référence');
        if (input.duration !== undefined) {
          if (caps.supportedDurations?.length && !caps.supportedDurations.includes(input.duration)) {
            unsupported(`Durée non prise en charge (valeurs possibles : ${caps.supportedDurations.join(', ')} s)`);
          }
          if (caps.maxDuration && input.duration > caps.maxDuration) unsupported(`Durée maximale : ${caps.maxDuration} s`);
        }
        if (input.aspectRatio && caps.supportedAspectRatios?.length && !caps.supportedAspectRatios.includes(input.aspectRatio)) {
          unsupported(`Format non pris en charge (formats : ${caps.supportedAspectRatios.join(', ')})`);
        }
        if (input.resolution && caps.supportedResolutions?.length && !caps.supportedResolutions.includes(input.resolution)) {
          unsupported(`Résolution non prise en charge (résolutions : ${caps.supportedResolutions.join(', ')})`);
        }
        if (input.negativePrompt && !caps.negativePrompt) unsupported('Ce modèle ne prend pas en charge le prompt négatif');
        if (input.seed !== undefined && !caps.seed) unsupported('Ce modèle ne prend pas en charge la graine (seed)');
        if (input.generateAudio && !caps.audioGeneration) unsupported('Ce modèle ne génère pas d’audio');
        if (input.count > (caps.maxOutputs ?? 1)) unsupported(`Ce modèle produit au plus ${caps.maxOutputs ?? 1} vidéo(s) par requête`);
      },
      estimate: (model) =>
        estimateVideoCostUsd(modelRowToInfo(model, ''), {
          duration: input.duration,
          resolution: input.resolution,
          generateAudio: input.generateAudio,
          count: input.count,
        }),
    });
  }

  async createImage(org: OrgContext, user: User, input: ImageInput) {
    const refs = await this.referenceMedia(org.id, input.referenceMediaIds);
    await this.assertScene(org.id, input.storyboardId, input.sceneId);
    return this.create({
      org,
      user,
      type: 'IMAGE',
      category: 'IMAGE',
      modelId: input.modelId,
      prompt: input.prompt,
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
      params: {
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        count: input.count,
        seed: input.seed,
        referenceMediaIds: input.referenceMediaIds,
        storyboardId: input.storyboardId,
        sceneId: input.sceneId,
      },
      validate: (_model, caps) => {
        if (refs.some((m) => m.type !== 'IMAGE')) unsupported('Les références d’une image doivent être des images');
        if (refs.length > (caps.maxReferenceImages ?? 0)) unsupported('Ce modèle n’accepte pas autant d’images de référence');
        if (input.aspectRatio && caps.supportedAspectRatios?.length && !caps.supportedAspectRatios.includes(input.aspectRatio)) {
          unsupported(`Format non pris en charge (formats : ${caps.supportedAspectRatios.join(', ')})`);
        }
        if (input.count > (caps.maxOutputs ?? 1)) unsupported(`Ce modèle produit au plus ${caps.maxOutputs ?? 1} image(s) par requête`);
      },
      estimate: (model) => estimateImageCostUsd(modelRowToInfo(model, ''), input.count),
    });
  }

  async createScript(org: OrgContext, user: User, input: ScriptInput, extra: Record<string, unknown> = {}) {
    return this.create({
      org,
      user,
      type: 'SCRIPT',
      category: 'TEXT',
      modelId: input.modelId,
      prompt: input.idea,
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
      params: { targetDuration: input.targetDuration, tone: input.tone, language: input.language, maxTokens: 4000, ...extra },
      estimate: (model) => estimateTextCostUsd(modelRowToInfo(model, ''), input.idea.length + 2000, 4000),
    });
  }

  private async assertScene(orgId: string, storyboardId?: string, sceneId?: string) {
    if (!storyboardId) {
      if (sceneId) throw new BadRequestException('storyboardId requis avec sceneId');
      return;
    }
    const sb = await this.prisma.storyboard.findFirst({ where: { id: storyboardId, organizationId: orgId, deletedAt: null } });
    if (!sb) throw new NotFoundException('Storyboard introuvable');
    const scenes = (sb.content as { scenes?: { id: string }[] }).scenes ?? [];
    if (sceneId && !scenes.some((s) => s.id === sceneId)) throw new NotFoundException('Scène introuvable');
  }

  async cancel(orgId: string, id: string) {
    const generation = await this.prisma.generation.findFirst({ where: { id, organizationId: orgId } });
    if (!generation) throw new NotFoundException('Génération introuvable');
    if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(generation.status)) return this.serialize(generation);
    const removed = await this.queues.removeIfWaiting(this.queues.generations, id);
    if (removed || generation.status === 'PENDING') {
      const updated = await this.prisma.generation.updateMany({
        where: { id, status: { in: ['PENDING', 'QUEUED'] } },
        data: { status: 'CANCELLED', cancelRequested: true, completedAt: new Date(), error: 'Annulée par l’utilisateur' },
      });
      if (updated.count > 0) {
        await finalizeCredits(this.prisma, { organizationId: orgId, kind: 'gen', refId: id, charge: 0, description: 'Libération — génération annulée' });
      }
    } else {
      // Déjà prise en charge par le worker : il annule chez le fournisseur et régularise les crédits.
      await this.prisma.generation.update({ where: { id }, data: { cancelRequested: true } });
    }
    const fresh = await this.prisma.generation.findUniqueOrThrow({ where: { id } });
    const payload = this.serialize(fresh);
    this.realtime.toOrg(orgId, fresh.status === 'CANCELLED' ? WsEvent.GENERATION_FAILED : WsEvent.GENERATION_PROGRESS, payload);
    return payload;
  }
}

@ApiTags('IA — générations')
@Controller()
export class GenerationsController {
  constructor(
    private readonly service: GenerationsService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('ai/generate/video')
  @OrgRoles('EDITOR')
  @ApiZodBody(videoGenerationSchema)
  video(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(videoGenerationSchema)) body: VideoInput) {
    return this.service.createVideo(org, user, body);
  }

  @Post('ai/generate/image')
  @OrgRoles('EDITOR')
  @ApiZodBody(imageGenerationSchema)
  image(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(imageGenerationSchema)) body: ImageInput) {
    return this.service.createImage(org, user, body);
  }

  @Post('ai/generate/script')
  @OrgRoles('EDITOR')
  @ApiZodBody(scriptGenerationSchema)
  script(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(scriptGenerationSchema)) body: ScriptInput) {
    return this.service.createScript(org, user, body);
  }

  @Get('generations')
  @OrgRoles('VIEWER')
  @ApiZodQuery(generationQuerySchema)
  async list(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(generationQuerySchema)) q: z.infer<typeof generationQuerySchema>) {
    const where: Prisma.GenerationWhereInput = {
      organizationId: org.id,
      ...(q.type ? { type: q.type } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.generation.findMany({
        where,
        include: { assets: { include: { media: true } }, model: { select: { name: true, externalId: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.generation.count({ where }),
    ]);
    return { items: items.map((g) => this.service.serialize(g)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('generations/:id')
  @OrgRoles('VIEWER')
  async get(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const g = await this.prisma.generation.findFirst({
      where: { id, organizationId: org.id },
      include: { assets: { include: { media: true } }, model: { select: { name: true, externalId: true } }, usage: true },
    });
    if (!g) throw new NotFoundException('Génération introuvable');
    return { ...this.service.serialize(g), usage: g.usage ? { credits: g.usage.credits, providerCostUsd: g.usage.providerCostUsd?.toString() ?? null } : null };
  }

  @Post('generations/:id/cancel')
  @HttpCode(200)
  @OrgRoles('EDITOR')
  cancel(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    return this.service.cancel(org.id, id);
  }
}

@Module({ imports: [AiModule], controllers: [GenerationsController], providers: [GenerationsService], exports: [GenerationsService] })
export class GenerationsModule {}
