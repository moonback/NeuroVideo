import { open } from 'node:fs/promises';
import type { MediaType } from '@neurovideo/shared';

export interface SniffResult {
  type: MediaType;
  mimeType: string;
  extension: string;
}

/** Extensions acceptées par famille ; l'extension déclarée doit correspondre au contenu réel. */
const ALLOWED: Record<string, string[]> = {
  mp4: ['mp4', 'm4v'],
  mov: ['mov'],
  webm: ['webm'],
  png: ['png'],
  jpg: ['jpg', 'jpeg'],
  webp: ['webp'],
  gif: ['gif'],
  mp3: ['mp3'],
  wav: ['wav'],
  ogg: ['ogg', 'oga'],
  m4a: ['m4a', 'aac'],
  flac: ['flac'],
  srt: ['srt'],
  vtt: ['vtt'],
};

const FORMATS: Record<string, SniffResult> = {
  mp4: { type: 'VIDEO', mimeType: 'video/mp4', extension: 'mp4' },
  mov: { type: 'VIDEO', mimeType: 'video/quicktime', extension: 'mov' },
  webm: { type: 'VIDEO', mimeType: 'video/webm', extension: 'webm' },
  png: { type: 'IMAGE', mimeType: 'image/png', extension: 'png' },
  jpg: { type: 'IMAGE', mimeType: 'image/jpeg', extension: 'jpg' },
  webp: { type: 'IMAGE', mimeType: 'image/webp', extension: 'webp' },
  gif: { type: 'IMAGE', mimeType: 'image/gif', extension: 'gif' },
  mp3: { type: 'AUDIO', mimeType: 'audio/mpeg', extension: 'mp3' },
  wav: { type: 'AUDIO', mimeType: 'audio/wav', extension: 'wav' },
  ogg: { type: 'AUDIO', mimeType: 'audio/ogg', extension: 'ogg' },
  m4a: { type: 'AUDIO', mimeType: 'audio/mp4', extension: 'm4a' },
  flac: { type: 'AUDIO', mimeType: 'audio/flac', extension: 'flac' },
  srt: { type: 'SUBTITLE', mimeType: 'text/plain; charset=utf-8', extension: 'srt' },
  vtt: { type: 'SUBTITLE', mimeType: 'text/vtt; charset=utf-8', extension: 'vtt' },
};

/** Détecte le format à partir des octets de tête (signature), jamais du type MIME envoyé par le client. */
export function detectFormat(head: Buffer, declaredExt: string): string | null {
  const ascii = (start: number, end: number) => head.subarray(start, end).toString('latin1');
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'qt  ') return 'mov';
    if (brand.startsWith('M4A') || brand.startsWith('M4B')) return 'm4a';
    return 'mp4';
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(0, 4) === 'GIF8') return 'gif';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return declaredExt === 'aac' ? 'm4a' : 'mp3';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  // Sous-titres : texte UTF-8 sans octet nul.
  if (!head.includes(0) && (declaredExt === 'srt' || declaredExt === 'vtt')) {
    const raw = head.toString('utf8');
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // retire le BOM
    if (declaredExt === 'vtt' && text.startsWith('WEBVTT')) return 'vtt';
    if (declaredExt === 'srt' && /^\s*\d+\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(text)) return 'srt';
  }
  return null;
}

export function extensionOf(filename: string): string {
  const m = /\.([a-zA-Z0-9]{1,8})$/.exec(filename);
  return m ? m[1].toLowerCase() : '';
}

/** Vérifie signature + extension ; renvoie null si le fichier n'est pas un format autorisé. */
export async function sniffFile(path: string, originalName: string): Promise<SniffResult | null> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(512);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const declaredExt = extensionOf(originalName);
    const format = detectFormat(head.subarray(0, bytesRead), declaredExt);
    if (!format || !ALLOWED[format].includes(declaredExt)) return null;
    return FORMATS[format];
  } finally {
    await handle.close();
  }
}
