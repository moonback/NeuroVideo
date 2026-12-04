import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, createTestApp, type TestContext } from './helpers';

let ctx: TestContext;
let c: ApiClient;
let videoModelId: string;
let imageModelId: string;

beforeAll(async () => {
  ctx = await createTestApp();
  c = new ApiClient(ctx.app);
  await c.register('gen@example.com', 'Gen');
  const models = await c.get('/api/ai/models');
  expect(models.status).toBe(200);
  videoModelId = models.body.items.find((m: { externalId: string }) => m.externalId === 'mock/video').id;
  imageModelId = models.body.items.find((m: { externalId: string }) => m.externalId === 'mock/image').id;
});
afterAll(async () => ctx?.close());

const balance = async () => (await c.get('/api/credits')).body as { balance: number; reserved: number; available: number };

describe('Catalogue', () => {
  it('ne présente que les modèles réellement fournis, filtrables par catégorie et capacité', async () => {
    const video = await c.get('/api/ai/models?category=VIDEO');
    expect(video.body.items.map((m: { externalId: string }) => m.externalId)).toEqual(['mock/video']);
    const i2v = await c.get('/api/ai/models?capability=imageToVideo');
    expect(i2v.body.items).toHaveLength(1);
    const neg = await c.get('/api/ai/models?capability=negativePrompt');
    expect(neg.body.items).toHaveLength(0);
  });

  it('chiffre la clé fournisseur et ne la renvoie jamais en clair', async () => {
    const key = 'sk-or-v1-abcdefghijklmnop1234';
    expect((await c.put('/api/ai/providers/mock/key', { apiKey: key })).status).toBe(200);
    const row = await ctx.prisma.aIConfiguration.findFirstOrThrow({ where: { organizationId: c.orgId } });
    expect(row.encryptedApiKey).not.toContain(key);
    const list = await c.get('/api/ai/providers');
    expect(JSON.stringify(list.body)).not.toContain(key);
    expect(list.body.find((p: { slug: string }) => p.slug === 'mock').organizationKey).toBe('••••1234');
    const test = await c.post('/api/ai/providers/mock/test');
    expect(test.body.ok).toBe(true);
  });
});

describe('Générations', () => {
  it('réserve les crédits estimés et met la génération en file', async () => {
    const before = await balance();
    const res = await c.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Un renard dans la neige', duration: 4, aspectRatio: '16:9', idempotencyKey: 'video-key-0001' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('QUEUED');
    expect(res.body.estimatedCredits).toBe(40); // 0,1 $/s × 4 s × 100 crédits/$
    const after = await balance();
    expect(after.reserved - before.reserved).toBe(40);
    expect(after.balance).toBe(before.balance);
  });

  it('est idempotente : un double envoi ne crée ni ne réserve deux fois', async () => {
    const before = await balance();
    const res = await c.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Un renard dans la neige', duration: 4, idempotencyKey: 'video-key-0001' });
    expect(res.status).toBe(201);
    expect(await balance()).toEqual(before);
    expect(await ctx.prisma.generation.count({ where: { idempotencyKey: 'video-key-0001' } })).toBe(1);
  });

  it('valide les paramètres selon les capacités réelles du modèle', async () => {
    const neg = await c.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Une ville la nuit', negativePrompt: 'flou' });
    expect(neg.status).toBe(400);
    const dur = await c.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Une ville la nuit', duration: 7 });
    expect(dur.status).toBe(400);
    const i2v = await c.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Une ville la nuit', mode: 'IMAGE_TO_VIDEO' });
    expect(i2v.status).toBe(400);
    const wrongCategory = await c.post('/api/ai/generate/video', { modelId: imageModelId, prompt: 'Une ville la nuit' });
    expect(wrongCategory.status).toBe(400);
  });

  it('refuse une génération sans crédits suffisants, sans rien réserver', async () => {
    const poor = new ApiClient(ctx.app);
    await poor.register('poor@example.com', 'Poor');
    await ctx.prisma.creditAccount.update({ where: { organizationId: poor.orgId }, data: { balance: 10 } });
    const res = await poor.post('/api/ai/generate/video', { modelId: videoModelId, prompt: 'Trop cher pour moi', duration: 4 });
    expect(res.status).toBe(402);
    expect(await ctx.prisma.generation.count({ where: { organizationId: poor.orgId } })).toBe(0);
    expect((await poor.get('/api/credits')).body.reserved).toBe(0);
  });

  it('annule une génération en attente et libère la réservation', async () => {
    const created = await c.post('/api/ai/generate/image', { modelId: imageModelId, prompt: 'Un phare au coucher du soleil', count: 2 });
    expect(created.status).toBe(201);
    const before = await balance();
    const cancelled = await c.post(`/api/generations/${created.body.id}/cancel`);
    expect(cancelled.body.status).toBe('CANCELLED');
    const after = await balance();
    expect(before.reserved - after.reserved).toBe(created.body.estimatedCredits);
    expect(after.balance).toBe(before.balance);
    // Annuler deux fois ne libère pas deux fois.
    await c.post(`/api/generations/${created.body.id}/cancel`);
    expect(await balance()).toEqual(after);
  });

  it('liste l’historique de l’organisation uniquement', async () => {
    const other = new ApiClient(ctx.app);
    await other.register('other@example.com', 'Other');
    expect((await other.get('/api/generations')).body.total).toBe(0);
    const mine = await c.get('/api/generations?type=VIDEO');
    expect(mine.body.total).toBe(1);
    expect((await other.get(`/api/generations/${mine.body.items[0].id}`)).status).toBe(404);
  });
});
