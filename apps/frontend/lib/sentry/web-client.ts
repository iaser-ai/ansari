// The Sentry SDK on the web. The only file that names it, and reached only
// through `import()` (tests/sentry-imports.test.ts), so that it is a file of
// its own in the export.
import {
  BrowserClient,
  defaultStackParser,
  linkedErrorsIntegration,
  makeFetchTransport,
  type ErrorEvent,
  type ExhaustiveDataCollection,
} from '@sentry/browser';

import type { ReportingConfig } from './config';
import { causes, framesOf, read } from './fields';
import { MAX_EXCEPTIONS, scrubEvent } from './scrub';
import { createGate } from './transport';
import type { Capture, Failure } from './web-reporter';

/**
 * Since v11 the SDK collects every category that is not turned off here. The
 * scrub and the last gate hold without this; it keeps the data from being read
 * at all. The type wants every field, at any depth, so that one added by an
 * upgrade fails to compile.
 */
const COLLECT_NOTHING = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

/**
 * Not `Sentry.init`: that turns on integrations which record console output,
 * requests, clicks and addresses. This client has one, for an error's causes.
 */
export function createCapture(config: ReportingConfig): Capture {
  const gate = createGate();
  /** The stacks of the error being captured, and what of each may be parsed. */
  const frames = new Map<unknown, string>();
  // The SDK parses a whole stack, message included (see `framesOf`). It gives
  // no second argument when it parses the stacks that carry debug ids; those
  // are the bundle's own. The stack of any other error gives no frames.
  const stackParser: typeof defaultStackParser = (stack, skipFirstLines, framesToPop) =>
    skipFirstLines === undefined
      ? defaultStackParser(stack)
      : defaultStackParser(frames.get(stack) ?? '', 0, framesToPop);
  const client = new BrowserClient({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    dataCollection: COLLECT_NOTHING,
    sendClientReports: false,
    maxBreadcrumbs: 0,
    stackParser,
    integrations: [linkedErrorsIntegration()],
    beforeSend: (event, hint) => {
      const failure = hint.data as Failure;
      // The thrown error is the last one. The SDK would put the mechanism on
      // the first, its innermost cause, and call the thrown error handled.
      const values = event.exception?.values?.map((value, index, { length }) => ({
        ...value,
        mechanism: index === length - 1 ? failure.mechanism : undefined,
      }));
      const tags = { route: failure.route };
      const scrubbed = scrubEvent({ ...event, exception: { values }, timestamp: failure.at, tags }, hint, 'web');
      return scrubbed && gate.pass(scrubbed as unknown as ErrorEvent);
    },
    transport: (options) => gate.guard(makeFetchTransport(options)),
  });
  client.init();
  return (failure) => {
    frames.clear();
    for (const error of causes(failure.error, MAX_EXCEPTIONS)) frames.set(read(error, 'stack'), framesOf(error));
    // Both stacks and causes are read before this returns.
    client.captureException(failure.error, {
      originalException: failure.error,
      data: failure,
    });
  };
}
