// Quick-note feedback page (/api/feedback): form, validation, forwarding via Resend, rate limits, privacy,
// and the Vercel service handler (`feedbackPages`). Uses an in-memory store and a stand-in fetch so no sockets
// or external hosts are needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigError,
  FEEDBACK_MAX_CHARS,
  FEEDBACK_PATH,
  FEEDBACK_PER_HOUR,
  FEEDBACK_PER_VISITOR_HOUR,
  Feedback,
  PAGE_HEADERS,
  feedbackPages,
  type Env,
  type Store,
} from '../src/index.ts';

const SECRET = 'a-secret-for-feedback-tests-that-is-long-0123';
const RESEND_KEY = 're_test_secret_key_for_feedback';
const FROM = 'Chronobox <alerts@chrono.box>';
const TO = 'chronobox@zodiac.eco';

class MemoryStore implements Store {
  values = new Map<string, string>();
  hits = new Map<string, number>();
  async get(key: string): Promise<string | null> { return this.values.get(key) ?? null; }
  async set(key: string, value: string): Promise<void> { this.values.set(key, value); }
  async lock<T>(_name: string, fn: () => Promise<T>): Promise<T> { return fn(); }
  async claim(): Promise<boolean> { return true; }
  async hit(key: string): Promise<number> {
    const n = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, n);
    return n;
  }
  scope(): Store { return this; }
}

type Sent = { from: string; to: string[]; subject: string; text: string; html: string };

function harness(opts: { resendStatus?: number; resendMessage?: string } = {}) {
  const store = new MemoryStore();
  const sent: Sent[] = [];
  const logs: string[] = [];
  const problems: { kind: string; error: unknown }[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/emails')) {
      if (opts.resendStatus && opts.resendStatus >= 400) {
        return new Response(JSON.stringify({ message: opts.resendMessage ?? 'failed' }), {
          status: opts.resendStatus,
          headers: { 'content-type': 'application/json' },
        });
      }
      sent.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ id: 'fb_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch to ${url}`);
  };
  const fb = new Feedback(
    { to: TO, from: FROM, resendKey: RESEND_KEY, resendApi: 'https://resend.test', secret: SECRET },
    { store, fetch: fetchFn, log: (m) => logs.push(m) },
  );
  fb.onProblem = (kind, error) => problems.push({ kind, error });
  return { fb, store, sent, logs, problems };
}

test('GET /api/feedback renders the no-account quick-note form', async () => {
  const { fb } = harness();
  const page = await fb.handle({ method: 'GET', url: FEEDBACK_PATH, headers: {}, body: '' });
  assert.equal(page.status, 200);
  assert.match(page.html, /CHRONOBOX FEEDBACK/);
  assert.match(page.html, /Leave a quick note/);
  assert.match(page.html, /<textarea[^>]+name="note"/);
  assert.match(page.html, /action="\/api\/feedback"/);
  assert.doesNotMatch(page.html, /<script/i);
});

test('POST /api/feedback forwards the note via Resend, escapes HTML, and stores/logs nothing of the note', async () => {
  const { fb, store, sent, logs } = harness();
  const secretPhrase = 'unique-private-note-phrase-99182';
  const note = `Slider was unclear <script>alert(1)</script>\r\n\r\n${secretPhrase}`;
  const body = new URLSearchParams({ note }).toString();
  const page = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '203.0.113.7' }, body });

  assert.equal(page.status, 200);
  assert.match(page.html, /Thank you/);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, [TO]);
  assert.equal(sent[0].from, FROM);
  assert.equal(sent[0].subject, 'Chronobox feedback');
  assert.equal(sent[0].text, `Slider was unclear <script>alert(1)</script>\n\n${secretPhrase}`);
  assert.match(sent[0].html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(sent[0].html, /<script>/);

  // Neither the note nor the raw IP address is kept in the store or written to logs.
  assert.equal(store.values.size, 0);
  for (const k of store.hits.keys()) {
    assert.doesNotMatch(k, /203\.0\.113\.7/);
    assert.doesNotMatch(k, new RegExp(secretPhrase));
  }
  for (const line of logs) {
    assert.doesNotMatch(line, new RegExp(secretPhrase));
    assert.doesNotMatch(line, /203\.0\.113\.7/);
  }
});

test('POST /api/feedback validates empty, too-long, oversized, wrong path, and wrong method', async () => {
  const { fb, store, sent } = harness();

  const empty = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: {}, body: 'note=%20%0A%09' });
  assert.equal(empty.status, 400);
  assert.match(empty.html, /Write a note first/);
  assert.equal(sent.length, 0);
  assert.equal(store.hits.size, 0, 'empty submit does not burn a rate-limit slot');

  const over = 'a'.repeat(FEEDBACK_MAX_CHARS + 1);
  const tooManyChars = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: {}, body: new URLSearchParams({ note: over }).toString() });
  assert.equal(tooManyChars.status, 400);
  assert.match(tooManyChars.html, /too long/i);
  assert.match(tooManyChars.html, new RegExp(over));
  assert.equal(sent.length, 0);

  const huge = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: {}, body: 'note=' + 'a'.repeat(50_000) });
  assert.equal(huge.status, 413);

  const wrongPath = await fb.handle({ method: 'GET', url: '/api/other', headers: {}, body: '' });
  assert.equal(wrongPath.status, 404);

  const wrongMethod = await fb.handle({ method: 'PUT', url: FEEDBACK_PATH, headers: {}, body: '' });
  assert.equal(wrongMethod.status, 405);
});

test('POST /api/feedback accepts a note of the full length in a script that is not Latin', async () => {
  const { fb, sent } = harness();
  // One of these characters is 9 characters in the form (%E6%B0%B4): the longest a character can get.
  const note = '水'.repeat(FEEDBACK_MAX_CHARS);
  const page = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: {}, body: new URLSearchParams({ note }).toString() });
  assert.equal(page.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, note);
});

test('POST /api/feedback rate-limits per visitor and globally', async () => {
  const { fb, sent } = harness();
  const body = new URLSearchParams({ note: 'Helpful note' }).toString();

  for (let i = 0; i < FEEDBACK_PER_VISITOR_HOUR; i++) {
    const r = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '198.51.100.1' }, body });
    assert.equal(r.status, 200);
  }
  const blocked = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '198.51.100.1' }, body });
  assert.equal(blocked.status, 429);
  assert.match(blocked.html, /Too many notes/);
  assert.equal(sent.length, FEEDBACK_PER_VISITOR_HOUR);

  // Another visitor can still send while under the global limit.
  const other = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '198.51.100.2' }, body });
  assert.equal(other.status, 200);

  // Fill up the global limit from distinct visitors, then verify the next visitor gets 429.
  for (let i = sent.length; i < FEEDBACK_PER_HOUR; i++) {
    const r = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': `198.51.200.${i}` }, body });
    assert.equal(r.status, 200);
  }
  const globalBlocked = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '198.51.201.1' }, body });
  assert.equal(globalBlocked.status, 429);
});

test('Resend failure returns 502, preserves the note in the form, reports a problem, and redacts secrets', async () => {
  const { fb, logs, problems } = harness({ resendStatus: 500, resendMessage: `boom ${RESEND_KEY}` });
  const note = 'Please add Optimism support';
  const page = await fb.handle({ method: 'POST', url: FEEDBACK_PATH, headers: {}, body: new URLSearchParams({ note }).toString() });

  assert.equal(page.status, 502);
  assert.match(page.html, /could not send your note/i);
  assert.match(page.html, /Please add Optimism support/);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].kind, 'feedback');
  for (const line of logs) {
    assert.doesNotMatch(line, new RegExp(RESEND_KEY));
    assert.doesNotMatch(line, /Optimism/);
  }
});

test('constructor rejects invalid configuration', () => {
  const store = new MemoryStore();
  assert.throws(
    () => new Feedback({ to: 'not-an-email', from: FROM, resendKey: RESEND_KEY, resendApi: 'https://api.resend.com', secret: SECRET }, { store }),
    ConfigError,
  );
  assert.throws(
    () => new Feedback({ to: TO, from: FROM, resendKey: '', resendApi: 'https://api.resend.com', secret: SECRET }, { store }),
    ConfigError,
  );
  assert.throws(
    () => new Feedback({ to: TO, from: FROM, resendKey: RESEND_KEY, resendApi: 'https://api.resend.com', secret: 'short' }, { store }),
    ConfigError,
  );
});

test('feedbackPages handler returns 404 without FEEDBACK_TO and serves HTML with PAGE_HEADERS when configured', async () => {
  const off = await feedbackPages({}, { method: 'GET', url: FEEDBACK_PATH, headers: {}, body: '' });
  assert.equal(off.status, 404);

  const misconfigured = await feedbackPages({ FEEDBACK_TO: TO }, { method: 'GET', url: FEEDBACK_PATH, headers: {}, body: '' }, { log: () => {} });
  assert.equal(misconfigured.status, 500);

  const sent: Sent[] = [];
  const counts = new Map<string, number>();
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://redis.test')) {
      const cmd = JSON.parse(String(init?.body ?? '[]')) as string[];
      if (cmd[0] === 'INCR') {
        const n = (counts.get(cmd[1]) ?? 0) + 1;
        counts.set(cmd[1], n);
        return new Response(JSON.stringify({ result: n }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ result: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://resend.test/emails') {
      sent.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ id: 'fb_svc' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch to ${url}`);
  };

  // Notice: no CHAINS, RPC_URL, or CRON_SECRET required for /api/feedback.
  const env: Env = {
    FEEDBACK_TO: TO,
    RESEND_KEY,
    RESEND_API: 'https://resend.test',
    EMAIL_FROM: FROM,
    ALERTS_KEY: SECRET,
    UPSTASH_REDIS_REST_URL: 'https://redis.test',
    UPSTASH_REDIS_REST_TOKEN: 'redis-secret-token',
  };

  const get = await feedbackPages(env, { method: 'GET', url: FEEDBACK_PATH, headers: {}, body: '' }, { fetch: mockFetch, log: () => {} });
  assert.equal(get.status, 200);
  assert.deepEqual(get.headers, PAGE_HEADERS);
  assert.equal(typeof get.body, 'string');
  assert.match(String(get.body), /Leave a quick note/);

  const post = await feedbackPages(
    env,
    { method: 'POST', url: FEEDBACK_PATH, headers: { 'x-forwarded-for': '192.0.2.5' }, body: new URLSearchParams({ note: 'Love the calm UI.' }).toString() },
    { fetch: mockFetch, log: () => {} },
  );
  assert.equal(post.status, 200);
  assert.deepEqual(post.headers, PAGE_HEADERS);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'Love the calm UI.');
});
