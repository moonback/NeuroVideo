import { z } from 'zod';
import { EDITOR_SCHEMA_VERSION, type EditorProject, type ProjectSettings } from './types';

const trackType = z.enum(['VIDEO', 'AUDIO', 'TEXT', 'IMAGE', 'OVERLAY']);
const finite = (min: number, max: number) => z.number().finite().min(min).max(max);
const MAX_TIME = 6 * 3600;

export const clipSchema = z
  .object({
    id: z.string().min(1).max(64),
    type: trackType,
    mediaId: z.string().min(1).max(64).nullable(),
    start: finite(0, MAX_TIME),
    duration: finite(0.04, MAX_TIME),
    sourceStart: finite(0, MAX_TIME).default(0),
    sourceEnd: finite(0, MAX_TIME).nullable().default(null),
    volume: finite(0, 4).default(1),
    speed: finite(0.25, 4).default(1),
    opacity: finite(0, 1).default(1),
    fadeIn: finite(0, 60).default(0),
    fadeOut: finite(0, 60).default(0),
    properties: z
      .object({
        text: z.string().max(2000).optional(),
        fontSize: finite(6, 400).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        backgroundColor: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/).optional(),
        x: finite(-1, 2).optional(),
        y: finite(-1, 2).optional(),
        scale: finite(0.05, 10).optional(),
        rotation: finite(-360, 360).optional(),
        crop: z
          .object({ x: finite(0, 1), y: finite(0, 1), width: finite(0.01, 1), height: finite(0.01, 1) })
          .optional(),
        fit: z.enum(['contain', 'cover']).optional(),
        subtitle: z.boolean().optional(),
        label: z.string().max(200).optional(),
      })
      .default({}),
    effects: z
      .array(
        z.object({
          type: z.enum(['brightness', 'contrast', 'saturation', 'blur', 'grayscale', 'sepia']),
          value: finite(-1, 30),
        }),
      )
      .max(20)
      .default([]),
    transitions: z
      .array(z.object({ type: z.enum(['fade', 'dissolve']), position: z.enum(['in', 'out']), duration: finite(0, 30) }))
      .max(2)
      .default([]),
  })
  .refine((c) => c.mediaId !== null || c.type === 'TEXT', { message: 'Un clip non textuel doit référencer un média' });

export const trackSchema = z.object({
  id: z.string().min(1).max(64),
  type: trackType,
  name: z.string().min(1).max(80),
  muted: z.boolean().default(false),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
  volume: finite(0, 4).default(1),
  clips: z.array(clipSchema).max(2000),
});

export const settingsSchema = z.object({
  width: z.number().int().min(16).max(7680),
  height: z.number().int().min(16).max(4320),
  fps: z.number().int().min(12).max(60),
  aspectRatio: z.string().max(10),
  backgroundColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#000000'),
});

export const editorProjectSchema = z.object({
  schemaVersion: z.literal(EDITOR_SCHEMA_VERSION),
  settings: settingsSchema,
  tracks: z.array(trackSchema).max(50),
});

/** Valide un document et le migre vers la version courante du schéma. */
export function parseEditorProject(raw: unknown): EditorProject {
  const value = (raw ?? {}) as { schemaVersion?: number };
  if (value.schemaVersion !== undefined && value.schemaVersion > EDITOR_SCHEMA_VERSION) {
    throw new Error(`Version de schéma ${value.schemaVersion} non prise en charge`);
  }
  // Point d'extension : les migrations v1 -> v2… s'ajouteront ici.
  return editorProjectSchema.parse(raw) as EditorProject;
}

const RATIO_SIZES: Record<string, [number, number]> = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:3': [1440, 1080],
  '3:2': [1620, 1080],
};

export function defaultSettings(aspectRatio = '16:9', fps = 30): ProjectSettings {
  const [width, height] = RATIO_SIZES[aspectRatio] ?? RATIO_SIZES['16:9']!;
  return { width, height, fps, aspectRatio, backgroundColor: '#000000' };
}

/** Projet vierge : une piste par type courant. */
export function createEmptyProject(aspectRatio = '16:9', fps = 30): EditorProject {
  return {
    schemaVersion: EDITOR_SCHEMA_VERSION,
    settings: defaultSettings(aspectRatio, fps),
    tracks: [
      { id: 'track-text-1', type: 'TEXT', name: 'Texte 1', muted: false, locked: false, hidden: false, volume: 1, clips: [] },
      { id: 'track-video-1', type: 'VIDEO', name: 'Vidéo 1', muted: false, locked: false, hidden: false, volume: 1, clips: [] },
      { id: 'track-audio-1', type: 'AUDIO', name: 'Audio 1', muted: false, locked: false, hidden: false, volume: 1, clips: [] },
    ],
  };
}
