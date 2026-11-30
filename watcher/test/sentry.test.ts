// What the service reports to Sentry, what it never sends, and that a report can not hold up or break anything.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EMAIL_PATH, REPORT_EVERY_S, Sentry, Telegram, cleanText, emailPages, errorClass, forgetReports, health, parseConfig, poll, telegramStart, telegramWebhook, type Env, type Request } from '../src/index.ts';
import { DAY, DELAY, FakeRedis, MockChain, OWNER_WALLET, SAFE, STRANGER, handle, startServer } from './mocks.ts';

const CRON = 'cron-secret-for-the-sentry-tests', TG_TOKEN = '123456:AAfake-token_for-sentry-tests-01234', TG_KEY = 'a-secret-for-the-sentry-tests-long-enough-0123', REDIS_TOKEN = 'redis-token-sentry-tests', RESEND = 're_sentry_tests_0123456789', KEY = '0123456789abcdef0123456789abcdef';
const CHAT = 7712345678, MAIL = 'anna.private@example.org', IP = '203.0.113.77';
type Server = { url: string; close: () => Promise<void> };
let rpc: Server, redisServer: Server, tg: Server, resend: Server, sentry: Server, hook: Server;
let redis: FakeRedis, chain: MockChain;
let got: { head: any; type: string; body: any; raw: string; headers: any; url: string }[] = [];
let said: string[] = [], hooks: any[] = [], logs: string[] = [];
let order: string[] = [];
let sentryAnswer: (res: any) => void;
let rpcAnswer: (m: any) => any, tgAnswer: (method: string, args: any) => any, resendAnswer: () => [number, any], hookStatus = 200, redisDown = false;

before(async () => {
  rpc = await startServer((_q, b, res) => { const m = JSON.parse(b); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(rpcAnswer(m) ?? handle(chain, m.method, m.params ?? [])) })); });
  redis = new FakeRedis(REDIS_TOKEN);
  redisServer = await redis.serve();
  tg = await startServer((q, b, res) => {
    const method = q.url!.split('/').pop()!;
    const args = b ? JSON.parse(b) : {};
    const a = tgAnswer(method, args);
    if (a) { res.writeHead(a.error_code ?? 200).end(JSON.stringify(a)); return; }
    if (method === 'sendMessage') { said.push(args.text); order.push('alert'); }
    res.end(JSON.stringify({ ok: true, result: method === 'getMe' ? { id: 1, is_bot: true, username: 'sentry_test_bot' } : true }));
  });
  resend = await startServer((_q, _b, res) => { const [code, body] = resendAnswer(); res.writeHead(code).end(JSON.stringify(body)); });
  hook = await startServer((_q, b, res) => { if (hookStatus === 200) hooks.push(JSON.parse(b)); res.writeHead(hookStatus).end('x'); });
  sentry = await startServer((q, b, res) => {
    const [head, item, body] = b.trim().split('\n').map((l) => JSON.parse(l));
    got.push({ head, type: item.type, body, raw: b, headers: q.headers, url: q.url! });
    order.push('sentry');
    sentryAnswer(res);
  });
});
after(async () => { for (const s of [rpc, redisServer, tg, resend, sentry, hook]) await s.close(); });
beforeEach(() => {
  chain = new MockChain(); chain.withCancel();
  redis.data.clear();
  got = []; said = []; hooks = []; logs = []; order = []; hookStatus = 200; redisDown = false;
  sentryAnswer = (res) => res.end('{}');
  rpcAnswer = () => undefined; tgAnswer = () => undefined; resendAnswer = () => [200, { id: 'mail' }];
  forgetReports();
});
const env = (extra: Env = {}): Env => ({
  CHAINS: '1', RPC_URL: `${rpc.url}/{chainId}`, UPSTASH_REDIS_REST_URL: redisServer.url, UPSTASH_REDIS_REST_TOKEN: REDIS_TOKEN, CRON_SECRET: CRON, TELEGRAM_TOKEN: TG_TOKEN, TELEGRAM_KEY: TG_KEY, TELEGRAM_API: tg.url,
  RESEND_KEY: RESEND, RESEND_API: resend.url, EMAIL_FROM: 'Alerts <alerts@chrono.example>', PUBLIC_URL: 'https://alerts.example', WEBHOOK_URL: `${hook.url}/hook`, HEARTBEAT_HOURS: '0',
  SENTRY_DSN: `http://${KEY}@${sentry.url.slice(7)}/42`, VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40), ...extra,
});
const fetchFn = (async (url: any, init: any) => { if (redisDown && String(url) === redisServer.url) throw new Error(`cannot reach redis for ${MAIL} with ${REDIS_TOKEN}`); return fetch(url, init); }) as typeof fetch;
const deps = { log: (m: string) => { logs.push(m); }, fetch: fetchFn };
const cron = (secret = CRON): Request => ({ method: 'GET', headers: { authorization: `Bearer ${secret}`, 'x-forwarded-for': IP }, body: '' });
const go = (extra: Env = {}) => poll(env(extra), cron(), deps);
const events = () => got.filter((g) => g.type === 'event').map((g) => g.body);
const kinds = () => events().map((e) => e.tags.kind);
const checks = () => got.filter((g) => g.type === 'check_in').map((g) => g.body);
let update = 1;
const message = (text: string): Request => ({
  method: 'POST', body: JSON.stringify({ update_id: update++, message: { chat: { id: CHAT, type: 'private' }, text } }),
  headers: { 'x-forwarded-for': IP, 'x-telegram-bot-api-secret-token': new Telegram(parseConfig(['--all'], { RPC_URL: 'http://x', TELEGRAM_TOKEN: TG_TOKEN, TELEGRAM_KEY: TG_KEY })).webhookSecret() },
});
const follow = async () => { await go(); chain.create(); await go(); await telegramWebhook(env(), message(`/start ${telegramStart(1, SAFE)}`), deps); assert.match(said.at(-1)!, /You now get the alerts/); got = []; };

test('a poll that works checks in as ok, and reports nothing', async () => {
  await go();
  assert.deepEqual(kinds(), []);
  const [c] = checks();
  assert.equal(c.status, 'ok');
  assert.equal(c.monitor_slug, 'chronobox-watcher-poll');
  assert.deepEqual(c.monitor_config, { schedule: { type: 'crontab', value: '* * * * *' }, timezone: 'UTC', checkin_margin: 2, max_runtime: 3, failure_issue_threshold: 3, recovery_threshold: 2 });
  assert.ok(c.duration > 0 && c.duration < 60);
  assert.equal(got.length, 1);
  assert.equal(got[0].url, '/api/42/envelope/');
  assert.equal(got[0].headers['x-sentry-auth'], `Sentry sentry_version=7, sentry_client=chronobox-watcher/1.0, sentry_key=${KEY}`);
  assert.equal(got[0].headers['content-type'], 'application/x-sentry-envelope');
  await go();
  assert.notEqual(checks()[0].check_in_id, checks()[1].check_in_id);
});

test('nothing is sent without a DSN, in a preview, with a DSN that is none, or for a stranger, and the alerts still work', async () => {
  for (const extra of [{ SENTRY_DSN: undefined }, { SENTRY_DSN: ' ' }, { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'development' }, { SENTRY_DSN: 'x' }, { SENTRY_DSN: `http://${KEY}@sentry.example/1` }, { SENTRY_DSN: `https://${KEY}@evil.example/1/../x` }, { SENTRY_DSN: `https://u:p@h.example/1` }]) {
    assert.equal(Sentry.open({ env: env(extra), where: 'poll', log: deps.log }), null, JSON.stringify(extra));
    rpcAnswer = () => ({ error: { code: -1, message: 'down' } });
    for (let i = 0; i < 4; i++) assert.equal((await go(extra)).status, 200);
  }
  assert.equal((await poll(env(), cron('wrong'), deps)).status, 401);
  assert.equal((await health(env(), cron(), deps)).status, 503);
  assert.deepEqual(got, []);
  assert.ok(logs.some((l) => /SENTRY_DSN is not a DSN/.test(l)) && !logs.some((l) => l.includes('evil.example') || l.includes(KEY)));
});

test('a network is reported in the third poll in a row that fails, once an hour, and one poll that fails is not', async () => {
  await go();
  const down = () => ({ error: { code: -32000, message: `limit of ${MAIL} key ${TG_TOKEN} at https://rpc.example/v2/secretsecret chat ${CHAT}` } });
  for (const fails of [1, 2, 0, 1, 2]) { rpcAnswer = fails ? down : () => undefined; await go(); }
  assert.deepEqual(kinds(), [], 'it works in between');
  assert.deepEqual(checks().map((c) => c.status), ['ok', 'error', 'error', 'ok', 'error', 'error']);
  await go();
  assert.deepEqual(kinds(), ['search']);
  const [e] = events();
  assert.equal(e.tags.chain, '1');
  assert.equal(e.extra.count, 3);
  assert.match(e.extra.text, /all RPC endpoints failed \(eth_chainId\); last: RPC .* error -32000: limit of \[email\] key \[secret\] at \[url\] chat \[number\]/);
  for (let i = 0; i < 3; i++) await go();
  assert.deepEqual(kinds(), ['search']);
  // Another instance of the function knows from the store.
  forgetReports();
  await go();
  assert.deepEqual(kinds(), ['search']);
  const k = [...redis.data.keys()].find((x) => x.includes('sentry:'))!;
  assert.ok(redis.data.get(k)!.until! - Date.now() > (REPORT_EVERY_S - 60) * 1000);
  redis.data.delete(k);
  forgetReports();
  await go();
  assert.deepEqual(kinds(), ['search', 'search'], 'an hour later, again');
  assert.deepEqual(events()[0].fingerprint, events()[1].fingerprint, 'the same issue');
});

test('a wrong setting and an unexpected error are reported at once, without their text', async () => {
  await go({ CHAINS: `nonsense ${MAIL}` });
  assert.deepEqual(kinds(), ['config']);
  assert.equal(events()[0].level, 'fatal');
  assert.equal(checks()[0].status, 'error');
  chain.chainId = 5;
  await go();
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.chain]), [['config', undefined], ['config', '1']]);
});

test('when Redis is down, each instance says so once an hour, and the poll checks in as failed', async () => {
  redisDown = true;
  assert.equal((await go()).status, 500);
  await go();
  assert.deepEqual(kinds(), ['crash']);
  assert.deepEqual(checks().map((c) => c.status), ['error', 'error']);
  assert.doesNotMatch(got.map((g) => g.raw).join(), /redis|anna/i);
});

test('an error that nothing catches is reported and answered with 500, not called a bad request', async () => {
  const bad = { ...message('hi'), headers: new Proxy({}, { get() { throw new TypeError(`boom ${MAIL}`); } }) as any };
  const r = await telegramWebhook(env(), bad, deps);
  assert.equal(r.status, 500);
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.where, e.tags.error]), [['crash', 'telegram', 'TypeError']]);
  assert.ok(logs.some((l) => /unexpected error: boom/.test(l)), 'the log says how');
});

test('what fails on a page that anybody can call does not hide what fails in a poll', async () => {
  redisDown = true;
  await emailPages(env(), { method: 'GET', url: EMAIL_PATH, headers: {}, body: '' }, deps);
  await telegramWebhook(env(), message('hi'), deps);
  await go();
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.where]), [['crash', 'email'], ['crash', 'telegram'], ['crash', 'poll']]);
});

test('an alert that cannot be delivered is reported after three tries, with its vault and not with the alert', async () => {
  await go(); chain.create(); await go();
  hookStatus = 500;
  chain.enqueue(STRANGER, 10n ** 18n);
  got = [];
  await go(); await go();
  assert.deepEqual(kinds(), []);
  await go();
  assert.deepEqual(kinds(), ['undelivered']);
  assert.deepEqual(events()[0].extra, { vaults: [SAFE], vaultCount: 1 });
  assert.doesNotMatch(got.map((g) => g.raw).join(), /Send|ETH|baba|New request/);
  hookStatus = 200;
  await go();
  assert.equal(hooks.at(-1).event, 'queued', 'and it is delivered when that works again');
  assert.equal(hooks.at(-1).tries, undefined);
});

test('an alert that Telegram or Resend refuses for good is reported, and who it was for is not', async () => {
  await follow();
  tgAnswer = (m) => (m === 'sendMessage' ? { ok: false, error_code: 400, description: `Bad Request: chat ${CHAT} of ${MAIL}` } : undefined);
  chain.enqueue(OWNER_WALLET, 1n);
  await go();
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.error]), [['refused', 'TelegramError 400']]);
  assert.doesNotMatch(got.map((g) => g.raw).join(), new RegExp(`${CHAT}|anna`));
});

test('an alert that Resend refuses for good is reported too', async () => {
  await follow();
  resendAnswer = () => [200, { id: 'mail' }];
  let link = '';
  const catching = { ...deps, fetch: (async (u: any, i: any) => { if (String(u).startsWith(resend.url)) link = JSON.parse(i.body).text.match(/confirm=([\w-]+)/)?.[1] ?? link; return fetch(u, i); }) as typeof fetch };
  const post = (f: Record<string, string>): Request => ({ method: 'POST', url: EMAIL_PATH, headers: { 'x-forwarded-for': IP }, body: new URLSearchParams(f).toString() });
  await emailPages(env(), post({ email: MAIL, c: `1-${SAFE}` }), catching);
  await emailPages(env(), post({ confirm: link }), catching);
  got = [];
  resendAnswer = () => [422, { name: 'validation_error', message: `Invalid to: ${MAIL}` }];
  chain.enqueue(OWNER_WALLET, 1n);
  await go();
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.where, e.tags.error]), [['refused', 'poll', 'ResendError 422']]);
  assert.doesNotMatch(got.map((g) => g.raw).join(), /anna/);
});

test('a vault that cannot be read is reported after three tries', async () => {
  await go(); chain.create(); await go();
  chain.enqueue(OWNER_WALLET, 1n);
  await go();
  got = [];
  const broken = (m: any) => (m.method === 'eth_call' && JSON.stringify(m.params).includes(DELAY.slice(2)) ? { error: { code: -32000, message: `an answer that anybody chose ${MAIL}` } } : undefined);
  rpcAnswer = broken;
  const later = () => { const k = 'chronobox:1:all', st = JSON.parse(redis.get(k)!); for (const v of Object.values<any>(st.vaults)) delete v.retryAt; redis.data.set(k, { value: JSON.stringify(st) }); };
  await go(); later(); await go();
  assert.deepEqual(kinds(), []);
  later(); await go();
  assert.deepEqual(kinds(), ['vaults']);
  assert.deepEqual(events()[0].extra, { vaults: [SAFE], vaultCount: 1 });
  assert.equal(events()[0].level, 'warning');
});

test('polls that do not end, vaults that are late, a Delay that was given up, and a webhook that cannot be set', async () => {
  await go();
  const old = (n: object) => redis.data.set('chronobox:last-poll', { value: JSON.stringify({ at: new Date().toISOString(), networks: [{ chainId: 1, ok: true, ...n }] }) });
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  redis.data.set('chronobox:1:lock:all', { value: 'x' });
  got = [];
  old({ observedAt: ago(200) }); await go();
  assert.deepEqual([kinds(), checks().at(-1).status], [[], 'ok'], 'a poll that is skipped is no problem');
  old({ observedAt: ago(400) }); await go();
  assert.deepEqual([kinds(), checks().at(-1).status], [['stale'], 'error']);
  redis.data.delete('chronobox:1:lock:all');
  chain.mine(12n);
  chain.otherCreated.push({ delay: STRANGER, block: chain.head });
  chain.codeErrors.add(STRANGER);
  for (let i = 0; i < 3; i++) await go();
  assert.deepEqual(kinds(), ['stale', 'dropped']);
  tgAnswer = (m) => (m === 'setWebhook' ? { ok: false, error_code: 500, description: 'x' } : undefined);
  await go({ PUBLIC_URL: 'https://other.example' });
  assert.deepEqual(kinds(), ['stale', 'dropped', 'webhook']);
  const st = JSON.parse(redis.get('chronobox:1:all')!);
  tgAnswer = () => undefined;
  chain.create(); await go();
  const s2 = JSON.parse(redis.get('chronobox:1:all')!);
  s2.vaults[SAFE] = { ...s2.vaults[SAFE], active: true, waitingSince: Date.now() - 400_000 };
  redis.data.set('chronobox:1:all', { value: JSON.stringify(s2) });
  void st;
  rpcAnswer = (m) => { if (m.method === 'eth_getLogs') { const end = Date.now() + 1100; while (Date.now() < end); } return undefined; };
  chain.mine(12n);
  await go({ POLL_BUDGET_SECONDS: '1' });
  assert.deepEqual(kinds(), ['stale', 'dropped', 'webhook', 'late']);
});

test('a page that fails, a confirmation that cannot be sent and a message that cannot be answered', async () => {
  await follow();
  tgAnswer = (m) => (m === 'sendMessage' ? { ok: false, error_code: 500, description: `x ${CHAT}` } : undefined);
  await telegramWebhook(env(), message('/status'), deps);
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.where, e.tags.error]), [['answer', 'telegram', 'TelegramError 500']]);
  resendAnswer = () => [500, { name: 'x', message: `no ${MAIL}` }];
  const page = (f: Record<string, string>): Request => ({ method: 'POST', url: EMAIL_PATH, headers: { 'x-forwarded-for': IP }, body: new URLSearchParams(f).toString() });
  await emailPages(env(), page({ email: MAIL, c: `1-${SAFE}` }), deps);
  assert.deepEqual(events().slice(1).map((e) => [e.tags.kind, e.tags.where, e.tags.error]), [['pages', 'email', 'ResendError 500']]);
  // A page whose work fails in the middle: the list cannot be read.
  forgetReports();
  for (const k of [...redis.data.keys()]) if (k.includes('sentry:')) redis.data.delete(k);
  got = [];
  resendAnswer = () => [200, { id: 'mail' }];
  const broken = { ...deps, fetch: (async (u: any, i: any) => { if (String(u) === redisServer.url && /EVAL/.test(String(i.body)) && /incr/.test(String(i.body))) throw new Error(`redis ${MAIL}`); return fetch(u, i); }) as typeof fetch };
  await emailPages(env(), page({ email: 'ben.private@example.org', c: `1-${SAFE}` }), broken);
  assert.deepEqual(events().map((e) => [e.tags.kind, e.tags.where]), [['pages', 'email']]);
  assert.doesNotMatch(got.map((g) => g.raw).join(), new RegExp(`${CHAT}|anna|${IP.replaceAll('.', '\\.')}`));
});

test('a report has only these fields, and never a setting, a person or a text of its caller', async () => {
  const s = Sentry.open({ env: env(), where: 'poll', log: deps.log, fetch: fetchFn })!;
  const nasty = `${MAIL} ${CHAT} ${IP} ${TG_TOKEN} ${RESEND}`;
  for (const kind of ['config', 'crash', 'stale', 'late', 'vaults', 'undelivered', 'refused', 'dropped', 'webhook', 'answer', 'pages'] as const) {
    const e: any = new Error(nasty);
    e.code = nasty;
    e.cause = { code: nasty };
    s.note({ kind, chainId: 1, error: e, text: nasty, vaults: [nasty, SAFE, ...Array.from({ length: 9 }, (_, i) => '0x' + String(i).repeat(40))], count: 1 });
  }
  await s.flush(null);
  assert.equal(events().length, 11);
  for (const e of events()) {
    assert.deepEqual(Object.keys(e).sort(), ['environment', 'event_id', 'extra', 'fingerprint', 'level', 'logger', 'message', 'platform', 'release', 'tags', 'timestamp']);
    assert.deepEqual(Object.keys(e.tags).sort(), ['chain', 'error', 'kind', 'where']);
    assert.deepEqual(Object.keys(e.extra).sort(), ['count', 'vaultCount', 'vaults']);
    assert.equal(e.extra.vaults.length, 5);
    assert.equal(e.tags.error, 'Error');
  }
  const raw = got.map((g) => g.raw).join();
  for (const bad of [MAIL, String(CHAT), IP, TG_TOKEN, RESEND, TG_KEY, REDIS_TOKEN, CRON, KEY]) assert.ok(!raw.includes(bad), bad);
});

test('the text of an error of the RPC is cleaned', () => {
  const long = 'x'.repeat(500);
  for (const [text, clean] of [
    ['HTTP 429', 'HTTP 429'], ['all RPC endpoints failed (eth_getLogs); last: RPC #1: HTTP 503', 'all RPC endpoints failed (eth_getLogs); last: RPC #1: HTTP 503'],
    ['at https://user:pw@h.example/v2/abc?x=1 now', 'at [url] now'], ['wss://h/x', '[url]'], [`to ${MAIL}!`, 'to [email]'], ['Bearer abc.def', '[secret]'], ['authorization: basic dTpw', 'authorization: [secret]'],
    [`chat ${CHAT}`, 'chat [number]'], ['key abcDEF0123456789abcDEF0123', 'key [long]'], [`0x${'ab'.repeat(32)}`, '[long]'], ['a\nb\u0000c‮', 'a b c '], ['my short-one is', 'my [secret] is'],
  ] as const) assert.equal(cleanText(text, ['short-one']), clean);
  assert.equal(cleanText('ab '.repeat(200)).length, 200);
  assert.equal(cleanText(long), '[long]');
});

test('the class of an error has no text of it', () => {
  class Odd extends Error { code = 'a@b.example'; }
  const at = (code: unknown) => errorClass(Object.assign(new Error(MAIL), { code }));
  assert.deepEqual([errorClass(new TypeError(MAIL)), errorClass(MAIL), errorClass(null), errorClass(new Odd(MAIL)), at(400), at('ECONNREFUSED'), at(CHAT), at('secret_1')], ['TypeError', 'unknown', 'unknown', 'Odd', 'Error 400', 'Error ECONNREFUSED', 'Error', 'Error']);
  assert.equal(errorClass(new Error('x', { cause: { code: 'ETIMEDOUT' } })), 'Error ETIMEDOUT');
});

test('a Sentry that is slow, refuses, redirects or is gone changes nothing: alerts first, state saved, and it is tried again', { timeout: 15_000 }, async () => {
  await follow();
  let gone = 0;
  for (const bad of [(res: any) => res.writeHead(500).end(), (res: any) => res.writeHead(429).end(), (res: any) => res.writeHead(302, { location: `${hook.url}/stolen` }).end(), (res: any) => res.destroy(), () => undefined]) {
    sentryAnswer = bad;
    hooks = []; order = []; said = [];
    chain.enqueue(OWNER_WALLET, BigInt(++gone));
    const started = Date.now();
    assert.equal((await go()).status, 200);
    assert.ok(Date.now() - started < 5_000);
    assert.equal(said.length, 1);
    assert.deepEqual(order, ['alert', 'sentry'], 'the alert is first');
    assert.equal(hooks.length, 1, 'nothing follows a redirect');
    assert.equal(JSON.parse(redis.get('chronobox:last-poll')!).networks[0].ok, true);
  }
  sentryAnswer = (res) => res.writeHead(500).end();
  got = [];
  for (let i = 0; i < 2; i++) await go({ CHAINS: 'x' });
  assert.equal(kinds().length, 2, 'a report that did not get through is tried again');
  sentryAnswer = (res) => res.end('{}');
  for (let i = 0; i < 2; i++) await go({ CHAINS: 'x' });
  assert.equal(kinds().length, 3);
  assert.ok(logs.some((l) => /sentry: not reported: Error 500/.test(l)) && !logs.some((l) => l.includes(KEY)));
});

test('a store that hangs does not hold up a report', { timeout: 10_000 }, async () => {
  const s = Sentry.open({ env: env(), where: 'poll', log: deps.log, fetch: fetchFn })!;
  const hang = { get: () => new Promise(() => undefined), claim: () => new Promise(() => undefined) } as any;
  s.note({ kind: 'crash' });
  const started = Date.now();
  await s.flush(hang);
  assert.ok(Date.now() - started < 7_000);
  assert.deepEqual(kinds(), ['crash']);
});

test('the alerts and the answers are the same with Sentry and without', async () => {
  const run = async (extra: Env) => {
    chain = new MockChain(); chain.withCancel(); redis.data.clear(); hooks = []; said = []; forgetReports();
    const replies: any[] = [];
    const step = async () => { const r = await go(extra); const b: any = r.body; replies.push([r.status, b.networks?.map(({ observedAt: _o, ...n }: any) => n)]); };
    await step(); chain.create(); await step(); chain.enqueue(STRANGER, 5n); hookStatus = 500; await step(); await step(); hookStatus = 200; await step();
    rpcAnswer = () => ({ error: { code: -1, message: 'down' } }); for (let i = 0; i < 4; i++) await step(); rpcAnswer = () => undefined;
    chain.mine(2n * DAY); await step(); chain.execute(); await step();
    return { replies, hooks: hooks.map((h) => [h.event, h.title, h.message]), said };
  };
  const without = await run({ SENTRY_DSN: undefined });
  assert.deepEqual(await run({}), without);
  assert.ok(without.hooks.length >= 4);
});
