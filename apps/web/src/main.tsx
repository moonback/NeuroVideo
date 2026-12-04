import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import { MutationCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useLocation, useSearchParams } from 'react-router';
import { toast, Toaster } from 'sonner';
import { AppLayout } from './components/layout';
import { Spinner, TooltipProvider } from './components/ui';
import { api, ApiError, type Me } from './lib/api';
import { useSession } from './lib/store';
import { AcceptInvitationPage, ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage, safeNext, VerifyEmailPage } from './pages/auth';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2 },
  },
  // Toute mutation sans gestion d'erreur dédiée affiche l'erreur renvoyée par l'API.
  mutationCache: new MutationCache({ onError: (error, _v, _c, mutation) => void (!mutation.options.onError && toast.error(error.message)) }),
});

const page = <T,>(load: () => Promise<T>, name: keyof T) => lazy(async () => ({ default: (await load())[name] as ComponentType }));

const Dashboard = page(() => import('./pages/dashboard'), 'DashboardPage');
const Projects = page(() => import('./pages/projects'), 'ProjectsPage');
const NewProject = page(() => import('./pages/projects'), 'NewProjectPage');
const Generate = page(() => import('./pages/generate'), 'GeneratePage');
const Media = page(() => import('./pages/media'), 'MediaPage');
const Storyboards = page(() => import('./pages/storyboards'), 'StoryboardsPage');
const Storyboard = page(() => import('./pages/storyboards'), 'StoryboardPage');
const Scripts = page(() => import('./pages/scripts'), 'ScriptsPage');
const Models = page(() => import('./pages/models'), 'ModelsPage');
const History = page(() => import('./pages/history'), 'HistoryPage');
const Credits = page(() => import('./pages/credits'), 'CreditsPage');
const Settings = page(() => import('./pages/settings'), 'SettingsPage');
const Admin = page(() => import('./pages/admin'), 'AdminPage');
const EditorHome = page(() => import('./editor/EditorPage'), 'EditorHome');
const Editor = page(() => import('./editor/EditorPage'), 'EditorPage');

function FullScreenSpinner() {
  return (
    <div className="grid h-full place-items-center">
      <Spinner className="size-6" />
    </div>
  );
}

/** Charge la session depuis le cookie HttpOnly ; un visiteur non connecté est envoyé vers /login?next=… */
function RequireAuth({ children }: { children: ReactNode }) {
  const setMe = useSession((st) => st.setMe);
  const hasMe = useSession((st) => st.me !== null);
  const location = useLocation();
  const { isPending, error } = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const me = await api<Me>('/auth/me', { org: false });
      setMe(me);
      return me;
    },
    staleTime: Infinity,
  });
  if (isPending && !hasMe) return <FullScreenSpinner />;
  if (error || !hasMe) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return children;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const me = useSession((st) => st.me);
  const [params] = useSearchParams();
  return me ? <Navigate to={safeNext(params.get('next'))} replace /> : children;
}

const s = (node: ReactNode) => <Suspense fallback={<FullScreenSpinner />}>{node}</Suspense>;

const router = createBrowserRouter([
  { path: '/login', element: <GuestOnly><LoginPage /></GuestOnly> },
  { path: '/register', element: <GuestOnly><RegisterPage /></GuestOnly> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/verify-email', element: <VerifyEmailPage /> },
  { path: '/invitations/accept', element: <RequireAuth><AcceptInvitationPage /></RequireAuth> },
  // L'éditeur occupe tout l'écran, hors du gabarit principal.
  { path: '/editor/:projectId', element: <RequireAuth>{s(<Editor />)}</RequireAuth> },
  {
    path: '/',
    element: <RequireAuth><AppLayout /></RequireAuth>,
    children: [
      { index: true, element: s(<Dashboard />) },
      { path: 'projects', element: s(<Projects />) },
      { path: 'projects/new', element: s(<NewProject />) },
      { path: 'generate', element: s(<Generate />) },
      { path: 'editor', element: s(<EditorHome />) },
      { path: 'media', element: s(<Media />) },
      { path: 'storyboards', element: s(<Storyboards />) },
      { path: 'storyboards/:id', element: s(<Storyboard />) },
      { path: 'scripts', element: s(<Scripts />) },
      { path: 'models', element: s(<Models />) },
      { path: 'history', element: s(<History />) },
      { path: 'credits', element: s(<Credits />) },
      { path: 'settings', element: s(<Settings />) },
      { path: 'admin', element: s(<Admin />) },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <RouterProvider router={router} />
        <Toaster theme="dark" position="bottom-right" richColors closeButton />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
