import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, createTestApp, tokenFromMail, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => ctx?.close());

describe('Authentification', () => {
  it('inscrit un utilisateur avec organisation, cookies sécurisés et crédits de bienvenue', async () => {
    const c = new ApiClient(ctx.app);
    const res = await c.register('alice@example.com', 'Alice');
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const session = cookies.find((h) => h.startsWith('nv_session='))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    expect(cookies.some((h) => h.startsWith('nv_csrf='))).toBe(true);
    expect(res.body.user).toMatchObject({ email: 'alice@example.com', emailVerified: false });
    expect(res.body.user.passwordHash).toBeUndefined();

    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { email: 'alice@example.com' } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    const credits = await c.get('/api/credits');
    expect(credits.body.balance).toBe(500);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });

  it('refuse un e-mail déjà utilisé et un mot de passe faible', async () => {
    const c = new ApiClient(ctx.app);
    expect((await c.agent.post('/api/auth/register').send({ email: 'alice@example.com', name: 'Bis', password: 'MotDePasse123' })).status).toBe(409);
    expect((await c.agent.post('/api/auth/register').send({ email: 'weak@example.com', name: 'Weak', password: 'abc' })).status).toBe(400);
  });

  it('refuse des identifiants invalides sans révéler si le compte existe', async () => {
    const c = new ApiClient(ctx.app);
    const wrong = await c.login('alice@example.com', 'MauvaisMotDePasse1');
    const unknown = await c.login('personne@example.com', 'MauvaisMotDePasse1');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('exige le jeton CSRF sur les requêtes mutantes', async () => {
    const c = new ApiClient(ctx.app);
    await c.login('alice@example.com');
    const noCsrf = await c.agent.post('/api/projects').set('x-organization-id', c.orgId).send({ name: 'Projet' });
    expect(noCsrf.status).toBe(403);
    const badCsrf = await c.agent.post('/api/projects').set({ 'x-organization-id': c.orgId, 'x-csrf-token': 'faux' }).send({ name: 'Projet' });
    expect(badCsrf.status).toBe(403);
    expect((await c.post('/api/projects', { name: 'Projet' })).status).toBe(201);
  });

  it('vérifie l’adresse e-mail avec un jeton à usage unique', async () => {
    const c = new ApiClient(ctx.app);
    await c.register('bob@example.com', 'Bob');
    const mail = ctx.mail.outbox.filter((m) => m.to === 'bob@example.com').at(-1)!;
    const token = tokenFromMail(mail.text);
    expect((await c.agent.post('/api/auth/verify-email').send({ token })).status).toBe(200);
    expect((await c.get('/api/auth/me')).body.user.emailVerified).toBe(true);
    expect((await c.agent.post('/api/auth/verify-email').send({ token })).status).toBe(400);
  });

  it('réinitialise le mot de passe et révoque les sessions existantes', async () => {
    const c = new ApiClient(ctx.app);
    await c.register('carol@example.com', 'Carol');
    expect((await c.agent.post('/api/auth/forgot-password').send({ email: 'carol@example.com' })).status).toBe(200);
    expect((await c.agent.post('/api/auth/forgot-password').send({ email: 'inconnu@example.com' })).status).toBe(200);
    const token = tokenFromMail(ctx.mail.outbox.filter((m) => m.to === 'carol@example.com').at(-1)!.text);
    const reset = await new ApiClient(ctx.app).agent.post('/api/auth/reset-password').send({ token, password: 'NouveauMotDePasse9' });
    expect(reset.status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    expect((await new ApiClient(ctx.app).login('carol@example.com', 'NouveauMotDePasse9')).status).toBe(200);
    expect((await new ApiClient(ctx.app).login('carol@example.com')).status).toBe(401);
  });

  it('liste et révoque les sessions, puis déconnecte', async () => {
    const a = new ApiClient(ctx.app);
    const b = new ApiClient(ctx.app);
    await a.login('alice@example.com');
    await b.login('alice@example.com');
    const sessions = await a.get('/api/auth/sessions');
    expect(sessions.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect((await a.post('/api/auth/sessions/revoke-others')).body.revoked).toBeGreaterThanOrEqual(1);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await a.post('/api/auth/logout')).status).toBe(200);
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });

  it('change le mot de passe en vérifiant l’ancien', async () => {
    const c = new ApiClient(ctx.app);
    await c.register('dan@example.com', 'Dan');
    expect((await c.post('/api/auth/change-password', { currentPassword: 'Faux12345678', newPassword: 'AutreMotDePasse7' })).status).toBe(400);
    expect((await c.post('/api/auth/change-password', { currentPassword: 'MotDePasse123', newPassword: 'AutreMotDePasse7' })).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });

  it('réserve l’administration aux administrateurs', async () => {
    const c = new ApiClient(ctx.app);
    await c.login('alice@example.com');
    expect((await c.get('/api/admin/stats')).status).toBe(403);
    await ctx.prisma.user.update({ where: { email: 'alice@example.com' }, data: { role: 'SUPER_ADMIN' } });
    expect((await c.get('/api/admin/stats')).status).toBe(200);
    const adjust = await c.post('/api/admin/credits/adjust', { organizationId: c.orgId, amount: 100, type: 'BONUS', reason: 'Geste commercial' });
    expect(adjust.status).toBe(201);
    expect(adjust.body.balance).toBe(600);
  });

  it('permet au super-administrateur de gérer utilisateurs et fournisseurs', async () => {
    const admin = new ApiClient(ctx.app);
    await admin.register('root@example.com');
    await ctx.prisma.user.update({ where: { email: 'root@example.com' }, data: { role: 'SUPER_ADMIN' } });
    const target = new ApiClient(ctx.app);
    await target.register('cible@example.com');

    // Suspension : les sessions de la cible sont révoquées et la connexion refusée.
    expect((await admin.patch(`/api/admin/users/${target.userId}`, { suspended: true })).status).toBe(200);
    expect((await target.get('/api/auth/me')).status).toBe(401);
    expect((await target.login('cible@example.com')).status).toBe(403);
    expect((await admin.patch(`/api/admin/users/${target.userId}`, { suspended: false, role: 'ADMIN' })).body).toMatchObject({ role: 'ADMIN', suspended: false });
    expect((await admin.patch(`/api/admin/users/${admin.userId}`, { suspended: true })).status).toBe(403);

    // Fournisseur : désactivation et clé plateforme chiffrée, jamais renvoyée en clair.
    const key = 'sk-or-v1-plateforme-test-1234';
    expect((await admin.patch('/api/admin/providers/openrouter', { enabled: false, apiKey: key })).status).toBe(200);
    const providers = await admin.get('/api/admin/providers');
    const openrouter = providers.body.find((p: { slug: string }) => p.slug === 'openrouter');
    expect(openrouter).toMatchObject({ enabled: false, platformKey: '••••1234' });
    expect(JSON.stringify(providers.body)).not.toContain(key);
    const row = await ctx.prisma.aIProvider.findUniqueOrThrow({ where: { slug: 'openrouter' } });
    expect(row.encryptedApiKey).not.toContain(key);
    await admin.patch('/api/admin/providers/openrouter', { enabled: true });
  });
});
