// The service on Vercel: the cron poll, the Telegram webhook and the health check, with Redis, the chain and
// Telegram as stand-ins. The handlers are called the way vercel.ts calls them.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import {
  BusyError, ConfigError, EMAIL_PER_VISITOR_HOUR, SEL, TELEGRAM_STARTS_PER_HOUR, RedisStore, Telegram, emailPages, health, parseConfig, poll, serviceConfig, telegramStart, telegramWebhook,
  type Env, type Request,
} from '../src/index.ts';
import { vercelFunction } from '../src/vercel.ts';
import { DAY, DELAY, FakeRedis, MockChain, OWNER_WALLET, SAFE, handle, startServer } from './mocks.ts';

const TG_TOKEN = '123456:AAfake-token_for-the-service-0123456789';
const TG_KEY = 'a-secret-for-the-service-test-that-is-long-0123';
const CRON = 'cron-secret-for-the-tests-0123';
const REDIS_TOKEN = 'redis-token-for-the-tests';
const ANNA = 4001;
const BEN = 4002;
const ONE_ETH = 10n ** 18n;

let chain: MockChain;
let rpcDelayMs = 0;
/** The methods of the requests that the RPC got. */
let rpcSeen: string[] = [];
let rpc: { url: string; close: () => Promise<void> };
let redis: FakeRedis;
let redisServer: { url: string; close: () => Promise<void> };
let tg: { url: string; close: () => Promise<void> };
let said: { chat: number; text: string }[] = [];
let tgCalls: { method: string; args: any }[] = [];
let resend: { url: string; close: () => Promise<void> };
let mails: { to: string; subject: string; text: string }[] = [];
const logs: string[] = [];
const deps = { log: (m: string) => { logs.push(m); } };

before(async () => {
  rpc = await startServer(async (_req, body, res) => {
    if (rpcDelayMs) await new Promise((r) => setTimeout(r, rpcDelayMs));
    const msg = JSON.parse(body);
    rpcSeen.push(msg.method);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...handle(chain, msg.method, msg.params ?? []) }));
  });
  redis = new FakeRedis(REDIS_TOKEN);
  redisServer = await redis.serve();
  tg = await startServer((req, body, res) => {
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url!);
    const answer = (json: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(json));
    if (!m || m[1] !== TG_TOKEN) { res.writeHead(401).end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' })); return; }
    const args = body ? JSON.parse(body) : {};
    tgCalls.push({ method: m[2], args });
    if (m[2] === 'getMe') return answer({ ok: true, result: { id: 1, is_bot: true, username: 'chronobox_service_bot' } });
    if (m[2] === 'sendMessage') said.push({ chat: args.chat_id, text: args.text });
    answer({ ok: true, result: true });
  });
  resend = await startServer((_req, body, res) => {
    const m = JSON.parse(body);
    mails.push({ to: m.to[0], subject: m.subject, text: m.text });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'mail' }));
  });
});
after(async () => { await rpc.close(); await redisServer.close(); await tg.close(); await resend.close(); });

beforeEach(() => {
  chain = new MockChain();
  rpcDelayMs = 0;
  rpcSeen = [];
  redis.data.clear();
  redis.commands = [];
  said = [];
  tgCalls = [];
  mails = [];
  logs.length = 0;
});

const env = (extra: Env = {}): Env => ({
  CHAINS: '1',
  RPC_URL: `${rpc.url}/{chainId}`,
  UPSTASH_REDIS_REST_URL: redisServer.url,
  UPSTASH_REDIS_REST_TOKEN: REDIS_TOKEN,
  CRON_SECRET: CRON,
  TELEGRAM_TOKEN: TG_TOKEN,
  TELEGRAM_KEY: TG_KEY,
  TELEGRAM_API: tg.url,
  PUBLIC_URL: 'https://alerts.example',
  HEARTBEAT_HOURS: '0',
  ...extra,
});
const cron = (secret = CRON): Request => ({ method: 'GET', headers: { authorization: `Bearer ${secret}` }, body: '' });
const secretOf = (e: Env) => new Telegram(parseConfig(['--all'], { RPC_URL: 'http://x', TELEGRAM_TOKEN: e.TELEGRAM_TOKEN, TELEGRAM_KEY: e.TELEGRAM_KEY })).webhookSecret();
let nextUpdate = 1;
const message = (chat: number, text: string, update_id = nextUpdate++): Request => ({
  method: 'POST',
  headers: { 'x-telegram-bot-api-secret-token': secretOf(env()) },
  body: JSON.stringify({ update_id, message: { chat: { id: chat, type: 'private' }, text } }),
});
const START = `/start ${telegramStart(1, SAFE)}`;

test('settings of the service', () => {
  const c = serviceConfig(env({ CHAINS: '8453, 1,100', RPC_URL_8453: 'https://base-a, https://base-b', START_BLOCK_8453: '7' }));
  assert.deepEqual(c.networks.map((n) => n.chainId), [1, 100, 8453]);
  // The chain id goes into the template; RPC_URL_<chain id> takes its place for one chain.
  assert.deepEqual(c.networks[0].cfg.rpcUrls, [`${rpc.url}/1`]);
  assert.deepEqual(c.networks[1].cfg.rpcUrls, [`${rpc.url}/100`]);
  assert.deepEqual(c.networks[2].cfg.rpcUrls, ['https://base-a', 'https://base-b']);
  assert.equal(c.networks[2].cfg.startBlock, 7);
  assert.equal(c.networks[2].cfg.chainId, 8453);
  // Without RPC_URL: the RPC of Zodiac, the internal one first when there is a service key.
  assert.deepEqual(serviceConfig(env({ RPC_URL: undefined })).networks[0].cfg.rpcUrls, ['https://public-rpc.zodiac.eco/1']);
  assert.deepEqual(serviceConfig(env({ RPC_URL: undefined, RPC_SERVICE_KEY: 'the-service-key-of-chronobox-0123456789' })).networks[0].cfg.rpcUrls,
    ['https://rpc.zodiac.eco/1', 'https://public-rpc.zodiac.eco/1']);
  assert.equal(c.webhookUrl, 'https://alerts.example/api/telegram');
  assert.equal(c.redis.prefix, 'chronobox:');
  // The Vercel integration of Upstash names its variables KV_REST_API_*.
  const kv = serviceConfig({ ...env(), UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined, KV_REST_API_URL: 'https://kv', KV_REST_API_TOKEN: 't' });
  assert.equal(kv.redis.url, 'https://kv');
  // Without PUBLIC_URL, the production domain of the Vercel project.
  assert.equal(serviceConfig(env({ PUBLIC_URL: undefined, VERCEL_PROJECT_PRODUCTION_URL: 'alerts.vercel.app' })).webhookUrl, 'https://alerts.vercel.app/api/telegram');
  assert.equal(serviceConfig(env({ APP_URL: 'https://Chrono.Box/' })).base.appUrl, 'https://chrono.box');

  assert.throws(() => serviceConfig(env({ RPC_URL: 'https://x' })), /RPC_URL must have \{chainId\} in it/);
  assert.throws(() => serviceConfig(env({ CHAINS: undefined })), /Set CHAINS/);
  assert.throws(() => serviceConfig(env({ CHAINS: 'ethereum' })), /CHAINS must be chain ids/);
  assert.throws(() => serviceConfig(env({ RPC_URL_5: 'https://goerli' })), /RPC_URL_5 is set, but 5 is not in CHAINS/);
  assert.throws(() => serviceConfig(env({ UPSTASH_REDIS_REST_TOKEN: '' })), /Upstash Redis/);
  assert.throws(() => serviceConfig(env({ CRON_SECRET: 'short' })), /CRON_SECRET/);
  assert.throws(() => serviceConfig(env({ PUBLIC_URL: 'http://alerts.example' })), /PUBLIC_URL must start with https/);
  assert.throws(() => serviceConfig(env({ TELEGRAM_KEY: 'too-short' })), ConfigError);
});

/** The result of a network without the time of its last full poll and its count of RPC requests, which only have to be there. */
const net = (n: any) => {
  const { observedAt, rpc: calls, ...rest } = n;
  assert.ok(!Number.isNaN(Date.parse(observedAt)), `observedAt: ${observedAt}`);
  if (n.ok && !n.skipped) for (const k of ['scan', 'vaults', 'read']) assert.ok(Number.isInteger(calls?.[k]), `rpc.${k}: ${calls?.[k]}`);
  return rest;
};

test('a poll counts its requests to the RPC: the search apart from the reads of the vaults', async () => {
  chain.withCancel();
  await poll(env(), cron(), deps);
  chain.create();
  await poll(env(), cron(), deps);
  chain.mine(12n);
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  rpcSeen = [];
  logs.length = 0;
  const r = await poll(env(), cron(), deps);
  const calls = (r.body as any).networks[0].rpc;
  assert.equal(calls.read, 1, 'the vault with the new request is read');
  assert.ok(calls.scan > 0 && calls.vaults > 0, JSON.stringify(calls));
  assert.equal(calls.scan + calls.vaults, rpcSeen.length, 'every request the RPC got is counted, once');
  // The read of the vault takes the network and the head from the search of the poll.
  assert.equal(rpcSeen.filter((m) => m === 'eth_chainId').length, 1);
  assert.equal(rpcSeen.filter((m) => m === 'eth_getBlockByNumber').length, 1);
  assert.equal(rpcSeen.filter((m) => m === 'eth_blockNumber').length, 0);
  const line = logs.find((l) => l.includes(': rpc: '));
  assert.ok(line, logs.join('\n'));
  assert.match(line, new RegExp(`: rpc: ${rpcSeen.length} requests \\(search ${calls.scan}, 1 Chronobox read ${calls.vaults}\\): `));
  assert.match(line, new RegExp(`eth_call ${rpcSeen.filter((m) => m === 'eth_call').length}\\b`));
});

test('only Vercel Cron starts a poll', async () => {
  assert.equal((await poll(env(), cron('wrong-secret-of-the-same-size'), deps)).status, 401);
  assert.equal((await poll(env(), { method: 'GET', headers: {}, body: '' }, deps)).status, 401);
  assert.equal((await poll({ ...env(), CRON_SECRET: undefined }, cron(''), deps)).status, 401);
  assert.equal(redis.commands.length, 0, 'nothing was read before the check');
});

test('a poll sets the webhook one time, finds a Chronobox, and a Start through the webhook subscribes', async () => {
  chain.withCancel();
  let r = await poll(env(), cron(), deps);
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as any).networks.map(net), [{ chainId: 1, ok: true }]);
  const hook = tgCalls.filter((c) => c.method === 'setWebhook');
  assert.equal(hook.length, 1);
  assert.equal(hook[0].args.url, 'https://alerts.example/api/telegram');
  assert.equal(hook[0].args.secret_token, secretOf(env()));
  assert.deepEqual(hook[0].args.allowed_updates, ['message']);
  assert.ok(tgCalls.some((c) => c.method === 'setMyCommands'));
  await poll(env(), cron(), deps);
  assert.equal(tgCalls.filter((c) => c.method === 'setWebhook').length, 1, 'set one time');

  chain.create();
  await poll(env(), cron(), deps);
  assert.ok(redis.get('chronobox:1:all')!.includes(SAFE));
  assert.ok(redis.get(`chronobox:1:${SAFE}`));

  // Only Telegram, with the secret of this bot, can talk to the webhook.
  assert.equal((await telegramWebhook(env(), { ...message(ANNA, START), headers: {} }, deps)).status, 401);
  assert.equal((await telegramWebhook(env(), { ...message(ANNA, START), headers: { 'x-telegram-bot-api-secret-token': 'x'.repeat(43) } }, deps)).status, 401);
  assert.equal(said.length, 0);

  const start = message(ANNA, START);
  assert.equal((await telegramWebhook(env(), start, deps)).status, 200);
  assert.equal(said.length, 1);
  assert.match(said[0].text, /^You now get the alerts of the Chronobox 0x5a5a…5a5a on Ethereum\./);
  // Telegram sends an update again when the answer was slow. It is answered one time.
  assert.deepEqual((await telegramWebhook(env(), start, deps)).body, { duplicate: true });
  assert.equal(said.length, 1);

  // In Redis the list of chats is sealed: neither the chat nor the address can be read.
  const stored = redis.get('chronobox:telegram')!;
  assert.doesNotMatch(stored, new RegExp(`${SAFE.slice(2)}|${ANNA}`));
  assert.doesNotMatch(Buffer.from(JSON.parse(stored).sealed, 'base64').toString('latin1'), new RegExp(`${SAFE.slice(2)}|${ANNA}`));

  // The alerts of the vault go to the chat.
  chain.mine(12n);
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  r = await poll(env(), cron(), deps);
  assert.equal(r.status, 200);
  assert.equal(said.length, 2);
  assert.equal(said[1].chat, ANNA);
  assert.match(said[1].text, /^New request: Withdraw 1 ETH/);
  chain.mine(2n * DAY);
  await poll(env(), cron(), deps);
  assert.match(said[2].text, /^Wait over: Withdraw 1 ETH/);
  await poll(env(), cron(), deps);
  assert.equal(said.length, 3, 'nothing twice');

  // /stop through the webhook.
  await telegramWebhook(env(), message(ANNA, '/stop'), deps);
  assert.match(said.at(-1)!.text, /^Done\. You get no more alerts here/);
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  await poll(env(), cron(), deps);
  assert.equal(said.length, 4);

  // No secret in the log.
  for (const secret of [TG_TOKEN, TG_KEY, CRON, REDIS_TOKEN, rpc.url]) assert.doesNotMatch(logs.join('\n'), new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('two polls at the same time: one works, the other one sees the lock and stops', async () => {
  await poll(env(), cron(), deps);
  chain.create();
  rpcDelayMs = 20;
  const [a, b] = await Promise.all([poll(env(), cron(), deps), poll(env(), cron(), deps)]);
  const nets = [(a.body as any).networks[0], (b.body as any).networks[0]];
  assert.equal(nets.filter((n) => n.skipped).length, 1, JSON.stringify(nets));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  // The lock is free again.
  rpcDelayMs = 0;
  assert.deepEqual(((await poll(env(), cron(), deps)).body as any).networks.map(net), [{ chainId: 1, ok: true }]);
});

test('a Start while a poll runs waits for the poll, and both work', async () => {
  chain.withCancel();
  chain.create();
  await poll(env(), cron(), deps);
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  rpcDelayMs = 15;
  const [p, w] = await Promise.all([poll(env(), cron(), deps), telegramWebhook(env(), message(ANNA, START), deps)]);
  assert.equal(p.status, 200);
  assert.equal(w.status, 200);
  const answer = said.find((m) => /^You now get the alerts/.test(m.text));
  assert.ok(answer, JSON.stringify(said));
  assert.match(answer.text, /Right now one request waits there/);
});

test('a Start that reads the chain does not hold the network: the poll at the same time runs', async () => {
  chain.withCancel();
  await poll(env(), cron(), deps); // begins at the newest block: the Chronobox is not known
  chain.create();
  rpcDelayMs = 15;
  const start = telegramWebhook(env(), message(ANNA, START), deps);
  await new Promise((r) => setTimeout(r, 40)); // the Start is reading the chain now
  const p = await poll(env(), cron(), deps);
  assert.equal((p.body as any).networks[0].skipped, undefined, JSON.stringify(p.body));
  assert.equal((await start).status, 200);
  rpcDelayMs = 0;
  assert.ok(said.some((m) => /^You now get the alerts/.test(m.text)), JSON.stringify(said));
});

test('two Starts at once for a vault not read yet: neither answers before the first read has ended', async () => {
  chain.withCancel();
  await poll(env(), cron(), deps); // begins at the newest block: the Chronobox is not known
  chain.create();
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  rpcDelayMs = 10;
  await Promise.all([telegramWebhook(env(), message(ANNA, START), deps), telegramWebhook(env(), message(BEN, START), deps)]);
  rpcDelayMs = 0;
  const answers = said.filter((m) => /^You now get the alerts/.test(m.text));
  assert.deepEqual(answers.map((m) => m.chat).sort(), [ANNA, BEN]);
  for (const a of answers) assert.match(a.text, /Right now one request waits there/, a.text);
});

test('a first read that fails is "not known", never "nothing waits"', async () => {
  chain.withCancel();
  await poll(env(), cron(), deps);
  chain.create();
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  chain.answers[`${DELAY}:${SEL.getTxCreatedAt}`] = 'limit'; // the vault is found, its line cannot be read
  await telegramWebhook(env(), message(ANNA, START), deps);
  const answer = said.find((m) => /^You now get the alerts/.test(m.text));
  assert.ok(answer, JSON.stringify(said));
  assert.doesNotMatch(answer.text, /Nothing waits/);
  assert.match(answer.text, /I could not read yet what waits there/);
});

test('Starts again and again: one that follows already reads nothing, and a chat has a limit per hour', async () => {
  chain.withCancel();
  chain.create();
  await poll(env(), cron(), deps);
  await telegramWebhook(env(), message(ANNA, START), deps);
  const before = chain.calls.length;
  for (let i = 0; i < 5; i++) await telegramWebhook(env(), message(ANNA, START), deps);
  assert.equal(chain.calls.length, before, 'a chat that follows the vault already makes no read of the chain');
  // Addresses that are not Chronoboxes, one after the other: each is a check, until the limit.
  said = [];
  for (let i = 0; i < TELEGRAM_STARTS_PER_HOUR + 2; i++) {
    await telegramWebhook(env(), message(BEN, `/start ${telegramStart(1, '0x' + String(i).padStart(40, '0'))}`), deps);
  }
  assert.equal(said.filter((m) => /asked for many Chronoboxes/.test(m.text)).length, 2, 'the two after the limit');
  // Which chats use the bot is sealed: no name of a key in the store says it either.
  const keys = [...redis.data.keys()];
  assert.ok(keys.some((k) => k.includes('telegram-starts:')), JSON.stringify(keys));
  for (const chat of [ANNA, BEN]) assert.ok(!keys.some((k) => k.includes(String(chat))), `chat ${chat} in ${JSON.stringify(keys)}`);
});

test('health: a network whose polls are all skipped is not healthy, however fresh the note of the poll is', async () => {
  const req: Request = { method: 'GET', headers: {}, body: '' };
  await poll(env(), cron(), deps);
  assert.equal((await health(env(), req, deps)).status, 200);
  // Somebody holds the lock of the network. The polls go on, and are skipped.
  redis.data.set('chronobox:1:lock:all', { value: 'somebody-else' });
  const skipped = await poll(env(), cron(), deps);
  assert.equal((skipped.body as any).networks[0].skipped, true);
  assert.equal((await health(env(), req, deps)).status, 200, 'skipped once: the last full poll is a minute old');
  const last = JSON.parse(redis.get('chronobox:last-poll')!);
  const old = new Date(Date.now() - 600_000).toISOString();
  redis.data.set('chronobox:last-poll', { value: JSON.stringify({ ...last, networks: last.networks.map((n: any) => ({ ...n, observedAt: old })) }) });
  await poll(env(), cron(), deps);
  const h = await health(env(), req, deps);
  assert.equal(h.status, 503, 'the skipped poll keeps the old time of the last full poll');
  assert.equal((h.body as any).networks[0].skipped, true);
  redis.data.delete('chronobox:1:lock:all');
  await poll(env(), cron(), deps);
  assert.equal((await health(env(), req, deps)).status, 200);
});

test('a network whose RPC is on another chain is a configuration error, and the other networks still work', async () => {
  const r = await poll(env({ CHAINS: '1,5' }), cron(), deps);
  assert.equal(r.status, 500);
  const nets = (r.body as any).networks;
  assert.deepEqual(net(nets[0]), { chainId: 1, ok: true });
  assert.equal(nets[1].chainId, 5);
  assert.match(nets[1].error, /The RPC of chain 5 is on chain 1/);
});

test('a wrong ALERTS_KEY stops the service with a clear error, without the key', async () => {
  await poll(env(), cron(), deps);
  await telegramWebhook(env(), message(ANNA, START), deps);
  const other = 'another-secret-that-is-also-long-enough-98765';
  const r = await poll(env({ TELEGRAM_KEY: other }), cron(), deps);
  assert.equal(r.status, 500);
  assert.match((r.body as any).message, /ALERTS_KEY does not open/);
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(other));
});

test('health: 503 before the first poll and when the polls stopped, 200 after a good poll', async () => {
  const req: Request = { method: 'GET', headers: {}, body: '' };
  assert.equal((await health(env(), req, deps)).status, 503);
  await poll(env(), cron(), deps);
  const ok = await health(env(), req, deps);
  assert.equal(ok.status, 200);
  assert.deepEqual((ok.body as any).networks, [{ chainId: 1, ok: true, observedSeconds: 0 }]);
  const last = JSON.parse(redis.get('chronobox:last-poll')!);
  redis.data.set('chronobox:last-poll', { value: JSON.stringify({ ...last, at: new Date(Date.now() - 600_000).toISOString() }) });
  assert.equal((await health(env(), req, deps)).status, 503);
  // A network that reads every vault late is not healthy, even when the chain can be read.
  const behind = (overdueSeconds: number) => redis.data.set('chronobox:last-poll', {
    value: JSON.stringify({ ...last, at: new Date().toISOString(), networks: [{ chainId: 1, ok: true, observedAt: new Date().toISOString(), late: 2, overdueSeconds }] }),
  });
  behind(100);
  assert.equal((await health(env(), req, deps)).status, 200);
  behind(600);
  const late = await health(env(), req, deps);
  assert.equal(late.status, 503);
  assert.deepEqual((late.body as any).networks, [{ chainId: 1, ok: true, observedSeconds: 0, late: 2, overdueSeconds: 600 }]);
});

test('Redis locks: a held lock is busy, a lock left behind runs out, only the holder frees it', async () => {
  const store = new RedisStore({ url: redisServer.url, token: REDIS_TOKEN, prefix: 't:', lockTtlMs: 150 });
  let inside = 0;
  const holder = store.lock('x', async () => { inside++; await new Promise((r) => setTimeout(r, 80)); return 'first'; }, { waitMs: 0 });
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(store.lock('x', async () => 'second', { waitMs: 0 }), BusyError);
  assert.equal(await store.lock('x', async () => 'waited', { waitMs: 2000 }), 'waited');
  assert.equal(await holder, 'first');
  // A function that was killed leaves its lock behind. It runs out.
  await store.cmd('SET', 't:lock:y', 'dead-function', 'NX', 'PX', 150);
  assert.equal(await store.lock('y', async () => 'after', { waitMs: 2000 }), 'after');
  // A holder whose lock ran out does not free the lock of the next one.
  await store.cmd('SET', 't:lock:z', 'somebody-else', 'NX', 'PX', 10_000);
  await store.cmd('EVAL', 'ignored', 1, 't:lock:z', 'me');
  assert.equal(redis.get('t:lock:z'), 'somebody-else');
  assert.equal(inside, 1);
  // A Telegram update is claimed one time.
  assert.equal(await store.claim('u:1', 60), true);
  assert.equal(await store.claim('u:1', 60), false);
  // The token is not in an error.
  const wrong = new RedisStore({ url: redisServer.url, token: 'wrong-token', prefix: 't:' });
  await assert.rejects(wrong.get('k'), (e: Error) => !e.message.includes('wrong-token'));
});

test('the email pages: one function, the state in Redis, and the limit per visitor across calls', async () => {
  const e = env({ RESEND_KEY: 're_service_test_key_0123456789', RESEND_API: resend.url, EMAIL_FROM: 'Alerts <alerts@example.org>' });
  const page = (method: string, url: string, fields?: Record<string, string>, ip = '203.0.113.5') =>
    emailPages(e, { method, url, headers: { 'x-forwarded-for': ip }, body: fields ? new URLSearchParams(fields).toString() : '' }, deps);
  await poll(e, cron(), deps);
  chain.create();
  await poll(e, cron(), deps);

  const form = await page('GET', `/api/email?c=1-${SAFE}`);
  assert.equal(form.status, 200);
  assert.equal(typeof form.body, 'string');
  assert.equal(form.headers?.['content-type'], 'text/html; charset=utf-8');
  assert.match(form.body as string, /<h1>Alerts by email<\/h1>/);

  // Each call is a new function: the request and the confirmation meet in Redis.
  await page('POST', '/api/email', { c: `1-${SAFE}`, email: 'anna@example.org' });
  assert.equal(mails.length, 1);
  const link = /https:\/\/alerts\.example\/api\/email\?confirm=([\w-]+)/.exec(mails[0].text)!;
  assert.ok(link, 'the link starts with PUBLIC_URL');
  assert.match((await page('POST', '/api/email', { confirm: link[1] })).body as string, /<h1>Done<\/h1>/);
  const sealed = redis.get('chronobox:email')!;
  assert.doesNotMatch(sealed, /anna|example\.org/);

  // The alerts go out from the poll.
  chain.mine(12n);
  chain.enqueue(OWNER_WALLET, ONE_ETH);
  await poll(e, cron(), deps);
  assert.deepEqual(mails.slice(1).map((m) => [m.to, m.subject]), [['anna@example.org', 'New request: Withdraw 1 ETH']]);

  // The limit per visitor holds across calls, and Redis keeps no IP address.
  let refused = 0;
  for (let i = 0; i < EMAIL_PER_VISITOR_HOUR + 1; i++) {
    if ((await page('POST', '/api/email', { c: `1-${SAFE}`, email: `p${i}@example.org` }, '198.51.100.7')).status === 429) refused++;
  }
  assert.equal(refused, 1, 'the eleventh request of one visitor within the hour');
  assert.doesNotMatch(JSON.stringify([...redis.data.keys()]), /198\.51|203\.0/);
  assert.doesNotMatch(logs.join('\n'), /anna|re_service_test_key/);

  // Without RESEND_KEY there are no pages.
  assert.equal((await emailPages(env(), { method: 'GET', headers: {}, body: '' }, deps)).status, 404);
});

test('the Vercel function answers a page as it is', async () => {
  const fn = vercelFunction(async (_env, req) => ({ status: 200, body: `<p>${req.url}</p>`, headers: { 'content-type': 'text/html; charset=utf-8' } }));
  const server = http.createServer((req, res) => { void fn(req, res); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/email?c=1`);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await res.text(), '<p>/api/email?c=1</p>');
  await new Promise((r) => server.close(r));
});

test('the Vercel function answers JSON', async () => {
  const fn = vercelFunction(async (_env, req) => ({ status: 202, body: { method: req.method, body: req.body, auth: req.headers.authorization } }));
  const server = http.createServer((req, res) => { void fn(req, res); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const res = await fetch(url, { method: 'POST', body: 'hello', headers: { authorization: 'Bearer x' } });
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { method: 'POST', body: 'hello', auth: 'Bearer x' });
  await new Promise((r) => server.close(r));
});

test('the internal RPC of Zodiac gets the service key, and no other RPC does', async () => {
  const { Rpc, Watcher } = await import('../src/index.ts');
  const key = 'the-service-key-of-chronobox-for-the-tests-0123456789';
  // The internal host answers 401 without the key; the fallback is another host and must not see it.
  const seen: { at: string; auth?: string }[] = [];
  let refuse = false;
  const internal = await startServer((req, b, res) => {
    seen.push({ at: 'internal', auth: req.headers.authorization });
    if (refuse || req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401).end('{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(b).id, result: '0x1' }));
  });
  const fallback = await startServer((req, b, res) => {
    seen.push({ at: 'fallback', auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(b).id, result: '0x1' }));
  });
  try {
    const host = new URL(internal.url).host;
    const cfg = parseConfig([], { RPC_URL: `${internal.url}/1,${fallback.url}/1`, CHRONOBOX: SAFE, WEBHOOK_URL: 'https://h/x', RPC_SERVICE_KEY: key, RPC_SERVICE_HOST: host });
    const rpcClient = new Rpc(cfg.rpcUrls, fetch, 5000, { host: cfg.rpcServiceHost, key });
    assert.equal(await rpcClient.call('eth_chainId'), '0x1');
    assert.deepEqual(seen, [{ at: 'internal', auth: `Bearer ${key}` }]);
    // A refused key (or the limit of the service) falls back to the other RPC, which gets no key.
    refuse = true;
    assert.equal(await rpcClient.call('eth_chainId'), '0x1');
    assert.deepEqual(seen.slice(1), [{ at: 'internal', auth: `Bearer ${key}` }, { at: 'fallback', auth: undefined }]);
    // The key never reaches the log of a watcher.
    assert.doesNotMatch(new Watcher(cfg).redact(`oops ${key}`), new RegExp(key));
  } finally {
    await internal.close();
    await fallback.close();
  }
  const base = { CHRONOBOX: SAFE, WEBHOOK_URL: 'https://h/x' };
  // A key without a URL on its host is a mistake: the key would go nowhere.
  assert.throws(() => parseConfig([], { ...base, RPC_URL: 'https://public-rpc.zodiac.eco/1', RPC_SERVICE_KEY: key }), /no RPC_URL is on rpc\.zodiac\.eco/);
  // A short one is not the service key, and the message does not repeat it.
  assert.throws(() => parseConfig([], { ...base, RPC_URL: 'https://rpc.zodiac.eco/1', RPC_SERVICE_KEY: 'too-short' }), (e: Error) => /too short/.test(e.message) && !/too-short/.test(e.message));
  // The service passes it on.
  const sc = serviceConfig(env({ RPC_URL: undefined, RPC_SERVICE_KEY: key }));
  assert.equal(sc.networks[0].cfg.rpcServiceKey, key);
  assert.deepEqual(sc.networks[0].cfg.rpcUrls, ['https://rpc.zodiac.eco/1', 'https://public-rpc.zodiac.eco/1']);
});
