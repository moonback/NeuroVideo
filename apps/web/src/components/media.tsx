import { useQuery } from '@tanstack/react-query';
import { AudioLines, Check, FileText, Film, Image as ImageIcon, Images } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, type MediaItem, type Paginated } from '@/lib/api';
import { cn, fmtDuration } from '@/lib/format';
import { Button, Dialog, DialogContent, DialogTrigger, EmptyState, Skeleton } from './ui';

const TYPE_ICON = { VIDEO: Film, EXPORT: Film, IMAGE: ImageIcon, AUDIO: AudioLines, SUBTITLE: FileText } as const;

/** Vignette d'un média : miniature générée par le worker, sinon icône du type. */
export function MediaThumb({ media, className }: { media: MediaItem; className?: string }) {
  const Icon = TYPE_ICON[media.type];
  return (
    <div className={cn('relative grid place-items-center overflow-hidden bg-surface-3', className)}>
      {media.thumbnailUrl ? (
        <img src={media.thumbnailUrl} alt="" loading="lazy" className="size-full object-cover" draggable={false} />
      ) : (
        <Icon className="size-5 text-faint" />
      )}
      {media.duration != null && <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 font-mono text-[10px] text-white">{fmtDuration(media.duration)}</span>}
    </div>
  );
}

/** Sélecteur de médias de la bibliothèque (filtré par type). */
export function MediaPicker({
  trigger,
  types,
  max = 1,
  title = 'Choisir dans la bibliothèque',
  onPick,
}: {
  trigger: ReactNode;
  types: MediaItem['type'][];
  max?: number;
  title?: string;
  onPick: (items: MediaItem[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<MediaItem[]>([]);
  const { data, isPending } = useQuery({
    queryKey: ['media', 'picker', types.join(',')],
    queryFn: async () => {
      const pages = await Promise.all(types.map((t) => api<Paginated<MediaItem>>(`/media?type=${t}&pageSize=100`)));
      return pages.flatMap((p) => p.items).filter((m) => m.status === 'READY');
    },
    enabled: open,
  });
  const toggle = (m: MediaItem) =>
    setSelected((s) => (s.some((x) => x.id === m.id) ? s.filter((x) => x.id !== m.id) : max === 1 ? [m] : s.length < max ? [...s, m] : s));
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), o || setSelected([]))}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent title={title} description={max > 1 ? `Jusqu'à ${max} éléments.` : undefined} className="max-w-3xl">
        <div className="mt-4 max-h-[60vh] overflow-y-auto">
          {isPending ? (
            <div className="grid grid-cols-4 gap-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="aspect-video" />)}</div>
          ) : !data?.length ? (
            <EmptyState icon={Images} title="Aucun média compatible" description="Importez ou générez des médias dans la bibliothèque." />
          ) : (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {data.map((m) => {
                const on = selected.some((x) => x.id === m.id);
                return (
                  <button key={m.id} type="button" onClick={() => toggle(m)} aria-pressed={on} className={cn('overflow-hidden rounded-lg border text-left transition', on ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-faint')}>
                    <div className="relative">
                      <MediaThumb media={m} className="aspect-video" />
                      {on && <span className="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full bg-accent"><Check className="size-3 text-white" /></span>}
                    </div>
                    <p className="truncate px-2 py-1.5 text-xs">{m.name}</p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>Annuler</Button>
          <Button disabled={!selected.length} onClick={() => (onPick(selected), setOpen(false), setSelected([]))}>Ajouter ({selected.length})</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
