// A link to a Chronobox, the setup or the alerts page has its route in the hash (#/v/..., #/new, #/alerts/...).
// The server cannot see the hash, so it sends the page of the path, with that page already drawn in the HTML.
// This script runs before the first paint and marks such a link. styles.css then hides the drawn page,
// and src/main.tsx shows the right one. Without this, the start page would show for a moment first.
// It is a file of its own because the Content Security Policy allows no inline script.
if (location.hash.slice(0, 2) === "#/") document.documentElement.classList.add("hash-route");
