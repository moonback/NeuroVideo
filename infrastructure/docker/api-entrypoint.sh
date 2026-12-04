#!/bin/sh
# Applique les migrations et les données initiales (idempotentes) avant de démarrer l'API.
set -e
cd /app/packages/database
npx prisma migrate deploy
npx prisma db seed
cd /app/apps/api
exec node dist/main.js
