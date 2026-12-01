// Stand-ins for the outside world: a chain that answers JSON-RPC, and a tiny HTTP server.
import * as http from 'node:http';
import {
  BURN_ADDRESS, MASTER_COPY, MODULE_PROXY_FACTORY, SEL, SENTINEL, TOPIC_MODULE_FAILURE, TOPIC_MODULE_PROXY_CREATION, TOPIC_MODULE_SUCCESS, TOPIC_SAFE_MODULE_TRANSACTION,
  TOPIC_TRANSACTION_ADDED, TOPIC_TX_NONCE_SET, encAddr, encUint, proxyCode, MULTICALL3,
} from '../src/index.ts';

// ---------------------------------------------------------------------------
// Mock chain

export const SAFE = '0x' + '5a'.repeat(20);
export const DELAY = '0x' + 'de'.repeat(20);
export const OWNER_WALLET = '0x' + '0e'.repeat(20);
export const STRANGER = '0x' + 'ba'.repeat(20);
export const TOKEN = '0x' + '70'.repeat(20);
export const ROLES = '0x' + '7e'.repeat(20);
export const GUARDIAN = '0x' + '6a'.repeat(20);
export const OTHER_PROXY = '0x' + 'c0'.repeat(20);
export const T0 = 1_800_000_000n;
export const DAY = 86400n;

export type QItem = { createdAt: bigint; to: string; value: bigint; data: string; operation: number; block: number };

export class MockChain {
  chainId = 1;
  head = 1000;
  cooldown = 2n * DAY;
  expiration = 7n * DAY;
  txNonce = 0;
  queue: QItem[] = [];
  delayModules = [OWNER_WALLET];
  safeModules = [DELAY];
  rolesModules = [OWNER_WALLET, GUARDIAN];
  rolesOwner = BURN_ADDRESS;
  safeOwners = [BURN_ADDRESS];
  created: number | null = null; // block of the ModuleProxyCreation log of the Delay
  /** More Delays that the factory made: not of a Chronobox. */
  otherCreated: { delay: string; block: number }[] = [];
  /** The addresses of each eth_getLogs request. */
  logQueries: string[][] = [];
  /** The blocks of each log query, [from, to]. */
  logRanges: [number, number][] = [];
  /**
   * Fixed answers of eth_call, by "<to>:<selector>": hex without 0x, or "revert". For contracts that answer anything.
   * "limit": the node gives up on the call (out of gas, or its own time limit), as for a contract made to burn gas.
   * "outage": the network goes down at this call, and stays down until `down` is set back.
   */
  answers: Record<string, string> = {};
  /** The gas that each eth_call asked for, by "<to>:<selector>". */
  gasAsked: Record<string, string | undefined> = {};
  /** eth_getCode fails for these, as an RPC that cannot answer. */
  codeErrors = new Set<string>();
  create() { this.mine(12n); this.created = this.head; this.mine(12n); }
  codes: Record<string, string> = {
    [DELAY]: proxyCode(MASTER_COPY.delay),
    [ROLES]: proxyCode(MASTER_COPY.roles),
    [OTHER_PROXY]: proxyCode('0x' + '11'.repeat(20)),
  };
  nonceSets: { block: number; nonce: number }[] = []; // cancels
  // The Delay 1.0.1 of a Chronobox has no TxNonceSet event: a cancel shows only as a module call in the Safe.
  delayHasNonceEvent = false;
  nonceHistory: { block: number; nonce: number }[] = []; // txNonce from that block on
  noArchive = false; // eth_call at an old block fails
  maxLogRange = 100000;
  down = false;
  calls: string[] = [];
  /** The calls inside the Multicall3 requests. */
  inner: { to: string; data: string }[] = [];
  ts(n: number) { return T0 + 12n * BigInt(n); }
  now() { return this.ts(this.head); }
  mine(seconds: bigint) { this.head += Number(seconds / 12n) + 1; }
  enqueue(to: string, value: bigint, data = '0x', operation = 0) {
    this.queue.push({ createdAt: this.now(), to, value, data, operation, block: this.head });
    this.mine(12n);
    return this.queue.length - 1;
  }
  withCancel(order: 'delay-first' | 'roles-first' = 'delay-first') {
    this.safeModules = order === 'delay-first' ? [DELAY, ROLES] : [ROLES, DELAY];
  }
  /** What really happened to each request that left the queue. The truth that the watcher must not contradict. */
  outcomes: Record<number, 'executed' | 'expired' | 'cancelled'> = {};
  /** Logs of any contract: a setting that changed, a module that is no Delay. */
  extraLogs: { address: string; block: number; topics: string[]; data: string }[] = [];
  /** A contract logs an event, in a new block. */
  emit(address: string, topic: string) {
    this.mine(12n);
    this.extraLogs.push({ address, block: this.head, topics: [topic, '0x' + u(1)], data: '0x' });
  }
  /** The factory makes `n` modules that are no Delay, in one new block. */
  modules(n: number) {
    this.mine(12n);
    for (let i = 0; i < n; i++) this.extraLogs.push({ address: MODULE_PROXY_FACTORY, block: this.head, topics: [TOPIC_MODULE_PROXY_CREATION, '0x' + u(0xfff000 + i), '0x' + encAddr(MASTER_COPY.roles)], data: '0x' });
  }
  /** Every log of the chain, in its order, with its place in its block. */
  logs(): { address: string; block: number; index: number; topics: string[]; data: string }[] {
    const all: { address: string; block: number; topics: string[]; data: string }[] = [];
    for (const c of [...(this.created === null ? [] : [{ delay: DELAY, block: this.created }]), ...this.otherCreated]) {
      all.push({ address: MODULE_PROXY_FACTORY, block: c.block, topics: [TOPIC_MODULE_PROXY_CREATION, '0x' + encAddr(c.delay), '0x' + encAddr(MASTER_COPY.delay)], data: '0x' });
    }
    if (this.delayHasNonceEvent) for (const l of this.nonceSets) all.push({ address: DELAY, block: l.block, topics: [TOPIC_TX_NONCE_SET], data: '0x' + u(l.nonce) });
    this.queue.forEach((q, n) => all.push({ address: DELAY, block: q.block, topics: [TOPIC_TRANSACTION_ADDED, '0x' + u(n), '0x' + 'ab'.repeat(32)], data: encAdded(q) }));
    for (const l of this.safeLogs) all.push({ address: SAFE, ...l });
    all.push(...this.extraLogs);
    const next = new Map<number, number>();
    return all.map((l, i) => ({ l, i })).sort((a, b) => a.l.block - b.l.block || a.i - b.i).map(({ l }) => {
      const index = next.get(l.block) ?? 0;
      next.set(l.block, index + 1);
      return { ...l, index };
    });
  }
  /** What the Safe (a SafeL2 1.4.1) logs: each call of a module, and its result right after it. In chain order. */
  safeLogs: { block: number; topics: string[]; data: string }[] = [];
  private moduleCall(module: string, to: string, value: bigint, data: string, operation: number, success: boolean) {
    const d = data.slice(2);
    this.safeLogs.push({
      block: this.head, topics: [TOPIC_SAFE_MODULE_TRANSACTION],
      data: '0x' + encAddr(module) + encAddr(to) + u(value) + u(160) + u(operation) + u(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'),
    });
    this.safeLogs.push({ block: this.head, topics: [success ? TOPIC_MODULE_SUCCESS : TOPIC_MODULE_FAILURE, '0x' + encAddr(module)], data: '0x' });
  }
  // Each of these is a transaction in a new block, or in the block of the one before (`sameBlock`).
  private setNonce(n: number, sameBlock: boolean) {
    if (!sameBlock) this.mine(12n);
    this.txNonce = n;
    this.nonceHistory.push({ block: this.head, nonce: n });
  }
  /** executeNextTx: the Delay calls the Safe with the request at the head of the queue. */
  execute(sameBlock = false) {
    const q = this.queue[this.txNonce];
    this.outcomes[this.txNonce] = 'executed';
    this.setNonce(this.txNonce + 1, sameBlock);
    this.moduleCall(DELAY, q.to, q.value, q.data, q.operation, true);
    // A request on the Delay itself changes its timing, or removes the requests after it.
    const d = q.data.toLowerCase();
    if (q.to === DELAY && d.length === 74 && d.startsWith('0xebb2b4a2')) this.cooldown = BigInt('0x' + d.slice(10));
    if (q.to === DELAY && d.length === 74 && d.startsWith('0x9b56d5be')) this.expiration = BigInt('0x' + d.slice(10));
    if (q.to === DELAY && d.length === 74 && d.startsWith('0x46ba2307')) {
      const n = Number(BigInt('0x' + d.slice(10)));
      for (let i = this.txNonce; i < n; i++) this.outcomes[i] = 'cancelled';
      this.txNonce = n;
    }
  }
  /** skipExpired: no log at all. */
  skipExpired(count = 1) {
    for (let i = 0; i < count; i++) this.outcomes[this.txNonce + i] = 'expired';
    this.setNonce(this.txNonce + count, false);
  }
  /** setTxNonce(n) through the Roles modifier. With an event TxNonceSet(n) on a Delay that has it. */
  cancel(n: number, sameBlock = false) {
    for (let i = this.txNonce; i < n; i++) this.outcomes[i] = 'cancelled';
    this.setNonce(n, sameBlock);
    // Another call of the cancel contract first, which is no cancel.
    this.moduleCall(ROLES, OWNER_WALLET, 0n, '0x', 0, true);
    this.moduleCall(ROLES, DELAY, 0n, '0x46ba2307' + u(n), 0, true);
    this.nonceSets.push({ block: this.head, nonce: n });
  }
  /** A cancel that failed inside a call that did not revert: logged, and nothing changed. */
  failedCancel(n: number) {
    this.mine(12n);
    this.moduleCall(ROLES, DELAY, 0n, '0x46ba2307' + u(n), 0, false);
  }
  txNonceAt(block: number) {
    if (block >= this.head) return this.txNonce;
    let v = 0;
    for (const h of this.nonceHistory) if (h.block <= block) v = h.nonce;
    return v;
  }
}

export const u = (n: number | bigint) => encUint(n);
export function encAddrArray(arr: string[], next: string) {
  return '0x' + u(64) + encAddr(next) + u(arr.length) + arr.map(encAddr).join('');
}
function encString(s: string) {
  const hex = Buffer.from(s, 'utf8').toString('hex');
  return '0x' + u(32) + u(s.length) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
}
function encAdded(q: QItem) {
  const d = q.data.slice(2);
  const padded = d.padEnd(Math.ceil(d.length / 64) * 64, '0');
  return '0x' + encAddr(q.to) + u(q.value) + u(128) + u(q.operation) + u(d.length / 2) + padded;
}

export function handle(chain: MockChain, method: string, params: any[]): { result?: unknown; error?: { code: number; message: string } } {
  chain.calls.push(method);
  switch (method) {
    case 'eth_chainId': return { result: '0x' + chain.chainId.toString(16) };
    case 'eth_blockNumber': return { result: '0x' + chain.head.toString(16) };
    case 'eth_getBlockByNumber': {
      if (params[0] !== 'latest' && !/^0x[0-9a-f]+$/.test(params[0])) return { error: { code: -32602, message: 'the stand-in knows no such block' } };
      const n = params[0] === 'latest' ? chain.head : Number(BigInt(params[0]));
      if (n > chain.head) return { result: null };
      return { result: { number: '0x' + n.toString(16), timestamp: '0x' + chain.ts(n).toString(16) } };
    }
    case 'eth_getLogs': {
      const f = params[0];
      const from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock));
      if (to - from + 1 > chain.maxLogRange) return { error: { code: -32005, message: 'query returned more than 10000 results' } };
      // The watcher reads logs of contracts it chose only. An RPC may refuse a search over every contract, and
      // anybody can fill one.
      if (!f.address) return { error: { code: -32602, message: 'the stand-in wants an address' } };
      const addrs: string[] = [f.address].flat().map((x: string) => x.toLowerCase());
      chain.logQueries.push(addrs);
      chain.logRanges.push([from, to]);
      // As a node: of every log, the ones of these addresses, in these blocks, with these topics.
      const topics: (string | string[] | null)[] = f.topics ?? [];
      return { result: chain.logs().filter((l) => addrs.includes(l.address) && l.block >= from && l.block <= to && topics.every((t, i) => t === null || [t].flat().includes(l.topics[i])))
        .map(({ block, index, ...l }) => ({ ...l, blockNumber: '0x' + block.toString(16), logIndex: '0x' + index.toString(16) })) };
    }
    case 'eth_call': {
      // Multicall3, as it is on chain: each call on its own, success and returned data. Not there with MOCK_NO_MULTICALL.
      if (params[0].to.toLowerCase() === MULTICALL3) {
        if (process.env.MOCK_NO_MULTICALL) return { result: '0x' };
        const d: string = params[0].data.slice(10);
        const num = (byte: number) => Number(BigInt('0x' + d.slice(byte * 2, byte * 2 + 64)));
        const n = num(32);
        const parts = Array.from({ length: n }, (_, i) => {
          const at = 64 + num(64 + i * 32);
          const from = at + num(at + 64);
          const call = { to: '0x' + d.slice(at * 2 + 24, at * 2 + 64), data: '0x' + d.slice((from + 32) * 2, (from + 32 + num(from)) * 2) };
          chain.inner.push(call);
          const r: any = handle(chain, 'eth_call', [call, params[1]]);
          if (r.error && !/revert/.test(r.error.message)) return r;
          const out = r.error ? '' : r.result.slice(2);
          return u(r.error ? 0 : 1) + u(64) + u(out.length / 2) + out.padEnd(Math.ceil(out.length / 64) * 64, '0');
        });
        const broken = parts.find((x: any) => typeof x !== 'string');
        if (broken) return broken;
        let at = n * 32;
        return { result: '0x' + u(32) + u(n) + parts.map((x: string) => { const o = u(at); at += x.length / 2; return o; }).join('') + parts.join('') };
      }
      const to = params[0].to.toLowerCase();
      const data: string = params[0].data;
      const sel = data.slice(0, 10);
      const arg = data.length >= 74 ? BigInt('0x' + data.slice(10, 74)) : 0n;
      const ok = (r: string) => ({ result: r.startsWith('0x') ? r : '0x' + r });
      const block = params[1] && params[1] !== 'latest' ? Number(BigInt(params[1])) : chain.head;
      if (block < chain.head && chain.noArchive) return { error: { code: -32000, message: 'missing trie node' } };
      chain.gasAsked[`${to}:${sel}`] = params[0].gas;
      const fixed = chain.answers[`${to}:${sel}`];
      if (fixed === 'limit') return { error: { code: -32000, message: params[0].gas ? 'out of gas' : 'execution aborted (timeout = 5s)' } };
      if (fixed === 'outage') { chain.down = true; return { error: { code: -32603, message: 'upstream connect error' } }; }
      if (fixed !== undefined) return fixed === 'revert' ? { error: { code: 3, message: 'execution reverted' } } : ok(fixed);
      if (to === DELAY) {
        if (sel === SEL.txCooldown) return ok(u(chain.cooldown));
        if (sel === SEL.txExpiration) return ok(u(chain.expiration));
        if (sel === SEL.txNonce) return ok(u(chain.txNonceAt(block)));
        if (sel === SEL.queueNonce) return ok(u(chain.queue.length));
        if (sel === SEL.getTxCreatedAt) return ok(u(chain.queue[Number(arg)]?.createdAt ?? 0n));
        if (sel === SEL.owner || sel === SEL.avatar || sel === SEL.target) return ok(encAddr(SAFE));
        if (sel === SEL.getModulesPaginated) return ok(encAddrArray(chain.delayModules, SENTINEL));
      }
      if (to === SAFE && sel === SEL.getModulesPaginated) return ok(encAddrArray(chain.safeModules, SENTINEL));
      if (to === SAFE && sel === SEL.getOwners) return ok(u(32) + u(chain.safeOwners.length) + chain.safeOwners.map(encAddr).join(''));
      if (to === ROLES && sel === SEL.owner) return ok(encAddr(chain.rolesOwner));
      if (to === ROLES && sel === SEL.getModulesPaginated) return ok(encAddrArray(chain.rolesModules, SENTINEL));
      if (to === TOKEN && sel === SEL.symbol) return ok(encString('USDC'));
      if (to === TOKEN && sel === SEL.decimals) return ok(u(6));
      return { error: { code: 3, message: 'execution reverted' } };
    }
    case 'eth_getCode': {
      const addr = String(params[0]).toLowerCase();
      // As a real RPC: an address that is not 20 bytes is refused, and that is no revert.
      if (!/^0x[0-9a-f]{40}$/.test(addr)) return { error: { code: -32602, message: 'invalid argument 0: hex string has length 0, want 40 for common.Address' } };
      if (chain.codeErrors.has(addr)) return { error: { code: -32000, message: 'upstream timeout' } };
      return { result: chain.codes[addr] ?? '0x' };
    }
  }
  return { error: { code: -32601, message: 'method not found' } };
}

export function startServer(fn: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => fn(req, body, res));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as any).port;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) });
    });
  });
}

/** A stand-in for the REST API of Upstash Redis: GET, SET (NX, PX, EX), and the two scripts: the one that frees a lock and the counter. */
export class FakeRedis {
  data = new Map<string, { value: string; until?: number }>();
  commands: string[][] = [];
  token: string;
  constructor(token: string) { this.token = token; }

  private live(key: string) {
    const e = this.data.get(key);
    if (e && e.until !== undefined && e.until <= Date.now()) { this.data.delete(key); return undefined; }
    return e;
  }

  get(key: string): string | null { return this.live(key)?.value ?? null; }

  run(args: string[]): unknown {
    this.commands.push(args);
    const [cmd, key] = [args[0].toUpperCase(), args[1]];
    if (cmd === 'GET') return this.live(key)?.value ?? null;
    if (cmd === 'SET') {
      const opts = args.slice(3).map((a) => a.toUpperCase());
      if (opts.includes('NX') && this.live(key)) return null;
      let until: number | undefined;
      const px = opts.indexOf('PX'), ex = opts.indexOf('EX');
      if (px >= 0) until = Date.now() + Number(args[3 + px + 1]);
      if (ex >= 0) until = Date.now() + Number(args[3 + ex + 1]) * 1000;
      this.data.set(key, { value: args[2], until });
      return 'OK';
    }
    if (cmd === 'EVAL' && /incr/.test(args[1])) {
      // The counter of RedisStore: one more, and an expiry with the first one.
      const [counter, ttl] = [args[3], Number(args[4])];
      const e = this.live(counter);
      const n = Number(e?.value ?? 0) + 1;
      this.data.set(counter, { value: String(n), until: e?.until ?? Date.now() + ttl * 1000 });
      return n;
    }
    if (cmd === 'EVAL') {
      // The script of RedisStore: delete the key if it still holds this token.
      const [lock, token] = [args[3], args[4]];
      if (this.live(lock)?.value === token) { this.data.delete(lock); return 1; }
      return 0;
    }
    throw new Error(`ERR unknown command ${cmd}`);
  }

  serve(): Promise<{ url: string; close: () => Promise<void> }> {
    return startServer((req, body, res) => {
      const answer = (code: number, json: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(json));
      if (req.headers.authorization !== `Bearer ${this.token}`) return answer(401, { error: 'Unauthorized' });
      try { answer(200, { result: this.run(JSON.parse(body)) }); } catch (e) { answer(400, { error: (e as Error).message }); }
    });
  }
}
