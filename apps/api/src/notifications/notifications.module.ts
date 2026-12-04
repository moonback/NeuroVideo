import { Controller, Get, Global, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Prisma, User } from '@neurovideo/database';
import { paginationSchema, WsEvent, type Pagination } from '@neurovideo/shared';
import { CurrentUser } from '../common/decorators';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../websocket/realtime.gateway';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  async notify(input: { userId: string; organizationId?: string; type: string; title: string; body: string; data?: Prisma.InputJsonValue }) {
    const notification = await this.prisma.notification.create({ data: { ...input, data: input.data ?? {} } });
    this.realtime.toUser(input.userId, WsEvent.NOTIFICATION_NEW, notification);
    return notification;
  }

  async list(userId: string, { page, pageSize }: Pagination) {
    const where = { userId };
    const [items, total, unread] = await this.prisma.$transaction([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return { items, total, page, pageSize, unread };
  }
}

@ApiTags('Notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly service: NotificationsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  list(@CurrentUser() user: User, @Query(new ZodPipe(paginationSchema)) q: Pagination) {
    return this.service.list(user.id, q);
  }

  @Post(':id/read')
  async read(@CurrentUser() user: User, @Param('id') id: string) {
    // Filtre sur userId : impossible de marquer la notification d'un autre utilisateur.
    await this.prisma.notification.updateMany({ where: { id, userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  @Post('read-all')
  async readAll(@CurrentUser() user: User) {
    await this.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }
}

@Global()
@Module({ controllers: [NotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
