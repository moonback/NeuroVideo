import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Badge, Button, Card, Dialog, DialogContent, DialogTrigger, EmptyState, Field, Input, PageHeader, Pager, Select, Skeleton, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { api, type Paginated } from '@/lib/api';
import { fmtDate, fmtMoney, fmtNumber } from '@/lib/format';
import { useSession } from '@/lib/store';

function usePaged<T>(key: string, path: string, extra: Record<string, string> = {}) {
  const [page, setPage] = useState(1);
  const q = new URLSearchParams({ page: String(page), pageSize: '25', ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)) });
  const query = useQuery({ queryKey: ['admin', key, q.toString()], queryFn: () => api<Paginated<T>>(`${path}?${q}`), placeholderData: keepPreviousData });
  return { ...query, page, setPage };
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-sm">
        <thead className="bg-surface-2 text-left text-xs text-muted"><tr>{head.map((h) => <th key={h} className="px-4 py-2.5 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line [&_td]:px-4 [&_td]:py-2.5">{children}</tbody>
      </table>
    </div>
  );
}

function Stats() {
  const { data } = useQuery({
    queryKey: ['admin', 'stats'],
    queryFn: () => api<{ users: number; organizations: number; generations: number; generations30d: Record<string, number>; revenueCents: number; creditsConsumed30d: number; providerCostUsd30d: string }>('/admin/stats'),
  });
  if (!data) return <Skeleton className="h-24" />;
  const items = [
    ['Utilisateurs', fmtNumber(data.users)],
    ['Organisations', fmtNumber(data.organizations)],
    ['Générations (total)', fmtNumber(data.generations)],
    ['Échecs sur 30 j', fmtNumber(data.generations30d.FAILED ?? 0)],
    ['Crédits consommés 30 j', fmtNumber(data.creditsConsumed30d)],
    ['Coût fournisseurs 30 j', `${Number(data.providerCostUsd30d).toFixed(2)} $`],
    ['Revenus encaissés', fmtMoney(data.revenueCents)],
  ];
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      {items.map(([l, v]) => <Card key={l} className="p-4"><p className="text-xs text-muted">{l}</p><p className="mt-1.5 text-lg font-semibold tabular-nums">{v}</p></Card>)}
    </div>
  );
}

interface AdminUser { id: string; email: string; name: string; role: string; suspended: boolean; lastLoginAt: string | null; organizations: number; generations: number; createdAt: string }
function Users() {
  const qc = useQueryClient();
  const me = useSession((s) => s.me)!;
  const [search, setSearch] = useState('');
  const { data, page, setPage } = usePaged<AdminUser>('users', '/admin/users', { search });
  const update = useMutation({ mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api(`/admin/users/${id}`, { method: 'PATCH', body, org: false }), onSuccess: () => (toast.success('Utilisateur mis à jour'), qc.invalidateQueries({ queryKey: ['admin', 'users'] })) });
  return (
    <>
      <Input className="mb-4 max-w-sm" placeholder="Rechercher par nom ou e-mail" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} aria-label="Rechercher un utilisateur" />
      <Table head={['Utilisateur', 'Rôle', 'Organisations', 'Générations', 'Dernière connexion', 'Statut', '']}>
        {data?.items.map((u) => (
          <tr key={u.id}>
            <td><span className="block">{u.name}</span><span className="text-xs text-muted">{u.email}</span></td>
            <td>
              {me.user.role === 'SUPER_ADMIN' && u.id !== me.user.id ? (
                <Select value={u.role} onChange={(e) => update.mutate({ id: u.id, body: { role: e.target.value } })} className="h-8 w-36" aria-label={`Rôle de ${u.email}`}>
                  <option value="USER">USER</option><option value="ADMIN">ADMIN</option><option value="SUPER_ADMIN">SUPER_ADMIN</option>
                </Select>
              ) : <Badge>{u.role}</Badge>}
            </td>
            <td>{u.organizations}</td>
            <td>{u.generations}</td>
            <td className="text-muted">{u.lastLoginAt ? fmtDate(u.lastLoginAt) : '—'}</td>
            <td>{u.suspended ? <Badge tone="danger">Suspendu</Badge> : <Badge tone="success">Actif</Badge>}</td>
            <td className="text-right">{u.id !== me.user.id && <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: u.id, body: { suspended: !u.suspended } })}>{u.suspended ? 'Réactiver' : 'Suspendre'}</Button>}</td>
          </tr>
        ))}
      </Table>
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

interface AdminOrg { id: string; name: string; slug: string; suspended: boolean; plan: string; credits: { balance: number; reserved: number }; counts: { members: number; projects: number; generations: number }; createdAt: string }
function AdjustCredits({ org }: { org: AdminOrg }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [type, setType] = useState('BONUS');
  const [reason, setReason] = useState('');
  const adjust = useMutation({
    mutationFn: () => api('/admin/credits/adjust', { body: { organizationId: org.id, amount: Number(amount), type, reason }, org: false }),
    onSuccess: () => (toast.success('Crédits ajustés'), setOpen(false), setAmount(''), setReason(''), qc.invalidateQueries({ queryKey: ['admin'] })),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="ghost">Crédits</Button></DialogTrigger>
      <DialogContent title={`Crédits — ${org.name}`} description={`Solde actuel : ${fmtNumber(org.credits.balance)} (réservés ${fmtNumber(org.credits.reserved)}). Chaque ajustement est inscrit au registre et à l'audit.`}>
        <form className="mt-4 space-y-4" onSubmit={(e) => (e.preventDefault(), adjust.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Montant" htmlFor="adj-a" hint="Négatif uniquement pour un ajustement"><Input id="adj-a" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
            <Field label="Type" htmlFor="adj-t"><Select id="adj-t" value={type} onChange={(e) => setType(e.target.value)}><option value="BONUS">Bonus</option><option value="ADJUSTMENT">Ajustement</option><option value="REFUND">Remboursement</option></Select></Field>
          </div>
          <Field label="Motif" htmlFor="adj-r"><Textarea id="adj-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
          <div className="flex justify-end"><Button type="submit" loading={adjust.isPending} disabled={!Number(amount) || reason.trim().length < 3}>Appliquer</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
function Organizations() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const { data, page, setPage } = usePaged<AdminOrg>('orgs', '/admin/organizations', { search });
  const suspend = useMutation({ mutationFn: (o: AdminOrg) => api(`/admin/organizations/${o.id}`, { method: 'PATCH', body: { suspended: !o.suspended }, org: false }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'orgs'] }) });
  return (
    <>
      <Input className="mb-4 max-w-sm" placeholder="Rechercher une organisation" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} aria-label="Rechercher une organisation" />
      <Table head={['Organisation', 'Offre', 'Membres', 'Projets', 'Générations', 'Crédits', 'Statut', '']}>
        {data?.items.map((o) => (
          <tr key={o.id}>
            <td><span className="block">{o.name}</span><span className="text-xs text-muted">{o.slug}</span></td>
            <td>{o.plan}</td>
            <td>{o.counts.members}</td>
            <td>{o.counts.projects}</td>
            <td>{o.counts.generations}</td>
            <td className="tabular-nums">{fmtNumber(o.credits.balance)}</td>
            <td>{o.suspended ? <Badge tone="danger">Suspendue</Badge> : <Badge tone="success">Active</Badge>}</td>
            <td className="text-right whitespace-nowrap"><AdjustCredits org={o} /><Button size="sm" variant="ghost" onClick={() => suspend.mutate(o)}>{o.suspended ? 'Réactiver' : 'Suspendre'}</Button></td>
          </tr>
        ))}
      </Table>
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

interface AdminProvider { slug: string; name: string; enabled: boolean; platformKey: string | null; environmentKey: boolean; catalogSyncedAt: string | null; counts: { models: number; generations: number } }
function Providers() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin', 'providers'], queryFn: () => api<AdminProvider[]>('/admin/providers', { org: false }) });
  const [keys, setKeys] = useState<Record<string, string>>({});
  const update = useMutation({
    mutationFn: ({ slug, body }: { slug: string; body: Record<string, unknown> }) => api(`/admin/providers/${slug}`, { method: 'PATCH', body, org: false }),
    onSuccess: (_d, v) => (toast.success('Fournisseur mis à jour'), setKeys((k) => ({ ...k, [v.slug]: '' })), qc.invalidateQueries({ queryKey: ['admin', 'providers'] })),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {data?.map((p) => (
        <Card key={p.slug} className="space-y-3 p-5 text-sm">
          <div className="flex items-center gap-2">
            <p className="flex-1 font-medium">{p.name}</p>
            {p.enabled ? <Badge tone="success">Activé</Badge> : <Badge tone="warning">Désactivé</Badge>}
          </div>
          <p className="text-muted">{p.counts.models} modèles · {p.counts.generations} générations · {p.catalogSyncedAt ? `synchronisé le ${fmtDate(p.catalogSyncedAt)}` : 'jamais synchronisé'}</p>
          <p className="text-muted">Clé plateforme : {p.platformKey ? <span className="font-mono">{p.platformKey}</span> : p.environmentKey ? 'variable d’environnement' : 'aucune'}</p>
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), update.mutate({ slug: p.slug, body: { apiKey: keys[p.slug] } }))}>
            <Input type="password" autoComplete="off" placeholder="Nouvelle clé plateforme" value={keys[p.slug] ?? ''} onChange={(e) => setKeys({ ...keys, [p.slug]: e.target.value })} aria-label={`Clé plateforme ${p.name}`} />
            <Button type="submit" variant="secondary" disabled={(keys[p.slug] ?? '').trim().length < 10}>Enregistrer</Button>
          </form>
          <Button size="sm" variant={p.enabled ? 'outline' : 'primary'} onClick={() => update.mutate({ slug: p.slug, body: { enabled: !p.enabled } })}>{p.enabled ? 'Désactiver' : 'Activer'}</Button>
        </Card>
      ))}
    </div>
  );
}

interface AdminModel { id: string; externalId: string; name: string; vendor: string; category: string; status: string; enabled: boolean; provider: { slug: string } }
function Models() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const { data, page, setPage } = usePaged<AdminModel>('models', '/admin/models', { search, category });
  const toggle = useMutation({ mutationFn: (m: AdminModel) => api(`/admin/models/${m.id}`, { method: 'PATCH', body: { enabled: !m.enabled }, org: false }), onSuccess: () => (qc.invalidateQueries({ queryKey: ['admin', 'models'] }), qc.invalidateQueries({ queryKey: ['models'] })) });
  return (
    <>
      <div className="mb-4 flex gap-3">
        <Input className="max-w-sm" placeholder="Rechercher un modèle" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} aria-label="Rechercher un modèle" />
        <Select value={category} onChange={(e) => (setCategory(e.target.value), setPage(1))} className="w-40" aria-label="Catégorie"><option value="">Toutes</option><option value="VIDEO">Vidéo</option><option value="IMAGE">Image</option><option value="TEXT">Texte</option><option value="AUDIO">Audio</option></Select>
      </div>
      <Table head={['Modèle', 'Fournisseur', 'Catégorie', 'Statut', '']}>
        {data?.items.map((m) => (
          <tr key={m.id}>
            <td><span className="block">{m.name}</span><span className="font-mono text-[11px] text-faint">{m.externalId}</span></td>
            <td>{m.provider.slug}</td>
            <td>{m.category}</td>
            <td><Badge tone={m.status === 'available' ? 'success' : 'warning'}>{m.status}</Badge></td>
            <td className="text-right"><Button size="sm" variant="ghost" onClick={() => toggle.mutate(m)}>{m.enabled ? 'Désactiver' : 'Activer'}</Button></td>
          </tr>
        ))}
      </Table>
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

function Generations() {
  const [status, setStatus] = useState('');
  const { data, page, setPage } = usePaged<{ id: string; type: string; status: string; prompt: string; error: string | null; estimatedCredits: number; actualCredits: number | null; createdAt: string; organization: { name: string }; user: { email: string }; model: { name: string } | null; provider: { slug: string } }>('generations', '/admin/generations', { status });
  return (
    <>
      <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="mb-4 w-44" aria-label="Statut">
        <option value="">Tous les statuts</option>
        {['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'].map((s) => <option key={s} value={s}>{s}</option>)}
      </Select>
      <Table head={['Date', 'Organisation', 'Utilisateur', 'Modèle', 'Type', 'Statut', 'Crédits']}>
        {data?.items.map((g) => (
          <tr key={g.id} title={g.error ?? g.prompt}>
            <td className="whitespace-nowrap text-muted">{fmtDate(g.createdAt)}</td>
            <td>{g.organization.name}</td>
            <td>{g.user.email}</td>
            <td>{g.model?.name ?? g.provider.slug}</td>
            <td>{g.type}</td>
            <td><StatusBadge status={g.status} /></td>
            <td className="tabular-nums">{g.actualCredits ?? g.estimatedCredits}</td>
          </tr>
        ))}
      </Table>
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

function Costs() {
  const { data } = useQuery({ queryKey: ['admin', 'costs'], queryFn: () => api<{ provider: string; organization: string; generations: number; credits: number; providerCostUsd: string | null }[]>('/admin/costs', { org: false }) });
  if (!data?.length) return <EmptyState icon={ShieldCheck} title="Aucun coût enregistré" />;
  return (
    <Table head={['Fournisseur', 'Organisation', 'Générations', 'Crédits facturés', 'Coût fournisseur']}>
      {data.map((r) => <tr key={r.provider + r.organization}><td>{r.provider}</td><td>{r.organization}</td><td>{r.generations}</td><td>{fmtNumber(r.credits)}</td><td>{r.providerCostUsd ? `${Number(r.providerCostUsd).toFixed(4)} $` : '—'}</td></tr>)}
    </Table>
  );
}

function Logs() {
  const audit = usePaged<{ id: string; action: string; targetType: string | null; targetId: string | null; ip: string | null; createdAt: string; actor: { email: string } | null; organization: { name: string } | null }>('audit', '/admin/audit-logs');
  const calls = usePaged<{ id: string; operation: string; success: boolean; httpStatus: number | null; durationMs: number; error: string | null; createdAt: string; provider: { slug: string }; organization: { name: string } | null }>('calls', '/admin/provider-calls');
  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-3 text-sm font-medium">Journal d'audit</h2>
        <Table head={['Date', 'Acteur', 'Action', 'Cible', 'Organisation', 'IP']}>
          {audit.data?.items.map((a) => <tr key={a.id}><td className="whitespace-nowrap text-muted">{fmtDate(a.createdAt)}</td><td>{a.actor?.email ?? '—'}</td><td className="font-mono text-xs">{a.action}</td><td className="text-xs text-muted">{a.targetType ? `${a.targetType}:${a.targetId}` : '—'}</td><td>{a.organization?.name ?? '—'}</td><td className="text-muted">{a.ip ?? '—'}</td></tr>)}
        </Table>
        {audit.data && <Pager page={audit.page} pageSize={audit.data.pageSize} total={audit.data.total} onPage={audit.setPage} />}
      </section>
      <section>
        <h2 className="mb-3 text-sm font-medium">Appels fournisseurs</h2>
        <Table head={['Date', 'Fournisseur', 'Opération', 'Résultat', 'Latence', 'Organisation']}>
          {calls.data?.items.map((c) => <tr key={c.id} title={c.error ?? undefined}><td className="whitespace-nowrap text-muted">{fmtDate(c.createdAt)}</td><td>{c.provider.slug}</td><td className="font-mono text-xs">{c.operation}</td><td>{c.success ? <Badge tone="success">{c.httpStatus ?? 'OK'}</Badge> : <Badge tone="danger">{c.httpStatus ?? 'Erreur'}</Badge>}</td><td>{c.durationMs} ms</td><td>{c.organization?.name ?? '—'}</td></tr>)}
        </Table>
        {calls.data && <Pager page={calls.page} pageSize={calls.data.pageSize} total={calls.data.total} onPage={calls.setPage} />}
      </section>
    </div>
  );
}

function Config() {
  const qc = useQueryClient();
  const isSuper = useSession((s) => s.me?.user.role === 'SUPER_ADMIN');
  const { data } = useQuery({ queryKey: ['admin', 'config'], queryFn: () => api<{ key: string; value: unknown; updatedAt: string }[]>('/admin/config', { org: false }) });
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error('La valeur doit être du JSON valide (ex. 100, "texte", {"a":1})');
      }
      return api('/admin/config', { method: 'PUT', body: { key, value: parsed }, org: false });
    },
    onSuccess: () => (toast.success('Paramètre enregistré'), qc.invalidateQueries({ queryKey: ['admin', 'config'] })),
  });
  return (
    <div className="space-y-4">
      <Table head={['Clé', 'Valeur', 'Modifié']}>
        {data?.map((c) => (
          <tr key={c.key} className={isSuper ? 'cursor-pointer hover:bg-surface-2' : ''} onClick={() => isSuper && (setKey(c.key), setValue(JSON.stringify(c.value)))}>
            <td className="font-mono text-xs">{c.key}</td>
            <td className="max-w-lg truncate font-mono text-xs">{JSON.stringify(c.value)}</td>
            <td className="text-muted">{fmtDate(c.updatedAt)}</td>
          </tr>
        ))}
      </Table>
      {isSuper ? (
        <form className="grid gap-3 md:grid-cols-[260px_1fr_auto]" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="credits.fallback.video" aria-label="Clé" required />
          <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Valeur JSON" aria-label="Valeur JSON" className="font-mono" required />
          <Button type="submit" loading={save.isPending}>Enregistrer</Button>
        </form>
      ) : (
        <p className="text-xs text-muted">Seul un super-administrateur peut modifier la configuration.</p>
      )}
    </div>
  );
}

export function AdminPage() {
  const role = useSession((s) => s.me?.user.role);
  if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') return <Page><EmptyState icon={ShieldCheck} title="Accès réservé" description="Cette section est réservée aux administrateurs de la plateforme." /></Page>;
  return (
    <Page wide>
      <PageHeader title="Administration" description="Pilotage de la plateforme : comptes, fournisseurs, coûts et journaux." />
      <Stats />
      <Tabs defaultValue="users">
        <TabsList className="mb-5 flex-wrap">
          {[['users', 'Utilisateurs'], ['orgs', 'Organisations'], ['providers', 'Fournisseurs'], ['models', 'Modèles'], ['generations', 'Générations'], ['costs', 'Coûts'], ['logs', 'Journaux'], ['config', 'Configuration']].map(([v, l]) => <TabsTrigger key={v} value={v!}>{l}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="users"><Users /></TabsContent>
        <TabsContent value="orgs"><Organizations /></TabsContent>
        <TabsContent value="providers"><Providers /></TabsContent>
        <TabsContent value="models"><Models /></TabsContent>
        <TabsContent value="generations"><Generations /></TabsContent>
        <TabsContent value="costs"><Costs /></TabsContent>
        <TabsContent value="logs"><Logs /></TabsContent>
        <TabsContent value="config"><Config /></TabsContent>
      </Tabs>
    </Page>
  );
}
