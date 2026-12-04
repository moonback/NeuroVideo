import { storyboardContentSchema, storyboardSceneSchema, type StoryboardContent, type StoryboardScene } from '@neurovideo/shared';
import { randomUUID } from 'node:crypto';

const SCENE_FIELDS =
  'title, duration (secondes), description, camera, lighting, narration, videoPrompt (en anglais, détaillé, pour un modèle vidéo), imagePrompt (en anglais, pour un modèle d’image), transition, sound, subtitle';

export function scriptSystemPrompt(language: string): string {
  return [
    'Tu es un scénariste et réalisateur de vidéos courtes.',
    `Réponds uniquement avec un objet JSON valide, sans texte autour, rédigé en ${language === 'en' ? 'anglais' : 'français'} (sauf les prompts vidéo/image, en anglais).`,
    'Structure : { "title", "concept", "summary", "script", "narration", "mood", "scenes": [ { ' + SCENE_FIELDS + ' } ] }.',
    'La somme des durées des scènes doit être proche de la durée cible.',
  ].join('\n');
}

export function scriptUserPrompt(params: { idea: string; targetDuration: number; tone?: string }): string {
  return [`Idée : ${params.idea}`, `Durée cible : ${params.targetDuration} secondes`, params.tone ? `Ton : ${params.tone}` : ''].filter(Boolean).join('\n');
}

export function sceneSystemPrompt(): string {
  return `Tu réécris une scène de storyboard. Réponds uniquement avec un objet JSON valide d'une scène : { ${SCENE_FIELDS} }.`;
}

/** Extrait le premier objet JSON d'une réponse de modèle (tolère les blocs ```json). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('La réponse du modèle ne contient pas de JSON');
  return JSON.parse(candidate.slice(start, end + 1));
}

type RawScene = Partial<Record<keyof StoryboardScene, unknown>>;

function normalizeScene(raw: RawScene, order: number): StoryboardScene {
  const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  const duration = Math.min(120, Math.max(0.5, Number(raw.duration) || 4));
  return storyboardSceneSchema.parse({
    id: randomUUID(),
    order,
    title: str(raw.title).slice(0, 200),
    duration,
    description: str(raw.description).slice(0, 4000),
    camera: str(raw.camera).slice(0, 500),
    lighting: str(raw.lighting).slice(0, 500),
    narration: str(raw.narration).slice(0, 4000),
    videoPrompt: str(raw.videoPrompt).slice(0, 4000),
    imagePrompt: str(raw.imagePrompt).slice(0, 4000),
    transition: str(raw.transition || 'cut').slice(0, 100),
    sound: str(raw.sound).slice(0, 500),
    subtitle: str(raw.subtitle).slice(0, 1000),
    imageMediaId: null,
    videoMediaId: null,
  });
}

/** Valide et normalise un storyboard produit par un modèle (champs bornés, identifiants générés). */
export function parseStoryboard(text: string): StoryboardContent {
  const raw = extractJson(text) as Record<string, unknown>;
  const scenes = Array.isArray(raw.scenes) ? raw.scenes.slice(0, 100) : [];
  if (scenes.length === 0) throw new Error('Le modèle n’a produit aucune scène');
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  return storyboardContentSchema.parse({
    title: str(raw.title, 200),
    concept: str(raw.concept, 4000),
    summary: str(raw.summary, 4000),
    script: str(raw.script, 20000),
    narration: str(raw.narration, 20000),
    mood: str(raw.mood, 500),
    scenes: scenes.map((s, i) => normalizeScene(s as RawScene, i)),
  });
}

/** Scène réécrite : conserve l'identifiant, l'ordre et les médias associés de la scène d'origine. */
export function parseScene(text: string, original: StoryboardScene): StoryboardScene {
  const raw = extractJson(text) as RawScene & { scenes?: RawScene[] };
  const scene = normalizeScene(raw.scenes?.[0] ?? raw, original.order);
  return { ...scene, id: original.id, imageMediaId: original.imageMediaId, videoMediaId: original.videoMediaId };
}
