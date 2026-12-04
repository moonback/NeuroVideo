import { describe, expect, it } from 'vitest';
import { hasOrgRole } from './enums';
import { registerSchema, storyboardContentSchema, videoGenerationSchema } from './schemas';

describe('rôles', () => {
  it("ordonne correctement les rôles d'organisation", () => {
    expect(hasOrgRole('OWNER', 'ADMIN')).toBe(true);
    expect(hasOrgRole('EDITOR', 'EDITOR')).toBe(true);
    expect(hasOrgRole('VIEWER', 'EDITOR')).toBe(false);
  });
});

describe('schémas', () => {
  it("normalise l'e-mail et exige un mot de passe robuste", () => {
    const ok = registerSchema.parse({ name: 'Ada', email: '  ADA@Example.com ', password: 'Sup3rSecret!' });
    expect(ok.email).toBe('ada@example.com');
    expect(registerSchema.safeParse({ name: 'Ada', email: 'a@b.co', password: 'short' }).success).toBe(false);
  });

  it('applique les valeurs par défaut des générations vidéo', () => {
    const v = videoGenerationSchema.parse({ modelId: 'google/veo-3.1', prompt: 'Une voiture dans la ville' });
    expect(v.mode).toBe('TEXT_TO_VIDEO');
    expect(v.count).toBe(1);
    expect(v.referenceMediaIds).toEqual([]);
  });

  it('complète les scènes de storyboard partielles', () => {
    const s = storyboardContentSchema.parse({ title: 'Pub', scenes: [{ id: 's1', order: 0, duration: 5 }] });
    expect(s.scenes[0]?.transition).toBe('cut');
    expect(s.scenes[0]?.videoMediaId).toBeNull();
  });
});
