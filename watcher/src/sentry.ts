// Reports to Sentry what nobody would see otherwise: that the service itself does not work. Only with SENTRY_DSN, and
// only in the service on Vercel.
//
// The service holds who follows which Chronobox, so little may leave it. A report is one of the sentences below, never
// a text of its caller. With it go the chain, the addresses of vaults (public), the class of an error, and for the
// search alone the cleaned text of the error of the RPC. Errors of Telegram, Resend and Redis can name a chat or an
// address, and a vault that anybody made can answer with any text: of these, no text is sent.
//
// It can never hold up an alert: it runs after everything else, has little time, and never throws.
import * as crypto from 'node:crypto';
import { POLL_SCHEDULE } from './limits.ts';
import type { Store } from './store.ts';
import { ConfigError, type FetchFn, type Log } from './util.ts';

const KINDS = {
  config: ['fatal', 'A setting of the alert service is wrong. The log of the function says which.'],
  crash: ['error', 'The alert service failed unexpectedly. The log of the function says how.'],
  search: ['error', 'The search of a network fails.'],
  stale: ['error', 'The polls of a network do not end.'],
  late: ['error', 'Chronoboxes are not read in time.'],
  vaults: ['warning', 'Chronoboxes cannot be read.'],
  undelivered: ['error', 'Alerts cannot be delivered.'],
  refused: ['error', 'An alert was refused, and will not be sent to this recipient.'],
  dropped: ['warning', 'A new Delay could not be checked and was dropped. If it was a Chronobox, it is not watched.'],
  webhook: ['error', 'The webhook of the Telegram bot cannot be set.'],
  answer: ['warning', 'A message to the Telegram bot could not be answered.'],
  pages: ['warning', 'A page of the alerts by email failed, or its email could not be sent.'],
  feedback: ['warning', 'A feedback note could not be sent.'],
} as const;
type ProblemKind = keyof typeof KINDS;
/** Which function it was in. Anybody can call the pages: what fails there must not hide what fails in a poll. */
export type Where = 'poll' | 'telegram' | 'email' | 'feedback';
export type Problem = { kind: ProblemKind; chainId?: number; vaults?: string[]; count?: number; error?: unknown; text?: string };

/** The same problem is reported at most once in this time (s). */
export const REPORT_EVERY_S = 3600;
const TIMEOUT_MS = 3_000;
const MAX_VAULTS = 5;
export const MONITOR = 'chronobox-watcher-poll';

/** The text of an error of the RPC, without what could be a secret or name a person. */
export function cleanText(text: string, secrets: readonly string[] = []): string {
  return secrets.filter(Boolean).reduce((t, s) => t.split(s).join('[secret]'), text)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/[^\s@]+@[^\s@]+/g, '[email]')
    .replace(/\b(bearer|basic)\s+\S+/gi, '[secret]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[long]')
    .replace(/\d{6,}/g, '[number]')
    .replace(/[^\x20-\x7e]/g, ' ')
    .slice(0, 200);
}

/** What kind of error it is: its class, and a code that is a number or a name of the system. Never its text. */
export function errorClass(e: unknown): string {
  if (!(e instanceof Error)) return 'unknown';
  const any = e as any;
  const code = [any.code, any.cause?.code].find((c) => (Number.isInteger(c) && Math.abs(c) < 100_000) || (typeof c === 'string' && /^[A-Z][A-Z_]{2,30}$/.test(c)));
  const name = /^[A-Za-z]{1,40}$/.test(e.constructor.name) ? e.constructor.name : 'Error';
  return code === undefined ? name : `${name} ${code}`;
}

type Env = Record<string, string | undefined>;
type Options = { env: Env; where: Where; fetch?: FetchFn; log: Log };

/** The last reports of this process, for when the store cannot be asked. */
const local = new Map<string, number>();

export class Sentry {
  private url: string;
  private auth: string;
  private base: { environment: string; release?: string };
  private fetchFn: FetchFn;
  private log: Log;
  private where: Where;
  private secrets: string[];
  private problems = new Map<string, Problem>();

  private constructor(url: string, auth: string, o: Options) {
    this.url = url;
    this.auth = auth;
    this.fetchFn = o.fetch ?? fetch;
    this.log = o.log;
    this.where = o.where;
    const sha = o.env.VERCEL_GIT_COMMIT_SHA?.trim();
    this.base = { environment: 'production', ...(sha && /^[0-9a-f]{7,40}$/.test(sha) ? { release: sha } : {}) };
    // Every setting that can be a secret, whatever its name.
    this.secrets = Object.entries(o.env).filter(([k, v]) => /KEY|TOKEN|SECRET|URL|DSN/.test(k) && (v?.trim().length ?? 0) >= 8)
      .flatMap(([, v]) => v!.split(/[,;]/).map((x) => x.trim())).filter((x) => x.length >= 8);
  }

  /** Null without SENTRY_DSN, in a preview, or when the DSN is not one: the alerts work without it. */
  static open(o: Options): Sentry | null {
    const dsn = o.env.SENTRY_DSN?.trim();
    if (!dsn || (o.env.VERCEL_ENV && o.env.VERCEL_ENV !== 'production')) return null;
    const m = /^(https:\/\/|http:\/\/(?=[0-9a-f]+@127\.0\.0\.1:))([0-9a-f]{16,64})@([a-z0-9.-]+(?::\d+)?)\/(\d+)$/i.exec(dsn);
    if (!m) {
      o.log('sentry: SENTRY_DSN is not a DSN, so nothing is reported');
      return null;
    }
    return new Sentry(`${m[1]}${m[3]}/api/${m[4]}/envelope/`, `Sentry sentry_version=7, sentry_client=chronobox-watcher/1.0, sentry_key=${m[2]}`, o);
  }

  /** Notes a problem. It is sent by `flush`. */
  note(p: Problem): void {
    const key = `${this.where}:${p.kind}:${p.chainId ?? 0}`;
    if (!this.problems.has(key)) this.problems.set(key, p);
  }

  /** An error that ended a request. */
  failed(e: unknown): void {
    this.note({ kind: e instanceof ConfigError ? 'config' : 'crash', error: e });
  }

  /** Sends what was noted, each problem at most once an hour, and the check-in of a poll. Never throws. */
  async flush(store: Store | null, checkIn?: { ok: boolean; ms: number }): Promise<void> {
    const work = [...this.problems].map(([key, p]) => this.report(key, p, store));
    this.problems.clear();
    if (checkIn) work.push(this.checkIn(checkIn));
    for (const r of await Promise.allSettled(work)) {
      if (r.status === 'rejected') this.log(`sentry: not reported: ${errorClass(r.reason)}`);
    }
  }

  private async report(key: string, p: Problem, store: Store | null): Promise<void> {
    if ((local.get(key) ?? 0) > Date.now()) return;
    const k = `sentry:${key}`;
    const asked = store ? await within(store.get(k)).catch(() => null) : null;
    if (asked !== null) return;
    await this.send('event', this.event(p));
    // Only now: a report that did not get through is tried again by the next poll.
    local.set(key, Date.now() + REPORT_EVERY_S * 1000);
    if (store) await within(store.claim(k, REPORT_EVERY_S)).catch(() => undefined);
  }

  private event(p: Problem): object {
    const [level, message] = KINDS[p.kind];
    const vaults = (p.vaults ?? []).filter((v) => /^0x[0-9a-f]{40}$/.test(v));
    return {
      event_id: crypto.randomUUID().replaceAll('-', ''), timestamp: Date.now() / 1000, platform: 'node', level, ...this.base,
      message, logger: 'chronobox-watcher', fingerprint: ['chronobox-watcher', this.where, p.kind, String(p.chainId ?? 0)],
      tags: { kind: p.kind, where: this.where, ...(p.chainId !== undefined ? { chain: String(p.chainId) } : {}), ...(p.error !== undefined ? { error: errorClass(p.error) } : {}) },
      extra: {
        ...(vaults.length ? { vaults: vaults.slice(0, MAX_VAULTS), vaultCount: vaults.length } : {}),
        ...(p.count !== undefined ? { count: p.count } : {}),
        // Only an error of the RPC has a text that may be sent.
        ...(p.kind === 'search' && p.text ? { text: cleanText(p.text, this.secrets) } : {}),
      },
    };
  }

  private async checkIn(c: { ok: boolean; ms: number }): Promise<void> {
    await this.send('check_in', {
      check_in_id: crypto.randomUUID().replaceAll('-', ''), monitor_slug: MONITOR, status: c.ok ? 'ok' : 'error', duration: c.ms / 1000, ...this.base,
      monitor_config: {
        schedule: { type: 'crontab', value: POLL_SCHEDULE }, timezone: 'UTC', checkin_margin: 2, max_runtime: 3,
        // One poll that fails or does not run is no problem: the next one does its work.
        failure_issue_threshold: 3, recovery_threshold: 2,
      },
    });
  }

  private async send(type: string, body: object): Promise<void> {
    const res = await this.fetchFn(this.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': this.auth },
      body: [{ sent_at: new Date().toISOString() }, { type }, body].map((x) => JSON.stringify(x)).join('\n') + '\n',
    });
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) throw Object.assign(new Error('refused'), { code: res.status });
  }
}

/** The store can hang. A report does not wait for it. */
function within<T>(p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error('timeout')), TIMEOUT_MS); })]).finally(() => clearTimeout(t));
}

/** For tests: forgets what this process reported. */
export const forgetReports = () => local.clear();
