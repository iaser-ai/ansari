// The backstop (#479) through Sentry's real pipeline: an exception the
// reporting module did not build leaves with its type and frames and without
// its message; one the module built keeps its value. Its own file:
// @sentry/nextjs honours only the first init in a process.
import * as Sentry from "@sentry/nextjs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { report } from "@/lib/report";
import { stripUnbuiltExceptionMessages } from "@/lib/report/backstop";
import { uncaughtPlace } from "@/lib/report/places";
import { SENTRY_REQUEST_PRIVACY } from "@/lib/sentry-scrub";

import { initSentry, takeSentEvents } from "./request-envelopes";

const MARKER = ["planted", "marker", "text"].join("-");

type SentException = { type?: string; value?: string; stacktrace?: { frames?: unknown[] } };
type SentEvent = { message?: string; exception?: { values?: SentException[] } };

beforeAll(() => initSentry(SENTRY_REQUEST_PRIVACY));
afterAll(() => Sentry.close());
beforeEach(async () => {
  await takeSentEvents();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

it("a raw Sentry.captureException leaves with no message: type and frames stay", async () => {
  Sentry.captureException(new RangeError(`raw ${MARKER}`));
  const { events, text } = await takeSentEvents();
  expect(events).toHaveLength(1);
  const [exception] = (events[0] as SentEvent).exception!.values!;
  expect(exception.type).toBe("RangeError");
  expect(exception).not.toHaveProperty("value");
  expect(exception.stacktrace?.frames?.length).toBeGreaterThan(0);
  expect(text).not.toContain(MARKER);
});

it("a raw error with a cause: neither exception keeps a message", async () => {
  Sentry.captureException(new Error(`outer ${MARKER}`, { cause: new TypeError(`inner ${MARKER}`) }));
  const { events, text } = await takeSentEvents();
  const values = (events[0] as SentEvent).exception!.values!;
  expect(values.map((v) => v.type).sort()).toEqual(["Error", "TypeError"]);
  for (const value of values) expect(value).not.toHaveProperty("value");
  expect(text).not.toContain(MARKER);
});

it("an exception the module built keeps its value", async () => {
  report(uncaughtPlace("/api/backstop"), Object.assign(new Error(`raw ${MARKER}`), { code: "XX000" }));
  const { events, text } = await takeSentEvents();
  expect(events).toHaveLength(1);
  expect((events[0] as SentEvent).exception!.values![0].value).toBe("uncaught /api/backstop (code XX000)");
  expect(text).not.toContain(MARKER);
});

it("covers exceptions only: a message event passes as it is", async () => {
  Sentry.captureMessage("a fixed diagnostic");
  const { events } = await takeSentEvents();
  expect((events[0] as SentEvent).message).toBe("a fixed diagnostic");
});

it("the function itself: no hint, no exception, and a look-alike of a built error", () => {
  const event = () => ({ exception: { values: [{ type: "Error", value: MARKER }] } });
  expect(stripUnbuiltExceptionMessages(event() as never)).toEqual({ exception: { values: [{ type: "Error" }] } });
  expect(stripUnbuiltExceptionMessages({ message: "m" } as never, {})).toEqual({ message: "m" });
  // Shaped like the module's error, but not built by it.
  const lookAlike = Object.assign(new Error("uncaught /api/backstop (code XX000)"), { name: "Error" });
  expect(stripUnbuiltExceptionMessages(event() as never, { originalException: lookAlike })).toEqual({
    exception: { values: [{ type: "Error" }] },
  });
});
