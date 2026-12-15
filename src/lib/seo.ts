/**
 * Public routes, page metadata, relative asset resolution, and FAQ content.
 *
 * Shared by the browser app and build.mjs so every pre-rendered page,
 * <title>, <meta description>, canonical link, and JSON-LD FAQ matches the
 * rendered UI verbatim while keeping relative paths for IPFS and subfolders.
 */
import { REPO } from "./chains.ts";

/** The host that serves the site. chrono.box redirects to it. build.mjs and static/robots.txt must name the same host. */
export const SITE_ORIGIN = "https://www.chrono.box";
/** The title of every page that is not in PAGE_META: a Chronobox, the setup, the alerts page. */
export const SITE_NAME = "Chronobox by Zodiac";
export const OG_IMAGE_PATH = "og-image.png";
export const OG_IMAGE_URL = `${SITE_ORIGIN}/${OG_IMAGE_PATH}`;
export const OG_IMAGE_ALT = "Chronobox by Zodiac. Money that cannot leave in a hurry.";

export type PublicPage = "start" | "technical" | "faq" | "open" | "legal" | "privacy" | "terms" | "imprint";

export type PageMeta = {
  /** Clean path relative to site root ("" for root, "faq/" for /faq/). */
  dir: string;
  /** Canonical path starting and ending with "/". */
  canonicalPath: string;
  title: string;
  description: string;
  /** Whether to include in sitemap.xml. */
  inSitemap: boolean;
  priority: string;
};

export const PAGE_META: Record<PublicPage, PageMeta> = {
  start: {
    dir: "",
    canonicalPath: "/",
    title: "Chronobox by Zodiac: Time-Locked Crypto Vault (Withdrawal Delay on Safe)",
    description:
      "Choose your own reversibility: a non-custodial crypto timelock vault with a 48-hour default cancellation window (1 hour to 90 days), instant cancel, and optional guardian recovery on Ethereum, Base, Arbitrum, and Gnosis.",
    inSitemap: true,
    priority: "1.0",
  },
  technical: {
    dir: "how-it-is-built",
    canonicalPath: "/how-it-is-built/",
    title: "How Chronobox Is Built: Safe 1.4.1, Zodiac Delay & Quint Formal Model",
    description:
      "Four audited parts and no back door: a no-owner Safe 1.4.1, Zodiac Delay timelock, cancel-only Zodiac Roles 2.1.1, optional guardian recovery, and a formal model in Quint, checked at 48h and 72h.",
    inSitemap: true,
    priority: "0.9",
  },
  faq: {
    dir: "faq",
    canonicalPath: "/faq/",
    title: "Chronobox FAQ: Reversible Crypto Withdrawals, Wrench Attacks & Guardians",
    description:
      "Answers on Chronobox's 48-hour cancellation window, choosing your own reversibility vs bank fraud protection, wrench attack defense, stolen keys, audits, the Quint formal model, and guardian recovery.",
    inSitemap: true,
    priority: "0.9",
  },
  open: {
    dir: "open",
    canonicalPath: "/open/",
    title: "Open a Chronobox by Address | Chronobox by Zodiac",
    description:
      "Open and verify any Chronobox timelock vault by its Ethereum, Base, Arbitrum One, or Gnosis address directly on chain. No account and no server.",
    inSitemap: true,
    priority: "0.6",
  },
  legal: {
    dir: "legal",
    canonicalPath: "/legal/",
    title: "Legal & Imprint | Chronobox by Zodiac",
    description: "Privacy policy, terms of use, and legal imprint for Chronobox by Zodiac.",
    inSitemap: false,
    priority: "0.2",
  },
  privacy: {
    dir: "privacy",
    canonicalPath: "/privacy/",
    title: "Privacy Policy | Chronobox by Zodiac",
    description: "Chronobox has no account, no server, and no analytics. Read what stays in your browser and how optional alerts work.",
    inSitemap: false,
    priority: "0.2",
  },
  terms: {
    dir: "terms",
    canonicalPath: "/terms/",
    title: "Terms of Use | Chronobox by Zodiac",
    description: "Terms of use for the Chronobox interface by Zodiac Labs GmbH.",
    inSitemap: false,
    priority: "0.2",
  },
  imprint: {
    dir: "imprint",
    canonicalPath: "/imprint/",
    title: "Imprint | Chronobox by Zodiac",
    description: "Legal imprint for Zodiac Labs GmbH, publisher of Chronobox.",
    inSitemap: false,
    priority: "0.2",
  },
};

export const PUBLIC_PAGES = Object.keys(PAGE_META) as PublicPage[];

export type FaqSection = {
  heading: string;
  items: {
    id: string;
    question: string;
    answer: string;
  }[];
};

/**
 * Single source of truth for /faq/ UI and FAQPage JSON-LD structured data.
 */
export const FAQ_SECTIONS: FaqSection[] = [
  {
    heading: "Reversibility & cancellation window",
    items: [
      {
        id: "reverse-withdrawal",
        question: "Can I reverse or cancel an approved crypto withdrawal?",
        answer:
          "Yes. Every withdrawal from a Chronobox sits in a mandatory waiting period before it can execute: 48 hours by default, or any delay you choose from 1 hour to 90 days. Until that window ends, you (or your optional guardian) can cancel the withdrawal at once with a single transaction, and no funds leave the vault.",
      },
      {
        id: "vs-banks",
        question: "How does a two-day cancellation window compare to bank fraud protection?",
        answer:
          "Traditional banks promise reversibility but decide case by case, often giving scam victims zero help. Chronobox lets you choose your own reversibility with clear on-chain guarantees: the delay is enforced by smart contracts, nobody can bypass it, and your right to cancel before execution is absolute. Keep everyday spending in your regular wallet and put savings behind a cancellation window.",
      },
      {
        id: "need-fast",
        question: "What if I need the money fast?",
        answer:
          "Then it is in the wrong place. Keep what you spend day to day in your regular wallet and put the rest in a Chronobox behind a wait. Nobody can shorten the wait, not even you, because any exception you can use, an attacker or scammer can force you to use too.",
      },
      {
        id: "destination",
        question: "Can a withdrawal go to another address?",
        answer:
          "The Chronobox app only builds withdrawals back to your controlling wallet. The underlying Zodiac Delay contract lets your wallet queue other transactions too; the app flags anything it did not create with a clear warning, and it still waits the full delay and can be cancelled.",
      },
    ],
  },
  {
    heading: "Wrench attacks, stolen keys & recovery",
    items: [
      {
        id: "wrench-attack",
        question: "How does Chronobox protect me if somebody forces me to pay (a wrench attack)?",
        answer:
          "Physical extortion and home invasions rely on an instant payout. Even if an attacker forces you to sign a withdrawal or to hand over your hardware wallet, the on-chain time lock refuses to release the funds until the full delay expires. That removes the quick win and gives you, or an off-site guardian, days to cancel and get help.",
      },
      {
        id: "stolen-key",
        question: "What if somebody steals my key or tricks me with a drainer?",
        answer:
          "An attacker with your key can only queue a withdrawal. They cannot drain your Chronobox immediately. Optional Telegram or email alerts notify you as soon as a withdrawal is queued, giving you the full delay window to cancel it. To send an alert, our alert service must know who follows a Chronobox, and we can see that. If you do not want that, run the alert service yourself. With an optional guardian, you and your guardian can rotate to a new wallet at once so the stolen key controls nothing.",
      },
      {
        id: "thief-block",
        question: "Can a thief with my stolen key block my withdrawals?",
        answer:
          "Yes. Your wallet can cancel a queued withdrawal, so a person who has a copy of its key can cancel your withdrawals too, again and again. Your money is then locked, not stolen, and locked money is always better than stolen money. A guardian makes the lock temporary: you and your guardian move the Chronobox to a new wallet at once, and the stolen key controls nothing. Add the guardian before you need it. Adding one waits the full delay, and the thief could cancel that too.",
      },
      {
        id: "hardware-or-multisig",
        question: "Why not just use a hardware wallet or a multisig?",
        answer:
          "Use them together with Chronobox. Hardware wallets and multisigs protect the key; Chronobox protects the moment. Even the right key, or a coerced multisig quorum, still has to wait out the cancellation window. Your controlling wallet can be a hardware wallet, a Safe multisig, or an EIP-7702 smart account.",
      },
      {
        id: "lost-wallet",
        question: "What if I lose my wallet? How does guardian recovery work?",
        answer:
          "Your wallet's own backup (seed phrase or other Safe signers) still works. You can also add an optional guardian, a second device or a trusted person, and turn on recovery. If you lose your wallet, your guardian can start a recovery to a new wallet that the guardian chooses. It waits a long time first (90, 180, or 365 days, or 30 to 730 days custom), and you can stop it at once while it waits. A guardian cannot withdraw. But if you do not stop a recovery in time, the wallet your guardian chose controls your Chronobox, so choose a guardian you trust.",
      },
    ],
  },
  {
    heading: "Audits, formal model & networks",
    items: [
      {
        id: "audited-formal",
        question: "Is Chronobox audited, and is there a formal model?",
        answer:
          "Chronobox deploys no custom contracts of its own. Every vault is wired exclusively from audited contracts that have been in use for years: Safe 1.4.1 (audited by Ackee Blockchain), Zodiac Delay (audited by G0 Group), and Zodiac Roles 2.1.1 (audited by G0 Group and Omniscia). The app itself has not been audited yet. The key-control mechanism is also modeled in Quint (spec/chronobox.qnt in the GitHub repository) and checked at 48-hour and 72-hour delays against coercion and leaked-key scenarios.",
      },
      {
        id: "can-zodiac-freeze",
        question: "Can Zodiac move, upgrade, or freeze my money?",
        answer:
          "No. There is no admin key, no upgrade switch, and no backend controlling your vault. The Safe holding your funds has its owner set to the burn address (0x...dEaD), and the only way out is the time lock controlled by your wallet. If Zodiac or chrono.box disappeared tomorrow, your Chronobox would keep working identically on chain.",
      },
      {
        id: "cost-networks",
        question: "What does Chronobox cost, and which networks and tokens are supported?",
        answer:
          "Chronobox is free and MIT open-source software. You only pay the blockchain network fee to create your vault; the hosted app suggests a voluntary one-time contribution at setup that you can set to zero. Chronobox is live on Ethereum, Base, Arbitrum One, and Gnosis Chain, and holds native coins plus ETH, USDC, USDT, DAI, USDS, EURC, WBTC, cbBTC, wstETH, and any other ERC-20 token.",
      },
      {
        id: "privacy-trust",
        question: "Is Chronobox private, and why should I trust the website?",
        answer:
          "The app has no account, no KYC, no cookies, and no tracking. It reads blockchain state directly through your wallet and checks every contract invariant on chain every time you open a vault. Two things are exceptions, and you choose both. Alerts: to send one, our alert service must know who follows a Chronobox, and we can see that. Third-party services: when you switch them on, Blockscout sees your IP address and the address of your Chronobox. Every release is a reproducible static build whose build hash is shown in the footer, so anyone can rebuild and host it locally or on IPFS. On-chain vault addresses remain public on the blockchain.",
      },
    ],
  },
];

export const ALL_FAQ_ITEMS = FAQ_SECTIONS.flatMap((section) => section.items);

// Relative root base path:
// - During build-time pre-rendering, build.mjs sets ssrBase ("./" at root, "../" at depth-1).
// - In the browser, we resolve <meta name="chronobox-base"> once against initial location.href
//   so client-side History navigation works at root (chrono.box) and under subpaths (IPFS).
let ssrBase: string | null = null;
let resolvedBrowserBase: string | null = null;

export function setSsrBase(base: string | null): void {
  ssrBase = base;
}

export function rootPrefix(): string {
  if (ssrBase !== null) return ssrBase;
  if (typeof document === "undefined" || typeof location === "undefined") return "./";
  if (resolvedBrowserBase === null) {
    const raw = document.querySelector('meta[name="chronobox-base"]')?.getAttribute("content") ?? "./";
    try {
      const url = new URL(raw, location.href);
      resolvedBrowserBase = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
    } catch {
      resolvedBrowserBase = "/";
    }
  }
  return resolvedBrowserBase;
}

/** Resolve a static asset path (e.g. "zodiac-light.svg", "tokens/usdc.svg") relative to site root. */
export function assetUrl(file: string): string {
  const clean = file.replace(/^\.?\//, "");
  return `${rootPrefix()}${clean}`;
}

/** Resolve an internal clean URL for a public page (e.g. "/" or "../how-it-is-built/"). */
export function pageHref(page: PublicPage): string {
  const dir = PAGE_META[page].dir;
  const base = rootPrefix();
  return dir ? `${base}${dir}/` : base;
}

/** Parse a pathname (with optional subpath/IPFS prefix) into a public page, or null if not matched. */
export function parsePublicPathname(pathname: string): PublicPage | null {
  const base = rootPrefix();
  let rel = pathname;
  if (base.startsWith("/") && rel.startsWith(base)) {
    rel = rel.slice(base.length);
  } else {
    rel = rel.replace(/^\/+/, "");
  }
  rel = rel.replace(/index\.html$/, "").replace(/^\/+|\/+$/g, "").toLowerCase();
  if (rel === "") return "start";
  if (rel === "how-it-is-built" || rel === "technical") return "technical";
  if (rel === "faq") return "faq";
  if (rel === "open") return "open";
  if (rel === "legal") return "legal";
  if (rel === "privacy") return "privacy";
  if (rel === "terms") return "terms";
  if (rel === "imprint") return "imprint";
  return null;
}

/** Build JSON-LD structured data objects for a given public page. */
export function structuredDataFor(page: PublicPage): Record<string, unknown>[] {
  const org = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Zodiac",
    url: "https://www.zodiac.eco",
    sameAs: ["https://x.com/zodiaceco", "https://github.com/zodiaceco", REPO],
  };

  const app = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Chronobox by Zodiac",
    alternateName: "Chronobox",
    applicationCategory: "FinanceApplication",
    operatingSystem: "Web",
    url: `${SITE_ORIGIN}/`,
    image: OG_IMAGE_URL,
    description: PAGE_META.start.description,
    isAccessibleForFree: true,
    license: "https://opensource.org/licenses/MIT",
    softwareHelp: `${SITE_ORIGIN}/faq/`,
    codeRepository: REPO,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
    publisher: {
      "@type": "Organization",
      name: "Zodiac",
      url: "https://www.zodiac.eco",
    },
  };

  if (page === "start") {
    const video = {
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: "Chronobox by Zodiac: money that cannot leave in a hurry",
      description:
        "How Chronobox uses a no-owner Safe and Zodiac Delay to add a mandatory withdrawal cancellation window and optional guardian recovery to your crypto.",
      thumbnailUrl: `${SITE_ORIGIN}/chronobox-film-poster.jpg`,
      contentUrl: `${SITE_ORIGIN}/chronobox-film.mp4`,
      uploadDate: "2026-12-02",
    };
    return [app, org, video];
  }

  if (page === "faq") {
    const faq = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: ALL_FAQ_ITEMS.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: item.answer,
        },
      })),
    };
    return [faq, org];
  }

  return [
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: PAGE_META[page].title,
      description: PAGE_META[page].description,
      url: `${SITE_ORIGIN}${PAGE_META[page].canonicalPath}`,
      isPartOf: {
        "@type": "WebSite",
        name: "Chronobox by Zodiac",
        url: `${SITE_ORIGIN}/`,
      },
    },
  ];
}
