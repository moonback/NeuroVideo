# Worker BullMQ — nécessite FFmpeg/FFprobe et une police pour les textes incrustés.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm build:packages && pnpm --filter @neurovideo/worker run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app /app
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
WORKDIR /app/apps/worker
CMD ["node", "dist/main.js"]
