import type { Request } from 'express';
import type { Session, User } from '@neurovideo/database';
import type { OrgRole } from '@neurovideo/shared';

export interface OrgContext {
  id: string;
  role: OrgRole;
}

export interface ClientMeta {
  ip: string | null;
  userAgent: string | null;
}

export interface AuthenticatedRequest extends Request {
  auth?: { user: User; session: Session };
  org?: OrgContext;
}

/** Représentation publique d'un utilisateur (jamais de hash ni de secret). */
export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    locale: user.locale,
    emailVerified: Boolean(user.emailVerifiedAt),
    createdAt: user.createdAt,
  };
}
