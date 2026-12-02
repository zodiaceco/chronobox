/**
 * The sheet "Feedback", opened from the footer.
 *
 * Three ways to reach the Chronobox team: a quick note on our feedback page
 * (no account, no email needed, nothing stored), GitHub issues, or email.
 * Any way whose setting in chains.ts is null is left out. With none set, the
 * footer does not show "Feedback".
 *
 * Like "Get told" (alerts.tsx), this page only holds outbound links. It sends
 * nothing itself and never attaches a wallet or Chronobox address.
 */
import { FEEDBACK_EMAIL, FEEDBACK_GITHUB, FEEDBACK_NOTE } from "../lib/chains.ts";
import { Modal, More } from "./common.tsx";

/** Whether the footer should show "Feedback". */
export const FEEDBACK = Boolean(FEEDBACK_NOTE || FEEDBACK_GITHUB || FEEDBACK_EMAIL);

function Chevron() {
  return (
    <svg class="row-chevron" viewBox="0 0 8 14" width="8" height="14" aria-hidden="true">
      <path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

function LinkRow(props: { title: string; text: string; href: string; external?: boolean }) {
  return (
    <li>
      <a
        class="row row-pick"
        href={props.href}
        target={props.external ? "_blank" : undefined}
        rel={props.external ? "noreferrer noopener" : undefined}
      >
        <span class="row-pick-text">
          <strong>{props.title}</strong>
          <span>{props.text}</span>
        </span>
        <Chevron />
      </a>
    </li>
  );
}

export function FeedbackSheet(props: { onClose: () => void }) {
  if (!FEEDBACK) return null;
  return (
    <Modal title="Feedback" lead="Tell us what is unclear, broken or missing." onClose={props.onClose}>
      <ul class="rows">
        {FEEDBACK_NOTE ? (
          <LinkRow
            title="Leave a quick note"
            text="Full privacy. No account or email needed."
            href={FEEDBACK_NOTE}
            external
          />
        ) : null}
        {FEEDBACK_GITHUB ? (
          <LinkRow
            title="GitHub"
            text="Public issues for bugs and ideas."
            href={FEEDBACK_GITHUB}
            external
          />
        ) : null}
        {FEEDBACK_EMAIL ? (
          <LinkRow
            title="Email us"
            text={FEEDBACK_EMAIL}
            href={`mailto:${FEEDBACK_EMAIL}`}
          />
        ) : null}
      </ul>
      <More kind="info" title="Keep your Chronobox private">
        This app sends nothing itself. Opening a link takes you outside Chronobox.
        {FEEDBACK_NOTE ? " The quick-note page forwards your note to us by email and keeps no copy." : null} Do not include your wallet
        or Chronobox address unless you want us to look at a specific issue.
      </More>
    </Modal>
  );
}
