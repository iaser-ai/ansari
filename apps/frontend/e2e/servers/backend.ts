import { randomInt, randomUUID } from 'node:crypto';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { EFFECTIVE_DATE } from '../../constants/legal';
import type { WireDocument } from '../../lib/api/wire-schemas';
import { isGuestAddress } from '../../lib/auth/guest';
import { SITE } from '../addresses.mjs';
import type { Reply } from '../fixtures/content';

/**
 * Stands in for apps/api and apps/auth, with invented data and nothing kept
 * between tests. It answers the requests the flows make and no others: anything
 * else is a 501, noted in `unexpected`, which fails the test.
 *
 * Every API route but app-check wants a token this mock issued, and answers with
 * that account's own data. A 401 is noted in `refused`, which fails the test too:
 * the app mends one by asking for a new token and trying again, so a request that
 * went out with none would otherwise go unseen.
 */

export interface Person {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}

export interface Account extends Person {
  id: string;
  agreed: boolean;
  /** Whether the address is proven. Only asked while `codesRequired`. */
  verified: boolean;
  threads: Thread[];
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  documents: WireDocument[];
}

interface Thread {
  id: string;
  name: string;
  created_at: string;
  messages: Message[];
}

interface Asked {
  service: 'api' | 'auth';
  /** `POST /api/v2/threads` */
  route: string;
  /** Whose token it carried. */
  account: Account | null;
}

export interface Faults {
  /** Every sign-in is refused, or only those of accounts that signed up in the test. */
  signIn?: 'refuse-all' | 'refuse-new';
  thread?: 'fail';
  documents?: 'none';
  /** With codes required: a sign-up signs in all the same, or any code is taken. */
  code?: 'never asked' | 'any taken';
  /** An agreement is answered as one, and recorded only once a question has arrived. */
  terms?: 'late';
}

/** An answer being streamed. The test decides what is sent and when. */
export class Answer {
  /** Whether its account had agreed to the terms when the question arrived. */
  readonly agreed: boolean;

  constructor(
    private readonly response: ServerResponse,
    private readonly keep: (reply: Reply) => void,
    readonly account: Account,
    readonly question: string,
  ) {
    this.agreed = account.agreed;
  }

  get open(): boolean {
    return !this.response.writableEnded && !this.response.destroyed;
  }

  private send(event: object): void {
    this.response.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  search(query: string): void {
    this.send({ type: 'tool_call', name: 'search_quran' });
    this.send({ type: 'tool_result', tool: 'search_quran', query, resultCount: 1, status: 'ok' });
  }

  say(text: string): void {
    this.send({ type: 'text', content: text });
  }

  /** As apps/api does: the answer is stored, then `done` is sent, then the stream ends. */
  finish(reply: Reply): void {
    this.keep(reply);
    this.send({ type: 'done' });
    this.response.end();
  }

  /** A fault: the stream ends with no `done`. */
  cutOff(): void {
    this.response.end();
  }
}

/** A JWT's shape, unsigned, made here so that no token-shaped constant is in the source. */
function token(claims: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [part({ alg: 'none', typ: 'JWT' }), part(claims), 'unsigned'].join('.');
}

const now = () => new Date().toISOString();

export class Backend {
  asked: Asked[] = [];
  unexpected: string[] = [];
  refused: string[] = [];
  answers: Answer[] = [];
  signUps: Account[] = [];
  faults: Faults = {};
  /** The service's rule (#483): no session before the address is proven by a code. */
  codesRequired = false;
  /** Every code mailed, the newest last. */
  codes: { email: string; code: string }[] = [];

  private accounts: Account[] = [];
  private sessions = new Map<string, Account>();
  private tokens = new Map<string, Account>();

  reset(): void {
    this.asked = [];
    this.unexpected = [];
    this.refused = [];
    this.answers = [];
    this.signUps = [];
    this.faults = {};
    this.codesRequired = false;
    this.codes = [];
    this.accounts = [];
    this.sessions = new Map();
    this.tokens = new Map();
  }

  /** Someone who has an account already, and has agreed to the terms. */
  addAccount(person: Person): Account {
    const account: Account = { ...person, id: randomUUID(), agreed: true, verified: true, threads: [] };
    this.accounts.push(account);
    return account;
  }

  addThread(account: Account, name: string, question: string, reply: Reply): Thread {
    const thread = this.newThread(account, name);
    this.addMessage(thread, 'user', question);
    this.addMessage(thread, 'assistant', reply.text, reply.documents);
    return thread;
  }

  /** The requests made so far, without the maintenance check every page load makes. */
  routes(): string[] {
    return this.asked.map(({ route }) => route).filter((route) => route !== 'POST /api/v2/app-check');
  }

  private newThread(account: Account, name: string): Thread {
    const thread: Thread = { id: randomUUID(), name, created_at: now(), messages: [] };
    account.threads.unshift(thread);
    return thread;
  }

  private addMessage(thread: Thread, role: Message['role'], content: string, documents: WireDocument[] = []): void {
    thread.messages.push({ id: randomUUID(), role, content, created_at: now(), documents });
  }

  readonly auth: RequestListener = (request, response) =>
    void this.serve(request, response, 'auth', this.sessions, (route, account, body) => {
      const person = (of: Account) => ({ id: of.id, first_name: of.firstName, last_name: of.lastName });
      const session = (of: Account) => {
        const sessionToken = randomUUID();
        this.sessions.set(sessionToken, of);
        return { token: sessionToken, user: person(of) };
      };
      const mail = ({ email }: Account) => {
        this.codes.push({ email, code: String(randomInt(1_000_000)).padStart(6, '0') });
      };
      switch (route) {
        case 'POST /api/auth/sign-up/email': {
          const created = this.addAccount({
            email: String(body.email),
            password: String(body.password),
            firstName: String(body.first_name),
            lastName: String(body.last_name),
          });
          created.agreed = false;
          created.verified = isGuestAddress(created.email);
          this.signUps.push(created);
          if (!this.codesRequired || this.faults.code === 'never asked') return [200, session(created)];
          if (!created.verified) mail(created);
          return [200, { token: null, user: { ...person(created), emailVerified: created.verified } }];
        }
        case 'POST /api/auth/sign-in/email': {
          const found = this.accounts.find((one) => one.email === body.email && one.password === body.password);
          const refused =
            this.faults.signIn === 'refuse-all' ||
            (this.faults.signIn === 'refuse-new' && found !== undefined && this.signUps.includes(found));
          if (!found || refused) return [401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }];
          if (this.codesRequired && !found.verified) {
            mail(found);
            return [403, { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' }];
          }
          return [200, session(found)];
        }
        case 'POST /api/auth/email-otp/verify-email': {
          if (!this.codesRequired) return [404, {}];
          const found = this.accounts.find((one) => one.email === body.email);
          const newest = this.codes.findLast((one) => one.email === body.email);
          const right = newest !== undefined && (newest.code === body.otp || this.faults.code === 'any taken');
          if (!found || !right) return [400, { code: 'INVALID_OTP', message: 'Invalid OTP' }];
          found.verified = true;
          // A code works once.
          this.codes = this.codes.filter((one) => one !== newest);
          return [200, { status: true, token: null, user: { id: found.id, emailVerified: true } }];
        }
        case 'GET /api/auth/token': {
          if (!account) return [401, {}];
          const jwt = token({ sub: account.id, sid: randomUUID(), exp: Math.floor(Date.now() / 1000) + 900 });
          this.tokens.set(jwt, account);
          return [200, { token: jwt }];
        }
        case 'POST /api/auth/sign-out': {
          this.sessions.delete(bearer(request) ?? '');
          return [200, { success: true }];
        }
      }
      return null;
    });

  readonly api: RequestListener = (request, response) =>
    void this.serve(request, response, 'api', this.tokens, (route, account, body) => {
      if (route === 'POST /api/v2/app-check') {
        return [200, { maintenance_mode: false, update_available: false, force_update_required: false }];
      }
      if (!account) {
        this.refused.push(route);
        return [401, { detail: 'Unauthorized' }];
      }
      const terms = () => ({
        current_version: EFFECTIVE_DATE,
        accepted: account.agreed,
        accepted_at: account.agreed ? now() : null,
      });
      const summary = ({ id, name, created_at }: Thread) => ({
        thread_id: id,
        thread_name: name,
        created_at,
        updated_at: created_at,
      });
      switch (route) {
        case 'GET /api/v2/terms/acceptance':
          return [200, terms()];
        case 'POST /api/v2/terms/acceptance':
          if (body.version !== EFFECTIVE_DATE) return [409, { detail: 'Not the current version' }];
          account.agreed = this.faults.terms !== 'late';
          return [200, { ...terms(), accepted: true, accepted_at: now() }];
        case 'GET /api/v2/threads':
          return [200, account.threads.map(summary)];
        case 'POST /api/v2/threads':
          return [200, summary(this.newThread(account, String(body.name)))];
      }
      const [, method, id, part = ''] = /^(\w+) \/api\/v2\/threads\/([^/]+)(\/documents|\/chat)?$/.exec(route) ?? [];
      const wanted = `${method} ${part}`;
      if (!['GET ', 'GET /documents', 'POST /chat'].includes(wanted)) return null;
      const thread = account.threads.find((one) => one.id === id);
      if (!thread) return [404, { detail: 'Thread not found' }];
      if (wanted === 'POST /chat') {
        const question = body.message;
        if (typeof question !== 'string' || question === '') {
          this.unexpected.push(`${route} with no question`);
          return [400, { detail: 'message is required' }];
        }
        this.addMessage(thread, 'user', question);
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        // Sent now, so the app has its response before the first word.
        response.write(': open\n\n');
        this.answers.push(
          new Answer(response, (reply) => this.addMessage(thread, 'assistant', reply.text, reply.documents), account, question),
        );
        if (this.faults.terms === 'late') account.agreed = true;
        return 'answered';
      }
      if (wanted === 'GET /documents') {
        const messages = this.faults.documents === 'none' ? [] : thread.messages;
        return [
          200,
          {
            thread_id: thread.id,
            messages: messages.flatMap(({ id: message_id, documents }, message_index) =>
              documents.length > 0 ? [{ message_id, message_index, documents }] : [],
            ),
          },
        ];
      }
      if (this.faults.thread === 'fail') return [500, { detail: 'Internal server error' }];
      return [
        200,
        {
          ...summary(thread),
          messages: thread.messages.map(({ id: messageId, role, content, created_at }) => ({ id: messageId, role, content, created_at })),
        },
      ];
    });

  /** CORS, the body, who is asking, and the note of it; then what `answer` says. */
  private async serve(
    request: IncomingMessage,
    response: ServerResponse,
    service: Asked['service'],
    holders: Map<string, Account>,
    answer: (route: string, account: Account | null, body: Record<string, unknown>) => [number, unknown] | 'answered' | null,
  ): Promise<void> {
    response.setHeader('access-control-allow-origin', SITE);
    response.setHeader('access-control-allow-headers', 'authorization, content-type, x-ansari-client');
    response.setHeader('access-control-allow-methods', 'GET, POST, DELETE');
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }
    const route = `${request.method} ${new URL(request.url ?? '/', 'http://mock').pathname}`;
    const account = holders.get(bearer(request) ?? '') ?? null;
    let result: ReturnType<typeof answer>;
    try {
      let text = '';
      for await (const chunk of request.setEncoding('utf8')) text += chunk;
      this.asked.push({ service, route, account });
      result = answer(route, account, text ? (JSON.parse(text) as Record<string, unknown>) : {});
    } catch (error) {
      // A red test, not a dead process.
      this.unexpected.push(`${service}: ${route}: ${String(error)}`);
      result = [500, { detail: 'The mock failed' }];
    }
    if (result === 'answered') return;
    if (result === null) this.unexpected.push(`${service}: ${route}`);
    const [status, body] = result ?? [501, { detail: 'The mock has no answer for this' }];
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }
}

const bearer = (request: IncomingMessage): string | undefined =>
  /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
