import { render } from "preact";
import { App } from "./App";
import { host } from "./host";
import "./styles.css";
import { initLang } from "./i18n";
import { initTheme } from "./theme";
import { parse } from "./router";
import { DossierPage } from "./views/DossierPage";
import { DictationLayer } from "./views/Dictation";
import { SettingsPage } from "./views/SettingsPage";

initTheme();
initLang();

// In the macOS app the window has no title bar: the page leaves room for the traffic lights.
if (host.platform === "darwin") {
  document.documentElement.classList.add("desktop-mac");
  const zoom = () => document.documentElement.style.setProperty("--zoom", String(host.zoom?.() || 1));
  zoom();
  addEventListener("resize", zoom);
}

// A dossier or settings window needs none of the app's own loading (sessions, spaces, decisions).
const route = parse(location.pathname);
render(
  <>
    {route.page === "dossier" ? <DossierPage id={route.id} name={route.name} /> : route.page === "settings" && host.openSettings ? <SettingsPage section={route.section} /> : <App />}
    <DictationLayer />
  </>,
  document.getElementById("app")!,
);
