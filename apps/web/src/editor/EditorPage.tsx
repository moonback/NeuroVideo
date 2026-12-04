import {
  AddTrackCommand,
  BatchCommand,
  DuplicateClipCommand,
  findClip,
  formatTimecode,
  projectDuration,
  RemoveClipCommand,
  SplitClipCommand,
  stepFrame,
  type EditorProject,
  type TrackType,
} from '@neurovideo/editor-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Clapperboard,
  Copy,
  Download,
  History as HistoryIcon,
  Magnet,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  SkipBack,
  SkipForward,
  Square,
  StepBack,
  StepForward,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Button, Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownTrigger, EmptyState, ErrorState, Field, Input, PageHeader, Progress, Select, Skeleton, StatusBadge, Tip, Dialog, DialogContent, DialogTrigger } from '@/components/ui';
import { api, ApiError, type Paginated, type Project, type RenderJob } from '@/lib/api';
import { cn, fmtDate, timeAgo } from '@/lib/format';
import { useRealtime } from '@/lib/realtime';
import { useCan } from '@/lib/store';
import { useMediaMap } from './media';
import { LibraryPanel, newTrack, PropertiesPanel } from './Panels';
import { Preview } from './Preview';
import { useEditor, usePlayhead } from './store';
import { Timeline } from './Timeline';

/** Choix du projet à ouvrir dans l'éditeur. */
export function EditorHome() {
  const { data, isPending } = useQuery({ queryKey: ['projects', 'editor-home'], queryFn: () => api<Paginated<Project>>('/projects?pageSize=24') });
  return (
    <Page>
      <PageHeader title="Éditeur vidéo" description="Choisissez un projet à monter." actions={<Button asChild><Link to="/projects/new"><Plus /> Nouveau projet</Link></Button>} />
      {isPending ? <Skeleton className="h-48" /> : !data?.items.length ? (
        <EmptyState icon={Clapperboard} title="Aucun projet" description="Créez un projet pour ouvrir l'éditeur." action={<Button asChild size="sm"><Link to="/projects/new">Créer un projet</Link></Button>} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.items.map((p) => (
            <li key={p.id}>
              <Link to={`/editor/${p.id}`} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4 transition hover:border-accent/50">
                <Clapperboard className="size-5 text-accent" />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="text-xs text-muted">{p.aspectRatio} · {timeAgo(p.updatedAt)}</span></span>
                <StatusBadge status={p.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

/** Sauvegarde automatique (anti-rebond) avec verrou optimiste sur la révision serveur. */
function useAutosave(projectId: string, enabled: boolean) {
  const revision = useRef(0);
  const [state, setState] = useState<SaveState>('saved');
  const inflight = useRef<Promise<boolean> | null>(null);
  const save = useCallback(async (): Promise<boolean> => {
    if (inflight.current) await inflight.current;
    const { project, changes, markSaved } = useEditor.getState();
    if (!project || changes === 0) return true;
    setState('saving');
    const run = api<{ revision: number }>(`/editor/${projectId}`, { method: 'PUT', body: { revision: revision.current, project } })
      .then((res) => {
        revision.current = res.revision;
        markSaved(changes);
        setState(useEditor.getState().changes > 0 ? 'dirty' : 'saved');
        return true;
      })
      .catch((e: unknown) => {
        setState(e instanceof ApiError && e.status === 409 ? 'conflict' : 'error');
        if (!(e instanceof ApiError && e.status === 409)) toast.error(`Sauvegarde impossible : ${(e as Error).message}`);
        return false;
      })
      .finally(() => (inflight.current = null));
    inflight.current = run;
    return run;
  }, [projectId]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = useEditor.subscribe((s, prev) => {
      if (s.changes === prev.changes || s.changes === 0) return;
      setState((st) => (st === 'conflict' ? st : 'dirty'));
      clearTimeout(timer);
      timer = setTimeout(() => void save(), 1200);
    });
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (useEditor.getState().changes > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => (unsubscribe(), clearTimeout(timer), window.removeEventListener('beforeunload', beforeUnload));
  }, [enabled, save]);
  return { state, save, revision, setState };
}

function TransportTime() {
  const fps = useEditor((s) => s.project!.settings.fps);
  const duration = useEditor((s) => projectDuration(s.project!));
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const apply = ({ time }: { time: number }) => ref.current && (ref.current.textContent = formatTimecode(time, fps));
    apply(usePlayhead.getState());
    return usePlayhead.subscribe(apply);
  }, [fps]);
  return (
    <span className="font-mono text-sm tabular-nums" data-testid="timecode">
      <span ref={ref} /> <span className="text-faint">/ {formatTimecode(duration, fps)}</span>
    </span>
  );
}

function ExportDialog({ projectId, save }: { projectId: string; save: () => Promise<boolean> }) {
  const qc = useQueryClient();
  const [resolution, setResolution] = useState('1080p');
  const { data } = useQuery({ queryKey: ['renders', 'project', projectId], queryFn: () => api<Paginated<RenderJob>>(`/render?projectId=${projectId}&pageSize=5`) });
  const start = useMutation({
    mutationFn: async () => {
      if (!(await save())) throw new Error('Enregistrez le projet avant l’export');
      return api<RenderJob>('/render', { body: { projectId, resolution, idempotencyKey: crypto.randomUUID() } });
    },
    onSuccess: (r) => (toast.success(`Export lancé — ${r.estimatedCredits ?? ''} crédits réservés`), qc.invalidateQueries({ queryKey: ['renders'] }), qc.invalidateQueries({ queryKey: ['credits'] })),
  });
  const cancel = useMutation({ mutationFn: (id: string) => api(`/render/${id}/cancel`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['renders'] }) });
  return (
    <Dialog>
      <DialogTrigger asChild><Button size="sm"><Download /> Exporter</Button></DialogTrigger>
      <DialogContent title="Exporter en MP4" description="Rendu FFmpeg côté serveur (H.264 + AAC). Le coût dépend de la durée et de la résolution.">
        <div className="mt-4 flex items-end gap-3">
          <Field label="Résolution" htmlFor="res">
            <Select id="res" value={resolution} onChange={(e) => setResolution(e.target.value)} className="w-40"><option value="720p">720p</option><option value="1080p">1080p</option><option value="4k">4K (coût ×2)</option></Select>
          </Field>
          <Button onClick={() => start.mutate()} loading={start.isPending}>Lancer l'export</Button>
        </div>
        <div className="mt-6 space-y-2" aria-live="polite">
          {data?.items.map((r) => (
            <div key={r.id} className="rounded-lg border border-line bg-surface-2 p-3 text-sm" data-testid="render-job" data-status={r.status}>
              <div className="flex items-center gap-3">
                <span className="flex-1 text-muted">{r.resolution} · {fmtDate(r.createdAt)}</span>
                <StatusBadge status={r.status} />
              </div>
              {(r.status === 'PROCESSING' || r.status === 'QUEUED') && (
                <div className="mt-2 flex items-center gap-3"><Progress value={r.progress} className="flex-1" /><span className="font-mono text-xs">{r.progress} %</span><Button size="sm" variant="ghost" onClick={() => cancel.mutate(r.id)}>Annuler</Button></div>
              )}
              {r.error && <p className="mt-1 text-xs text-danger">{r.error}</p>}
              {r.outputUrl && <a href={r.outputUrl} className="mt-2 inline-flex items-center gap-1.5 text-accent hover:underline" download><Download className="size-3.5" /> Télécharger le MP4</a>}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function VersionsDialog({ projectId, save, onRestored }: { projectId: string; save: () => Promise<boolean>; onRestored: () => void }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const { data } = useQuery({ queryKey: ['versions', projectId], queryFn: () => api<{ id: string; version: number; label: string | null; createdAt: string }[]>(`/projects/${projectId}/versions`) });
  const create = useMutation({
    mutationFn: async () => {
      if (!(await save())) throw new Error('Enregistrement impossible');
      return api(`/projects/${projectId}/versions`, { body: { label: label || undefined } });
    },
    onSuccess: () => (setLabel(''), toast.success('Version enregistrée'), qc.invalidateQueries({ queryKey: ['versions', projectId] })),
  });
  const restore = useMutation({
    mutationFn: async (v: number) => {
      await save();
      return api(`/projects/${projectId}/versions/${v}/restore`, { method: 'POST' });
    },
    onSuccess: () => (toast.success('Version restaurée'), onRestored()),
  });
  return (
    <Dialog>
      <DialogTrigger asChild><Button size="sm" variant="ghost"><HistoryIcon /> Versions</Button></DialogTrigger>
      <DialogContent title="Versions du projet" description="Une version fige l'état de la timeline ; la restauration remplace l'état courant.">
        <form className="mt-4 flex gap-2" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Libellé (facultatif)" maxLength={120} aria-label="Libellé de version" />
          <Button type="submit" loading={create.isPending}>Créer</Button>
        </form>
        <ul className="mt-4 max-h-72 space-y-1.5 overflow-y-auto">
          {!data?.length && <li className="text-sm text-muted">Aucune version.</li>}
          {data?.map((v) => (
            <li key={v.id} className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-sm">
              <span className="font-mono text-xs text-faint">v{v.version}</span>
              <span className="flex-1 truncate">{v.label ?? 'Sans libellé'} <span className="text-xs text-muted">· {fmtDate(v.createdAt)}</span></span>
              <Button size="sm" variant="ghost" onClick={() => restore.mutate(v.version)} loading={restore.isPending && restore.variables === v.version}>Restaurer</Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

const SAVE_LABEL: Record<SaveState, string> = { saved: 'Enregistré', dirty: 'Modifications…', saving: 'Enregistrement…', error: 'Échec de l’enregistrement', conflict: 'Conflit' };

export function EditorPage() {
  useRealtime();
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const canEdit = useCan('EDITOR');
  const project = useEditor((s) => s.project);
  const { canUndo, canRedo, labels, selection, snap, pxPerSec } = useEditor();
  const { undo, redo, dispatch, setZoom, toggleSnap } = useEditor.getState();
  const playing = usePlayhead((s) => s.playing);
  const media = useMediaMap();
  const { data: meta } = useQuery({ queryKey: ['projects', projectId], queryFn: () => api<Project>(`/projects/${projectId}`) });
  const load = useQuery({
    queryKey: ['editor', projectId],
    queryFn: () => api<{ revision: number; project: EditorProject }>(`/editor/${projectId}`),
    staleTime: Infinity,
    gcTime: 0,
  });
  const autosave = useAutosave(projectId, canEdit && Boolean(project));
  useEffect(() => {
    if (!load.data) return;
    useEditor.getState().init(load.data.project);
    autosave.revision.current = load.data.revision;
    autosave.setState('saved');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.data]);
  useEffect(() => () => usePlayhead.getState().setPlaying(false), []);

  const fps = project?.settings.fps ?? 30;
  const seekBy = (d: number) => usePlayhead.getState().seek(usePlayhead.getState().time + d);
  const split = () => {
    const t = usePlayhead.getState().time;
    const targets = (selection.length ? selection : project!.tracks.flatMap((tr) => tr.clips.filter((c) => !tr.locked && t > c.start && t < c.start + c.duration).map((c) => c.id))).filter((id) => {
      const { clip } = findClip(project!, id);
      return t > clip.start && t < clip.start + clip.duration;
    });
    if (!targets.length) return void toast('Placez la tête de lecture sur un clip pour le couper');
    dispatch(targets.length === 1 ? new SplitClipCommand(targets[0]!, t) : new BatchCommand(targets.map((id) => new SplitClipCommand(id, t)), 'Couper'));
  };
  const remove = () => selection.length && dispatch(selection.length === 1 ? new RemoveClipCommand(selection[0]!) : new BatchCommand(selection.map((id) => new RemoveClipCommand(id)), 'Supprimer des clips'));
  const duplicate = () => selection.length && dispatch(selection.length === 1 ? new DuplicateClipCommand(selection[0]!) : new BatchCommand(selection.map((id) => new DuplicateClipCommand(id)), 'Dupliquer des clips'));
  const addTrack = (type: TrackType) => dispatch(new AddTrackCommand(newTrack(project!, type), type === 'AUDIO' ? project!.tracks.length : 0));

  // Raccourcis clavier (désactivés dans les champs de saisie).
  const handlers = useRef({ split, remove, duplicate });
  handlers.current = { split, remove, duplicate };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const ph = usePlayhead.getState();
      const f = useEditor.getState().project?.settings.fps ?? 30;
      const key = e.key.toLowerCase();
      if (key === ' ') ph.setPlaying(!ph.playing);
      else if (mod && key === 'z' && !e.shiftKey) useEditor.getState().undo();
      else if ((mod && key === 'y') || (mod && key === 'z' && e.shiftKey)) useEditor.getState().redo();
      else if (mod && key === 'd') handlers.current.duplicate();
      else if (mod && key === 's') void autosave.save();
      else if (key === 's' && !mod) handlers.current.split();
      else if (key === 'delete' || key === 'backspace') handlers.current.remove();
      else if (key === 'arrowleft') ph.seek(e.shiftKey ? ph.time - 1 : stepFrame(ph.time, f, -1));
      else if (key === 'arrowright') ph.seek(e.shiftKey ? ph.time + 1 : stepFrame(ph.time, f, 1));
      else if (key === 'home') ph.seek(0);
      else if (key === 'end') ph.seek(Infinity);
      else if (key === 'escape') useEditor.getState().select([]);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [autosave]);

  if (load.error) return <div className="p-8"><ErrorState error={load.error} onRetry={() => load.refetch()} /></div>;
  if (!project) return <div className="grid h-full place-items-center"><Skeleton className="h-2/3 w-2/3" /></div>;

  const tb = 'size-8';
  return (
    <div className="flex h-full flex-col bg-bg" data-testid="editor">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
        <Tip label="Retour aux projets"><Button size="icon-sm" variant="ghost" onClick={() => navigate('/projects')} aria-label="Retour aux projets"><ArrowLeft /></Button></Tip>
        <span className="truncate text-sm font-medium">{meta?.name ?? 'Projet'}</span>
        <span className={cn('text-xs', autosave.state === 'error' || autosave.state === 'conflict' ? 'text-danger' : 'text-muted')} data-testid="save-state">{canEdit ? SAVE_LABEL[autosave.state] : 'Lecture seule'}</span>
        <div className="mx-3 h-5 w-px bg-line" />
        <Tip label="Annuler (Ctrl+Z)"><Button size="icon-sm" variant="ghost" className={tb} onClick={undo} disabled={!canUndo} aria-label="Annuler"><Undo2 /></Button></Tip>
        <Tip label="Rétablir (Ctrl+Y)"><Button size="icon-sm" variant="ghost" className={tb} onClick={redo} disabled={!canRedo} aria-label="Rétablir"><Redo2 /></Button></Tip>
        <Dropdown>
          <DropdownTrigger asChild><Button size="sm" variant="ghost" disabled={!labels.length} aria-label="Historique des actions"><HistoryIcon /> {labels.length}</Button></DropdownTrigger>
          <DropdownContent align="start" className="max-h-80 w-64 overflow-y-auto">
            <DropdownLabel>Historique (plus récent en haut)</DropdownLabel>
            {[...labels].reverse().map((l, i) => (
              <DropdownItem key={i} onSelect={() => { for (let k = 0; k < i; k++) useEditor.getState().undo(); }}>{i === 0 ? '● ' : ''}{l}</DropdownItem>
            ))}
          </DropdownContent>
        </Dropdown>
        <div className="mx-1 h-5 w-px bg-line" />
        <Tip label="Couper (S)"><Button size="icon-sm" variant="ghost" className={tb} onClick={split} disabled={!canEdit} aria-label="Couper à la tête de lecture"><Scissors /></Button></Tip>
        <Tip label="Dupliquer (Ctrl+D)"><Button size="icon-sm" variant="ghost" className={tb} onClick={duplicate} disabled={!selection.length} aria-label="Dupliquer"><Copy /></Button></Tip>
        <Tip label="Supprimer (Suppr)"><Button size="icon-sm" variant="ghost" className={tb} onClick={remove} disabled={!selection.length} aria-label="Supprimer"><Trash2 /></Button></Tip>
        <Tip label="Aimantation"><Button size="icon-sm" variant="ghost" className={cn(tb, snap && 'bg-accent/15 text-accent')} onClick={toggleSnap} aria-pressed={snap} aria-label="Aimantation"><Magnet /></Button></Tip>
        <Dropdown>
          <DropdownTrigger asChild><Button size="sm" variant="ghost" disabled={!canEdit}><Plus /> Piste</Button></DropdownTrigger>
          <DropdownContent align="start">
            {(['VIDEO', 'AUDIO', 'TEXT', 'OVERLAY'] as const).map((t) => <DropdownItem key={t} onSelect={() => addTrack(t)}>{{ VIDEO: 'Piste vidéo', AUDIO: 'Piste audio', TEXT: 'Piste texte', OVERLAY: 'Piste d’incrustation' }[t]}</DropdownItem>)}
          </DropdownContent>
        </Dropdown>
        <div className="ml-auto flex items-center gap-2">
          {canEdit && <VersionsDialog projectId={projectId} save={autosave.save} onRestored={() => void load.refetch()} />}
          {canEdit && <ExportDialog projectId={projectId} save={autosave.save} />}
        </div>
      </header>
      {autosave.state === 'conflict' && (
        <div className="flex items-center gap-3 border-b border-danger/30 bg-danger/10 px-4 py-2 text-sm text-danger" role="alert">
          Ce projet a été modifié ailleurs. Rechargez pour récupérer la dernière version (vos modifications locales non enregistrées seront perdues).
          <Button size="sm" variant="secondary" onClick={() => void load.refetch()}>Recharger</Button>
        </div>
      )}
      <div className="grid min-h-0 flex-[3] grid-cols-[280px_minmax(0,1fr)_300px]">
        <aside className="min-h-0 overflow-hidden border-r border-line bg-surface p-3">{canEdit ? <LibraryPanel projectId={projectId} /> : <p className="text-xs text-muted">Lecture seule.</p>}</aside>
        <section className="flex min-h-0 flex-col">
          <div className="min-h-0 flex-1"><Preview media={media} /></div>
          <div className="flex h-11 shrink-0 items-center justify-center gap-1 border-t border-line bg-surface">
            <Tip label="Début (Origine)"><Button size="icon-sm" variant="ghost" onClick={() => usePlayhead.getState().seek(0)} aria-label="Aller au début"><SkipBack /></Button></Tip>
            <Tip label="Reculer d'1 s (Maj+←)"><Button size="icon-sm" variant="ghost" onClick={() => seekBy(-1)} aria-label="Reculer d'une seconde"><ArrowLeft /></Button></Tip>
            <Tip label="Image précédente (←)"><Button size="icon-sm" variant="ghost" onClick={() => usePlayhead.getState().seek(stepFrame(usePlayhead.getState().time, fps, -1))} aria-label="Image précédente"><StepBack /></Button></Tip>
            <Button size="icon" className="mx-1 rounded-full" onClick={() => usePlayhead.getState().setPlaying(!playing)} aria-label={playing ? 'Pause' : 'Lecture'} data-testid="play-toggle">{playing ? <Pause /> : <Play />}</Button>
            <Tip label="Stop"><Button size="icon-sm" variant="ghost" onClick={() => (usePlayhead.getState().setPlaying(false), usePlayhead.getState().seek(0))} aria-label="Stop"><Square /></Button></Tip>
            <Tip label="Image suivante (→)"><Button size="icon-sm" variant="ghost" onClick={() => usePlayhead.getState().seek(stepFrame(usePlayhead.getState().time, fps, 1))} aria-label="Image suivante"><StepForward /></Button></Tip>
            <Tip label="Avancer d'1 s (Maj+→)"><Button size="icon-sm" variant="ghost" onClick={() => seekBy(1)} aria-label="Avancer d'une seconde"><ArrowLeft className="rotate-180" /></Button></Tip>
            <Tip label="Fin (Fin)"><Button size="icon-sm" variant="ghost" onClick={() => usePlayhead.getState().seek(Infinity)} aria-label="Aller à la fin"><SkipForward /></Button></Tip>
            <div className="ml-4"><TransportTime /></div>
          </div>
        </section>
        <aside className="min-h-0 overflow-y-auto border-l border-line bg-surface p-4">{canEdit ? <PropertiesPanel media={media} /> : <p className="text-xs text-muted">Votre rôle ne permet pas de modifier ce projet.</p>}</aside>
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2 border-t border-line bg-surface px-3 text-xs text-muted">
        <span>Timeline</span>
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" onClick={() => setZoom(pxPerSec / 1.25)} aria-label="Dézoomer"><ZoomOut /></Button>
          <input type="range" min={4} max={400} value={pxPerSec} onChange={(e) => setZoom(Number(e.target.value))} className="w-32 accent-[var(--color-accent)]" aria-label="Zoom de la timeline" />
          <Button size="icon-sm" variant="ghost" onClick={() => setZoom(pxPerSec * 1.25)} aria-label="Zoomer"><ZoomIn /></Button>
        </div>
      </div>
      <div className="min-h-0 flex-[2] border-t border-line">
        <div className={cn('size-full', !canEdit && 'pointer-events-none')}><Timeline media={media} /></div>
      </div>
    </div>
  );
}
