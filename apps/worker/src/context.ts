import { Emitter } from '@socket.io/redis-emitter';
import IORedis, { type Redis } from 'ioredis';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stat, unlink } from 'node:fs/promises';
import type { Env } from '@neurovideo/configuration';
import { createPrismaClient, recordProviderCall, resolveProviderApiKey, type AIProvider, type DbClient, type MediaAsset, type Prisma } from '@neurovideo/database';
import { ProviderRegistry, type OpenRouterOptions, type ProviderContext } from '@neurovideo/provider-adapters';
import type { WsEvent } from '@neurovideo/shared';
import { buildStorageKey, createStorage, makeTempDir, type StorageDriver } from '@neurovideo/storage';
import { makeTestVideo, makeThumbnail, probe } from './ffmpeg';

export interface WorkerContext {
  env: Env;
  prisma: DbClient;
  redis: Redis;
  storage: StorageDriver;
  registry: ProviderRegistry;
  ffmpeg: string;
  ffprobe: string;
  /** Police des textes : FONT_FILE, sinon DejaVu/Arial si présentes sur le système. */
  fontFile?: string;
  emit: (room: { orgId?: string; userId?: string }, event: WsEvent, payload: unknown) => void;
  notify: (input: { userId: string; organizationId: string; type: string; title: string; body: string; data?: Prisma.InputJsonValue }) => Promise<void>;
  providerContext: (provider: AIProvider, organizationId: string, signal?: AbortSignal) => Promise<ProviderContext>;
  /** Range un fichier local dans le stockage et crée le MediaAsset (analyse + miniature). */
  ingestFile: (input: IngestInput) => Promise<MediaAsset>;
  close: () => Promise<void>;
}

export interface IngestInput {
  organizationId: string;
  projectId?: string | null;
  userId?: string | null;
  localPath: string;
  name: string;
  type: 'VIDEO' | 'IMAGE' | 'AUDIO' | 'EXPORT';
  source: 'GENERATION' | 'RENDER' | 'UPLOAD';
  mimeType: string;
  extension: string;
  folder: 'media' | 'renders' | 'generations';
  metadata?: Prisma.InputJsonValue;
}

export function createWorkerContext(env: Env): WorkerContext {
  const prisma = createPrismaClient(env.DATABASE_URL);
  const redis = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const storage = createStorage(env);
  const emitter = new Emitter(redis);
  const ffmpeg = env.FFMPEG_PATH || 'ffmpeg';
  const ffprobe = env.FFPROBE_PATH || 'ffprobe';
  const fontFile =
    env.FONT_FILE ||
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf', 'C:/Windows/Fonts/DejaVuSans.ttf', 'C:/Windows/Fonts/arial.ttf'].find((p) => existsSync(p));
  const registry = new ProviderRegistry({
    openrouter: { origin: env.OPENROUTER_API_ORIGIN as OpenRouterOptions['origin'], appUrl: env.FRONTEND_URL },
    enableMock: env.ENABLE_MOCK_PROVIDER,
    nodeEnv: env.NODE_ENV,
    mock: { videoFactory: ({ duration }) => makeTestVideo(ffmpeg, duration), videoDelayMs: 500 },
  });

  const emit: WorkerContext['emit'] = (room, event, payload) => {
    if (room.orgId) emitter.to(`org:${room.orgId}`).emit(event, payload);
    if (room.userId) emitter.to(`user:${room.userId}`).emit(event, payload);
  };

  const ctx: WorkerContext = {
    env,
    prisma,
    redis,
    storage,
    registry,
    ffmpeg,
    ffprobe,
    fontFile,
    emit,
    async notify(input) {
      const n = await prisma.notification.create({ data: { ...input, data: input.data ?? {} } });
      emit({ userId: input.userId }, 'notification:new', n);
    },
    async providerContext(provider, organizationId, signal) {
      const { apiKey } = await resolveProviderApiKey(prisma, {
        organizationId,
        provider,
        encryptionKey: env.ENCRYPTION_KEY,
        envKeys: { openrouter: env.OPENROUTER_API_KEY },
      });
      return { apiKey, signal, onCall: (log) => void recordProviderCall(prisma, { providerId: provider.id, organizationId, ...log }) };
    },
    async ingestFile(input) {
      const info = await probe(ffprobe, input.localPath);
      if (input.type !== 'IMAGE' && input.type !== 'AUDIO' && !info.hasVideo) throw new Error('Le fichier produit ne contient pas de piste vidéo');
      const key = buildStorageKey(input.organizationId, input.folder, input.extension);
      let thumbnailKey: string | null = null;
      const tmp = await makeTempDir('nv-thumb-');
      try {
        const thumb = join(tmp.dir, 'thumb.jpg');
        await makeThumbnail(ffmpeg, input.localPath, thumb, input.type, info.duration);
        thumbnailKey = buildStorageKey(input.organizationId, 'thumbnails', 'jpg');
        await storage.putFile(thumbnailKey, thumb, 'image/jpeg', true);
      } catch {
        thumbnailKey = null; // une miniature manquante n'invalide pas le média
      } finally {
        await tmp.cleanup();
      }
      const { size } = await stat(input.localPath);
      await storage.putFile(key, input.localPath, input.mimeType, true);
      await unlink(input.localPath).catch(() => undefined);
      return prisma.mediaAsset.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId ?? null,
          uploadedById: input.userId ?? null,
          type: input.type,
          source: input.source,
          status: 'READY',
          name: input.name,
          mimeType: input.mimeType,
          extension: input.extension,
          size: BigInt(size),
          storageKey: key,
          thumbnailKey,
          duration: info.duration,
          width: info.width,
          height: info.height,
          fps: info.fps,
          codec: info.codec,
          hasAudio: info.hasAudio,
          metadata: input.metadata ?? {},
        },
      });
    },
    async close() {
      await prisma.$disconnect();
      await redis.quit().catch(() => undefined);
    },
  };
  return ctx;
}
