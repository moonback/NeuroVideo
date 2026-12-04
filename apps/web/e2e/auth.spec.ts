import { expect, test } from '@playwright/test';
import { PASSWORD, register } from './helpers';

test('inscription puis connexion d’un nouveau navigateur jusqu’à la page demandée', async ({ page, browser }) => {
  const email = await register(page, 'auth');

  // Une route protégée sans session renvoie vers la connexion, en conservant la destination.
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto('/projects');
  await expect(anonPage).toHaveURL(/\/login\?next=%2Fprojects/);

  await anonPage.getByLabel('E-mail').fill(email);
  await anonPage.getByLabel('Mot de passe').fill('mauvais-mot-de-passe-1');
  await anonPage.getByRole('button', { name: 'Se connecter' }).click();
  await expect(anonPage).toHaveURL(/\/login/);

  await anonPage.getByLabel('Mot de passe').fill(PASSWORD);
  await anonPage.getByRole('button', { name: 'Se connecter' }).click();
  await expect(anonPage.getByRole('heading', { name: 'Mes projets' })).toBeVisible();
  await anon.close();
});
