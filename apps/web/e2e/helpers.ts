import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'Studio-e2e-2026';

export function uniqueEmail(prefix: string) {
  return `${prefix}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.test`;
}

/** Inscription par l'interface ; l'utilisateur arrive sur le tableau de bord de sa propre organisation. */
export async function register(page: Page, prefix = 'e2e') {
  const email = uniqueEmail(prefix);
  await page.goto('/register');
  await page.getByLabel('Nom', { exact: true }).fill(`Test ${prefix}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await expect(page.getByRole('heading', { name: 'Votre studio', exact: true })).toBeVisible();
  return email;
}

export async function createProject(page: Page, name: string) {
  await page.goto('/projects/new');
  await page.getByLabel('Nom du projet').fill(name);
  await page.getByRole('button', { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page.getByTestId('editor')).toBeVisible();
  return page.url().split('/editor/')[1];
}

/** Session courante telle que l'API la voit (organisations et jeton CSRF). */
export async function me(page: Page) {
  const res = await page.request.get('/api/auth/me');
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { csrfToken: string; organizations: { id: string; name: string }[] };
}
