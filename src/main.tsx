import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

const LazyApp = lazy(() =>
  import("./App").then((m) => ({ default: m.App }))
);
const LazyQuickNoteWindow = lazy(() =>
  import("./components/QuickNoteWindow").then((m) => ({ default: m.QuickNoteWindow }))
);

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

const params = new URLSearchParams(window.location.search);
const isQuickNote =
  params.get("mode") === "quick-note" || window.location.hash === "#quick-note";

createRoot(rootEl).render(
  <StrictMode>
    <Suspense fallback={null}>
      {isQuickNote ? <LazyQuickNoteWindow /> : <LazyApp />}
    </Suspense>
  </StrictMode>
);
