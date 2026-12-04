import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useCan } from '@/lib/store';
import { pricingLabel, SyncErrors, type ModelsResponse } from './generate';

const CAPS = [
  ['textToVideo', 'Texte → vidéo'],
  ['imageToVideo', 'Image → vidéo'],
  ['videoToVideo', 'Vidéo → vidéo'],
  ['audioGeneration', 'Audio'],
  ['seed', 'Seed'],
  ['negativePrompt', 'Prompt négatif'],
] as const;

export function ModelsPage() {
  const qc = useQueryClient();
  const isAdmin = useCan('ADMIN');
  const [category, setCategory] = useState('');
  const [capability, setCapability] = useState('');
  const [search, setSearch] = useState('');
  const q = new URLSearchParams({ pageSize: '500', ...(category && { category }), ...(capability && { capability }), ...(search && { search }) });
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['models', 'list', q.toString()], queryFn: () => api<ModelsResponse>(`/ai/models?${q}`), placeholderData: keepPreviousData });
  const refresh = useMutation({
    mutationFn: () => api<{ synced: Record<string, number>; errors: { provider: string; message: string }[] }>('/ai/models/refresh', { method: 'POST' }),
    onSuccess: () => (toast.success('Catalogue synchronisé'), qc.invalidateQueries({ queryKey: ['models'] })),
  });
  return (
    <Page wide>
      <PageHeader
        title="Modèles IA"
        description="Catalogue synchronisé depuis les fournisseurs connectés ; rien n'est inventé ni codé en dur."
        actions={isAdmin && <Button variant="secondary" onClick={() => refresh.mutate()} loading={refresh.isPending}><RefreshCw /> Synchroniser</Button>}
      />
      <div className="mb-5 flex flex-wrap gap-3">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input className="pl-9" placeholder="Nom, éditeur, identifiant…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Rechercher un modèle" />
        </div>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-40" aria-label="Catégorie">
          <option value="">Toutes catégories</option>
          <option value="VIDEO">Vidéo</option>
          <option value="IMAGE">Image</option>
          <option value="TEXT">Texte</option>
          <option value="AUDIO">Audio</option>
        </Select>
        <Select value={capability} onChange={(e) => setCapability(e.target.value)} className="w-48" aria-label="Capacité">
          <option value="">Toutes capacités</option>
          {CAPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
      </div>
      <SyncErrors errors={data?.syncErrors} />
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {isPending ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>
      ) : !data?.items.length ? (
        <EmptyState icon={Cpu} title="Aucun modèle" description="Aucun modèle ne correspond, ou aucun fournisseur n'est connecté." action={<Button size="sm" asChild><Link to="/settings?tab=providers">Fournisseurs IA</Link></Button>} />
      ) : (
        <>
          <p className="mb-3 text-xs text-muted">{data.total} modèle(s)</p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="model-list">
            {data.items.map((m) => (
              <Card key={m.id} className="p-4">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{m.name}</p>
                    <p className="truncate font-mono text-[11px] text-faint">{m.externalId}</p>
                  </div>
                  <Badge tone={m.category === 'VIDEO' ? 'accent' : m.category === 'IMAGE' ? 'electric' : 'neutral'}>{m.category}</Badge>
                </div>
                {m.description && <p className="mt-2 line-clamp-2 text-xs text-muted">{m.description}</p>}
                <div className="mt-3 flex flex-wrap gap-1">
                  {CAPS.filter(([k]) => m.capabilities[k]).map(([k, l]) => <Badge key={k}>{l}</Badge>)}
                  {m.capabilities.maxDuration && <Badge>≤ {m.capabilities.maxDuration} s</Badge>}
                  {m.status === 'deprecated' && <Badge tone="warning">Obsolète</Badge>}
                </div>
                <p className="mt-3 text-xs text-muted">{m.provider.name} · {m.vendor} · {pricingLabel(m)}</p>
              </Card>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
