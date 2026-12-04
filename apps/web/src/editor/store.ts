import { EditorEngine, EditorError, projectDuration, type EditorCommand, type EditorProject } from '@neurovideo/editor-core';
import { toast } from 'sonner';
import { create } from 'zustand';

/**
 * État de l'éditeur réparti en deux magasins :
 * - `useEditor` : document, sélection, zoom (change à chaque commande) ;
 * - `usePlayhead` : temps courant (change ~60 fois/s pendant la lecture). Les composants
 *   qui en dépendent s'y abonnent impérativement pour ne pas re-rendre la timeline.
 */
interface EditorState {
  engine: EditorEngine | null;
  project: EditorProject | null;
  /** Compteur de modifications locales non sauvegardées. */
  changes: number;
  canUndo: boolean;
  canRedo: boolean;
  labels: string[];
  selection: string[];
  pxPerSec: number;
  snap: boolean;
  init: (project: EditorProject) => void;
  dispatch: (command: EditorCommand) => boolean;
  undo: () => void;
  redo: () => void;
  select: (ids: string[]) => void;
  setZoom: (pxPerSec: number) => void;
  toggleSnap: () => void;
  markSaved: (changesAtSave: number) => void;
}

export const useEditor = create<EditorState>((set, get) => {
  const sync = (engine: EditorEngine, delta: number) =>
    set((s) => ({
      project: engine.project,
      changes: s.changes + delta,
      canUndo: engine.history.canUndo,
      canRedo: engine.history.canRedo,
      labels: engine.history.labels,
    }));
  return {
    engine: null,
    project: null,
    changes: 0,
    canUndo: false,
    canRedo: false,
    labels: [],
    selection: [],
    pxPerSec: 60,
    snap: true,
    init: (project) => {
      const engine = new EditorEngine(project);
      set({ engine, project, changes: 0, canUndo: false, canRedo: false, labels: [], selection: [] });
      usePlayhead.setState({ time: 0, playing: false });
    },
    dispatch: (command) => {
      const { engine } = get();
      if (!engine) return false;
      try {
        engine.dispatch(command);
      } catch (err) {
        // Les règles d'édition (chevauchement, piste verrouillée…) sont signalées sans casser l'état.
        toast.error(err instanceof EditorError ? err.message : `Action impossible : ${(err as Error).message}`);
        return false;
      }
      sync(engine, 1);
      const ids = new Set(engine.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      set((s) => ({ selection: s.selection.filter((id) => ids.has(id)) }));
      return true;
    },
    undo: () => {
      const { engine } = get();
      if (!engine?.history.canUndo) return;
      engine.undo();
      sync(engine, 1);
    },
    redo: () => {
      const { engine } = get();
      if (!engine?.history.canRedo) return;
      engine.redo();
      sync(engine, 1);
    },
    select: (selection) => set({ selection }),
    setZoom: (pxPerSec) => set({ pxPerSec: Math.min(400, Math.max(4, pxPerSec)) }),
    toggleSnap: () => set((s) => ({ snap: !s.snap })),
    markSaved: (changesAtSave) => set((s) => ({ changes: s.changes - changesAtSave })),
  };
});

interface PlayheadState {
  time: number;
  playing: boolean;
  seek: (time: number) => void;
  setPlaying: (playing: boolean) => void;
}
export const usePlayhead = create<PlayheadState>((set) => ({
  time: 0,
  playing: false,
  seek: (time) => {
    const project = useEditor.getState().project;
    const max = project ? projectDuration(project) : 0;
    set({ time: Math.min(Math.max(0, time), max) });
  },
  setPlaying: (playing) => {
    const project = useEditor.getState().project;
    if (playing && project && usePlayhead.getState().time >= projectDuration(project) - 0.01) set({ time: 0 });
    set({ playing });
  },
}));

/** Boucle de lecture : avance le temps à la cadence d'affichage, s'arrête en fin de projet. */
let raf = 0;
usePlayhead.subscribe((s, prev) => {
  if (s.playing === prev.playing) return;
  cancelAnimationFrame(raf);
  if (!s.playing) return;
  let last = performance.now();
  const tick = (now: number) => {
    const { time, playing } = usePlayhead.getState();
    if (!playing) return;
    const project = useEditor.getState().project;
    const end = project ? projectDuration(project) : 0;
    const next = time + (now - last) / 1000;
    last = now;
    if (next >= end) {
      usePlayhead.setState({ time: end, playing: false });
      return;
    }
    usePlayhead.setState({ time: next });
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
});
