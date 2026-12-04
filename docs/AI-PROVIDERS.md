# Fournisseurs IA

Interface commune `ProviderAdapter` (`packages/provider-adapters`) : `listModels`, `generateText`, `generateImage`, `generateVideo` (soumission), `getVideoStatus`, `downloadResult`, `testKey`.

## OpenRouter
- Catalogues **réels** : `/api/v1/models` (texte), `/api/v1/images/models`, `/api/v1/videos/models`. Aucun modèle n'est inventé : la page Modèles affiche ce que renvoie l'API, avec capacités (texte→vidéo, image→vidéo, durées, ratios, résolutions, audio, seed, prompt négatif) et tarifs.
- Génération vidéo asynchrone : `POST /api/v1/videos`, puis interrogation de `polling_url` jusqu'au statut final, puis téléchargement des `unsigned_urls` (authentifié, origine vérifiée).
- Images : `POST /api/v1/images`. Scripts : chat completions.
- Pas d'annulation côté fournisseur documentée : l'annulation est locale (travail arrêté, crédits libérés).

## Clés
- Clé d'organisation : Paramètres › Fournisseurs IA (OWNER/ADMIN). Chiffrée AES-256-GCM avec `ENCRYPTION_KEY`, affichée masquée, testable, supprimable.
- Clé plateforme : `OPENROUTER_API_KEY` dans l'environnement ou via l'administration ; utilisée si l'organisation n'a pas la sienne et que le fournisseur est activé.
- Aucun appel fournisseur depuis le navigateur ; aucune clé dans les journaux (`ProviderCallLog` ne stocke que l'opération, le modèle, la durée, le statut HTTP et le coût).

## Coûts et crédits
Coût estimé à partir du tarif du modèle et des paramètres (durée, résolution, nombre de sorties), converti avec `CREDITS_PER_USD`, réservé à l'envoi. Coût réel renvoyé par le fournisseur → débit plafonné à la réservation ; échec ou annulation → libération intégrale.

## Fournisseur simulé
`mock/text`, `mock/image`, `mock/video` : actifs seulement si `ENABLE_MOCK_PROVIDER=true` ; cette option est refusée au démarrage avec `NODE_ENV=production`. Ils produisent de vrais fichiers (FFmpeg) pour les tests ; un prompt contenant `[fail]` simule un échec. Ils sont étiquetés « Simulé … (tests) » dans l'interface.

## Ajouter un fournisseur
Implémenter `ProviderAdapter`, l'enregistrer dans `ProviderRegistry`, ajouter la ligne `AIProvider` au seed. Le reste (catalogue, coûts, files, UI) est générique.
