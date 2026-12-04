import { Worker, type Job } from 'bullmq';
import { QUEUE_NAMES } from '@neurovideo/shared';
import type { WorkerContext } from './context';
import { processGeneration } from './processors/generation';
import { processMedia } from './processors/media';
import { processRender } from './processors/render';

/** Démarre les consommateurs des trois files. Renvoie une fonction d'arrêt propre. */
export function startWorkers(ctx: WorkerContext, concurrency = { generations: 4, renders: 1, media: 2 }) {
  const connection = ctx.redis;
  const workers = [
    new Worker(
      QUEUE_NAMES.GENERATIONS,
      (job: Job<{ generationId: string }>) =>
        processGeneration(ctx, job.data.generationId, { attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts ?? 1 }),
      // Les vidéos peuvent prendre plusieurs minutes : verrou long pour éviter une double exécution.
      { connection, concurrency: concurrency.generations, lockDuration: 120_000 },
    ),
    new Worker(QUEUE_NAMES.RENDERS, (job: Job<{ renderJobId: string }>) => processRender(ctx, job.data.renderJobId), {
      connection,
      concurrency: concurrency.renders,
      lockDuration: 120_000,
    }),
    new Worker(QUEUE_NAMES.MEDIA, (job: Job<{ mediaId: string }>) => processMedia(ctx, job.data.mediaId), {
      connection,
      concurrency: concurrency.media,
    }),
  ];
  for (const w of workers) {
    w.on('failed', (job, err) => console.error(`[${w.name}] travail ${job?.id} : ${err.message}`));
  }
  return {
    workers,
    async close() {
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}
