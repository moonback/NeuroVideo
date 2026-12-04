# Feuille de route

## Livré (v1)
Authentification complète, organisations / rôles / invitations / espaces, projets et versions, bibliothèque média, catalogue OpenRouter réel, génération vidéo / image / script asynchrone avec temps réel, storyboards, éditeur multipiste avec undo/redo et export FFmpeg, ledger de crédits idempotent, Stripe préparé, administration, Docker Compose, tests unitaires, d'intégration et e2e.

## Prochaines étapes
1. **Transitions croisées** entre clips adjacents (`xfade` : volets, glissements) ; aujourd'hui les transitions sont des fondus d'opacité, identiques en prévisualisation et à l'export.
2. **Fournisseurs supplémentaires** (accès direct Runway, Luma, fal…) via `ProviderAdapter`.
3. **Stripe en production** : abonnements récurrents (le modèle `Subscription` existe), portail client.
4. **Stockage S3 + URLs signées** pour servir les médias sans passer par l'API.
5. **Rendu distribué** : découpage par segments et parallélisation sur plusieurs workers.
6. **Collaboration temps réel** sur la timeline (verrous par clip ou CRDT), aujourd'hui protégée par révision optimiste.
7. **Traductions complètes** : l'anglais couvre la navigation ; étendre aux pages.
8. **Observabilité** : métriques Prometheus (files, durées de rendu, coûts fournisseurs), traces OpenTelemetry.
