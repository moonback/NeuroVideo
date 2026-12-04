import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Me } from './api';

interface SessionState {
  me: Me | null;
  csrfToken: string | null;
  /** Organisation active (re-vérifiée côté serveur à chaque requête). */
  organizationId: string | null;
  setMe: (me: Me) => void;
  setOrganization: (id: string) => void;
  clear: () => void;
}

export const useSession = create<SessionState>()(
  persist(
    (set, get) => ({
      me: null,
      csrfToken: null,
      organizationId: null,
      setMe: (me) => {
        const current = get().organizationId;
        const keep = me.organizations.some((o) => o.id === current);
        set({ me, csrfToken: me.csrfToken, organizationId: keep ? current : (me.organizations[0]?.id ?? null) });
      },
      setOrganization: (organizationId) => set({ organizationId }),
      clear: () => set({ me: null, csrfToken: null }),
    }),
    // Seul l'identifiant d'organisation est mémorisé ; la session vit dans un cookie HttpOnly.
    { name: 'nv-session', partialize: (s) => ({ organizationId: s.organizationId }) },
  ),
);

export function useCurrentOrg() {
  return useSession((s) => s.me?.organizations.find((o) => o.id === s.organizationId) ?? null);
}

const RANK = { VIEWER: 0, EDITOR: 1, ADMIN: 2, OWNER: 3 } as const;
/** Affichage conditionnel uniquement : l'API applique toujours ses propres contrôles. */
export function useCan(minimum: keyof typeof RANK) {
  const org = useCurrentOrg();
  return Boolean(org && RANK[org.role] >= RANK[minimum]);
}

interface UiState {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
}
export const useUi = create<UiState>()(
  persist((set) => ({ sidebarCollapsed: false, toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })) }), { name: 'nv-ui' }),
);
