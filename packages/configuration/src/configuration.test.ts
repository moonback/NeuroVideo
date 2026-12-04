import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, hashToken, maskSecret } from './crypto';
import { loadEnv } from './env';

const key = randomBytes(32).toString('base64');
const baseEnv = {
  DATABASE_URL: 'postgresql://x',
  REDIS_URL: 'redis://x',
  JWT_SECRET: 'a'.repeat(32),
  COOKIE_SECRET: 'b'.repeat(32),
  ENCRYPTION_KEY: key,
};

describe('crypto', () => {
  it('chiffre puis déchiffre un secret', () => {
    const enc = encryptSecret('sk-or-v1-secret', key);
    expect(enc).not.toContain('sk-or');
    expect(decryptSecret(enc, key)).toBe('sk-or-v1-secret');
  });

  it('refuse un secret altéré', () => {
    const enc = encryptSecret('secret', key);
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });

  it('hache les jetons de façon déterministe et masque les clés', () => {
    expect(hashToken('t', 's')).toBe(hashToken('t', 's'));
    expect(hashToken('t', 's')).not.toBe(hashToken('t', 's2'));
    expect(maskSecret('sk-or-v1-abcdef')).toBe('••••cdef');
  });
});

describe('loadEnv', () => {
  it('valide un environnement minimal et applique les valeurs par défaut', () => {
    const env = loadEnv({ ...baseEnv } as NodeJS.ProcessEnv);
    expect(env.PORT).toBe(3000);
    expect(env.STORAGE_DRIVER).toBe('local');
    expect(env.ENABLE_MOCK_PROVIDER).toBe(false);
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('rejette une configuration incomplète avec un message lisible', () => {
    expect(() => loadEnv({ DATABASE_URL: 'x' } as NodeJS.ProcessEnv)).toThrow(/REDIS_URL/);
  });

  it('interdit le fournisseur simulé en production', () => {
    expect(() =>
      loadEnv({ ...baseEnv, NODE_ENV: 'production', ENABLE_MOCK_PROVIDER: 'true' } as NodeJS.ProcessEnv),
    ).toThrow(/interdit en production/);
  });

  it('exige les paramètres S3 quand le driver s3 est choisi', () => {
    expect(() => loadEnv({ ...baseEnv, STORAGE_DRIVER: 's3' } as NodeJS.ProcessEnv)).toThrow(/S3_BUCKET/);
  });
});
