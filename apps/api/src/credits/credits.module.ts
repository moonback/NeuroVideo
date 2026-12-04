import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Module,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import Stripe from 'stripe';
import { applyCreditEntry, getCreditBalance, type User } from '@neurovideo/database';
import { paginationSchema } from '@neurovideo/shared';
import { z } from 'zod';
import { CurrentOrg, CurrentUser, OrgRoles, Public, SkipCsrf } from '../common/decorators';
import type { OrgContext } from '../common/types';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { ENV, type Env } from '../config/config.module';
import { AuditService, SettingsService } from '../infra/infra.module';
import { PrismaService } from '../prisma/prisma.service';

export interface CreditPack {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
  currency: string;
}

/** Offres par défaut (modifiables par un administrateur via la clé de configuration billing.packs). */
const DEFAULT_PACKS: CreditPack[] = [
  { id: 'starter', name: 'Starter', credits: 1_000, priceCents: 1_000, currency: 'eur' },
  { id: 'creator', name: 'Créateur', credits: 5_500, priceCents: 5_000, currency: 'eur' },
  { id: 'studio', name: 'Studio', credits: 12_000, priceCents: 10_000, currency: 'eur' },
];

const checkoutSchema = z.object({ packId: z.string().min(1).max(40) });

@ApiTags('Crédits et facturation')
@Controller('credits')
export class CreditsController {
  private readonly logger = new Logger('Billing');
  private readonly stripe?: Stripe;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {
    if (env.STRIPE_SECRET_KEY) this.stripe = new Stripe(env.STRIPE_SECRET_KEY);
  }

  private packs() {
    return this.settings.get<CreditPack[]>('billing.packs', DEFAULT_PACKS);
  }

  @Get()
  @OrgRoles('VIEWER')
  async balance(@CurrentOrg() org: OrgContext) {
    const [balance, subscription] = await Promise.all([getCreditBalance(this.prisma, org.id), this.prisma.subscription.findUnique({ where: { organizationId: org.id } })]);
    return { ...balance, plan: subscription?.plan ?? 'free', billingEnabled: Boolean(this.stripe && this.env.STRIPE_WEBHOOK_SECRET), packs: await this.packs() };
  }

  @Get('transactions')
  @OrgRoles('VIEWER')
  @ApiZodQuery(paginationSchema)
  async transactions(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(paginationSchema)) q: z.infer<typeof paginationSchema>) {
    const where = { organizationId: org.id };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.creditTransaction.findMany({
        where,
        select: { id: true, type: true, amount: true, reservedDelta: true, balanceAfter: true, description: true, generationId: true, renderJobId: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.creditTransaction.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get('invoices')
  @OrgRoles('ADMIN')
  invoices(@CurrentOrg() org: OrgContext) {
    return this.prisma.invoice.findMany({ where: { organizationId: org.id }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  @Post('checkout')
  @HttpCode(200)
  @OrgRoles('ADMIN')
  @ApiZodBody(checkoutSchema)
  async checkout(@CurrentOrg() org: OrgContext, @CurrentUser() user: User, @Body(new ZodPipe(checkoutSchema)) body: z.infer<typeof checkoutSchema>) {
    if (!this.stripe || !this.env.STRIPE_WEBHOOK_SECRET) {
      throw new ServiceUnavailableException('Le paiement en ligne n’est pas configuré sur cette instance (STRIPE_SECRET_KEY et STRIPE_WEBHOOK_SECRET).');
    }
    const pack = (await this.packs()).find((p) => p.id === body.packId);
    if (!pack) throw new BadRequestException('Offre inconnue');
    const session = await this.stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: user.email,
      line_items: [{ quantity: 1, price_data: { currency: pack.currency, unit_amount: pack.priceCents, product_data: { name: `NeuroVideo — ${pack.credits} crédits (${pack.name})` } } }],
      // Le montant de crédits est figé côté serveur ; le webhook ne fait confiance qu'à ces métadonnées signées par Stripe.
      metadata: { organizationId: org.id, packId: pack.id, credits: String(pack.credits), userId: user.id },
      success_url: `${this.env.FRONTEND_URL}/credits?checkout=success`,
      cancel_url: `${this.env.FRONTEND_URL}/credits?checkout=cancelled`,
    });
    return { url: session.url };
  }

  @Public()
  @SkipCsrf()
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature: string | undefined) {
    if (!this.stripe || !this.env.STRIPE_WEBHOOK_SECRET) throw new ServiceUnavailableException('Stripe non configuré');
    if (!signature || !req.rawBody) throw new BadRequestException('Signature manquante');
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(req.rawBody, signature, this.env.STRIPE_WEBHOOK_SECRET);
    } catch {
      throw new BadRequestException('Signature Stripe invalide');
    }
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object;
      if (session.payment_status !== 'paid') return { received: true };
      const organizationId = session.metadata?.organizationId;
      const credits = Number(session.metadata?.credits);
      if (!organizationId || !Number.isInteger(credits) || credits <= 0) {
        this.logger.error(`Session Stripe ${session.id} sans métadonnées exploitables`);
        return { received: true };
      }
      // Idempotent : la clé dépend de la session, un même paiement ne crédite jamais deux fois.
      const { created } = await applyCreditEntry(this.prisma, {
        organizationId,
        type: 'PURCHASE',
        amount: credits,
        idempotencyKey: `stripe:checkout:${session.id}`,
        description: `Achat de ${credits} crédits`,
        createdById: session.metadata?.userId,
        metadata: { stripeSessionId: session.id, packId: session.metadata?.packId ?? null },
      });
      if (created) {
        await this.prisma.invoice.upsert({
          where: { stripeInvoiceId: session.id },
          create: { organizationId, stripeInvoiceId: session.id, amountCents: session.amount_total ?? 0, currency: session.currency ?? 'eur', credits, status: 'paid' },
          update: {},
        });
        await this.audit.log({ organizationId, action: 'billing.purchase', metadata: { credits, stripeSessionId: session.id } });
      }
    }
    return { received: true };
  }
}

@Module({ controllers: [CreditsController] })
export class CreditsModule {}
