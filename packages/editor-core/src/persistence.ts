// Conversion entre le modèle de l'éditeur et des lignes relationnelles (pistes/clips), sans
// dépendance à l'ORM : partagée par l'API (lecture/écriture) et le worker (rendu).
import type { Clip, EditorProject, Track, TrackType } from './types';

export interface ClipRow {
  key: string;
  type: TrackType;
  mediaId: string | null;
  start: number;
  duration: number;
  sourceStart: number;
  sourceEnd: number | null;
  volume: number;
  speed: number;
  opacity: number;
  fadeIn: number;
  fadeOut: number;
  properties: unknown;
  effects: unknown;
  transitions: unknown;
}

export interface TrackRow {
  key: string;
  type: TrackType;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  volume: number;
  clips: ClipRow[];
}

/** Pistes triées par position, clips dans n'importe quel ordre. */
export function projectFromRows(state: { schemaVersion: number; settings: unknown }, tracks: TrackRow[]): EditorProject {
  return {
    schemaVersion: state.schemaVersion,
    settings: state.settings as EditorProject['settings'],
    tracks: tracks.map(
      (t): Track => ({
        id: t.key,
        type: t.type,
        name: t.name,
        muted: t.muted,
        locked: t.locked,
        hidden: t.hidden,
        volume: t.volume,
        clips: [...t.clips]
          .sort((a, b) => a.start - b.start)
          .map(
            (c): Clip => ({
              id: c.key,
              type: c.type,
              mediaId: c.mediaId,
              start: c.start,
              duration: c.duration,
              sourceStart: c.sourceStart,
              sourceEnd: c.sourceEnd,
              volume: c.volume,
              speed: c.speed,
              opacity: c.opacity,
              fadeIn: c.fadeIn,
              fadeOut: c.fadeOut,
              properties: (c.properties ?? {}) as Clip['properties'],
              effects: (c.effects ?? []) as Clip['effects'],
              transitions: (c.transitions ?? []) as Clip['transitions'],
            }),
          ),
      }),
    ),
  };
}

/** Lignes à écrire ; la position d'une piste est son index dans le tableau. */
export function rowsFromProject(project: EditorProject): TrackRow[] {
  return project.tracks.map((t) => ({
    key: t.id,
    type: t.type,
    name: t.name,
    muted: t.muted,
    locked: t.locked,
    hidden: t.hidden,
    volume: t.volume,
    clips: t.clips.map((c) => ({
      key: c.id,
      type: c.type,
      mediaId: c.mediaId,
      start: c.start,
      duration: c.duration,
      sourceStart: c.sourceStart,
      sourceEnd: c.sourceEnd,
      volume: c.volume,
      speed: c.speed,
      opacity: c.opacity,
      fadeIn: c.fadeIn,
      fadeOut: c.fadeOut,
      properties: c.properties,
      effects: c.effects,
      transitions: c.transitions,
    })),
  }));
}
