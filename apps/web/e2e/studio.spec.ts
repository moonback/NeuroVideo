import { expect, test, type Page } from '@playwright/test';
import { createProject, register } from './helpers';

const clips = (page: Page) => page.getByTestId('timeline').getByRole('button', { name: /^Clip / });

test.describe.configure({ mode: 'serial' });

test('génération simulée asynchrone, montage, annuler/rétablir et export MP4', async ({ page }) => {
  await register(page, 'studio');
  const projectId = await createProject(page, 'Projet e2e');
  expect(projectId).toBeTruthy();

  // --- Génération : modèle simulé, statut temps réel, média enregistré dans la bibliothèque.
  await page.goto('/generate');
  await page.getByLabel('Modèle').selectOption({ label: 'Simulé : vidéo (tests) — mock' });
  await page.getByLabel('Prompt').fill('Un lever de soleil sur la mer, plan large');
  await page.getByLabel('Projet', { exact: true }).selectOption({ label: 'Projet e2e' });
  await page.getByRole('button', { name: 'Générer' }).click();
  const card = page.getByTestId('generation-card').first();
  await expect(card).toHaveAttribute('data-status', 'COMPLETED', { timeout: 90_000 });

  await page.goto('/media');
  await expect(page.getByText(/Un lever de soleil/).first()).toBeVisible();

  // --- Éditeur : média généré + titre sur deux pistes distinctes.
  await page.goto(`/editor/${projectId}`);
  const item = page.getByTestId('editor-media-item').first();
  await expect(item).toBeVisible();
  await item.dblclick();
  await page.getByRole('tab', { name: 'Texte' }).click();
  await page.getByLabel('Texte à insérer').fill('Titre e2e');
  await page.getByRole('button', { name: 'Titre', exact: true }).click();
  await expect(clips(page)).toHaveCount(2);

  // --- Couper : la tête de lecture à 1 s scinde le clip sélectionné.
  await page.getByRole('button', { name: 'Clip Titre e2e' }).click();
  await page.getByRole('button', { name: "Avancer d'une seconde" }).click();
  await page.getByRole('button', { name: 'Couper à la tête de lecture' }).click();
  await expect(clips(page)).toHaveCount(3);

  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(clips(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Rétablir', exact: true }).click();
  await expect(clips(page)).toHaveCount(3);

  // --- Redimensionner (trim par le bord droit) puis déplacer à la souris.
  const title = page.getByRole('button', { name: 'Clip Titre e2e' }).last();
  const before = (await title.boundingBox())!;
  await page.mouse.move(before.x + before.width - 3, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 40, before.y + before.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await title.boundingBox())!.width).toBeLessThan(before.width - 20);

  const video = page.getByRole('button', { name: /^Clip (?!Titre)/ }).first();
  const v0 = (await video.boundingBox())!;
  await page.mouse.move(v0.x + v0.width / 2, v0.y + v0.height / 2);
  await page.mouse.down();
  await page.mouse.move(v0.x + v0.width / 2 + 120, v0.y + v0.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await video.boundingBox())!.x).toBeGreaterThan(v0.x + 60);
  await expect(clips(page)).toHaveCount(3);

  await expect(page.getByTestId('save-state')).toHaveText('Enregistré', { timeout: 15_000 });

  // La timeline sauvegardée survit au rechargement.
  await page.reload();
  await expect(clips(page)).toHaveCount(3);

  // --- Export FFmpeg réel par le worker.
  await page.getByRole('button', { name: 'Exporter', exact: true }).click();
  await page.getByRole('button', { name: "Lancer l'export" }).click();
  await expect(page.getByTestId('render-job').first()).toHaveAttribute('data-status', 'COMPLETED', { timeout: 120_000 });
  await expect(page.getByRole('link', { name: 'Télécharger le MP4' }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  // --- Historique et crédits reflètent la génération et l'export.
  await page.goto('/history');
  await expect(page.getByText(/Un lever de soleil/).first()).toBeVisible();
  await page.goto('/credits');
  await expect(page.getByRole('cell', { name: /Réservation|Débit|Génération/ }).first()).toBeVisible();
});
