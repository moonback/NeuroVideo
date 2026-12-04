import { join } from 'node:path';
import { WsEvent } from '@neurovideo/shared';
import { buildStorageKey, makeTempDir } from '@neurovideo/storage';
import type { WorkerContext } from '../context';
import { makeThumbnail, probe } from '../ffmpeg';

/** Analyse un média importé (FFprobe), génère sa miniature et le passe à READY ou FAILED. */
export async function processMedia(ctx: WorkerContext, mediaId: string): Promise<void> {
  const media = await ctx.prisma.mediaAsset.findUnique({ where: { id: mediaId } });
  if (!media || media.status !== 'PROCESSING' || media.deletedAt) return;
  const local = await ctx.storage.toLocalFile(media.storageKey);
  const tmp = await makeTempDir('nv-media-');
  try {
    const info = await probe(ctx.ffprobe, local.path);
    if (media.type === 'VIDEO' && !info.hasVideo) throw new Error('Aucune piste vidéo détectée');
    if (media.type === 'AUDIO' && !info.hasAudio) throw new Error('Aucune piste audio détectée');
    let thumbnailKey: string | null = null;
    try {
      const thumb = join(tmp.dir, 'thumb.jpg');
      await makeThumbnail(ctx.ffmpeg, local.path, thumb, media.type, info.duration);
      thumbnailKey = buildStorageKey(media.organizationId, 'thumbnails', 'jpg');
      await ctx.storage.putFile(thumbnailKey, thumb, 'image/jpeg', true);
    } catch {
      thumbnailKey = null;
    }
    await ctx.prisma.mediaAsset.update({
      where: { id: media.id },
      data: {
        status: 'READY',
        thumbnailKey,
        duration: media.type === 'IMAGE' ? null : info.duration,
        width: info.width,
        height: info.height,
        fps: media.type === 'VIDEO' ? info.fps : null,
        codec: info.codec,
        hasAudio: info.hasAudio,
        metadata: { format: info.formatName },
        error: null,
      },
    });
  } catch (err) {
    await ctx.prisma.mediaAsset.update({ where: { id: media.id }, data: { status: 'FAILED', error: (err as Error).message.slice(0, 500) } });
  } finally {
    // La bibliothèque se met à jour sans rechargement (miniature, durée, statut).
    ctx.emit({ orgId: media.organizationId }, WsEvent.MEDIA_UPDATED, { mediaId: media.id });
    await tmp.cleanup();
    await local.cleanup();
  }
}
