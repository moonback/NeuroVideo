import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inject } from 'vitest';
import { loadEnv, resetEnvCache } from '@neurovideo/configuration';
import { applyCreditEntry, getCreditBalance, reserveCredits, type Prisma } from '@neurovideo/database';
import { resetDatabase } from '@neurovideo/database/dist/testing';
import { createEmptyProject, rowsFromProject } from '@neurovideo/editor-core';
import { MOCK_MODELS } from '@neurovideo/provider-adapters';
import { buildStorageKey } from '@neurovideo/storage';
import { createWorkerContext, type WorkerContext } from '../src/context';
import { probe } from '../src/ffmpeg';
import { processGeneration } from '../src/processors/generation';
import { processMedia } from '../src/processors/media';
import { processRender } from '../src/processors/render';
import { parseStoryboard } from '../src/prompts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
const ONE_ATTEMPT = { attemptsMade: 0, maxAttempts: 1 };

let ctx: WorkerContext;
let orgId: string;
let userId: string;
let providerId: string;
const models: Record<string, string> = {};

beforeAll(async () => {
  loadEnv();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    ENABLE_MOCK_PROVIDER: 'true',
    STORAGE_DRIVER: 'local',
    STORAGE_PATH: mkdtempSync(join(tmpdir(), 'nv-worker-test-')),
  });
  resetEnvCache();
  ctx = createWorkerContext(loadEnv());
  await resetDatabase(ctx.prisma);
  const provider = await ctx.prisma.aIProvider.create({ data: { slug: 'mock', name: 'Mock', type: 'MOCK' } });
  providerId = provider.id;
  for (const m of MOCK_MODELS) {
    const row = await ctx.prisma.aIModel.create({
      data: { providerId, externalId: m.id, category: m.category, name: m.name, vendor: m.vendor, capabilities: m.capabilities as unknown as Prisma.InputJsonValue, pricing: m.pricing as Prisma.InputJsonValue },
    });
    models[m.id] = row.id;
  }
  const user = await ctx.prisma.user.create({ data: { email: 'worker@example.com', name: 'Worker', passwordHash: 'x' } });
  userId = user.id;
  const org = await ctx.prisma.organization.create({ data: { name: 'Org', slug: 'org-worker', members: { create: { userId, role: 'OWNER' } }, creditAccount: { create: {} } } });
  orgId = org.id;
  await applyCreditEntry(ctx.prisma, { organizationId: orgId, type: 'BONUS', amount: 1000, idempotencyKey: 'bonus-worker', description: 'Bonus' });
});
afterAll(async () => ctx?.close());

async function newGeneration(type: 'VIDEO' | 'IMAGE' | 'SCRIPT', prompt: string, params: Record<string, unknown>, estimatedCredits: number, extra: Partial<Prisma.GenerationUncheckedCreateInput> = {}) {
  const modelKey = type === 'VIDEO' ? 'mock/video' : type === 'IMAGE' ? 'mock/image' : 'mock/text';
  const g = await ctx.prisma.generation.create({
    data: { organizationId: orgId, userId, providerId, modelId: models[modelKey]!, type, prompt, params: params as Prisma.InputJsonValue, estimatedCredits, idempotencyKey: `${Math.random()}`, status: 'QUEUED', ...extra },
  });
  await reserveCredits(ctx.prisma, { organizationId: orgId, amount: estimatedCredits, kind: 'gen', refId: g.id, description: 'test' });
  return g;
}

describe('Générations (fournisseur simulé + FFmpeg réel)', () => {
  it('produit une vidéo réelle, la stocke et débite le coût réel une seule fois', async () => {
    const before = await getCreditBalance(ctx.prisma, orgId);
    const g = await newGeneration('VIDEO', 'Une mire de test', { duration: 2 }, 20);
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    const done = await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id }, include: { assets: { include: { media: true } }, usage: true } });
    expect(done.status).toBe('COMPLETED');
    expect(done.actualCredits).toBe(20);
    expect(done.assets).toHaveLength(1);
    const media = done.assets[0]!.media;
    expect(media).toMatchObject({ type: 'VIDEO', source: 'GENERATION', status: 'READY', width: 640, height: 360, hasAudio: true });
    expect(media.duration).toBeCloseTo(2, 0);
    expect(media.thumbnailKey).toBeTruthy();
    expect(await ctx.storage.exists(media.storageKey)).toBe(true);

    const after = await getCreditBalance(ctx.prisma, orgId);
    expect(before.balance - after.balance).toBe(20);
    expect(after.reserved).toBe(before.reserved);

    // Rejeu (réessai BullMQ, double livraison) : aucun nouveau débit, aucun nouveau média.
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    expect(await getCreditBalance(ctx.prisma, orgId)).toEqual(after);
    expect(await ctx.prisma.generationAsset.count({ where: { generationId: g.id } })).toBe(1);
  });

  it('reprend le suivi d’un travail déjà soumis sans le resoumettre', async () => {
    const adapter = ctx.registry.require('mock');
    const spy = vi.spyOn(adapter, 'generateVideo');
    const g = await newGeneration('VIDEO', 'Reprise après incident', { duration: 2 }, 20, { providerJobId: `mock-job:${Date.now() - 10_000}:2:0`, status: 'PROCESSING' });
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    expect(spy).not.toHaveBeenCalled();
    expect((await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id } })).status).toBe('COMPLETED');
    spy.mockRestore();
  });

  it('n’affiche jamais un faux succès : un échec fournisseur libère les crédits', async () => {
    const before = await getCreditBalance(ctx.prisma, orgId);
    const g = await newGeneration('VIDEO', 'Ceci va échouer [fail]', { duration: 2 }, 20);
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    const failed = await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id } });
    expect(failed.status).toBe('FAILED');
    expect(failed.error).toContain('Échec simulé');
    expect(await ctx.prisma.generationAsset.count({ where: { generationId: g.id } })).toBe(0);
    const after = await getCreditBalance(ctx.prisma, orgId);
    expect(after.balance).toBe(before.balance);
    expect(after.reserved).toBe(before.reserved);
  });

  it('honore une annulation demandée pendant le traitement', async () => {
    const g = await newGeneration('VIDEO', 'À annuler', { duration: 2 }, 20, { cancelRequested: true });
    const before = await getCreditBalance(ctx.prisma, orgId);
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    expect((await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id } })).status).toBe('CANCELLED');
    const after = await getCreditBalance(ctx.prisma, orgId);
    expect(after.balance).toBe(before.balance);
    expect(before.reserved - after.reserved).toBe(20);
  });

  it('génère des images et les rattache à la scène du storyboard', async () => {
    const sb = await ctx.prisma.storyboard.create({
      data: { organizationId: orgId, createdById: userId, title: 'SB', content: { scenes: [{ id: 's1', order: 0, duration: 4 }] } },
    });
    const g = await newGeneration('IMAGE', 'Un phare', { count: 2, storyboardId: sb.id, sceneId: 's1' }, 4);
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    const done = await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id }, include: { assets: true } });
    expect(done.status).toBe('COMPLETED');
    expect(done.assets).toHaveLength(2);
    const content = (await ctx.prisma.storyboard.findUniqueOrThrow({ where: { id: sb.id } })).content as { scenes: { imageMediaId: string }[] };
    expect(content.scenes[0]!.imageMediaId).toBe(done.assets.find((a) => a.index === 0)!.mediaId);
  });

  it('produit un storyboard structuré à partir d’un script', async () => {
    const g = await newGeneration('SCRIPT', 'Une publicité pour une montre connectée', { targetDuration: 12, language: 'fr' }, 2);
    await processGeneration(ctx, g.id, ONE_ATTEMPT);
    const done = await ctx.prisma.generation.findUniqueOrThrow({ where: { id: g.id } });
    expect(done.status).toBe('COMPLETED');
    const storyboard = (done.result as { storyboard: { scenes: { id: string; videoPrompt: string }[] } }).storyboard;
    expect(storyboard.scenes).toHaveLength(3);
    expect(storyboard.scenes[0]!.id).toMatch(/[0-9a-f-]{36}/);
  });
});

describe('Médias', () => {
  it('analyse une image importée et génère sa miniature', async () => {
    const key = buildStorageKey(orgId, 'media', 'png');
    await ctx.storage.put(key, PNG, 'image/png');
    const m = await ctx.prisma.mediaAsset.create({
      data: { organizationId: orgId, type: 'IMAGE', name: 'pixel.png', mimeType: 'image/png', extension: 'png', size: BigInt(PNG.length), storageKey: key },
    });
    await processMedia(ctx, m.id);
    const ready = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: m.id } });
    expect(ready).toMatchObject({ status: 'READY', width: 1, height: 1 });
    expect(ready.thumbnailKey).toBeTruthy();
  });

  it('marque en échec un fichier illisible', async () => {
    const key = buildStorageKey(orgId, 'media', 'mp4');
    await ctx.storage.put(key, Buffer.from('pas une vidéo'), 'video/mp4');
    const m = await ctx.prisma.mediaAsset.create({
      data: { organizationId: orgId, type: 'VIDEO', name: 'faux.mp4', mimeType: 'video/mp4', extension: 'mp4', size: BigInt(13), storageKey: key },
    });
    await processMedia(ctx, m.id);
    expect((await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('FAILED');
  });
});

describe('Rendu FFmpeg', () => {
  async function projectWithTimeline() {
    const video = await ctx.prisma.mediaAsset.findFirstOrThrow({ where: { organizationId: orgId, type: 'VIDEO', status: 'READY' } });
    const image = await ctx.prisma.mediaAsset.findFirstOrThrow({ where: { organizationId: orgId, type: 'IMAGE', status: 'READY', source: 'GENERATION' } });
    const project = await ctx.prisma.project.create({ data: { organizationId: orgId, createdById: userId, name: 'Export « test » : 100%' } });
    const editor = createEmptyProject('16:9', 30);
    const base = { sourceStart: 0, volume: 1, speed: 1, opacity: 1, fadeIn: 0, fadeOut: 0, effects: [], transitions: [] };
    editor.tracks[0]!.clips.push({ ...base, id: 'txt', type: 'TEXT', mediaId: null, start: 0.5, duration: 2, sourceEnd: null, properties: { text: "L'été : 100% «réel» \\ ; [ok]", backgroundColor: '#000000' }, fadeIn: 0.3 });
    editor.tracks[1]!.clips.push({ ...base, id: 'v1', type: 'VIDEO', mediaId: video.id, start: 0, duration: 2, sourceEnd: 2, properties: {}, transitions: [{ type: 'fade', position: 'out', duration: 0.5 }] });
    editor.tracks[1]!.clips.push({ ...base, id: 'i1', type: 'IMAGE', mediaId: image.id, start: 2, duration: 1, sourceEnd: null, properties: { fit: 'contain' }, effects: [{ type: 'grayscale', value: 0 }] });
    await ctx.prisma.editorState.create({ data: { projectId: project.id, revision: 1, settings: editor.settings as unknown as Prisma.InputJsonValue } });
    for (const [position, { clips, ...t }] of rowsFromProject(editor).entries()) {
      const track = await ctx.prisma.track.create({ data: { projectId: project.id, position, ...t } });
      for (const c of clips) {
        await ctx.prisma.clip.create({ data: { ...c, trackId: track.id, properties: c.properties as Prisma.InputJsonValue, effects: c.effects as Prisma.InputJsonValue, transitions: c.transitions as Prisma.InputJsonValue } });
      }
    }
    return project;
  }

  it('exporte un MP4 H.264/AAC à la résolution demandée et débite l’export', async () => {
    const project = await projectWithTimeline();
    const job = await ctx.prisma.renderJob.create({ data: { organizationId: orgId, projectId: project.id, userId, resolution: '720p', idempotencyKey: 'r1', editorRevision: 1 } });
    await reserveCredits(ctx.prisma, { organizationId: orgId, amount: 5, kind: 'render', refId: job.id, description: 'test' });
    const before = await getCreditBalance(ctx.prisma, orgId);
    await processRender(ctx, job.id);
    const done = await ctx.prisma.renderJob.findUniqueOrThrow({ where: { id: job.id }, include: { outputMedia: true } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('COMPLETED');
    expect(done.progress).toBe(100);
    const local = await ctx.storage.toLocalFile(done.outputMedia!.storageKey);
    try {
      const info = await probe(ctx.ffprobe, local.path);
      expect(info).toMatchObject({ width: 1280, height: 720, codec: 'h264', hasAudio: true });
      expect(info.duration).toBeCloseTo(3, 0);
    } finally {
      await local.cleanup();
    }
    const after = await getCreditBalance(ctx.prisma, orgId);
    expect(before.balance - after.balance).toBe(5);
    expect(before.reserved - after.reserved).toBe(5);
    expect(await ctx.prisma.notification.count({ where: { userId, type: 'render.completed' } })).toBe(1);
  });

  it('annule un rendu demandé et libère la réservation', async () => {
    const project = await projectWithTimeline();
    const job = await ctx.prisma.renderJob.create({ data: { organizationId: orgId, projectId: project.id, userId, idempotencyKey: 'r2', cancelRequested: true } });
    await reserveCredits(ctx.prisma, { organizationId: orgId, amount: 5, kind: 'render', refId: job.id, description: 'test' });
    const before = await getCreditBalance(ctx.prisma, orgId);
    await processRender(ctx, job.id);
    expect((await ctx.prisma.renderJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('CANCELLED');
    const after = await getCreditBalance(ctx.prisma, orgId);
    expect(after.balance).toBe(before.balance);
    expect(before.reserved - after.reserved).toBe(5);
  });
});

describe('Analyse des réponses de modèle', () => {
  it('accepte un JSON entouré de texte et borne les champs', () => {
    const sb = parseStoryboard('Voici :\n```json\n{"title":"T","scenes":[{"title":"A","duration":999},{"duration":"x"}]}\n```');
    expect(sb.scenes).toHaveLength(2);
    expect(sb.scenes[0]!.duration).toBe(120);
    expect(sb.scenes[1]!.duration).toBe(4);
  });
  it('refuse une réponse sans scène', () => {
    expect(() => parseStoryboard('{"title":"vide"}')).toThrow();
  });
});

describe('Files BullMQ', () => {
  it('consomme un travail mis en file comme le fait l’API', async () => {
    const { Queue, QueueEvents } = await import('bullmq');
    const { QUEUE_NAMES } = await import('@neurovideo/shared');
    const { startWorkers } = await import('../src/workers');
    const running = startWorkers(ctx, { generations: 1, renders: 1, media: 1 });
    const queue = new Queue(QUEUE_NAMES.MEDIA, { connection: ctx.redis });
    const events = new QueueEvents(QUEUE_NAMES.MEDIA, { connection: ctx.redis.duplicate() });
    try {
      const key = buildStorageKey(orgId, 'media', 'png');
      await ctx.storage.put(key, PNG, 'image/png');
      const m = await ctx.prisma.mediaAsset.create({
        data: { organizationId: orgId, type: 'IMAGE', name: 'file.png', mimeType: 'image/png', extension: 'png', size: BigInt(PNG.length), storageKey: key },
      });
      await events.waitUntilReady();
      const job = await queue.add('process', { mediaId: m.id }, { jobId: `media-${m.id}` });
      await job.waitUntilFinished(events, 30_000);
      expect((await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('READY');
    } finally {
      await running.close();
      await queue.close();
      await events.close();
    }
  });
});
