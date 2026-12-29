// One failure is one event, at the place it was answered or caught (#479):
// each path a failure can take through the service, through Sentry's real
// pipeline. Production-shaped: the service's own options, only the transport
// replaced. Its own file: @sentry/nextjs honours only the first init in a
// process. The routes, the shared helpers and the engine are the real ones;
// only what they reach outside the process is replaced (the database, the
// token check, apps/auth, the model).
import * as Sentry from "@sentry/nextjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  resolveUser: (): unknown => undefined,
  getAuthAccount: (): Promise<unknown> => Promise.resolve(null),
  dbExecute: (): Promise<unknown> => Promise.resolve([]),
  getOrCreateThread: (): Promise<unknown> => Promise.resolve(undefined),
  createMessage: (): Promise<unknown> => Promise.resolve({ id: "message-1" }),
  model: (): AsyncGenerator<unknown> => {
    throw new Error("test: no model script");
  },
  callGemini: (): Promise<unknown> => Promise.reject(new Error("test: no naming script")),
}));

vi.mock("@/lib/auth/verify-jwt", () => ({
  verifyAccessToken: () => Promise.resolve({ sub: "user-1", sid: "session-1" }),
}));
vi.mock("@/lib/auth/resolve-user", () => ({ resolveUser: () => Promise.resolve(h.resolveUser()) }));
vi.mock("@/lib/auth-service/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-service/client")>()),
  getAuthAccount: () => h.getAuthAccount(),
}));
vi.mock("@/lib/db/index", () => ({ db: { execute: () => h.dbExecute() } }));
vi.mock("@/lib/db/stats", () => ({}));
vi.mock("@/lib/db/threads", () => ({
  getOrCreateThreadWithUserMessage: () => h.getOrCreateThread(),
  createMessageIfThreadExists: () => Promise.resolve({ id: "message-1" }),
  persistOrphanToolCalls: () => Promise.resolve(),
  findThreadById: () => Promise.resolve({ id: "thread-1", userId: "user-1", name: "named", source: "web" }),
  createMessage: () => h.createMessage(),
  findMessagesByThread: () =>
    Promise.resolve([{ role: "user", content: [{ type: "text", text: "a question" }], rawPayload: null }]),
  updateThread: () => Promise.resolve(),
}));
vi.mock("@/lib/attribution", () => ({ getClientId: () => "paths-client" }));
vi.mock("@/lib/ai/gemini-client", () => ({
  streamGemini: () => h.model(),
  callGemini: () => h.callGemini(),
}));
vi.mock("@/lib/ai/inkling-client", () => ({
  isInklingConfigured: () => false,
  streamInkling: () => {
    throw new Error("test: Inkling is not configured here");
  },
}));

import { NextRequest } from "next/server";

import { onRequestError } from "@/instrumentation";
import { maybeGenerateThreadName } from "@/lib/ai/thread-naming";
import { AuthServiceUnavailableError } from "@/lib/auth-service/client";
import { resetReportFloor } from "@/lib/report";
import { PLACES } from "@/lib/report/places";
import { SENTRY_REQUEST_PRIVACY } from "@/lib/sentry-scrub";

import { GET as health } from "../../src/app/api/health/route";
import { GET as adminStats } from "../../src/app/api/v2/admin/stats/route";
import { POST as chatComplete } from "../../src/app/api/v2/chat/complete/route";
import { POST as chatStream } from "../../src/app/api/v2/threads/[id]/chat/route";
import { initSentry, takeSentEvents } from "./request-envelopes";

const MARKER = ["planted", "marker", "text"].join("-");
const WINDOW_MS = 60_000;
const USER = { id: "user-1", email: "someone@example.com" };

/** A driver-shaped failure: markers in its message, its cause and its own properties. */
function failure(): Error {
  const err = new Error(`Failed query: select 1\nparams: ${MARKER}`, { cause: new Error(`cause ${MARKER}`) });
  return Object.assign(err, { code: "XX000", detail: `detail ${MARKER}` });
}

type SentEvent = {
  level?: string;
  message?: string;
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  exception?: { values?: { type?: string; value?: string }[] };
};

/** What was sent since the last call: each event's place, exception type and value, and `suppressed`. */
async function sent(): Promise<{ events: unknown[]; text: string }> {
  const { events, text } = await takeSentEvents();
  return {
    events: (events as SentEvent[]).map((event) => ({
      place: event.tags?.["server-error"],
      type: event.exception?.values?.[0]?.type,
      value: event.exception?.values?.[0]?.value,
      exceptions: event.exception?.values?.length,
      suppressed: event.extra?.suppressed,
    })),
    text,
  };
}

const signedIn = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json", authorization: "Bearer paths-jwt" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const ask = () => chatComplete(signedIn("/api/v2/chat/complete", "POST", { message: "a question" }));

let lines: unknown[][];

beforeAll(() => initSentry(SENTRY_REQUEST_PRIVACY));
afterAll(() => Sentry.close());
beforeEach(async () => {
  await takeSentEvents();
  // Every test starts with the reporter's windows closed, so an event count is this test's own.
  resetReportFloor();
  lines = [];
  for (const level of ["error", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
  h.resolveUser = () => ({ kind: "user", user: USER });
  h.getAuthAccount = () => Promise.resolve(null);
  h.dbExecute = () => Promise.resolve([]);
  h.getOrCreateThread = () =>
    Promise.resolve({
      thread: { id: "thread-1" },
      message: { id: "message-1" },
      history: [{ role: "user", content: [{ type: "text", text: "a question" }] }],
    });
  h.createMessage = () => Promise.resolve({ id: "message-1" });
  // The automatic title of a first message succeeds unless a test fails it.
  h.callGemini = () => Promise.resolve({ text: "A short title" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("one event per failure, at its place", () => {
  it("a route's own catch", async () => {
    h.getOrCreateThread = () => Promise.reject(failure());

    expect((await ask()).status).toBe(500);

    const { events, text } = await sent();
    expect(events).toEqual([
      { place: PLACES.chatCompletePost, type: "Error", value: `${PLACES.chatCompletePost} (code XX000)`, exceptions: 1, suppressed: 0 },
    ]);
    expect(lines).toEqual([["error", "[chat-complete] error", { name: "Error", code: "XX000" }]]);
    expect(text + JSON.stringify(lines)).not.toContain(MARKER);
  });

  it("a shared helper: the route that called it adds no report of its own", async () => {
    h.resolveUser = () => ({ kind: "unavailable", error: new AuthServiceUnavailableError(503) });

    expect((await ask()).status).toBe(503);

    const { events } = await sent();
    expect(events).toEqual([
      { place: PLACES.requireUser, type: "AuthServiceUnavailableError", value: PLACES.requireUser, exceptions: 1, suppressed: 0 },
    ]);
    expect(lines).toEqual([
      ["error", "profile fetch failed", { name: "AuthServiceUnavailableError" }, { sub: "user-1", status: 503 }],
    ]);
  });

  it("the health probe", async () => {
    h.dbExecute = () => Promise.reject(failure());

    expect((await health()).status).toBe(503);

    const { events, text } = await sent();
    expect(events).toEqual([
      { place: PLACES.healthGet, type: "Error", value: `${PLACES.healthGet} (code XX000)`, exceptions: 1, suppressed: 0 },
    ]);
    expect(lines).toHaveLength(1);
    expect(text + JSON.stringify(lines)).not.toContain(MARKER);
  });

  it("the engine beneath a route: the route reports it, the engine does not", async () => {
    // The real engine, its model call failing.
    // eslint-disable-next-line require-yield
    h.model = async function* () {
      throw Object.assign(new Error("the model call failed", { cause: new Error(`cause ${MARKER}`) }), {
        code: "MODEL_DOWN",
        detail: `detail ${MARKER}`,
      });
    };

    expect((await ask()).status).toBe(500);

    const { events, text } = await sent();
    expect(events).toEqual([
      { place: PLACES.chatCompletePost, type: "Error", value: `${PLACES.chatCompletePost} (code MODEL_DOWN)`, exceptions: 1, suppressed: 0 },
    ]);
    expect(lines).toEqual([["error", "[chat-complete] facilitator error", { name: "Error", code: "MODEL_DOWN" }]]);
    expect(text + JSON.stringify(lines)).not.toContain(MARKER);
  });

  it("inside a streamed answer, after its status was sent: at the stream's place", async () => {
    // The answer streams whole; storing it then fails, inside the stream.
    h.model = async function* () {
      yield { type: "text", data: "An answer." };
      yield {
        type: "done",
        response: {
          text: "An answer.",
          toolCalls: [],
          rawPayload: { role: "model", parts: [{ text: "An answer." }] },
          allParts: [{ text: "An answer." }],
          hasThinking: false,
          usage: { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: 0, totalTokenCount: 2 },
        },
      };
    };
    let stored = 0;
    // The first write is the user's message, before the stream.
    h.createMessage = () => (++stored === 1 ? Promise.resolve({ id: "message-1" }) : Promise.reject(failure()));

    const response = await chatStream(signedIn("/api/v2/threads/thread-1/chat", "POST", { message: "a question" }), {
      params: Promise.resolve({ id: "thread-1" }),
    });
    expect(response.status).toBe(200);
    await response.text();

    const { events, text } = await sent();
    expect(events).toEqual([
      {
        place: PLACES.threadChatPostStream,
        type: "Error",
        value: `${PLACES.threadChatPostStream} (code XX000)`,
        exceptions: 1,
        suppressed: 0,
      },
    ]);
    expect(lines).toEqual([["error", "Stream error:", { name: "Error", code: "XX000" }]]);
    expect(text + JSON.stringify(lines)).not.toContain(MARKER);
  });

  it("an error that escapes the handler: reported by the wrapper, and not again on the uncaught path", async () => {
    // The admin statistics route checks the caller before its `try`.
    h.getAuthAccount = () => Promise.reject(failure());
    const request = signedIn("/api/v2/admin/stats", "GET");

    let thrown: unknown;
    try {
      await adminStats(request);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    // What Next then does with the error it was handed.
    await onRequestError(
      thrown,
      { path: "/api/v2/admin/stats", method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/api/v2/admin/stats", routeType: "route", renderSource: undefined, revalidateReason: undefined }
    );

    const { events, text } = await sent();
    expect(events).toEqual([
      { place: PLACES.adminStatsGet, type: "Error", value: `${PLACES.adminStatsGet} (code XX000)`, exceptions: 1, suppressed: 0 },
    ]);
    expect(lines).toEqual([["error", `${PLACES.adminStatsGet} failed:`, { name: "Error", code: "XX000" }]]);
    expect(text + JSON.stringify(lines) + String((thrown as Error).stack)).not.toContain(MARKER);
  });
});

describe("a caught failure that answers no 5xx", () => {
  it("is reported at a place of its own, under the floor: the second in a window is logged and counted", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    h.callGemini = () => Promise.reject(failure());
    const name = () => maybeGenerateThreadName("thread-1", "user-1", "a question");

    await name();
    await name();

    expect((await sent()).events).toEqual([
      { place: PLACES.threadNaming, type: "Error", value: `${PLACES.threadNaming} (code XX000)`, exceptions: 1, suppressed: 0 },
    ]);
    const line = ["error", "[thread-naming] Failed to auto-name thread:", { name: "Error", code: "XX000" }, { threadId: "thread-1" }];
    expect(lines).toEqual([line, line]);

    vi.setSystemTime(Date.now() + WINDOW_MS);
    await name();

    const { events, text } = await sent();
    expect(events).toEqual([
      { place: PLACES.threadNaming, type: "Error", value: `${PLACES.threadNaming} (code XX000)`, exceptions: 1, suppressed: 1 },
    ]);
    expect(text + JSON.stringify(lines)).not.toContain(MARKER);
  });
});
