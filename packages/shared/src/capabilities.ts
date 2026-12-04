import type { ModelCategory } from './enums';

/**
 * Capacités d'un modèle IA. Chaque champ provient des métadonnées officielles du
 * fournisseur ; `undefined` signifie « non déclaré » (et non « non supporté »).
 */
export interface AIModelCapabilities {
  text: boolean;
  image: boolean;
  video: boolean;
  audio: boolean;
  imageToVideo: boolean;
  textToVideo: boolean;
  videoToVideo: boolean;
  audioGeneration: boolean;
  /** Valeur par défaut de génération audio déclarée par le fournisseur (false = désactivé par défaut). */
  audioDefault?: boolean | null;
  maxDuration?: number;
  supportedDurations?: number[];
  supportedAspectRatios?: string[];
  supportedResolutions?: string[];
  supportedFrameImages?: string[];
  /** true seulement si le fournisseur déclare explicitement la prise en charge du seed. */
  seed?: boolean;
  maxReferenceImages?: number;
  /** true seulement si `negative_prompt` figure dans les paramètres transmis déclarés par le fournisseur. */
  negativePrompt?: boolean;
  /** Paramètres supplémentaires acceptés tels quels par le fournisseur. */
  passthroughParameters?: string[];
  /** Nombre maximal de sorties par requête, si déclaré. */
  maxOutputs?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  contextLength?: number;
}

export interface ModelPricing {
  /** Prix par token d'entrée (USD), modèles texte. */
  prompt?: string;
  completion?: string;
  /** Prix par image (USD). */
  image?: string;
  /** Tarifs vidéo par SKU (ex. duration_seconds_with_audio). */
  skus?: Record<string, string>;
}

export interface AIModelInfo {
  id: string;
  providerSlug: string;
  /** Auteur du modèle (google, openai…). */
  vendor: string;
  name: string;
  description?: string;
  category: ModelCategory;
  capabilities: AIModelCapabilities;
  pricing?: ModelPricing;
  status: 'available' | 'deprecated' | 'unknown';
}

export function emptyCapabilities(): AIModelCapabilities {
  return {
    text: false,
    image: false,
    video: false,
    audio: false,
    imageToVideo: false,
    textToVideo: false,
    videoToVideo: false,
    audioGeneration: false,
  };
}
