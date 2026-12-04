// Commandes réversibles : chaque commande sait s'appliquer et s'annuler sur un projet immuable.
import * as ops from './operations';
import type { Clip, EditorProject, Track } from './types';

export interface EditorCommand {
  readonly label: string;
  execute(project: EditorProject): EditorProject;
  undo(project: EditorProject): EditorProject;
}

export class AddClipCommand implements EditorCommand {
  readonly label = 'Ajouter un clip';
  constructor(
    private readonly trackId: string,
    private readonly clip: Clip,
  ) {}
  execute(p: EditorProject) {
    return ops.addClip(p, this.trackId, this.clip);
  }
  undo(p: EditorProject) {
    return ops.removeClip(p, this.clip.id);
  }
}

export class RemoveClipCommand implements EditorCommand {
  readonly label = 'Supprimer un clip';
  private removed?: { trackId: string; clip: Clip };
  constructor(private readonly clipId: string) {}
  execute(p: EditorProject) {
    const { track, clip } = ops.findClip(p, this.clipId);
    this.removed = { trackId: track.id, clip };
    return ops.removeClip(p, this.clipId);
  }
  undo(p: EditorProject) {
    if (!this.removed) return p;
    return ops.addClip(p, this.removed.trackId, this.removed.clip);
  }
}

/** Mise à jour générique (déplacement, trim, propriétés, volume, vitesse…) avec retour exact à l'état précédent. */
export class UpdateClipCommand implements EditorCommand {
  private before?: { trackId: string; clip: Clip };
  constructor(
    private readonly clipId: string,
    private readonly apply: (p: EditorProject) => EditorProject,
    readonly label = 'Modifier un clip',
  ) {}
  execute(p: EditorProject) {
    const { track, clip } = ops.findClip(p, this.clipId);
    this.before = { trackId: track.id, clip };
    return this.apply(p);
  }
  undo(p: EditorProject) {
    if (!this.before) return p;
    // On retire la version actuelle puis on restaure l'ancienne sur sa piste d'origine
    // (les verrous sont ignorés : l'annulation doit toujours réussir).
    const stripped = {
      ...p,
      tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== this.clipId) })),
    };
    const before = this.before;
    return {
      ...stripped,
      tracks: stripped.tracks.map((t) =>
        t.id === before.trackId ? { ...t, clips: [...t.clips, before.clip].sort((a, b) => a.start - b.start) } : t,
      ),
    };
  }
}

export const moveClipCommand = (clipId: string, start: number, trackId?: string) =>
  new UpdateClipCommand(clipId, (p) => ops.moveClip(p, clipId, start, trackId), 'Déplacer un clip');

export const trimClipCommand = (clipId: string, edge: 'start' | 'end', time: number, mediaDuration?: number | null) =>
  new UpdateClipCommand(clipId, (p) => ops.trimClip(p, clipId, edge, time, mediaDuration), 'Rogner un clip');

export const patchClipCommand = (clipId: string, patch: ops.ClipPatch, label = 'Modifier un clip') =>
  new UpdateClipCommand(clipId, (p) => ops.updateClip(p, clipId, patch), label);

export class SplitClipCommand implements EditorCommand {
  readonly label = 'Couper un clip';
  private original?: { trackId: string; clip: Clip };
  readonly rightId: string;
  constructor(
    private readonly clipId: string,
    private readonly time: number,
    rightId?: string,
  ) {
    this.rightId = rightId ?? ops.createId('clip');
  }
  execute(p: EditorProject) {
    const { track, clip } = ops.findClip(p, this.clipId);
    this.original = { trackId: track.id, clip };
    return ops.splitClip(p, this.clipId, this.time, this.rightId).project;
  }
  undo(p: EditorProject) {
    if (!this.original) return p;
    const original = this.original;
    return {
      ...p,
      tracks: p.tracks.map((t) =>
        t.id === original.trackId
          ? {
              ...t,
              clips: [...t.clips.filter((c) => c.id !== this.clipId && c.id !== this.rightId), original.clip].sort(
                (a, b) => a.start - b.start,
              ),
            }
          : t,
      ),
    };
  }
}

export class DuplicateClipCommand implements EditorCommand {
  readonly label = 'Dupliquer un clip';
  readonly newId: string;
  constructor(
    private readonly clipId: string,
    newId?: string,
  ) {
    this.newId = newId ?? ops.createId('clip');
  }
  execute(p: EditorProject) {
    return ops.duplicateClip(p, this.clipId, this.newId).project;
  }
  undo(p: EditorProject) {
    return ops.removeClip(p, this.newId);
  }
}

export class AddTrackCommand implements EditorCommand {
  readonly label = 'Ajouter une piste';
  constructor(
    private readonly track: Track,
    private readonly index?: number,
  ) {}
  execute(p: EditorProject) {
    return ops.addTrack(p, this.track, this.index);
  }
  undo(p: EditorProject) {
    return ops.removeTrack(p, this.track.id);
  }
}

export class RemoveTrackCommand implements EditorCommand {
  readonly label = 'Supprimer une piste';
  private removed?: { track: Track; index: number };
  constructor(private readonly trackId: string) {}
  execute(p: EditorProject) {
    const index = p.tracks.findIndex((t) => t.id === this.trackId);
    this.removed = { track: ops.findTrack(p, this.trackId), index };
    return ops.removeTrack(p, this.trackId);
  }
  undo(p: EditorProject) {
    return this.removed ? ops.addTrack(p, this.removed.track, this.removed.index) : p;
  }
}

export class UpdateTrackCommand implements EditorCommand {
  readonly label = 'Modifier une piste';
  private before?: Track;
  constructor(
    private readonly trackId: string,
    private readonly patch: Partial<Pick<Track, 'name' | 'muted' | 'locked' | 'hidden' | 'volume'>>,
  ) {}
  execute(p: EditorProject) {
    this.before = ops.findTrack(p, this.trackId);
    return ops.updateTrack(p, this.trackId, this.patch);
  }
  undo(p: EditorProject) {
    const b = this.before;
    if (!b) return p;
    return ops.updateTrack(p, this.trackId, { name: b.name, muted: b.muted, locked: b.locked, hidden: b.hidden, volume: b.volume });
  }
}

/** Regroupe plusieurs commandes (sélection multiple) en une seule entrée d'historique. */
export class BatchCommand implements EditorCommand {
  constructor(
    private readonly commands: EditorCommand[],
    readonly label = 'Modification groupée',
  ) {}
  execute(p: EditorProject) {
    const done: EditorCommand[] = [];
    let current = p;
    try {
      for (const c of this.commands) {
        current = c.execute(current);
        done.push(c);
      }
      return current;
    } catch (err) {
      // Atomicité : on annule ce qui a déjà été appliqué avant de propager l'erreur.
      for (const c of done.reverse()) current = c.undo(current);
      throw err;
    }
  }
  undo(p: EditorProject) {
    return [...this.commands].reverse().reduce((acc, c) => c.undo(acc), p);
  }
}

/** Historique undo/redo borné. */
export class EditorHistory {
  private past: EditorCommand[] = [];
  private future: EditorCommand[] = [];
  constructor(private readonly limit = 200) {}

  execute(project: EditorProject, command: EditorCommand): EditorProject {
    const next = command.execute(project);
    this.past.push(command);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    return next;
  }
  undo(project: EditorProject): EditorProject {
    const command = this.past.pop();
    if (!command) return project;
    this.future.push(command);
    return command.undo(project);
  }
  redo(project: EditorProject): EditorProject {
    const command = this.future.pop();
    if (!command) return project;
    const next = command.execute(project);
    this.past.push(command);
    return next;
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  /** Libellés des commandes, de la plus ancienne à la plus récente. */
  get labels(): string[] {
    return this.past.map((c) => c.label);
  }
  clear() {
    this.past = [];
    this.future = [];
  }
}

/** Moteur d'édition observable, indépendant de tout framework UI. */
export class EditorEngine {
  private listeners = new Set<(project: EditorProject) => void>();
  readonly history: EditorHistory;
  constructor(
    private state: EditorProject,
    historyLimit = 200,
  ) {
    this.history = new EditorHistory(historyLimit);
  }
  get project() {
    return this.state;
  }
  dispatch(command: EditorCommand): EditorProject {
    this.set(this.history.execute(this.state, command));
    return this.state;
  }
  undo() {
    this.set(this.history.undo(this.state));
  }
  redo() {
    this.set(this.history.redo(this.state));
  }
  /** Remplace le document (chargement, restauration de version) et vide l'historique. */
  load(project: EditorProject) {
    this.history.clear();
    this.set(project);
  }
  subscribe(listener: (project: EditorProject) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private set(project: EditorProject) {
    this.state = project;
    for (const l of this.listeners) l(project);
  }
}
