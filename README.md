# NeuroVideo

Studio SaaS de création vidéo assistée par IA. Il couvre :
- la génération vidéo, image et script via les modèles réels d'OpenRouter ;
- une bibliothèque média et des storyboards ;
- un éditeur multipiste professionnel avec export MP4 par FFmpeg ;
- le multi-organisations, les crédits et l'administration.

**Stack** : React 19, TypeScript, Vite, Tailwind 4, Radix, Zustand, TanStack Query, React Router, React Hook Form, Zod · NestJS 11, Prisma 7, PostgreSQL 17, Redis 7, BullMQ, Socket.IO · FFmpeg · Docker Compose.

## Démarrage rapide (Docker)

Copier le fichier d'environnement, puis renseigner `JWT_SECRET`, `COOKIE_SECRET` et `ENCRYPTION_KEY` :

```powershell
Copy-Item .env.example .env
```

Démarrer la pile :

```powershell
docker compose up -d --build
```

Ouvrir http://localhost:8080 et créer un compte. Pour charger les modèles, connecter une clé OpenRouter dans **Paramètres › Fournisseurs IA**, ou la mettre dans `OPENROUTER_API_KEY` du `.env`. Swagger : http://localhost:3000/api/docs.

Pour obtenir un compte super-administrateur dès le premier démarrage, renseigner `SUPERADMIN_EMAIL` et `SUPERADMIN_PASSWORD` dans `.env`.

## Développement

```powershell
pnpm install
```

```powershell
pnpm infra:up
```

```powershell
pnpm db:migrate
```

```powershell
pnpm build
```

Puis lancer chaque processus dans son propre terminal (le worker exige FFmpeg dans le PATH) :

```powershell
node apps/api/dist/main.js
```

```powershell
node apps/worker/dist/main.js
```

```powershell
pnpm --filter @neurovideo/web run dev
```

L'application s'ouvre sur http://localhost:5173.

## Qualité

```powershell
pnpm lint
```

```powershell
pnpm test
```

```powershell
pnpm test:e2e
```

Les tests e2e utilisent le fournisseur IA simulé (`ENABLE_MOCK_PROVIDER=true`, refusé en production) : aucun appel payant n'est fait. Arrêter au préalable l'API et le worker Docker s'ils tournent (`docker compose stop api worker web`).

## Documentation
[Architecture](docs/ARCHITECTURE.md) · [Base de données](docs/DATABASE.md) · [API](docs/API.md) · [Éditeur](docs/EDITOR.md) · [Fournisseurs IA](docs/AI-PROVIDERS.md) · [Déploiement](docs/DEPLOYMENT.md) · [Feuille de route](docs/ROADMAP.md) · [Rapport final](docs/FINAL-REPORT.md) · [État d'implémentation](docs/IMPLEMENTATION-STATE.md)
