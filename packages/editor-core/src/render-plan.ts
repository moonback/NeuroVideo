// Traduit un projet de l'éditeur en commande FFmpeg (filter_complex). Pur : aucun accès disque.
import { clipEnd, projectDuration } from './operations';
import type { Clip, ClipEffect, EditorProject, MediaInfo } from './types';

export interface RenderMediaSource {
  /** Chemin local du fichier source. */
  path: string;
  type: MediaInfo['type'];
  hasAudio: boolean;
  duration: number | null;
}

export interface RenderOptions {
  width: number;
  height: number;
  fps: number;
  outputPath: string;
  /** Police TrueType pour les textes ; requise si le projet contient des clips texte. */
  fontFile?: string;
  /** Chemin du fichier texte à utiliser pour un clip (le worker écrit `textFiles`). */
  textFilePath: (clipId: string) => string;
  crf?: number;
  preset?: string;
}

export interface RenderPlan {
  args: string[];
  filterGraph: string;
  duration: number;
  textFiles: { path: string; content: string }[];
  inputCount: number;
}

export class RenderPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RenderPlanError';
  }
}

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

/** Échappe une valeur (chemin) pour une option de filtre FFmpeg. */
export function escapeFilterValue(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/'/g, "'\\''").replace(/:/g, '\\:');
  return `'${normalized}'`;
}

function hexColor(hex: string | undefined, fallback: string): string {
  const v = (hex ?? fallback).replace('#', '');
  const rgb = v.slice(0, 6);
  const alpha = v.length === 8 ? parseInt(v.slice(6, 8), 16) / 255 : 1;
  return `0x${rgb}@${n(alpha)}`;
}

function effectFilters(effects: ClipEffect[]): string[] {
  const out: string[] = [];
  for (const e of effects) {
    switch (e.type) {
      case 'brightness':
        out.push(`eq=brightness=${n(Math.max(-1, Math.min(1, e.value)))}`);
        break;
      case 'contrast':
        out.push(`eq=contrast=${n(Math.max(0, Math.min(3, e.value)))}`);
        break;
      case 'saturation':
        out.push(`eq=saturation=${n(Math.max(0, Math.min(3, e.value)))}`);
        break;
      case 'blur':
        if (e.value > 0) out.push(`gblur=sigma=${n(Math.min(30, e.value))}`);
        break;
      case 'grayscale':
        out.push('hue=s=0');
        break;
      case 'sepia':
        out.push('colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131');
        break;
    }
  }
  return out;
}

/** Durées de fondu effectives (champs fadeIn/fadeOut + transitions « fade/dissolve »). */
export function fadeDurations(clip: Clip): { fadeIn: number; fadeOut: number } {
  const tIn = clip.transitions.find((t) => t.position === 'in')?.duration ?? 0;
  const tOut = clip.transitions.find((t) => t.position === 'out')?.duration ?? 0;
  const half = clip.duration / 2;
  return { fadeIn: Math.min(half, Math.max(clip.fadeIn, tIn)), fadeOut: Math.min(half, Math.max(clip.fadeOut, tOut)) };
}

/** atempo n'accepte que [0.5, 2] : on chaîne plusieurs filtres si besoin. */
function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) {
    out.push('atempo=2');
    s /= 2;
  }
  while (s < 0.5) {
    out.push('atempo=0.5');
    s /= 0.5;
  }
  if (Math.abs(s - 1) > 1e-6) out.push(`atempo=${n(s)}`);
  return out;
}

export function buildRenderPlan(
  project: EditorProject,
  resolveMedia: (mediaId: string) => RenderMediaSource | undefined,
  options: RenderOptions,
): RenderPlan {
  const duration = projectDuration(project);
  if (duration <= 0) throw new RenderPlanError('La timeline est vide : rien à exporter');
  const { width: W, height: H, fps } = options;
  if (W % 2 !== 0 || H % 2 !== 0) throw new RenderPlanError('La résolution doit être paire');

  const inputs: string[][] = [];
  const filters: string[] = [];
  const textFiles: RenderPlan['textFiles'] = [];
  const missing = new Set<string>();

  // Entrée 0 : fond uni de la durée du projet.
  const bg = project.settings.backgroundColor.replace('#', '0x');
  inputs.push(['-f', 'lavfi', '-i', `color=c=${bg}:s=${W}x${H}:r=${fps}:d=${n(duration)}`]);
  let current = '[0:v]';
  let layer = 0;
  const audioLabels: string[] = [];

  // Composition : de la piste du bas vers celle du haut.
  for (let ti = project.tracks.length - 1; ti >= 0; ti--) {
    const track = project.tracks[ti]!;
    for (const clip of track.clips) {
      if (clip.type === 'TEXT' || !clip.mediaId) continue;
      const media = resolveMedia(clip.mediaId);
      if (!media) {
        missing.add(clip.mediaId);
        continue;
      }
      const isImage = media.type === 'IMAGE';
      const isAudioOnly = media.type === 'AUDIO';
      const sourceLength = clip.duration * clip.speed;
      const index = inputs.length;
      if (isImage) {
        inputs.push(['-loop', '1', '-framerate', String(fps), '-t', n(clip.duration), '-i', media.path]);
      } else {
        inputs.push(['-ss', n(clip.sourceStart), '-t', n(sourceLength), '-i', media.path]);
      }
      const { fadeIn, fadeOut } = fadeDurations(clip);

      // ----- Vidéo / image -----
      if (!isAudioOnly && !track.hidden && track.type !== 'AUDIO') {
        const p = clip.properties;
        const chain: string[] = [];
        if (p.crop) {
          chain.push(`crop=w=iw*${n(p.crop.width)}:h=ih*${n(p.crop.height)}:x=iw*${n(p.crop.x)}:y=ih*${n(p.crop.y)}`);
        }
        chain.push(isImage ? 'setpts=PTS-STARTPTS' : `setpts=(PTS-STARTPTS)/${n(clip.speed)}`);
        chain.push(`fps=${fps}`);
        const s = p.scale ?? 1;
        const tw = Math.max(2, Math.round((W * s) / 2) * 2);
        const th = Math.max(2, Math.round((H * s) / 2) * 2);
        if (p.fit === 'cover') {
          chain.push(`scale=${tw}:${th}:force_original_aspect_ratio=increase:force_divisible_by=2`, `crop=${tw}:${th}`);
        } else {
          chain.push(`scale=${tw}:${th}:force_original_aspect_ratio=decrease:force_divisible_by=2`);
        }
        chain.push(...effectFilters(clip.effects));
        chain.push('format=yuva420p');
        if (p.rotation) {
          const rad = n((p.rotation * Math.PI) / 180);
          chain.push(`rotate=${rad}:c=none:ow='rotw(${rad})':oh='roth(${rad})'`);
        }
        if (clip.opacity < 1) chain.push(`colorchannelmixer=aa=${n(clip.opacity)}`);
        if (fadeIn > 0) chain.push(`fade=t=in:st=0:d=${n(fadeIn)}:alpha=1`);
        if (fadeOut > 0) chain.push(`fade=t=out:st=${n(clip.duration - fadeOut)}:d=${n(fadeOut)}:alpha=1`);
        chain.push(`trim=duration=${n(clip.duration)}`);
        chain.push(`setpts=PTS+${n(clip.start)}/TB`);
        const vLabel = `[v${layer}]`;
        filters.push(`[${index}:v]${chain.join(',')}${vLabel}`);
        const x = n(p.x ?? 0.5);
        const y = n(p.y ?? 0.5);
        const out = `[c${layer}]`;
        filters.push(
          `${current}${vLabel}overlay=x='main_w*${x}-overlay_w/2':y='main_h*${y}-overlay_h/2':enable='between(t,${n(clip.start)},${n(clipEnd(clip))})':eof_action=pass${out}`,
        );
        current = out;
        layer++;
      }

      // ----- Audio -----
      const hasAudio = isAudioOnly || (media.type === 'VIDEO' && media.hasAudio);
      if (hasAudio && !track.muted && clip.volume > 0 && track.volume > 0) {
        const chain = [
          'asetpts=PTS-STARTPTS',
          'aformat=sample_rates=48000:channel_layouts=stereo',
          ...atempoChain(clip.speed),
          `volume=${n(clip.volume * track.volume)}`,
          `atrim=duration=${n(clip.duration)}`,
        ];
        if (fadeIn > 0) chain.push(`afade=t=in:st=0:d=${n(fadeIn)}`);
        if (fadeOut > 0) chain.push(`afade=t=out:st=${n(clip.duration - fadeOut)}:d=${n(fadeOut)}`);
        const delayMs = Math.round(clip.start * 1000);
        if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`);
        const label = `[a${audioLabels.length}]`;
        filters.push(`[${index}:a]${chain.join(',')}${label}`);
        audioLabels.push(label);
      }
    }
  }

  if (missing.size > 0) {
    throw new RenderPlanError(`Médias introuvables ou inaccessibles : ${[...missing].join(', ')}`);
  }

  // ----- Textes, titres et sous-titres (au-dessus de tout, dans l'ordre des pistes) -----
  const textClips: Clip[] = [];
  for (let ti = project.tracks.length - 1; ti >= 0; ti--) {
    const track = project.tracks[ti]!;
    if (track.hidden) continue;
    for (const clip of track.clips) if (clip.type === 'TEXT' && clip.properties.text?.trim()) textClips.push(clip);
  }
  if (textClips.length > 0) {
    if (!options.fontFile) throw new RenderPlanError('Aucune police configurée (FONT_FILE) pour rendre les textes');
    const font = escapeFilterValue(options.fontFile);
    const draws = textClips.map((clip) => {
      const p = clip.properties;
      const path = options.textFilePath(clip.id);
      textFiles.push({ path, content: p.text! });
      const a = n(clip.start);
      const b = n(clipEnd(clip));
      const { fadeIn, fadeOut } = fadeDurations(clip);
      const fi = fadeIn > 0 ? `if(lt(t,${a}+${n(fadeIn)}),(t-${a})/${n(fadeIn)},1)` : '1';
      const fo = fadeOut > 0 ? `if(gt(t,${b}-${n(fadeOut)}),(${b}-t)/${n(fadeOut)},1)` : '1';
      const alpha = `${fi}*${fo}*${n(clip.opacity)}`;
      const size = Math.round((p.fontSize ?? (p.subtitle ? 42 : 72)) * (H / 1080));
      const parts = [
        `fontfile=${font}`,
        `textfile=${escapeFilterValue(path)}`,
        'expansion=none',
        `fontsize=${size}`,
        `fontcolor=${hexColor(p.color, '#ffffff')}`,
        `x='w*${n(p.x ?? 0.5)}-text_w/2'`,
        `y='h*${n(p.y ?? (p.subtitle ? 0.88 : 0.5))}-text_h/2'`,
        `alpha='${alpha}'`,
        `enable='between(t,${a},${b})'`,
      ];
      if (p.backgroundColor) parts.push('box=1', `boxcolor=${hexColor(p.backgroundColor, '#000000')}`, `boxborderw=${Math.round(size / 3)}`);
      return `drawtext=${parts.join(':')}`;
    });
    filters.push(`${current}${draws.join(',')}[txt]`);
    current = '[txt]';
  }
  filters.push(`${current}format=yuv420p[vout]`);

  // ----- Mixage audio -----
  if (audioLabels.length > 0) {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0,apad,atrim=duration=${n(duration)}[aout]`,
    );
  } else {
    const silent = inputs.length;
    inputs.push(['-f', 'lavfi', '-t', n(duration), '-i', 'anullsrc=r=48000:cl=stereo']);
    filters.push(`[${silent}:a]atrim=duration=${n(duration)}[aout]`);
  }

  const filterGraph = filters.join(';\n');
  const args = [
    '-hide_banner',
    '-y',
    ...inputs.flat(),
    '-filter_complex',
    filterGraph,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    options.preset ?? 'veryfast',
    '-crf',
    String(options.crf ?? 20),
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-t',
    n(duration),
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    options.outputPath,
  ];
  return { args, filterGraph, duration, textFiles, inputCount: inputs.length };
}

/** Dimensions de sortie pour une hauteur cible en respectant le ratio du projet (valeurs paires). */
export function outputSize(settings: { width: number; height: number }, targetHeight: number): { width: number; height: number } {
  const landscape = settings.width >= settings.height;
  const ratio = settings.width / settings.height;
  // Pour le portrait, la « résolution » cible s'applique à la largeur (ex. 1080p -> 1080x1920).
  if (landscape) {
    const height = targetHeight;
    return { width: Math.round((height * ratio) / 2) * 2, height };
  }
  const width = targetHeight;
  return { width, height: Math.round(width / ratio / 2) * 2 };
}
