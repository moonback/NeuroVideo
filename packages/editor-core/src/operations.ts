// Opérations pures sur la timeline : chaque fonction renvoie un nouveau projet sans muter l'entrée.
import { EditorError, type Clip, type EditorProject, type Track, type TrackType } from './types';

export const MIN_CLIP_DURATION = 0.04;
const EPS = 1e-6;

let idCounter = 0;
/** Identifiant unique côté client (suffisant pour des clés de clip, non sécuritaire). */
export function createId(prefix = 'clip'): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export const clipEnd = (clip: Pick<Clip, 'start' | 'duration'>) => clip.start + clip.duration;

/** Types de clips acceptés par chaque type de piste. */
export function trackAccepts(trackType: TrackType, clipType: TrackType): boolean {
  if (trackType === 'OVERLAY') return clipType === 'IMAGE' || clipType === 'VIDEO' || clipType === 'OVERLAY';
  if (trackType === 'VIDEO') return clipType === 'VIDEO' || clipType === 'IMAGE';
  return trackType === clipType;
}

export function findTrack(project: EditorProject, trackId: string): Track {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) throw new EditorError(`Piste introuvable : ${trackId}`);
  return track;
}

export function findClip(project: EditorProject, clipId: string): { track: Track; clip: Clip; index: number } {
  for (const track of project.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index]!, index };
  }
  throw new EditorError(`Clip introuvable : ${clipId}`);
}

export function projectDuration(project: EditorProject): number {
  let max = 0;
  for (const t of project.tracks) for (const c of t.clips) max = Math.max(max, clipEnd(c));
  return max;
}

function assertUnlocked(track: Track) {
  if (track.locked) throw new EditorError(`La piste « ${track.name} » est verrouillée`);
}

/** Vrai si l'intervalle [start, start+duration[ chevauche un autre clip de la piste. */
export function overlaps(track: Track, start: number, duration: number, ignoreIds: string[] = []): boolean {
  const end = start + duration;
  return track.clips.some((c) => !ignoreIds.includes(c.id) && start < clipEnd(c) - EPS && end > c.start + EPS);
}

function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.start - b.start);
}

function replaceTrack(project: EditorProject, track: Track): EditorProject {
  return { ...project, tracks: project.tracks.map((t) => (t.id === track.id ? track : t)) };
}

export function addTrack(project: EditorProject, track: Track, index = project.tracks.length): EditorProject {
  if (project.tracks.some((t) => t.id === track.id)) throw new EditorError('Piste déjà présente');
  const tracks = [...project.tracks];
  tracks.splice(Math.max(0, Math.min(index, tracks.length)), 0, track);
  return { ...project, tracks };
}

export function removeTrack(project: EditorProject, trackId: string): EditorProject {
  findTrack(project, trackId);
  return { ...project, tracks: project.tracks.filter((t) => t.id !== trackId) };
}

export function updateTrack(
  project: EditorProject,
  trackId: string,
  patch: Partial<Pick<Track, 'name' | 'muted' | 'locked' | 'hidden' | 'volume'>>,
): EditorProject {
  const track = findTrack(project, trackId);
  return replaceTrack(project, { ...track, ...patch });
}

export function addClip(project: EditorProject, trackId: string, clip: Clip): EditorProject {
  const track = findTrack(project, trackId);
  assertUnlocked(track);
  if (!trackAccepts(track.type, clip.type)) throw new EditorError(`Une piste ${track.type} n'accepte pas un clip ${clip.type}`);
  if (clip.duration < MIN_CLIP_DURATION) throw new EditorError('Durée de clip trop courte');
  if (clip.start < 0) throw new EditorError('Un clip ne peut pas commencer avant 0');
  if (overlaps(track, clip.start, clip.duration)) throw new EditorError('Le clip chevauche un autre clip de la piste');
  if (findClipSafe(project, clip.id)) throw new EditorError('Identifiant de clip déjà utilisé');
  return replaceTrack(project, { ...track, clips: sortClips([...track.clips, clip]) });
}

function findClipSafe(project: EditorProject, clipId: string) {
  try {
    return findClip(project, clipId);
  } catch {
    return undefined;
  }
}

export function removeClip(project: EditorProject, clipId: string): EditorProject {
  const { track } = findClip(project, clipId);
  assertUnlocked(track);
  return replaceTrack(project, { ...track, clips: track.clips.filter((c) => c.id !== clipId) });
}

export type ClipPatch = Partial<Omit<Clip, 'id' | 'type'>>;

/** Met à jour un clip (et le déplace éventuellement vers une autre piste). Valide chevauchements et verrous. */
export function updateClip(project: EditorProject, clipId: string, patch: ClipPatch, targetTrackId?: string): EditorProject {
  const { track, clip } = findClip(project, clipId);
  assertUnlocked(track);
  const next: Clip = { ...clip, ...patch, properties: patch.properties ?? clip.properties };
  if (next.duration < MIN_CLIP_DURATION - EPS) throw new EditorError('Durée de clip trop courte');
  if (next.start < -EPS) throw new EditorError('Un clip ne peut pas commencer avant 0');
  next.start = Math.max(0, next.start);
  if (next.sourceEnd !== null && next.sourceStart > next.sourceEnd) throw new EditorError('Points source invalides');

  const destination = targetTrackId && targetTrackId !== track.id ? findTrack(project, targetTrackId) : track;
  assertUnlocked(destination);
  if (!trackAccepts(destination.type, next.type)) {
    throw new EditorError(`Une piste ${destination.type} n'accepte pas un clip ${next.type}`);
  }
  if (overlaps(destination, next.start, next.duration, [clip.id])) {
    throw new EditorError('Le clip chevauche un autre clip de la piste');
  }
  if (destination.id === track.id) {
    return replaceTrack(project, { ...track, clips: sortClips(track.clips.map((c) => (c.id === clipId ? next : c))) });
  }
  const withoutSource = replaceTrack(project, { ...track, clips: track.clips.filter((c) => c.id !== clipId) });
  const dest = findTrack(withoutSource, destination.id);
  return replaceTrack(withoutSource, { ...dest, clips: sortClips([...dest.clips, next]) });
}

export function moveClip(project: EditorProject, clipId: string, start: number, targetTrackId?: string): EditorProject {
  return updateClip(project, clipId, { start: Math.max(0, start) }, targetTrackId);
}

/** Longueur maximale disponible dans la source (secondes de timeline) ; Infinity pour images/textes. */
export function maxSourceDuration(clip: Clip, mediaDuration: number | null | undefined): number {
  if (mediaDuration == null || clip.type === 'TEXT' || clip.type === 'IMAGE') return Infinity;
  return (mediaDuration - clip.sourceStart) / clip.speed;
}

/**
 * Trim : déplace le bord gauche (`start`) ou droit (`end`) du clip vers `time` (temps timeline).
 * Le bord gauche ajuste aussi le point d'entrée source pour garder l'image calée.
 */
export function trimClip(
  project: EditorProject,
  clipId: string,
  edge: 'start' | 'end',
  time: number,
  mediaDuration?: number | null,
): EditorProject {
  const { clip } = findClip(project, clipId);
  const end = clipEnd(clip);
  if (edge === 'end') {
    const limit = clip.start + maxSourceDuration(clip, mediaDuration);
    const newEnd = Math.min(Math.max(time, clip.start + MIN_CLIP_DURATION), limit);
    const duration = newEnd - clip.start;
    const sourceEnd = clip.sourceEnd === null ? null : clip.sourceStart + duration * clip.speed;
    return updateClip(project, clipId, { duration, sourceEnd });
  }
  const isTimed = clip.type === 'VIDEO' || clip.type === 'AUDIO';
  // Le bord gauche ne peut pas reculer avant le début de la source.
  const earliest = isTimed ? clip.start - clip.sourceStart / clip.speed : 0;
  const newStart = Math.min(Math.max(time, earliest, 0), end - MIN_CLIP_DURATION);
  const delta = newStart - clip.start;
  return updateClip(project, clipId, {
    start: newStart,
    duration: end - newStart,
    sourceStart: isTimed ? clip.sourceStart + delta * clip.speed : clip.sourceStart,
  });
}

/** Coupe un clip à `time` (temps timeline). Renvoie le projet et l'id du clip de droite. */
export function splitClip(
  project: EditorProject,
  clipId: string,
  time: number,
  rightId = createId('clip'),
): { project: EditorProject; rightId: string } {
  const { track, clip } = findClip(project, clipId);
  assertUnlocked(track);
  if (time <= clip.start + MIN_CLIP_DURATION || time >= clipEnd(clip) - MIN_CLIP_DURATION) {
    throw new EditorError('Le point de coupe doit être à l’intérieur du clip');
  }
  const leftDuration = time - clip.start;
  const isTimed = clip.type === 'VIDEO' || clip.type === 'AUDIO';
  const cut = clip.sourceStart + leftDuration * clip.speed;
  const left: Clip = {
    ...clip,
    duration: leftDuration,
    sourceEnd: isTimed ? cut : clip.sourceEnd,
    fadeOut: 0,
    transitions: clip.transitions.filter((t) => t.position === 'in'),
  };
  const right: Clip = {
    ...clip,
    id: rightId,
    start: time,
    duration: clipEnd(clip) - time,
    sourceStart: isTimed ? cut : clip.sourceStart,
    fadeIn: 0,
    transitions: clip.transitions.filter((t) => t.position === 'out'),
  };
  const clips = sortClips([...track.clips.filter((c) => c.id !== clipId), left, right]);
  return { project: replaceTrack(project, { ...track, clips }), rightId };
}

/** Duplique un clip juste après lui-même (ou à la première place libre suivante). */
export function duplicateClip(project: EditorProject, clipId: string, newId = createId('clip')): { project: EditorProject; newId: string } {
  const { track, clip } = findClip(project, clipId);
  let start = clipEnd(clip);
  const later = sortClips(track.clips).filter((c) => clipEnd(c) > start);
  for (const c of later) {
    if (start + clip.duration <= c.start + EPS) break;
    start = Math.max(start, clipEnd(c));
  }
  return { project: addClip(project, track.id, { ...clip, id: newId, start }), newId };
}

/** Points d'aimantation : bords des clips, playhead et 0. */
export function snapPoints(project: EditorProject, excludeClipIds: string[] = [], playhead?: number): number[] {
  const points = new Set<number>([0]);
  if (playhead !== undefined) points.add(playhead);
  for (const t of project.tracks) {
    for (const c of t.clips) {
      if (excludeClipIds.includes(c.id)) continue;
      points.add(c.start);
      points.add(clipEnd(c));
    }
  }
  return [...points].sort((a, b) => a - b);
}

/** Aimante `time` sur le point le plus proche si l'écart est inférieur à `threshold` secondes. */
export function snapTime(time: number, points: number[], threshold: number): { time: number; snapped: boolean } {
  let best = time;
  let bestDist = threshold;
  for (const p of points) {
    const d = Math.abs(p - time);
    if (d <= bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return { time: best, snapped: best !== time };
}

/** Clips visibles à l'instant `time`, de la couche du bas vers celle du haut. */
export function activeClipsAt(project: EditorProject, time: number): { track: Track; clip: Clip }[] {
  const result: { track: Track; clip: Clip }[] = [];
  for (let i = project.tracks.length - 1; i >= 0; i--) {
    const track = project.tracks[i]!;
    if (track.hidden) continue;
    for (const clip of track.clips) {
      if (time >= clip.start - EPS && time < clipEnd(clip) - EPS) result.push({ track, clip });
    }
  }
  return result;
}

/** Crée un clip à partir d'un média avec des valeurs par défaut cohérentes. */
export function clipFromMedia(
  media: { id: string; type: string; duration: number | null },
  start: number,
  defaults: { imageDuration?: number } = {},
): Clip {
  const type: TrackType = media.type === 'AUDIO' ? 'AUDIO' : media.type === 'IMAGE' ? 'IMAGE' : 'VIDEO';
  const duration = type === 'IMAGE' ? (defaults.imageDuration ?? 5) : Math.max(MIN_CLIP_DURATION, media.duration ?? 5);
  return {
    id: createId('clip'),
    type,
    mediaId: media.id,
    start,
    duration,
    sourceStart: 0,
    sourceEnd: type === 'IMAGE' ? null : duration,
    volume: 1,
    speed: 1,
    opacity: 1,
    fadeIn: 0,
    fadeOut: 0,
    properties: {},
    effects: [],
    transitions: [],
  };
}

export function createTextClip(text: string, start: number, duration = 4, subtitle = false): Clip {
  return {
    id: createId('text'),
    type: 'TEXT',
    mediaId: null,
    start,
    duration,
    sourceStart: 0,
    sourceEnd: null,
    volume: 1,
    speed: 1,
    opacity: 1,
    fadeIn: 0,
    fadeOut: 0,
    properties: subtitle
      ? { text, fontSize: 42, color: '#ffffff', backgroundColor: '#00000099', x: 0.5, y: 0.88, subtitle: true }
      : { text, fontSize: 72, color: '#ffffff', x: 0.5, y: 0.5 },
    effects: [],
    transitions: [],
  };
}
