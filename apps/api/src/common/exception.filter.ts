import { Catch, HttpException, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';
import { InsufficientCreditsError, Prisma } from '@neurovideo/database';
import { EditorError, RenderPlanError } from '@neurovideo/editor-core';
import { ProviderError } from '@neurovideo/provider-adapters';
import { ZodError } from 'zod';

/** Traduit les erreurs métier en réponses HTTP cohérentes, sans divulguer de détails internes. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') return;
    const res = host.switchToHttp().getResponse<Response>();
    const send = (status: number, body: Record<string, unknown>) => {
      if (!res.headersSent) res.status(status).json({ statusCode: status, ...body });
    };

    if (exception instanceof ThrottlerException) return send(429, { message: 'Trop de requêtes, réessayez plus tard' });
    if (exception instanceof HttpException) {
      const response = exception.getResponse();
      return send(exception.getStatus(), typeof response === 'string' ? { message: response } : (response as Record<string, unknown>));
    }
    if (exception instanceof ZodError) {
      return send(400, { message: 'Données invalides', issues: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    if (exception instanceof InsufficientCreditsError) {
      return send(HttpStatus.PAYMENT_REQUIRED, { message: exception.message, required: exception.required, available: exception.available });
    }
    if (exception instanceof EditorError || exception instanceof RenderPlanError) return send(400, { message: exception.message });
    if (exception instanceof ProviderError) {
      const status = exception.code === 'AUTH' ? 424 : exception.code === 'RATE_LIMIT' ? 429 : exception.code === 'BAD_REQUEST' ? 400 : 502;
      return send(status, { message: `Fournisseur IA : ${exception.message}`, code: exception.code });
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2025') return send(404, { message: 'Ressource introuvable' });
      if (exception.code === 'P2002') return send(409, { message: 'Cette ressource existe déjà' });
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    return send(500, { message: 'Erreur interne du serveur' });
  }
}
