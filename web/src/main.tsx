import { render } from "preact";
import { App } from "./App";
import { host } from "./host";
import "./styles.css";
import { initLang } from "./i18n";
import { initTheme } from "./theme";
import { parse } from "./router";
import { DossierPage } from "./views/DossierPage";

initTheme();
initLang();

// In the macOS app the window has no title bar: the page leaves room for the traffic lights.
if (host.platform === "darwin") document.documentElement.classList.add("desktop-mac");

// A dossier window needs none of the app's own loading (sessions, limits, spaces): only the dossier.
const route = parse(location.pathname);
render(route.page === "dossier" ? <DossierPage id={route.id} name={route.name} /> : <App />, document.getElementById("app")!);
