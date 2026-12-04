import type { AIModelInfo, ModelCategory } from '@neurovideo/shared';

export type ProviderErrorCode =
  | 'AUTH'
  | 'RATE_LIMIT'
  | 'INSUFFICIENT_FUNDS'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'UNAVAILABLE'
  | 'UNSUPPORTED'
  | 'CONTENT_POLICY'
  | 'UNKNOWN';

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly code: ProviderErrorCode,
    public readonly retryable: boolean,
    public readonly httpStatus?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Trace d'un appel fournisseur (jamais de clé ni de contenu de prompt). */
export interface ProviderCallLog {
  operation: string;
  modelId?: string;
  httpStatus?: number;
  success: boolean;
  durationMs: number;
  error?: string;
}

export interface ProviderContext {
  apiKey?: string;
  signal?: AbortSignal;
  onCall?: (log: ProviderCallLog) => void;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  /** Coût réel facturé par le fournisseur (USD), s'il est communiqué. */
  costUsd?: number;
  raw?: unknown;
}

export interface TextGenerationRequest {
  modelId: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
}

export interface TextGenerationResult {
  text: string;
  usage: Usage;
}

/** Entrée de référence : URL https publique ou data URL (base64). */
export interface ReferenceInput {
  url: string;
  kind: 'image' | 'video';
  role?: 'first_frame' | 'last_frame' | 'reference';
}

export interface ImageGenerationRequest {
  modelId: string;
  prompt: string;
  count?: number;
  aspectRatio?: string;
  resolution?: string;
  seed?: number;
  references?: ReferenceInput[];
}

export interface GeneratedImage {
  /** URL de téléchargement temporaire (à copier immédiatement dans le stockage). */
  url?: string;
  /** Contenu base64. */
  base64?: string;
  mimeType?: string;
}

export interface ImageGenerationResult {
  images: GeneratedImage[];
  usage: Usage;
}

export interface VideoGenerationRequest {
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  duration?: number;
  aspectRatio?: string;
  resolution?: string;
  seed?: number;
  generateAudio?: boolean;
  references?: ReferenceInput[];
}

export type VideoJobState = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface VideoJobSubmission {
  /** Référence opaque du travail chez le fournisseur (à persister immédiatement). */
  jobRef: string;
  status: VideoJobState;
}

export interface VideoJobStatus {
  state: VideoJobState;
  /** Progression 0-100 si le fournisseur la communique. */
  progress?: number;
  /** Références de téléchargement des sorties (à passer à downloadGeneration). */
  outputs: string[];
  error?: string;
  usage?: Usage;
}

export interface DownloadedContent {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  contentLength?: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  /** Informations non sensibles (limite restante, libellé de clé…). */
  details?: Record<string, unknown>;
}

/**
 * Contrat commun des fournisseurs IA. Les méthodes optionnelles ne sont présentes que si le
 * fournisseur prend réellement en charge la capacité correspondante.
 */
export interface AIProviderAdapter {
  readonly slug: string;
  readonly name: string;
  readonly categories: ModelCategory[];
  /** true si une clé API est indispensable pour générer. */
  readonly requiresApiKey: boolean;

  testConnection(ctx: ProviderContext): Promise<ConnectionTestResult>;
  listModels(ctx: ProviderContext): Promise<AIModelInfo[]>;
  getModelCapabilities(modelId: string, category: ModelCategory, ctx: ProviderContext): Promise<AIModelInfo | undefined>;
  generateText?(req: TextGenerationRequest, ctx: ProviderContext): Promise<TextGenerationResult>;
  generateImage?(req: ImageGenerationRequest, ctx: ProviderContext): Promise<ImageGenerationResult>;
  generateVideo?(req: VideoGenerationRequest, ctx: ProviderContext): Promise<VideoJobSubmission>;
  getGenerationStatus?(jobRef: string, ctx: ProviderContext): Promise<VideoJobStatus>;
  downloadGeneration?(outputRef: string, ctx: ProviderContext): Promise<DownloadedContent>;
}
