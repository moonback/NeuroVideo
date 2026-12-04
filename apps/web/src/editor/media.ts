import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, type MediaItem, type Paginated } from '@/lib/api';
import { useEditor } from './store';

/** Bibliothèque de l'organisation (les médias prêts sont utilisables dans la timeline). */
export function useLibrary() {
  return useQuery({ queryKey: ['media', 'editor-library'], queryFn: () => api<Paginated<MediaItem>>('/media?pageSize=100') });
}

/**
 * Dictionnaire id → média pour tous les clips du projet : la bibliothèque couvre le cas courant,
 * les médias plus anciens sont chargés individuellement.
 */
export function useMediaMap(): Map<string, MediaItem> {
  const { data: library } = useLibrary();
  const project = useEditor((s) => s.project);
  const ids = useMemo(() => [...new Set(project?.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)).filter((x): x is string => Boolean(x)) ?? [])], [project]);
  const known = new Set(library?.items.map((m) => m.id));
  const missing = library ? ids.filter((id) => !known.has(id)) : [];
  const extra = useQueries({ queries: missing.map((id) => ({ queryKey: ['media', id], queryFn: () => api<MediaItem>(`/media/${id}`), staleTime: 60_000 })) });
  const extraItems = extra.map((q) => q.data).filter((m): m is MediaItem => Boolean(m));
  return useMemo(() => new Map([...(library?.items ?? []), ...extraItems].map((m) => [m.id, m])), [library, extraItems.map((m) => m.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
}
