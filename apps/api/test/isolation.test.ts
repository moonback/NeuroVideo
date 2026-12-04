import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, createTestApp, tokenFromMail, type TestContext } from './helpers';

// PNG 1×1 valide.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');

let ctx: TestContext;
let alice: ApiClient;
let bob: ApiClient;
let projectId: string;
let mediaId: string;

beforeAll(async () => {
  ctx = await createTestApp();
  alice = new ApiClient(ctx.app);
  bob = new ApiClient(ctx.app);
  await alice.register('alice@iso.test', 'Alice');
  await bob.register('bob@iso.test', 'Bob');
  projectId = (await alice.post('/api/projects', { name: 'Secret' })).body.id;
  const upload = await alice.agent
    .post('/api/media/upload')
    .set({ 'x-csrf-token': alice.csrf, 'x-organization-id': alice.orgId })
    .attach('file', PNG, 'image.png');
  expect(upload.status).toBe(201);
  mediaId = upload.body.id;
});
afterAll(async () => ctx?.close());

describe('Isolation entre organisations', () => {
  it('un utilisateur ne voit pas les ressources d’une autre organisation', async () => {
    expect((await bob.get(`/api/projects/${projectId}`)).status).toBe(404);
    expect((await bob.patch(`/api/projects/${projectId}`, { name: 'Piraté' })).status).toBe(404);
    expect((await bob.delete(`/api/projects/${projectId}`)).status).toBe(404);
    expect((await bob.get(`/api/editor/${projectId}`)).status).toBe(404);
    expect((await bob.get(`/api/media/${mediaId}`)).status).toBe(404);
    expect((await bob.get(`/api/media/${mediaId}/file`)).status).toBe(404);
    expect((await bob.get('/api/projects')).body.total).toBe(0);
  });

  it('un identifiant d’organisation fourni par le client n’ouvre aucun droit', async () => {
    const forged = await bob.agent.get('/api/projects').set({ 'x-organization-id': alice.orgId });
    expect(forged.status).toBe(404);
    const forgedWrite = await bob.agent.post('/api/projects').set({ 'x-organization-id': alice.orgId, 'x-csrf-token': bob.csrf }).send({ name: 'x' });
    expect(forgedWrite.status).toBe(404);
  });

  it('un média d’une autre organisation ne peut pas être placé dans une timeline', async () => {
    const bobProject = (await bob.post('/api/projects', { name: 'Bob' })).body.id;
    const project = (await bob.get(`/api/editor/${bobProject}`)).body.project;
    project.tracks[1].clips.push({
      id: 'c1', type: 'VIDEO', mediaId, start: 0, duration: 2, sourceStart: 0, sourceEnd: null,
      volume: 1, speed: 1, opacity: 1, fadeIn: 0, fadeOut: 0, properties: {}, effects: [], transitions: [],
    });
    expect((await bob.put(`/api/editor/${bobProject}`, { revision: 0, project })).status).toBe(404);
  });

  it('applique les rôles : un VIEWER invité lit mais ne modifie pas', async () => {
    const invite = await alice.post('/api/organizations/current/invitations', { email: 'bob@iso.test', role: 'VIEWER' });
    expect(invite.status).toBe(201);
    const token = tokenFromMail(ctx.mail.outbox.filter((m) => m.to === 'bob@iso.test').at(-1)!.text);
    expect((await bob.post('/api/organizations/invitations/accept', { token })).status).toBe(201);

    const asViewer = new ApiClient(ctx.app);
    await asViewer.login('bob@iso.test');
    asViewer.orgId = alice.orgId;
    expect((await asViewer.get(`/api/projects/${projectId}`)).status).toBe(200);
    expect((await asViewer.get(`/api/media/${mediaId}/file`)).status).toBe(200);
    expect((await asViewer.post('/api/projects', { name: 'Interdit' })).status).toBe(403);
    expect((await asViewer.delete(`/api/projects/${projectId}`)).status).toBe(403);
    expect((await asViewer.post('/api/organizations/current/invitations', { email: 'x@iso.test', role: 'ADMIN' })).status).toBe(403);
    expect((await asViewer.put('/api/ai/providers/mock/key', { apiKey: 'sk-test-1234567890' })).status).toBe(403);
  });
});

describe('Médias', () => {
  it('refuse un fichier dont le contenu ne correspond pas à l’extension', async () => {
    const res = await alice.agent
      .post('/api/media/upload')
      .set({ 'x-csrf-token': alice.csrf, 'x-organization-id': alice.orgId })
      .attach('file', Buffer.from('<script>alert(1)</script>'), 'image.png');
    expect(res.status).toBe(400);
  });

  it('stocke le fichier sous une clé générée, jamais sous le nom fourni', async () => {
    const res = await alice.agent
      .post('/api/media/upload')
      .set({ 'x-csrf-token': alice.csrf, 'x-organization-id': alice.orgId })
      .attach('file', PNG, '../../etc/passwd.png');
    expect(res.status).toBe(201);
    const row = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.storageKey).toMatch(new RegExp(`^orgs/${alice.orgId}/media/[0-9a-f-]{36}\\.png$`));
    expect(row.mimeType).toBe('image/png');
  });

  it('sert le fichier avec prise en charge des requêtes Range', async () => {
    const full = await alice.get(`/api/media/${mediaId}/file`).buffer(true);
    expect(full.status).toBe(200);
    expect(Buffer.compare(full.body as Buffer, PNG)).toBe(0);
    const part = await alice.get(`/api/media/${mediaId}/file`).set('Range', 'bytes=0-7').buffer(true);
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-7/${PNG.length}`);
    expect((await alice.get(`/api/media/${mediaId}/file`).set('Range', 'bytes=9999-')).status).toBe(416);
  });
});
