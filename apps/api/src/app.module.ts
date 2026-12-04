import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { AllExceptionsFilter } from './common/exception.filter';
import { AuthGuard } from './common/guards';
import { ConfigModule } from './config/config.module';
import { CreditsModule } from './credits/credits.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { EditorModule } from './editor/editor.module';
import { GenerationsModule } from './generations/generations.module';
import { InfraModule } from './infra/infra.module';
import { MediaModule } from './media/media.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PrismaModule } from './prisma/prisma.service';
import { ProjectsModule } from './projects/projects.module';
import { RenderingModule } from './rendering/rendering.module';
import { StoryboardsModule } from './storyboards/storyboards.module';
import { RealtimeModule } from './websocket/realtime.gateway';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    InfraModule,
    RealtimeModule,
    NotificationsModule,
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: process.env.NODE_ENV === 'test' ? 100_000 : 300 }],
    }),
    AuthModule,
    OrganizationsModule,
    ProjectsModule,
    EditorModule,
    MediaModule,
    AiModule,
    GenerationsModule,
    StoryboardsModule,
    RenderingModule,
    CreditsModule,
    DashboardModule,
    AdminModule,
  ],
  providers: [
    // Ordre : limitation de débit, puis authentification/autorisation.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
