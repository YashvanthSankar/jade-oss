# syntax=docker/dockerfile:1
# Jade API (and the worker: same image, `node dist/worker.js`). Build context: the repo root.
#   docker build -f infra/api.Dockerfile -t jade-api:<sha> .

# --- build: the whole workspace's deps (TypeScript is a root devDependency), then tsc with tsconfig.build.json
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
# jadectl (Task 35) is a workspace too: npm ci needs it (it has no dependencies; small).
COPY packages/jadectl packages/jadectl
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY packages/core packages/core
COPY apps/api apps/api
RUN npm run build -w @jade/api

# --- runtime: only the api workspace's production deps, the compiled api, its migrations and @jade/core.
# @jade/core ships as TypeScript source (erasable syntax only, ".ts" import specifiers); Node 24 runs it with its
# built-in type stripping, the same files the web app bundles.
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
# jadectl (Task 35) is a workspace too: npm ci needs it (it has no dependencies; small).
COPY packages/jadectl packages/jadectl
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace @jade/api --no-audit --no-fund
COPY packages/core/src packages/core/src
COPY apps/api/drizzle apps/api/drizzle
COPY --from=build /app/apps/api/dist apps/api/dist
# Runs as the image's unprivileged `node` user; nothing in /app is writable by it.
USER node
WORKDIR /app/apps/api
EXPOSE 3001
CMD ["node", "dist/server.js"]
