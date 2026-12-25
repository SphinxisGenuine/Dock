import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/theme.css";
import { App } from "./App";
import { QuickNoteWindow } from "./components/QuickNoteWindow";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

const params = new URLSearchParams(window.location.search);
const isQuickNote =
  params.get("mode") === "quick-note" || window.location.hash === "#quick-note";

createRoot(rootEl).render(
  <StrictMode>
    {isQuickNote ? <QuickNoteWindow /> : <App />}
  </StrictMode>
);
