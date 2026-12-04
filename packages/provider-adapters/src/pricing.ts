import type { AIModelInfo } from '@neurovideo/shared';

/**
 * Estimation du coût (USD) à partir des tarifs publiés. Renvoie undefined si le fournisseur ne
 * publie pas de tarif exploitable : l'appelant applique alors un forfait configuré.
 */
export function estimateVideoCostUsd(
  model: AIModelInfo,
  params: { duration?: number; resolution?: string; generateAudio?: boolean; count?: number },
): number | undefined {
  const skus = model.pricing?.skus;
  if (!skus) return undefined;
  const duration = params.duration ?? model.capabilities.supportedDurations?.at(-1) ?? model.capabilities.maxDuration ?? 8;
  const entries = Object.entries(skus)
    .filter(([k]) => k.startsWith('duration_seconds'))
    .map(([k, v]) => [k, Number(v)] as const)
    .filter(([, v]) => Number.isFinite(v) && v >= 0);
  if (entries.length === 0) return undefined;
  const res = params.resolution?.toLowerCase();
  const audio = params.generateAudio ?? model.capabilities.audioDefault ?? false;
  const score = (key: string) => {
    let s = 0;
    if (res && key.toLowerCase().includes(res)) s += 2;
    if (audio && key.includes('with_audio')) s += 1;
    if (!audio && key.includes('without_audio')) s += 1;
    return s;
  };
  const best = Math.max(...entries.map(([k]) => score(k)));
  // Prudence : parmi les SKU les mieux appariés, on retient le plus cher.
  const perSecond = Math.max(...entries.filter(([k]) => score(k) === best).map(([, v]) => v));
  return perSecond * duration * (params.count ?? 1);
}

export function estimateImageCostUsd(model: AIModelInfo, count = 1): number | undefined {
  const price = Number(model.pricing?.image);
  return Number.isFinite(price) && price > 0 ? price * count : undefined;
}

export function estimateTextCostUsd(model: AIModelInfo, promptChars: number, maxOutputTokens: number): number | undefined {
  const p = Number(model.pricing?.prompt);
  const c = Number(model.pricing?.completion);
  if (!Number.isFinite(p) || !Number.isFinite(c)) return undefined;
  return p * Math.ceil(promptChars / 3) + c * maxOutputTokens;
}

/** Conversion USD -> crédits (arrondi supérieur, minimum 1). */
export function usdToCredits(usd: number, creditsPerUsd: number): number {
  return Math.max(1, Math.ceil(usd * creditsPerUsd - 1e-9));
}
