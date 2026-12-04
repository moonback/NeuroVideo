import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeTempDir } from '@neurovideo/storage';

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = 'FfmpegError';
  }
}

/**
 * Lance FFmpeg sans shell (arguments passés tels quels : aucune injection possible).
 * `onProgress` reçoit le temps de sortie (s) lu sur `-progress pipe:1`.
 */
export function runFfmpeg(
  bin: string,
  args: string[],
  options: { onProgress?: (seconds: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line.trim());
        if (m) options.onProgress?.(Number(m[1]) / 1e6);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8000);
    });
    const abort = () => child.kill('SIGKILL');
    options.signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (err) => reject(new FfmpegError(`FFmpeg introuvable ou non exécutable : ${err.message}`, '')));
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', abort);
      if (options.signal?.aborted) return reject(new FfmpegError('Rendu annulé', stderr));
      if (code === 0) return resolve();
      const lastLine = stderr.trim().split('\n').filter(Boolean).at(-1) ?? 'erreur inconnue';
      reject(new FfmpegError(`FFmpeg a échoué (code ${code}) : ${lastLine}`, stderr));
    });
  });
}

export interface ProbeResult {
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  codec: string | null;
  hasAudio: boolean;
  hasVideo: boolean;
  formatName: string | null;
}

export async function probe(bin: string, path: string): Promise<ProbeResult> {
  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn(bin, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-2000)));
    child.on('error', (err) => reject(new FfmpegError(`FFprobe introuvable : ${err.message}`, '')));
    child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new FfmpegError(`Fichier illisible : ${stderr.trim() || code}`, stderr))));
  });
  const data = JSON.parse(out) as {
    format?: { duration?: string; format_name?: string };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string }[];
  };
  const video = data.streams?.find((s) => s.codec_type === 'video');
  const audio = data.streams?.find((s) => s.codec_type === 'audio');
  const rate = video?.avg_frame_rate?.split('/').map(Number);
  const fps = rate && rate[1] ? rate[0]! / rate[1] : null;
  const duration = Number(data.format?.duration ?? video?.duration ?? audio?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: fps && Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : null,
    codec: video?.codec_name ?? audio?.codec_name ?? null,
    hasAudio: Boolean(audio),
    hasVideo: Boolean(video),
    formatName: data.format?.format_name ?? null,
  };
}

/** Miniature JPEG 480 px de large : image fixe, image d'une vidéo ou forme d'onde audio. */
export async function makeThumbnail(bin: string, input: string, output: string, kind: string, duration: number | null) {
  if (kind === 'AUDIO') {
    await runFfmpeg(bin, ['-hide_banner', '-y', '-i', input, '-filter_complex', 'showwavespic=s=480x160:colors=0x8b5cf6', '-frames:v', '1', '-q:v', '4', output]);
    return;
  }
  const seek = kind === 'IMAGE' ? [] : ['-ss', String(Math.min(1, (duration ?? 0) / 2))];
  await runFfmpeg(bin, ['-hide_banner', '-y', ...seek, '-i', input, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', output]);
}

/** Vidéo synthétique (mire + tonalité) utilisée uniquement par le fournisseur simulé hors production. */
export async function makeTestVideo(bin: string, duration: number): Promise<Uint8Array> {
  const tmp = await makeTempDir('nv-mock-');
  try {
    const out = join(tmp.dir, 'mock.mp4');
    await runFfmpeg(bin, [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${duration}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${duration}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', out,
    ]);
    return new Uint8Array(await readFile(out));
  } finally {
    await tmp.cleanup();
  }
}
