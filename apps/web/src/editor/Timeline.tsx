import {
  AddClipCommand,
  BatchCommand,
  clipEnd,
  clipFromMedia,
  moveClipCommand,
  projectDuration,
  RemoveTrackCommand,
  rulerStep,
  snapPoints,
  snapTime,
  trackAccepts,
  trimClipCommand,
  UpdateTrackCommand,
  formatShort,
  type Clip,
  type Track,
} from '@neurovideo/editor-core';
import { AudioLines, Eye, EyeOff, Film, Image as ImageIcon, Lock, Trash2, Type, Unlock, Volume2, VolumeX, Layers } from 'lucide-react';
import { memo, useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { toast } from 'sonner';
import { create } from 'zustand';
import { ConfirmDialog } from '@/components/ui';
import type { MediaItem } from '@/lib/api';
import { cn } from '@/lib/format';
import { useEditor, usePlayhead } from './store';

export const MEDIA_DRAG_TYPE = 'application/x-neurovideo-media';
const HEADER_W = 184;
const LANE_H = 56;
const SNAP_PX = 8;

/** Aperçu d'une manipulation en cours : seuls les clips concernés se re-rendent pendant le glisser. */
interface DragState {
  ids: string[];
  dx: number;
  targetTrackId: string | null;
  trim: { id: string; edge: 'start' | 'end'; time: number } | null;
  snapAt: number | null;
}
const useDrag = create<DragState>(() => ({ ids: [], dx: 0, targetTrackId: null, trim: null, snapAt: null }));
const resetDrag = () => useDrag.setState({ ids: [], dx: 0, targetTrackId: null, trim: null, snapAt: null });

const TRACK_ICON = { VIDEO: Film, IMAGE: ImageIcon, AUDIO: AudioLines, TEXT: Type, OVERLAY: Layers } as const;
const CLIP_COLOR: Record<string, string> = {
  VIDEO: 'bg-track-video/25 border-track-video/60',
  IMAGE: 'bg-track-image/25 border-track-image/60',
  AUDIO: 'bg-track-audio/25 border-track-audio/60',
  TEXT: 'bg-track-text/25 border-track-text/60',
  OVERLAY: 'bg-track-image/25 border-track-image/60',
};

function snapThreshold() {
  return SNAP_PX / useEditor.getState().pxPerSec;
}

const ClipView = memo(function ClipView({ clip, track, media }: { clip: Clip; track: Track; media?: MediaItem }) {
  const pps = useEditor((s) => s.pxPerSec);
  const selected = useEditor((s) => s.selection.includes(clip.id));
  const dx = useDrag((s) => (s.ids.includes(clip.id) ? s.dx : 0));
  const moving = useDrag((s) => s.ids.includes(clip.id) && s.targetTrackId !== null && s.targetTrackId !== track.id);
  const trim = useDrag((s) => (s.trim?.id === clip.id ? s.trim : null));

  let start = clip.start + dx;
  let end = clipEnd(clip) + dx;
  if (trim?.edge === 'start') start = trim.time;
  else if (trim) end = trim.time;

  const onBodyDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const { selection, select, project, snap } = useEditor.getState();
    let ids = selection;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      ids = selection.includes(clip.id) ? selection.filter((x) => x !== clip.id) : [...selection, clip.id];
      select(ids);
      return;
    }
    if (!selection.includes(clip.id)) select((ids = [clip.id]));
    if (track.locked) return;
    const locked = new Set(project!.tracks.filter((t) => t.locked).flatMap((t) => t.clips.map((c) => c.id)));
    ids = ids.filter((id) => !locked.has(id));
    const clips = project!.tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id));
    const minStart = Math.min(...clips.map((c) => c.start));
    const startX = e.clientX;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3 && ids.length) return;
      moved = true;
      let delta = (ev.clientX - startX) / useEditor.getState().pxPerSec;
      let snapAt: number | null = null;
      if (snap && !ev.altKey) {
        const points = snapPoints(project!, ids, usePlayhead.getState().time);
        const a = snapTime(clip.start + delta, points, snapThreshold());
        const b = snapTime(clipEnd(clip) + delta, points, snapThreshold());
        const best = [a.snapped && { d: a.time - clip.start, at: a.time, dist: Math.abs(a.time - clip.start - delta) }, b.snapped && { d: b.time - clipEnd(clip), at: b.time, dist: Math.abs(b.time - clipEnd(clip) - delta) }]
          .filter(Boolean)
          .sort((x, y) => (x as { dist: number }).dist - (y as { dist: number }).dist)[0] as { d: number; at: number } | undefined;
        if (best) {
          delta = best.d;
          snapAt = best.at;
        }
      }
      delta = Math.max(delta, -minStart);
      let targetTrackId: string | null = null;
      if (ids.length === 1) {
        const lane = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-lane]');
        const t = lane && useEditor.getState().project!.tracks.find((x) => x.id === lane.dataset.lane);
        if (t && !t.locked && trackAccepts(t.type, clip.type)) targetTrackId = t.id;
      }
      useDrag.setState({ ids, dx: delta, snapAt, targetTrackId });
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      const { dx: delta, targetTrackId } = useDrag.getState();
      resetDrag();
      if (!moved) return;
      const changeTrack = targetTrackId && targetTrackId !== track.id ? targetTrackId : undefined;
      if (Math.abs(delta) < 1e-4 && !changeTrack) return;
      const cmds = clips.map((c) => moveClipCommand(c.id, c.start + delta, c.id === clip.id ? changeTrack : undefined));
      useEditor.getState().dispatch(cmds.length === 1 ? cmds[0]! : new BatchCommand(cmds, 'Déplacer des clips'));
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const onEdgeDown = (edge: 'start' | 'end') => (e: ReactPointerEvent) => {
    if (e.button !== 0 || track.locked) return;
    e.stopPropagation();
    useEditor.getState().select([clip.id]);
    const startX = e.clientX;
    const origin = edge === 'start' ? clip.start : clipEnd(clip);
    const { project, snap } = useEditor.getState();
    const points = snapPoints(project!, [clip.id], usePlayhead.getState().time);
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      let time = Math.max(0, origin + (ev.clientX - startX) / useEditor.getState().pxPerSec);
      let snapAt: number | null = null;
      if (snap && !ev.altKey) {
        const s = snapTime(time, points, snapThreshold());
        if (s.snapped) {
          time = s.time;
          snapAt = s.time;
        }
      }
      useDrag.setState({ trim: { id: clip.id, edge, time }, snapAt });
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      const t = useDrag.getState().trim;
      resetDrag();
      if (t && Math.abs(t.time - origin) > 1e-4) useEditor.getState().dispatch(trimClipCommand(clip.id, edge, t.time, media?.duration ?? null));
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  };

  const label = clip.properties.label ?? (clip.type === 'TEXT' ? clip.properties.text : media?.name) ?? clip.type;
  const thumb = media?.thumbnailUrl;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`Clip ${label}`}
      data-clip={clip.id}
      onPointerDown={onBodyDown}
      className={cn(
        'group absolute top-1 bottom-1 cursor-grab touch-none overflow-hidden rounded-md border select-none active:cursor-grabbing',
        CLIP_COLOR[clip.type],
        selected && 'z-10 ring-2 ring-white',
        moving && 'opacity-50',
        track.locked && 'cursor-not-allowed opacity-70',
      )}
      style={{ left: start * pps, width: Math.max(4, (end - start) * pps) }}
    >
      {thumb && (
        <div
          className="absolute inset-0 opacity-50"
          style={clip.type === 'AUDIO' ? { backgroundImage: `url(${thumb})`, backgroundSize: '100% 100%' } : { backgroundImage: `url(${thumb})`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' }}
        />
      )}
      {clip.fadeIn > 0 && <div className="absolute top-0 left-0 h-full bg-gradient-to-r from-black/60 to-transparent" style={{ width: clip.fadeIn * pps }} />}
      {clip.fadeOut > 0 && <div className="absolute top-0 right-0 h-full bg-gradient-to-l from-black/60 to-transparent" style={{ width: clip.fadeOut * pps }} />}
      <span className="relative block truncate px-2 pt-1 text-[11px] font-medium text-white drop-shadow">{label}</span>
      {clip.speed !== 1 && <span className="relative ml-2 rounded bg-black/50 px-1 font-mono text-[10px] text-white">{clip.speed}×</span>}
      {!track.locked && (
        <>
          <div onPointerDown={onEdgeDown('start')} className="absolute top-0 left-0 h-full w-2 cursor-ew-resize bg-white/0 hover:bg-white/40" aria-hidden />
          <div onPointerDown={onEdgeDown('end')} className="absolute top-0 right-0 h-full w-2 cursor-ew-resize bg-white/0 hover:bg-white/40" aria-hidden />
        </>
      )}
    </div>
  );
});

const Lane = memo(function Lane({ track, media, width }: { track: Track; media: Map<string, MediaItem>; width: number }) {
  const pps = useEditor((s) => s.pxPerSec);
  const highlighted = useDrag((s) => s.targetTrackId === track.id);
  const [dropOk, setDropOk] = useState<boolean | null>(null);
  const timeAt = (clientX: number, el: HTMLElement) => Math.max(0, (clientX - el.getBoundingClientRect().left) / pps);
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropOk(null);
    const id = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
    const m = id && media.get(id);
    if (!m) return;
    if (track.locked) return void toast.error('Piste verrouillée');
    let start = timeAt(e.clientX, e.currentTarget);
    const { snap, project } = useEditor.getState();
    if (snap) start = snapTime(start, snapPoints(project!, [], usePlayhead.getState().time), snapThreshold()).time;
    const clip = clipFromMedia(m, start);
    if (!trackAccepts(track.type, clip.type)) return void toast.error(`Une piste ${track.type} n'accepte pas un média ${m.type}`);
    if (useEditor.getState().dispatch(new AddClipCommand(track.id, clip))) useEditor.getState().select([clip.id]);
  };
  return (
    <div
      data-lane={track.id}
      className={cn('relative border-b border-line', track.hidden && 'opacity-40', highlighted && 'bg-accent/10', dropOk === true && 'bg-success/10', dropOk === false && 'bg-danger/10')}
      style={{ width, height: LANE_H }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        useEditor.getState().select([]);
        usePlayhead.getState().seek(timeAt(e.clientX, e.currentTarget));
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
        e.preventDefault();
        setDropOk(!track.locked);
      }}
      onDragLeave={() => setDropOk(null)}
      onDrop={onDrop}
    >
      {track.clips.map((c) => <ClipView key={c.id} clip={c} track={track} media={c.mediaId ? media.get(c.mediaId) : undefined} />)}
    </div>
  );
});

const TrackHeader = memo(function TrackHeader({ track }: { track: Track }) {
  const dispatch = useEditor((s) => s.dispatch);
  const [name, setName] = useState(track.name);
  useEffect(() => setName(track.name), [track.name]);
  const Icon = TRACK_ICON[track.type];
  const toggle = (patch: Partial<Pick<Track, 'muted' | 'locked' | 'hidden'>>) => dispatch(new UpdateTrackCommand(track.id, patch));
  const audible = track.type === 'AUDIO' || track.type === 'VIDEO';
  const btn = 'grid size-6 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg';
  return (
    <div className="sticky left-0 z-20 flex items-center gap-1.5 border-r border-b border-line bg-surface px-2" style={{ width: HEADER_W, height: LANE_H }}>
      <Icon className="size-3.5 shrink-0 text-muted" />
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== track.name && dispatch(new UpdateTrackCommand(track.id, { name: name.trim() }))}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="min-w-0 flex-1 truncate rounded bg-transparent px-1 text-xs focus:bg-surface-3 focus:outline-none"
        aria-label="Nom de la piste"
      />
      {audible && <button className={btn} onClick={() => toggle({ muted: !track.muted })} aria-label={track.muted ? 'Activer le son' : 'Couper le son'} aria-pressed={track.muted}>{track.muted ? <VolumeX className="size-3.5 text-warning" /> : <Volume2 className="size-3.5" />}</button>}
      {track.type !== 'AUDIO' && <button className={btn} onClick={() => toggle({ hidden: !track.hidden })} aria-label={track.hidden ? 'Afficher la piste' : 'Masquer la piste'} aria-pressed={track.hidden}>{track.hidden ? <EyeOff className="size-3.5 text-warning" /> : <Eye className="size-3.5" />}</button>}
      <button className={btn} onClick={() => toggle({ locked: !track.locked })} aria-label={track.locked ? 'Déverrouiller la piste' : 'Verrouiller la piste'} aria-pressed={track.locked}>{track.locked ? <Lock className="size-3.5 text-warning" /> : <Unlock className="size-3.5" />}</button>
      {track.clips.length ? (
        <ConfirmDialog title="Supprimer la piste ?" description={`La piste « ${track.name} » et ses ${track.clips.length} clip(s) seront supprimés (annulable).`} confirmLabel="Supprimer" onConfirm={() => dispatch(new RemoveTrackCommand(track.id))} trigger={<button className={btn} aria-label="Supprimer la piste"><Trash2 className="size-3.5" /></button>} />
      ) : (
        <button className={btn} onClick={() => dispatch(new RemoveTrackCommand(track.id))} aria-label="Supprimer la piste"><Trash2 className="size-3.5" /></button>
      )}
    </div>
  );
});

function Ruler({ width, duration }: { width: number; duration: number }) {
  const pps = useEditor((s) => s.pxPerSec);
  const { major, minor } = rulerStep(pps);
  const marks = [];
  for (let t = 0; t <= duration; t += major) marks.push(t);
  const scrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const at = (x: number) => usePlayhead.getState().seek((x - el.getBoundingClientRect().left) / useEditor.getState().pxPerSec);
    at(e.clientX);
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => (el.removeEventListener('pointermove', move), el.removeEventListener('pointerup', up));
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  return (
    <div
      className="relative h-7 cursor-text border-b border-line bg-surface select-none"
      style={{ width, backgroundImage: 'linear-gradient(to right, var(--color-line) 1px, transparent 1px)', backgroundSize: `${minor * pps}px 6px`, backgroundRepeat: 'repeat-x', backgroundPosition: 'left bottom' }}
      onPointerDown={scrub}
      role="slider"
      aria-label="Règle temporelle"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={0}
    >
      {marks.map((t) => (
        <span key={t} className="absolute bottom-0 h-3 border-l border-faint pl-1 font-mono text-[10px] leading-none text-muted" style={{ left: t * pps }}>
          <span className="relative -top-3">{formatShort(t)}</span>
        </span>
      ))}
    </div>
  );
}

/** Tête de lecture positionnée impérativement (aucun re-rendu React pendant la lecture). */
function Playhead({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const apply = () => {
      const { time, playing } = usePlayhead.getState();
      const x = time * useEditor.getState().pxPerSec;
      if (ref.current) ref.current.style.transform = `translateX(${x}px)`;
      const sc = scroller.current;
      if (playing && sc) {
        const visible = sc.clientWidth - HEADER_W;
        if (x > sc.scrollLeft + visible - 40 || x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 80);
      }
    };
    apply();
    const a = usePlayhead.subscribe(apply);
    const b = useEditor.subscribe((s, p) => s.pxPerSec !== p.pxPerSec && apply());
    return () => (a(), b());
  }, [scroller]);
  return (
    <div ref={ref} className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-danger" style={{ left: HEADER_W }}>
      <div className="absolute -top-0 -left-[5px] size-[11px] rotate-45 rounded-sm bg-danger" />
    </div>
  );
}

function SnapLine() {
  const pps = useEditor((s) => s.pxPerSec);
  const at = useDrag((s) => s.snapAt);
  if (at === null) return null;
  return <div className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-warning" style={{ left: HEADER_W + at * pps }} />;
}

export function Timeline({ media }: { media: Map<string, MediaItem> }) {
  const project = useEditor((s) => s.project)!;
  const pps = useEditor((s) => s.pxPerSec);
  const setZoom = useEditor((s) => s.setZoom);
  const scroller = useRef<HTMLDivElement>(null);
  const duration = projectDuration(project);
  const width = Math.max((duration + 30) * pps, 1200);
  // Ctrl + molette : zoom centré sur la tête de lecture.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(useEditor.getState().pxPerSec * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setZoom]);
  return (
    <div ref={scroller} className="relative size-full overflow-auto bg-bg" data-testid="timeline">
      <div className="relative" style={{ width: width + HEADER_W }}>
        <div className="sticky top-0 z-30 flex">
          <div className="sticky left-0 z-40 shrink-0 border-r border-b border-line bg-surface" style={{ width: HEADER_W, height: 28 }} />
          <Ruler width={width} duration={duration + 30} />
        </div>
        {project.tracks.map((t) => (
          <div key={t.id} className="flex">
            <TrackHeader track={t} />
            <Lane track={t} media={media} width={width} />
          </div>
        ))}
        <Playhead scroller={scroller} />
        <SnapLine />
      </div>
    </div>
  );
}
