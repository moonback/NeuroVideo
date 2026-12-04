import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, CheckCircle2, KeyRound, Monitor, Plug, Trash2, User, Users, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Field, Input, PageHeader, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { api, type Me, type OrgRole } from '@/lib/api';
import { fmtDate, timeAgo } from '@/lib/format';
import { useCan, useCurrentOrg, useSession } from '@/lib/store';

const ROLE_LABEL: Record<OrgRole, string> = { OWNER: 'Propriétaire', ADMIN: 'Administrateur', EDITOR: 'Éditeur', VIEWER: 'Lecteur' };

async function reloadMe() {
  const me = await api<Me>('/auth/me', { org: false });
  useSession.getState().setMe(me);
  return me;
}

function ProfileTab() {
  const me = useSession((s) => s.me)!;
  const qc = useQueryClient();
  const [name, setName] = useState(me.user.name);
  const [locale, setLocale] = useState(me.user.locale);
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const saveProfile = useMutation({ mutationFn: () => api('/auth/me', { method: 'PATCH', body: { name, locale }, org: false }), onSuccess: async () => (await reloadMe(), toast.success('Profil mis à jour')) });
  const changePassword = useMutation({
    mutationFn: () => api('/auth/change-password', { body: { currentPassword, newPassword }, org: false }),
    onSuccess: () => (setCurrent(''), setNew(''), toast.success('Mot de passe modifié — les autres sessions ont été fermées'), qc.invalidateQueries({ queryKey: ['sessions'] })),
  });
  const resend = useMutation({ mutationFn: () => api('/auth/resend-verification', { method: 'POST', org: false }), onSuccess: () => toast.success('E-mail de vérification envoyé') });
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: () => api<{ id: string; ip: string | null; userAgent: string | null; lastSeenAt: string; current: boolean }[]>('/auth/sessions', { org: false }) });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE', org: false }), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  const revokeOthers = useMutation({ mutationFn: () => api('/auth/sessions/revoke-others', { method: 'POST', org: false }), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Profil" icon={User} />
        <form className="space-y-4 px-5 pb-5" onSubmit={(e) => (e.preventDefault(), saveProfile.mutate())}>
          <Field label="Nom" htmlFor="pn"><Input id="pn" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} /></Field>
          <Field label="E-mail" htmlFor="pe" hint={me.user.emailVerified ? 'Adresse vérifiée' : 'Adresse non vérifiée'}><Input id="pe" value={me.user.email} disabled /></Field>
          <Field label="Langue de l'interface" htmlFor="pl">
            <Select id="pl" value={locale} onChange={(e) => setLocale(e.target.value)}><option value="fr">Français</option><option value="en">English</option></Select>
          </Field>
          <div className="flex justify-between">
            {!me.user.emailVerified ? <Button type="button" variant="ghost" onClick={() => resend.mutate()} loading={resend.isPending}>Renvoyer la vérification</Button> : <span />}
            <Button type="submit" loading={saveProfile.isPending}>Enregistrer</Button>
          </div>
        </form>
      </Card>
      <Card>
        <CardHeader title="Mot de passe" icon={KeyRound} />
        <form className="space-y-4 px-5 pb-5" onSubmit={(e) => (e.preventDefault(), changePassword.mutate())}>
          <Field label="Mot de passe actuel" htmlFor="cp"><Input id="cp" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrent(e.target.value)} required /></Field>
          <Field label="Nouveau mot de passe" htmlFor="np" hint="10 caractères minimum, avec lettres et chiffres."><Input id="np" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNew(e.target.value)} required /></Field>
          <div className="flex justify-end"><Button type="submit" loading={changePassword.isPending}>Modifier</Button></div>
        </form>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title="Sessions actives" icon={Monitor} action={<Button size="sm" variant="ghost" onClick={() => revokeOthers.mutate()}>Fermer les autres sessions</Button>} />
        <ul className="divide-y divide-line">
          {sessions?.map((s) => (
            <li key={s.id} className="flex items-center gap-4 px-5 py-3 text-sm">
              <Monitor className="size-4 text-muted" />
              <span className="min-w-0 flex-1 truncate">{s.userAgent ?? 'Navigateur inconnu'} <span className="text-faint">· {s.ip ?? '—'} · {timeAgo(s.lastSeenAt)}</span></span>
              {s.current ? <Badge tone="success">Cette session</Badge> : <Button size="sm" variant="ghost" onClick={() => revoke.mutate(s.id)}>Fermer</Button>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

interface Member { id: string; role: OrgRole; user: { id: string; name: string; email: string }; joinedAt: string }
interface Invitation { id: string; email: string; role: OrgRole; expiresAt: string }

function OrganizationTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const org = useCurrentOrg();
  const me = useSession((s) => s.me)!;
  const isAdmin = useCan('ADMIN');
  const [orgName, setOrgName] = useState(org?.name ?? '');
  const [newOrg, setNewOrg] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('EDITOR');
  const [workspace, setWorkspace] = useState('');
  const { data: members } = useQuery({ queryKey: ['members'], queryFn: () => api<Member[]>('/organizations/current/members') });
  const { data: invitations } = useQuery({ queryKey: ['invitations'], queryFn: () => api<Invitation[]>('/organizations/current/invitations'), enabled: isAdmin });
  const { data: workspaces } = useQuery({ queryKey: ['workspaces'], queryFn: () => api<{ id: string; name: string }[]>('/organizations/current/workspaces') });
  const rename = useMutation({ mutationFn: () => api('/organizations/current', { method: 'PATCH', body: { name: orgName } }), onSuccess: async () => (await reloadMe(), toast.success('Organisation renommée')) });
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/organizations', { body: { name: newOrg }, org: false }),
    onSuccess: async (o) => {
      await reloadMe();
      useSession.getState().setOrganization(o.id);
      qc.clear();
      toast.success('Organisation créée');
      navigate('/');
    },
  });
  const invite = useMutation({
    mutationFn: () => api('/organizations/current/invitations', { body: { email: inviteEmail, role: inviteRole } }),
    onSuccess: () => (setInviteEmail(''), toast.success('Invitation envoyée par e-mail'), qc.invalidateQueries({ queryKey: ['invitations'] })),
  });
  const revokeInvite = useMutation({ mutationFn: (id: string) => api(`/organizations/current/invitations/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['invitations'] }) });
  const setRole = useMutation({ mutationFn: ({ id, role }: { id: string; role: OrgRole }) => api(`/organizations/current/members/${id}`, { method: 'PATCH', body: { role } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['members'] }) });
  const removeMember = useMutation({ mutationFn: (id: string) => api(`/organizations/current/members/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['members'] }) });
  const addWorkspace = useMutation({ mutationFn: () => api('/organizations/current/workspaces', { body: { name: workspace } }), onSuccess: () => (setWorkspace(''), qc.invalidateQueries({ queryKey: ['workspaces'] })) });

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Organisation" icon={Building2} description={org ? `Votre rôle : ${ROLE_LABEL[org.role]}` : undefined} />
        <form className="flex gap-2 px-5 pb-5" onSubmit={(e) => (e.preventDefault(), rename.mutate())}>
          <Input value={orgName} onChange={(e) => setOrgName(e.target.value)} disabled={!isAdmin} aria-label="Nom de l'organisation" minLength={2} maxLength={80} />
          {isAdmin && <Button type="submit" loading={rename.isPending}>Renommer</Button>}
        </form>
        <div className="border-t border-line px-5 py-4">
          <p className="mb-2 text-sm font-medium">Espaces de travail</p>
          <div className="mb-3 flex flex-wrap gap-1.5">{workspaces?.map((w) => <Badge key={w.id}>{w.name}</Badge>)}</div>
          {isAdmin && (
            <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), addWorkspace.mutate())}>
              <Input value={workspace} onChange={(e) => setWorkspace(e.target.value)} placeholder="Nouvel espace" aria-label="Nom du nouvel espace" minLength={2} />
              <Button type="submit" variant="secondary" disabled={workspace.trim().length < 2}>Ajouter</Button>
            </form>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Nouvelle organisation" icon={Building2} description="Les données de chaque organisation sont strictement isolées." />
        <form className="flex gap-2 px-5 pb-5" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
          <Input value={newOrg} onChange={(e) => setNewOrg(e.target.value)} placeholder="Nom de l'organisation" aria-label="Nom de la nouvelle organisation" minLength={2} maxLength={80} required />
          <Button type="submit" loading={create.isPending}>Créer</Button>
        </form>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title="Membres" icon={Users} />
        <ul className="divide-y divide-line">
          {members?.map((m) => (
            <li key={m.id} className="flex items-center gap-4 px-5 py-3 text-sm">
              <span className="grid size-8 place-items-center rounded-full bg-surface-3 text-xs font-semibold">{m.user.name.slice(0, 1).toUpperCase()}</span>
              <span className="min-w-0 flex-1"><span className="block truncate">{m.user.name}</span><span className="text-xs text-muted">{m.user.email}</span></span>
              {isAdmin && m.role !== 'OWNER' && m.user.id !== me.user.id ? (
                <>
                  <Select value={m.role} onChange={(e) => setRole.mutate({ id: m.id, role: e.target.value as OrgRole })} className="w-40" aria-label={`Rôle de ${m.user.name}`}>
                    {(['ADMIN', 'EDITOR', 'VIEWER'] as const).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </Select>
                  <ConfirmDialog title="Retirer ce membre ?" description={`${m.user.name} perdra l'accès à l'organisation.`} confirmLabel="Retirer" onConfirm={() => removeMember.mutate(m.id)} trigger={<Button size="icon-sm" variant="ghost" aria-label={`Retirer ${m.user.name}`}><Trash2 /></Button>} />
                </>
              ) : (
                <Badge>{ROLE_LABEL[m.role]}</Badge>
              )}
            </li>
          ))}
        </ul>
        {isAdmin && (
          <div className="border-t border-line px-5 py-4">
            <form className="flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), invite.mutate())}>
              <Input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="email@exemple.com" required className="min-w-60 flex-1" aria-label="E-mail à inviter" />
              <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as OrgRole)} className="w-40" aria-label="Rôle"><option value="ADMIN">Administrateur</option><option value="EDITOR">Éditeur</option><option value="VIEWER">Lecteur</option></Select>
              <Button type="submit" loading={invite.isPending}>Inviter</Button>
            </form>
            {!!invitations?.length && (
              <ul className="mt-3 space-y-1.5 text-sm">
                {invitations.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 text-muted">
                    <span className="flex-1">{i.email} · {ROLE_LABEL[i.role]} · expire le {fmtDate(i.expiresAt)}</span>
                    <Button size="sm" variant="ghost" onClick={() => revokeInvite.mutate(i.id)}>Révoquer</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

interface Provider {
  slug: string;
  name: string;
  enabled: boolean;
  requiresApiKey: boolean;
  categories: string[];
  catalogSyncedAt: string | null;
  modelCount: number;
  organizationKey: string | null;
  platformKeyAvailable: boolean;
  lastTest: { at: string; ok: boolean; message: string | null } | null;
}

function ProviderCard({ p }: { p: Provider }) {
  const qc = useQueryClient();
  const isAdmin = useCan('ADMIN');
  const [key, setKey] = useState('');
  const done = () => (void qc.invalidateQueries({ queryKey: ['providers'] }), void qc.invalidateQueries({ queryKey: ['models'] }));
  const save = useMutation({ mutationFn: () => api(`/ai/providers/${p.slug}/key`, { method: 'PUT', body: { apiKey: key } }), onSuccess: () => (setKey(''), toast.success('Clé enregistrée (chiffrée côté serveur)'), done()) });
  const remove = useMutation({ mutationFn: () => api(`/ai/providers/${p.slug}/key`, { method: 'DELETE' }), onSuccess: () => (toast.success('Clé supprimée'), done()) });
  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; message: string }>(`/ai/providers/${p.slug}/test`, { method: 'POST' }),
    onSuccess: (r) => (r.ok ? toast.success(r.message || 'Connexion réussie') : toast.error(r.message), done()),
  });
  return (
    <Card data-testid={`provider-${p.slug}`}>
      <CardHeader title={p.name} icon={Plug} description={`${p.categories.join(' · ')} · ${p.modelCount} modèle(s) disponibles${p.catalogSyncedAt ? ` · synchronisé ${timeAgo(p.catalogSyncedAt)}` : ''}`} action={!p.enabled && <Badge tone="warning">Désactivé par l'administrateur</Badge>} />
      <div className="space-y-3 px-5 pb-5 text-sm">
        <p className="text-muted">
          {p.organizationKey ? <>Clé de l'organisation : <span className="font-mono">{p.organizationKey}</span></> : p.platformKeyAvailable ? 'Clé de la plateforme utilisée (aucune clé propre à l’organisation).' : p.requiresApiKey ? 'Aucune clé configurée.' : 'Ce fournisseur ne nécessite pas de clé.'}
        </p>
        {p.lastTest && (
          <p className={p.lastTest.ok ? 'flex items-center gap-1.5 text-success' : 'flex items-center gap-1.5 text-danger'}>
            {p.lastTest.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />} Test du {fmtDate(p.lastTest.at)} {p.lastTest.message && `— ${p.lastTest.message}`}
          </p>
        )}
        {isAdmin && p.requiresApiKey && (
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
            <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={p.organizationKey ? 'Remplacer la clé' : 'Clé API'} autoComplete="off" aria-label={`Clé API ${p.name}`} minLength={10} />
            <Button type="submit" loading={save.isPending} disabled={key.trim().length < 10}>Enregistrer</Button>
          </form>
        )}
        <div className="flex gap-2">
          {isAdmin && <Button variant="secondary" size="sm" onClick={() => test.mutate()} loading={test.isPending}>Tester la connexion</Button>}
          {isAdmin && p.organizationKey && <ConfirmDialog title="Supprimer la clé ?" description="Les générations utiliseront la clé de la plateforme si elle existe, sinon elles seront refusées." confirmLabel="Supprimer" onConfirm={() => remove.mutate()} trigger={<Button size="sm" variant="ghost">Supprimer la clé</Button>} />}
        </div>
        {!isAdmin && <p className="text-xs text-faint">Seuls les administrateurs de l'organisation gèrent les clés.</p>}
      </div>
    </Card>
  );
}

function ProvidersTab() {
  const { data, isPending } = useQuery({ queryKey: ['providers'], queryFn: () => api<Provider[]>('/ai/providers') });
  if (isPending) return <Skeleton className="h-48" />;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {data?.map((p) => <ProviderCard key={p.slug} p={p} />)}
      <p className="text-xs text-muted lg:col-span-2">Les clés sont chiffrées (AES-256-GCM) avec une clé issue de l'environnement du serveur et ne sont jamais renvoyées au navigateur.</p>
    </div>
  );
}

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'profile';
  return (
    <Page>
      <PageHeader title="Paramètres" />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
        <TabsList className="mb-6">
          <TabsTrigger value="profile">Profil et sécurité</TabsTrigger>
          <TabsTrigger value="organization">Organisation</TabsTrigger>
          <TabsTrigger value="providers">Fournisseurs IA</TabsTrigger>
        </TabsList>
        <TabsContent value="profile"><ProfileTab /></TabsContent>
        <TabsContent value="organization"><OrganizationTab /></TabsContent>
        <TabsContent value="providers"><ProvidersTab /></TabsContent>
      </Tabs>
    </Page>
  );
}
