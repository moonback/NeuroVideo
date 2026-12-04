import type { TestProject } from 'vitest/node';
import { loadEnv } from '@neurovideo/configuration';
import { prepareTestDatabase } from '@neurovideo/database/dist/testing';

/** Base PostgreSQL dédiée `<nom>_test`, migrée avant l'exécution des tests. */
export default async function setup(project: TestProject) {
  const env = loadEnv();
  project.provide('databaseUrl', await prepareTestDatabase(env.DATABASE_URL));
  const redis = new URL(env.REDIS_URL);
  redis.pathname = '/15'; // base Redis séparée : aucun worker de développement ne consomme les files de test
  project.provide('redisUrl', redis.toString());
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}
