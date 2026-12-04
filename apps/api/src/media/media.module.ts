import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, MulterModule } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { diskStorage } from 'multer';
import type { MediaAsset, Prisma, User } from '@neurovideo/database';
import { createCollectionSchema, idSchema, mediaQuerySchema, updateMediaSchema } from '@neurovideo/shared';
import { buildStorageKey, type StorageDriver } from '@neurovideo/storage';
import { z } from 'zod';
import { ClientInfo, CurrentOrg, CurrentUser, OrgRoles } from '../common/decorators';
import type { ClientMeta, OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, QueueService, STORAGE } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';
import { sniffFile } from './sniff';

const UPLOAD_TMP = join(tmpdir(), 'neurovideo-uploads');

export function serializeMedia(m: MediaAsset) {
  return {
    id: m.id,
    type: m.type,
    source: m.source,
    status: m.status,
    name: m.name,
    mimeType: m.mimeType,
    extension: m.extension,
    size: Number(m.size),
    duration: m.duration,
    width: m.width,
    height: m.height,
    fps: m.fps,
    hasAudio: m.hasAudio,
    tags: m.tags,
    projectId: m.projectId,
    error: m.error,
    hasThumbnail: Boolean(m.thumbnailKey),
    url: `/api/media/${m.id}/file`,
    thumbnailUrl: m.thumbnailKey ? `/api/media/${m.id}/thumbnail` : null,
    createdAt: m.createdAt,
  };
}

/** Lecture d'un média : vérifie l'appartenance de l'utilisateur à l'organisation du média. */
@Injectable()
export class MediaAccess {
  constructor(private readonly prisma: PrismaService) {}
  async get(user: User, id: string) {
    const media = await this.prisma.mediaAsset.findFirst({ where: { id, deletedAt: null } });
    if (!media) throw new NotFoundException('Média introuvable');
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: media.organizationId, userId: user.id } },
    });
    if (!member) throw new NotFoundException('Média introuvable');
    return media;
  }
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return 'invalid';
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

@ApiTags('Médias')
@Controller('media')
export class MediaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MediaAccess,
    private readonly queues: QueueService,
    private readonly audit: AuditService,
    @Inject(STORAGE) private readonly storage: StorageDriver,
  ) {}

  @Get()
  @OrgRoles('VIEWER')
  @ApiZodQuery(mediaQuerySchema)
  async list(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(mediaQuerySchema)) q: z.infer<typeof mediaQuerySchema>) {
    const where: Prisma.MediaAssetWhereInput = {
      organizationId: org.id,
      deletedAt: null,
      ...(q.type ? { type: q.type } : {}),
      ...(q.search ? { name: { contains: q.search, mode: 'insensitive' } } : {}),
      ...(q.tag ? { tags: { has: q.tag } } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.collectionId ? { collections: { some: { collectionId: q.collectionId } } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.mediaAsset.findMany({ where, orderBy: { [q.sort]: q.order }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.mediaAsset.count({ where }),
    ]);
    return { items: items.map(serializeMedia), total, page: q.page, pageSize: q.pageSize };
  }

  @Post('upload')
  @OrgRoles('EDITOR')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  async upload(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: User,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { projectId?: string },
    @ClientInfo() client: ClientMeta,
  ) {
    if (!file) throw new BadRequestException('Aucun fichier reçu (champ « file »)');
    try {
      const detected = await sniffFile(file.path, file.originalname);
      if (!detected) throw new BadRequestException('Format de fichier non pris en charge ou contenu ne correspondant pas à l\u2019extension');
      let projectId: string | null = null;
      if (body.projectId) {
        const parsed = idSchema.safeParse(body.projectId);
        const project = parsed.success
          ? await this.prisma.project.findFirst({ where: { id: parsed.data, organizationId: org.id, deletedAt: null } })
          : null;
        if (!project) throw new NotFoundException('Projet introuvable');
        projectId = project.id;
      }
      // Clé de stockage générée côté serveur : le nom fourni par l'utilisateur n'est qu'une étiquette.
      const storageKey = buildStorageKey(org.id, 'media', detected.extension);
      await this.storage.putFile(storageKey, file.path, detected.mimeType, true);
      // eslint-disable-next-line no-control-regex -- retire volontairement les caractères de contrôle du nom affiché
      const displayName = file.originalname.normalize('NFC').replace(/[\u0000-\u001f\\/]/g, '_').slice(0, 200) || `media.${detected.extension}`;
      const media = await this.prisma.mediaAsset.create({
        data: {
          organizationId: org.id,
          projectId,
          uploadedById: user.id,
          type: detected.type,
          status: detected.type === 'SUBTITLE' ? 'READY' : 'PROCESSING',
          name: displayName,
          originalName: displayName,
          mimeType: detected.mimeType,
          extension: detected.extension,
          size: BigInt(file.size),
          storageKey,
        },
      });
      if (media.status === 'PROCESSING') await this.queues.enqueueMediaProcessing(media.id);
      await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'media.upload', targetType: 'media', targetId: media.id, ...client });
      return serializeMedia(media);
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  @Get('collections')
  @OrgRoles('VIEWER')
  collections(@CurrentOrg() org: OrgContext) {
    return this.prisma.mediaCollection.findMany({
      where: { organizationId: org.id },
      include: { _count: { select: { items: true } } },
      orderBy: { name: 'asc' },
    });
  }

  @Post('collections')
  @OrgRoles('EDITOR')
  @ApiZodBody(createCollectionSchema)
  createCollection(@CurrentOrg() org: OrgContext, @Body(new ZodPipe(createCollectionSchema)) body: z.infer<typeof createCollectionSchema>) {
    return this.prisma.mediaCollection.create({ data: { organizationId: org.id, name: body.name } });
  }

  @Delete('collections/:id')
  @OrgRoles('EDITOR')
  async deleteCollection(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const res = await this.prisma.mediaCollection.deleteMany({ where: { id, organizationId: org.id } });
    if (res.count === 0) throw new NotFoundException('Collection introuvable');
    return { ok: true };
  }

  @Get(':id')
  @OrgRoles('VIEWER')
  async get(@CurrentOrg() org: OrgContext, @Param('id') id: string) {
    const media = await this.prisma.mediaAsset.findFirst({
      where: { id, organizationId: org.id, deletedAt: null },
      include: { collections: { select: { collectionId: true } } },
    });
    if (!media) throw new NotFoundException('Média introuvable');
    return { ...serializeMedia(media), collectionIds: media.collections.map((c) => c.collectionId), metadata: media.metadata };
  }

  @Patch(':id')
  @OrgRoles('EDITOR')
  @ApiZodBody(updateMediaSchema)
  async update(@CurrentOrg() org: OrgContext, @Param('id') id: string, @Body(new ZodPipe(updateMediaSchema)) body: z.infer<typeof updateMediaSchema>) {
    await this.get(org, id);
    if (body.collectionIds) {
      const count = await this.prisma.mediaCollection.count({ where: { id: { in: body.collectionIds }, organizationId: org.id } });
      if (count !== new Set(body.collectionIds).size) throw new NotFoundException('Collection introuvable');
    }
    const media = await this.prisma.$transaction(async (tx) => {
      if (body.collectionIds) {
        await tx.mediaCollectionItem.deleteMany({ where: { mediaId: id } });
        await tx.mediaCollectionItem.createMany({ data: [...new Set(body.collectionIds)].map((collectionId) => ({ collectionId, mediaId: id })) });
      }
      return tx.mediaAsset.update({
        where: { id },
        data: { name: body.name, tags: body.tags ? [...new Set(body.tags.map((t) => t.toLowerCase()))] : undefined },
      });
    });
    return serializeMedia(media);
  }

  @Delete(':id')
  @OrgRoles('EDITOR')
  async remove(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Param('id') id: string, @ClientInfo() client: ClientMeta) {
    // Suppression logique : le fichier reste en stockage tant que des exports peuvent le référencer.
    const res = await this.prisma.mediaAsset.updateMany({ where: { id, organizationId: org.id, deletedAt: null }, data: { deletedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('Média introuvable');
    await this.audit.log({ actorId: user.id, organizationId: org.id, action: 'media.delete', targetType: 'media', targetId: id, ...client });
    return { ok: true };
  }

  /** Flux du fichier avec prise en charge des requêtes Range (lecture vidéo et navigation). */
  @Get(':id/file')
  async file(@CurrentUser() user: User, @Param('id') id: string, @Query('download') download: string | undefined, @Req() req: Request, @Res() res: Response) {
    const media = await this.access.get(user, id);
    const size = Number(media.size);
    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
      return;
    }
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const asciiName = `${media.name.replace(/[^\x20-\x7e]|["\\]/g, '_')}`;
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(media.name)}`);
    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      res.setHeader('Content-Length', String(range.end - range.start + 1));
    } else {
      res.setHeader('Content-Length', String(size));
    }
    const stream = await this.storage.getStream(media.storageKey, range ?? undefined);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  @Get(':id/thumbnail')
  async thumbnail(@CurrentUser() user: User, @Param('id') id: string, @Res() res: Response) {
    const media = await this.access.get(user, id);
    if (!media.thumbnailKey) throw new NotFoundException('Miniature indisponible');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const stream = await this.storage.getStream(media.thumbnailKey);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}

@Module({
  imports: [
    MulterModule.registerAsync({
      inject: [ENV],
      useFactory: (env: Env) => {
        mkdirSync(UPLOAD_TMP, { recursive: true });
        return {
          storage: diskStorage({ destination: UPLOAD_TMP, filename: (_req, _file, cb) => cb(null, randomUUID()) }),
          limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 },
        };
      },
    }),
  ],
  controllers: [MediaController],
  providers: [MediaAccess],
  exports: [MediaAccess],
})
export class MediaModule {}
