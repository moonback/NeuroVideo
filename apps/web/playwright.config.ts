import { defineConfig, devices } from '@playwright/test';

// Pile complète locale : API + worker (fournisseur IA simulé, jamais de vrai appel payant) + Vite.
// Prérequis : PostgreSQL et Redis démarrés (`docker compose up -d postgres redis`), `.env` configuré,
// `pnpm build` effectué (l'API et le worker tournent depuis dist/).
const root = '../..';
const env = { ENABLE_MOCK_PROVIDER: 'true' };
// E2E_BASE_URL=http://localhost:8080 : cible une pile déjà démarrée (ex. Docker Compose) sans lancer de serveurs.
const external = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: external ?? 'http://localhost:5173',
    locale: 'fr-FR',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: external ? undefined : [
    { command: 'node apps/api/dist/main.js', cwd: root, url: 'http://localhost:3000/api/health', env, reuseExistingServer: true, timeout: 60_000 },
    { command: 'node apps/worker/dist/main.js', cwd: root, env, wait: { stdout: /Worker NeuroVideo démarré/ }, reuseExistingServer: true, timeout: 60_000 },
    { command: 'pnpm run dev', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
  ],
});
