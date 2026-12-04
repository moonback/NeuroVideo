# Base de données

PostgreSQL 17, Prisma 7 (`packages/database/prisma/schema.prisma`, client généré dans `packages/database/src/generated/prisma`, adaptateur `@prisma/adapter-pg`).

## Modèles

| Domaine | Modèles |
|---|---|
| Identité | `User` (rôle global USER / ADMIN / SUPER_ADMIN, suspension), `Session` (HMAC du jeton, CSRF, IP, agent), `AuthToken` (vérification e-mail, réinitialisation — haché, usage unique) |
| Organisations | `Organization`, `OrganizationMember` (OWNER / ADMIN / EDITOR / VIEWER), `Invitation`, `Workspace` |
| Projets | `Project`, `ProjectVersion` (instantanés de timeline), `EditorState` (révision optimiste), `Track`, `Clip` |
| Médias | `MediaAsset` (clé de stockage générée, type détecté, statut d'analyse, métadonnées ffprobe), `MediaCollection`, `MediaCollectionItem` |
| IA | `AIProvider`, `AIModel` (catalogue synchronisé, capacités, tarifs), `AIConfiguration` (clé chiffrée par organisation, modèles par défaut), `ProviderCallLog` (durée, statut HTTP, coût, sans secret) |
| Générations | `Generation` (idempotencyKey, providerJobId, statut, coûts estimé/réel), `GenerationAsset`, `GenerationUsage`, `Storyboard` |
| Crédits | `CreditAccount` (solde et réservé, en cache), `CreditTransaction` (ledger immuable, clé d'idempotence unique), `Subscription`, `Invoice` |
| Rendu | `RenderJob` (révision figée, résolution, progression, sortie) |
| Plateforme | `Notification`, `AuditLog`, `SystemConfig` |

## Invariants
- Toute ressource métier porte `organizationId` ; les requêtes filtrent toujours dessus.
- Ledger : chaque mouvement est une ligne `CreditTransaction` (`PURCHASE`, `RESERVATION`, `RESERVATION_RELEASE`, `CONSUMPTION`, `REFUND`, `BONUS`, `ADJUSTMENT`) avec une clé d'idempotence **unique** ; le solde `CreditAccount` est mis à jour dans la même transaction sous verrou `FOR UPDATE`. Un double envoi de finalisation est sans effet.
- `Generation.idempotencyKey` unique par organisation : un double clic ne crée qu'une génération.
- `EditorState.revision` s'incrémente à chaque enregistrement ; un `PUT` avec une révision périmée est refusé (409).

## Commandes
```powershell
cd packages/database; npx prisma migrate dev      # développement
npx prisma migrate deploy                          # production (fait par l'entrypoint Docker de l'API)
npx prisma db seed                                 # idempotent : fournisseurs, packs, config, super-admin optionnel
```
Les tests d'intégration utilisent une base `neurovideo_test` créée et migrée automatiquement.
