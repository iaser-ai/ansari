# Backend (Next.js API) image. Build context is the REPO ROOT (pnpm
# workspace needs the root lockfile):
#   docker build -f apps/api/Dockerfile .
#
# Deliberately un-clever: it mirrors exactly what CI verifies (root pnpm
# install, build with the committed dummy .env.ci, next start). Real environment
# variables are injected by Railway at RUNTIME — none are baked into the image.
# Optimize (standalone output, prod-pruned deps) only after this is proven on
# Railway. The stages exist for the source maps (#469): the upload token must not
# reach the install, the build or the served image.

# --- Upload token check ---
# With a Sentry DSN the image must be able to upload its source maps, or every
# stack trace is unreadable. The token is declared here and in the `maps` stage
# only: an ARG is in the environment of every later RUN of its stage. Railway has
# no secret mounts for Dockerfile builds. This fails in seconds, not after the build.
FROM node:22-slim AS token-check
ARG SENTRY_DSN
ARG SENTRY_AUTH_TOKEN
RUN if [ -n "$SENTRY_DSN" ] && [ -z "$SENTRY_AUTH_TOKEN" ]; then echo "SENTRY_DSN is set and SENTRY_AUTH_TOKEN is not. An image that reports errors must upload its source maps: set the token on this service, or remove the DSN." >&2; exit 1; fi; touch /tmp/token-checked

# --- Install stage ---
# Debian-based (not alpine): bcrypt's prebuilt native binaries target
# glibc; musl would force a node-gyp toolchain into the image.
FROM node:22-slim AS base

# The upload token must not be here: the install would see it, and the served
# image is built from this stage.
RUN if [ -n "$SENTRY_AUTH_TOKEN" ]; then echo "SENTRY_AUTH_TOKEN must not be declared in this stage: the served image is built from it." >&2; exit 1; fi

# packageManager in the root package.json pins the exact pnpm version.
RUN corepack enable

WORKDIR /repo

# Workspace manifests first so the dependency layer caches independently
# of source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
# Shared workspace packages must be present BEFORE install: apps/api devDepends
# on @ansari/tsconfig via `workspace:*`, so a frozen-lockfile install cannot
# resolve the link without them. Copying only packages/*/package.json would be
# necessary but NOT sufficient — apps/api/tsconfig.json `extends` the shared
# base, so `next build` needs the package CONTENTS too. Half-fixing this yields
# an install that succeeds and a build that fails later.
COPY packages packages
RUN pnpm install --frozen-lockfile --filter ansari-api

COPY apps/api apps/api

# --- Build stage ---
FROM base AS builder
# Makes the token check run: a stage nothing copies from is skipped.
COPY --from=token-check /tmp/token-checked /tmp/token-checked

# next build needs no env since #260 (nothing reads lib/config.ts at import).
# The committed .env.ci, deliberately fake values, is still loaded so the image
# builds under the same env CI does. Nothing here reaches the runtime env.
RUN set -a && . ./apps/api/.env.ci && set +a && pnpm --filter ansari-api build
RUN node apps/api/scripts/source-maps.mjs prepare apps/api/.next

# --- Source map stage ---
# Uploads the maps when there is a DSN, then deletes them, DSN or not.
FROM builder AS maps
# sentry-cli checks sentry.io's certificate against the system's CA list, and the
# slim image has none. Above the token's ARG, so that apt never sees it.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates
ARG SENTRY_DSN
ARG SENTRY_AUTH_TOKEN
# Self-hosters only; unset, the committed organization, project and address.
ARG SENTRY_ORG
ARG SENTRY_PROJECT
ARG SENTRY_URL
# Only the next build would read this cache. `next start` makes its own.
RUN rm -rf apps/api/.next/cache
RUN node apps/api/scripts/source-maps.mjs upload apps/api/.next

# --- Serve stage ---
# From `base`, not `maps`: a stage's build arguments stay in its image history.
FROM base
COPY --from=maps /repo/apps/api/.next apps/api/.next

ENV NODE_ENV=production
WORKDIR /repo/apps/api

# next start honours Railway's PORT env var (default 3000 locally).
EXPOSE 3000
CMD ["node_modules/.bin/next", "start"]
