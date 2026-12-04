import { Global, Module } from '@nestjs/common';
import { loadEnv, type Env } from '@neurovideo/configuration';

export const ENV = Symbol('ENV');
export type { Env };

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: (): Env => loadEnv() }],
  exports: [ENV],
})
export class ConfigModule {}
