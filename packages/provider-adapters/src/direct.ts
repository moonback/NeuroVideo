// Points d'extension pour brancher un fournisseur vidéo ou image en direct (hors OpenRouter).
// Ces classes ne sont pas enregistrées par défaut : une implémentation concrète doit fournir les
// appels réels documentés par le fournisseur choisi. Aucune capacité n'est supposée ici.
import type { AIModelInfo, ModelCategory } from '@neurovideo/shared';
import type {
  AIProviderAdapter,
  ConnectionTestResult,
  DownloadedContent,
  ImageGenerationRequest,
  ImageGenerationResult,
  ProviderContext,
  VideoGenerationRequest,
  VideoJobStatus,
  VideoJobSubmission,
} from './types';

export abstract class DirectVideoProviderAdapter implements AIProviderAdapter {
  abstract readonly slug: string;
  abstract readonly name: string;
  readonly categories: ModelCategory[] = ['VIDEO'];
  readonly requiresApiKey = true;

  abstract testConnection(ctx: ProviderContext): Promise<ConnectionTestResult>;
  /** Doit renvoyer les modèles et capacités publiés par le fournisseur (jamais inventés). */
  abstract listModels(ctx: ProviderContext): Promise<AIModelInfo[]>;
  abstract generateVideo(req: VideoGenerationRequest, ctx: ProviderContext): Promise<VideoJobSubmission>;
  abstract getGenerationStatus(jobRef: string, ctx: ProviderContext): Promise<VideoJobStatus>;
  abstract downloadGeneration(outputRef: string, ctx: ProviderContext): Promise<DownloadedContent>;

  async getModelCapabilities(modelId: string, category: ModelCategory, ctx: ProviderContext) {
    return (await this.listModels(ctx)).find((m) => m.id === modelId && m.category === category);
  }
}

export abstract class DirectImageProviderAdapter implements AIProviderAdapter {
  abstract readonly slug: string;
  abstract readonly name: string;
  readonly categories: ModelCategory[] = ['IMAGE'];
  readonly requiresApiKey = true;

  abstract testConnection(ctx: ProviderContext): Promise<ConnectionTestResult>;
  abstract listModels(ctx: ProviderContext): Promise<AIModelInfo[]>;
  abstract generateImage(req: ImageGenerationRequest, ctx: ProviderContext): Promise<ImageGenerationResult>;

  async getModelCapabilities(modelId: string, category: ModelCategory, ctx: ProviderContext) {
    return (await this.listModels(ctx)).find((m) => m.id === modelId && m.category === category);
  }
}
