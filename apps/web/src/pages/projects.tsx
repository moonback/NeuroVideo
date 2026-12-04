import { zodResolver } from '@hookform/resolvers/zod';
import { ASPECT_RATIOS, createProjectSchema } from '@neurovideo/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clapperboard, Copy, FolderOpen, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { Page } from '@/components/layout';
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  DialogContent,
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownTrigger,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Pager,
  Select,
  Skeleton,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { api, type Paginated, type Project } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { useCan } from '@/lib/store';

const RATIO_BOX: Record<string, string> = { '16:9': 'aspect-video', '9:16': 'aspect-[9/16] h-full', '1:1': 'aspect-square h-full', '4:3': 'aspect-[4/3]', '3:2': 'aspect-[3/2]' };

function RenameDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const save = useMutation({
    mutationFn: () => api(`/projects/${project.id}`, { method: 'PATCH', body: { name, description } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Modifier le projet">
        <form className="mt-4 space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <Field label="Nom" htmlFor="pname"><Input id="pname" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          <Field label="Description" htmlFor="pdesc"><Textarea id="pdesc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={2000} /></Field>
          <div className="flex justify-end"><Button type="submit" loading={save.isPending}>Enregistrer</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canEdit = useCan('EDITOR');
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const status = params.get('status') ?? '';
  const pageNum = Number(params.get('page') ?? 1);
  const [editing, setEditing] = useState<Project | null>(null);
  const update = (patch: Record<string, string>) => setParams((p) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    if (!('page' in patch)) p.delete('page');
    return p;
  });

  const query = new URLSearchParams({ page: String(pageNum), pageSize: '24', ...(search && { search }), ...(status && { status }) });
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['projects', query.toString()],
    queryFn: () => api<Paginated<Project>>(`/projects?${query}`),
    placeholderData: keepPreviousData,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/projects/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Projet supprimé');
      void qc.invalidateQueries({ queryKey: ['projects'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
  const duplicate = useMutation({
    mutationFn: (p: Project) => api<Project>('/projects', { body: { name: `${p.name} (copie)`, description: p.description ?? undefined, aspectRatio: p.aspectRatio, fps: p.fps } }),
    onSuccess: () => {
      toast.success('Projet dupliqué (sans la timeline)');
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  return (
    <Page>
      <PageHeader title="Mes projets" description="Tous les projets vidéo de l'organisation." actions={canEdit && <Button asChild><Link to="/projects/new"><Plus /> Nouveau projet</Link></Button>} />
      <div className="mb-5 flex flex-wrap gap-3">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input className="pl-9" placeholder="Rechercher un projet" defaultValue={search} aria-label="Rechercher un projet" onChange={(e) => update({ search: e.target.value })} />
        </div>
        <Select value={status} onChange={(e) => update({ status: e.target.value })} aria-label="Filtrer par statut" className="w-48">
          <option value="">Tous les statuts</option>
          <option value="DRAFT">Brouillon</option>
          <option value="IN_PROGRESS">En cours</option>
          <option value="COMPLETED">Terminé</option>
          <option value="ARCHIVED">Archivé</option>
        </Select>
      </div>
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {isPending ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : !data?.items.length ? (
        <EmptyState
          icon={FolderOpen}
          title={search || status ? 'Aucun résultat' : 'Aucun projet'}
          description={search || status ? 'Modifiez les filtres de recherche.' : 'Créez un projet pour commencer à monter vos vidéos.'}
          action={canEdit && !search && !status && <Button asChild size="sm"><Link to="/projects/new">Créer un projet</Link></Button>}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="project-list">
          {data.items.map((p) => (
            <Card key={p.id} className="group overflow-hidden transition hover:border-accent/40">
              <button className="relative grid h-36 w-full place-items-center bg-gradient-to-br from-surface-3 via-surface-2 to-accent/10" onClick={() => navigate(`/editor/${p.id}`)} aria-label={`Ouvrir ${p.name} dans l'éditeur`}>
                <div className={`grid max-h-24 place-items-center rounded-md border border-line bg-bg/60 ${RATIO_BOX[p.aspectRatio] ?? 'aspect-video'} ${p.aspectRatio === '16:9' || p.aspectRatio === '4:3' || p.aspectRatio === '3:2' ? 'w-40' : ''}`}>
                  <Clapperboard className="size-5 text-muted transition group-hover:text-accent" />
                </div>
                <span className="absolute top-3 left-3"><StatusBadge status={p.status} /></span>
              </button>
              <div className="flex items-start gap-2 p-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.name}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {p.aspectRatio} · {p.fps} i/s · {p._count?.media ?? 0} médias · {p._count?.renderJobs ?? 0} exports
                  </p>
                  <p className="mt-1 text-xs text-faint">Modifié {timeAgo(p.updatedAt)}{p.createdBy ? ` · ${p.createdBy.name}` : ''}</p>
                </div>
                {canEdit && (
                  <Dropdown>
                    <DropdownTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Actions pour ${p.name}`}><MoreHorizontal /></Button>
                    </DropdownTrigger>
                    <DropdownContent>
                      <DropdownItem onSelect={() => navigate(`/editor/${p.id}`)}><Clapperboard /> Ouvrir dans l'éditeur</DropdownItem>
                      <DropdownItem onSelect={() => setEditing(p)}><Pencil /> Renommer</DropdownItem>
                      <DropdownItem onSelect={() => duplicate.mutate(p)}><Copy /> Dupliquer les réglages</DropdownItem>                    </DropdownContent>
                  </Dropdown>
                )}
                {canEdit && (
                  <ConfirmDialog
                    title="Supprimer le projet ?"
                    description={`« ${p.name} » sera supprimé. Les médias de la bibliothèque sont conservés.`}
                    confirmLabel="Supprimer"
                    onConfirm={() => remove.mutate(p.id)}
                    trigger={<Button variant="ghost" size="icon-sm" aria-label={`Supprimer ${p.name}`}><Trash2 /></Button>}
                  />
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(n) => update({ page: String(n) })} />}
      {editing && <RenameDialog project={editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}

const newProjectForm = createProjectSchema.extend({ aspectRatio: z.enum(ASPECT_RATIOS), fps: z.number().int().min(12).max(60) });
type NewProjectValues = z.infer<typeof newProjectForm>;

export function NewProjectPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const { data: workspaces } = useQuery({ queryKey: ['workspaces'], queryFn: () => api<{ id: string; name: string }[]>('/organizations/current/workspaces') });
  const form = useForm<NewProjectValues>({ resolver: zodResolver(newProjectForm), defaultValues: { name: '', aspectRatio: '16:9', fps: 30 } });
  const ratio = form.watch('aspectRatio');
  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const project = await api<Project>('/projects', { body: { ...values, workspaceId: values.workspaceId || undefined } });
      void qc.invalidateQueries({ queryKey: ['projects'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Projet créé');
      navigate(`/editor/${project.id}`);
    } catch (e) {
      form.setError('root', { message: e instanceof Error ? e.message : 'Erreur' });
    }
  });
  if (!canEdit) return <Page><EmptyState icon={FolderOpen} title="Lecture seule" description="Votre rôle (lecteur) ne permet pas de créer des projets." /></Page>;
  return (
    <Page>
      <PageHeader title="Nouveau projet" description="Définissez le format ; tout reste modifiable dans l'éditeur." />
      <form onSubmit={onSubmit} className="grid gap-6 lg:grid-cols-[1fr_320px]" noValidate>
        <Card className="space-y-5 p-6">
          <Field label="Nom du projet" htmlFor="name" error={form.formState.errors.name?.message}>
            <Input id="name" autoFocus placeholder="Ex. Lancement produit — teaser" {...form.register('name')} />
          </Field>
          <Field label="Description" htmlFor="description" error={form.formState.errors.description?.message}>
            <Textarea id="description" rows={3} placeholder="Intention, public, ton…" {...form.register('description')} />
          </Field>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Format</legend>
            <div className="grid grid-cols-5 gap-2">
              {ASPECT_RATIOS.map((r) => (
                <label key={r} className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border p-3 text-xs transition ${ratio === r ? 'border-accent bg-accent/10 text-fg' : 'border-line text-muted hover:bg-surface-2'}`}>
                  <input type="radio" value={r} className="sr-only" {...form.register('aspectRatio')} />
                  <span className="grid h-10 w-full place-items-center"><span className={`block max-h-10 max-w-14 rounded-sm border-2 border-current ${RATIO_BOX[r]} ${r === '16:9' || r === '4:3' || r === '3:2' ? 'w-14' : ''}`} /></span>
                  {r}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Images par seconde" htmlFor="fps" error={form.formState.errors.fps?.message}>
              <Select id="fps" {...form.register('fps', { valueAsNumber: true })}>
                {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f} i/s</option>)}
              </Select>
            </Field>
            <Field label="Espace de travail" htmlFor="workspaceId">
              <Select id="workspaceId" {...form.register('workspaceId', { setValueAs: (v: string) => v || undefined })}>
                <option value="">Aucun</option>
                {workspaces?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
          </div>
          {form.formState.errors.root && <p role="alert" className="text-sm text-danger">{form.formState.errors.root.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => navigate(-1)}>Annuler</Button>
            <Button type="submit" loading={form.formState.isSubmitting}>Créer et ouvrir l'éditeur</Button>
          </div>
        </Card>
        <Card className="h-fit p-5 text-sm text-muted">
          <p className="font-medium text-fg">Ensuite</p>
          <ol className="mt-3 list-decimal space-y-2 pl-4">
            <li>Importez ou générez des médias.</li>
            <li>Glissez-les sur les pistes de la timeline.</li>
            <li>Coupez, ajustez, ajoutez titres et transitions.</li>
            <li>Exportez en MP4.</li>
          </ol>
        </Card>
      </form>
    </Page>
  );
}
