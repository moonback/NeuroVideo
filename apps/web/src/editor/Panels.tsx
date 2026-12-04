import {
  AddClipCommand,
  AddTrackCommand,
  BatchCommand,
  clipFromMedia,
  createId,
  createTextClip,
  cuesToClips,
  findClip,
  overlaps,
  parseSubtitles,
  patchClipCommand,
  trackAccepts,
  type Clip,
  type ClipEffect,
  type EditorProject,
  type EffectType,
  type Track,
  type TrackType,
} from '@neurovideo/editor-core';
import { Captions, Heading, Search, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { MediaThumb } from '@/components/media';
import { Button, Input, Select, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import type { MediaItem } from '@/lib/api';
import { cn, fmtDuration } from '@/lib/format';
import { UploadList, useUploads } from '@/pages/media';
import { useLibrary } from './media';
import { useEditor, usePlayhead } from './store';
import { MEDIA_DRAG_TYPE } from './Timeline';

const TRACK_NAMES: Record<TrackType, string> = { VIDEO: 'Vidéo', AUDIO: 'Audio', TEXT: 'Texte', IMAGE: 'Image', OVERLAY: 'Incrustation' };

/** Ajoute un clip au temps donné sur la première piste compatible et libre, ou crée une piste. */
export function placeClip(clip: Clip) {
  const { project, dispatch, select } = useEditor.getState();
  if (!project) return;
  const track = project.tracks.find((t) => !t.locked && trackAccepts(t.type, clip.type) && !overlaps(t, clip.start, clip.duration));
  const type: TrackType = clip.type === 'IMAGE' ? 'VIDEO' : clip.type;
  let cmd;
  if (track) cmd = new AddClipCommand(track.id, clip);
  else {
    const created = newTrack(project, type);
    cmd = new BatchCommand([new AddTrackCommand(created, type === 'AUDIO' ? project.tracks.length : 0), new AddClipCommand(created.id, clip)], 'Ajouter un clip');
  }
  if (dispatch(cmd)) select([clip.id]);
}
export function newTrack(project: EditorProject, type: TrackType): Track {
  const n = project.tracks.filter((t) => t.type === type).length + 1;
  return { id: createId('track'), type, name: `${TRACK_NAMES[type]} ${n}`, muted: false, locked: false, hidden: false, volume: 1, clips: [] };
}

function LibraryTab({ projectId }: { projectId: string }) {
  const { data, isPending } = useLibrary();
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const { uploads, start, dismiss } = useUploads(projectId);
  const items = (data?.items ?? []).filter((m) => m.type !== 'SUBTITLE' && (!type || m.type === type) && m.name.toLowerCase().includes(q.toLowerCase()));
  const add = (m: MediaItem) => placeClip(clipFromMedia(m, usePlayhead.getState().time));
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher" className="h-8 pl-8 text-xs" aria-label="Rechercher un média" />
        </div>
        <Select value={type} onChange={(e) => setType(e.target.value)} className="h-8 w-24 text-xs" aria-label="Type de média">
          <option value="">Tous</option><option value="VIDEO">Vidéo</option><option value="IMAGE">Image</option><option value="AUDIO">Audio</option><option value="EXPORT">Exports</option>
        </Select>
        <input ref={input} type="file" multiple className="hidden" accept="video/*,image/*,audio/*,.srt,.vtt" onChange={(e) => (e.target.files && start(e.target.files), (e.target.value = ''))} />
        <Button size="icon-sm" variant="secondary" onClick={() => input.current?.click()} aria-label="Importer des fichiers"><Upload /></Button>
      </div>
      <UploadList uploads={uploads} dismiss={dismiss} />
      <p className="text-[11px] text-faint">Glissez un média sur une piste, ou double-cliquez pour l'insérer à la tête de lecture.</p>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto pr-1" data-testid="editor-library">
        {isPending && <p className="col-span-2 text-xs text-muted">Chargement…</p>}
        {!isPending && !items.length && <p className="col-span-2 py-6 text-center text-xs text-muted">Aucun média. Importez des fichiers ou générez-en.</p>}
        {items.map((m) => {
          const ready = m.status === 'READY';
          return (
            <div
              key={m.id}
              draggable={ready}
              onDragStart={(e) => (e.dataTransfer.setData(MEDIA_DRAG_TYPE, m.id), (e.dataTransfer.effectAllowed = 'copy'))}
              onDoubleClick={() => ready && add(m)}
              onKeyDown={(e) => e.key === 'Enter' && ready && add(m)}
              tabIndex={0}
              role="button"
              aria-label={`Ajouter ${m.name}`}
              data-testid="editor-media-item"
              className={cn('overflow-hidden rounded-md border border-line bg-surface-2', ready ? 'cursor-grab hover:border-accent/60' : 'opacity-60')}
            >
              <MediaThumb media={m} className="aspect-video" />
              <div className="flex items-center gap-1 px-1.5 py-1">
                <span className="min-w-0 flex-1 truncate text-[11px]">{m.name}</span>
                {!ready && <StatusBadge status={m.status} />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TextTab() {
  const { data } = useLibrary();
  const [text, setText] = useState('Votre titre');
  const subtitles = data?.items.filter((m) => m.type === 'SUBTITLE' && m.status === 'READY') ?? [];
  const importSrt = async (m: MediaItem) => {
    const res = await fetch(m.url, { credentials: 'same-origin' });
    if (!res.ok) return void toast.error('Lecture du fichier de sous-titres impossible');
    const clips = cuesToClips(parseSubtitles(await res.text()), usePlayhead.getState().time);
    if (!clips.length) return void toast.error('Aucun sous-titre reconnu dans ce fichier');
    const { project, dispatch } = useEditor.getState();
    const track = newTrack(project!, 'TEXT');
    track.name = `Sous-titres — ${m.name}`;
    if (dispatch(new BatchCommand([new AddTrackCommand(track, 0), ...clips.map((c) => new AddClipCommand(track.id, c))], 'Importer des sous-titres'))) toast.success(`${clips.length} sous-titres importés`);
  };
  return (
    <div className="space-y-4">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} aria-label="Texte à insérer" />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" size="sm" onClick={() => placeClip(createTextClip(text || 'Titre', usePlayhead.getState().time))}><Heading /> Titre</Button>
        <Button variant="secondary" size="sm" onClick={() => placeClip(createTextClip(text || 'Sous-titre', usePlayhead.getState().time, 3, true))}><Captions /> Sous-titre</Button>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium">Fichiers SRT / VTT de la bibliothèque</p>
        {!subtitles.length ? <p className="text-xs text-muted">Importez un fichier .srt ou .vtt dans la bibliothèque.</p> : (
          <ul className="space-y-1">
            {subtitles.map((m) => (
              <li key={m.id} className="flex items-center gap-2 text-xs">
                <span className="flex-1 truncate">{m.name}</span>
                <Button size="sm" variant="ghost" onClick={() => void importSrt(m)}>Importer</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function LibraryPanel({ projectId }: { projectId: string }) {
  return (
    <Tabs defaultValue="media" className="flex h-full flex-col">
      <TabsList className="mb-3 w-full">
        <TabsTrigger value="media" className="flex-1">Médias</TabsTrigger>
        <TabsTrigger value="text" className="flex-1">Texte</TabsTrigger>
      </TabsList>
      <TabsContent value="media" className="min-h-0 flex-1"><LibraryTab projectId={projectId} /></TabsContent>
      <TabsContent value="text" className="min-h-0 flex-1 overflow-y-auto"><TextTab /></TabsContent>
    </Tabs>
  );
}

// ---------- Propriétés ----------

/** Champ numérique validé à la sortie du champ (une seule entrée d'historique par modification). */
function Num({ label, value, onCommit, min, max, step = 0.1, suffix }: { label: string; value: number; onCommit: (v: number) => void; min?: number; max?: number; step?: number; suffix?: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(Math.round(value * 1000) / 1000)), [value]);
  const commit = () => {
    const v = Number(draft);
    if (!Number.isFinite(v)) return setDraft(String(value));
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
    if (Math.abs(clamped - value) > 1e-6) onCommit(clamped);
    else setDraft(String(value));
  };
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted">{label}</span>
      <input type="number" value={draft} min={min} max={max} step={step} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} className="h-7 w-full rounded-md border border-line bg-surface-2 px-2 font-mono text-xs focus:border-accent focus:outline-none" />
      {suffix && <span className="text-faint">{suffix}</span>}
    </label>
  );
}

/** Curseur : aperçu local pendant le glisser, commande à la fin. */
function Range({ label, value, min, max, step, onCommit, format }: { label: string; value: number; min: number; max: number; step: number; onCommit: (v: number) => void; format?: (v: number) => string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && onCommit(draft);
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={draft} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} className="flex-1 accent-[var(--color-accent)]" />
      <span className="w-10 text-right font-mono text-faint">{format ? format(draft) : draft}</span>
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-b border-line pb-4">
      <h3 className="text-[10px] font-semibold tracking-[0.12em] text-faint uppercase">{title}</h3>
      {children}
    </section>
  );
}

const EFFECTS: { type: EffectType; label: string; min: number; max: number; step: number; def: number; toggle?: boolean }[] = [
  { type: 'brightness', label: 'Luminosité', min: -1, max: 1, step: 0.05, def: 0 },
  { type: 'contrast', label: 'Contraste', min: 0, max: 3, step: 0.05, def: 1 },
  { type: 'saturation', label: 'Saturation', min: 0, max: 3, step: 0.05, def: 1 },
  { type: 'blur', label: 'Flou', min: 0, max: 30, step: 0.5, def: 0 },
  { type: 'grayscale', label: 'Noir et blanc', min: 0, max: 1, step: 1, def: 0, toggle: true },
  { type: 'sepia', label: 'Sépia', min: 0, max: 1, step: 1, def: 0, toggle: true },
];

export function PropertiesPanel({ media }: { media: Map<string, MediaItem> }) {
  const project = useEditor((s) => s.project)!;
  const selection = useEditor((s) => s.selection);
  const dispatch = useEditor((s) => s.dispatch);
  if (selection.length !== 1) {
    return (
      <div className="space-y-4 text-xs">
        <p className="text-muted">{selection.length ? `${selection.length} clips sélectionnés — Suppr pour supprimer, glissez pour déplacer ensemble.` : 'Sélectionnez un clip pour modifier ses propriétés.'}</p>
        <Section title="Projet">
          <p className="text-muted">{project.settings.width}×{project.settings.height} · {project.settings.fps} i/s · {project.settings.aspectRatio}</p>
        </Section>
        <Section title="Raccourcis">
          <ul className="space-y-1 text-muted">
            {[['Espace', 'Lecture / pause'], ['S', 'Couper à la tête de lecture'], ['Suppr', 'Supprimer'], ['Ctrl+D', 'Dupliquer'], ['Ctrl+Z / Ctrl+Y', 'Annuler / rétablir'], ['← / →', 'Image précédente / suivante'], ['Maj+← / →', '± 1 seconde'], ['Ctrl+molette', 'Zoom'], ['Alt (glisser)', 'Désactiver l’aimantation']].map(([k, v]) => (
              <li key={k} className="flex justify-between gap-2"><kbd className="rounded bg-surface-3 px-1 font-mono">{k}</kbd><span>{v}</span></li>
            ))}
          </ul>
        </Section>
      </div>
    );
  }
  let found: ReturnType<typeof findClip> | null = null;
  try {
    found = findClip(project, selection[0]!);
  } catch {
    return null;
  }
  const { clip, track } = found;
  const m = clip.mediaId ? media.get(clip.mediaId) : undefined;
  const patch = (p: Parameters<typeof patchClipCommand>[1], label: string) => dispatch(patchClipCommand(clip.id, p, label));
  const props = (p: Partial<Clip['properties']>, label: string) => patch({ properties: { ...clip.properties, ...p } }, label);
  const timed = clip.type === 'VIDEO' || clip.type === 'AUDIO';
  const visual = clip.type !== 'AUDIO';
  const effect = (type: EffectType) => clip.effects.find((e) => e.type === type);
  const setEffect = (type: EffectType, value: number | null) => {
    const effects: ClipEffect[] = clip.effects.filter((e) => e.type !== type);
    if (value !== null) effects.push({ type, value });
    patch({ effects }, 'Modifier un filtre');
  };
  const transition = (position: 'in' | 'out') => clip.transitions.find((t) => t.position === position);
  const setTransition = (position: 'in' | 'out', type: string, duration: number) => {
    const transitions = clip.transitions.filter((t) => t.position !== position);
    if (type) transitions.push({ type: type as 'fade' | 'dissolve', position, duration });
    patch({ transitions }, 'Modifier une transition');
  };
  const crop = clip.properties.crop ?? { x: 0, y: 0, width: 1, height: 1 };

  return (
    <div className="space-y-4 text-xs" data-testid="clip-properties">
      <div>
        <p className="truncate text-sm font-medium">{clip.properties.label ?? m?.name ?? (clip.type === 'TEXT' ? 'Texte' : clip.type)}</p>
        <p className="text-muted">{TRACK_NAMES[clip.type]} · piste « {track.name} »{track.locked ? ' (verrouillée)' : ''}</p>
      </div>
      <Section title="Temps">
        <Num label="Début" value={clip.start} min={0} suffix="s" onCommit={(v) => patch({ start: v }, 'Déplacer un clip')} />
        <Num label="Durée" value={clip.duration} min={0.04} suffix="s" onCommit={(v) => patch(timed ? { duration: v, sourceEnd: clip.sourceStart + v * clip.speed } : { duration: v }, 'Modifier la durée')} />
        {timed && <Num label="Entrée source" value={clip.sourceStart} min={0} suffix="s" onCommit={(v) => patch({ sourceStart: v, sourceEnd: v + clip.duration * clip.speed }, 'Modifier le point d’entrée')} />}
        {timed && (
          <Num
            label="Vitesse"
            value={clip.speed}
            min={0.25}
            max={4}
            step={0.25}
            suffix="×"
            onCommit={(v) => {
              const span = (clip.sourceEnd ?? clip.sourceStart + clip.duration * clip.speed) - clip.sourceStart;
              patch({ speed: v, duration: span / v }, 'Modifier la vitesse');
            }}
          />
        )}
        {m?.duration != null && <p className="text-faint">Durée du média source : {fmtDuration(m.duration)}</p>}
      </Section>
      {clip.type === 'TEXT' && (
        <Section title="Texte">
          <TextEdit value={clip.properties.text ?? ''} onCommit={(text) => props({ text }, 'Modifier le texte')} />
          <Num label="Taille" value={clip.properties.fontSize ?? 64} min={8} max={400} step={1} suffix="px" onCommit={(v) => props({ fontSize: v }, 'Taille du texte')} />
          <label className="flex items-center gap-2"><span className="w-20 text-muted">Couleur</span><input type="color" value={clip.properties.color ?? '#ffffff'} onChange={(e) => props({ color: e.target.value }, 'Couleur du texte')} className="h-7 w-12 rounded border border-line bg-transparent" /></label>
          <label className="flex items-center gap-2">
            <span className="w-20 text-muted">Fond</span>
            <input type="checkbox" checked={Boolean(clip.properties.backgroundColor)} onChange={(e) => props({ backgroundColor: e.target.checked ? '#00000099' : undefined }, 'Fond du texte')} className="accent-[var(--color-accent)]" />
            {clip.properties.backgroundColor && <input type="color" value={clip.properties.backgroundColor.slice(0, 7)} onChange={(e) => props({ backgroundColor: `${e.target.value}99` }, 'Fond du texte')} className="h-7 w-12 rounded border border-line bg-transparent" />}
          </label>
          <label className="flex items-center gap-2"><span className="w-20 text-muted">Sous-titre</span><input type="checkbox" checked={Boolean(clip.properties.subtitle)} onChange={(e) => props({ subtitle: e.target.checked, y: e.target.checked ? 0.88 : 0.5 }, 'Style sous-titre')} className="accent-[var(--color-accent)]" /></label>
        </Section>
      )}
      {(timed || clip.type === 'VIDEO') && (
        <Section title="Audio">
          <Range label="Volume" value={clip.volume} min={0} max={2} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ volume: v }, 'Modifier le volume')} />
        </Section>
      )}
      <Section title="Fondus et transitions">
        <Num label="Fondu entrée" value={clip.fadeIn} min={0} max={clip.duration / 2} suffix="s" onCommit={(v) => patch({ fadeIn: v }, 'Fondu d’entrée')} />
        <Num label="Fondu sortie" value={clip.fadeOut} min={0} max={clip.duration / 2} suffix="s" onCommit={(v) => patch({ fadeOut: v }, 'Fondu de sortie')} />
        {visual && (['in', 'out'] as const).map((pos) => {
          const t = transition(pos);
          return (
            <div key={pos} className="flex items-center gap-2">
              <span className="w-20 shrink-0 text-muted">Transition {pos === 'in' ? 'entrée' : 'sortie'}</span>
              <Select value={t?.type ?? ''} onChange={(e) => setTransition(pos, e.target.value, t?.duration ?? 0.5)} className="h-7 flex-1 text-xs" aria-label={`Transition ${pos}`}>
                <option value="">Aucune</option><option value="fade">Fondu</option><option value="dissolve">Fondu enchaîné</option>
              </Select>
              {t && <input type="number" min={0.1} max={clip.duration / 2} step={0.1} defaultValue={t.duration} onBlur={(e) => Number(e.target.value) !== t.duration && setTransition(pos, t.type, Number(e.target.value))} className="h-7 w-14 rounded-md border border-line bg-surface-2 px-1 font-mono" aria-label="Durée de transition" />}
            </div>
          );
        })}
      </Section>
      {visual && (
        <>
          <Section title="Image">
            <Range label="Opacité" value={clip.opacity} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ opacity: v }, 'Opacité')} />
            <Range label="Échelle" value={clip.properties.scale ?? 1} min={0.1} max={4} step={0.05} format={(v) => `${v.toFixed(2)}×`} onCommit={(v) => props({ scale: v }, 'Échelle')} />
            <Range label="Rotation" value={clip.properties.rotation ?? 0} min={-180} max={180} step={1} format={(v) => `${v}°`} onCommit={(v) => props({ rotation: v }, 'Rotation')} />
            <Range label="Position X" value={clip.properties.x ?? 0.5} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ x: v }, 'Position')} />
            <Range label="Position Y" value={clip.properties.y ?? (clip.properties.subtitle ? 0.88 : 0.5)} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ y: v }, 'Position')} />
            {clip.type !== 'TEXT' && (
              <label className="flex items-center gap-2"><span className="w-20 text-muted">Ajustement</span>
                <Select value={clip.properties.fit ?? 'contain'} onChange={(e) => props({ fit: e.target.value as 'contain' | 'cover' }, 'Ajustement')} className="h-7 flex-1 text-xs"><option value="contain">Contenir</option><option value="cover">Remplir</option></Select>
              </label>
            )}
          </Section>
          {clip.type !== 'TEXT' && (
            <Section title="Recadrage">
              <Range label="Gauche" value={crop.x} min={0} max={0.9} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ crop: { ...crop, x: v, width: Math.min(crop.width, 1 - v) } }, 'Recadrer')} />
              <Range label="Haut" value={crop.y} min={0} max={0.9} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ crop: { ...crop, y: v, height: Math.min(crop.height, 1 - v) } }, 'Recadrer')} />
              <Range label="Largeur" value={crop.width} min={0.1} max={1 - crop.x} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ crop: { ...crop, width: v } }, 'Recadrer')} />
              <Range label="Hauteur" value={crop.height} min={0.1} max={1 - crop.y} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => props({ crop: { ...crop, height: v } }, 'Recadrer')} />
              {clip.properties.crop && <Button size="sm" variant="ghost" onClick={() => props({ crop: undefined }, 'Réinitialiser le recadrage')}>Réinitialiser</Button>}
            </Section>
          )}
          <Section title="Filtres">
            {EFFECTS.map((f) => {
              const e = effect(f.type);
              return f.toggle ? (
                <label key={f.type} className="flex items-center gap-2"><span className="w-20 text-muted">{f.label}</span><input type="checkbox" checked={Boolean(e)} onChange={(ev) => setEffect(f.type, ev.target.checked ? 1 : null)} className="accent-[var(--color-accent)]" /></label>
              ) : (
                <Range key={f.type} label={f.label} value={e?.value ?? f.def} min={f.min} max={f.max} step={f.step} format={(v) => v.toFixed(2)} onCommit={(v) => setEffect(f.type, v === f.def ? null : v)} />
              );
            })}
          </Section>
        </>
      )}
    </div>
  );
}

function TextEdit({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <Textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onCommit(draft)} aria-label="Contenu du texte" className="text-xs" />;
}

