// The search in one request: it must find exactly what the two requests find, and fail only into them.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AllWatcher, MASTER_COPY, MODULE_PROXY_FACTORY, MemoryStore, SEARCH_TIMEOUT_MS, Rpc, TOPIC_DISABLED_MODULE, TOPIC_ENABLED_MODULE, TOPIC_MODULE_PROXY_CREATION, TOPIC_TRANSACTION_ADDED, encAddr, parseConfig } from '../src/index.ts';
import { DAY, DELAY, MockChain, OWNER_WALLET, SAFE, STRANGER, handle, startServer } from './mocks.ts';

const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });
const isOne = (m: any) => m.method === 'eth_getLogs' && Array.isArray(m.params[0].address) && m.params[0].address[0] === MODULE_PROXY_FACTORY;
const REFUSED = { error: { code: -32005, message: 'query returned more than 10000 results' } };
const other = (i: number) => '0x' + (0xabc000 + i).toString(16).padStart(40, '0');

async function world(change: (m: any, real: () => any) => any = (_m, real) => real(), env: Record<string, string> = {}, seed?: object) {
  const chain = new MockChain();
  chain.withCancel();
  const sent: any[] = [], logs: string[] = [];
  let asked: any[] = [];
  const srv = await startServer(async (q, body, res) => {
    const m = JSON.parse(body);
    if (q.url === '/hook') { sent.push(m); res.end('ok'); return; }
    if (m.method === 'eth_getLogs') asked.push(m);
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(await change(m, () => handle(chain, m.method, m.params ?? []))) }));
  });
  open.push(srv.close);
  const store = new MemoryStore();
  if (seed) await store.set('all', JSON.stringify(seed));
  const w = new AllWatcher(parseConfig(['--all'], { RPC_URL: srv.url, WEBHOOK_URL: `${srv.url}/hook`, HEARTBEAT_HOURS: '0', ...env }), { log: (m) => logs.push(m), store, clock: () => 1_000_000 });
  const poll = async () => { asked = []; const ok = await w.poll(); return ok; };
  return { chain, w, sent, logs, poll, asked: () => asked, scan: () => w.calls.scan.eth_getLogs ?? 0 };
}

/** Every kind of log that the search knows, and noise, one step for each poll. */
async function story(change?: (m: any, real: () => any) => any) {
  const t = await world(change);
  const state: any[] = [];
  let n = 0;
  const poll = async () => { assert.equal(await t.poll(), true); const { lookedAt: _l, ...v } = (t.w.state.vaults[SAFE] ?? {}) as any; state.push(structuredClone([t.w.state.queue, t.w.state.born, t.w.state.seen?.length, t.w.state.ends, t.w.state.lastBlock, v, t.w.calls.read])); };
  await poll(); t.chain.create(); await poll();
  for (const step of [
    () => t.chain.enqueue(OWNER_WALLET, 10n ** 18n), () => t.chain.otherCreated.push({ delay: other(n++), block: t.chain.head }),
    () => { t.chain.enqueue(STRANGER, 5n); t.chain.otherCreated.push({ delay: other(n++), block: t.chain.head }); }, () => t.chain.cancel(2), () => t.chain.mine(60n),
    () => t.chain.emit(DELAY, TOPIC_ENABLED_MODULE), () => t.chain.emit(DELAY, TOPIC_DISABLED_MODULE), () => t.chain.emit(DELAY, '0x' + '11'.repeat(32)),
    () => t.chain.emit(MODULE_PROXY_FACTORY, '0x' + '12'.repeat(32)), () => t.chain.modules(5), () => t.chain.emit(STRANGER, TOPIC_TRANSACTION_ADDED),
    () => t.chain.emit(DELAY, TOPIC_MODULE_PROXY_CREATION), () => t.chain.enqueue(OWNER_WALLET, 7n), () => { t.chain.mine(2n * DAY); }, () => t.chain.execute(),
  ]) { t.chain.mine(60n); step(); await poll(); }
  return { state, sent: t.sent.map((m) => [m.event, m.nonce, m.title, m.message]) };
}

test('the search in one request finds exactly what the two requests find, with the same state in each poll', async () => {
  const two = await story((m, real) => (isOne(m) ? REFUSED : real()));
  const one = await story();
  assert.ok(two.sent.length >= 7, String(two.sent.length));
  assert.deepEqual(one.sent, two.sent);
  assert.deepEqual(one.state, two.state);
});

test('it is one request, for exactly the factory and the Delays, and nothing that somebody else chose', async () => {
  const t = await world();
  await t.poll();
  assert.equal(t.scan(), 0, 'the first poll starts at the head');
  t.chain.create();
  await t.poll();
  assert.equal(t.scan(), 1, 'no Delay is known yet: the factory alone, with its filter');
  assert.deepEqual(t.asked()[0].params[0].topics, [TOPIC_MODULE_PROXY_CREATION, null, '0x' + encAddr(MASTER_COPY.delay)]);
  t.chain.mine(60n);
  await t.poll();
  assert.equal(t.scan(), 1);
  const f = t.asked().find(isOne).params[0];
  assert.deepEqual(f.topics, [[TOPIC_TRANSACTION_ADDED, TOPIC_ENABLED_MODULE, TOPIC_DISABLED_MODULE, TOPIC_MODULE_PROXY_CREATION]]);
  assert.equal(f.address.length, 3);
  assert.deepEqual([f.address[0], f.address[1]], [MODULE_PROXY_FACTORY, DELAY]);
  assert.ok(Number(f.fromBlock) < t.w.state.lastBlock! - 5, 'with the overlap');
});

for (const [what, answer] of [['refuses it', REFUSED], ['reverts', { error: { code: 3, message: 'execution reverted' } }], ['answers no list', { result: {} }], ['answers nothing', { result: null }],
  ['answers text', { result: '0x' }], ['answers no logs', { result: [null] }], ['answers logs without topics', { result: [{ address: DELAY, blockNumber: '0x1' }] }]] as const) {
  test(`when the RPC ${what}, the search is done in two, finds everything, and the next poll tries again`, async () => {
    let bad = false;
    const t = await world((m, real) => (bad && isOne(m) ? answer : real()));
    await t.poll(); t.chain.create(); await t.poll();
    bad = true;
    t.chain.mine(60n);
    t.chain.enqueue(OWNER_WALLET, 10n ** 18n);
    t.chain.otherCreated.push({ delay: other(1), block: t.chain.head });
    assert.equal(await t.poll(), true);
    assert.equal(t.sent.at(-1).event, 'queued');
    assert.equal(t.w.state.lastBlock, t.chain.head);
    assert.equal(t.scan(), 3, 'one more request than before');
    assert.ok(t.logs.some((l) => /in one request failed/.test(l)));
    bad = false;
    t.chain.mine(60n);
    await t.poll();
    assert.equal(t.scan(), 1);
  });
}

test('a flood from the factory that the RPC refuses costs neither the requests nor the search', async () => {
  // Refuses whatever has more than 50 logs, as an RPC with a limit. The filter for Delays has none of these.
  const t = await world((m, real) => { const r = real(); return m.method === 'eth_getLogs' && r.result?.length > 50 ? REFUSED : r; });
  await t.poll(); t.chain.create(); await t.poll();
  t.chain.modules(60);
  t.chain.enqueue(OWNER_WALLET, 1n);
  assert.equal(await t.poll(), true);
  assert.equal(t.sent.at(-1).event, 'queued');
  assert.equal(t.w.state.lastBlock, t.chain.head);
});

test('other modules of the factory are not remembered, so they cannot end the overlap', async () => {
  const t = await world();
  await t.poll(); t.chain.create(); await t.poll();
  t.chain.modules(3000);
  const ends = t.w.state.ends!.length;
  await t.poll();
  assert.equal(t.scan(), 1);
  assert.equal(t.w.state.seen!.length, 1, 'only the Delay of the Chronobox');
  assert.equal(t.w.state.ends!.length, ends + 1);
  assert.deepEqual(t.w.state.queue, []);
});

test('what an RPC adds that was not asked for is left out', async () => {
  const log = (address: string, topics: string[]) => ({ address, topics, data: '0x', blockNumber: '0x3ff', blockHash: '0x1', logIndex: '0x' + (++i).toString(16) });
  let i = 0, on = false;
  const kind = '0x' + encAddr(MASTER_COPY.delay);
  const t = await world((m, real) => (on && isOne(m) ? { result: [
    log(STRANGER, [TOPIC_TRANSACTION_ADDED]), log(STRANGER, [TOPIC_MODULE_PROXY_CREATION, '0x' + encAddr(other(1)), kind]), log(DELAY, ['0x' + '11'.repeat(32)]), log(DELAY, []),
    log(MODULE_PROXY_FACTORY, [TOPIC_TRANSACTION_ADDED, '0x' + encAddr(other(2)), kind]), log(MODULE_PROXY_FACTORY, [TOPIC_MODULE_PROXY_CREATION, '0x' + encAddr(other(3)), '0x' + encAddr(MASTER_COPY.roles)]),
    log(MODULE_PROXY_FACTORY, [TOPIC_MODULE_PROXY_CREATION]),
  ] } : real()));
  await t.poll(); t.chain.create(); await t.poll();
  const seen = t.w.state.seen!.length;
  on = true;
  t.chain.mine(60n);
  await t.poll();
  assert.equal(t.scan(), 1);
  assert.equal(t.w.calls.read, 0);
  assert.equal(t.w.calls.scan.eth_getCode ?? 0, 0, 'no Delay is checked');
  assert.equal(t.w.state.seen!.length, seen);
});

test('an RPC that writes addresses and topics in upper case: both kinds of logs are found', async () => {
  const mixed = (a: string) => '0x' + a.slice(2).toUpperCase();
  const t = await world((m, real) => { const r = real(); return isOne(m) ? { result: r.result.map((l: any) => ({ ...l, address: mixed(l.address), topics: l.topics.map(mixed) })) } : r; });
  await t.poll(); t.chain.create(); await t.poll();
  t.chain.mine(60n);
  t.chain.enqueue(OWNER_WALLET, 1n);
  t.chain.otherCreated.push({ delay: other(1), block: t.chain.head });
  await t.poll();
  assert.equal(t.sent.at(-1).event, 'queued');
  assert.equal(t.w.calls.scan.eth_getCode, 1, 'the new Delay is checked');
});

test('many Chronoboxes: every Delay is asked for, one time, and a request has 100 addresses at most', async () => {
  for (const [vaults, requests] of [[1, 1], [49, 1], [50, 2], [99, 2], [100, 3]] as const) {
    for (const refuse of [false, true]) {
      const head = new MockChain().head;
      const t = await world((m, real) => (refuse && isOne(m) ? REFUSED : real()), {},
        { version: 1, chainId: 1, lastBlock: head - 5, vaults: Object.fromEntries(Array.from({ length: vaults }, (_, i) => [other(i), { delay: other(5000 + i), active: false }])) });
      await t.poll();
      const used = t.asked().filter((m) => !(refuse && isOne(m)));
      const all = used.flatMap((m) => [m.params[0].address].flat());
      assert.equal(new Set(all).size, all.length, 'none twice');
      assert.equal(all.length, vaults * 2 + 1);
      assert.ok(all.includes(other(5000 + vaults - 1)) && all.includes(MODULE_PROXY_FACTORY));
      assert.ok(t.asked().every((m) => [m.params[0].address].flat().length <= 100));
      if (!refuse) assert.equal(used.length, requests, `${vaults} vaults`);
    }
  }
});

test('more blocks than one request takes are searched in two, in pieces', async () => {
  const t = await world(undefined, { LOG_CHUNK: '10' });
  await t.poll(); t.chain.create(); await t.poll();
  t.chain.mine(360n);
  t.chain.enqueue(OWNER_WALLET, 1n);
  await t.poll();
  assert.ok(!t.asked().some(isOne));
  assert.ok(t.asked().every((m) => Number(m.params[0].toBlock) - Number(m.params[0].fromBlock) < 10));
  assert.equal(t.sent.at(-1).event, 'queued');
});

test('it gets less time than the search in two', async () => {
  const real = Rpc.prototype.call;
  const times: (number | undefined)[] = [];
  const t = await world();
  await t.poll(); t.chain.create(); await t.poll();
  t.chain.mine(60n);
  Rpc.prototype.call = function (this: Rpc, m: string, p: any[] = [], ms?: number) { if (m === 'eth_getLogs' && isOne({ method: m, params: p })) times.push(ms); return real.call(this, m, p, ms); };
  try { await t.poll(); } finally { Rpc.prototype.call = real; }
  assert.deepEqual(times, [SEARCH_TIMEOUT_MS]);
  assert.equal(SEARCH_TIMEOUT_MS, 5_000);
});
