import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";

import { report } from "@/lib/report";
import { uncaughtPlace } from "@/lib/report/places";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");

    // Fail-fast env validation at production server boot (never during
    // `next build`, dev or test). Imported dynamically so config is not pulled
    // into non-nodejs runtimes.
    const { validateEnvAtBoot } = await import("@/lib/boot-check");
    validateEnvAtBoot();
  }
}

/** Header values as single strings, as Sentry's request data expects them. */
function headerStrings(headers: NodeJS.Dict<string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") out[name] = value;
    else if (Array.isArray(value)) out[name] = value.join(", ");
  }
  return out;
}

/**
 * Next hands every error no handler caught here. It is reported once, at the
 * place `uncaught <route pattern>` (the pattern Next supplies, never the
 * request path), through the reporting module: scrubbed, and under the floor.
 * An error already reported where it was caught is a no-op.
 *
 * The scope carries what Sentry.captureRequestError put on it, so the event
 * keeps its request (method and headers, scrubbed by scrubRequestEvent, #333).
 * The route it names is the place's, so a value that is not a route pattern
 * reaches no field of the event.
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, errorContext) => {
  const place = uncaughtPlace(errorContext.routePath);
  const route = place.slice("uncaught ".length);
  Sentry.withScope((scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: { headers: headerStrings(request.headers), method: request.method },
    });
    scope.setContext("nextjs", {
      request_path: request.path,
      router_kind: errorContext.routerKind,
      router_path: route,
      route_type: errorContext.routeType,
    });
    scope.setTransactionName(`${request.method} ${route}`);
    report(place, error);
  });
};
