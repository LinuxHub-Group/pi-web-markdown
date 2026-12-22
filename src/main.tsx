import { createRoot } from "react-dom/client";
import "@fontsource/noto-sans-mono/400.css";
import "@fontsource/noto-sans-mono/700.css";
import "katex/dist/katex.min.css";
import "./styles/globals.css";
import "./styles/settings.css";
import "./styles/sidebar.css";
import "./styles/app.css";
import { I18nProvider } from "@/hooks/useI18n";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
