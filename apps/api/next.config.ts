import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { API_CORS_HEADERS } from "./lib/cors-headers";

const nextConfig: NextConfig = {
  // @ansari/types and @ansari/server-errors export raw `.ts` (no build step),
  // so Next must compile them.
  transpilePackages: ["@ansari/types", "@ansari/server-errors"],
  // Lint runs as its own step (`pnpm lint`) and in CI; keep `next build`
  // decoupled from ESLint so the build gate isn't coupled to lint findings.
  eslint: {
    ignoreDuringBuilds: true,
  },
  // Keep server class names intact in logs and Sentry events (#495). Without
  // this, Next.js minifies server bundles and shortens both our error classes
  // (e.g. AuthServiceUnavailableError) and library ones (e.g. DrizzleQueryError).
  experimental: {
    serverMinification: false,
  },
  // Source maps of the server code (#469): scripts/source-maps.mjs uploads them
  // from the image build and deletes them. Nothing in a browser reports.
  webpack(config, { dev, isServer }) {
    if (!dev && isServer) config.devtool = "source-map";
    return config;
  },
  async headers() {
    return [
      {
        // CORS for all API routes (spec 300, scenario 28). apps/api is
        // bearer-only: no cookies, so no credentialed CORS. Allow-Credentials is
        // never sent, which makes the wildcard origin safe: a browser refuses any
        // credentialed cross-origin request, and a bearer request reads only
        // what its own token already allows. A static wildcard also has no
        // per-environment allowlist to get wrong; headers() is compiled at
        // build, and the image builds with the dummy .env.ci.
        source: "/api/:path*",
        // Shared with the middleware's own 429s (lib/cors-headers.ts).
        headers: API_CORS_HEADERS.map(({ key, value }) => ({ key, value })),
      },
    ];
  },
};

// The SDK's own source-map handling is off, so that `next build` never needs the
// upload token: scripts/source-maps.mjs does it, in a stage of its own (#469).
export default withSentryConfig(nextConfig, { sourcemaps: { disable: true } });
