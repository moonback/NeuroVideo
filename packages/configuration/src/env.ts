import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const secret = (name: string) =>
  z.string({ error: `${name} est requis` }).min(32, `${name} doit contenir au moins 32 caractères`);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    FRONTEND_URL: z.url().default('http://localhost:5173'),
    BACKEND_URL: z.url().default('http://localhost:3000'),
    DATABASE_URL: z.string({ error: 'DATABASE_URL est requis' }).min(1, 'DATABASE_URL est requis'),
    REDIS_URL: z.string({ error: 'REDIS_URL est requis' }).min(1, 'REDIS_URL est requis'),
    JWT_SECRET: secret('JWT_SECRET'),
    COOKIE_SECRET: secret('COOKIE_SECRET'),
    ENCRYPTION_KEY: z
      .string({ error: 'ENCRYPTION_KEY est requis' })
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'ENCRYPTION_KEY doit faire 32 octets encodés en base64'),
    OPENROUTER_API_KEY: optionalString,
    OPENROUTER_API_ORIGIN: z
      .enum(['https://openrouter.ai', 'https://eu.openrouter.ai', 'https://us.openrouter.ai'])
      .default('https://openrouter.ai'),
    CREDITS_PER_USD: z.coerce.number().positive().default(100),
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_PATH: z.string().default('./storage'),
    S3_BUCKET: optionalString,
    S3_ACCESS_KEY: optionalString,
    S3_SECRET_KEY: optionalString,
    S3_REGION: optionalString,
    S3_ENDPOINT: optionalString,
    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(500),
    SMTP_URL: optionalString,
    MAIL_FROM: z.string().default('NeuroVideo <no-reply@neurovideo.local>'),
    FFMPEG_PATH: optionalString,
    FFPROBE_PATH: optionalString,
    FONT_FILE: optionalString,
    SUPERADMIN_EMAIL: optionalString,
    SUPERADMIN_PASSWORD: optionalString,
    ENABLE_MOCK_PROVIDER: z
      .string()
      .optional()
      .transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 's3' && (!env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY || !env.S3_REGION)) {
      ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=s3 exige S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY et S3_REGION' });
    }
    if (env.NODE_ENV === 'production' && env.ENABLE_MOCK_PROVIDER) {
      ctx.addIssue({ code: 'custom', message: 'ENABLE_MOCK_PROVIDER est interdit en production' });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Cherche le fichier .env en remontant depuis `start` (racine du monorepo en développement). */
export function findEnvFile(start = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

let cached: Env | undefined;

/** Charge et valide l'environnement. Lève une erreur lisible si une variable est invalide. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const isProcess = source === process.env;
  if (isProcess && cached) return cached;
  if (isProcess) {
    const file = findEnvFile();
    // Les variables déjà définies (Docker, CI) restent prioritaires sur le fichier .env.
    if (file) loadDotenv({ path: file, quiet: true });
  }
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(global)'} : ${i.message}`).join('\n');
    throw new Error(`Configuration invalide :\n${details}`);
  }
  if (isProcess) cached = parsed.data;
  return parsed.data;
}

/** Réinitialise le cache (tests uniquement). */
export function resetEnvCache(): void {
  cached = undefined;
}
