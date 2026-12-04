import { createWriteStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { finalizeCredits, type AIModel, type AIProvider, type Generation, type Prisma } from '@neurovideo/database';
import {
  fetchExternal,
  ProviderError,
  usdToCredits,
  type AIProviderAdapter,
  type ProviderContext,
  type ReferenceInput,
  type Usage,
} from '@neurovideo/provider-adapters';
import { storyboardContentSchema, WsEvent, type StoryboardContent } from '@neurovideo/shared';
import { makeTempDir } from '@neurovideo/storage';
import type { WorkerContext } from '../context';
import { parseScene, parseStoryboard, sceneSystemPrompt, scriptSystemPrompt, scriptUserPrompt } from '../prompts';

const MAX_DOWNLOAD_BYTES = 2 * 1024 ** 3;
const MAX_REFERENCE_BYTES = 20 * 1024 ** 2;
const VIDEO_TIMEOUT_MS = 45 * 60_000;

type FullGeneration = Generation & { provider: AIProvider; model: AIModel };
type Params = Record<string, unknown> & {
  duration?: number;
  aspectRatio?: string;
  resolution?: string;
  count?: number;
  seed?: number;
  generateAudio?: boolean;
  referenceMediaIds?: string[];
  storyboardId?: string;
  sceneId?: string;
  kind?: 'scene';
  targetDuration?: number;
  tone?: string;
  language?: string;
  maxTokens?: number;
};

export interface AttemptInfo {
  attemptsMade: number;
  maxAttempts: number;
}

class Cancelled extends Error {}

function limitBytes(max: number) {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > max) cb(new Error('Fichier généré trop volumineux'));
      else cb(null, chunk);
    },
  });
}

function sniffImage(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return { ext: 'png', mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

/**
 * Traite une génération : appel fournisseur, suivi, stockage du résultat et régularisation des
 * crédits. Ne lève une erreur (pour réessai BullMQ) que si l'échec est transitoire et qu'il reste
 * des tentatives ; l'identifiant du travail fournisseur est persisté pour reprendre le suivi
 * sans resoumettre (donc sans payer deux fois le fournisseur).
 */
export async function processGeneration(ctx: WorkerContext, generationId: string, attempt: AttemptInfo): Promise<void> {
  const { prisma } = ctx;
  const g = await prisma.generation.findUnique({ where: { id: generationId }, include: { provider: true, model: true } });
  if (!g || ['COMPLETED', 'FAILED', 'CANCELLED'].includes(g.status)) return;
  const room = { orgId: g.organizationId };
  const emit = (event: WsEvent, extra: Record<string, unknown>) => ctx.emit(room, event, { id: g.id, type: g.type, ...extra });

  if (g.cancelRequested) return cancel(ctx, g);

  await prisma.generation.update({
    where: { id: g.id },
    data: { status: 'PROCESSING', startedAt: g.startedAt ?? new Date(), attempts: { increment: 1 }, error: null },
  });
  emit(WsEvent.GENERATION_PROGRESS, { status: 'PROCESSING', progress: g.progress });

  const adapter = ctx.registry.get(g.provider.slug);
  try {
    if (!adapter) throw new ProviderError(`Fournisseur ${g.provider.slug} indisponible sur ce worker`, 'UNAVAILABLE', false);
    const providerCtx = await ctx.providerContext(g.provider, g.organizationId);
    if (adapter.requiresApiKey && !providerCtx.apiKey) throw new ProviderError('Aucune clé API configurée pour ce fournisseur', 'AUTH', false);

    let outcome: { usage?: Usage; result: Prisma.InputJsonValue; mediaIds: string[] };
    if (g.type === 'VIDEO') outcome = await runVideo(ctx, g, adapter, providerCtx);
    else if (g.type === 'IMAGE') outcome = await runImage(ctx, g, adapter, providerCtx);
    else outcome = await runText(ctx, g, adapter, providerCtx);

    // Coût réel communiqué par le fournisseur, plafonné à la réservation ; sinon l'estimation.
    const costUsd = outcome.usage?.costUsd;
    const charge = costUsd !== undefined && costUsd > 0 ? usdToCredits(costUsd, ctx.env.CREDITS_PER_USD) : g.estimatedCredits;
    const entry = await finalizeCredits(prisma, {
      organizationId: g.organizationId,
      kind: 'gen',
      refId: g.id,
      charge,
      description: `Génération ${g.type.toLowerCase()} — ${g.model.name}`,
      metadata: { costUsd: costUsd ?? null },
    });
    const credits = entry ? -entry.transaction.amount : 0;
    await prisma.generationUsage.upsert({
      where: { generationId: g.id },
      create: {
        generationId: g.id,
        organizationId: g.organizationId,
        credits,
        providerCostUsd: costUsd ?? null,
        inputTokens: outcome.usage?.inputTokens,
        outputTokens: outcome.usage?.outputTokens,
      },
      update: {},
    });
    await prisma.generation.update({
      where: { id: g.id },
      data: { status: 'COMPLETED', progress: 100, result: outcome.result, actualCredits: credits, completedAt: new Date() },
    });
    emit(WsEvent.GENERATION_COMPLETED, { status: 'COMPLETED', progress: 100, mediaIds: outcome.mediaIds, actualCredits: credits });
    await ctx.notify({
      userId: g.userId,
      organizationId: g.organizationId,
      type: 'generation.completed',
      title: 'Génération terminée',
      body: `Votre génération ${g.type.toLowerCase()} (${g.model.name}) est prête.`,
      data: { generationId: g.id, mediaIds: outcome.mediaIds },
    });
  } catch (err) {
    if (err instanceof Cancelled) return cancel(ctx, g);
    const retryable = err instanceof ProviderError ? err.retryable : false;
    const message = (err as Error).message.slice(0, 500);
    if (retryable && attempt.attemptsMade + 1 < attempt.maxAttempts) {
      await prisma.generation.update({ where: { id: g.id }, data: { status: 'QUEUED', error: `Nouvelle tentative : ${message}` } });
      throw err;
    }
    await prisma.generation.update({ where: { id: g.id }, data: { status: 'FAILED', error: message, completedAt: new Date() } });
    // Échec : aucun crédit n'est débité.
    await finalizeCredits(prisma, { organizationId: g.organizationId, kind: 'gen', refId: g.id, charge: 0, description: 'Libération — génération échouée' });
    emit(WsEvent.GENERATION_FAILED, { status: 'FAILED', error: message });
    await ctx.notify({
      userId: g.userId,
      organizationId: g.organizationId,
      type: 'generation.failed',
      title: 'Échec de la génération',
      body: message,
      data: { generationId: g.id },
    });
  }
}

async function cancel(ctx: WorkerContext, g: Generation) {
  await ctx.prisma.generation.update({ where: { id: g.id }, data: { status: 'CANCELLED', completedAt: new Date(), error: 'Annulée par l’utilisateur' } });
  await finalizeCredits(ctx.prisma, { organizationId: g.organizationId, kind: 'gen', refId: g.id, charge: 0, description: 'Libération — génération annulée' });
  ctx.emit({ orgId: g.organizationId }, WsEvent.GENERATION_FAILED, { id: g.id, type: g.type, status: 'CANCELLED' });
}

async function references(ctx: WorkerContext, g: Generation, params: Params): Promise<ReferenceInput[]> {
  const ids = params.referenceMediaIds ?? [];
  if (!ids.length) return [];
  const media = await ctx.prisma.mediaAsset.findMany({ where: { id: { in: ids }, organizationId: g.organizationId, deletedAt: null } });
  const out: ReferenceInput[] = [];
  for (const [i, id] of ids.entries()) {
    const m = media.find((x) => x.id === id);
    if (!m) throw new ProviderError('Média de référence introuvable', 'BAD_REQUEST', false);
    if (Number(m.size) > MAX_REFERENCE_BYTES) throw new ProviderError('Média de référence trop volumineux (20 Mo max)', 'BAD_REQUEST', false);
    const local = await ctx.storage.toLocalFile(m.storageKey);
    try {
      const data = await readFile(local.path);
      const kind = m.type === 'VIDEO' ? 'video' : 'image';
      const role = g.mode === 'IMAGE_TO_VIDEO' && i === 0 ? 'first_frame' : 'reference';
      out.push({ url: `data:${m.mimeType.split(';')[0]};base64,${data.toString('base64')}`, kind, role });
    } finally {
      await local.cleanup();
    }
  }
  return out;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function runVideo(ctx: WorkerContext, g: FullGeneration, adapter: AIProviderAdapter, pctx: ProviderContext) {
  const { prisma } = ctx;
  const params = g.params as Params;
  if (!adapter.generateVideo || !adapter.getGenerationStatus || !adapter.downloadGeneration) {
    throw new ProviderError('Ce fournisseur ne génère pas de vidéo', 'UNSUPPORTED', false);
  }
  let jobRef = g.providerJobId;
  if (!jobRef) {
    const submission = await adapter.generateVideo(
      {
        modelId: g.model.externalId,
        prompt: g.prompt,
        negativePrompt: g.negativePrompt ?? undefined,
        duration: params.duration,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        seed: params.seed,
        generateAudio: params.generateAudio,
        references: await references(ctx, g, params),
      },
      pctx,
    );
    jobRef = submission.jobRef;
    // Persisté immédiatement : une reprise après incident suit le même travail au lieu d'en payer un second.
    await prisma.generation.update({ where: { id: g.id }, data: { providerJobId: jobRef } });
  }

  const pollMs = g.provider.slug === 'mock' ? 300 : 5_000;
  const deadline = (g.startedAt?.getTime() ?? Date.now()) + VIDEO_TIMEOUT_MS;
  for (;;) {
    const fresh = await prisma.generation.findUnique({ where: { id: g.id }, select: { cancelRequested: true } });
    if (fresh?.cancelRequested) throw new Cancelled();
    const status = await adapter.getGenerationStatus(jobRef, pctx);
    if (status.state === 'completed') {
      const mediaIds = await storeVideoOutputs(ctx, g, adapter, pctx, status.outputs);
      return { usage: status.usage, result: { mediaIds, providerJobId: jobRef }, mediaIds };
    }
    if (status.state === 'failed') throw new ProviderError(status.error ?? 'Le fournisseur a signalé un échec', 'UNKNOWN', false);
    if (status.state === 'cancelled') throw new ProviderError('Travail annulé ou expiré chez le fournisseur', 'UNKNOWN', false);
    if (Date.now() > deadline) throw new ProviderError('Délai de génération dépassé', 'TIMEOUT', false);
    if (status.progress !== undefined) {
      await prisma.generation.update({ where: { id: g.id }, data: { progress: Math.min(95, status.progress) } });
      ctx.emit({ orgId: g.organizationId }, WsEvent.GENERATION_PROGRESS, { id: g.id, type: g.type, status: 'PROCESSING', progress: Math.min(95, status.progress) });
    }
    await sleep(pollMs);
  }
}

async function existingAsset(ctx: WorkerContext, generationId: string, index: number) {
  return ctx.prisma.generationAsset.findUnique({ where: { generationId_index: { generationId, index } } });
}

async function storeVideoOutputs(ctx: WorkerContext, g: FullGeneration, adapter: AIProviderAdapter, pctx: ProviderContext, outputs: string[]) {
  if (!outputs.length) throw new ProviderError('Le fournisseur n’a renvoyé aucune vidéo', 'UNKNOWN', false);
  const ids: string[] = [];
  for (const [index, ref] of outputs.entries()) {
    const done = await existingAsset(ctx, g.id, index);
    if (done) {
      ids.push(done.mediaId);
      continue;
    }
    const tmp = await makeTempDir('nv-gen-');
    try {
      const content = await adapter.downloadGeneration!(ref, pctx);
      const ext = content.contentType.includes('webm') ? 'webm' : 'mp4';
      const path = join(tmp.dir, `output.${ext}`);
      await pipeline(Readable.fromWeb(content.body as WebReadableStream<Uint8Array>), limitBytes(MAX_DOWNLOAD_BYTES), createWriteStream(path));
      if ((await stat(path)).size === 0) throw new ProviderError('Vidéo téléchargée vide', 'UNKNOWN', true);
      const asset = await ctx.ingestFile({
        organizationId: g.organizationId,
        projectId: g.projectId,
        userId: g.userId,
        localPath: path,
        name: `${g.prompt.slice(0, 60)}${outputs.length > 1 ? ` (${index + 1})` : ''}.${ext}`,
        type: 'VIDEO',
        source: 'GENERATION',
        mimeType: ext === 'webm' ? 'video/webm' : 'video/mp4',
        extension: ext,
        folder: 'generations',
        metadata: { generationId: g.id, model: g.model.externalId },
      });
      await ctx.prisma.generationAsset.create({ data: { generationId: g.id, mediaId: asset.id, index } });
      ids.push(asset.id);
    } finally {
      await tmp.cleanup();
    }
  }
  await attachToScene(ctx, g, 'videoMediaId', ids[0]!);
  return ids;
}

async function runImage(ctx: WorkerContext, g: FullGeneration, adapter: AIProviderAdapter, pctx: ProviderContext) {
  const params = g.params as Params;
  if (!adapter.generateImage) throw new ProviderError('Ce fournisseur ne génère pas d’images', 'UNSUPPORTED', false);
  const res = await adapter.generateImage(
    {
      modelId: g.model.externalId,
      prompt: g.prompt,
      count: params.count,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      seed: params.seed,
      references: await references(ctx, g, params),
    },
    pctx,
  );
  if (!res.images.length) throw new ProviderError('Le fournisseur n’a renvoyé aucune image', 'UNKNOWN', false);
  const ids: string[] = [];
  for (const [index, image] of res.images.entries()) {
    const done = await existingAsset(ctx, g.id, index);
    if (done) {
      ids.push(done.mediaId);
      continue;
    }
    let buf: Buffer;
    if (image.base64) buf = Buffer.from(image.base64.replace(/^data:[^,]+,/, ''), 'base64');
    else if (image.url) {
      // URL fournie par le fournisseur : contrôle anti-SSRF (https, pas d'IP privée).
      const r = await fetchExternal(image.url, { timeoutMs: 60_000 });
      if (!r.ok) throw new ProviderError(`Téléchargement de l'image impossible (${r.status})`, 'UNAVAILABLE', true);
      buf = Buffer.from(await r.arrayBuffer());
    } else throw new ProviderError('Image sans contenu', 'UNKNOWN', false);
    const kind = sniffImage(buf);
    if (!kind) throw new ProviderError('Format d’image renvoyé non reconnu', 'UNKNOWN', false);
    const tmp = await makeTempDir('nv-img-');
    try {
      const path = join(tmp.dir, `image.${kind.ext}`);
      await writeFile(path, buf);
      const asset = await ctx.ingestFile({
        organizationId: g.organizationId,
        projectId: g.projectId,
        userId: g.userId,
        localPath: path,
        name: `${g.prompt.slice(0, 60)}${res.images.length > 1 ? ` (${index + 1})` : ''}.${kind.ext}`,
        type: 'IMAGE',
        source: 'GENERATION',
        mimeType: kind.mime,
        extension: kind.ext,
        folder: 'generations',
        metadata: { generationId: g.id, model: g.model.externalId },
      });
      await ctx.prisma.generationAsset.create({ data: { generationId: g.id, mediaId: asset.id, index } });
      ids.push(asset.id);
    } finally {
      await tmp.cleanup();
    }
  }
  await attachToScene(ctx, g, 'imageMediaId', ids[0]!);
  return { usage: res.usage, result: { mediaIds: ids }, mediaIds: ids };
}

async function runText(ctx: WorkerContext, g: FullGeneration, adapter: AIProviderAdapter, pctx: ProviderContext) {
  const params = g.params as Params;
  if (!adapter.generateText) throw new ProviderError('Ce fournisseur ne génère pas de texte', 'UNSUPPORTED', false);
  if (params.kind === 'scene' && params.storyboardId && params.sceneId) {
    const res = await adapter.generateText({ modelId: g.model.externalId, system: sceneSystemPrompt(), prompt: g.prompt, maxTokens: 1500, json: true }, pctx);
    const updated = await updateStoryboard(ctx, g.organizationId, params.storyboardId, (content) => {
      const idx = content.scenes.findIndex((s) => s.id === params.sceneId);
      if (idx < 0) throw new ProviderError('La scène a été supprimée entre-temps', 'BAD_REQUEST', false);
      content.scenes[idx] = parseScene(res.text, content.scenes[idx]!);
    });
    return { usage: res.usage, result: { storyboardId: params.storyboardId, sceneId: params.sceneId, scene: updated.scenes.find((s) => s.id === params.sceneId) ?? null }, mediaIds: [] };
  }
  const res = await adapter.generateText(
    {
      modelId: g.model.externalId,
      system: scriptSystemPrompt(params.language ?? 'fr'),
      prompt: scriptUserPrompt({ idea: g.prompt, targetDuration: params.targetDuration ?? 30, tone: params.tone }),
      maxTokens: params.maxTokens ?? 4000,
      json: true,
    },
    pctx,
  );
  let storyboard: StoryboardContent;
  try {
    storyboard = parseStoryboard(res.text);
  } catch (err) {
    throw new ProviderError(`Réponse du modèle inexploitable : ${(err as Error).message}`, 'UNKNOWN', false);
  }
  return { usage: res.usage, result: { storyboard } as unknown as Prisma.InputJsonValue, mediaIds: [] };
}

/** Mise à jour atomique du contenu d'un storyboard (verrou de ligne). */
async function updateStoryboard(ctx: WorkerContext, organizationId: string, storyboardId: string, mutate: (content: StoryboardContent) => void) {
  return ctx.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Storyboard" WHERE id = ${storyboardId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const sb = await tx.storyboard.findFirst({ where: { id: storyboardId, organizationId, deletedAt: null } });
    if (!sb) throw new ProviderError('Storyboard introuvable', 'BAD_REQUEST', false);
    const content = storyboardContentSchema.parse(sb.content);
    mutate(content);
    await tx.storyboard.update({ where: { id: sb.id }, data: { content: content as unknown as Prisma.InputJsonValue } });
    return content;
  });
}

async function attachToScene(ctx: WorkerContext, g: Generation, field: 'imageMediaId' | 'videoMediaId', mediaId: string) {
  const params = g.params as Params;
  if (!params.storyboardId || !params.sceneId) return;
  await updateStoryboard(ctx, g.organizationId, params.storyboardId, (content) => {
    const scene = content.scenes.find((s) => s.id === params.sceneId);
    if (scene) scene[field] = mediaId; // scène supprimée entre-temps : le média reste dans la bibliothèque
  }).catch(() => undefined);
}

