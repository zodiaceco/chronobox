/**
 * The welcome screen before a wallet is connected, and the page to open any Chronobox by its address.
 */
import { useState } from "preact/hooks";
import { type Chain, CHAINS, chainById, REPO } from "../lib/chains.ts";
import { type Address, parseAddress } from "../lib/hex.ts";
import { Button } from "./common.tsx";
import { HowItWorks } from "./how.tsx";

// The film and its poster get a tag in their address. A new film has a new address, so no browser shows an old copy.
// In the dev build the tag is new on every page load.
const FILM_TAG = __DEV__ ? String(Date.now()) : __FILM__;
// Two sizes of the same film. A large screen gets the larger one, which stays sharp there and when the film
// fills the screen. Every other screen gets 1920 x 1080, which every phone can play.
const LARGE_SCREEN = typeof screen !== "undefined" && Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1) >= 2200;
const FILM = `./chronobox-film${LARGE_SCREEN ? "-1440" : ""}.mp4?v=${FILM_TAG}`;
const POSTER = `./chronobox-film-poster.jpg?v=${FILM_TAG}`;

export function vaultHref(chain: Chain, safe: Address): string {
  return `#/v/${chain.short}:${safe}`;
}

export function StartPage(props: { onConnect: () => void }) {
  const [film, setFilm] = useState(false);

  return (
    <div class="start">
      <section class="hero">
        <h1>Money that cannot leave in a hurry.</h1>
        <p class="lead">Every withdrawal has to wait. No password, no threat and no stolen key can make it faster. Not even you can.</p>
        <div class="hero-actions">
          <Button kind="primary" onClick={props.onConnect}>
            Get started
          </Button>
        </div>
      </section>

      <ul class="trust">
        <li>
          <Tick />
          <strong>No account</strong>
        </li>
        <li>
          <Tick />
          <strong>No KYC</strong>
        </li>
        <li>
          <Tick />
          <strong>No tracking</strong>
        </li>
        <li>
          <a class="trust-link" href={REPO} target="_blank" rel="noreferrer noopener">
            <Tick />
            <strong>Open source</strong>
          </a>
        </li>
        <li>
          <a class="trust-link" href="https://www.zodiac.eco/security#audits" target="_blank" rel="noreferrer noopener">
            <Tick />
            <strong>Audited contracts</strong>
          </a>
        </li>
      </ul>

      <section class="section" id="how">
        <h2>How it works</h2>
        <HowItWorks />
        <div class="info-box info-box-center">
          <p>When you need the money, you ask for it. When the wait ends, you collect it and it goes back to your wallet. You can cancel until then.</p>
        </div>
      </section>

      <section class="section film-section">
        {film ? (
          <video class="film" src={FILM} poster={POSTER} controls autoplay playsinline />
        ) : (
          <button type="button" class="film film-poster" aria-label="Play the film" onClick={() => setFilm(true)}>
            <img src={POSTER} alt="" width="1920" height="1080" loading="lazy" />
            <span class="film-play">
              <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                <path d="M8 5v14l11-7z" fill="currentColor" />
              </svg>
            </span>
          </button>
        )}
      </section>

      {/* At the end of the page, the way in once more, and the way to any Chronobox by its address. */}
      <section class="section section-center start-end">
        <Button kind="primary" onClick={props.onConnect}>
          Get started
        </Button>
        <a class="link-button" href="#/open">
          Open a Chronobox by its address
        </a>
      </section>
    </div>
  );
}

function Tick() {
  return (
    <svg class="trust-tick" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <circle cx="10" cy="10" r="10" fill="currentColor" />
      <path d="M5.8 10.4l2.8 2.8 5.6-6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

function OpenByAddress(props: { chainId: number; onChain: (id: number) => void; text: string; onText: (text: string) => void; target: string | null }) {
  const bad = props.text.trim() !== "" && !props.target;
  return (
    <form
      class="open-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.target) location.hash = props.target;
      }}
    >
      <div class="open-row">
        <select class="input select" aria-label="Network" value={props.chainId} onChange={(event) => props.onChain(Number((event.target as HTMLSelectElement).value))}>
          {CHAINS.filter((c) => (__DEV__ ? true : !c.testnet || c.id === props.chainId)).map((c) => (
            <option value={c.id} key={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input
          class="input"
          placeholder="Address of the Chronobox"
          aria-label="Address of the Chronobox"
          autocomplete="off"
          spellcheck={false}
          value={props.text}
          onInput={(event) => props.onText((event.target as HTMLInputElement).value)}
        />
        <Button type="submit" kind="plain" disabled={!props.target}>
          Open
        </Button>
      </div>
      {bad ? <p class="field-error">This is not a valid address. Check that it is complete and spelled right.</p> : null}
    </form>
  );
}

/** Open any Chronobox by its address: one a guardian watches, one on another network, anybody's. */
export function OpenPage(props: { chainId: number | undefined }) {
  const [picked, setPicked] = useState<number | null>(null);
  const chainId = picked ?? props.chainId ?? CHAINS[0].id;
  const [text, setText] = useState("");
  const address = parseAddress(text);
  const target = chainById(chainId);
  return (
    <section class="page page-center">
      <h1>Open a Chronobox</h1>
      <p class="lead">Any Chronobox, by its address: one you watch as a guardian, or one on another network.</p>
      <OpenByAddress chainId={chainId} onChain={setPicked} text={text} onText={setText} target={target && address ? vaultHref(target, address) : null} />
    </section>
  );
}
