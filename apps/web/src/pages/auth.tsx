import { zodResolver } from '@hookform/resolvers/zod';
import { forgotPasswordSchema, loginSchema, registerSchema } from '@neurovideo/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button, Field, Input, Spinner } from '@/components/ui';
import { api, ApiError, type Me } from '@/lib/api';
import { useSession } from '@/lib/store';

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="relative grid min-h-full place-items-center overflow-hidden px-4 py-12">
      <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[820px] -translate-x-1/2 rounded-full bg-accent/15 blur-[120px]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-40 left-1/4 h-[360px] w-[520px] rounded-full bg-electric/10 blur-[120px]" />
      <div className="relative w-full max-w-sm animate-fade-in">
        <div className="mb-8 flex items-center justify-center gap-2.5">
          <div className="grid size-9 place-items-center rounded-xl bg-brand shadow-[0_0_32px_-6px_var(--color-accent)]">
            <svg viewBox="0 0 24 24" className="size-4 fill-white"><path d="M8 5v14l11-7z" /></svg>
          </div>
          <span className="text-lg font-semibold tracking-tight">Neuro<span className="text-gradient">Video</span></span>
        </div>
        <div className="rounded-2xl border border-line bg-surface/90 p-7 shadow-2xl backdrop-blur">
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
        {footer && <p className="mt-5 text-center text-sm text-muted">{footer}</p>}
      </div>
    </div>
  );
}

/** Chemin de retour : interne uniquement (pas de redirection ouverte). */
export function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

/** Après connexion : charge le profil, puis revient vers la page demandée. */
function useAfterAuth() {
  const setMe = useSession((s) => s.setMe);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return async () => {
    const me = await api<Me>('/auth/me', { org: false });
    qc.clear();
    setMe(me);
    navigate(safeNext(params.get('next')), { replace: true });
  };
}

export function LoginPage() {
  const after = useAfterAuth();
  const [params] = useSearchParams();
  const form = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await api('/auth/login', { body: values, org: false });
      await after();
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : 'Connexion impossible' });
    }
  });
  return (
    <AuthShell title="Bon retour" subtitle="Connectez-vous à votre studio." footer={<>Pas encore de compte ? <Link className="text-accent hover:underline" to={`/register${params.size ? `?${params}` : ''}`}>Créer un compte</Link></>}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label="E-mail" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" autoFocus {...form.register('email')} />
        </Field>
        <Field label="Mot de passe" htmlFor="password" error={form.formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" {...form.register('password')} />
        </Field>
        {form.formState.errors.root && <p role="alert" className="text-sm text-danger">{form.formState.errors.root.message}</p>}
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>Se connecter</Button>
        <Link to="/forgot-password" className="block text-center text-xs text-muted hover:text-fg">Mot de passe oublié ?</Link>
      </form>
    </AuthShell>
  );
}

export function RegisterPage() {
  const after = useAfterAuth();
  const [params] = useSearchParams();
  const form = useForm<z.infer<typeof registerSchema>>({ resolver: zodResolver(registerSchema) });
  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await api('/auth/register', { body: values, org: false });
      toast.success('Compte créé — un e-mail de vérification vous a été envoyé.');
      await after();
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : 'Inscription impossible' });
    }
  });
  return (
    <AuthShell title="Créer votre studio" subtitle="Une organisation et des crédits de bienvenue sont créés automatiquement." footer={<>Déjà inscrit ? <Link className="text-accent hover:underline" to={`/login${params.size ? `?${params}` : ''}`}>Se connecter</Link></>}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label="Nom" htmlFor="name" error={form.formState.errors.name?.message}>
          <Input id="name" autoComplete="name" autoFocus {...form.register('name')} />
        </Field>
        <Field label="E-mail" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register('email')} />
        </Field>
        <Field label="Mot de passe" htmlFor="password" hint="10 caractères minimum, avec lettres et chiffres." error={form.formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" {...form.register('password')} />
        </Field>
        {form.formState.errors.root && <p role="alert" className="text-sm text-danger">{form.formState.errors.root.message}</p>}
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>Créer mon compte</Button>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const form = useForm<z.infer<typeof forgotPasswordSchema>>({ resolver: zodResolver(forgotPasswordSchema) });
  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await api('/auth/forgot-password', { body: values, org: false });
      setSent(true);
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : 'Erreur' });
    }
  });
  return (
    <AuthShell title="Mot de passe oublié" footer={<Link className="text-accent hover:underline" to="/login">Retour à la connexion</Link>}>
      {sent ? (
        <p className="text-sm text-muted">Si un compte existe pour cette adresse, un lien de réinitialisation valable une heure vient d'être envoyé.</p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <Field label="E-mail" htmlFor="email" error={form.formState.errors.email?.message}>
            <Input id="email" type="email" autoComplete="email" autoFocus {...form.register('email')} />
          </Field>
          {form.formState.errors.root && <p role="alert" className="text-sm text-danger">{form.formState.errors.root.message}</p>}
          <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>Envoyer le lien</Button>
        </form>
      )}
    </AuthShell>
  );
}

const resetForm = z.object({ password: registerSchema.shape.password, confirm: z.string() }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Les mots de passe diffèrent' });
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const form = useForm<z.infer<typeof resetForm>>({ resolver: zodResolver(resetForm) });
  const onSubmit = form.handleSubmit(async ({ password }) => {
    try {
      await api('/auth/reset-password', { body: { token, password }, org: false });
      toast.success('Mot de passe mis à jour. Connectez-vous.');
      navigate('/login', { replace: true });
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : 'Lien invalide ou expiré' });
    }
  });
  return (
    <AuthShell title="Nouveau mot de passe" footer={<Link className="text-accent hover:underline" to="/login">Retour à la connexion</Link>}>
      {!token ? (
        <p className="text-sm text-danger">Lien incomplet : le jeton est manquant.</p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <Field label="Nouveau mot de passe" htmlFor="password" error={form.formState.errors.password?.message}>
            <Input id="password" type="password" autoComplete="new-password" autoFocus {...form.register('password')} />
          </Field>
          <Field label="Confirmation" htmlFor="confirm" error={form.formState.errors.confirm?.message}>
            <Input id="confirm" type="password" autoComplete="new-password" {...form.register('confirm')} />
          </Field>
          {form.formState.errors.root && <p role="alert" className="text-sm text-danger">{form.formState.errors.root.message}</p>}
          <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>Enregistrer</Button>
        </form>
      )}
    </AuthShell>
  );
}

/** Résultat d'un jeton à usage unique (vérification d'e-mail, invitation). */
function TokenAction({ title, run, success, next }: { title: string; run: (token: string) => Promise<void>; success: string; next: { to: string; label: string } }) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<{ status: 'pending' | 'ok' | 'error'; message?: string }>({ status: 'pending' });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // StrictMode : jeton à usage unique, ne pas l'envoyer deux fois.
    started.current = true;
    if (!token) return setState({ status: 'error', message: 'Jeton manquant dans le lien.' });
    run(token).then(
      () => setState({ status: 'ok' }),
      (e: unknown) => setState({ status: 'error', message: e instanceof ApiError ? e.message : 'Lien invalide ou expiré.' }),
    );
  }, [token, run]);
  return (
    <AuthShell title={title}>
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        {state.status === 'pending' && <Spinner className="size-6" />}
        {state.status === 'ok' && <><CheckCircle2 className="size-10 text-success" /><p className="text-sm">{success}</p></>}
        {state.status === 'error' && <><XCircle className="size-10 text-danger" /><p className="text-sm text-danger">{state.message}</p></>}
        {state.status !== 'pending' && <Button asChild variant="secondary"><Link to={next.to}>{next.label}</Link></Button>}
      </div>
    </AuthShell>
  );
}

const verify = async (token: string) => {
  await api('/auth/verify-email', { body: { token }, org: false });
};
export function VerifyEmailPage() {
  const me = useSession((s) => s.me);
  return <TokenAction title="Vérification de l'e-mail" run={verify} success="Votre adresse e-mail est vérifiée." next={me ? { to: '/', label: 'Aller au tableau de bord' } : { to: '/login', label: 'Se connecter' }} />;
}

const accept = async (token: string) => {
  const res = await api<{ organizationId: string }>('/organizations/invitations/accept', { body: { token }, org: false });
  const me = await api<Me>('/auth/me', { org: false });
  useSession.getState().setMe(me);
  useSession.getState().setOrganization(res.organizationId);
};
/** Rendue sous la garde d'authentification : un visiteur est d'abord envoyé vers /login?next=… */
export function AcceptInvitationPage() {
  return <TokenAction title="Invitation" run={accept} success="Vous avez rejoint l'organisation." next={{ to: '/', label: 'Ouvrir le studio' }} />;
}
