import type { StoryboardContent, StoryboardScene } from '@neurovideo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Film, ImagePlus, LayoutGrid, Plus, RefreshCw, Save, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Button, Card, ConfirmDialog, Dialog, DialogContent, DialogTrigger, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { api, type Paginated } from '@/lib/api';
import { fmtDuration, timeAgo } from '@/lib/format';
import { useCan } from '@/lib/store';
import { useModels } from './generate';

interface StoryboardSummary {
  id: string;
  title: string;
  projectId: string | null;
  sceneCount: number;
  totalDuration: number;
  updatedAt: string;
}
interface Storyboard {
  id: string;
  title: string;
  projectId: string | null;
  content: StoryboardContent;
  updatedAt: string;
}

export function StoryboardsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const [title, setTitle] = useState('');
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['storyboards'], queryFn: () => api<Paginated<StoryboardSummary>>('/storyboards?pageSize=100') });
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/storyboards', { body: { title } }),
    onSuccess: (s) => (void qc.invalidateQueries({ queryKey: ['storyboards'] }), navigate(`/storyboards/${s.id}`)),
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/storyboards/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['storyboards'] }) });
  return (
    <Page>
      <PageHeader
        title="Storyboards"
        description="Découpez vos vidéos en scènes, puis générez images et plans scène par scène."
        actions={canEdit && (
          <>
            <Button variant="secondary" asChild><Link to="/scripts"><Wand2 /> Depuis un script IA</Link></Button>
            <Dialog>
              <DialogTrigger asChild><Button><Plus /> Storyboard vide</Button></DialogTrigger>
              <DialogContent title="Nouveau storyboard">
                <form className="mt-4 space-y-4" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
                  <Field label="Titre" htmlFor="sbt"><Input id="sbt" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus /></Field>
                  <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!title.trim()}>Créer</Button></div>
                </form>
              </DialogContent>
            </Dialog>
          </>
        )}
      />
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-32" />)}</div>
      ) : !data?.items.length ? (
        <EmptyState icon={LayoutGrid} title="Aucun storyboard" description="Générez un script IA ou partez d'un storyboard vide." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.items.map((s) => (
            <Card key={s.id} className="flex flex-col p-5 transition hover:border-accent/40">
              <Link to={`/storyboards/${s.id}`} className="flex-1">
                <LayoutGrid className="size-5 text-accent" />
                <p className="mt-3 font-medium">{s.title}</p>
                <p className="mt-1 text-xs text-muted">{s.sceneCount} scènes · {fmtDuration(s.totalDuration)} · {timeAgo(s.updatedAt)}</p>
              </Link>
              {canEdit && (
                <div className="mt-3 flex justify-end">
                  <ConfirmDialog title="Supprimer le storyboard ?" description={`« ${s.title} » sera supprimé.`} confirmLabel="Supprimer" onConfirm={() => remove.mutate(s.id)} trigger={<Button size="icon-sm" variant="ghost" aria-label={`Supprimer ${s.title}`}><Trash2 /></Button>} />
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}

const newScene = (order: number): StoryboardScene => ({
  id: crypto.randomUUID().slice(0, 12),
  order,
  title: `Scène ${order + 1}`,
  duration: 5,
  description: '',
  camera: '',
  lighting: '',
  narration: '',
  videoPrompt: '',
  imagePrompt: '',
  transition: 'cut',
  sound: '',
  subtitle: '',
  imageMediaId: null,
  videoMediaId: null,
});

/** Lance une génération pour une scène (texte, image ou vidéo) avec un modèle choisi dans le catalogue réel. */
function SceneAction({ storyboardId, scene, kind, disabled }: { storyboardId: string; scene: StoryboardScene; kind: 'regenerate' | 'image' | 'video'; disabled: boolean }) {
  const qc = useQueryClient();
  const category = kind === 'regenerate' ? 'TEXT' : kind === 'image' ? 'IMAGE' : 'VIDEO';
  const { data: models } = useModels(category);
  const [modelId, setModelId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [open, setOpen] = useState(false);
  const run = useMutation({
    mutationFn: () => api(`/storyboards/${storyboardId}/scenes/${scene.id}/${kind}`, { body: { modelId: modelId || models?.items[0]?.id, ...(kind === 'regenerate' && instructions ? { instructions } : {}), ...(kind !== 'regenerate' && { idempotencyKey: crypto.randomUUID() }) } }),
    onSuccess: () => {
      toast.success('Génération lancée pour la scène');
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ['generations'] });
      void qc.invalidateQueries({ queryKey: ['credits'] });
    },
  });
  const Icon = kind === 'regenerate' ? RefreshCw : kind === 'image' ? ImagePlus : Film;
  const label = kind === 'regenerate' ? 'Réécrire' : kind === 'image' ? 'Image' : 'Vidéo';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="secondary" disabled={disabled}><Icon /> {label}</Button></DialogTrigger>
      <DialogContent title={`${label} — ${scene.title}`} description={kind === 'regenerate' ? 'Le texte de la scène sera réécrit par le modèle.' : 'Le prompt de la scène est utilisé ; le résultat est rattaché à la scène.'}>
        {!models?.items.length ? (
          <p className="mt-4 text-sm text-muted">Aucun modèle disponible pour cette action. Configurez un fournisseur dans Paramètres.</p>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={(e) => (e.preventDefault(), run.mutate())}>
            <Field label="Modèle" htmlFor={`m-${kind}`}>
              <Select id={`m-${kind}`} value={modelId || models.items[0]!.id} onChange={(e) => setModelId(e.target.value)}>
                {models.items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            {kind === 'regenerate' && <Field label="Consignes" htmlFor="instr"><Textarea id="instr" rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={2000} placeholder="Plus dynamique, cadrage serré…" /></Field>}
            <div className="flex justify-end"><Button type="submit" loading={run.isPending}>Lancer</Button></div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function StoryboardPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const { data, isPending, error } = useQuery({ queryKey: ['storyboards', id], queryFn: () => api<Storyboard>(`/storyboards/${id}`) });
  const [draft, setDraft] = useState<{ title: string; content: StoryboardContent } | null>(null);
  const [dirty, setDirty] = useState(false);
  // Les générations de scène mettent à jour le storyboard côté serveur : on recharge tant qu'il n'y a pas de modification locale.
  useEffect(() => {
    if (data && !dirty) setDraft({ title: data.title, content: data.content });
  }, [data, dirty]);
  const save = useMutation({
    mutationFn: () => api(`/storyboards/${id}`, { method: 'PATCH', body: { title: draft!.title, content: { ...draft!.content, scenes: draft!.content.scenes.map((s, i) => ({ ...s, order: i })) } } }),
    onSuccess: () => {
      toast.success('Storyboard enregistré');
      setDirty(false);
      void qc.invalidateQueries({ queryKey: ['storyboards'] });
    },
  });
  if (error) return <Page><ErrorState error={error} /></Page>;
  if (isPending || !draft) return <Page><Skeleton className="h-96" /></Page>;

  const set = (patch: Partial<StoryboardContent>) => (setDraft({ ...draft, content: { ...draft.content, ...patch } }), setDirty(true));
  const setScene = (i: number, patch: Partial<StoryboardScene>) => set({ scenes: draft.content.scenes.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, d: -1 | 1) => {
    const scenes = [...draft.content.scenes];
    [scenes[i], scenes[i + d]] = [scenes[i + d]!, scenes[i]!];
    set({ scenes });
  };
  const total = draft.content.scenes.reduce((a, s) => a + s.duration, 0);

  return (
    <Page wide>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Input value={draft.title} onChange={(e) => (setDraft({ ...draft, title: e.target.value }), setDirty(true))} className="h-11 max-w-xl text-lg font-semibold" aria-label="Titre du storyboard" disabled={!canEdit} />
        <span className="text-sm text-muted">{draft.content.scenes.length} scènes · {fmtDuration(total)}</span>
        <div className="ml-auto flex gap-2">
          {data?.projectId && <Button variant="secondary" asChild><Link to={`/editor/${data.projectId}`}>Ouvrir le projet</Link></Button>}
          {canEdit && <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}><Save /> Enregistrer</Button>}
        </div>
      </div>
      {dirty && <p className="mb-4 text-xs text-warning">Modifications non enregistrées — les résultats de génération s'afficheront après l'enregistrement.</p>}
      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <Field label="Concept" htmlFor="concept"><Textarea id="concept" rows={3} value={draft.content.concept} onChange={(e) => set({ concept: e.target.value })} disabled={!canEdit} /></Field>
        <Field label="Ambiance" htmlFor="mood"><Textarea id="mood" rows={3} value={draft.content.mood} onChange={(e) => set({ mood: e.target.value })} disabled={!canEdit} /></Field>
      </div>
      <div className="space-y-4" data-testid="scenes">
        {draft.content.scenes.map((s, i) => (
          <Card key={s.id} className="grid gap-4 p-5 lg:grid-cols-[200px_minmax(0,1fr)]">
            <div className="space-y-2">
              <div className="grid aspect-video place-items-center overflow-hidden rounded-lg bg-surface-3">
                {s.videoMediaId ? (
                  <video src={`/api/media/${s.videoMediaId}/file`} controls preload="metadata" className="size-full object-cover" />
                ) : s.imageMediaId ? (
                  <img src={`/api/media/${s.imageMediaId}/file`} alt={s.title} className="size-full object-cover" />
                ) : (
                  <span className="font-mono text-2xl text-faint">{String(i + 1).padStart(2, '0')}</span>
                )}
              </div>
              {canEdit && (
                <div className="flex flex-wrap gap-1.5">
                  <SceneAction storyboardId={id} scene={s} kind="image" disabled={dirty} />
                  <SceneAction storyboardId={id} scene={s} kind="video" disabled={dirty} />
                  <SceneAction storyboardId={id} scene={s} kind="regenerate" disabled={dirty} />
                </div>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex gap-2 md:col-span-2">
                <Input value={s.title} onChange={(e) => setScene(i, { title: e.target.value })} aria-label="Titre de la scène" disabled={!canEdit} />
                <Input type="number" min={0.5} max={120} step={0.5} value={s.duration} onChange={(e) => setScene(i, { duration: Number(e.target.value) })} className="w-24" aria-label="Durée (s)" disabled={!canEdit} />
                {canEdit && (
                  <>
                    <Button size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter"><ArrowUp /></Button>
                    <Button size="icon" variant="ghost" disabled={i === draft.content.scenes.length - 1} onClick={() => move(i, 1)} aria-label="Descendre"><ArrowDown /></Button>
                    <Button size="icon" variant="ghost" onClick={() => set({ scenes: draft.content.scenes.filter((_, j) => j !== i) })} aria-label="Supprimer la scène"><Trash2 /></Button>
                  </>
                )}
              </div>
              {(['description', 'narration', 'videoPrompt', 'imagePrompt'] as const).map((k) => (
                <Field key={k} label={{ description: 'Description', narration: 'Narration', videoPrompt: 'Prompt vidéo', imagePrompt: 'Prompt image' }[k]} htmlFor={`${s.id}-${k}`}>
                  <Textarea id={`${s.id}-${k}`} rows={2} value={s[k]} onChange={(e) => setScene(i, { [k]: e.target.value })} disabled={!canEdit} />
                </Field>
              ))}
              {(['camera', 'lighting', 'sound', 'transition'] as const).map((k) => (
                <Field key={k} label={{ camera: 'Caméra', lighting: 'Lumière', sound: 'Son', transition: 'Transition' }[k]} htmlFor={`${s.id}-${k}`}>
                  <Input id={`${s.id}-${k}`} value={s[k]} onChange={(e) => setScene(i, { [k]: e.target.value })} disabled={!canEdit} />
                </Field>
              ))}
            </div>
          </Card>
        ))}
        {canEdit && <Button variant="outline" className="w-full" onClick={() => set({ scenes: [...draft.content.scenes, newScene(draft.content.scenes.length)] })}><Plus /> Ajouter une scène</Button>}
      </div>
    </Page>
  );
}
