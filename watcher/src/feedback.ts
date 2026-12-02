// Quick-note feedback page (/api/feedback).
//
// A person opens this page from Chronobox, writes a plain note, and sends it without an account, email address,
// or wallet connection. The service forwards the note by email through Resend to FEEDBACK_TO and keeps nothing:
// no copy in Redis, no IP address, and no text in logs or Sentry.
//
// Only a keyed hash of the visitor's address is counted for an hour in Redis to prevent floods, the same way
// alerts by email do (email.ts).
import * as crypto from 'node:crypto';
import { PAGE_HEADERS, type PageRequest, ResendError } from './email.ts';
import { feedbackHtml } from './mail.tsx';
import * as pages from './pages.tsx';
import { FEEDBACK_PATH, type Page } from './pages.tsx';
import type { Store } from './store.ts';
import { ConfigError, type FetchFn, type Log, defaultLog, errText } from './util.ts';

export { FEEDBACK_PATH, PAGE_HEADERS };

/** Longest note accepted. */
export const FEEDBACK_MAX_CHARS = 4000;
/** Enough for a URL-encoded note of FEEDBACK_MAX_CHARS characters in any script: one character can take 9 (%XX%XX%XX). */
const MAX_FORM = 40_000;
export const FEEDBACK_PER_VISITOR_HOUR = 5;
export const FEEDBACK_PER_HOUR = 60;
const VISITOR_LABEL = 'chronobox-feedback-visitor';
const EMAIL_RE = /^[^\s@<>"'`,;:\\()[\]]+@[^\s@<>"'`,;:\\()[\]]+\.[^\s@<>"'`,;:\\()[\]]{2,}$/;

/** The last address in X-Forwarded-For: the one that the nearest proxy saw. */
function lastForwarded(headers: Record<string, string | undefined>): string | undefined {
  return (headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean).at(-1);
}

function visitorOf(req: PageRequest): string {
  return req.visitor ?? lastForwarded(req.headers) ?? '';
}

export type FeedbackConfig = {
  /** Where notes go, for example "chronobox@zodiac.eco". */
  to: string;
  /** Sender verified with Resend, for example "Chronobox <alerts@chrono.box>". */
  from: string;
  resendKey: string;
  resendApi: string;
  /** Secret (32+ chars) used to key the hourly rate-limit hash. Never stored with the counter. */
  secret: string;
};

export type FeedbackOptions = {
  store: Store;
  fetch?: FetchFn;
  log?: Log;
};

export class Feedback {
  /** Told when forwarding a note failed. Never receives the note text. */
  onProblem?: (kind: 'feedback', e: unknown) => void;
  private to: string;
  private from: string;
  private resendKey: string;
  private api: string;
  private secret: string;
  private visitorKey: Buffer;
  private store: Store;
  private fetchFn: FetchFn;
  private log: Log;

  constructor(cfg: FeedbackConfig, opts: FeedbackOptions) {
    if (!cfg.to || !EMAIL_RE.test(cfg.to)) throw new ConfigError('FEEDBACK_TO must be an email address, for example chronobox@zodiac.eco.');
    if (!cfg.resendKey || !cfg.from || !/@/.test(cfg.from)) throw new ConfigError('RESEND_KEY and EMAIL_FROM are required when FEEDBACK_TO is set.');
    if (!cfg.secret || cfg.secret.length < 32) throw new ConfigError('ALERTS_KEY must be a secret of 32 characters or more when FEEDBACK_TO is set.');
    if (!/^https?:\/\//i.test(cfg.resendApi)) throw new ConfigError('RESEND_API must start with http:// or https://.');
    this.to = cfg.to;
    this.from = cfg.from;
    this.resendKey = cfg.resendKey;
    this.api = cfg.resendApi.replace(/\/+$/, '');
    this.secret = cfg.secret;
    this.visitorKey = crypto.createHmac('sha256', cfg.secret).update(VISITOR_LABEL).digest();
    this.store = opts.store;
    this.fetchFn = opts.fetch ?? fetch;
    const out = opts.log ?? defaultLog;
    this.log = (m: string) => out(this.redact(m));
  }

  private redact(msg: string): string {
    return msg.split(this.resendKey).join('[resend key]').split(this.secret).join('[alerts key]');
  }

  private async send(note: string): Promise<void> {
    const html = await feedbackHtml({ note });
    const body = { from: this.from, to: [this.to], subject: 'Chronobox feedback', text: note, html };
    let res: Response;
    try {
      res = await this.fetchFn(`${this.api}/emails`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.resendKey}`,
          'content-type': 'application/json',
          'user-agent': 'chronobox-watcher',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new Error(this.redact(`Resend: ${errText(e)}`));
    }
    if (!res.ok) {
      let j: any = null;
      try { j = await res.json(); } catch { /* not JSON */ }
      throw new ResendError(res.status, this.redact(String(j?.message ?? j?.name ?? `HTTP ${res.status}`)));
    }
    await res.arrayBuffer().catch(() => undefined);
  }

  private async submit(raw: string, visitor: string): Promise<Page> {
    const note = raw.replace(/\r\n?/g, '\n').trim();
    if (!note) return pages.feedbackForm({ problem: 'Write a note first.', maxChars: FEEDBACK_MAX_CHARS }, 400);
    if (note.length > FEEDBACK_MAX_CHARS) {
      return pages.feedbackForm({
        note,
        problem: `That note is too long. Keep it under ${FEEDBACK_MAX_CHARS.toLocaleString('en-US')} characters.`,
        maxChars: FEEDBACK_MAX_CHARS,
      }, 400);
    }

    // Keyed hash of the visitor's IP, held for one hour only. No raw IP and no note are stored.
    const who = crypto.createHmac('sha256', this.visitorKey).update(visitor).digest('base64url').slice(0, 22);
    if ((await this.store.hit(`feedback-hits:${who}`, 3600)) > FEEDBACK_PER_VISITOR_HOUR || (await this.store.hit('feedback-hits', 3600)) > FEEDBACK_PER_HOUR) {
      return pages.feedbackTooMany();
    }

    try {
      await this.send(note);
    } catch (e) {
      this.onProblem?.('feedback', e);
      this.log(`feedback: could not send a note: ${errText(e)}`);
      return pages.feedbackForm({ note, problem: 'We could not send your note right now. Try again in a few minutes.', maxChars: FEEDBACK_MAX_CHARS }, 502);
    }
    this.log('feedback: a note was sent');
    return pages.feedbackSent();
  }

  /** One request to /api/feedback. Never throws and never logs the note text. */
  async handle(req: PageRequest): Promise<Page> {
    try {
      const url = new URL(req.url || '/', 'http://local');
      if (url.pathname.replace(/\/+$/, '') !== FEEDBACK_PATH) return pages.feedbackNothingHere();
      if (req.body.length > MAX_FORM) return pages.feedbackTooLong();
      if (req.method === 'GET') return pages.feedbackForm({ maxChars: FEEDBACK_MAX_CHARS });
      if (req.method === 'POST') {
        const form = new URLSearchParams(req.body);
        return await this.submit(form.get('note') ?? '', visitorOf(req));
      }
      return pages.feedbackNothingHere(405);
    } catch (e) {
      this.onProblem?.('feedback', e);
      this.log(`feedback: a request failed: ${e instanceof ConfigError ? 'configuration error: ' : ''}${errText(e)}`);
      return pages.feedbackBroken();
    }
  }
}
