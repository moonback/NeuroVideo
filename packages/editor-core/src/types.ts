export const EDITOR_SCHEMA_VERSION = 1;

export type TrackType = 'VIDEO' | 'AUDIO' | 'TEXT' | 'IMAGE' | 'OVERLAY';

/** Transitions prises en charge par le moteur de rendu (fondu sur l'alpha du clip). */
export type TransitionType = 'fade' | 'dissolve';

export interface ClipTransition {
  type: TransitionType;
  position: 'in' | 'out';
  duration: number;
}

export type EffectType = 'brightness' | 'contrast' | 'saturation' | 'blur' | 'grayscale' | 'sepia';

export interface ClipEffect {
  type: EffectType;
  /** brightness [-1,1], contrast [0,3], saturation [0,3], blur sigma [0,30] ; ignoré pour grayscale/sepia. */
  value: number;
}

export interface ClipCrop {
  /** Coordonnées normalisées [0,1] dans l'image source. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClipProperties {
  /** Texte (clips TEXT). */
  text?: string;
  fontSize?: number;
  color?: string;
  backgroundColor?: string;
  /** Centre du clip dans le cadre, normalisé [0,1]. */
  x?: number;
  y?: number;
  /** Échelle relative à l'ajustement « contain » dans le cadre. */
  scale?: number;
  /** Rotation en degrés. */
  rotation?: number;
  crop?: ClipCrop;
  fit?: 'contain' | 'cover';
  /** Clip de sous-titre (positionné en bas, fond semi-transparent). */
  subtitle?: boolean;
  /** Nom affiché dans la timeline. */
  label?: string;
}

export interface Clip {
  id: string;
  type: TrackType;
  mediaId: string | null;
  /** Position sur la timeline (secondes). */
  start: number;
  /** Durée sur la timeline (secondes). */
  duration: number;
  /** Point d'entrée dans le média source (secondes). */
  sourceStart: number;
  /** Point de sortie dans le média source (secondes), null pour images/textes. */
  sourceEnd: number | null;
  volume: number;
  speed: number;
  opacity: number;
  fadeIn: number;
  fadeOut: number;
  properties: ClipProperties;
  effects: ClipEffect[];
  transitions: ClipTransition[];
}

export interface Track {
  id: string;
  type: TrackType;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  volume: number;
  clips: Clip[];
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  aspectRatio: string;
  backgroundColor: string;
}

/**
 * Document de l'éditeur. Les pistes sont listées de haut en bas : la première piste visuelle
 * est affichée au-dessus des suivantes lors de la composition.
 */
export interface EditorProject {
  schemaVersion: number;
  settings: ProjectSettings;
  tracks: Track[];
}

/** Informations sur un média source, utilisées par l'éditeur et le rendu. */
export interface MediaInfo {
  id: string;
  type: 'VIDEO' | 'IMAGE' | 'AUDIO' | 'SUBTITLE' | 'EXPORT';
  duration: number | null;
  hasAudio: boolean | null;
  width?: number | null;
  height?: number | null;
}

export class EditorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditorError';
  }
}
