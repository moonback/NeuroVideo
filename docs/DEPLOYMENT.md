# Déploiement

## Docker Compose (recommandé)
```powershell
Copy-Item .env.example .env
```
Renseigner au minimum `JWT_SECRET`, `COOKIE_SECRET`, `ENCRYPTION_KEY` (32 octets en base64 : `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) ; optionnellement `OPENROUTER_API_KEY`, `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD`, Stripe, SMTP.
```powershell
docker compose up -d --build
```
- Application : http://localhost:8080 (nginx sert le frontend et relaie `/api` et `/socket.io` : même origine, donc cookies et CSRF sans CORS).
- API directe et Swagger : http://localhost:3000/api/docs
- Au démarrage, l'API applique les migrations (`prisma migrate deploy`) puis le seed idempotent.
- Le worker embarque FFmpeg et la police DejaVu. Le volume `storage` est partagé entre l'API et le worker.

Les variables `DATABASE_URL`, `REDIS_URL`, `STORAGE_PATH`, `NODE_ENV=production` et `FRONTEND_URL` sont imposées par `docker-compose.yml`. Pour une URL publique différente : `PUBLIC_URL=https://studio.example.com` (les cookies passent alors en `Secure`).

## Production
- Placer un reverse proxy TLS devant le service `web`, définir `PUBLIC_URL` en https.
- Fermer les ports 5432, 6379 et 3000 (exposés pour le développement).
- Stockage S3 : `STORAGE_DRIVER=s3` et variables `S3_*`.
- Stripe : `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`, webhook vers `/api/credits/webhook`. Sans ces clés, l'achat est désactivé (affiché comme tel), le reste fonctionne.
- E-mails : `SMTP_URL`. Sans SMTP, les e-mails (et leurs liens à jeton) ne sont affichés dans les journaux qu'avec `NODE_ENV=development` ; en production, seul un avertissement sans lien est journalisé.
- Le worker peut être répliqué ; les travaux sont idempotents (identifiant BullMQ = identifiant métier).

## Développement local
```powershell
pnpm install
docker compose up -d postgres redis
pnpm --filter @neurovideo/database exec prisma migrate dev
pnpm build
```
Puis, dans trois terminaux : `node apps/api/dist/main.js`, `node apps/worker/dist/main.js`, `pnpm --filter @neurovideo/web run dev` (http://localhost:5173, proxy vers l'API).

## Vérifications
```powershell
pnpm lint
pnpm -r run test
pnpm --filter @neurovideo/web run test:e2e
```
Les tests e2e démarrent l'API, le worker (fournisseur simulé) et Vite ; un serveur déjà présent sur :3000 est réutilisé, donc arrêter d'abord `api` et `worker` Docker (`docker compose stop api worker web`). Pour cibler la pile Docker elle-même : `$env:E2E_BASE_URL='http://localhost:8080'` (seuls `auth` et `isolation` s'y appliquent : le simulateur est refusé en production).
