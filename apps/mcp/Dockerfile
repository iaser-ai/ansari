# Build from the repository root: docker build -f apps/mcp/Dockerfile -t ansari-mcp .
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml LICENSE ./
COPY packages packages
COPY apps/mcp/package.json apps/mcp/
RUN pnpm install --strict-peer-dependencies --frozen-lockfile --filter ansari-mcp...
COPY apps/mcp apps/mcp
RUN pnpm mcp build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build /repo/apps/mcp/dist ./dist
COPY --from=build /repo/apps/mcp/package.json ./package.json
EXPOSE 3000
# Railway gives the container its commit under its own name only; a dashboard
# variable referring to it is empty (#548). So it is mapped to our name here,
# and the code never reads it. ANSARI_RELEASE wins when set; with neither, the
# release is the application version. `exec` keeps node the process that gets
# SIGTERM.
CMD ["sh", "-c", "export ANSARI_RELEASE=\"${ANSARI_RELEASE:-$RAILWAY_GIT_COMMIT_SHA}\"; exec node dist/server/index.js"]
