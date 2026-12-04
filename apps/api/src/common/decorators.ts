import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { GlobalRole, OrgRole } from '@neurovideo/shared';
import type { AuthenticatedRequest } from './types';

export const IS_PUBLIC = 'nv:isPublic';
export const ORG_ROLE = 'nv:orgRole';
export const GLOBAL_ROLES = 'nv:globalRoles';
export const SKIP_CSRF = 'nv:skipCsrf';

/** Route accessible sans session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route nécessitant une organisation active (en-tête X-Organization-Id) avec au moins ce rôle. */
export const OrgRoles = (minimum: OrgRole) => SetMetadata(ORG_ROLE, minimum);
/** Route réservée aux rôles globaux indiqués (administration). */
export const GlobalRoles = (...roles: GlobalRole[]) => SetMetadata(GLOBAL_ROLES, roles);
/** Route mutante sans contrôle CSRF (webhooks signés). */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth!.user;
});

export const CurrentSession = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth!.session;
});

export const CurrentOrg = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AuthenticatedRequest>().org!;
});

export const ClientInfo = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  return { ip: req.ip ?? null, userAgent: req.headers['user-agent']?.slice(0, 300) ?? null };
});
