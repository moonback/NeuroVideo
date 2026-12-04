import { BadRequestException, type PipeTransform, applyDecorators } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z, type ZodType } from 'zod';

/** Valide et normalise une entrée avec un schéma zod partagé. */
export class ZodPipe<T extends ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      throw new BadRequestException({
        message: 'Données invalides',
        issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return result.data;
  }
}

function jsonSchema(schema: ZodType): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  } catch {
    return { type: 'object' };
  }
}

/** Documente le corps de requête dans Swagger à partir du schéma zod. */
export const ApiZodBody = (schema: ZodType) => applyDecorators(ApiBody({ schema: jsonSchema(schema) as never }));

/** Documente les paramètres de requête (query) dans Swagger. */
export function ApiZodQuery(schema: ZodType) {
  const json = jsonSchema(schema) as { properties?: Record<string, unknown> };
  return applyDecorators(
    ...Object.entries(json.properties ?? {}).map(([name, prop]) => ApiQuery({ name, required: false, schema: prop as never })),
  );
}
