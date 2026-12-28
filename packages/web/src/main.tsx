import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { keepSubscribed, stopPush } from "./api/push";
import { PORTA_BASE_PATH } from "./basePath";
import styles from "./index.css?inline";
import { isPhone } from "./utils/isPhone";
import App from "./App";

// Keep the layout in the same versioned file as the app. A stale page or
// service worker must not be able to load React but miss its stylesheet.
const style = document.createElement("style");
style.textContent = styles;
document.head.append(style);
if (import.meta.hot) {
  import.meta.hot.accept("./index.css?inline", (updated) => {
    if (updated) style.textContent = updated.default;
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter basename={PORTA_BASE_PATH}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

(isPhone() ? keepSubscribed() : stopPush()).catch((err) => {
  console.warn("Porta could not check the notifications:", err);
});
