/**
 * Frequently asked questions (/faq/): plain-language answers covering
 * withdrawal delays, cancellation, wrench attacks, stolen keys, guardian
 * recovery, audits, and the Quint formal model.
 */
import "../technical.css";
import { REPO } from "../lib/chains.ts";
import { FAQ_SECTIONS, pageHref } from "../lib/seo.ts";

export function FaqPage(props: { onConnect?: () => void }) {
  return (
    <section class="tech faq">
      <a class="wiz-back tech-back" href={pageHref("start")}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        Back
      </a>

      <header class="tech-head">
        <h1>Frequently asked questions</h1>
        <p class="lead">
          Choose your own reversibility: how Chronobox’s withdrawal delay, instant cancel, optional guardian recovery, and Quint formal
          model work in practice.
        </p>
      </header>

      {FAQ_SECTIONS.map((section) => (
        <div class="tech-block" key={section.heading}>
          <h2>{section.heading}</h2>
          <ul class="tech-cards">
            {section.items.map((item) => (
              <li key={item.id} id={item.id}>
                <h3>{item.question}</h3>
                <p>{item.answer}</p>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <div class="tech-block">
        <h2>Go deeper</h2>
        <p class="tech-note">
          Read the full contract wiring and audit links in <a href={pageHref("technical")}>How it is built</a>, inspect the{" "}
          <a href={`${REPO}/blob/main/spec/chronobox.qnt`} target="_blank" rel="noreferrer noopener">
            Quint formal model
          </a>{" "}
          on GitHub, or open your vault now.
        </p>
        <div class="page-actions">
          {props.onConnect ? (
            <button type="button" class="button button-primary" onClick={props.onConnect}>
              Get started
            </button>
          ) : (
            <a class="button button-primary" href={pageHref("start")}>
              Get started
            </a>
          )}
          <a class="button button-plain" href={pageHref("technical")}>
            How it is built
          </a>
        </div>
      </div>
    </section>
  );
}
