# Rapport final — NeuroVideo

Date : 2026-12-04.

## Scénarios d'acceptation

| # | Scénario | Statut | Preuve |
|---|---|---|---|
| 1 | Inscription, connexion, tableau de bord | ✅ | e2e `auth.spec.ts` (redirection `next` comprise), intégration `auth.test.ts` |
| 2 | Créer une organisation et un projet | ✅ | e2e : création de projet → éditeur ; création d'une seconde organisation par Paramètres › Organisation (devient active, vide) |
| 3 | Connecter OpenRouter et consulter les modèles | ✅ | catalogue réel vérifié dans le navigateur (594 modèles chargés) ; chiffrement de la clé testé (`generations.test.ts`) |
| 4 | Choisir un modèle et demander une génération | ✅ | e2e `studio.spec.ts` (modèle simulé) ; validation des capacités testée |
| 5 | Génération asynchrone avec statut temps réel | ✅ | e2e : la carte passe à `COMPLETED` via Socket.IO ; worker : reprise par `providerJobId` |
| 6 | Média généré dans la bibliothèque | ✅ | e2e : présent dans `/media` puis dans l'éditeur |
| 7 | Ouvrir un projet dans l'éditeur | ✅ | e2e |
| 8 | Importer des médias sur plusieurs pistes | ✅ | e2e : vidéo + titre sur deux pistes |
| 9 | Couper, déplacer, redimensionner, assembler | ✅ | e2e : coupe, trim par le bord du clip et déplacement à la souris ; 17 tests `editor-core` |
| 10 | Undo / Redo | ✅ | e2e |
| 11 | Export MP4 avec FFmpeg | ✅ | e2e en local ; sur Docker, export vérifié par un spec ponctuel (titre → MP4 `COMPLETED` via le worker conteneurisé) ; tests worker avec FFmpeg réel |
| 12 | Historique des générations et des crédits | ✅ | e2e (`/history`, `/credits`) |
| 13 | Deux organisations isolées | ✅ | e2e `isolation.spec.ts` (en-tête usurpé → 404) ; 4 tests d'intégration |
| 14 | L'admin gère utilisateurs et fournisseurs | ✅ | intégration : suspension (sessions révoquées), rôle, clé plateforme chiffrée, désactivation |
| 15 | Démarrage par Docker Compose après `.env` | ✅ | `docker compose up -d --build` : postgres, redis, api, web sains, worker démarré ; `auth.spec` et `isolation.spec` rejoués contre http://localhost:8080 (`studio.spec` exige le simulateur, refusé en production) |

## Tests
- `pnpm lint` : 0 erreur.
- Vitest :
  - `configuration` 7, `shared` 4, `database` 6, `editor-core` 17, `provider-adapters` 12, `storage` 3 ;
  - `api` 31 (intégration, vraie base de test) ;
  - `worker` 13 (FFmpeg réel).
- Playwright : 3 parcours (auth, studio complet, isolation + organisations) contre la pile locale ; auth et isolation également contre Docker.

## Règles de sécurité respectées
- Aucune clé dans le frontend ni dans le dépôt (`.env` ignoré, `.env.example` sans secret, `.dockerignore` exclut `.env*`).
- Clés fournisseurs chiffrées AES-256-GCM (`ENCRYPTION_KEY`), masquées en sortie.
- Jamais de secret ni de jeton dans les journaux. Sans SMTP en production, seul un avertissement est journalisé ; les liens à jeton ne sont affichés qu'en développement (correctif de cette passe).
- Identifiant d'organisation toujours revérifié côté serveur. Noms de fichiers utilisateur jamais utilisés comme chemin.
- Aucune génération simulée en production : la configuration refuse `ENABLE_MOCK_PROVIDER` avec `NODE_ENV=production`.
- Aucun modèle inventé : catalogue issu de l'API OpenRouter.
- Pas de double facturation : clés d'idempotence uniques, finalisation unique.
- TypeScript strict, aucun test supprimé, aucune statistique fictive (tableau de bord issu de la base).

## Limites connues
- **Transitions** : seuls les fondus d'opacité sont rendus (pas encore de `xfade` entre clips).
- **Stripe** : préparé (checkout, webhook signé, factures). Sans clés, l'achat est désactivé et affiché comme tel.
- **i18n** : l'anglais ne couvre que la navigation.
- **Fournisseur simulé et Docker** : la pile Docker tourne en production, donc le fournisseur simulé y est indisponible. La génération y exige une vraie clé OpenRouter, payante.
- **Ports de développement** : `docker-compose.yml` expose 5432, 6379 et 3000 ; à fermer en production (voir DEPLOYMENT).

## Environnement de développement
Le hook GateGuard du poste refuse la première écriture de chaque fichier. Pour le désactiver ou le restreindre : `ECC_GATEGUARD=off` ou `GATEGUARD_EXEMPT_GLOBS`.
