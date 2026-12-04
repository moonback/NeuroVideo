import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, createTestApp, type TestContext } from './helpers';

let ctx: TestContext;
let c: ApiClient;
let projectId: string;

beforeAll(async () => {
  ctx = await createTestApp();
  c = new ApiClient(ctx.app);
  await c.register('editor@example.com', 'Editor');
  projectId = (await c.post('/api/projects', { name: 'Montage', aspectRatio: '9:16' })).body.id;
});
afterAll(async () => ctx?.close());

const textClip = (id: string, start: number, text: string) => ({
  id, type: 'TEXT', mediaId: null, start, duration: 2, sourceStart: 0, sourceEnd: null,
  volume: 1, speed: 1, opacity: 1, fadeIn: 0, fadeOut: 0, properties: { text }, effects: [], transitions: [],
});

describe('Éditeur', () => {
  it('fournit une timeline vide au format du projet', async () => {
    const res = await c.get(`/api/editor/${projectId}`);
    expect(res.body.revision).toBe(0);
    expect(res.body.project.settings).toMatchObject({ width: 1080, height: 1920, aspectRatio: '9:16' });
  });

  it('enregistre avec verrou optimiste et refuse une révision périmée', async () => {
    const { project } = (await c.get(`/api/editor/${projectId}`)).body;
    project.tracks[0].clips.push(textClip('t1', 0, 'Bonjour'));
    const first = await c.put(`/api/editor/${projectId}`, { revision: 0, project });
    expect(first.body).toEqual({ revision: 1 });
    const stale = await c.put(`/api/editor/${projectId}`, { revision: 0, project });
    expect(stale.status).toBe(409);
    const loaded = await c.get(`/api/editor/${projectId}`);
    expect(loaded.body.revision).toBe(1);
    expect(loaded.body.project.tracks[0].clips[0]).toMatchObject({ id: 't1', properties: { text: 'Bonjour' } });
  });

  it('rejette une timeline invalide', async () => {
    const { project } = (await c.get(`/api/editor/${projectId}`)).body;
    project.tracks[0].clips.push({ ...textClip('bad', -5, 'x'), duration: -1 });
    expect((await c.put(`/api/editor/${projectId}`, { revision: 1, project })).status).toBe(400);
  });

  it('crée et restaure des versions', async () => {
    const v1 = await c.post(`/api/projects/${projectId}/versions`, { label: 'Avant changement' });
    expect(v1.body.version).toBe(1);
    const { project, revision } = (await c.get(`/api/editor/${projectId}`)).body;
    project.tracks[0].clips[0].properties.text = 'Modifié';
    await c.put(`/api/editor/${projectId}`, { revision, project });
    const restored = await c.post(`/api/projects/${projectId}/versions/1/restore`);
    expect(restored.status).toBe(201);
    const after = await c.get(`/api/editor/${projectId}`);
    expect(after.body.project.tracks[0].clips[0].properties.text).toBe('Bonjour');
  });

  it('réserve les crédits d’export et refuse une timeline vide', async () => {
    const empty = (await c.post('/api/projects', { name: 'Vide' })).body.id;
    expect((await c.post('/api/render', { projectId: empty })).status).toBe(400);
    const render = await c.post('/api/render', { projectId, resolution: '720p', idempotencyKey: 'render-key-01' });
    expect(render.status).toBe(201);
    expect(render.body.estimatedCredits).toBe(5);
    const again = await c.post('/api/render', { projectId, resolution: '720p', idempotencyKey: 'render-key-01' });
    expect(again.body.id).toBe(render.body.id);
    expect((await c.get('/api/credits')).body.reserved).toBe(5);
    const cancelled = await c.post(`/api/render/${render.body.id}/cancel`);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await c.get('/api/credits')).body.reserved).toBe(0);
  });

  it('expose un tableau de bord fondé sur les données réelles', async () => {
    const res = await c.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.counts.projects).toBe(2);
    expect(res.body.credits.balance).toBe(500);
    expect(res.body.recentProjects).toHaveLength(2);
  });
});
