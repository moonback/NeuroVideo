import { createTextClip } from './operations';
import type { Clip } from './types';

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTime(t: string): number {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(t.trim());
  if (!m) throw new Error(`Horodatage invalide : ${t}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]!.padEnd(3, '0')) / 1000;
}

/** Analyse un fichier SRT ou WebVTT simple. */
export function parseSubtitles(content: string): SubtitleCue[] {
  const blocks = content.replace(/\r/g, '').replace(/^WEBVTT[^\n]*\n/, '').split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const timeIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeIndex < 0) continue;
    const [a, b] = lines[timeIndex]!.split('-->');
    const start = parseTime(a!);
    const end = parseTime(b!.trim().split(/\s+/)[0]!);
    const text = lines.slice(timeIndex + 1).join('\n').replace(/<[^>]+>/g, '');
    if (end > start && text) cues.push({ start, end, text });
  }
  return cues;
}

/** Convertit des sous-titres en clips texte (piste TEXT). */
export function cuesToClips(cues: SubtitleCue[], offset = 0): Clip[] {
  return cues.map((c) => createTextClip(c.text, offset + c.start, c.end - c.start, true));
}
