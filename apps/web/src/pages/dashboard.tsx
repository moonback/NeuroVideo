import { useQuery } from '@tanstack/react-query';
import { Activity, Clapperboard, Clock, Coins, Film, FolderOpen, ImagePlus, Loader2, Plus, ScrollText, Sparkles, Upload, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Page } from '@/components/layout';
import { Button, Card, CardHeader, EmptyState, ErrorState, Progress, Skeleton, StatusBadge } from '@/components/ui';
import { api, type MediaItem } from '@/lib/api';
import { fmtDay, fmtDuration, fmtNumber, timeAgo } from '@/lib/format';
import { useSession } from '@/lib/store';

interface DashboardData {
  credits: { balance: number; reserved: number; available: number };
  counts: {
    projects: number;
    media: number;
    activeRenders: number;
    storageBytes: number;
    videosGenerated: number;
    generationsInProgress: number;
    rendersCompleted: number;
    renderTimeMs: number;
  };
  generations30d: Record<string, number>;
  creditsConsumed30d: number;
  generationsPerDay: { day: string; count: number }[];
  recentProjects: { id: string; name: string; status: string; aspectRatio: string; updatedAt: string }[];
  recentGenerations: { id: string; type: string; status: string; prompt: string; progress: number; createdAt: string; model: { name: string } | null }[];
  recentMedia: MediaItem[];
  activity: { id: string; action: string; targetType: string | null; createdAt: string; actor: { name: string } | null }[];
}

const ACTIONS: Record<string, string> = {
  'project.create': 'a créé un projet',
  'project.delete': 'a supprimé un projet',
  'media.upload': 'a importé un média',
  'media.delete': 'a supprimé un média',
  'org.create': "a créé l'organisation",
  'org.join': "a rejoint l'organisation",
  'org.invite': 'a invité un membre',
  'org.member.role': "a changé le rôle d'un membre",
  'ai.key.set': 'a configuré une clé fournisseur',
  'ai.key.delete': 'a supprimé une clé fournisseur',
  'billing.purchase': 'a acheté des crédits',
  'admin.credits.adjust': 'a ajusté les crédits',
};

function Stat({ icon: Icon, label, value, hint, tone }: { icon: LucideIcon; label: string; value: string; hint?: string; tone: string }) {
  return (
    <Card className="relative overflow-hidden p-5">
      <div aria-hidden className={`absolute -top-10 -right-10 size-28 rounded-full opacity-20 blur-2xl ${tone}`} />
      <div className="flex items-center gap-2 text-xs font-medium text-muted">
        <Icon className="size-4" /> {label}
      </div>
      <p className="mt-3 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-faint">{hint}</p>}
    </Card>
  );
}

const SHORTCUTS = [
  { to: '/projects/new', icon: Plus, label: 'Nouveau projet', desc: 'Partir d’une timeline vierge' },
  { to: '/generate?type=video', icon: Sparkles, label: 'Générer une vidéo', desc: 'Texte ou image vers vidéo' },
  { to: '/generate?type=image', icon: ImagePlus, label: 'Générer une image', desc: 'Visuels et références' },
  { to: '/scripts', icon: ScrollText, label: 'Écrire un script', desc: 'Script et storyboard par IA' },
  { to: '/media?upload=1', icon: Upload, label: 'Importer des médias', desc: 'Vidéo, image, audio, sous-titres' },
];

export function DashboardPage() {
  const name = useSession((s) => s.me?.user.name.split(' ')[0]);
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardData>('/dashboard') });

  if (error) return <Page><ErrorState error={error} onRetry={() => refetch()} /></Page>;
  const max = Math.max(1, ...(data?.generationsPerDay.map((d) => d.count) ?? [1]));
  const avgRender = data && data.counts.rendersCompleted ? data.counts.renderTimeMs / data.counts.rendersCompleted / 1000 : null;

  return (
    <Page>
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-muted">Bonjour {name}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Votre studio</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" asChild><Link to="/generate"><Sparkles /> Générer</Link></Button>
          <Button asChild><Link to="/projects/new"><Plus /> Nouveau projet</Link></Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-testid="dashboard-stats">
        {isPending || !data ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[118px]" />)
        ) : (
          <>
            <Stat icon={FolderOpen} label="Projets" value={fmtNumber(data.counts.projects)} hint={`${fmtNumber(data.counts.media)} médias`} tone="bg-accent" />
            <Stat icon={Film} label="Vidéos générées" value={fmtNumber(data.counts.videosGenerated)} hint={`${fmtNumber(data.counts.generationsInProgress)} génération(s) en cours`} tone="bg-electric" />
            <Stat
              icon={Clock}
              label="Temps de rendu"
              value={fmtDuration(data.counts.renderTimeMs / 1000)}
              hint={avgRender !== null ? `${fmtNumber(data.counts.rendersCompleted)} export(s) · moy. ${fmtDuration(avgRender)}` : 'Aucun export terminé'}
              tone="bg-success"
            />
            <Stat icon={Coins} label="Crédits disponibles" value={fmtNumber(data.credits.available)} hint={`${fmtNumber(data.creditsConsumed30d)} consommés sur 30 j`} tone="bg-warning" />
          </>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {SHORTCUTS.map((s) => (
          <Link key={s.to} to={s.to} className="group rounded-xl border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:border-accent/50 hover:bg-surface-2">
            <s.icon className="size-5 text-accent transition group-hover:scale-110" />
            <p className="mt-3 text-sm font-medium">{s.label}</p>
            <p className="text-xs text-muted">{s.desc}</p>
          </Link>
        ))}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Projets récents" icon={FolderOpen} action={<Button variant="ghost" size="sm" asChild><Link to="/projects">Tout voir</Link></Button>} />
          {isPending ? (
            <div className="space-y-2 p-4">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : !data?.recentProjects.length ? (
            <EmptyState icon={Clapperboard} title="Aucun projet" description="Créez votre premier projet pour commencer à monter." action={<Button asChild size="sm"><Link to="/projects/new">Créer un projet</Link></Button>} />
          ) : (
            <ul className="divide-y divide-line">
              {data.recentProjects.map((p) => (
                <li key={p.id} className="flex items-center gap-4 px-5 py-3">
                  <div className="grid size-10 place-items-center rounded-lg bg-surface-3"><Clapperboard className="size-4 text-muted" /></div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{p.name}</p>
                    <p className="text-xs text-muted">{p.aspectRatio} · modifié {timeAgo(p.updatedAt)}</p>
                  </div>
                  <StatusBadge status={p.status} />
                  <Button size="sm" variant="secondary" asChild><Link to={`/editor/${p.id}`}>Ouvrir</Link></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Générations sur 14 jours" icon={Activity} />
          <div className="px-5 pb-5">
            {!data?.generationsPerDay.length ? (
              <p className="py-10 text-center text-sm text-muted">Aucune génération sur la période.</p>
            ) : (
              <div className="flex h-36 items-end gap-1.5" role="img" aria-label="Nombre de générations par jour">
                {data.generationsPerDay.map((d) => (
                  <div key={d.day} className="group relative flex-1">
                    <div className="rounded-t bg-gradient-to-t from-accent/60 to-electric/80 transition group-hover:from-accent group-hover:to-electric" style={{ height: `${Math.max(6, (d.count / max) * 136)}px` }} />
                    <span className="pointer-events-none absolute -top-7 left-1/2 hidden -translate-x-1/2 rounded bg-surface-3 px-1.5 py-0.5 text-[11px] whitespace-nowrap group-hover:block">
                      {fmtDay(d.day)} · {d.count}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {data && (
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
                {(['COMPLETED', 'PROCESSING', 'FAILED'] as const).map((k) => (
                  <div key={k} className="rounded-lg bg-surface-2 py-2">
                    <dt className="text-muted">{k === 'COMPLETED' ? 'Réussies' : k === 'PROCESSING' ? 'En cours' : 'Échecs'}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums">{data.generations30d[k] ?? 0}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Générations récentes" icon={Sparkles} action={<Button variant="ghost" size="sm" asChild><Link to="/history">Historique</Link></Button>} />
          {!data?.recentGenerations.length ? (
            <EmptyState icon={Sparkles} title="Aucune génération" description="Lancez une génération vidéo, image ou script." />
          ) : (
            <ul className="divide-y divide-line">
              {data.recentGenerations.map((g) => (
                <li key={g.id} className="flex items-center gap-4 px-5 py-3">
                  {['PENDING', 'QUEUED', 'PROCESSING'].includes(g.status) ? <Loader2 className="size-4 animate-spin text-accent" /> : <Sparkles className="size-4 text-muted" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{g.prompt}</p>
                    <p className="text-xs text-muted">{g.type} · {g.model?.name ?? '—'} · {timeAgo(g.createdAt)}</p>
                    {g.status === 'PROCESSING' && <Progress value={g.progress} className="mt-1.5 max-w-xs" />}
                  </div>
                  <StatusBadge status={g.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Activité récente" icon={Activity} />
          {!data?.activity.length ? (
            <p className="px-5 pb-6 text-sm text-muted">Aucune activité.</p>
          ) : (
            <ol className="space-y-3 px-5 pb-5">
              {data.activity.map((a) => (
                <li key={a.id} className="flex gap-3 text-sm">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />
                  <span>
                    <span className="font-medium">{a.actor?.name ?? 'Système'}</span> <span className="text-muted">{ACTIONS[a.action] ?? a.action}</span>
                    <span className="block text-xs text-faint">{timeAgo(a.createdAt)}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </Page>
  );
}
