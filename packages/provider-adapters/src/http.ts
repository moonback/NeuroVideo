import { ProviderError, type ProviderContext, type ProviderErrorCode } from './types';

export const DEFAULT_TIMEOUT_MS = 60_000;

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

export function errorFromStatus(status: number, message: string, retryAfterHeader?: string | null): ProviderError {
  const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 || undefined : undefined;
  const map: Record<number, [ProviderErrorCode, boolean]> = {
    400: ['BAD_REQUEST', false],
    401: ['AUTH', false],
    402: ['INSUFFICIENT_FUNDS', false],
    403: ['AUTH', false],
    404: ['NOT_FOUND', false],
    408: ['TIMEOUT', true],
    410: ['NOT_FOUND', false],
    413: ['BAD_REQUEST', false],
    422: ['BAD_REQUEST', false],
    429: ['RATE_LIMIT', true],
  };
  const [code, retryable] = map[status] ?? (status >= 500 ? (['UNAVAILABLE', true] as const) : (['UNKNOWN', false] as const));
  return new ProviderError(message, code, retryable, status, retryAfterMs);
}

/** Extrait un message d'erreur lisible d'une réponse fournisseur, sans recopier de secret. */
async function readErrorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      const msg = typeof json.error === 'string' ? json.error : (json.error?.message ?? json.message);
      if (msg) return msg.slice(0, 500);
    } catch {
      /* corps non JSON */
    }
    return text.slice(0, 300) || res.statusText;
  } catch {
    return res.statusText;
  }
}

export interface RequestOptions {
  operation: string;
  modelId?: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

/** Requête HTTP avec timeout, journalisation de l'appel et erreurs typées. */
export async function requestJson<T>(url: string, ctx: ProviderContext, opts: RequestOptions): Promise<T> {
  const res = await request(url, ctx, opts);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ProviderError('Réponse du fournisseur illisible', 'UNKNOWN', true, res.status);
  }
}

export async function request(url: string, ctx: ProviderContext, opts: RequestOptions): Promise<Response> {
  const started = Date.now();
  const log = (success: boolean, httpStatus?: number, error?: string) =>
    ctx.onCall?.({ operation: opts.operation, modelId: opts.modelId, httpStatus, success, durationMs: Date.now() - started, error });
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: 'manual',
      signal: combineSignals(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctx.signal),
    });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const userAbort = ctx.signal?.aborted;
    const e = userAbort
      ? new ProviderError('Requête annulée', 'UNKNOWN', false)
      : aborted
        ? new ProviderError('Le fournisseur ne répond pas (délai dépassé)', 'TIMEOUT', true)
        : new ProviderError('Fournisseur injoignable', 'UNAVAILABLE', true);
    log(false, undefined, e.message);
    throw e;
  }
  if (res.status >= 300 && res.status < 400) {
    log(false, res.status, 'Redirection inattendue');
    throw new ProviderError('Redirection inattendue du fournisseur', 'UNKNOWN', false, res.status);
  }
  if (!res.ok) {
    const message = await readErrorMessage(res);
    log(false, res.status, message);
    throw errorFromStatus(res.status, message, res.headers.get('retry-after'));
  }
  log(true, res.status);
  return res;
}
