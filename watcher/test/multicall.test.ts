// The view calls of a read in one request: it must see exactly what it sees when each call is a request of its own.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AllWatcher, BATCH_TIMEOUT_MS, Batcher, MAX_BATCH, MULTICALL3, MemoryStore, RevertError, SEL, decodeAggregate3, encodeAggregate3, encAddr, parseConfig, predictRecoveryDelay } from '../src/index.ts';
import { DAY, DELAY, MockChain, OWNER_WALLET, ROLES, SAFE, STRANGER, encAddrArray, handle, startServer, u } from './mocks.ts';

const A = '0x' + 'a1'.repeat(20);
const answer = (parts: [number, string][]) => {
  const p = parts.map(([ok, d]) => u(ok) + u(64) + u(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'));
  let at = p.length * 32;
  return '0x' + u(32) + u(p.length) + p.map((x) => { const o = u(at); at += x.length / 2; return o; }).join('') + p.join('');
};
type Ask = { to: string; data: string; tag: string; timeout?: number };
/** A Batcher on an RPC of a test: `batch` answers the requests to Multicall3, `one` the calls of their own. */
function on(batch: (n: number) => unknown, one: (a: Ask) => string = (a) => '0x' + a.data.slice(2).padStart(64, '0')) {
  const asked: Ask[] = [];
  const rpc = { call: async (_m: string, [c, tag]: any[], timeout?: number) => {
    const a = { ...c, tag, timeout };
    asked.push(a);
    return c.to === MULTICALL3 ? batch(Number(BigInt('0x' + c.data.slice(74, 138)))) : one(a);
  } };
  const b = new Batcher(rpc as any, () => {});
  return { b, asked, batches: () => asked.filter((a) => a.to === MULTICALL3).length, singles: () => asked.filter((a) => a.to !== MULTICALL3).length };
}

test('aggregate3: encoded as the ABI says, and decoded only when it is exactly that', () => {
  assert.equal(encodeAggregate3([{ to: A, data: '0x12345678' }]),
    '0x82ad56cb' + u(32) + u(1) + u(32) + encAddr(A) + u(1) + u(96) + u(4) + '12345678'.padEnd(64, '0'));
  const good = answer([[1, u(7)], [0, ''], [1, 'abcd']]);
  assert.deepEqual(decodeAggregate3(good, 3), ['0x' + u(7), null, '0xabcd']);
  assert.deepEqual(decodeAggregate3(answer([[1, '']]), 1), ['0x'], 'a call to an address without code succeeds with nothing, as alone');
  for (const n of [0, 2, 4]) assert.throws(() => decodeAggregate3(good, n));
  for (let cut = 2; cut < good.length; cut += 64) assert.throws(() => decodeAggregate3(good.slice(0, cut), 3), `cut at ${cut}`);
  for (const bad of [null, undefined, {}, '', '0x', '0x00', good.slice(2), answer([[2, u(1)]]) , '0x' + u(32) + u(1) + u(2n ** 255n)]) assert.throws(() => decodeAggregate3(bad, 1));
});

test('calls at the same time are one request, at their block; one alone and later ones are their own', async () => {
  const t = on((n) => answer(Array.from({ length: n }, (_, i) => [1, u(i)])));
  const r = await Promise.all([t.b.call(A, '0x01', '0x10'), t.b.call(A, '0x02', '0x10'), t.b.call(A, '0x03', '0x11'), t.b.call(A, '0x04', '0x11')]);
  assert.deepEqual(r, [u(0), u(1), u(0), u(1)].map((x) => '0x' + x));
  assert.deepEqual(t.asked.map((a) => [a.to, a.tag, a.timeout]), [[MULTICALL3, '0x10', BATCH_TIMEOUT_MS], [MULTICALL3, '0x11', BATCH_TIMEOUT_MS]], 'two blocks are never mixed');
  await t.b.call(A, '0x05', '0x10');
  assert.deepEqual([t.batches(), t.singles()], [2, 1]);
  assert.equal(t.b.failed, false);
  const many = on((n) => answer(Array.from({ length: n }, () => [1, u(1)])));
  await Promise.all(Array.from({ length: MAX_BATCH * 2 + 1 }, () => many.b.call(A, '0x01', '0x1')));
  assert.deepEqual([many.batches(), many.singles()], [2, 1]);
  assert.equal(MAX_BATCH, 30);
});

test('a call that fails in a request is asked alone: its answer, its revert or its error is that of the call alone', async () => {
  for (const [what, alone, failed] of [['answers', () => '0x' + u(9), true], ['reverts', () => { throw new RevertError('execution reverted'); }, false], ['network', () => { throw new Error('header not found'); }, false]] as const) {
    const t = on(() => answer([[1, u(1)], [0, ''], [1, u(3)]]), alone as any);
    const r = await Promise.allSettled(['0x01', '0x02', '0x03'].map((d) => t.b.call(A, d, '0x1')));
    assert.deepEqual([(r[0] as any).value, (r[2] as any).value], ['0x' + u(1), '0x' + u(3)], 'the others keep their answers');
    assert.equal(t.singles(), 1);
    if (what === 'answers') assert.equal((r[1] as any).value, '0x' + u(9));
    else assert.equal((r[1] as any).reason instanceof RevertError, what === 'reverts');
    assert.equal(t.b.failed, failed, what);
  }
});

test('a request that fails as a whole is never a revert: each call is asked alone, and no more are put together', async () => {
  const bad: [string, () => unknown][] = [['reverts', () => { throw new RevertError('out of gas'); }], ['times out', () => { throw new Error('timeout'); }], ['no code', () => '0x'],
    ['too few', () => answer([[1, u(1)]])], ['garbage', () => '0x' + 'ff'.repeat(96)], ['no text', () => null]];
  for (const [what, batch] of bad) {
    const t = on(batch);
    const r = await Promise.all([t.b.call(A, '0x01', '0x1'), t.b.call(A, '0x02', '0x1')]);
    assert.deepEqual(r, ['0x' + u(1), '0x' + u(2)], what);
    assert.equal(t.b.failed, true);
    await Promise.all([t.b.call(A, '0x03', '0x1'), t.b.call(A, '0x04', '0x1')]);
    assert.deepEqual([t.batches(), t.singles()], [1, 4], what);
  }
  // When the calls alone fail too, it is the network: nothing is held against batches.
  const down = on(() => { throw new Error('down'); }, () => { throw new Error('down'); });
  await assert.rejects(Promise.all([down.b.call(A, '0x01', '0x1'), down.b.call(A, '0x02', '0x1')]), /down/);
  assert.equal(down.b.failed, false);
});

test('what is not surely an address and whole bytes is never put into a request with others', async () => {
  const t = on((n) => answer(Array.from({ length: n }, () => [1, u(1)])), () => '0x');
  await Promise.all([t.b.call('0x', '0x01', '0x1'), t.b.call(A + '00', '0x01', '0x1'), t.b.call(A, '0x0', '0x1'), t.b.call(A, 'zz', '0x1'), t.b.call(A, '0x01', '0x1'), t.b.call(A, '0x02', '0x1')]);
  assert.deepEqual([t.batches(), t.singles()], [1, 4], 'and it does not spoil the request of the others');
});

const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });

/** --all on the stand-in chain. `change` may answer a request in its place. */
async function world(chain: MockChain, change: (m: any, real: () => any) => any = (_m, real) => real(), env: Record<string, string> = {}) {
  const sent: any[] = [];
  const asked: any[] = [];
  let now = 1_000_000;
  const srv = await startServer(async (q, body, res) => {
    const m = JSON.parse(body);
    if (q.url === '/hook') { sent.push(m); res.end('ok'); return; }
    asked.push(m);
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(await change(m, () => handle(chain, m.method, m.params ?? []))) }));
  });
  open.push(srv.close);
  const w = new AllWatcher(parseConfig(['--all'], { RPC_URL: srv.url, WEBHOOK_URL: `${srv.url}/hook`, HEARTBEAT_HOURS: '0', ...env }), { log: () => {}, store: new MemoryStore(), clock: () => now });
  const toMulticall = () => asked.filter((m) => m.method === 'eth_call' && m.params[0].to === MULTICALL3);
  return { w, sent, asked, toMulticall, tick: (ms: number) => { now += ms; } };
}

/** A vault in which something happens, one step per poll, and everything it says. */
async function story(change?: (m: any, real: () => any) => any) {
  const chain = new MockChain();
  chain.withCancel();
  const t = await world(chain, change);
  const state: any[] = [];
  const poll = async () => { assert.equal(await t.w.poll(), true); state.push(structuredClone(t.w.state.vaults[SAFE] && { ...t.w.state.vaults[SAFE], singleUntil: undefined })); };
  await poll(); chain.create(); await poll();
  for (const step of [
    () => chain.enqueue(OWNER_WALLET, 10n ** 18n), () => chain.enqueue(STRANGER, 5n), () => chain.mine(2n * DAY), () => chain.execute(), () => chain.cancel(2),
    () => { chain.rolesModules = [OWNER_WALLET, STRANGER]; chain.enqueue(OWNER_WALLET, 1n); }, () => { chain.safeModules = [DELAY, ROLES, STRANGER]; },
    () => { chain.delayModules = [STRANGER]; }, () => chain.enqueue(DELAY, 0n, '0xebb2b4a2' + u(3n * DAY)), () => { chain.mine(3n * DAY); chain.execute(); chain.execute(); },
    () => { chain.safeModules = [DELAY]; chain.enqueue(OWNER_WALLET, 2n); }, () => chain.mine(60n),
  ]) { chain.mine(60n); step(); await poll(); }
  return { sent: t.sent.map((m) => [m.event, m.nonce, m.title, m.message]), state, batches: t.toMulticall().length, calls: t.asked.filter((m) => m.method === 'eth_call').length, inner: chain.inner };
}

test('the alerts and the state are the same with batches, without Multicall3, and when every call fails in a batch', async () => {
  const isBatch = (m: any) => m.method === 'eth_call' && m.params[0].to === MULTICALL3;
  const plain = await story((m, real) => (isBatch(m) ? { result: '0x' } : real()));
  const batched = await story();
  const failing = await story((m, real) => (isBatch(m) ? { result: answer(Array.from({ length: Number(BigInt('0x' + m.params[0].data.slice(74, 138))) }, () => [0, ''])) } : real()));
  assert.ok(plain.sent.length > 12, String(plain.sent.length));
  for (const x of [batched, failing]) { assert.deepEqual(x.sent, plain.sent); assert.deepEqual(x.state, plain.state); }
  if (!process.env.MOCK_NO_MULTICALL) {
    assert.ok(batched.batches > 10);
    assert.ok(batched.calls * 2 < plain.calls, `${batched.calls} of ${plain.calls}`);
  }
});

test('a vault whose batch fails by its gas keeps its modules, and is read without batches for an hour', { skip: Boolean(process.env.MOCK_NO_MULTICALL) }, async () => {
  const chain = new MockChain();
  chain.withCancel();
  let starve = false;
  const t = await world(chain, (m, real) => {
    const r = real();
    // The call that asks for the modules gets no gas in a batch. Alone it answers.
    if (!starve || m.method !== 'eth_call' || m.params[0].to !== MULTICALL3) return r;
    const n = decodeAggregate3(r.result, Number(BigInt('0x' + m.params[0].data.slice(74, 138))));
    return { result: answer(n.map((x, i) => (i === n.length - 1 ? [0, ''] : [1, x!.slice(2)]))) };
  });
  await t.w.poll(); chain.create(); await t.w.poll();
  chain.enqueue(OWNER_WALLET, 5n);
  await t.w.poll();
  const before = t.sent.length;
  starve = true;
  await t.w.poll();
  assert.equal(t.sent.length, before, 'no alert: nothing changed');
  const batches = t.toMulticall().length;
  for (let i = 0; i < 3; i++) { t.tick(60_000); await t.w.poll(); }
  assert.equal(t.toMulticall().length, batches, 'left out');
  starve = false;
  t.tick(3_600_000);
  await t.w.poll();
  assert.ok(t.toMulticall().length > batches, 'tried again after an hour');
  assert.equal(t.sent.length, before);
});

test('a request never mixes vaults, and the checks of new Delays, whose Safe anybody chose, are not in one', { skip: Boolean(process.env.MOCK_NO_MULTICALL) }, async () => {
  const chain = new MockChain();
  chain.withCancel();
  const D2 = '0x' + 'f1'.repeat(20), S2 = '0x' + 'f2'.repeat(20);
  chain.codes[D2] = chain.codes[DELAY];
  for (const sel of [SEL.owner, SEL.avatar, SEL.target]) chain.answers[`${D2}:${sel}`] = encAddr(S2);
  for (const sel of [SEL.txCooldown, SEL.txExpiration, SEL.txNonce]) chain.answers[`${D2}:${sel}`] = u(0);
  chain.answers[`${D2}:${SEL.queueNonce}`] = u(1);
  chain.answers[`${D2}:${SEL.getTxCreatedAt}`] = u(5);
  chain.answers[`${D2}:${SEL.getModulesPaginated}`] = encAddrArray([OWNER_WALLET], '0x0000000000000000000000000000000000000001').slice(2);
  chain.answers[`${S2}:${SEL.getOwners}`] = u(32) + u(1) + encAddr('0x000000000000000000000000000000000000dead');
  chain.answers[`${S2}:${SEL.getModulesPaginated}`] = encAddrArray([D2], '0x0000000000000000000000000000000000000001').slice(2);
  const t = await world(chain);
  await t.w.poll();
  chain.create();
  chain.otherCreated.push({ delay: D2, block: chain.head });
  await t.w.poll();
  chain.enqueue(OWNER_WALLET, 1n);
  await t.w.poll();
  assert.deepEqual(Object.keys(t.w.state.vaults).sort(), [SAFE, S2].sort());
  const own = [[SAFE, DELAY, ROLES, predictRecoveryDelay(SAFE)], [S2, D2, predictRecoveryDelay(S2)]];
  assert.ok(t.toMulticall().length > 3);
  for (const m of t.toMulticall()) {
    const d = m.params[0].data.slice(10);
    const n = Number(BigInt('0x' + d.slice(64, 128)));
    const tos = Array.from({ length: n }, (_, i) => { const at = 64 + Number(BigInt('0x' + d.slice(128 + i * 64, 192 + i * 64))); return '0x' + d.slice(at * 2 + 24, at * 2 + 64); });
    assert.ok(own.some((o) => tos.every((a) => o.includes(a))), tos.join());
    assert.ok(/^0x[0-9a-f]+$/.test(m.params[1]), 'at a block, never at latest');
  }
  assert.ok(t.asked.some((m) => m.method === 'eth_call' && m.params[0].to === S2 && m.params[0].data.startsWith(SEL.getOwners)), 'the check asks the Safe alone');
});

test('on a network where the code at that address was not checked, each call is a request of its own', async () => {
  const chain = new MockChain();
  chain.chainId = 137;
  const t = await world(chain);
  await t.w.poll(); chain.create(); await t.w.poll();
  assert.ok(t.w.state.vaults[SAFE]);
  assert.equal(t.toMulticall().length, 0);
});
