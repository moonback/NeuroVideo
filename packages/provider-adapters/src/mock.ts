// Fournisseur simulé — RÉSERVÉ AUX TESTS AUTOMATISÉS.
// Il n'est enregistré que si ENABLE_MOCK_PROVIDER=true hors production (voir registry.ts) et ses
// modèles sont explicitement libellés « Simulé ». Il ne prétend jamais être un vrai fournisseur.
import { emptyCapabilities, type AIModelInfo, type ModelCategory } from '@neurovideo/shared';
import {
  ProviderError,
  type AIProviderAdapter,
  type DownloadedContent,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ProviderContext,
  type TextGenerationRequest,
  type TextGenerationResult,
  type VideoGenerationRequest,
  type VideoJobStatus,
  type VideoJobSubmission,
} from './types';

/** PNG 64x64 valide (aplat violet), vérifié avec ffprobe. */
const PNG_2X2 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwJfLbFa2gyH8OITBAtxmr/N1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBJpwxh1uw6/IAAAAASUVORK5CYII=';

export interface MockProviderOptions {
  /** Produit le contenu MP4 d'une vidéo simulée (le worker utilise FFmpeg testsrc). */
  videoFactory?: (req: { duration: number }) => Promise<Uint8Array>;
  /** Délai simulé avant qu'un travail vidéo soit terminé. */
  videoDelayMs?: number;
}

function caps(over: Partial<ReturnType<typeof emptyCapabilities>>) {
  return { ...emptyCapabilities(), ...over };
}

export const MOCK_MODELS: AIModelInfo[] = [
  {
    id: 'mock/text',
    providerSlug: 'mock',
    vendor: 'mock',
    name: 'Simulé : texte (tests)',
    category: 'TEXT',
    capabilities: caps({ text: true }),
    pricing: { prompt: '0.000001', completion: '0.000002' },
    status: 'available',
  },
  {
    id: 'mock/image',
    providerSlug: 'mock',
    vendor: 'mock',
    name: 'Simulé : image (tests)',
    category: 'IMAGE',
    capabilities: caps({ image: true, supportedAspectRatios: ['16:9', '1:1', '9:16'], seed: true, maxOutputs: 4 }),
    pricing: { image: '0.02' },
    status: 'available',
  },
  {
    id: 'mock/video',
    providerSlug: 'mock',
    vendor: 'mock',
    name: 'Simulé : vidéo (tests)',
    category: 'VIDEO',
    capabilities: caps({
      video: true,
      textToVideo: true,
      imageToVideo: true,
      supportedDurations: [2, 4],
      maxDuration: 4,
      supportedAspectRatios: ['16:9', '9:16', '1:1'],
      supportedResolutions: ['720p'],
      supportedFrameImages: ['first_frame'],
      audioGeneration: true,
      audioDefault: false,
      seed: true,
    }),
    pricing: { skus: { duration_seconds: '0.1' } },
    status: 'available',
  },
];

export class MockProviderAdapter implements AIProviderAdapter {
  readonly slug = 'mock';
  readonly name = 'Fournisseur simulé (tests)';
  readonly categories: ModelCategory[] = ['TEXT', 'IMAGE', 'VIDEO'];
  readonly requiresApiKey = false;

  constructor(private readonly options: MockProviderOptions = {}) {}

  async testConnection() {
    return { ok: true, message: 'Fournisseur simulé disponible' };
  }
  async listModels() {
    return MOCK_MODELS;
  }
  async getModelCapabilities(modelId: string, category: ModelCategory) {
    return MOCK_MODELS.find((m) => m.id === modelId && m.category === category);
  }

  async generateText(req: TextGenerationRequest, ctx: ProviderContext): Promise<TextGenerationResult> {
    ctx.onCall?.({ operation: 'mock.text', modelId: req.modelId, success: true, durationMs: 1 });
    if (req.prompt.includes('[fail]')) throw new ProviderError('Échec simulé', 'UNAVAILABLE', false);
    const scenes = [1, 2, 3].map((i) => ({
      title: `Scène ${i}`,
      duration: 4,
      description: `Description visuelle de la scène ${i}`,
      camera: 'Travelling avant',
      lighting: 'Néons',
      narration: `Narration ${i}`,
      videoPrompt: `Cinematic shot ${i}`,
      imagePrompt: `Reference frame ${i}`,
      transition: 'fade',
      sound: 'Ambiance électronique',
      subtitle: `Sous-titre ${i}`,
    }));
    const text = JSON.stringify({
      title: 'Projet simulé',
      concept: 'Concept simulé',
      summary: 'Résumé simulé',
      script: 'Script simulé',
      narration: 'Narration simulée',
      mood: 'Électro',
      scenes,
    });
    return { text, usage: { inputTokens: Math.ceil(req.prompt.length / 4), outputTokens: Math.ceil(text.length / 4), costUsd: 0.001 } };
  }

  async generateImage(req: ImageGenerationRequest, ctx: ProviderContext): Promise<ImageGenerationResult> {
    ctx.onCall?.({ operation: 'mock.image', modelId: req.modelId, success: true, durationMs: 1 });
    if (req.prompt.includes('[fail]')) throw new ProviderError('Échec simulé', 'UNAVAILABLE', false);
    const count = req.count ?? 1;
    return { images: Array.from({ length: count }, () => ({ base64: PNG_2X2, mimeType: 'image/png' })), usage: { costUsd: 0.02 * count } };
  }

  async generateVideo(req: VideoGenerationRequest, ctx: ProviderContext): Promise<VideoJobSubmission> {
    ctx.onCall?.({ operation: 'mock.video.submit', modelId: req.modelId, success: true, durationMs: 1 });
    const fail = req.prompt.includes('[fail]') ? 1 : 0;
    return { jobRef: `mock-job:${Date.now()}:${req.duration ?? 2}:${fail}`, status: 'pending' };
  }

  async getGenerationStatus(jobRef: string): Promise<VideoJobStatus> {
    const [prefix, created, duration, fail] = jobRef.split(':');
    if (prefix !== 'mock-job') throw new ProviderError('Travail simulé inconnu', 'NOT_FOUND', false);
    if (Date.now() - Number(created) < (this.options.videoDelayMs ?? 300)) return { state: 'processing', progress: 50, outputs: [] };
    if (fail === '1') return { state: 'failed', outputs: [], error: 'Échec simulé du fournisseur' };
    return { state: 'completed', progress: 100, outputs: [`mock-output:${duration}`], usage: { costUsd: 0.1 * Number(duration) } };
  }

  async downloadGeneration(outputRef: string): Promise<DownloadedContent> {
    const [prefix, duration] = outputRef.split(':');
    if (prefix !== 'mock-output') throw new ProviderError('Sortie simulée inconnue', 'NOT_FOUND', false);
    if (!this.options.videoFactory) throw new ProviderError('Aucune fabrique vidéo simulée configurée', 'UNSUPPORTED', false);
    const bytes = await this.options.videoFactory({ duration: Number(duration) || 2 });
    return {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      contentType: 'video/mp4',
      contentLength: bytes.byteLength,
    };
  }
}
