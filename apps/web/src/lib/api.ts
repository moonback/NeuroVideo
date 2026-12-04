import type { AIModelCapabilities, ModelPricing } from '@neurovideo/shared';
import { useSession } from './store';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined;

/**
 * Appel de l'API (même origine) : cookie de session automatique, jeton CSRF sur les mutations,
 * organisation active en en-tête. Les erreurs renvoient le message de l'API.
 */
export async function api<T = unknown>(path: string, options: { method?: string; body?: Body; signal?: AbortSignal; org?: boolean } = {}): Promise<T> {
  const { csrfToken, organizationId } = useSession.getState();
  const method = options.method ?? (options.body ? 'POST' : 'GET');
  const headers: Record<string, string> = {};
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  if (options.org !== false && organizationId) headers['x-organization-id'] = organizationId;
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) body = options.body;
  else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`/api${path}`, { method, headers, body, credentials: 'same-origin', signal: options.signal });
  const text = await res.text();
  const data = text ? (safeJson(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) useSession.getState().clear();
    const issues = Array.isArray(data.issues) ? (data.issues as { message: string }[]) : [];
    const message = issues.length ? issues.map((i) => i.message).join(' · ') : typeof data.message === 'string' ? data.message : `Erreur ${res.status}`;
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text };
  }
}

/** Envoi de fichier avec progression (XHR : fetch n'expose pas la progression d'upload). */
export function uploadFile(file: File, opts: { projectId?: string; onProgress?: (pct: number) => void } = {}): Promise<MediaItem> {
  const { csrfToken, organizationId } = useSession.getState();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/media/upload');
    if (csrfToken) xhr.setRequestHeader('x-csrf-token', csrfToken);
    if (organizationId) xhr.setRequestHeader('x-organization-id', organizationId);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      const data = safeJson(xhr.responseText || '{}');
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as unknown as MediaItem);
      else reject(new ApiError(xhr.status, xhr.status === 413 ? 'Fichier trop volumineux' : String(data.message ?? `Erreur ${xhr.status}`), data));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Connexion impossible'));
    const form = new FormData();
    form.append('file', file);
    if (opts.projectId) form.append('projectId', opts.projectId);
    xhr.send(form);
  });
}

// ---------- Types des réponses ----------
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
export type OrgRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';
export interface Me {
  user: { id: string; email: string; name: string; role: 'USER' | 'ADMIN' | 'SUPER_ADMIN'; locale: string; emailVerified: boolean; createdAt: string };
  csrfToken: string;
  organizations: { id: string; name: string; slug: string; role: OrgRole }[];
}
export interface Project {
  id: string;
  name: string;
  description: string | null;
  status: 'DRAFT' | 'IN_PROGRESS' | 'COMPLETED' | 'ARCHIVED';
  aspectRatio: string;
  fps: number;
  workspaceId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: { id: string; name: string };
  _count?: { media: number; generations: number; renderJobs: number };
}
export interface MediaItem {
  id: string;
  type: 'VIDEO' | 'IMAGE' | 'AUDIO' | 'SUBTITLE' | 'EXPORT';
  source: 'UPLOAD' | 'GENERATION' | 'RENDER';
  status: 'PROCESSING' | 'READY' | 'FAILED';
  name: string;
  mimeType: string;
  size: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean | null;
  tags: string[];
  projectId: string | null;
  error: string | null;
  url: string;
  thumbnailUrl: string | null;
  createdAt: string;
}
export interface AIModel {
  id: string;
  externalId: string;
  provider: { slug: string; name: string };
  category: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO';
  name: string;
  vendor: string;
  description: string | null;
  capabilities: AIModelCapabilities;
  pricing: ModelPricing | null;
  status: string;
}
export interface Generation {
  id: string;
  type: 'VIDEO' | 'IMAGE' | 'SCRIPT' | 'STORYBOARD';
  mode: string | null;
  status: 'PENDING' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  progress: number;
  prompt: string;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  projectId: string | null;
  model?: { name: string; externalId: string };
  estimatedCredits: number;
  actualCredits: number | null;
  createdAt: string;
  completedAt: string | null;
  assets?: MediaItem[];
}
export interface RenderJob {
  id: string;
  projectId: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  progress: number;
  resolution: string;
  error: string | null;
  outputUrl: string | null;
  outputMediaId: string | null;
  renderTimeMs: number | null;
  durationSeconds: number | null;
  createdAt: string;
  estimatedCredits?: number;
}
export interface Credits {
  balance: number;
  reserved: number;
  available: number;
  plan: string;
  billingEnabled: boolean;
  packs: { id: string; name: string; credits: number; priceCents: number; currency: string }[];
}
