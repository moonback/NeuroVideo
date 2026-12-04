# API

Base : `/api`. Documentation interactive : **`/api/docs`** (Swagger, générée depuis les schémas zod).

## Conventions
- Authentification par cookie de session HttpOnly ; mutations protégées par CSRF (`X-CSRF-Token` = valeur du cookie `nv_csrf`, renvoyée aussi par `/auth/me`).
- Contexte d'organisation : en-tête `X-Organization-Id`, vérifié en base (appartenance + rôle). Organisation inconnue ou étrangère → 404.
- Erreurs : `{ statusCode, message, errors? }` ; validation zod → 400 avec le détail par champ.
- Listes paginées : `?page=&pageSize=` → `{ items, total, page, pageSize }`.
- Opérations facturées : `idempotencyKey` obligatoire (UUID généré côté client).

## Routes

| Domaine | Routes |
|---|---|
| Auth | `POST register`, `login`, `logout`, `forgot-password`, `reset-password`, `verify-email`, `resend-verification`, `change-password` ; `GET/PATCH me` ; `GET sessions`, `DELETE sessions/:id`, `POST sessions/revoke-others` (préfixe `/auth`) |
| Organisations | `GET/POST /organizations`, `GET/PATCH /organizations/current`, membres (`GET`, `PATCH/DELETE :id`), invitations (`GET/POST`, `DELETE :id`, `POST /organizations/invitations/accept`), espaces de travail (`GET/POST`) |
| Projets | `GET/POST /projects`, `GET/PATCH/DELETE /projects/:id`, versions `GET/POST /projects/:projectId/versions`, `POST …/versions/:version/restore` |
| Éditeur | `GET /editor/:projectId`, `PUT /editor/:projectId { revision, project }` |
| Médias | `GET /media`, `POST /media/upload` (multipart), `GET/PATCH/DELETE /media/:id`, `GET /media/:id/file` (Range), `GET /media/:id/thumbnail`, collections `GET/POST /media/collections`, `DELETE /media/collections/:id` |
| IA | `GET /ai/providers`, `PUT/DELETE /ai/providers/:slug/key`, `POST /ai/providers/:slug/test`, `PUT /ai/providers/:slug/defaults`, `GET /ai/models?category=`, `POST /ai/models/refresh`, `POST /ai/generate/{video,image,script}`, `GET /ai/calls` |
| Générations | `GET /generations`, `GET /generations/:id`, `POST /generations/:id/cancel` |
| Storyboards | `GET/POST /storyboards`, `POST /storyboards/from-generation`, `GET/PATCH/DELETE /storyboards/:id`, `POST /storyboards/:id/scenes/:sceneId/{image,video,regenerate}` |
| Rendu | `GET/POST /render`, `GET /render/:id`, `POST /render/:id/cancel` |
| Crédits | `GET /credits`, `GET /credits/transactions`, `GET /credits/invoices`, `POST /credits/checkout`, `POST /credits/webhook` (signature Stripe) |
| Tableau de bord | `GET /dashboard` |
| Notifications | `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all` |
| Administration (rôle global) | `GET /admin/stats`, `users`, `organizations`, `generations`, `providers`, `models`, `costs`, `audit-logs`, `provider-calls`, `config` ; `PATCH users/:id`, `organizations/:id`, `providers/:slug`, `models/:id` ; `POST credits/adjust` ; `PUT config` |
| Santé | `GET /health` |

## Temps réel (Socket.IO, chemin `/socket.io`)
Connexion authentifiée par le cookie de session ; le client rejoint `user:<id>` et `org:<id>` (appartenance vérifiée).
Événements : `generation:created|progress|completed|failed`, `render:progress|completed|failed`, `project:updated`, `media:updated`, `notification:new`.
