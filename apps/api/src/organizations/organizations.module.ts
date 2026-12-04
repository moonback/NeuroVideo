import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { hashToken, randomToken } from '@neurovideo/configuration';
import { applyCreditEntry, type User } from '@neurovideo/database';
import {
  createOrganizationSchema,
  createWorkspaceSchema,
  inviteMemberSchema,
  updateMemberRoleSchema,
  updateOrganizationSchema,
  type OrgRole,
} from '@neurovideo/shared';
import { z } from 'zod';
import { ClientInfo, CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { ClientMeta, OrgContext } from '../common/types';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, MailService, SettingsService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${base || 'org'}-${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6)}`;
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly realtime: RealtimeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Crée une organisation complète (membre OWNER, workspace, compte de crédits, abonnement). */
  async createForUser(userId: string, name: string, options: { signupBonus?: boolean } = {}) {
    const org = await this.prisma.organization.create({
      data: {
        name,
        slug: slugify(name),
        members: { create: { userId, role: 'OWNER' } },
        workspaces: { create: { name: 'Général' } },
        creditAccount: { create: {} },
        subscription: { create: {} },
      },
    });
    if (options.signupBonus) {
      const bonus = await this.settings.get<number>('credits.signupBonus', 500);
      if (bonus > 0) {
        await applyCreditEntry(this.prisma, {
          organizationId: org.id,
          type: 'BONUS',
          amount: bonus,
          idempotencyKey: `signup-bonus:${org.id}`,
          description: 'Crédits de bienvenue',
          createdById: userId,
        });
      }
    }
    await this.realtime.addUserToOrg(userId, org.id);
    return org;
  }

  async listForUser(userId: string) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId, organization: { deletedAt: null } },
      include: { organization: { include: { creditAccount: true, _count: { select: { members: true, projects: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((m) => ({
      id: m.organization.id,
      name: m.organization.name,
      slug: m.organization.slug,
      role: m.role,
      suspended: Boolean(m.organization.suspendedAt),
      members: m.organization._count.members,
      projects: m.organization._count.projects,
      credits: (m.organization.creditAccount?.balance ?? 0) - (m.organization.creditAccount?.reserved ?? 0),
    }));
  }

  async invite(org: OrgContext, inviter: User, email: string, role: OrgRole, client: ClientMeta) {
    const existingMember = await this.prisma.organizationMember.findFirst({ where: { organizationId: org.id, user: { email } } });
    if (existingMember) throw new BadRequestException('Cette personne est déjà membre');
    const token = randomToken();
    const invitation = await this.prisma.invitation.create({
      data: {
        organizationId: org.id,
        email,
        role,
        tokenHash: hashToken(token, this.env.JWT_SECRET),
        invitedById: inviter.id,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
      include: { organization: true },
    });
    await this.mail.send(
      email,
      `Invitation à rejoindre ${invitation.organization.name} sur NeuroVideo`,
      `${inviter.name} vous invite à rejoindre « ${invitation.organization.name} » (rôle ${role}).\n\n` +
        `Accepter l'invitation : ${this.env.FRONTEND_URL}/invitations/accept?token=${token}\n\nCe lien expire dans 7 jours.`,
    );
    await this.audit.log({ actorId: inviter.id, organizationId: org.id, action: 'org.invite', targetType: 'invitation', targetId: invitation.id, ...client, metadata: { email, role } });
    return { id: invitation.id, email, role, expiresAt: invitation.expiresAt };
  }

  async acceptInvitation(user: User, token: string, client: ClientMeta) {
    const invitation = await this.prisma.invitation.findUnique({ where: { tokenHash: hashToken(token, this.env.JWT_SECRET) } });
    if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt < new Date()) {
      throw new BadRequestException('Invitation invalide ou expirée');
    }
    if (invitation.email !== user.email) throw new ForbiddenException('Cette invitation est destinée à une autre adresse e-mail');
    await this.prisma.$transaction([
      this.prisma.organizationMember.upsert({
        where: { organizationId_userId: { organizationId: invitation.organizationId, userId: user.id } },
        create: { organizationId: invitation.organizationId, userId: user.id, role: invitation.role },
        update: {},
      }),
      this.prisma.invitation.update({ where: { id: invitation.id }, data: { acceptedAt: new Date() } }),
    ]);
    await this.realtime.addUserToOrg(user.id, invitation.organizationId);
    await this.audit.log({ actorId: user.id, organizationId: invitation.organizationId, action: 'org.join', ...client });
    return { organizationId: invitation.organizationId };
  }

  async updateMemberRole(org: OrgContext, actor: User, memberId: string, role: OrgRole, client: ClientMeta) {
    const member = await this.prisma.organizationMember.findFirst({ where: { id: memberId, organizationId: org.id } });
    if (!member) throw new NotFoundException('Membre introuvable');
    if (member.role === 'OWNER') throw new ForbiddenException('Le rôle du propriétaire ne peut pas être modifié');
    if (member.userId === actor.id) throw new ForbiddenException('Vous ne pouvez pas modifier votre propre rôle');
    const updated = await this.prisma.organizationMember.update({ where: { id: member.id }, data: { role } });
    await this.audit.log({ actorId: actor.id, organizationId: org.id, action: 'org.member.role', targetType: 'member', targetId: member.id, ...client, metadata: { role } });
    return updated;
  }

  async removeMember(org: OrgContext, actor: User, memberId: string, client: ClientMeta) {
    const member = await this.prisma.organizationMember.findFirst({ where: { id: memberId, organizationId: org.id } });
    if (!member) throw new NotFoundException('Membre introuvable');
    if (member.role === 'OWNER') throw new ForbiddenException('Le propriétaire ne peut pas être retiré');
    const self = member.userId === actor.id;
    if (!self && !['OWNER', 'ADMIN'].includes(org.role)) throw new ForbiddenException('Permissions insuffisantes');
    await this.prisma.organizationMember.delete({ where: { id: member.id } });
    await this.realtime.removeUserFromOrg(member.userId, org.id);
    await this.audit.log({ actorId: actor.id, organizationId: org.id, action: self ? 'org.leave' : 'org.member.remove', targetType: 'member', targetId: member.id, ...client });
    return { ok: true };
  }
}

@ApiTags('Organisations')
@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly service: OrganizationsService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@CurrentUser() user: User) {
    return this.service.listForUser(user.id);
  }

  @Post()
  @ApiZodBody(createOrganizationSchema)
  async create(@CurrentUser() user: User, @Body(new ZodPipe(createOrganizationSchema)) body: z.infer<typeof createOrganizationSchema>, @ClientInfo() client: ClientMeta) {
    const org = await this.service.createForUser(user.id, body.name);
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'org.create', ...client });
    return { id: org.id, name: org.name, slug: org.slug, role: 'OWNER' };
  }

  @Get('current')
  @OrgRoles('VIEWER')
  async current(@CurrentOrg() org: OrgContext) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: org.id }, include: { subscription: true, creditAccount: true } });
    return {
      id: o.id,
      name: o.name,
      slug: o.slug,
      role: org.role,
      plan: o.subscription?.plan ?? 'free',
      credits: { balance: o.creditAccount?.balance ?? 0, reserved: o.creditAccount?.reserved ?? 0 },
    };
  }

  @Patch('current')
  @OrgRoles('ADMIN')
  @ApiZodBody(updateOrganizationSchema)
  update(@CurrentOrg() org: OrgContext, @Body(new ZodPipe(updateOrganizationSchema)) body: z.infer<typeof updateOrganizationSchema>) {
    return this.prisma.organization.update({ where: { id: org.id }, data: body, select: { id: true, name: true, slug: true } });
  }

  @Get('current/members')
  @OrgRoles('VIEWER')
  async members(@CurrentOrg() org: OrgContext) {
    const members = await this.prisma.organizationMember.findMany({
      where: { organizationId: org.id },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return members.map((m) => ({ id: m.id, role: m.role, user: m.user, joinedAt: m.createdAt }));
  }

  @Post('current/invitations')
  @OrgRoles('ADMIN')
  @ApiZodBody(inviteMemberSchema)
  invite(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Body(new ZodPipe(inviteMemberSchema)) body: z.infer<typeof inviteMemberSchema>,
    @ClientInfo() client: ClientMeta,
  ) {
    return this.service.invite(org, user, body.email, body.role, client);
  }

  @Get('current/invitations')
  @OrgRoles('ADMIN')
  invitations(@CurrentOrg() org: OrgContext) {
    return this.prisma.invitation.findMany({
      where: { organizationId: org.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Delete('current/invitations/:id')
  @OrgRoles('ADMIN')
  async revokeInvitation(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const res = await this.prisma.invitation.updateMany({ where: { id, organizationId: org.id, acceptedAt: null }, data: { revokedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('Invitation introuvable');
    return { ok: true };
  }

  @Post('invitations/accept')
  @ApiZodBody(z.object({ token: z.string() }))
  accept(@CurrentUser() user: User, @Body(new ZodPipe(z.object({ token: z.string().min(10).max(200) }))) body: { token: string }, @ClientInfo() client: ClientMeta) {
    return this.service.acceptInvitation(user, body.token, client);
  }

  @Patch('current/members/:id')
  @OrgRoles('ADMIN')
  @ApiZodBody(updateMemberRoleSchema)
  updateRole(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body(new ZodPipe(updateMemberRoleSchema)) body: z.infer<typeof updateMemberRoleSchema>,
    @ClientInfo() client: ClientMeta,
  ) {
    return this.service.updateMemberRole(org, user, id, body.role, client);
  }

  @Delete('current/members/:id')
  @OrgRoles('VIEWER')
  removeMember(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('id') id: string, @ClientInfo() client: ClientMeta) {
    return this.service.removeMember(org, user, id, client);
  }

  @Get('current/workspaces')
  @OrgRoles('VIEWER')
  workspaces(@CurrentOrg() org: OrgContext) {
    return this.prisma.workspace.findMany({
      where: { organizationId: org.id, deletedAt: null },
      include: { _count: { select: { projects: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  @Post('current/workspaces')
  @OrgRoles('ADMIN')
  @ApiZodBody(createWorkspaceSchema)
  createWorkspace(@CurrentOrg() org: OrgContext, @Body(new ZodPipe(createWorkspaceSchema)) body: z.infer<typeof createWorkspaceSchema>) {
    return this.prisma.workspace.create({ data: { organizationId: org.id, name: body.name } });
  }
}

@Module({ controllers: [OrganizationsController], providers: [OrganizationsService], exports: [OrganizationsService] })
export class OrganizationsModule {}
