import { loadEnv } from '@neurovideo/configuration';
import { createWorkerContext } from './context';
import { startWorkers } from './workers';

async function main() {
  const env = loadEnv();
  const ctx = createWorkerContext(env);
  const running = startWorkers(ctx);
  console.log(`Worker NeuroVideo démarré (FFmpeg : ${ctx.ffmpeg}, police : ${ctx.fontFile ?? 'aucune'})`);

  const shutdown = async (signal: string) => {
    console.log(`${signal} reçu : arrêt après les travaux en cours…`);
    await running.close();
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(`Démarrage du worker impossible : ${(err as Error).message}`);
  process.exit(1);
});
