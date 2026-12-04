import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Clapperboard, History } from 'lucide-react';
import { useState } from 'react';
import { Page } from '@/components/layout';
import { EmptyState, ErrorState, PageHeader, Pager, Select, Skeleton, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { api, type Generation, type Paginated, type RenderJob } from '@/lib/api';
import { fmtDate, fmtDuration } from '@/lib/format';
import { GenerationCard } from './generate';

function Generations() {
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const q = new URLSearchParams({ page: String(page), pageSize: '20', ...(type && { type }), ...(status && { status }) });
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['generations', 'history', q.toString()], queryFn: () => api<Paginated<Generation>>(`/generations?${q}`), placeholderData: keepPreviousData });
  return (
    <>
      <div className="mb-4 flex gap-3">
        <Select value={type} onChange={(e) => (setType(e.target.value), setPage(1))} className="w-44" aria-label="Type">
          <option value="">Tous les types</option>
          <option value="VIDEO">Vidéo</option>
          <option value="IMAGE">Image</option>
          <option value="SCRIPT">Script</option>
          <option value="STORYBOARD">Scène</option>
        </Select>
        <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="w-44" aria-label="Statut">
          <option value="">Tous les statuts</option>
          {['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'].map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
      </div>
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {isPending ? <Skeleton className="h-64" /> : !data?.items.length ? <EmptyState icon={History} title="Aucune génération" /> : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="generation-history">{data.items.map((g) => <GenerationCard key={g.id} g={g} />)}</div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

function Renders() {
  const [page, setPage] = useState(1);
  const { data, isPending } = useQuery({ queryKey: ['renders', page], queryFn: () => api<Paginated<RenderJob & { project?: { name: string } }>>(`/render?page=${page}&pageSize=20`), placeholderData: keepPreviousData });
  if (isPending) return <Skeleton className="h-64" />;
  if (!data?.items.length) return <EmptyState icon={Clapperboard} title="Aucun export" description="Exportez un projet depuis l'éditeur." />;
  return (
    <>
      <div className="overflow-hidden rounded-xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface-2 text-left text-xs text-muted">
            <tr><th className="px-4 py-2.5">Projet</th><th>Résolution</th><th>Statut</th><th>Durée</th><th>Temps de rendu</th><th>Date</th><th /></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.items.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2.5">{r.project?.name ?? r.projectId}</td>
                <td>{r.resolution}</td>
                <td><StatusBadge status={r.status} />{r.status === 'PROCESSING' && <span className="ml-2 text-xs text-muted">{r.progress} %</span>}</td>
                <td>{fmtDuration(r.durationSeconds)}</td>
                <td>{r.renderTimeMs ? fmtDuration(r.renderTimeMs / 1000) : '—'}</td>
                <td className="text-muted">{fmtDate(r.createdAt)}</td>
                <td className="pr-4 text-right">{r.outputUrl && <a className="text-accent hover:underline" href={r.outputUrl} download>Télécharger</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
    </>
  );
}

export function HistoryPage() {
  return (
    <Page wide>
      <PageHeader title="Historique" description="Toutes les générations IA et les exports de l'organisation." />
      <Tabs defaultValue="generations">
        <TabsList className="mb-5">
          <TabsTrigger value="generations">Générations</TabsTrigger>
          <TabsTrigger value="renders">Exports</TabsTrigger>
        </TabsList>
        <TabsContent value="generations"><Generations /></TabsContent>
        <TabsContent value="renders"><Renders /></TabsContent>
      </Tabs>
    </Page>
  );
}
