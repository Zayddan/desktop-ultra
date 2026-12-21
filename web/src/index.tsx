// The language is settled before any of the interface is loaded, so texts
// and date formats computed when a module loads are in that language too.
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";
import { cachedLanguage, setupLocale } from "./i18n";

setupLocale(cachedLanguage()).then(() => import("./app"));
