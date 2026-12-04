/** Timecode HH:MM:SS:FF. */
export function formatTimecode(seconds: number, fps: number): string {
  const totalFrames = Math.max(0, Math.round(seconds * fps));
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(frames)}`;
}

/** Format court mm:ss.d pour la règle temporelle. */
export function formatShort(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.abs(rest - Math.round(rest)) < 1e-6;
  return `${m}:${whole ? Math.round(rest).toString().padStart(2, '0') : rest.toFixed(1).padStart(4, '0')}`;
}

/** Aligne un temps sur la grille des images. */
export function snapToFrame(seconds: number, fps: number): number {
  return Math.round(seconds * fps) / fps;
}

export function stepFrame(seconds: number, fps: number, direction: 1 | -1): number {
  return Math.max(0, snapToFrame(seconds, fps) + direction / fps);
}

/** Pas de graduation de la règle adapté au zoom (pixels par seconde). */
export function rulerStep(pixelsPerSecond: number): { major: number; minor: number } {
  const candidates = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = candidates.find((c) => c * pixelsPerSecond >= 80) ?? 600;
  return { major, minor: major / 5 };
}
