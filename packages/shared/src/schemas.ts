import { z } from 'zod';
import { ASPECT_RATIOS, GenerationStatus, GenerationType, MediaType, OrgRole, VideoMode } from './enums';

// ---------- Commun ----------
export const idSchema = z.string().min(1).max(64);

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type Pagination = z.infer<typeof paginationSchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------- Authentification ----------
export const passwordSchema = z
  .string()
  .min(10, 'Le mot de passe doit contenir au moins 10 caractères')
  .max(200)
  .regex(/[a-z]/, 'Au moins une minuscule')
  .regex(/[A-Z]/, 'Au moins une majuscule')
  .regex(/[0-9]/, 'Au moins un chiffre');

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email('Adresse e-mail invalide').max(254));

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Nom trop court').max(80),
  email: emailSchema,
  password: passwordSchema,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Mot de passe requis').max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(10).max(200), password: passwordSchema });
export const verifyEmailSchema = z.object({ token: z.string().min(10).max(200) });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema });
export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  locale: z.enum(['fr', 'en']).optional(),
});

// ---------- Organisations ----------
export const createOrganizationSchema = z.object({ name: z.string().trim().min(2).max(80) });
export const updateOrganizationSchema = createOrganizationSchema.partial();
export const inviteMemberSchema = z.object({
  email: emailSchema,
  role: z.enum([OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER]),
});
export const updateMemberRoleSchema = z.object({ role: z.enum([OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER]) });
export const createWorkspaceSchema = z.object({ name: z.string().trim().min(2).max(80) });

// ---------- Projets ----------
export const createProjectSchema = z.object({
  name: z.string().trim().min(1, 'Nom requis').max(120),
  description: z.string().trim().max(2000).optional(),
  workspaceId: idSchema.optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).default('16:9'),
  fps: z.coerce.number().int().min(12).max(60).default(30),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export const updateProjectSchema = createProjectSchema.partial().extend({
  status: z.enum(['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'ARCHIVED']).optional(),
});
export const projectQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'ARCHIVED']).optional(),
});

// ---------- Médias ----------
export const mediaQuerySchema = paginationSchema.extend({
  type: z.enum(Object.values(MediaType) as [MediaType, ...MediaType[]]).optional(),
  search: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(40).optional(),
  collectionId: idSchema.optional(),
  projectId: idSchema.optional(),
  sort: z.enum(['createdAt', 'name', 'size', 'duration']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export const updateMediaSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  collectionIds: z.array(idSchema).max(50).optional(),
});
export const createCollectionSchema = z.object({ name: z.string().trim().min(1).max(80) });

// ---------- IA ----------
export const providerKeySchema = z.object({ apiKey: z.string().trim().min(10).max(500) });

export const VIDEO_PRESETS = {
  cinematic: { label: 'Cinématique', suffix: 'cinematic shot, anamorphic lens, shallow depth of field, film grain, dramatic lighting' },
  advertising: { label: 'Publicité', suffix: 'high-end commercial, clean studio lighting, crisp detail, product hero shot' },
  social: { label: 'Réseaux sociaux', suffix: 'dynamic, eye-catching, vibrant colors, fast pacing, vertical-friendly framing' },
  animation: { label: 'Animation', suffix: '3D animated style, stylized characters, soft global illumination' },
  documentary: { label: 'Documentaire', suffix: 'documentary style, natural light, handheld camera, realistic' },
  musicVideo: { label: 'Clip musical', suffix: 'music video aesthetic, rhythmic cuts, neon lighting, bold colors' },
  productDemo: { label: 'Présentation produit', suffix: 'product showcase, turntable rotation, seamless background, studio lighting' },
} as const;
export type VideoPresetKey = keyof typeof VIDEO_PRESETS;

export const videoGenerationSchema = z.object({
  mode: z.enum(Object.values(VideoMode) as [VideoMode, ...VideoMode[]]).default('TEXT_TO_VIDEO'),
  modelId: z.string().min(1).max(200),
  prompt: z.string().trim().min(3, 'Prompt trop court').max(4000),
  negativePrompt: z.string().trim().max(2000).optional(),
  preset: z.enum(Object.keys(VIDEO_PRESETS) as [VideoPresetKey, ...VideoPresetKey[]]).optional(),
  duration: z.coerce.number().int().min(1).max(120).optional(),
  aspectRatio: z.string().max(10).optional(),
  resolution: z.string().max(20).optional(),
  count: z.coerce.number().int().min(1).max(4).default(1),
  seed: z.coerce.number().int().min(0).max(2 ** 31 - 1).optional(),
  generateAudio: z.boolean().optional(),
  referenceMediaIds: z.array(idSchema).max(4).default([]),
  projectId: idSchema.optional(),
  storyboardId: idSchema.optional(),
  sceneId: idSchema.optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});
export type VideoGenerationInput = z.infer<typeof videoGenerationSchema>;

export const imageGenerationSchema = z.object({
  modelId: z.string().min(1).max(200),
  prompt: z.string().trim().min(3).max(4000),
  aspectRatio: z.string().max(10).optional(),
  resolution: z.string().max(20).optional(),
  count: z.coerce.number().int().min(1).max(4).default(1),
  seed: z.coerce.number().int().min(0).max(2 ** 31 - 1).optional(),
  referenceMediaIds: z.array(idSchema).max(4).default([]),
  projectId: idSchema.optional(),
  storyboardId: idSchema.optional(),
  sceneId: idSchema.optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});
export type ImageGenerationInput = z.infer<typeof imageGenerationSchema>;

export const scriptGenerationSchema = z.object({
  modelId: z.string().min(1).max(200),
  idea: z.string().trim().min(10, 'Décrivez votre idée en quelques phrases').max(4000),
  targetDuration: z.coerce.number().int().min(5).max(600).default(30),
  tone: z.string().trim().max(100).optional(),
  language: z.enum(['fr', 'en']).default('fr'),
  projectId: idSchema.optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});
export type ScriptGenerationInput = z.infer<typeof scriptGenerationSchema>;

export const generationQuerySchema = paginationSchema.extend({
  type: z.enum(Object.values(GenerationType) as [GenerationType, ...GenerationType[]]).optional(),
  status: z.enum(Object.values(GenerationStatus) as [GenerationStatus, ...GenerationStatus[]]).optional(),
  projectId: idSchema.optional(),
});

// ---------- Storyboard ----------
export const storyboardSceneSchema = z.object({
  id: z.string().min(1).max(64),
  order: z.number().int().min(0),
  title: z.string().max(200).default(''),
  duration: z.number().min(0.5).max(120),
  description: z.string().max(4000).default(''),
  camera: z.string().max(500).default(''),
  lighting: z.string().max(500).default(''),
  narration: z.string().max(4000).default(''),
  videoPrompt: z.string().max(4000).default(''),
  imagePrompt: z.string().max(4000).default(''),
  transition: z.string().max(100).default('cut'),
  sound: z.string().max(500).default(''),
  subtitle: z.string().max(1000).default(''),
  imageMediaId: z.string().max(64).nullable().default(null),
  videoMediaId: z.string().max(64).nullable().default(null),
});
export type StoryboardScene = z.infer<typeof storyboardSceneSchema>;

export const storyboardContentSchema = z.object({
  title: z.string().max(200).default(''),
  concept: z.string().max(4000).default(''),
  summary: z.string().max(4000).default(''),
  script: z.string().max(20000).default(''),
  narration: z.string().max(20000).default(''),
  mood: z.string().max(500).default(''),
  scenes: z.array(storyboardSceneSchema).max(100).default([]),
});
export type StoryboardContent = z.infer<typeof storyboardContentSchema>;

export const createStoryboardSchema = z.object({
  title: z.string().trim().min(1).max(200),
  projectId: idSchema.optional(),
  content: storyboardContentSchema.optional(),
});
export const updateStoryboardSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: storyboardContentSchema.optional(),
});
export const regenerateSceneSchema = z.object({ modelId: z.string().min(1).max(200), instructions: z.string().max(2000).optional() });

// ---------- Rendu ----------
export const renderRequestSchema = z.object({
  projectId: idSchema,
  resolution: z.enum(['720p', '1080p', '4k']).default('1080p'),
  idempotencyKey: z.string().min(8).max(100).optional(),
});
export type RenderRequestInput = z.infer<typeof renderRequestSchema>;

// ---------- Crédits / administration ----------
export const adminCreditAdjustmentSchema = z.object({
  organizationId: idSchema,
  amount: z.coerce.number().int().refine((v) => v !== 0, 'Montant non nul requis').refine((v) => Math.abs(v) <= 10_000_000),
  type: z.enum(['BONUS', 'ADJUSTMENT', 'REFUND']),
  reason: z.string().trim().min(3).max(500),
});
export const adminUpdateUserSchema = z.object({
  suspended: z.boolean().optional(),
  role: z.enum(['USER', 'ADMIN', 'SUPER_ADMIN']).optional(),
});
export const adminProviderSchema = z.object({
  enabled: z.boolean().optional(),
  apiKey: z.string().trim().min(10).max(500).optional(),
});
export const adminModelSchema = z.object({ enabled: z.boolean() });
export const adminSystemConfigSchema = z.object({
  key: z.string().trim().min(1).max(100).regex(/^[a-z0-9_.-]+$/i),
  value: z.unknown(),
});
