import { MockProviderAdapter, type MockProviderOptions } from './mock';
import { OpenRouterAdapter, type OpenRouterOptions } from './openrouter';
import type { AIProviderAdapter } from './types';

export interface RegistryOptions {
  openrouter?: OpenRouterOptions;
  /** Active le fournisseur simulé — refusé en production. */
  enableMock?: boolean;
  nodeEnv?: string;
  mock?: MockProviderOptions;
  /** Fournisseurs supplémentaires (ex. DirectVideoProviderAdapter concret). */
  extra?: AIProviderAdapter[];
}

export class ProviderRegistry {
  private readonly adapters = new Map<string, AIProviderAdapter>();

  constructor(options: RegistryOptions = {}) {
    this.register(new OpenRouterAdapter(options.openrouter));
    if (options.enableMock) {
      if (options.nodeEnv === 'production') throw new Error('Le fournisseur simulé est interdit en production');
      this.register(new MockProviderAdapter(options.mock));
    }
    for (const a of options.extra ?? []) this.register(a);
  }

  register(adapter: AIProviderAdapter) {
    this.adapters.set(adapter.slug, adapter);
  }

  get(slug: string): AIProviderAdapter | undefined {
    return this.adapters.get(slug);
  }

  require(slug: string): AIProviderAdapter {
    const adapter = this.adapters.get(slug);
    if (!adapter) throw new Error(`Fournisseur non disponible : ${slug}`);
    return adapter;
  }

  list(): AIProviderAdapter[] {
    return [...this.adapters.values()];
  }
}
