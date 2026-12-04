import { expect, test } from '@playwright/test';
import { createProject, me, register } from './helpers';

test('deux organisations sont isolées, quel que soit l’identifiant envoyé par le client', async ({ browser }) => {
  const a = await browser.newContext();
  const pageA = await a.newPage();
  await register(pageA, 'orga');
  const projectId = await createProject(pageA, 'Projet confidentiel A');
  const orgA = (await me(pageA)).organizations[0].id;

  const b = await browser.newContext();
  const pageB = await b.newPage();
  await register(pageB, 'orgb');
  const orgB = (await me(pageB)).organizations[0].id;
  expect(orgB).not.toBe(orgA);

  // B ne voit pas le projet de A dans sa propre organisation…
  await pageB.goto('/projects');
  await expect(pageB.getByText('Projet confidentiel A')).toHaveCount(0);
  const own = await pageB.request.get(`/api/projects/${projectId}`, { headers: { 'x-organization-id': orgB } });
  expect(own.status()).toBe(404);

  // …et ne peut pas s'en emparer en usurpant l'en-tête d'organisation de A.
  const spoof = await pageB.request.get(`/api/projects/${projectId}`, { headers: { 'x-organization-id': orgA } });
  // Le garde répond 404 « Organisation introuvable » : l'existence de l'organisation n'est pas révélée.
  expect(spoof.status()).toBe(404);
  expect((await spoof.json()).message).toMatch(/Organisation introuvable/);
  const spoofEditor = await pageB.request.get(`/api/editor/${projectId}`, { headers: { 'x-organization-id': orgA } });
  expect(spoofEditor.ok()).toBeFalsy();

  // Sans session du tout : 401.
  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const res = await anon.request.get(`/api/projects/${projectId}`);
  expect(res.status()).toBe(401);

  // A crée une seconde organisation : elle devient active et reste vide.
  await pageA.goto('/settings?tab=organization');
  await pageA.getByLabel('Nom de la nouvelle organisation').fill('Studio secondaire');
  await pageA.getByRole('button', { name: 'Créer', exact: true }).click();
  await expect(pageA.getByRole('button', { name: "Changer d'espace de travail" })).toContainText('Studio secondaire');
  expect((await me(pageA)).organizations).toHaveLength(2);
  await pageA.goto('/projects');
  await expect(pageA.getByText('Projet confidentiel A')).toHaveCount(0);

  await Promise.all([a.close(), b.close(), anon.close()]);
});
