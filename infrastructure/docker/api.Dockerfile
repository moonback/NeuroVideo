# API NestJS — build du monorepo puis image d'exécution.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
# `prisma generate` lit prisma.config.ts : une URL factice suffit au build (aucune connexion).
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm build:packages && pnpm --filter @neurovideo/api run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
COPY infrastructure/docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/api-entrypoint.sh && chmod +x /usr/local/bin/api-entrypoint.sh \
  && mkdir -p /data/storage && chown -R node:node /data
USER node
EXPOSE 3000
ENTRYPOINT ["api-entrypoint.sh"]
