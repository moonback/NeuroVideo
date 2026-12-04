import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer, type OnGatewayConnection } from '@nestjs/websockets';
import { parse as parseCookie } from 'cookie';
import type { Server, Socket } from 'socket.io';
import { hashToken } from '@neurovideo/configuration';
import type { WsEvent } from '@neurovideo/shared';
import { SESSION_COOKIE } from '../common/guards';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';

export const orgRoom = (orgId: string) => `org:${orgId}`;
export const userRoom = (userId: string) => `user:${userId}`;

/**
 * WebSocket authentifié par le cookie de session. Chaque socket rejoint uniquement la salle de
 * son utilisateur et celles des organisations dont il est membre : un client ne reçoit jamais
 * d'événement d'une organisation étrangère.
 */
@WebSocketGateway({ path: '/socket.io' })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger('Realtime');
  @WebSocketServer() server: Server;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const cookies = parseCookie(socket.handshake.headers.cookie ?? '');
      const token = cookies[SESSION_COOKIE];
      if (!token) throw new Error('no session');
      const session = await this.prisma.session.findUnique({
        where: { tokenHash: hashToken(token, this.env.JWT_SECRET) },
        include: { user: { include: { memberships: { select: { organizationId: true } } } } },
      });
      if (!session || session.revokedAt || session.expiresAt < new Date() || session.user.suspendedAt || session.user.deletedAt) {
        throw new Error('invalid session');
      }
      socket.data.userId = session.userId;
      socket.data.sessionId = session.id;
      await socket.join([userRoom(session.userId), ...session.user.memberships.map((m) => orgRoom(m.organizationId))]);
      socket.emit('ready', { userId: session.userId });
    } catch {
      socket.emit('error', { message: 'Authentification WebSocket refusée' });
      socket.disconnect(true);
    }
  }
}

@Injectable()
export class RealtimeService {
  constructor(private readonly gateway: RealtimeGateway) {}
  toOrg(organizationId: string, event: WsEvent, payload: unknown) {
    this.gateway.server?.to(orgRoom(organizationId)).emit(event, payload);
  }
  toUser(userId: string, event: WsEvent, payload: unknown) {
    this.gateway.server?.to(userRoom(userId)).emit(event, payload);
  }
  /** Met à jour les salles après un changement d'appartenance. */
  async addUserToOrg(userId: string, organizationId: string) {
    await this.gateway.server?.in(userRoom(userId)).socketsJoin(orgRoom(organizationId));
  }
  async removeUserFromOrg(userId: string, organizationId: string) {
    await this.gateway.server?.in(userRoom(userId)).socketsLeave(orgRoom(organizationId));
  }
  /** Déconnecte les sockets d'une session révoquée. */
  async disconnectSession(sessionId: string, userId: string) {
    const sockets = await this.gateway.server?.in(userRoom(userId)).fetchSockets();
    for (const s of sockets ?? []) if (s.data.sessionId === sessionId) s.disconnect(true);
  }
}

@Global()
@Module({ providers: [RealtimeGateway, RealtimeService], exports: [RealtimeService] })
export class RealtimeModule {}
