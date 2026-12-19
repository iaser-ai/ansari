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

export default withSentryConfig(nextConfig);
