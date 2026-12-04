import type { StoryboardContent } from '@neurovideo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutGrid, ScrollText, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, Progress, Select, Skeleton, StatusBadge, Textarea } from '@/components/ui';
import { api, type Generation, type Paginated, type Project } from '@/lib/api';
import { fmtDuration, timeAgo } from '@/lib/format';
import { useCan } from '@/lib/store';
import { SyncErrors, useModels } from './generate';

function ScriptResult({ g }: { g: Generation }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const sb = (g.result as { storyboard?: StoryboardContent } | null)?.storyboard;
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/storyboards/from-generation', { body: { generationId: g.id } }),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['storyboards'] });
      navigate(`/storyboards/${s.id}`);
    },
  });
  const active = ['PENDING', 'QUEUED', 'PROCESSING'].includes(g.status);
  return (
    <Card className="p-5" data-testid="script-card" data-status={g.status}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{sb?.title || g.prompt.slice(0, 80)}</p>
          <p className="text-xs text-muted">{g.model?.name ?? '—'} · {timeAgo(g.createdAt)} · {g.actualCredits ?? g.estimatedCredits} crédits</p>
        </div>
        <StatusBadge status={g.status} />
      </div>
      {active && <Progress value={g.progress} className="mt-3" />}
      {g.error && <p className="mt-2 text-sm text-danger">{g.error}</p>}
      {sb && (
        <>
          {sb.concept && <p className="mt-3 text-sm text-muted">{sb.concept}</p>}
          <ol className="mt-3 space-y-1.5 text-sm">
            {sb.scenes.map((s, i) => (
              <li key={s.id} className="flex gap-3 rounded-lg bg-surface-2 px-3 py-2">
                <span className="font-mono text-xs text-faint">{String(i + 1).padStart(2, '0')}</span>
                <span className="flex-1">{s.title || s.description}</span>
                <span className="text-xs text-muted">{fmtDuration(s.duration)}</span>
              </li>
            ))}
          </ol>
          {sb.script && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted">Script complet</summary>
              <p className="mt-2 whitespace-pre-wrap">{sb.script}</p>
            </details>
          )}
          <div className="mt-4 flex justify-end">
            <Button onClick={() => create.mutate()} loading={create.isPending}><LayoutGrid /> Créer le storyboard</Button>
          </div>
        </>
      )}
    </Card>
  );
}

export function ScriptsPage() {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const { data: models, isPending } = useModels('TEXT');
  const { data: projects } = useQuery({ queryKey: ['projects', 'all'], queryFn: () => api<Paginated<Project>>('/projects?pageSize=100') });
  const { data: scripts } = useQuery({ queryKey: ['generations', 'scripts'], queryFn: () => api<Paginated<Generation>>('/generations?type=SCRIPT&pageSize=10') });
  const [modelId, setModelId] = useState('');
  const [idea, setIdea] = useState('');
  const [targetDuration, setTargetDuration] = useState(30);
  const [tone, setTone] = useState('');
  const [language, setLanguage] = useState<'fr' | 'en'>('fr');
  const [projectId, setProjectId] = useState('');
  useEffect(() => {
    if (!modelId && models?.items[0]) setModelId(models.items[0].id);
  }, [models, modelId]);
  const submit = useMutation({
    mutationFn: () => api<Generation>('/ai/generate/script', { body: { modelId, idea, targetDuration, language, ...(tone && { tone }), ...(projectId && { projectId }), idempotencyKey: crypto.randomUUID() } }),
    onSuccess: (g) => {
      toast.success(`Écriture lancée — ${g.estimatedCredits} crédits réservés`);
      void qc.invalidateQueries({ queryKey: ['generations'] });
      void qc.invalidateQueries({ queryKey: ['credits'] });
    },
  });

  return (
    <Page wide>
      <PageHeader title="Scripts IA" description="De l'idée au script découpé en scènes, prêt à devenir un storyboard." />
      <div className="grid gap-6 xl:grid-cols-[440px_minmax(0,1fr)]">
        <Card className="h-fit p-6">
          {isPending ? (
            <Skeleton className="h-80" />
          ) : !canEdit ? (
            <EmptyState icon={ScrollText} title="Lecture seule" description="Votre rôle ne permet pas de lancer des générations." />
          ) : !models?.items.length ? (
            <>
              <SyncErrors errors={models?.syncErrors} />
              <EmptyState icon={ScrollText} title="Aucun modèle texte disponible" description="Configurez un fournisseur IA pour accéder aux modèles." action={<Button asChild size="sm"><Link to="/settings?tab=providers">Configurer</Link></Button>} />
            </>
          ) : (
            <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), submit.mutate())}>
              <SyncErrors errors={models.syncErrors} />
              <Field label="Modèle" htmlFor="smodel">
                <Select id="smodel" value={modelId} onChange={(e) => setModelId(e.target.value)}>
                  {models.items.map((m) => <option key={m.id} value={m.id}>{m.name} — {m.vendor}</option>)}
                </Select>
              </Field>
              <Field label="Votre idée" htmlFor="idea">
                <Textarea id="idea" rows={6} value={idea} onChange={(e) => setIdea(e.target.value)} minLength={10} maxLength={4000} required placeholder="Ex. Une publicité de 30 secondes pour une gourde isotherme, ton énergique, public sportif…" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Durée cible (s)" htmlFor="tdur"><Input id="tdur" type="number" min={5} max={600} value={targetDuration} onChange={(e) => setTargetDuration(Number(e.target.value))} /></Field>
                <Field label="Langue" htmlFor="lang">
                  <Select id="lang" value={language} onChange={(e) => setLanguage(e.target.value as 'fr' | 'en')}><option value="fr">Français</option><option value="en">English</option></Select>
                </Field>
              </div>
              <Field label="Ton" htmlFor="tone"><Input id="tone" value={tone} onChange={(e) => setTone(e.target.value)} placeholder="Inspirant, humoristique, sobre…" maxLength={100} /></Field>
              <Field label="Projet" htmlFor="sproj">
                <Select id="sproj" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">Aucun</option>
                  {projects?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Button type="submit" className="w-full" loading={submit.isPending} disabled={idea.trim().length < 10 || !modelId}><Sparkles /> Écrire le script</Button>
            </form>
          )}
        </Card>
        <div className="space-y-4">
          <CardHeader title="Scripts récents" icon={ScrollText} />
          {!scripts?.items.length ? <EmptyState icon={ScrollText} title="Aucun script" description="Vos scripts générés apparaîtront ici." /> : scripts.items.map((g) => <ScriptResult key={g.id} g={g} />)}
        </div>
      </div>
    </Page>
  );
}
