import assert from "node:assert/strict";

const FACTORY = "0x000000000000addb49795b0f9ba5bc298cdda236";
const CREATION = "0x2150ada912bf189ed721c44211199e270903fc88008c2a1e1e889ef30fe67c5f";
const DELAY_KIND = "0x000000000000000000000000d54895b1121a2ee3f37b502f507631fa1331bed6";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

/**
 * A fetch that asks for each call in a Multicall3 request of the alert service once more, alone and at the same block,
 * and compares: against the real contracts, a read in one request must see exactly what it sees call by call.
 * The same for the search in one request: it must find what the two requests find that it stands for.
 */
export function checkedFetch(inner: typeof fetch = fetch): { fetch: typeof fetch; counts: { batches: number; calls: number; failed: number; searches: number; requests: number; created: number } } {
  const counts = { batches: 0, calls: 0, failed: 0, searches: 0, requests: 0, created: 0 };
  const checked: typeof fetch = async (input, init) => {
    let body: any = null;
    try { body = JSON.parse(String(init?.body ?? "")); } catch { /* not JSON-RPC */ }
    const filter = body?.params?.[0];
    if (body?.method === "eth_getLogs" && Array.isArray(filter?.address) && filter.address[0] === FACTORY) {
      const response = await inner(input, init);
      const text = await response.text();
      const logs: any[] = JSON.parse(text).result;
      const alone = async (part: object) =>
        ((await (await fetch(input, { ...init, signal: null, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ ...filter, ...part }] }) })).json()) as any).result as any[];
      const requests = await alone({ address: filter.address.slice(1), topics: [filter.topics[0].filter((t: string) => t !== CREATION)] });
      const created = await alone({ address: FACTORY, topics: [CREATION, null, DELAY_KIND] });
      const isFactory = (l: any) => l.address.toLowerCase() === FACTORY;
      assert.deepEqual(logs.filter((l) => !isFactory(l)), requests, "the requests");
      assert.deepEqual(logs.filter((l) => isFactory(l) && l.topics[2] === DELAY_KIND), created, "the new Delays");
      counts.searches++;
      counts.requests += requests.length;
      counts.created += created.length;
      return new Response(text, { status: response.status, headers: { "content-type": "application/json" } });
    }
    if (body?.method !== "eth_call" || String(body.params?.[0]?.to).toLowerCase() !== MULTICALL3) return inner(input, init);
    const response = await inner(input, init);
    const text = await response.text();
    const asked = String(body.params[0].data).slice(10);
    const given = String(JSON.parse(text).result).slice(2);
    const num = (hex: string, byte: number) => Number(BigInt("0x" + hex.slice(byte * 2, byte * 2 + 64)));
    const n = num(asked, 32);
    assert.equal(num(given, 32), n, "one answer for each call");
    for (let i = 0; i < n; i++) {
      const at = 64 + num(asked, 64 + i * 32);
      const data = at + num(asked, at + 64);
      const to = "0x" + asked.slice(at * 2 + 24, at * 2 + 64);
      const call = "0x" + asked.slice((data + 32) * 2, (data + 32 + num(asked, data)) * 2);
      const out = 64 + num(given, 64 + i * 32);
      const bytes = out + num(given, out + 32);
      const answer = "0x" + given.slice((bytes + 32) * 2, (bytes + 32 + num(given, bytes)) * 2);
      const alone: any = await (await fetch(input, { ...init, signal: null, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data: call }, body.params[1]] }) })).json();
      counts.calls++;
      if (num(given, out) === 1) assert.equal(answer, alone.result, `${call.slice(0, 10)} of ${to} at ${body.params[1]}`);
      else { counts.failed++; assert.ok(alone.error, `${call.slice(0, 10)} of ${to} failed in the request, and not alone`); }
    }
    counts.batches++;
    return new Response(text, { status: response.status, headers: { "content-type": "application/json" } });
  };
  return { fetch: checked, counts };
}
