import { render } from "preact";
import { App } from "./app.tsx";
import "./styles.css";

const root = document.getElementById("app")!;
root.replaceChildren();
render(<App />, root);
// static/hash-route.js hid the page drawn in the HTML. The right page is drawn now.
document.documentElement.classList.remove("hash-route");
