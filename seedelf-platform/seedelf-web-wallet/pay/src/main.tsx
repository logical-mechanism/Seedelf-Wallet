// The pay page's start. Inside another site's frame it shows nothing: a page
// that moves money mustn't be dressed up by one (the build's CSP can't say
// `frame-ancestors` from a meta tag).

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "virtual:wallet-tokens.css";

import { startI18n } from "../../extension/src/i18n";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (window.top === window.self && root) {
  // The browser's language when it's one the page has, else English: the wallet's own choice, with nothing stored.
  await startI18n();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
