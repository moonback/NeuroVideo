import { decryptSecret } from '@neurovideo/configuration';
import type { AIModelCapabilities, AIModelInfo, ModelPricing } from '@neurovideo/shared';
import type { AIModel, AIProvider, PrismaClient } from './generated/prisma/client';

/**
 * Clé API à utiliser pour une organisation : clé de l'organisation, sinon clé plateforme
 * (configurée par un administrateur), sinon clé d'environnement. Déchiffrée en mémoire uniquement.
 */
export async function resolveProviderApiKey(
  prisma: PrismaClient,
  input: { organizationId?: string | null; provider: AIProvider; encryptionKey: string; envKeys?: Record<string, string | undefined> },
): Promise<{ apiKey?: string; source: 'organization' | 'platform' | 'environment' | 'none' }> {
  if (input.organizationId) {
    const config = await prisma.aIConfiguration.findUnique({
      where: { organizationId_providerId: { organizationId: input.organizationId, providerId: input.provider.id } },
    });
    if (config?.encryptedApiKey) return { apiKey: decryptSecret(config.encryptedApiKey, input.encryptionKey), source: 'organization' };
  }
  if (input.provider.encryptedApiKey) return { apiKey: decryptSecret(input.provider.encryptedApiKey, input.encryptionKey), source: 'platform' };
  const envKey = input.envKeys?.[input.provider.slug];
  if (envKey) return { apiKey: envKey, source: 'environment' };
  return { source: 'none' };
}

/** Convertit une ligne AIModel en description de modèle commune. */
export function modelRowToInfo(row: AIModel, providerSlug: string): AIModelInfo {
  return {
    id: row.externalId,
    providerSlug,
    vendor: row.vendor,
    name: row.name,
    description: row.description ?? undefined,
    category: row.category,
    capabilities: row.capabilities as unknown as AIModelCapabilities,
    pricing: (row.pricing ?? undefined) as ModelPricing | undefined,
    status: row.status === 'deprecated' ? 'deprecated' : row.status === 'available' ? 'available' : 'unknown',
  };
}

/** Journalise un appel fournisseur (sans clé ni contenu de prompt) ; n'échoue jamais. */
export async function recordProviderCall(
  prisma: PrismaClient,
  input: { providerId: string; organizationId?: string | null; operation: string; modelId?: string; httpStatus?: number; success: boolean; durationMs: number; error?: string },
) {
  await prisma.providerCallLog
    .create({ data: { ...input, organizationId: input.organizationId ?? null, error: input.error?.slice(0, 1000) } })
    .catch(() => undefined);
}
