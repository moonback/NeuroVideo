// Données initiales : fournisseurs IA, configuration système et super-administrateur optionnel.
// Idempotent : peut être relancé sans dupliquer les données.
import { hash } from 'argon2';
import { loadEnv } from '@neurovideo/configuration';
import { createPrismaClient } from '../src/client';

async function main() {
  const env = loadEnv();
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    await prisma.aIProvider.upsert({
      where: { slug: 'openrouter' },
      create: { slug: 'openrouter', name: 'OpenRouter', type: 'OPENROUTER', baseUrl: env.OPENROUTER_API_ORIGIN },
      update: { baseUrl: env.OPENROUTER_API_ORIGIN },
    });

    const defaults: Record<string, unknown> = {
      // Crédits offerts à la création d'une organisation
      'credits.signupBonus': 500,
      // Coût forfaitaire quand le fournisseur ne publie pas de tarif exploitable
      'credits.fallback.video': 100,
      'credits.fallback.image': 10,
      'credits.fallback.text': 2,
      // Coût d'un rendu par minute de vidéo exportée
      'credits.render.perMinute': 5,
      'catalog.cacheMinutes': 60,
    };
    for (const [key, value] of Object.entries(defaults)) {
      await prisma.systemConfig.upsert({ where: { key }, create: { key, value: value as never }, update: {} });
    }

    if (env.SUPERADMIN_EMAIL && env.SUPERADMIN_PASSWORD) {
      const email = env.SUPERADMIN_EMAIL.toLowerCase();
      const existing = await prisma.user.findUnique({ where: { email } });
      if (!existing) {
        const passwordHash = await hash(env.SUPERADMIN_PASSWORD, { type: 2 });
        const user = await prisma.user.create({
          data: { email, name: 'Super administrateur', passwordHash, role: 'SUPER_ADMIN', emailVerifiedAt: new Date() },
        });
        const org = await prisma.organization.create({
          data: {
            name: 'Administration NeuroVideo',
            slug: `admin-${user.id.slice(-6)}`,
            members: { create: { userId: user.id, role: 'OWNER' } },
            workspaces: { create: { name: 'Général' } },
            creditAccount: { create: {} },
            subscription: { create: {} },
          },
        });
        console.log(`Super-administrateur créé : ${email} (organisation ${org.slug})`);
      } else if (existing.role !== 'SUPER_ADMIN') {
        await prisma.user.update({ where: { id: existing.id }, data: { role: 'SUPER_ADMIN' } });
        console.log(`Utilisateur ${email} promu super-administrateur`);
      }
    }
    console.log('Seed terminé.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
