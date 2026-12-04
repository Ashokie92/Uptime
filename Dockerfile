FROM node:24-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS production-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY app/ app/
COPY src/ src/
COPY next.config.ts tsconfig.json ./
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=production-deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src/ src/
COPY scripts/migrate.ts scripts/worker.ts ./scripts/
COPY migrations/ migrations/
USER node

FROM runtime AS worker
CMD ["node", "--import", "tsx", "scripts/worker.ts"]

FROM runtime AS web
COPY next.config.ts ./
COPY --chown=node:node --from=build /app/.next ./.next
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0"]
