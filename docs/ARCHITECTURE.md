# Architecture

NeuroVideo est un SaaS multi-organisations de création vidéo assistée par IA. Monorepo pnpm, TypeScript strict partout.

```
apps/
  api/      NestJS 11 — REST /api, Swagger /api/docs, Socket.IO, gardes auth / CSRF / organisation
  worker/   BullMQ — générations IA, rendu FFmpeg, analyse des médias (ffprobe + miniatures)
  web/      React 19 + Vite + Tailwind 4 + Radix — 13 pages et éditeur multipiste
packages/
  configuration/      validation de l'environnement (zod), AES-256-GCM, HMAC des jetons
  database/           schéma Prisma 7, migrations, seed, ledger de crédits (partagé API + worker)
  shared/             enums, schémas zod d'entrée, capacités des modèles, événements WebSocket
  editor-core/        modèle de timeline, commandes undo/redo, plan de rendu FFmpeg
  provider-adapters/  interface fournisseur IA, adaptateur OpenRouter, fournisseur simulé, anti-SSRF
  storage/            stockage local ou S3, clés générées côté serveur
infrastructure/       Dockerfiles, configuration nginx
```

## Flux principaux

```
Navigateur ──HTTP /api──► API (NestJS) ──► PostgreSQL (Prisma)
    ▲                         │
    │ Socket.IO               └──► Redis / BullMQ ──► Worker ──► OpenRouter / FFmpeg
    └──── salles org:<id>, user:<id> ◄── émetteur Socket.IO via Redis ◄──┘
```

1. **Génération IA** : `POST /api/ai/generate/video` valide l'entrée et les capacités du modèle, **réserve** les crédits (clé `gen:<id>:reserve`), crée la `Generation` et met un travail BullMQ dont l'identifiant est celui de la génération (pas de doublon). Le worker soumet au fournisseur, persiste aussitôt `providerJobId` (jamais de re-soumission lors d'une reprise), interroge l'état, télécharge le résultat dans le stockage, crée le `MediaAsset` puis **finalise** (`gen:<id>:finalize` : débit au coût réel plafonné à la réservation *ou* libération, jamais les deux). Chaque étape émet un événement WebSocket.
2. **Montage** : l'éditeur charge `GET /api/editor/:projectId` (pistes, clips, révision), applique localement des commandes réversibles et enregistre par `PUT` avec la révision connue (409 en cas de conflit).
3. **Export** : `POST /api/render` fige la révision et réserve le coût ; le worker exécute le plan FFmpeg (`editor-core`) en H.264/AAC, avec progression, annulation et nettoyage.

## Sécurité
- Session : jeton opaque en cookie HttpOnly `nv_session` (seul son HMAC est stocké), CSRF double-submit (`nv_csrf` + en-tête `X-CSRF-Token`) sur toutes les mutations ; cookies `Secure` dès que l'URL publique est en https.
- Organisation : l'en-tête `X-Organization-Id` n'est **jamais** cru seul ; le garde vérifie l'appartenance en base et le rôle minimal (VIEWER < EDITOR < ADMIN < OWNER). Chaque requête Prisma filtre par `organizationId`. Une organisation étrangère répond 404.
- Clés fournisseurs : chiffrées AES-256-GCM avec `ENCRYPTION_KEY` (environnement), jamais renvoyées (masque `sk-…abcd`), jamais journalisées, jamais côté frontend.
- Fichiers : type détecté par signature binaire, nom de stockage généré (UUID) ; le nom d'origine n'est qu'affiché. Téléchargements distants filtrés contre le SSRF.
- Fournisseur simulé : la configuration refuse de démarrer si `ENABLE_MOCK_PROVIDER=true` avec `NODE_ENV=production`.

## Frontend
- TanStack Query pour l'état serveur, Zustand pour la session et l'éditeur, invalidations déclenchées par Socket.IO (`useRealtime`).
- Pages chargées à la demande ; gardes `RequireAuth` (redirection `/login?next=`) et `GuestOnly` (respecte `next`).
- L'éditeur ne re-rend pas toute la timeline : la prévisualisation d'un glisser vit dans un store dédié et la tête de lecture est positionnée impérativement.

Voir aussi : [DATABASE](DATABASE.md), [API](API.md), [EDITOR](EDITOR.md), [AI-PROVIDERS](AI-PROVIDERS.md), [DEPLOYMENT](DEPLOYMENT.md).
