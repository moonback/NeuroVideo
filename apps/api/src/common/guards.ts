import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hashToken, safeEqual } from '@neurovideo/configuration';
import { hasOrgRole, type GlobalRole, type OrgRole } from '@neurovideo/shared';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { GLOBAL_ROLES, IS_PUBLIC, ORG_ROLE, SKIP_CSRF } from './decorators';
import type { AuthenticatedRequest } from './types';

export const SESSION_COOKIE = 'nv_session';
export const CSRF_COOKIE = 'nv_csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const ORG_HEADER = 'x-organization-id';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Garde globale : authentifie la session (cookie HttpOnly), vérifie le jeton CSRF sur les
 * requêtes mutantes, applique les rôles globaux et le contexte d'organisation.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);

    const token: string | undefined = req.cookies?.[SESSION_COOKIE];
    if (token) {
      const session = await this.prisma.session.findUnique({
        where: { tokenHash: hashToken(token, this.env.JWT_SECRET) },
        include: { user: true },
      });
      const valid = session && !session.revokedAt && session.expiresAt > new Date() && !session.user.deletedAt;
      if (valid) {
        if (session.user.suspendedAt) throw new ForbiddenException('Compte suspendu');
        const { user, ...rest } = session;
        req.auth = { user, session: rest as typeof session };
        // Mise à jour de l'activité au plus toutes les 5 minutes.
        if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
          await this.prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
        }
      }
    }

    if (isPublic) return true;
    if (!req.auth) throw new UnauthorizedException('Authentification requise');

    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, targets);
    if (!SAFE_METHODS.has(req.method) && !skipCsrf) {
      const header = req.headers[CSRF_HEADER];
      if (typeof header !== 'string' || !safeEqual(header, req.auth.session.csrfToken)) {
        throw new ForbiddenException('Jeton CSRF invalide');
      }
    }

    const roles = this.reflector.getAllAndOverride<GlobalRole[]>(GLOBAL_ROLES, targets);
    if (roles?.length && !roles.includes(req.auth.user.role)) throw new ForbiddenException('Accès réservé aux administrateurs');

    const orgRole = this.reflector.getAllAndOverride<OrgRole>(ORG_ROLE, targets);
    if (orgRole) {
      const orgId = req.headers[ORG_HEADER];
      if (typeof orgId !== 'string' || !orgId) throw new ForbiddenException('Organisation active requise (en-tête X-Organization-Id)');
      const membership = await this.prisma.organizationMember.findUnique({
        where: { organizationId_userId: { organizationId: orgId, userId: req.auth.user.id } },
        include: { organization: { select: { suspendedAt: true, deletedAt: true } } },
      });
      // 404 plutôt que 403 : ne pas révéler l'existence d'une organisation étrangère.
      if (!membership || membership.organization.deletedAt) throw new NotFoundException('Organisation introuvable');
      if (membership.organization.suspendedAt) throw new ForbiddenException('Organisation suspendue');
      if (!hasOrgRole(membership.role, orgRole)) throw new ForbiddenException('Permissions insuffisantes dans cette organisation');
      req.org = { id: orgId, role: membership.role };
    }
    return true;
  }
}
