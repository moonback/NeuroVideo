import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { creditKeys, finalizeCredits } from '@neurovideo/database';
import { buildRenderPlan, outputSize, projectFromRows, type RenderMediaSource } from '@neurovideo/editor-core';
import { RENDER_RESOLUTIONS, WsEvent, type RenderResolution } from '@neurovideo/shared';
import { makeTempDir } from '@neurovideo/storage';
import type { WorkerContext } from '../context';
import { FfmpegError, runFfmpeg } from '../ffmpeg';

class RenderCancelled extends Error {}

/** Exporte la timeline d'un projet en MP4 (H.264/AAC) via FFmpeg. */
export async function processRender(ctx: WorkerContext, renderJobId: string): Promise<void> {
  const { prisma } = ctx;
  const job = await prisma.renderJob.findUnique({ where: { id: renderJobId }, include: { project: true } });
  if (!job || ['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) return;
  const room = { orgId: job.organizationId };
  const payload = (extra: Record<string, unknown>) => ({ id: job.id, projectId: job.projectId, ...extra });

  const release = (description: string) =>
    finalizeCredits(prisma, { organizationId: job.organizationId, kind: 'render', refId: job.id, charge: 0, description });

  if (job.cancelRequested) {
    await prisma.renderJob.update({ where: { id: job.id }, data: { status: 'CANCELLED', completedAt: new Date() } });
    await release('Libération — export annulé');
    ctx.emit(room, WsEvent.RENDER_FAILED, payload({ status: 'CANCELLED' }));
    return;
  }

  const started = Date.now();
  await prisma.renderJob.update({ where: { id: job.id }, data: { status: 'PROCESSING', startedAt: new Date(), progress: 0 } });
  ctx.emit(room, WsEvent.RENDER_PROGRESS, payload({ status: 'PROCESSING', progress: 0 }));

  const tmp = await makeTempDir('nv-render-');
  const localCopies: (() => Promise<void>)[] = [];
  const abort = new AbortController();
  let cancelPoll: NodeJS.Timeout | undefined;
  try {
    const state = await prisma.editorState.findUnique({ where: { projectId: job.projectId } });
    if (!state) throw new Error('Projet jamais enregistré : rien à exporter');
    const tracks = await prisma.track.findMany({ where: { projectId: job.projectId }, include: { clips: true }, orderBy: { position: 'asc' } });
    const project = projectFromRows(state, tracks);

    // Médias : uniquement ceux de l'organisation du rendu (aucun accès inter-organisations).
    const ids = [...new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)).filter((id): id is string => Boolean(id)))];
    const media = await prisma.mediaAsset.findMany({ where: { id: { in: ids }, organizationId: job.organizationId, status: 'READY' } });
    const sources = new Map<string, RenderMediaSource>();
    for (const m of media) {
      const local = await ctx.storage.toLocalFile(m.storageKey);
      localCopies.push(local.cleanup);
      sources.set(m.id, { path: local.path, type: m.type === 'EXPORT' ? 'VIDEO' : (m.type as RenderMediaSource['type']), hasAudio: Boolean(m.hasAudio), duration: m.duration });
    }

    const [, targetHeight] = RENDER_RESOLUTIONS[job.resolution as RenderResolution] ?? RENDER_RESOLUTIONS['1080p'];
    const size = outputSize(project.settings, targetHeight);
    const outputPath = join(tmp.dir, 'export.mp4');
    const plan = buildRenderPlan(project, (id) => sources.get(id), {
      ...size,
      fps: project.settings.fps,
      outputPath,
      fontFile: ctx.fontFile,
      textFilePath: (clipId) => join(tmp.dir, `text-${clipId.replace(/[^a-zA-Z0-9_-]/g, '_')}.txt`),
    });
    for (const f of plan.textFiles) await writeFile(f.path, f.content, 'utf8');

    // Annulation : sondage de la demande en base pendant le rendu.
    cancelPoll = setInterval(async () => {
      const fresh = await prisma.renderJob.findUnique({ where: { id: job.id }, select: { cancelRequested: true } }).catch(() => null);
      if (fresh?.cancelRequested) abort.abort();
    }, 1500);

    let lastUpdate = 0;
    await runFfmpeg(ctx.ffmpeg, plan.args, {
      signal: abort.signal,
      onProgress: (seconds) => {
        const progress = Math.min(99, Math.round((seconds / plan.duration) * 100));
        if (Date.now() - lastUpdate < 1000) return;
        lastUpdate = Date.now();
        void prisma.renderJob.update({ where: { id: job.id }, data: { progress } }).catch(() => undefined);
        ctx.emit(room, WsEvent.RENDER_PROGRESS, payload({ status: 'PROCESSING', progress }));
      },
    }).catch((err) => {
      if (abort.signal.aborted) throw new RenderCancelled();
      throw err;
    });
    clearInterval(cancelPoll);

    const asset = await ctx.ingestFile({
      organizationId: job.organizationId,
      projectId: job.projectId,
      userId: job.userId,
      localPath: outputPath,
      name: `${job.project.name} — export ${job.resolution}.mp4`,
      type: 'EXPORT',
      source: 'RENDER',
      mimeType: 'video/mp4',
      extension: 'mp4',
      folder: 'renders',
      metadata: { renderJobId: job.id },
    });
    const reservation = await prisma.creditTransaction.findUnique({ where: { idempotencyKey: creditKeys.reserve('render', job.id) } });
    await finalizeCredits(prisma, {
      organizationId: job.organizationId,
      kind: 'render',
      refId: job.id,
      charge: reservation?.reservedDelta ?? 0,
      description: `Export ${job.resolution} — ${job.project.name}`,
    });
    const done = await prisma.renderJob.update({
      where: { id: job.id },
      data: { status: 'COMPLETED', progress: 100, outputMediaId: asset.id, completedAt: new Date(), renderTimeMs: Date.now() - started, durationSeconds: plan.duration },
    });
    ctx.emit(room, WsEvent.RENDER_COMPLETED, payload({ status: 'COMPLETED', progress: 100, outputMediaId: done.outputMediaId, outputUrl: `/api/media/${asset.id}/file?download=1` }));
    await ctx.notify({
      userId: job.userId,
      organizationId: job.organizationId,
      type: 'render.completed',
      title: 'Export terminé',
      body: `L'export ${job.resolution} de « ${job.project.name} » est prêt.`,
      data: { renderJobId: job.id, projectId: job.projectId, mediaId: asset.id },
    });
  } catch (err) {
    if (cancelPoll) clearInterval(cancelPoll);
    if (err instanceof RenderCancelled) {
      await prisma.renderJob.update({ where: { id: job.id }, data: { status: 'CANCELLED', completedAt: new Date() } });
      await release('Libération — export annulé');
      ctx.emit(room, WsEvent.RENDER_FAILED, payload({ status: 'CANCELLED' }));
      return;
    }
    const message = (err as Error).message.slice(0, 500);
    await prisma.renderJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', error: message, logs: err instanceof FfmpegError ? err.stderrTail.slice(-4000) : null, completedAt: new Date() },
    });
    await release('Libération — échec de l’export');
    ctx.emit(room, WsEvent.RENDER_FAILED, payload({ status: 'FAILED', error: message }));
    await ctx.notify({
      userId: job.userId,
      organizationId: job.organizationId,
      type: 'render.failed',
      title: 'Échec de l’export',
      body: `L'export de « ${job.project.name} » a échoué : ${message}`,
      data: { renderJobId: job.id, projectId: job.projectId },
    });
  } finally {
    await tmp.cleanup();
    for (const cleanup of localCopies) await cleanup().catch(() => undefined);
  }
}
