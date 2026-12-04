import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Building2,
  Check,
  ChevronsUpDown,
  Clapperboard,
  Coins,
  Cpu,
  CreditCard,
  FolderOpen,
  History,
  Images,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { api, type Credits } from '@/lib/api';
import { cn, fmtNumber, timeAgo } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { useRealtime } from '@/lib/realtime';
import { useCurrentOrg, useSession, useUi } from '@/lib/store';
import { Badge, Button, Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownSeparator, DropdownTrigger, Tip } from './ui';

type NavKey = Parameters<ReturnType<typeof useT>>[0];
const SECTIONS: { title: NavKey; items: { to: string; label: NavKey; icon: LucideIcon; end?: boolean }[] }[] = [
  {
    title: 'nav.create',
    items: [
      { to: '/', label: 'nav.dashboard', icon: LayoutDashboard, end: true },
      { to: '/projects/new', label: 'nav.newProject', icon: Plus },
      { to: '/generate', label: 'nav.generate', icon: Sparkles },
      { to: '/editor', label: 'nav.editor', icon: Clapperboard },
      { to: '/scripts', label: 'nav.scripts', icon: ScrollText },
      { to: '/storyboards', label: 'nav.storyboards', icon: LayoutGrid },
    ],
  },
  {
    title: 'nav.library',
    items: [
      { to: '/projects', label: 'nav.projects', icon: FolderOpen, end: true },
      { to: '/media', label: 'nav.media', icon: Images },
      { to: '/history', label: 'nav.history', icon: History },
      { to: '/models', label: 'nav.models', icon: Cpu },
    ],
  },
  {
    title: 'nav.account',
    items: [
      { to: '/credits', label: 'nav.credits', icon: CreditCard },
      { to: '/settings', label: 'nav.settings', icon: Settings },
    ],
  },
];

function Sidebar() {
  const t = useT();
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const toggle = useUi((s) => s.toggleSidebar);
  const isAdmin = useSession((s) => s.me?.user.role === 'ADMIN' || s.me?.user.role === 'SUPER_ADMIN');
  const sections = isAdmin ? [...SECTIONS, { title: 'nav.account' as NavKey, items: [{ to: '/admin', label: 'nav.admin' as NavKey, icon: ShieldCheck }] }] : SECTIONS;
  return (
    <aside className={cn('flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200', collapsed ? 'w-[68px]' : 'w-60')} aria-label="Navigation principale">
      <div className="flex h-14 items-center gap-2.5 px-4">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand shadow-[0_0_24px_-6px_var(--color-accent)]">
          <svg viewBox="0 0 24 24" className="size-4 fill-white"><path d="M8 5v14l11-7z" /></svg>
        </div>
        {!collapsed && <span className="text-[15px] font-semibold tracking-tight">Neuro<span className="text-gradient">Video</span></span>}
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-3">
        {sections.map((section, i) => (
          <div key={i}>
            {!collapsed && i < SECTIONS.length && <p className="mb-1.5 px-2 text-[10px] font-semibold tracking-[0.12em] text-faint uppercase">{t(section.title)}</p>}
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const link = (
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      cn(
                        'group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg',
                        isActive && 'bg-surface-2 text-fg before:absolute before:top-2 before:bottom-2 before:-left-3 before:w-0.5 before:rounded-full before:bg-brand',
                        collapsed && 'justify-center',
                      )
                    }
                  >
                    <item.icon className="size-[18px] shrink-0" />
                    {!collapsed && <span className="truncate">{t(item.label)}</span>}
                  </NavLink>
                );
                return <li key={item.to}>{collapsed ? <Tip label={t(item.label)} side="right">{link}</Tip> : link}</li>;
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-line p-3">
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={toggle} aria-label={collapsed ? 'Déplier la barre latérale' : 'Replier la barre latérale'}>
          {collapsed ? <PanelLeftOpen /> : <><PanelLeftClose /> Replier</>}
        </Button>
      </div>
    </aside>
  );
}

function OrgSwitcher() {
  const me = useSession((s) => s.me);
  const setOrganization = useSession((s) => s.setOrganization);
  const current = useCurrentOrg();
  const qc = useQueryClient();
  const navigate = useNavigate();
  if (!me) return null;
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <button className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm hover:bg-surface-3" aria-label="Changer d'espace de travail">
          <Building2 className="size-4 text-accent" />
          <span className="max-w-40 truncate">{current?.name ?? 'Organisation'}</span>
          <ChevronsUpDown className="size-3.5 text-faint" />
        </button>
      </DropdownTrigger>
      <DropdownContent align="start" className="w-64">
        <DropdownLabel>Organisations</DropdownLabel>
        {me.organizations.map((o) => (
          <DropdownItem
            key={o.id}
            onSelect={() => {
              setOrganization(o.id);
              qc.clear();
              navigate('/');
            }}
          >
            <Building2 />
            <span className="flex-1 truncate">{o.name}</span>
            <Badge>{o.role}</Badge>
            {o.id === current?.id && <Check className="!text-accent" />}
          </DropdownItem>
        ))}
        <DropdownSeparator />
        <DropdownItem onSelect={() => navigate('/settings?tab=organization')}>
          <Plus /> Nouvelle organisation
        </DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}

interface NotificationItem {
  id: string;
  title: string;
  body: string;
  type: string;
  readAt: string | null;
  createdAt: string;
}

function Notifications() {
  const t = useT();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api<{ items: NotificationItem[]; unread: number }>('/notifications?pageSize=15') });
  const readAll = useMutation({ mutationFn: () => api('/notifications/read-all', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const read = useMutation({ mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('top.notifications')} className="relative">
          <Bell />
          {!!data?.unread && <span className="absolute top-1.5 right-1.5 grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white">{data.unread}</span>}
        </Button>
      </DropdownTrigger>
      <DropdownContent className="w-80">
        <div className="flex items-center justify-between px-2.5 py-1.5">
          <span className="text-sm font-medium">{t('top.notifications')}</span>
          {!!data?.unread && <button className="text-xs text-accent hover:underline" onClick={() => readAll.mutate()}>{t('top.markAll')}</button>}
        </div>
        <DropdownSeparator />
        <div className="max-h-96 overflow-y-auto">
          {!data?.items.length && <p className="px-3 py-6 text-center text-sm text-muted">{t('top.noNotifications')}</p>}
          {data?.items.map((n) => (
            <DropdownItem key={n.id} onSelect={() => !n.readAt && read.mutate(n.id)} className="items-start">
              <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : n.type.endsWith('failed') ? 'bg-danger' : 'bg-accent')} />
              <span className="flex-1">
                <span className="block text-sm">{n.title}</span>
                <span className="line-clamp-2 block text-xs text-muted">{n.body}</span>
                <span className="text-[11px] text-faint">{timeAgo(n.createdAt)}</span>
              </span>
            </DropdownItem>
          ))}
        </div>
      </DropdownContent>
    </Dropdown>
  );
}

function TopBar() {
  const t = useT();
  const me = useSession((s) => s.me);
  const clear = useSession((s) => s.clear);
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const { data: credits } = useQuery({ queryKey: ['credits'], queryFn: () => api<Credits>('/credits') });
  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clear();
    navigate('/login');
  };
  const search = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) navigate(`/projects?search=${encodeURIComponent(q.trim())}`);
  };
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-bg/80 px-5 backdrop-blur">
      <OrgSwitcher />
      <form onSubmit={search} className="relative mx-auto w-full max-w-md" role="search">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('top.search')}
          aria-label={t('top.search')}
          className="h-9 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-sm placeholder:text-faint focus:border-accent focus:outline-none"
        />
      </form>
      <NavLinkCredits available={credits?.available} label={t('top.credits')} />
      <Notifications />
      <Dropdown>
        <DropdownTrigger asChild>
          <button className="grid size-9 place-items-center rounded-full bg-brand text-sm font-semibold text-white" aria-label="Profil">
            {me?.user.name.slice(0, 1).toUpperCase()}
          </button>
        </DropdownTrigger>
        <DropdownContent>
          <div className="px-2.5 py-2">
            <p className="text-sm font-medium">{me?.user.name}</p>
            <p className="text-xs text-muted">{me?.user.email}</p>
          </div>
          <DropdownSeparator />
          <DropdownItem onSelect={() => navigate('/settings')}><Settings /> Paramètres</DropdownItem>
          <DropdownItem onSelect={() => navigate('/credits')}><CreditCard /> Crédits et facturation</DropdownItem>
          <DropdownSeparator />
          <DropdownItem onSelect={logout}><LogOut /> {t('top.logout')}</DropdownItem>
        </DropdownContent>
      </Dropdown>
    </header>
  );
}

function NavLinkCredits({ available, label }: { available?: number; label: string }) {
  return (
    <NavLink to="/credits" className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm hover:bg-surface-2" data-testid="credits-pill">
      <Coins className="size-4 text-warning" />
      <span className="font-medium tabular-nums">{available === undefined ? '—' : fmtNumber(available)}</span>
      <span className="hidden text-muted lg:inline">{label}</span>
    </NavLink>
  );
}

export function AppLayout() {
  useRealtime();
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function Page({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return <div className={cn('mx-auto animate-fade-in px-6 py-7', wide ? 'max-w-[1600px]' : 'max-w-6xl')}>{children}</div>;
}
