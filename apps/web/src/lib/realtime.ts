import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';
import { toast } from 'sonner';
import { WsEvent } from '@neurovideo/shared';
import { useSession } from './store';

type Listener = (event: string, payload: Record<string, unknown>) => void;
const listeners = new Set<Listener>();
let socket: Socket | null = null;

/** Abonnement local aux événements temps réel (ex. progression dans l'éditeur). */
export function onRealtime(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Connexion Socket.IO authentifiée par le cookie de session ; les événements invalident les
 * requêtes TanStack concernées pour que l'interface reste à jour sans rechargement.
 */
export function useRealtime() {
  const qc = useQueryClient();
  const userId = useSession((s) => s.me?.user.id);

  useEffect(() => {
    if (!userId) return;
    socket = io({ path: '/socket.io', withCredentials: true, transports: ['websocket', 'polling'] });
    const dispatch = (event: string) => (payload: Record<string, unknown>) => {
      for (const l of listeners) l(event, payload);
      if (event.startsWith('generation:')) {
        void qc.invalidateQueries({ queryKey: ['generations'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
        if (event === WsEvent.GENERATION_COMPLETED) {
          void qc.invalidateQueries({ queryKey: ['media'] });
          void qc.invalidateQueries({ queryKey: ['credits'] });
          void qc.invalidateQueries({ queryKey: ['storyboards'] });
        }
        if (event === WsEvent.GENERATION_FAILED) void qc.invalidateQueries({ queryKey: ['credits'] });
      }
      if (event.startsWith('render:')) {
        void qc.invalidateQueries({ queryKey: ['renders'] });
        if (event !== WsEvent.RENDER_PROGRESS) {
          void qc.invalidateQueries({ queryKey: ['credits'] });
          void qc.invalidateQueries({ queryKey: ['media'] });
        }
      }
      if (event === WsEvent.PROJECT_UPDATED) void qc.invalidateQueries({ queryKey: ['projects'] });
      if (event === WsEvent.MEDIA_UPDATED) void qc.invalidateQueries({ queryKey: ['media'] });
      if (event === WsEvent.NOTIFICATION_NEW) {
        void qc.invalidateQueries({ queryKey: ['notifications'] });
        const n = payload as { title?: string; body?: string; type?: string };
        if (n.title) (n.type?.endsWith('failed') ? toast.error : toast.success)(n.title, { description: n.body });
      }
    };
    for (const event of Object.values(WsEvent)) socket.on(event, dispatch(event));
    return () => {
      socket?.disconnect();
      socket = null;
    };
  }, [userId, qc]);
}
