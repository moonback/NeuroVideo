// Outils de test d'intégration : base PostgreSQL dédiée `<nom>_test`, migrée automatiquement.
// N'est jamais importé par le code de production (point d'entrée séparé : dist/testing).
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import type { PrismaClient } from './generated/prisma/client';

export function toTestDatabaseUrl(url: string): string {
  const u = new URL(url);
  const name = u.pathname.replace(/^\//, '') || 'neurovideo';
  if (!name.endsWith('_test')) u.pathname = `/${name}_test`;
  return u.toString();
}

/** Crée la base de test si besoin et applique les migrations. Renvoie son URL. */
export async function prepareTestDatabase(baseUrl: string): Promise<string> {
  const testUrl = toTestDatabaseUrl(baseUrl);
  const dbName = new URL(testUrl).pathname.slice(1);
  const admin = new URL(testUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  } finally {
    await client.end();
  }
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'pipe',
  });
  return testUrl;
}

/** Vide toutes les tables (hors historique des migrations). */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
