import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { argon2id, hash, verify } from 'argon2';
import type { Response } from 'express';
import { hashToken, randomToken } from '@neurovideo/configuration';
import type { Session, User } from '@neurovideo/database';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
  verifyEmailSchema,
} from '@neurovideo/shared';
import { z } from 'zod';
import { ClientInfo, CurrentSession, CurrentUser, Public } from '../common/decorators';
import { CSRF_COOKIE, SESSION_COOKIE } from '../common/guards';
import { publicUser, type ClientMeta } from '../common/types';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, MailService } from '../infra/infra.module';
import { OrganizationsModule, OrganizationsService } from '../organizations/organizations.module';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

const SESSION_TTL_MS = 30 * 86_400_000;
const ARGON_OPTIONS = { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
/** Limite stricte sur les routes d'authentification (relâchée en test pour les scénarios automatisés). */
const AUTH_THROTTLE = { default: { limit: () => (process.env.NODE_ENV === 'test' ? 1000 : 10), ttl: 60_000 } };

@Injectable()
export class AuthService {
  /** Hash factice pour égaliser le temps de réponse quand l'e-mail est inconnu. */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly orgs: OrganizationsService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  hashPassword(password: string) {
    return hash(password, ARGON_OPTIONS);
  }

  async register(input: z.infer<typeof registerSchema>, client: ClientMeta) {
    const exists = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (exists) throw new ConflictException('Un compte existe déjà avec cette adresse e-mail');
    const user = await this.prisma.user.create({
      data: { email: input.email, name: input.name, passwordHash: await this.hashPassword(input.password) },
    });
    await this.orgs.createForUser(user.id, `Espace de ${input.name}`, { signupBonus: true });
    await this.sendVerification(user);
    await this.audit.log({ actorId: user.id, action: 'auth.register', ...client });
    return { user, ...(await this.createSession(user.id, client)) };
  }

  async login(input: z.infer<typeof loginSchema>, client: ClientMeta) {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (!user || user.deletedAt) {
      this.dummyHash ??= this.hashPassword(randomToken());
      await verify(await this.dummyHash, input.password).catch(() => false);
      throw new UnauthorizedException('Identifiants invalides');
    }
    const ok = await verify(user.passwordHash, input.password).catch(() => false);
    if (!ok) {
      await this.audit.log({ actorId: user.id, action: 'auth.login.failed', ...client });
      throw new UnauthorizedException('Identifiants invalides');
    }
    if (user.suspendedAt) throw new ForbiddenException('Compte suspendu');
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.log({ actorId: user.id, action: 'auth.login', ...client });
    return { user, ...(await this.createSession(user.id, client)) };
  }

  async createSession(userId: string, client: ClientMeta) {
    const token = randomToken(32);
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await this.prisma.session.create({
      data: { userId, tokenHash: hashToken(token, this.env.JWT_SECRET), csrfToken, expiresAt, ip: client.ip, userAgent: client.userAgent },
    });
    return { token, csrfToken, expiresAt };
  }

  async revokeSession(session: Pick<Session, 'id' | 'userId'>) {
    await this.prisma.session.updateMany({ where: { id: session.id, userId: session.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.realtime.disconnectSession(session.id, session.userId);
  }

  async revokeAllSessions(userId: string, exceptSessionId?: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      select: { id: true, userId: true },
    });
    for (const s of sessions) await this.revokeSession(s);
    return sessions.length;
  }

  private async issueToken(userId: string, type: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET', ttlMs: number) {
    const token = randomToken(32);
    // Un seul jeton actif par type : les précédents sont invalidés.
    await this.prisma.authToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } });
    await this.prisma.authToken.create({
      data: { userId, type, tokenHash: hashToken(token, this.env.JWT_SECRET), expiresAt: new Date(Date.now() + ttlMs) },
    });
    return token;
  }

  private async consumeToken(token: string, type: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET') {
    const row = await this.prisma.authToken.findUnique({ where: { tokenHash: hashToken(token, this.env.JWT_SECRET) } });
    if (!row || row.type !== type || row.usedAt || row.expiresAt < new Date()) throw new BadRequestException('Lien invalide ou expiré');
    const res = await this.prisma.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (res.count === 0) throw new BadRequestException('Lien invalide ou expiré');
    return row;
  }

  async sendVerification(user: User) {
    if (user.emailVerifiedAt) return;
    const token = await this.issueToken(user.id, 'EMAIL_VERIFICATION', 2 * 86_400_000);
    await this.mail.send(
      user.email,
      'Confirmez votre adresse e-mail — NeuroVideo',
      `Bonjour ${user.name},\n\nConfirmez votre adresse : ${this.env.FRONTEND_URL}/verify-email?token=${token}\n\nCe lien expire dans 48 heures.`,
    );
  }

  async verifyEmail(token: string) {
    const row = await this.consumeToken(token, 'EMAIL_VERIFICATION');
    await this.prisma.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
    return { ok: true };
  }

  async forgotPassword(email: string, client: ClientMeta) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Réponse identique que le compte existe ou non (pas d'énumération).
    if (user && !user.deletedAt && !user.suspendedAt) {
      const token = await this.issueToken(user.id, 'PASSWORD_RESET', 3_600_000);
      await this.mail.send(
        user.email,
        'Réinitialisation de votre mot de passe — NeuroVideo',
        `Bonjour ${user.name},\n\nRéinitialisez votre mot de passe : ${this.env.FRONTEND_URL}/reset-password?token=${token}\n\n` +
          `Ce lien expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.`,
      );
      await this.audit.log({ actorId: user.id, action: 'auth.password.forgot', ...client });
    }
    return { ok: true };
  }

  async resetPassword(token: string, password: string, client: ClientMeta) {
    const row = await this.consumeToken(token, 'PASSWORD_RESET');
    await this.prisma.user.update({ where: { id: row.userId }, data: { passwordHash: await this.hashPassword(password) } });
    await this.revokeAllSessions(row.userId);
    await this.audit.log({ actorId: row.userId, action: 'auth.password.reset', ...client });
    return { ok: true };
  }

  async changePassword(user: User, session: Session, input: z.infer<typeof changePasswordSchema>, client: ClientMeta) {
    const ok = await verify(user.passwordHash, input.currentPassword).catch(() => false);
    if (!ok) throw new BadRequestException('Mot de passe actuel incorrect');
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await this.hashPassword(input.newPassword) } });
    const revoked = await this.revokeAllSessions(user.id, session.id);
    await this.audit.log({ actorId: user.id, action: 'auth.password.change', ...client, metadata: { revokedSessions: revoked } });
    return { ok: true, revokedSessions: revoked };
  }
}

@ApiTags('Authentification')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private setCookies(res: Response, s: { token: string; csrfToken: string; expiresAt: Date }) {
    // Suit le schéma public : un déploiement Docker en http://localhost doit rester fonctionnel.
    const secure = this.env.FRONTEND_URL.startsWith('https://');
    res.cookie(SESSION_COOKIE, s.token, { httpOnly: true, secure, sameSite: 'lax', path: '/', expires: s.expiresAt });
    // Le jeton CSRF est lisible par le frontend (double soumission via l'en-tête X-CSRF-Token).
    res.cookie(CSRF_COOKIE, s.csrfToken, { httpOnly: false, secure, sameSite: 'lax', path: '/', expires: s.expiresAt });
  }

  private clearCookies(res: Response) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.clearCookie(CSRF_COOKIE, { path: '/' });
  }

  private async me(user: User, csrfToken: string) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId: user.id, organization: { deletedAt: null } },
      include: { organization: { select: { id: true, name: true, slug: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return {
      user: publicUser(user),
      csrfToken,
      organizations: memberships.map((m) => ({ ...m.organization, role: m.role })),
    };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('register')
  @ApiZodBody(registerSchema)
  async register(@Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>, @ClientInfo() client: ClientMeta, @Res({ passthrough: true }) res: Response) {
    const { user, ...session } = await this.auth.register(body, client);
    this.setCookies(res, session);
    return this.me(user, session.csrfToken);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('login')
  @HttpCode(200)
  @ApiZodBody(loginSchema)
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @ClientInfo() client: ClientMeta, @Res({ passthrough: true }) res: Response) {
    const { user, ...session } = await this.auth.login(body, client);
    this.setCookies(res, session);
    return this.me(user, session.csrfToken);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@CurrentSession() session: Session, @ClientInfo() client: ClientMeta, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeSession(session);
    await this.audit.log({ actorId: session.userId, action: 'auth.logout', ...client });
    this.clearCookies(res);
    return { ok: true };
  }

  @Get('me')
  getMe(@CurrentUser() user: User, @CurrentSession() session: Session) {
    return this.me(user, session.csrfToken);
  }

  @Patch('me')
  @ApiZodBody(updateProfileSchema)
  async updateMe(@CurrentUser() user: User, @CurrentSession() session: Session, @Body(new ZodPipe(updateProfileSchema)) body: z.infer<typeof updateProfileSchema>) {
    const updated = await this.prisma.user.update({ where: { id: user.id }, data: body });
    return this.me(updated, session.csrfToken);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('verify-email')
  @HttpCode(200)
  @ApiZodBody(verifyEmailSchema)
  verifyEmail(@Body(new ZodPipe(verifyEmailSchema)) body: z.infer<typeof verifyEmailSchema>) {
    return this.auth.verifyEmail(body.token);
  }

  @Throttle(AUTH_THROTTLE)
  @Post('resend-verification')
  @HttpCode(200)
  async resend(@CurrentUser() user: User) {
    await this.auth.sendVerification(user);
    return { ok: true };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('forgot-password')
  @HttpCode(200)
  @ApiZodBody(forgotPasswordSchema)
  forgot(@Body(new ZodPipe(forgotPasswordSchema)) body: z.infer<typeof forgotPasswordSchema>, @ClientInfo() client: ClientMeta) {
    return this.auth.forgotPassword(body.email, client);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('reset-password')
  @HttpCode(200)
  @ApiZodBody(resetPasswordSchema)
  reset(@Body(new ZodPipe(resetPasswordSchema)) body: z.infer<typeof resetPasswordSchema>, @ClientInfo() client: ClientMeta) {
    return this.auth.resetPassword(body.token, body.password, client);
  }

  @Throttle(AUTH_THROTTLE)
  @Post('change-password')
  @HttpCode(200)
  @ApiZodBody(changePasswordSchema)
  changePassword(
    @CurrentUser() user: User,
    @CurrentSession() session: Session,
    @Body(new ZodPipe(changePasswordSchema)) body: z.infer<typeof changePasswordSchema>,
    @ClientInfo() client: ClientMeta,
  ) {
    return this.auth.changePassword(user, session, body, client);
  }

  @Get('sessions')
  async sessions(@CurrentUser() user: User, @CurrentSession() current: Session) {
    const sessions = await this.prisma.session.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true },
      orderBy: { lastSeenAt: 'desc' },
    });
    return sessions.map((s) => ({ ...s, current: s.id === current.id }));
  }

  @Delete('sessions/:id')
  async revoke(@CurrentUser() user: User, @Param('id') id: string, @ClientInfo() client: ClientMeta) {
    const session = await this.prisma.session.findFirst({ where: { id, userId: user.id, revokedAt: null } });
    if (!session) throw new NotFoundException('Session introuvable');
    await this.auth.revokeSession(session);
    await this.audit.log({ actorId: user.id, action: 'auth.session.revoke', targetType: 'session', targetId: id, ...client });
    return { ok: true };
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@CurrentUser() user: User, @CurrentSession() current: Session) {
    return { revoked: await this.auth.revokeAllSessions(user.id, current.id) };
  }
}

@Module({ imports: [OrganizationsModule], controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
