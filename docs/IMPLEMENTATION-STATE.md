# État d'implémentation — NeuroVideo

> Relire ce fichier à chaque reprise, puis vérifier l'état réel du code (un fichier écrit n'est pas une preuve de fonctionnement).

## Décisions d'architecture
- Monorepo pnpm 10 ; TypeScript **5.9.3** épinglé (TS 7 = compilateur Go, risque sur les décorateurs NestJS).
- **Prisma 7.10.1** (dernière stable ; la 8 est en RC) : générateur `prisma-client`, sortie `packages/database/src/generated/prisma` (CJS), driver adapter `@prisma/adapter-pg`, `prisma.config.ts` charge le `.env` racine.
- Prisma vit dans `packages/database` (partagé API + worker) — écart documenté par rapport à `apps/api/src/prisma`.
- Packages compilés en CJS vers `dist/` (`tsc`) ; le web consomme `shared`/`editor-core` via alias vers `src`.
- Sessions : jeton opaque en cookie HttpOnly, seul le HMAC est en base (`Session.tokenHash`) ; CSRF double-submit (`Session.csrfToken` + en-tête `X-CSRF-Token`).
- Crédits : ledger immuable `CreditTransaction` + solde en cache `CreditAccount` mis à jour dans la même transaction, verrou `FOR UPDATE`. Clés : `gen:<id>:reserve`, `gen:<id>:finalize` (débit OU libération, jamais les deux). Débit plafonné à la réservation.
- Génération : `jobId` BullMQ = `generationId` ; `providerJobId` persisté juste après soumission, jamais de re-soumission s'il existe.
- OpenRouter : `/api/v1/models` (texte), `/api/v1/images/models` + `POST /api/v1/images`, `/api/v1/videos/models` + `POST /api/v1/videos` + polling `polling_url` + téléchargement `unsigned_urls` (auth, URL vérifiée sur l'origine). Pas d'annulation fournisseur documentée → annulation locale.
- Fournisseur simulé : uniquement si `ENABLE_MOCK_PROVIDER=true` et `NODE_ENV!=production`.
- Tests d'intégration : base `neurovideo_test` créée/migrée par `prepareTestDatabase` (globalSetup Vitest).

## Terminé (vérifié)
- Racine monorepo, `.env.example`, `docker-compose.yml` (Postgres 17 + Redis 7 démarrés en local).
- `packages/configuration` : validation env (zod), AES-256-GCM, HMAC jetons — 7 tests OK.
- `packages/shared` : enums, capacités, schémas zod — 4 tests OK.
- `packages/database` : schéma complet, migrations `init` + `generation_model_relation`, seed OK, ledger crédits, helpers `resolveProviderApiKey`/`modelRowToInfo`/`recordProviderCall` — 6 tests OK.
- `packages/editor-core` : modèle timeline, commandes undo/redo, plan de rendu FFmpeg, conversion lignes ⇄ projet (`persistence.ts`) — 17 tests OK.
- `packages/provider-adapters` : interface, OpenRouter, mock, anti-SSRF — 12 tests OK. `packages/storage` (local/S3) — 3 tests OK.
- `apps/api` (NestJS 11, CJS) : tous les modules (auth, orgs, projets, éditeur, médias, IA, générations, storyboards, rendu, crédits/Stripe, dashboard, admin, notifications, WS, health, Swagger `/api/docs`). Démarrage vérifié. **31 tests d'intégration OK** (`apps/api/test`, supertest + vraie base de test + Redis db 15).
- `apps/worker` : processeurs générations (reprise par `providerJobId`, finalisation idempotente), rendu FFmpeg (progression, annulation, nettoyage), médias (ffprobe + miniature JPEG). **13 tests OK** avec FFmpeg réel.

- `apps/web` : 13 pages + éditeur multipiste (`src/editor`), typecheck et build Vite OK, parcours vérifiés au navigateur.
- Docker : `infrastructure/docker/{api,worker,web}.Dockerfile`, nginx, `docker compose up -d --build` vérifié (tous services sains).
- ESLint (`eslint.config.mjs`) : 0 erreur. Playwright : 3 parcours e2e OK (local et Docker).
- Docs : README, ARCHITECTURE, ROADMAP, DATABASE, API, EDITOR, AI-PROVIDERS, DEPLOYMENT, FINAL-REPORT.

## Reste à faire
- Voir `docs/ROADMAP.md` (xfade, Stripe en production, i18n complète, S3 signé…).

## Commandes validées
- `pnpm lint` ; `pnpm test` ; `pnpm test:e2e` (ou `E2E_BASE_URL=http://localhost:8080` contre Docker) ; `docker compose up -d --build`
- `pnpm install` ; `docker compose up -d postgres redis`
- `cd packages/database && npx prisma migrate dev` / `npx prisma db seed` / `npx vitest run`
- `cd apps/api && npx tsc -p tsconfig.json --noEmit && npx vitest run` (SWC en `es6` dans vitest, sinon « Vitest cannot be imported in a CommonJS module »)
- `cd apps/worker && npx vitest run`

## Points d'attention
- Les dossiers `src/auth` et fichiers de config déclenchent le hook GateGuard (refus au premier écrit) : répondre aux faits demandés puis réécrire.
- Miniatures toujours en JPEG (`/api/media/:id/thumbnail` sert `image/jpeg`).
- `/api/media/:id/file` n'utilise pas l'en-tête d'organisation (balises `<video>`) : appartenance vérifiée via l'organisation du média.

## Erreurs connues
- Aucune ouverte. Corrigés lors de la passe finale : `GuestOnly` ignorait `?next=` ; e-mails avec liens à jeton journalisés en production sans SMTP ; healthcheck web (`localhost` → `::1` dans alpine).
