import { Match, onSettled, Switch } from "solid-js";
import { render } from "@solidjs/web";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { api, onUnauthorized } from "./api";
import { session, setLinkToken, setSession } from "./state";
import { closeAllWindows } from "./wm/store";
import { reloadIfOutdated } from "./ui/reload";
import Login from "./Login";
import Desktop from "./Desktop";
import "./styles.css";

function App() {
  onSettled(() => {
    // a restart of the service ends every session, an update included
    onUnauthorized(() => {
      closeAllWindows();
      setSession(null);
      reloadIfOutdated();
    });
    // Sign-in link (desktop-ultra login): take the token out of the address
    // bar at once, then let the lock screen ask for confirmation. Also when
    // the link is pasted into a tab that is already open (hash change only).
    const takeLink = () => {
      const link = location.hash.match(/^#login=([A-Za-z0-9_-]{20,100})$/);
      if (!link) return false;
      history.replaceState(null, "", location.pathname + location.search);
      setLinkToken(link[1]);
      setSession(null);
      return true;
    };
    if (!takeLink()) api.session().then(setSession, () => setSession(null));
    window.addEventListener("hashchange", takeLink);

    // Keep the session alive while the tab is open (the daemon closes
    // sessions idle for longer than -idle-timeout).
    const ping = setInterval(() => {
      if (session()) api.session().catch(() => {});
    }, 2 * 60 * 1000);
    return () => {
      clearInterval(ping);
      window.removeEventListener("hashchange", takeLink);
    };
  });

  return (
    <Switch>
      <Match when={session() === undefined}>
        <div class="boot" />
      </Match>
      <Match when={session() === null}>
        <Login />
      </Match>
      <Match when={session()}>
        <Desktop />
      </Match>
    </Switch>
  );
}

render(() => <App />, document.getElementById("root")!);
