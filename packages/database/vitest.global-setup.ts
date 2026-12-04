import { loadEnv } from '@neurovideo/configuration';
import { prepareTestDatabase } from './src/testing';

export default async function setup() {
  const env = loadEnv();
  process.env.TEST_DATABASE_URL = await prepareTestDatabase(env.DATABASE_URL);
}
