import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient, type DbClient } from './client';
import { applyCreditEntry, finalizeCredits, getCreditBalance, InsufficientCreditsError, reserveCredits } from './credits';
import { resetDatabase } from './testing';

let prisma: DbClient;
let orgId: string;

beforeAll(() => {
  prisma = createPrismaClient(process.env.TEST_DATABASE_URL!);
});
afterAll(() => prisma.$disconnect());

beforeEach(async () => {
  await resetDatabase(prisma);
  const org = await prisma.organization.create({ data: { name: 'Org', slug: `org-${Date.now()}` } });
  orgId = org.id;
  await applyCreditEntry(prisma, {
    organizationId: orgId,
    type: 'BONUS',
    amount: 100,
    idempotencyKey: `bonus:${orgId}`,
    description: 'Bonus de bienvenue',
  });
});

describe('ledger de crédits', () => {
  it('rejoue une même clé sans double crédit', async () => {
    const again = await applyCreditEntry(prisma, {
      organizationId: orgId,
      type: 'BONUS',
      amount: 100,
      idempotencyKey: `bonus:${orgId}`,
      description: 'Bonus de bienvenue',
    });
    expect(again.created).toBe(false);
    expect((await getCreditBalance(prisma, orgId)).balance).toBe(100);
  });

  it('réserve, puis débite le coût réel plafonné à la réservation', async () => {
    await reserveCredits(prisma, { organizationId: orgId, amount: 40, kind: 'gen', refId: 'g1', description: 'r' });
    expect(await getCreditBalance(prisma, orgId)).toEqual({ balance: 100, reserved: 40, available: 60 });

    await finalizeCredits(prisma, { organizationId: orgId, kind: 'gen', refId: 'g1', charge: 25, description: 'd' });
    expect(await getCreditBalance(prisma, orgId)).toEqual({ balance: 75, reserved: 0, available: 75 });

    // Un retry du worker ne débite pas une seconde fois, même avec un autre montant.
    const retry = await finalizeCredits(prisma, { organizationId: orgId, kind: 'gen', refId: 'g1', charge: 0, description: 'd' });
    expect(retry?.created).toBe(false);
    expect((await getCreditBalance(prisma, orgId)).balance).toBe(75);
  });

  it('plafonne le débit au montant réservé', async () => {
    await reserveCredits(prisma, { organizationId: orgId, amount: 30, kind: 'gen', refId: 'g2', description: 'r' });
    await finalizeCredits(prisma, { organizationId: orgId, kind: 'gen', refId: 'g2', charge: 999, description: 'd' });
    expect((await getCreditBalance(prisma, orgId)).balance).toBe(70);
  });

  it("libère la réservation en cas d'échec sans débit", async () => {
    await reserveCredits(prisma, { organizationId: orgId, amount: 50, kind: 'gen', refId: 'g3', description: 'r' });
    const res = await finalizeCredits(prisma, { organizationId: orgId, kind: 'gen', refId: 'g3', charge: 0, description: 'échec' });
    expect(res?.transaction.type).toBe('RESERVATION_RELEASE');
    expect(await getCreditBalance(prisma, orgId)).toEqual({ balance: 100, reserved: 0, available: 100 });
  });

  it('refuse une réservation au-delà des crédits disponibles', async () => {
    await reserveCredits(prisma, { organizationId: orgId, amount: 80, kind: 'gen', refId: 'g4', description: 'r' });
    await expect(
      reserveCredits(prisma, { organizationId: orgId, amount: 30, kind: 'gen', refId: 'g5', description: 'r' }),
    ).rejects.toBeInstanceOf(InsufficientCreditsError);
  });

  it('sérialise les réservations concurrentes', async () => {
    const attempts = Array.from({ length: 8 }, (_, i) =>
      reserveCredits(prisma, { organizationId: orgId, amount: 30, kind: 'gen', refId: `c${i}`, description: 'r' }).then(
        () => 'ok',
        () => 'ko',
      ),
    );
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === 'ok')).toHaveLength(3);
    expect((await getCreditBalance(prisma, orgId)).reserved).toBe(90);
  });
});
