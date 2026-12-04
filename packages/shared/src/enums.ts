// Énumérations partagées. Les valeurs sont identiques aux enums Prisma.

export const GlobalRole = { USER: 'USER', ADMIN: 'ADMIN', SUPER_ADMIN: 'SUPER_ADMIN' } as const;
export type GlobalRole = (typeof GlobalRole)[keyof typeof GlobalRole];

export const OrgRole = { OWNER: 'OWNER', ADMIN: 'ADMIN', EDITOR: 'EDITOR', VIEWER: 'VIEWER' } as const;
export type OrgRole = (typeof OrgRole)[keyof typeof OrgRole];

export const ORG_ROLE_RANK: Record<OrgRole, number> = { VIEWER: 0, EDITOR: 1, ADMIN: 2, OWNER: 3 };

/** Vrai si `role` donne au moins les droits de `required`. */
export function hasOrgRole(role: OrgRole, required: OrgRole): boolean {
  return ORG_ROLE_RANK[role] >= ORG_ROLE_RANK[required];
}

export const GenerationStatus = {
  PENDING: 'PENDING',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type GenerationStatus = (typeof GenerationStatus)[keyof typeof GenerationStatus];
export const TERMINAL_GENERATION_STATUSES: GenerationStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

export const GenerationType = { VIDEO: 'VIDEO', IMAGE: 'IMAGE', SCRIPT: 'SCRIPT', STORYBOARD: 'STORYBOARD' } as const;
export type GenerationType = (typeof GenerationType)[keyof typeof GenerationType];

export const VideoMode = {
  TEXT_TO_VIDEO: 'TEXT_TO_VIDEO',
  IMAGE_TO_VIDEO: 'IMAGE_TO_VIDEO',
  VIDEO_TO_VIDEO: 'VIDEO_TO_VIDEO',
} as const;
export type VideoMode = (typeof VideoMode)[keyof typeof VideoMode];

export const MediaType = { VIDEO: 'VIDEO', IMAGE: 'IMAGE', AUDIO: 'AUDIO', SUBTITLE: 'SUBTITLE', EXPORT: 'EXPORT' } as const;
export type MediaType = (typeof MediaType)[keyof typeof MediaType];

export const RenderStatus = {
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type RenderStatus = (typeof RenderStatus)[keyof typeof RenderStatus];

export const CreditTransactionType = {
  PURCHASE: 'PURCHASE',
  RESERVATION: 'RESERVATION',
  RESERVATION_RELEASE: 'RESERVATION_RELEASE',
  CONSUMPTION: 'CONSUMPTION',
  REFUND: 'REFUND',
  BONUS: 'BONUS',
  ADJUSTMENT: 'ADJUSTMENT',
} as const;
export type CreditTransactionType = (typeof CreditTransactionType)[keyof typeof CreditTransactionType];

export const ModelCategory = { TEXT: 'TEXT', IMAGE: 'IMAGE', VIDEO: 'VIDEO', AUDIO: 'AUDIO' } as const;
export type ModelCategory = (typeof ModelCategory)[keyof typeof ModelCategory];

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:2'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const RENDER_RESOLUTIONS = { '720p': [1280, 720], '1080p': [1920, 1080], '4k': [3840, 2160] } as const;
export type RenderResolution = keyof typeof RENDER_RESOLUTIONS;

/** Événements temps réel émis sur le WebSocket. */
export const WsEvent = {
  GENERATION_CREATED: 'generation:created',
  GENERATION_PROGRESS: 'generation:progress',
  GENERATION_COMPLETED: 'generation:completed',
  GENERATION_FAILED: 'generation:failed',
  RENDER_PROGRESS: 'render:progress',
  RENDER_COMPLETED: 'render:completed',
  RENDER_FAILED: 'render:failed',
  PROJECT_UPDATED: 'project:updated',
  MEDIA_UPDATED: 'media:updated',
  NOTIFICATION_NEW: 'notification:new',
} as const;
export type WsEvent = (typeof WsEvent)[keyof typeof WsEvent];

export const QUEUE_NAMES = { GENERATIONS: 'generations', RENDERS: 'renders', MEDIA: 'media' } as const;
