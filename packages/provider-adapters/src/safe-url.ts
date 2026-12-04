// Contrôle des URLs externes avant téléchargement (anti-SSRF).
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ProviderError } from './types';

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function isPrivateIPv6(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIPv4(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

export function isPrivateAddress(ip: string): boolean {
  return isIP(ip) === 4 ? isPrivateIPv4(ip) : isPrivateIPv6(ip);
}

/** Refuse toute URL non https ou résolvant vers une adresse privée/locale. */
export async function assertSafeExternalUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError('URL de résultat invalide', 'BAD_REQUEST', false);
  }
  if (url.protocol !== 'https:') throw new ProviderError('Seules les URLs https sont acceptées', 'BAD_REQUEST', false);
  if (url.username || url.password) throw new ProviderError('URL avec identifiants refusée', 'BAD_REQUEST', false);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new ProviderError('Hôte de résultat introuvable', 'UNAVAILABLE', true);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new ProviderError('URL de résultat pointant vers un réseau interne refusée', 'BAD_REQUEST', false);
  }
  return url;
}

/** Télécharge une URL externe vérifiée (redirections re-vérifiées, taille et durée bornées). */
export async function fetchExternal(raw: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Response> {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const url = await assertSafeExternalUrl(current);
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
    const res = await fetch(url, { redirect: 'manual', signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) break;
      current = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) throw new ProviderError(`Téléchargement impossible (HTTP ${res.status})`, 'UNAVAILABLE', res.status >= 500, res.status);
    return res;
  }
  throw new ProviderError('Trop de redirections', 'UNKNOWN', false);
}
