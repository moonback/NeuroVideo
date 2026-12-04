// Adaptateur OpenRouter — endpoints documentés sur https://openrouter.ai/docs
//   GET  /api/v1/models                (catalogue texte, et ?output_modalities=speech pour l'audio)
//   GET  /api/v1/images/models         (catalogue image)    POST /api/v1/images
//   GET  /api/v1/videos/models         (catalogue vidéo)    POST /api/v1/videos  -> polling_url -> unsigned_urls
//   POST /api/v1/chat/completions      (texte)
//   GET  /api/v1/key                   (test de la clé)
import { emptyCapabilities, type AIModelInfo, type ModelCategory } from '@neurovideo/shared';
import { request, requestJson } from './http';
import {
  ProviderError,
  type AIProviderAdapter,
  type ConnectionTestResult,
  type DownloadedContent,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ProviderContext,
  type TextGenerationRequest,
  type TextGenerationResult,
  type VideoGenerationRequest,
  type VideoJobState,
  type VideoJobStatus,
  type VideoJobSubmission,
} from './types';

export const OPENROUTER_ORIGINS = ['https://openrouter.ai', 'https://eu.openrouter.ai', 'https://us.openrouter.ai'] as const;

// ---------- Formes des réponses (champs utilisés uniquement) ----------
type Modality = string | { type: string; supported_inputs?: { role?: { values?: string[] } } };
interface ParamSpec {
  type?: string;
  values?: (string | number)[];
  min?: number;
  max?: number;
}
export interface OrTextModel {
  id: string;
  name: string;
  description?: string;
  context_length?: number;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  pricing?: Record<string, string>;
  expiration_date?: string | null;
}
export interface OrImageModel {
  id: string;
  name: string;
  description?: string;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: Record<string, ParamSpec>;
  pricing?: Record<string, string>;
}
export interface OrVideoModel {
  id: string;
  name: string;
  description?: string;
  supported_resolutions?: string[] | null;
  supported_aspect_ratios?: string[] | null;
  supported_durations?: number[] | null;
  supported_frame_images?: string[] | null;
  generate_audio?: boolean | null;
  seed?: boolean | null;
  pricing_skus?: Record<string, string> | null;
  allowed_passthrough_parameters?: string[] | null;
  input_modalities?: Modality[] | null;
}

const vendorOf = (id: string) => id.split('/')[0] ?? 'inconnu';
const modalityNames = (list?: Modality[] | null) => (list ?? []).map((m) => (typeof m === 'string' ? m : m.type));

export function mapTextModel(m: OrTextModel, category: 'TEXT' | 'AUDIO' = 'TEXT'): AIModelInfo {
  const caps = emptyCapabilities();
  caps.text = category === 'TEXT';
  caps.audio = category === 'AUDIO';
  caps.audioGeneration = category === 'AUDIO';
  caps.inputModalities = m.architecture?.input_modalities;
  caps.outputModalities = m.architecture?.output_modalities;
  caps.contextLength = m.context_length || undefined;
  return {
    id: m.id,
    providerSlug: 'openrouter',
    vendor: vendorOf(m.id),
    name: m.name,
    description: m.description,
    category,
    capabilities: caps,
    pricing: m.pricing ? { prompt: m.pricing.prompt, completion: m.pricing.completion } : undefined,
    status: m.expiration_date ? 'deprecated' : 'available',
  };
}

export function mapImageModel(m: OrImageModel): AIModelInfo {
  const caps = emptyCapabilities();
  const p = m.supported_parameters ?? {};
  caps.image = true;
  caps.inputModalities = m.architecture?.input_modalities;
  caps.outputModalities = m.architecture?.output_modalities;
  caps.supportedAspectRatios = p.aspect_ratio?.values?.map(String).filter((v) => v !== 'auto');
  caps.supportedResolutions = (p.resolution?.values ?? p.size?.values)?.map(String);
  caps.seed = p.seed ? true : undefined;
  caps.maxReferenceImages = p.input_references?.max;
  caps.maxOutputs = p.n?.max;
  return {
    id: m.id,
    providerSlug: 'openrouter',
    vendor: vendorOf(m.id),
    name: m.name,
    description: m.description,
    category: 'IMAGE',
    capabilities: caps,
    pricing: m.pricing?.image ? { image: m.pricing.image } : undefined,
    status: 'available',
  };
}

export function mapVideoModel(m: OrVideoModel): AIModelInfo {
  const caps = emptyCapabilities();
  const inputs = modalityNames(m.input_modalities);
  const imageInput = (m.input_modalities ?? []).find((x) => typeof x !== 'string' && x.type === 'image') as
    | { supported_inputs?: { role?: { values?: string[] } } }
    | undefined;
  const frameRoles = m.supported_frame_images ?? imageInput?.supported_inputs?.role?.values ?? [];
  caps.video = true;
  caps.textToVideo = inputs.includes('text');
  caps.imageToVideo = frameRoles.includes('first_frame');
  caps.videoToVideo = inputs.includes('video');
  // generate_audio : null = non déclaré ; false = désactivé par défaut (mais réglable).
  caps.audioGeneration = m.generate_audio !== null && m.generate_audio !== undefined;
  caps.audioDefault = m.generate_audio ?? null;
  caps.supportedDurations = m.supported_durations ?? undefined;
  caps.maxDuration = m.supported_durations?.length ? Math.max(...m.supported_durations) : undefined;
  caps.supportedAspectRatios = m.supported_aspect_ratios ?? undefined;
  caps.supportedResolutions = m.supported_resolutions ?? undefined;
  caps.supportedFrameImages = frameRoles.length ? frameRoles : undefined;
  caps.seed = m.seed === true ? true : undefined;
  caps.passthroughParameters = m.allowed_passthrough_parameters ?? undefined;
  caps.negativePrompt = (m.allowed_passthrough_parameters ?? []).includes('negative_prompt') || undefined;
  caps.inputModalities = inputs;
  caps.outputModalities = ['video'];
  return {
    id: m.id,
    providerSlug: 'openrouter',
    vendor: vendorOf(m.id),
    name: m.name,
    description: m.description,
    category: 'VIDEO',
    capabilities: caps,
    pricing: m.pricing_skus ? { skus: m.pricing_skus } : undefined,
    status: 'available',
  };
}

const VIDEO_STATES: Record<string, VideoJobState> = {
  pending: 'pending',
  queued: 'pending',
  in_progress: 'processing',
  processing: 'processing',
  completed: 'completed',
  failed: 'failed',
  expired: 'failed',
  cancelled: 'cancelled',
};

export interface OpenRouterOptions {
  origin?: (typeof OPENROUTER_ORIGINS)[number];
  /** URL de l'application, envoyée en en-tête d'attribution (HTTP-Referer). */
  appUrl?: string;
  timeoutMs?: number;
}

export class OpenRouterAdapter implements AIProviderAdapter {
  readonly slug = 'openrouter';
  readonly name = 'OpenRouter';
  readonly categories: ModelCategory[] = ['TEXT', 'IMAGE', 'VIDEO', 'AUDIO'];
  readonly requiresApiKey = true;
  private readonly origin: string;

  constructor(private readonly options: OpenRouterOptions = {}) {
    this.origin = options.origin ?? 'https://openrouter.ai';
  }

  private headers(ctx: ProviderContext, required = true): Record<string, string> {
    if (!ctx.apiKey && required) throw new ProviderError('Aucune clé API OpenRouter configurée', 'AUTH', false);
    return {
      ...(ctx.apiKey ? { Authorization: `Bearer ${ctx.apiKey}` } : {}),
      ...(this.options.appUrl ? { 'HTTP-Referer': this.options.appUrl } : {}),
      'X-Title': 'NeuroVideo',
    };
  }

  /** Vérifie qu'une URL renvoyée par OpenRouter appartient bien à une origine OpenRouter officielle. */
  assertOpenRouterVideoUrl(raw: string): string {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new ProviderError('Référence de travail vidéo invalide', 'BAD_REQUEST', false);
    }
    if (!(OPENROUTER_ORIGINS as readonly string[]).includes(url.origin) || !url.pathname.startsWith('/api/v1/videos/')) {
      throw new ProviderError('URL vidéo hors du domaine OpenRouter refusée', 'BAD_REQUEST', false);
    }
    return url.toString();
  }

  async testConnection(ctx: ProviderContext): Promise<ConnectionTestResult> {
    try {
      const res = await requestJson<{ data?: { limit?: number | null; limit_remaining?: number | null; usage?: number; is_free_tier?: boolean } }>(
        `${this.origin}/api/v1/key`,
        ctx,
        { operation: 'key.check', headers: this.headers(ctx), timeoutMs: 15_000 },
      );
      const d = res.data ?? {};
      return {
        ok: true,
        message: 'Connexion OpenRouter réussie',
        details: { limit: d.limit ?? null, limitRemaining: d.limit_remaining ?? null, usage: d.usage ?? null, freeTier: d.is_free_tier ?? null },
      };
    } catch (err) {
      if (err instanceof ProviderError) return { ok: false, message: err.code === 'AUTH' ? 'Clé API refusée par OpenRouter' : err.message };
      throw err;
    }
  }

  async listModels(ctx: ProviderContext): Promise<AIModelInfo[]> {
    const headers = this.headers(ctx, false);
    const get = <T>(path: string, operation: string) =>
      requestJson<{ data?: T[] }>(`${this.origin}${path}`, ctx, { operation, headers, timeoutMs: 30_000 }).then((r) => r.data ?? []);
    const [text, audio, images, videos] = await Promise.all([
      get<OrTextModel>('/api/v1/models', 'catalog.text'),
      get<OrTextModel>('/api/v1/models?output_modalities=speech', 'catalog.audio'),
      get<OrImageModel>('/api/v1/images/models', 'catalog.image'),
      get<OrVideoModel>('/api/v1/videos/models', 'catalog.video'),
    ]);
    return [
      ...text.map((m) => mapTextModel(m, 'TEXT')),
      ...audio.map((m) => mapTextModel(m, 'AUDIO')),
      ...images.map(mapImageModel),
      ...videos.map(mapVideoModel),
    ];
  }

  async getModelCapabilities(modelId: string, category: ModelCategory, ctx: ProviderContext): Promise<AIModelInfo | undefined> {
    const all = await this.listModels(ctx);
    return all.find((m) => m.id === modelId && m.category === category);
  }

  async generateText(req: TextGenerationRequest, ctx: ProviderContext): Promise<TextGenerationResult> {
    const messages = [...(req.system ? [{ role: 'system', content: req.system }] : []), { role: 'user', content: req.prompt }];
    const res = await requestJson<{
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
      error?: { message?: string };
    }>(`${this.origin}/api/v1/chat/completions`, ctx, {
      operation: 'chat.completions',
      modelId: req.modelId,
      method: 'POST',
      headers: this.headers(ctx),
      timeoutMs: 180_000,
      body: { model: req.modelId, messages, max_tokens: req.maxTokens ?? 4000, temperature: req.temperature ?? 0.7 },
    });
    const text = res.choices?.[0]?.message?.content;
    if (!text) throw new ProviderError(res.error?.message ?? 'Réponse vide du modèle', 'UNKNOWN', true);
    return {
      text,
      usage: { inputTokens: res.usage?.prompt_tokens, outputTokens: res.usage?.completion_tokens, costUsd: res.usage?.cost, raw: res.usage },
    };
  }

  async generateImage(req: ImageGenerationRequest, ctx: ProviderContext): Promise<ImageGenerationResult> {
    const body: Record<string, unknown> = { model: req.modelId, prompt: req.prompt };
    if (req.count && req.count > 1) body.n = req.count;
    if (req.aspectRatio) body.aspect_ratio = req.aspectRatio;
    if (req.resolution) body.resolution = req.resolution;
    if (req.seed !== undefined) body.seed = req.seed;
    if (req.references?.length) {
      body.input_references = req.references.map((r) => ({ type: 'image_url', image_url: { url: r.url } }));
    }
    const res = await requestJson<{ data?: { url?: string; b64_json?: string; mime_type?: string }[]; usage?: { cost?: number } }>(
      `${this.origin}/api/v1/images`,
      ctx,
      { operation: 'images.generate', modelId: req.modelId, method: 'POST', headers: this.headers(ctx), body, timeoutMs: 300_000 },
    );
    const images = (res.data ?? []).map((d) => ({ url: d.url, base64: d.b64_json, mimeType: d.mime_type }));
    if (images.length === 0) throw new ProviderError("Le fournisseur n'a renvoyé aucune image", 'UNKNOWN', true);
    return { images, usage: { costUsd: res.usage?.cost, raw: res.usage } };
  }

  async generateVideo(req: VideoGenerationRequest, ctx: ProviderContext): Promise<VideoJobSubmission> {
    const body: Record<string, unknown> = { model: req.modelId, prompt: req.prompt };
    if (req.duration !== undefined) body.duration = req.duration;
    if (req.aspectRatio) body.aspect_ratio = req.aspectRatio;
    if (req.resolution) body.resolution = req.resolution;
    if (req.seed !== undefined) body.seed = req.seed;
    if (req.generateAudio !== undefined) body.generate_audio = req.generateAudio;
    if (req.negativePrompt) body.negative_prompt = req.negativePrompt;
    const frames = (req.references ?? []).filter((r) => r.kind === 'image' && (r.role === 'first_frame' || r.role === 'last_frame'));
    if (frames.length) {
      body.frame_images = frames.map((r) => ({ type: 'image_url', image_url: { url: r.url }, frame_type: r.role }));
    }
    const refs = (req.references ?? []).filter((r) => !frames.includes(r));
    if (refs.length) {
      body.input_references = refs.map((r) =>
        r.kind === 'video' ? { type: 'video_url', video_url: { url: r.url } } : { type: 'image_url', image_url: { url: r.url } },
      );
    }
    const res = await requestJson<{ id?: string; polling_url?: string; status?: string }>(`${this.origin}/api/v1/videos`, ctx, {
      operation: 'videos.submit',
      modelId: req.modelId,
      method: 'POST',
      headers: this.headers(ctx),
      body,
      timeoutMs: 120_000,
    });
    if (!res.id) throw new ProviderError('Soumission vidéo sans identifiant de travail', 'UNKNOWN', false);
    const jobRef = this.assertOpenRouterVideoUrl(res.polling_url ?? `${this.origin}/api/v1/videos/${encodeURIComponent(res.id)}`);
    return { jobRef, status: VIDEO_STATES[res.status ?? 'pending'] ?? 'pending' };
  }

  async getGenerationStatus(jobRef: string, ctx: ProviderContext): Promise<VideoJobStatus> {
    const url = this.assertOpenRouterVideoUrl(jobRef);
    const res = await requestJson<{ status?: string; unsigned_urls?: string[]; error?: string; usage?: { cost?: number } }>(url, ctx, {
      operation: 'videos.poll',
      headers: this.headers(ctx),
      timeoutMs: 30_000,
    });
    const state = VIDEO_STATES[res.status ?? ''] ?? 'processing';
    return {
      state,
      outputs: (res.unsigned_urls ?? []).map((u) => this.assertOpenRouterVideoUrl(u)),
      error: res.status === 'expired' ? `Travail expiré${res.error ? ` : ${res.error}` : ''}` : res.error,
      usage: res.usage ? { costUsd: res.usage.cost, raw: res.usage } : undefined,
    };
  }

  async downloadGeneration(outputRef: string, ctx: ProviderContext): Promise<DownloadedContent> {
    const url = this.assertOpenRouterVideoUrl(outputRef);
    const res = await request(url, ctx, { operation: 'videos.download', headers: this.headers(ctx), timeoutMs: 600_000 });
    if (!res.body) throw new ProviderError('Contenu vidéo vide', 'UNKNOWN', true);
    const length = Number(res.headers.get('content-length'));
    return {
      body: res.body as ReadableStream<Uint8Array>,
      contentType: res.headers.get('content-type') ?? 'video/mp4',
      contentLength: Number.isFinite(length) && length > 0 ? length : undefined,
    };
  }
}
