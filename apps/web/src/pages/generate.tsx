import { VIDEO_PRESETS, type AIModelCapabilities } from '@neurovideo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Cpu, Film, ImagePlus, Plus, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { MediaPicker, MediaThumb } from '@/components/media';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, Progress, Select, Skeleton, StatusBadge, Tabs, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { api, type AIModel, type Generation, type MediaItem, type Paginated, type Project } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { useCan } from '@/lib/store';

type Kind = 'video' | 'image';
const MODES = [
  { value: 'TEXT_TO_VIDEO', label: 'Texte → vidéo', cap: 'textToVideo' },
  { value: 'IMAGE_TO_VIDEO', label: 'Image → vidéo', cap: 'imageToVideo' },
  { value: 'VIDEO_TO_VIDEO', label: 'Vidéo → vidéo', cap: 'videoToVideo' },
] as const;

export interface ModelsResponse extends Paginated<AIModel> {
  syncErrors: { provider: string; message: string }[];
}

/** Tarif affiché tel que déclaré par le fournisseur (USD) ; le coût en crédits est calculé par le serveur. */
export function pricingLabel(m: AIModel) {
  const p = m.pricing;
  if (!p) return 'Tarif non communiqué';
  if (p.skus && Object.keys(p.skus).length) {
    const [k, v] = Object.entries(p.skus)[0]!;
    return `${v} $ / ${k.replace(/_/g, ' ')}`;
  }
  if (p.image) return `${p.image} $ / image`;
  if (p.prompt) return `${(Number(p.prompt) * 1e6).toFixed(2)} $ / M tokens entrée`;
  return 'Tarif non communiqué';
}

export function useModels(category: AIModel['category']) {
  return useQuery({ queryKey: ['models', category], queryFn: () => api<ModelsResponse>(`/ai/models?category=${category}&pageSize=500`) });
}

export function SyncErrors({ errors }: { errors?: { provider: string; message: string }[] }) {
  if (!errors?.length) return null;
  return (
    <div className="mb-4 flex gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning" role="status">
      <AlertTriangle className="size-4 shrink-0" />
      <div>
        {errors.map((e) => <p key={e.provider}>Catalogue {e.provider} indisponible : {e.message}</p>)}
      </div>
    </div>
  );
}

function GenerationCard({ g }: { g: Generation }) {
  const qc = useQueryClient();
  const cancel = useMutation({ mutationFn: () => api(`/generations/${g.id}/cancel`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['generations'] }) });
  const active = ['PENDING', 'QUEUED', 'PROCESSING'].includes(g.status);
  return (
    <div className="rounded-xl border border-line bg-surface-2 p-3" data-testid="generation-card" data-status={g.status}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-sm">{g.prompt}</p>
          <p className="mt-1 text-xs text-muted">{g.model?.name ?? '—'} · {timeAgo(g.createdAt)} · {g.actualCredits ?? g.estimatedCredits} crédits{g.actualCredits == null ? ' (réservés)' : ''}</p>
        </div>
        <StatusBadge status={g.status} />
      </div>
      {active && (
        <div className="mt-3 flex items-center gap-3">
          <Progress value={g.progress} className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => cancel.mutate()} loading={cancel.isPending}>Annuler</Button>
        </div>
      )}
      {g.error && <p className="mt-2 text-xs text-danger">{g.error}</p>}
      {!!g.assets?.length && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {g.assets.map((a) =>
            a.type === 'VIDEO' ? (
              <video key={a.id} src={a.url} controls preload="metadata" poster={a.thumbnailUrl ?? undefined} className="aspect-video w-full rounded-lg bg-black" />
            ) : (
              <img key={a.id} src={a.url} alt={a.name} className="aspect-video w-full rounded-lg bg-black object-contain" />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function GenerateForm({ kind }: { kind: Kind }) {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const { data: models, isPending } = useModels(kind === 'video' ? 'VIDEO' : 'IMAGE');
  const { data: projects } = useQuery({ queryKey: ['projects', 'all'], queryFn: () => api<Paginated<Project>>('/projects?pageSize=100') });
  const [modelId, setModelId] = useState('');
  const [mode, setMode] = useState<(typeof MODES)[number]['value']>('TEXT_TO_VIDEO');
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [preset, setPreset] = useState('');
  const [duration, setDuration] = useState('');
  const [aspectRatio, setAspectRatio] = useState('');
  const [resolution, setResolution] = useState('');
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState('');
  const [audio, setAudio] = useState<boolean | undefined>(undefined);
  const [refs, setRefs] = useState<MediaItem[]>([]);
  const [projectId, setProjectId] = useState(params.get('projectId') ?? '');

  const model = models?.items.find((m) => m.id === modelId);
  const caps: Partial<AIModelCapabilities> = model?.capabilities ?? {};
  const modes = MODES.filter((m) => caps[m.cap]);
  useEffect(() => {
    if (!modelId && models?.items[0]) setModelId(models.items[0].id);
  }, [models, modelId]);
  useEffect(() => {
    // Réinitialise les options non prises en charge par le modèle choisi.
    if (kind === 'video' && modes.length && !modes.some((m) => m.value === mode)) setMode(modes[0]!.value);
    setDuration('');
    setAspectRatio('');
    setResolution('');
    setAudio(caps.audioGeneration ? (caps.audioDefault ?? undefined) : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId]);

  const needsRefs = kind === 'video' ? mode !== 'TEXT_TO_VIDEO' : false;
  const refTypes: MediaItem['type'][] = mode === 'VIDEO_TO_VIDEO' ? ['VIDEO'] : ['IMAGE'];
  const maxRefs = Math.max(1, caps.maxReferenceImages ?? 1);
  const durations = caps.supportedDurations ?? [];

  const submit = useMutation({
    mutationFn: () => {
      const common = {
        modelId,
        prompt,
        count,
        ...(aspectRatio && { aspectRatio }),
        ...(resolution && { resolution }),
        ...(seed && { seed: Number(seed) }),
        referenceMediaIds: refs.map((r) => r.id),
        ...(projectId && { projectId }),
        idempotencyKey: crypto.randomUUID(),
      };
      return kind === 'video'
        ? api<Generation>('/ai/generate/video', {
            body: {
              ...common,
              mode,
              ...(negativePrompt && { negativePrompt }),
              ...(preset && { preset }),
              ...(duration && { duration: Number(duration) }),
              ...(audio !== undefined && { generateAudio: audio }),
            },
          })
        : api<Generation>('/ai/generate/image', { body: common });
    },
    onSuccess: (g) => {
      toast.success(`Génération lancée — ${g.estimatedCredits} crédits réservés`);
      void qc.invalidateQueries({ queryKey: ['generations'] });
      void qc.invalidateQueries({ queryKey: ['credits'] });
    },
  });

  if (isPending) return <Skeleton className="h-96" />;
  if (!models?.items.length)
    return (
      <>
        <SyncErrors errors={models?.syncErrors} />
        <EmptyState
          icon={Cpu}
          title={`Aucun modèle ${kind === 'video' ? 'vidéo' : 'image'} disponible`}
          description="Connectez un fournisseur (clé OpenRouter) dans Paramètres › Fournisseurs IA pour charger le catalogue réel."
          action={<Button asChild size="sm"><Link to="/settings?tab=providers">Configurer un fournisseur</Link></Button>}
        />
      </>
    );

  return (
    <form className="space-y-5" onSubmit={(e) => (e.preventDefault(), submit.mutate())}>
      <SyncErrors errors={models.syncErrors} />
      <Field label="Modèle" htmlFor="model" hint={model ? `${model.provider.name} · ${pricingLabel(model)}` : undefined}>
        <Select id="model" value={modelId} onChange={(e) => setModelId(e.target.value)} required>
          {models.items.map((m) => <option key={m.id} value={m.id}>{m.name} — {m.vendor}{m.status === 'deprecated' ? ' (obsolète)' : ''}</option>)}
        </Select>
      </Field>
      {model && (
        <div className="flex flex-wrap gap-1.5">
          {MODES.filter((m) => caps[m.cap]).map((m) => <Badge key={m.value} tone="accent">{m.label}</Badge>)}
          {caps.audioGeneration && <Badge tone="electric">Audio</Badge>}
          {caps.maxDuration && <Badge>≤ {caps.maxDuration} s</Badge>}
          {caps.seed && <Badge>Seed</Badge>}
          {caps.negativePrompt && <Badge>Prompt négatif</Badge>}
        </div>
      )}
      {kind === 'video' && modes.length > 1 && (
        <Field label="Mode" htmlFor="mode">
          <Select id="mode" value={mode} onChange={(e) => (setMode(e.target.value as typeof mode), setRefs([]))}>
            {modes.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </Select>
        </Field>
      )}
      <Field label="Prompt" htmlFor="prompt">
        <Textarea id="prompt" rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Décrivez la scène : sujet, action, cadrage, lumière, ambiance…" required minLength={3} maxLength={4000} />
      </Field>
      {kind === 'video' && (
        <Field label="Préréglage de style" htmlFor="preset">
          <Select id="preset" value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="">Aucun</option>
            {Object.entries(VIDEO_PRESETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        </Field>
      )}
      {kind === 'video' && caps.negativePrompt && (
        <Field label="Prompt négatif" htmlFor="neg">
          <Input id="neg" value={negativePrompt} onChange={(e) => setNegativePrompt(e.target.value)} placeholder="Éléments à éviter" maxLength={2000} />
        </Field>
      )}
      {(needsRefs || (kind === 'image' && caps.maxReferenceImages)) && (
        <div>
          <p className="mb-2 text-sm font-medium">{mode === 'VIDEO_TO_VIDEO' ? 'Vidéo source' : 'Images de référence'}{needsRefs && <span className="text-danger"> *</span>}</p>
          <div className="flex flex-wrap gap-2">
            {refs.map((r) => (
              <div key={r.id} className="relative">
                <MediaThumb media={r} className="h-16 w-28 rounded-lg" />
                <button type="button" onClick={() => setRefs(refs.filter((x) => x.id !== r.id))} className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-surface-3" aria-label={`Retirer ${r.name}`}><X className="size-3" /></button>
              </div>
            ))}
            {refs.length < maxRefs && (
              <MediaPicker types={refTypes} max={maxRefs - refs.length} onPick={(items) => setRefs([...refs, ...items].slice(0, maxRefs))} trigger={<button type="button" className="grid h-16 w-28 place-items-center rounded-lg border border-dashed border-line text-muted hover:border-accent hover:text-accent"><Plus className="size-4" /></button>} />
            )}
          </div>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        {kind === 'video' && (
          <Field label="Durée" htmlFor="duration">
            {durations.length ? (
              <Select id="duration" value={duration} onChange={(e) => setDuration(e.target.value)}>
                <option value="">Par défaut</option>
                {durations.map((d) => <option key={d} value={d}>{d} s</option>)}
              </Select>
            ) : (
              <Input id="duration" type="number" min={1} max={caps.maxDuration ?? 120} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="Par défaut" />
            )}
          </Field>
        )}
        {!!caps.supportedAspectRatios?.length && (
          <Field label="Format" htmlFor="ratio">
            <Select id="ratio" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
              <option value="">Par défaut</option>
              {caps.supportedAspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
        )}
        {!!caps.supportedResolutions?.length && (
          <Field label="Résolution" htmlFor="res">
            <Select id="res" value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option value="">Par défaut</option>
              {caps.supportedResolutions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Nombre" htmlFor="count">
          <Select id="count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {Array.from({ length: Math.min(4, caps.maxOutputs ?? 1) }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
          </Select>
        </Field>
        {caps.seed && (
          <Field label="Seed" htmlFor="seed">
            <Input id="seed" type="number" min={0} value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="Aléatoire" />
          </Field>
        )}
        <Field label="Projet" htmlFor="project">
          <Select id="project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Aucun</option>
            {projects?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
      {kind === 'video' && caps.audioGeneration && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={audio ?? false} onChange={(e) => setAudio(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          Générer la piste audio
        </label>
      )}
      <div className="flex items-center justify-between gap-4 border-t border-line pt-5">
        <p className="text-xs text-muted">Les crédits sont réservés à l'envoi, puis ajustés au coût réel. Un échec ou une annulation est remboursé.</p>
        <Button type="submit" size="lg" loading={submit.isPending} disabled={!modelId || prompt.trim().length < 3 || (needsRefs && !refs.length)}>
          <Sparkles /> Générer
        </Button>
      </div>
    </form>
  );
}

export function GeneratePage() {
  const [params, setParams] = useSearchParams();
  const kind: Kind = params.get('type') === 'image' ? 'image' : 'video';
  const canEdit = useCan('EDITOR');
  const { data: recent } = useQuery({
    queryKey: ['generations', 'recent', kind],
    queryFn: () => api<Paginated<Generation>>(`/generations?type=${kind === 'video' ? 'VIDEO' : 'IMAGE'}&pageSize=8`),
  });
  const hasActive = useMemo(() => recent?.items.some((g) => ['PENDING', 'QUEUED', 'PROCESSING'].includes(g.status)), [recent]);

  return (
    <Page wide>
      <PageHeader title="Génération IA" description="Modèles et capacités issus du catalogue réel de vos fournisseurs." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_440px]">
        <Card className="p-6">
          <Tabs value={kind} onValueChange={(v) => setParams({ type: v })}>
            <TabsList className="mb-6">
              <TabsTrigger value="video"><Film className="size-4" /> Vidéo</TabsTrigger>
              <TabsTrigger value="image"><ImagePlus className="size-4" /> Image</TabsTrigger>
            </TabsList>
          </Tabs>
          {canEdit ? <GenerateForm key={kind} kind={kind} /> : <EmptyState icon={Sparkles} title="Lecture seule" description="Votre rôle ne permet pas de lancer des générations." />}
        </Card>
        <Card className="h-fit">
          <CardHeader title="Résultats récents" description={hasActive ? 'Mise à jour en temps réel' : undefined} icon={Sparkles} action={<Button variant="ghost" size="sm" asChild><Link to="/history">Historique</Link></Button>} />
          <div className="space-y-3 px-4 pb-4" aria-live="polite">
            {!recent?.items.length ? <p className="py-8 text-center text-sm text-muted">Vos générations apparaîtront ici.</p> : recent.items.map((g) => <GenerationCard key={g.id} g={g} />)}
          </div>
        </Card>
      </div>
    </Page>
  );
}

export { GenerationCard };
