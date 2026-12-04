import { Prisma, type CreditTransaction, type CreditTransactionType, type PrismaClient } from './generated/prisma/client';

export class InsufficientCreditsError extends Error {
  constructor(
    public readonly required: number,
    public readonly available: number,
  ) {
    super(`Crédits insuffisants : ${required} requis, ${available} disponibles`);
    this.name = 'InsufficientCreditsError';
  }
}

export interface CreditEntryInput {
  organizationId: string;
  type: CreditTransactionType;
  /** Variation du solde (négatif = débit). */
  amount: number;
  /** Variation du montant réservé. */
  reservedDelta?: number;
  idempotencyKey: string;
  description: string;
  generationId?: string;
  renderJobId?: string;
  createdById?: string;
  metadata?: Prisma.InputJsonValue;
  /** Crédits disponibles (solde - réservé) exigés avant d'écrire l'entrée. */
  requireAvailable?: number;
}

export interface CreditEntryResult {
  transaction: CreditTransaction;
  /** false si l'entrée existait déjà (rejeu idempotent). */
  created: boolean;
}

/**
 * Écrit une entrée dans le ledger immuable et met à jour le solde en cache dans la même
 * transaction. La ligne CreditAccount est verrouillée (FOR UPDATE) pour sérialiser les écritures
 * concurrentes ; la clé d'idempotence unique garantit qu'une opération n'est jamais appliquée deux fois.
 */
export async function applyCreditEntry(prisma: PrismaClient, input: CreditEntryInput): Promise<CreditEntryResult> {
  const reservedDelta = input.reservedDelta ?? 0;
  if (!Number.isInteger(input.amount) || !Number.isInteger(reservedDelta)) {
    throw new Error('Les montants de crédits doivent être des entiers');
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.creditTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return { transaction: existing, created: false };

      await tx.creditAccount.upsert({
        where: { organizationId: input.organizationId },
        create: { organizationId: input.organizationId },
        update: {},
      });
      const [account] = await tx.$queryRaw<{ id: string; balance: number; reserved: number }[]>`
        SELECT "id", "balance", "reserved" FROM "CreditAccount"
        WHERE "organizationId" = ${input.organizationId} FOR UPDATE`;
      if (!account) throw new Error('Compte de crédits introuvable');

      const available = account.balance - account.reserved;
      if (input.requireAvailable !== undefined && available < input.requireAvailable) {
        throw new InsufficientCreditsError(input.requireAvailable, available);
      }
      const balanceAfter = account.balance + input.amount;
      const reservedAfter = account.reserved + reservedDelta;
      if (reservedAfter < 0) throw new Error('Libération de réservation supérieure au montant réservé');
      if (balanceAfter < 0) throw new InsufficientCreditsError(-input.amount, account.balance);

      const transaction = await tx.creditTransaction.create({
        data: {
          accountId: account.id,
          organizationId: input.organizationId,
          type: input.type,
          amount: input.amount,
          reservedDelta,
          balanceAfter,
          reservedAfter,
          idempotencyKey: input.idempotencyKey,
          description: input.description,
          generationId: input.generationId,
          renderJobId: input.renderJobId,
          createdById: input.createdById,
          metadata: input.metadata ?? {},
        },
      });
      await tx.creditAccount.update({
        where: { id: account.id },
        data: { balance: balanceAfter, reserved: reservedAfter },
      });
      return { transaction, created: true };
    });
  } catch (err) {
    // Course entre deux écritures avec la même clé : on renvoie l'entrée gagnante.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await prisma.creditTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return { transaction: existing, created: false };
    }
    throw err;
  }
}

export const creditKeys = {
  reserve: (kind: 'gen' | 'render', id: string) => `${kind}:${id}:reserve`,
  /** Clé unique partagée par le débit final et la libération : une seule des deux peut exister. */
  finalize: (kind: 'gen' | 'render', id: string) => `${kind}:${id}:finalize`,
};

/** Réserve des crédits avant une tâche asynchrone. */
export function reserveCredits(
  prisma: PrismaClient,
  args: { organizationId: string; amount: number; kind: 'gen' | 'render'; refId: string; userId?: string; description: string },
): Promise<CreditEntryResult> {
  return applyCreditEntry(prisma, {
    organizationId: args.organizationId,
    type: 'RESERVATION',
    amount: 0,
    reservedDelta: args.amount,
    requireAvailable: args.amount,
    idempotencyKey: creditKeys.reserve(args.kind, args.refId),
    description: args.description,
    generationId: args.kind === 'gen' ? args.refId : undefined,
    renderJobId: args.kind === 'render' ? args.refId : undefined,
    createdById: args.userId,
  });
}

/**
 * Régularise une réservation : débite `charge` (plafonné au montant réservé, l'utilisateur ne paie
 * jamais plus que l'estimation affichée) et libère la réservation. `charge = 0` libère sans débiter.
 */
export async function finalizeCredits(
  prisma: PrismaClient,
  args: { organizationId: string; kind: 'gen' | 'render'; refId: string; charge: number; description: string; metadata?: Prisma.InputJsonValue },
): Promise<CreditEntryResult | null> {
  const reservation = await prisma.creditTransaction.findUnique({
    where: { idempotencyKey: creditKeys.reserve(args.kind, args.refId) },
  });
  if (!reservation) return null;
  const reserved = reservation.reservedDelta;
  const charge = Math.max(0, Math.min(Math.ceil(args.charge), reserved));
  return applyCreditEntry(prisma, {
    organizationId: args.organizationId,
    type: charge > 0 ? 'CONSUMPTION' : 'RESERVATION_RELEASE',
    amount: -charge,
    reservedDelta: -reserved,
    idempotencyKey: creditKeys.finalize(args.kind, args.refId),
    description: args.description,
    generationId: args.kind === 'gen' ? args.refId : undefined,
    renderJobId: args.kind === 'render' ? args.refId : undefined,
    metadata: args.metadata,
  });
}

export async function getCreditBalance(prisma: PrismaClient, organizationId: string) {
  const account = await prisma.creditAccount.findUnique({ where: { organizationId } });
  const balance = account?.balance ?? 0;
  const reserved = account?.reserved ?? 0;
  return { balance, reserved, available: balance - reserved };
}
