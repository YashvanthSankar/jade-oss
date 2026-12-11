# syntax=docker/dockerfile:1
# Jade web app: Next.js standalone output on Node 24. Build context: the repo root.
#   docker build -f infra/web.Dockerfile -t jade-web:<sha> .
# No NEXT_PUBLIC_* values are baked in: in production the browser talks to /api, /ws and /mcp on its own origin.
# SITE_ORIGIN (a build arg) is used only server-side, for absolute OG image URLs.

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
# jadectl (Task 35) is a workspace too: npm ci needs it (it has no dependencies; small).
COPY packages/jadectl packages/jadectl
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY packages/core packages/core
COPY apps/web apps/web
# The site's own origin (https://<JADE_HOST>): metadataBase for the prerendered landing page's OG images.
ARG SITE_ORIGIN
ENV SITE_ORIGIN=$SITE_ORIGIN
# Hosted mode (Task 26): the landing page offers "Start free" and /signup instead of Request access.
ARG JADE_HOSTED
ENV JADE_HOSTED=$JADE_HOSTED
# The operator's details on the legal pages (apps/web/lib/legal.ts); placeholders when unset.
ARG JADE_LEGAL_NAME
ARG JADE_LEGAL_EMAIL
ARG JADE_LEGAL_CITY
ARG JADE_LEGAL_COUNTRY
ARG JADE_LEGAL_UPDATED
ENV JADE_LEGAL_NAME=$JADE_LEGAL_NAME JADE_LEGAL_EMAIL=$JADE_LEGAL_EMAIL JADE_LEGAL_CITY=$JADE_LEGAL_CITY JADE_LEGAL_COUNTRY=$JADE_LEGAL_COUNTRY JADE_LEGAL_UPDATED=$JADE_LEGAL_UPDATED
RUN npm run build -w @jade/web

# --- runtime: the traced standalone server plus the static assets it doesn't copy itself.
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
# The public folder (illustrations under /art) isn't part of the standalone trace either.
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
