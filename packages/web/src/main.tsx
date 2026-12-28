import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { keepSubscribed, stopPush } from "./api/push";
import { PORTA_BASE_PATH } from "./basePath";
import "./index.css";
import { isPhone } from "./utils/isPhone";
import App from "./App";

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
