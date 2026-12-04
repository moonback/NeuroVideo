# Éditeur vidéo

Code : `packages/editor-core` (logique pure, testée) et `apps/web/src/editor` (interface).

## Modèle
`EditorProject` → `Track[]` (VIDEO, AUDIO, TEXT, IMAGE, OVERLAY ; nom, muet, masqué, verrouillé) → `Clip[]` (`start`, `duration`, `trimStart`, `mediaId` ou texte, vitesse, volume, fondus, opacité, transitions entrée/sortie (fondu, fondu enchaîné — rendues comme fondus d'opacité), rotation, échelle, position, recadrage, filtres). Les temps sont en secondes ; l'affichage utilise un timecode `HH:MM:SS:FF` selon les FPS du projet.

## Commandes (undo/redo)
Toute modification passe par `EditorEngine.dispatch(command)` : `AddClip`, `RemoveClip`, `move`, `trim`, `patch`, `SplitClip`, `DuplicateClip`, `AddTrack`, `RemoveTrack`, `UpdateTrack`, `Batch`. Chaque commande valide (chevauchement, compatibilité piste/média, piste verrouillée) et stocke de quoi s'annuler. L'historique est borné ; le menu « Historique » liste les libellés.

## Interface
- **Timeline** : règle (clic/glisser pour positionner), tête de lecture, zoom (Ctrl+molette ou curseur), aimantation sur bords de clips et tête de lecture, déplacement entre pistes compatibles, redimensionnement par les bords (trim), multi-sélection (Maj/Ctrl), glisser-déposer depuis la bibliothèque.
- **Performance** : pendant un glisser, seul un store de prévisualisation change ; seuls les clips concernés se re-rendent ; la tête de lecture est déplacée impérativement (pas de re-rendu par image) ; la prévisualisation ne se re-rend que si l'ensemble des clips actifs change.
- **Prévisualisation** : composition DOM (vidéo, audio, image, texte) avec filtres CSS, recadrage, transformations, fondus.
- **Propriétés** : chaque champ valide au relâchement → une seule entrée d'historique.
- **Texte** : titres, sous-titres, import SRT/VTT en clips de sous-titres.
- **Transport** : lecture/pause (Espace), stop, image par image (←/→), ±1 s (Maj+←/→), début/fin (Origine/Fin).
- **Raccourcis** : Ctrl+Z / Ctrl+Y, Ctrl+D dupliquer, S couper, Suppr supprimer, Ctrl+S enregistrer, Échap désélectionner.

## Enregistrement et versions
Sauvegarde automatique 1,2 s après la dernière modification (`PUT /editor/:id` avec révision). Un conflit (autre onglet) affiche un bandeau et bloque l'écrasement. Les versions nommées figent la timeline et peuvent être restaurées.

## Export
Le dialogue d'export enregistre d'abord, puis `POST /render`. Le worker traduit le projet en graphe `filter_complex` FFmpeg (découpes, vitesse, volume, fondus, opacité, transformations, textes via `drawtext`, mixage audio) et produit un MP4 H.264/AAC en 720p, 1080p ou 4K. Progression en temps réel, annulation possible, crédits remboursés en cas d'échec.
