import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FolderPlus, Images, Search, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { MediaThumb } from '@/components/media';
import { Badge, Button, Card, ConfirmDialog, Dialog, DialogContent, EmptyState, ErrorState, Field, Input, PageHeader, Pager, Progress, Select, Skeleton, StatusBadge } from '@/components/ui';
import { api, uploadFile, type MediaItem, type Paginated } from '@/lib/api';
import { cn, fmtBytes, fmtDate, fmtDuration } from '@/lib/format';
import { useCan } from '@/lib/store';

interface Collection {
  id: string;
  name: string;
  _count: { items: number };
}
const TYPES = [
  { value: '', label: 'Tous' },
  { value: 'VIDEO', label: 'Vidéos' },
  { value: 'IMAGE', label: 'Images' },
  { value: 'AUDIO', label: 'Audio' },
  { value: 'SUBTITLE', label: 'Sous-titres' },
  { value: 'EXPORT', label: 'Exports' },
];
const ACCEPT = 'video/mp4,video/quicktime,video/webm,image/png,image/jpeg,image/webp,image/gif,audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/flac,.srt,.vtt,.m4a';

interface UploadItem {
  id: string;
  name: string;
  progress: number;
  error?: string;
}

export function useUploads(projectId?: string) {
  const qc = useQueryClient();
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const start = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const id = crypto.randomUUID();
      setUploads((u) => [...u, { id, name: file.name, progress: 0 }]);
      uploadFile(file, { projectId, onProgress: (progress) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x))) })
        .then(() => {
          setUploads((u) => u.filter((x) => x.id !== id));
          toast.success(`${file.name} importé — analyse en cours`);
          void qc.invalidateQueries({ queryKey: ['media'] });
        })
        .catch((e: Error) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, error: e.message } : x))));
    }
  };
  const dismiss = (id: string) => setUploads((u) => u.filter((x) => x.id !== id));
  return { uploads, start, dismiss };
}

export function UploadList({ uploads, dismiss }: { uploads: UploadItem[]; dismiss: (id: string) => void }) {
  if (!uploads.length) return null;
  return (
    <ul className="space-y-2" aria-live="polite">
      {uploads.map((u) => (
        <li key={u.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate">{u.name}</span>
          {u.error ? <span className="text-xs text-danger">{u.error}</span> : <Progress value={u.progress} className="w-32" />}
          {u.error && <Button size="icon-sm" variant="ghost" onClick={() => dismiss(u.id)} aria-label="Fermer"><X /></Button>}
        </li>
      ))}
    </ul>
  );
}

function MediaDetails({ media, collections, onClose }: { media: MediaItem; collections: Collection[]; onClose: () => void }) {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const { data: full } = useQuery({ queryKey: ['media', media.id], queryFn: () => api<MediaItem & { collectionIds: string[] }>(`/media/${media.id}`) });
  const [name, setName] = useState(media.name);
  const [tags, setTags] = useState(media.tags.join(', '));
  const [cols, setCols] = useState<string[] | null>(null);
  const selectedCols = cols ?? full?.collectionIds ?? [];
  const save = useMutation({
    mutationFn: () => api(`/media/${media.id}`, { method: 'PATCH', body: { name, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), collectionIds: selectedCols } }),
    onSuccess: () => {
      toast.success('Média mis à jour');
      void qc.invalidateQueries({ queryKey: ['media'] });
      void qc.invalidateQueries({ queryKey: ['collections'] });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/media/${media.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Média supprimé');
      void qc.invalidateQueries({ queryKey: ['media'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={media.name} className="max-w-3xl">
        <div className="mt-4 grid gap-5 md:grid-cols-[1fr_260px]">
          <div className="overflow-hidden rounded-lg bg-black">
            {media.type === 'VIDEO' || media.type === 'EXPORT' ? (
              <video src={media.url} controls className="max-h-[50vh] w-full" poster={media.thumbnailUrl ?? undefined} />
            ) : media.type === 'IMAGE' ? (
              <img src={media.url} alt={media.name} className="max-h-[50vh] w-full object-contain" />
            ) : media.type === 'AUDIO' ? (
              <div className="p-4">
                {media.thumbnailUrl && <img src={media.thumbnailUrl} alt="" className="mb-3 w-full" />}
                <audio src={media.url} controls className="w-full" />
              </div>
            ) : (
              <p className="p-6 text-sm text-muted">Fichier de sous-titres — utilisable dans l'éditeur.</p>
            )}
          </div>
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-muted">Type</dt><dd>{media.type}</dd>
              <dt className="text-muted">Source</dt><dd>{media.source === 'UPLOAD' ? 'Import' : media.source === 'GENERATION' ? 'IA' : 'Export'}</dd>
              <dt className="text-muted">Taille</dt><dd>{fmtBytes(media.size)}</dd>
              {media.duration != null && <><dt className="text-muted">Durée</dt><dd>{fmtDuration(media.duration)}</dd></>}
              {media.width && <><dt className="text-muted">Dimensions</dt><dd>{media.width}×{media.height}</dd></>}
              <dt className="text-muted">Ajouté</dt><dd>{fmtDate(media.createdAt)}</dd>
            </dl>
            {canEdit && (
              <>
                <Field label="Nom" htmlFor="mname"><Input id="mname" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></Field>
                <Field label="Tags" htmlFor="mtags" hint="Séparés par des virgules"><Input id="mtags" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
                {!!collections.length && (
                  <fieldset>
                    <legend className="mb-1.5 text-xs font-medium">Collections</legend>
                    <div className="flex flex-wrap gap-1.5">
                      {collections.map((c) => {
                        const on = selectedCols.includes(c.id);
                        return (
                          <button key={c.id} type="button" aria-pressed={on} onClick={() => setCols(on ? selectedCols.filter((x) => x !== c.id) : [...selectedCols, c.id])} className={cn('rounded-md border px-2 py-0.5 text-xs', on ? 'border-accent bg-accent/15 text-accent' : 'border-line text-muted')}>
                            {c.name}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
              </>
            )}
          </div>
        </div>
        <div className="mt-6 flex items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button variant="secondary" asChild><a href={media.url} download={media.name}><Download /> Télécharger</a></Button>
            {canEdit && (
              <ConfirmDialog title="Supprimer ce média ?" description="Il disparaîtra de la bibliothèque. Les exports déjà produits restent intacts." confirmLabel="Supprimer" onConfirm={() => remove.mutate()} trigger={<Button variant="danger"><Trash2 /> Supprimer</Button>} />
            )}
          </div>
          {canEdit && <Button onClick={() => save.mutate()} loading={save.isPending}>Enregistrer</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function MediaPage() {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? '';
  const search = params.get('search') ?? '';
  const collectionId = params.get('collection') ?? '';
  const sort = params.get('sort') ?? 'createdAt';
  const pageNum = Number(params.get('page') ?? 1);
  const [selected, setSelected] = useState<MediaItem | null>(null);
  const [dragging, setDragging] = useState(false);
  const [newCol, setNewCol] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const { uploads, start, dismiss } = useUploads();
  const update = (patch: Record<string, string>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
      if (!('page' in patch)) p.delete('page');
      p.delete('upload');
      return p;
    });
  useEffect(() => {
    if (params.get('upload') && canEdit) fileInput.current?.click();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const query = new URLSearchParams({ page: String(pageNum), pageSize: '30', sort, order: sort === 'name' ? 'asc' : 'desc', ...(type && { type }), ...(search && { search }), ...(collectionId && { collectionId }) });
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['media', 'list', query.toString()], queryFn: () => api<Paginated<MediaItem>>(`/media?${query}`), placeholderData: keepPreviousData });
  const { data: collections = [] } = useQuery({ queryKey: ['collections'], queryFn: () => api<Collection[]>('/media/collections') });
  const createCol = useMutation({
    mutationFn: () => api('/media/collections', { body: { name: newCol } }),
    onSuccess: () => (setNewCol(''), qc.invalidateQueries({ queryKey: ['collections'] })),
  });
  const deleteCol = useMutation({
    mutationFn: (id: string) => api(`/media/collections/${id}`, { method: 'DELETE' }),
    onSuccess: () => (update({ collection: '' }), qc.invalidateQueries({ queryKey: ['collections'] })),
  });

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (canEdit && e.dataTransfer.files.length) start(e.dataTransfer.files);
  };

  return (
    <Page wide>
      <PageHeader
        title="Bibliothèque média"
        description="Vidéos, images, audio et sous-titres de l'organisation."
        actions={canEdit && (
          <>
            <input ref={fileInput} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => (e.target.files && start(e.target.files), (e.target.value = ''))} data-testid="media-upload-input" />
            <Button onClick={() => fileInput.current?.click()}><Upload /> Importer</Button>
          </>
        )}
      />
      <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="space-y-1">
          <p className="mb-2 px-2 text-[10px] font-semibold tracking-[0.12em] text-faint uppercase">Collections</p>
          <button onClick={() => update({ collection: '' })} className={cn('flex w-full rounded-lg px-2.5 py-1.5 text-left text-sm', !collectionId ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2')}>Tous les médias</button>
          {collections.map((c) => (
            <div key={c.id} className={cn('group flex items-center rounded-lg', collectionId === c.id ? 'bg-surface-2' : 'hover:bg-surface-2')}>
              <button onClick={() => update({ collection: c.id })} className={cn('flex-1 truncate px-2.5 py-1.5 text-left text-sm', collectionId === c.id ? 'text-fg' : 'text-muted')}>
                {c.name} <span className="text-faint">· {c._count.items}</span>
              </button>
              {canEdit && (
                <ConfirmDialog title="Supprimer la collection ?" description="Les médias ne sont pas supprimés." onConfirm={() => deleteCol.mutate(c.id)} trigger={<button className="px-2 text-faint opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100" aria-label={`Supprimer la collection ${c.name}`}><Trash2 className="size-3.5" /></button>} />
              )}
            </div>
          ))}
          {canEdit && (
            <form className="flex gap-1 pt-2" onSubmit={(e) => (e.preventDefault(), newCol.trim() && createCol.mutate())}>
              <Input value={newCol} onChange={(e) => setNewCol(e.target.value)} placeholder="Nouvelle collection" className="h-8 text-xs" aria-label="Nom de la nouvelle collection" />
              <Button size="icon-sm" variant="secondary" type="submit" aria-label="Créer la collection"><FolderPlus /></Button>
            </form>
          )}
        </aside>
        <div onDragOver={(e) => (e.preventDefault(), canEdit && setDragging(true))} onDragLeave={() => setDragging(false)} onDrop={onDrop} className={cn('relative rounded-xl transition', dragging && 'ring-2 ring-accent ring-offset-4 ring-offset-bg')}>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="flex rounded-lg border border-line bg-surface p-0.5" role="tablist" aria-label="Type de média">
              {TYPES.map((t) => (
                <button key={t.value} role="tab" aria-selected={type === t.value} onClick={() => update({ type: t.value })} className={cn('rounded-md px-3 py-1 text-sm', type === t.value ? 'bg-surface-3 text-fg' : 'text-muted hover:text-fg')}>{t.label}</button>
              ))}
            </div>
            <div className="relative min-w-48 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
              <Input className="pl-9" placeholder="Rechercher par nom" defaultValue={search} onChange={(e) => update({ search: e.target.value })} aria-label="Rechercher un média" />
            </div>
            <Select value={sort} onChange={(e) => update({ sort: e.target.value })} className="w-44" aria-label="Trier">
              <option value="createdAt">Plus récents</option>
              <option value="name">Nom</option>
              <option value="size">Taille</option>
              <option value="duration">Durée</option>
            </Select>
          </div>
          <UploadList uploads={uploads} dismiss={dismiss} />
          {error && <ErrorState error={error} onRetry={() => refetch()} />}
          {isPending ? (
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="aspect-[4/3]" />)}</div>
          ) : !data?.items.length ? (
            <div className="mt-4">
              <EmptyState icon={Images} title="Aucun média" description={canEdit ? 'Glissez-déposez des fichiers ici ou utilisez « Importer ».' : 'La bibliothèque est vide.'} />
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5" data-testid="media-grid">
              {data.items.map((m) => (
                <button key={m.id} onClick={() => setSelected(m)} className="group overflow-hidden rounded-xl border border-line bg-surface text-left transition hover:border-accent/50" data-testid="media-item">
                  <MediaThumb media={m} className="aspect-video transition group-hover:brightness-110" />
                  <div className="space-y-1 p-2.5">
                    <p className="truncate text-sm">{m.name}</p>
                    <div className="flex items-center gap-1.5">
                      {m.status !== 'READY' ? <StatusBadge status={m.status} /> : <Badge>{m.type}</Badge>}
                      {m.source === 'GENERATION' && <Badge tone="accent">IA</Badge>}
                      <span className="ml-auto text-[11px] text-faint">{fmtBytes(m.size)}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(n) => update({ page: String(n) })} />}
        </div>
      </div>
      {selected && <MediaDetails media={selected} collections={collections} onClose={() => setSelected(null)} />}
      {dragging && <Card className="pointer-events-none fixed right-6 bottom-6 z-50 px-4 py-3 text-sm">Déposez pour importer</Card>}
    </Page>
  );
}
