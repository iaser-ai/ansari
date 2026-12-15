// The reporting module through Sentry's real pipeline (#479): production-shaped,
// the service's own options, only the transport replaced. What an event carries
// (R4), that no marker reaches it, the floor's `suppressed`, and the uncaught
// path. Its own file: @sentry/nextjs honours only the first init in a process.
// Each case reports at a place of its own, since the floor is per place.
import * as Sentry from "@sentry/nextjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { onRequestError } from "@/instrumentation";
import { diagnostic, report, reportCondition, scrubbed } from "@/lib/report";
import { uncaughtPlace } from "@/lib/report/places";
import { SENTRY_REQUEST_PRIVACY } from "@/lib/sentry-scrub";

import { FIXTURES, initSentry, takeSentEvents } from "./request-envelopes";

const MARKER = ["planted", "marker", "text"].join("-");
const WINDOW_MS = 60_000;

function failure(): Error {
  const err = new Error(`Failed query: select 1\nparams: ${MARKER}`, { cause: new Error(`cause ${MARKER}`) });
  return Object.assign(err, { code: "XX000", detail: `detail ${MARKER}` });
}

type SentException = { type?: string; value?: string; stacktrace?: { frames?: unknown[] }; mechanism?: unknown };
type SentEvent = {
  level?: string;
  message?: string;
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  exception?: { values?: SentException[] };
  request?: { method?: string; headers?: Record<string, string> };
  contexts?: { nextjs?: Record<string, unknown> };
  transaction?: string;
};

let lines: string[];

beforeAll(() => initSentry(SENTRY_REQUEST_PRIVACY));
afterAll(() => Sentry.close());
beforeEach(async () => {
  await takeSentEvents();
  lines = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(JSON.stringify(args)));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const sentEvents = async () => {
  const { events, text } = await takeSentEvents();
  return { events: events as SentEvent[], text };
};

describe("the event of a reported failure", () => {
  it("has the R4 shape: type, value, call sites of the original, level, tag, suppressed, no cause", async () => {
    report(uncaughtPlace("/api/shape"), failure());
    const { events, text } = await sentEvents();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.level).toBe("error");
    expect(event.tags).toMatchObject({ "server-error": "uncaught /api/shape" });
    expect(event.extra).toMatchObject({ suppressed: 0 });
    // One exception: a cause would be a second.
    expect(event.exception?.values).toHaveLength(1);
    const [exception] = event.exception!.values!;
    expect(exception.type).toBe("Error");
    expect(exception.value).toBe("uncaught /api/shape (code XX000)");
    const frames = exception.stacktrace?.frames ?? [];
    expect(frames.length).toBeGreaterThan(0);
    // The frames are the original's: the function that built the failure is among them.
    expect(JSON.stringify(frames)).toContain("failure");
    expect(text).not.toContain(MARKER);
    expect(lines.join("\n")).not.toContain(MARKER);
    expect(lines).toEqual([JSON.stringify(["uncaught /api/shape failed:", { name: "Error", code: "XX000" }])]);
  });

  it("a named condition: its name as the type, no frames", async () => {
    reportCondition(uncaughtPlace("/api/condition"), "UnreportedServerError", 502);
    const { events } = await sentEvents();
    expect(events).toHaveLength(1);
    const [exception] = events[0].exception!.values!;
    expect(exception.type).toBe("UnreportedServerError");
    expect(exception.value).toBe("uncaught /api/condition (code 502)");
    expect(exception.stacktrace?.frames ?? []).toEqual([]);
  });

  it("the floor: a second failure in the window sends nothing; the first after it carries suppressed", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const place = uncaughtPlace("/api/floor");
    report(place, failure());
    report(place, failure());
    report(place, failure());
    expect((await sentEvents()).events.map((e) => e.extra?.suppressed)).toEqual([0]);
    expect(lines).toHaveLength(3);
    vi.setSystemTime(Date.now() + WINDOW_MS);
    report(place, failure());
    const { events, text } = await sentEvents();
    expect(events.map((e) => e.extra?.suppressed)).toEqual([2]);
    expect(events[0].tags).toMatchObject({ "server-error": "uncaught /api/floor" });
    expect(text).not.toContain(MARKER);
  });

  it("a diagnostic is a message event with its fields reduced and its tags, and is not floored", async () => {
    for (let i = 0; i < 2; i++) {
      diagnostic("probe degraded", "warning", { attempt: i, last: failure() }, { reason: "probe" });
    }
    const { events, text } = await sentEvents();
    expect(events).toHaveLength(2);
    expect(events.map((e) => [e.message, e.level, e.tags?.reason, e.extra?.attempt, e.extra?.last])).toEqual([
      ["probe degraded", "warning", "probe", 0, { name: "Error", code: "XX000" }],
      ["probe degraded", "warning", "probe", 1, { name: "Error", code: "XX000" }],
    ]);
    expect(text).not.toContain(MARKER);
  });
});

describe("onRequestError, the uncaught path", () => {
  const REQUEST = {
    path: `/api/v2/threads/abc?q=${FIXTURES.query}`,
    method: "POST",
    headers: {
      host: "api.example.test",
      authorization: `Bearer ${FIXTURES.bearer}`,
      cookie: `probe=${FIXTURES.cookie}`,
      "x-real-ip": FIXTURES.ip,
      "x-multi": ["a", "b"],
    },
  };
  const context = (routePath: string) =>
    ({ routerKind: "App Router", routePath, routeType: "route", revalidateReason: undefined }) as const;

  it("a raw error: one event at `uncaught <route pattern>`, scrubbed, with the request it had", async () => {
    await onRequestError(failure(), REQUEST, context("/api/v2/threads/[id]"));
    const { events, text } = await sentEvents();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.tags).toMatchObject({ "server-error": "uncaught /api/v2/threads/[id]" });
    expect(event.exception?.values).toHaveLength(1);
    expect(event.exception!.values![0].value).toBe("uncaught /api/v2/threads/[id] (code XX000)");
    expect(event.request?.method).toBe("POST");
    expect(event.request?.headers).toMatchObject({ host: "api.example.test", "x-multi": "a, b" });
    expect(event.contexts?.nextjs).toMatchObject({
      request_path: "/api/v2/threads/abc",
      router_path: "/api/v2/threads/[id]",
      route_type: "route",
    });
    expect(event.transaction).toBe("POST /api/v2/threads/[id]");
    expect(text).not.toContain(MARKER);
    for (const [name, value] of Object.entries(FIXTURES)) expect(text.includes(value), name).toBe(false);
    expect(lines).toEqual([JSON.stringify(["uncaught /api/v2/threads/[id] failed:", { name: "Error", code: "XX000" }])]);
  });

  it("an error already reported where it was caught: nothing more is logged or sent", async () => {
    const err = failure();
    report(uncaughtPlace("/api/marked-first"), err);
    await sentEvents();
    lines = [];
    await onRequestError(err, REQUEST, context("/api/marked"));
    expect((await sentEvents()).events).toEqual([]);
    expect(lines).toEqual([]);
  });

  it("a scrubbed error handed on by the module: nothing more is logged or sent", async () => {
    await onRequestError(scrubbed(uncaughtPlace("/api/handed-on"), failure()), REQUEST, context("/api/handed-on"));
    expect((await sentEvents()).events).toEqual([]);
    expect(lines).toEqual([]);
  });

  it("a route path that is not a pattern never becomes the place", async () => {
    await onRequestError(failure(), REQUEST, context(`/api/x?q=${MARKER}`));
    const { events, text } = await sentEvents();
    expect(events).toHaveLength(1);
    expect(events[0].tags).toMatchObject({ "server-error": "uncaught (unknown route)" });
    expect(events[0].transaction).toBe("POST (unknown route)");
    expect(events[0].contexts?.nextjs).toMatchObject({ router_path: "(unknown route)" });
    expect(lines.join("\n")).not.toContain(MARKER);
    expect(text).not.toContain(MARKER);
  });
});
