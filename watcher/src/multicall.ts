// The view calls of one read that are asked for at the same time, in one request, through Multicall3.
//
// It must never change what a read sees. A request answers for the calls that succeeded in it, and for nothing else: a
// call that failed in it (it can fail only there, for lack of gas) is asked again alone, and so is every call of a
// request that failed or whose answer is not exactly the ABI. So a revert is always the revert of a call of its own.
//
// One batch belongs to one vault. Anybody can deploy a vault whose Safe burns gas or answers without end; in a request
// with the calls of another vault, it would cost that one its answers.
import { type Rpc, encAddr, encUint, strip } from './chain.ts';
import { type Log, errText } from './util.ts';

/** The same address on every network, and the same code (checked on the networks below). */
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
/** Networks on which the code at MULTICALL3 was checked. On any other, each call is a request of its own. */
export const MULTICALL_NETWORKS: ReadonlySet<number> = new Set([1, 100, 8453, 42161, 11155111]);
const AGGREGATE3 = '0x82ad56cb'; // aggregate3((address target, bool allowFailure, bytes callData)[])
/** The most calls in one request. */
export const MAX_BATCH = 30;
/** A batch is only a way to save requests: it gets less time than the calls that follow when it fails. */
export const BATCH_TIMEOUT_MS = 5_000;

export type ViewCall = { to: string; data: string };

export function encodeAggregate3(calls: readonly ViewCall[]): string {
  const entries = calls.map((c) => {
    const d = strip(c.data);
    return encAddr(c.to) + encUint(1) + encUint(96) + encUint(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
  });
  let at = calls.length * 32;
  const offsets = entries.map((e) => { const o = encUint(at); at += e.length / 2; return o; });
  return AGGREGATE3 + encUint(32) + encUint(calls.length) + offsets.join('') + entries.join('');
}

/** The answer of aggregate3: for each call its returned data, or null where it failed. Throws when it is not exactly that. */
export function decodeAggregate3(ret: unknown, count: number): (string | null)[] {
  if (typeof ret !== 'string' || !/^0x([0-9a-fA-F]{64})+$/.test(ret)) throw new Error('not whole words');
  const r = ret.slice(2);
  const size = r.length / 2;
  const num = (byte: number): number => {
    if (byte + 32 > size) throw new Error('too short');
    return Number(BigInt('0x' + r.slice(byte * 2, byte * 2 + 64)));
  };
  const start = num(0);
  if (num(start) !== count) throw new Error('another number of answers');
  const base = start + 32;
  return Array.from({ length: count }, (_, i) => {
    const at = base + num(base + i * 32);
    const ok = num(at);
    if (ok > 1) throw new Error('not a boolean');
    const from = at + num(at + 32);
    const len = num(from);
    if (from + 32 + len > size) throw new Error('too short');
    return ok ? '0x' + r.slice((from + 32) * 2, (from + 32 + len) * 2) : null;
  });
}

type Waiting = ViewCall & { resolve: (r: string) => void; reject: (e: unknown) => void };

export class Batcher {
  /** A batch failed where the calls alone did not: for this vault, batches cost more than they save. */
  failed = false;
  private off = false;
  private waiting = new Map<string, Waiting[]>();
  private rpc: Rpc;
  private log: Log;

  constructor(rpc: Rpc, log: Log) {
    this.rpc = rpc;
    this.log = log;
  }

  /** An eth_call. The ones that are asked for before anything is awaited go into one request. */
  call(to: string, data: string, tag: string): Promise<string> {
    // Only what is surely an address and whole bytes is put into a request with others.
    if (this.off || !/^0x[0-9a-f]{40}$/i.test(to) || !/^0x([0-9a-f]{2})*$/i.test(data)) return this.single(to, data, tag);
    return new Promise((resolve, reject) => {
      const list = this.waiting.get(tag);
      if (list) { list.push({ to, data, resolve, reject }); return; }
      this.waiting.set(tag, [{ to, data, resolve, reject }]);
      queueMicrotask(() => {
        const all = this.waiting.get(tag)!;
        this.waiting.delete(tag);
        for (let i = 0; i < all.length; i += MAX_BATCH) void this.send(all.slice(i, i + MAX_BATCH), tag);
      });
    });
  }

  private single(to: string, data: string, tag: string): Promise<string> {
    return this.rpc.call('eth_call', [{ to, data }, tag]);
  }

  /** Never throws: each call gets its answer or its error. */
  private async send(calls: Waiting[], tag: string): Promise<void> {
    if (calls.length === 1) return this.alone(calls[0], tag, false);
    let answers: (string | null)[];
    try {
      answers = decodeAggregate3(await this.rpc.call('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, tag], BATCH_TIMEOUT_MS), calls.length);
    } catch (e) {
      // No more batches in this read.
      this.off = true;
      this.log(`${calls.length} calls in one request failed, so each is asked alone: ${errText(e)}`);
      answers = calls.map(() => null);
    }
    await Promise.all(calls.map((c, i) => {
      const a = answers[i];
      if (a === null) return this.alone(c, tag, true);
      c.resolve(a);
    }));
  }

  private async alone(c: Waiting, tag: string, failedInBatch: boolean): Promise<void> {
    try {
      const r = await this.single(c.to, c.data, tag);
      if (failedInBatch) this.failed = true;
      c.resolve(r);
    } catch (e) {
      c.reject(e);
    }
  }
}
