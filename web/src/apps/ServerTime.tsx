// Date & Time settings for the server itself: its clock, its time zone
// (changed with administrative access) and whether a time server keeps it
// right. Scheduled jobs, logs and programs on the server use its zone.
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, type ServerClock } from "../api";
import { withAdmin } from "../admin";
import { session, uiPrefs } from "../state";
import { Group, Row, Sheet, TextInput } from "../ui/form";
import { toast } from "../ui/overlays";

const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneLabel = (z: string) => z.replaceAll("_", " ").replaceAll("/", " / ");

function offsetText(seconds: number) {
  if (!seconds) return "UTC";
  const s = Math.abs(seconds);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  return `UTC${seconds < 0 ? "−" : "+"}${hh}:${mm}`;
}

/** "GMT+1" for a zone, from the browser's own time zone data */
function zoneOffset(zone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date());
    return parts.find((p) => p.type === "timeZoneName")?.value.replace("GMT", "UTC").replace(/^UTC\+0$/, "UTC") ?? "";
  } catch {
    return "";
  }
}

export function ServerTime() {
  const [clock, setClock] = createSignal<ServerClock | null>(null);
  const [error, setError] = createSignal("");
  const [picking, setPicking] = createSignal(false);
  // the server's clock minus this device's, so the time can tick locally
  let skew = 0;
  const [tick, setTick] = createSignal(Date.now());

  async function load() {
    try {
      const sent = Date.now();
      const c = await api.serverClock();
      skew = c.now - (sent + Date.now()) / 2;
      setClock(c);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  onSettled(() => {
    load();
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  });

  const serverNow = () => {
    const c = clock();
    if (!c) return "";
    const opts: Intl.DateTimeFormatOptions = {
      weekday: "short", month: "short", day: "numeric",
      hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", second: "2-digit",
      hourCycle: uiPrefs.clock24 ? "h23" : "h12",
    };
    const at = new Date(tick() + skew);
    try {
      return new Intl.DateTimeFormat("en", { ...opts, timeZone: c.zone }).format(at);
    } catch {
      // a zone the browser doesn't know: shift by the server's offset instead
      return new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" }).format(new Date(at.getTime() + c.offset * 1000));
    }
  };

  const sync = () => {
    const c = clock();
    if (c?.ntp == null) return null;
    if (!c.ntp) return "Off: the time is only as right as the server's own clock";
    return c.synced ? "On, synchronized with a time server" : "On, not synchronized yet";
  };

  return (
    <>
      <Group title={`Server time${session()?.hostname ? ` on ${session()!.hostname}` : ""}`} note={error() || undefined}>
        <Row label="Date and time" hint="Scheduled jobs, logs and programs on the server use this time.">
          <span class="server-clock">{serverNow()}</span>
        </Row>
        <Row label="Time zone" hint={clock() ? `${zoneLabel(clock()!.zone)} · ${clock()!.abbr} (${offsetText(clock()!.offset)})` : undefined}>
          <button class="btn btn-small" disabled={!clock()} onClick={() => setPicking(true)}>
            Change…
          </button>
        </Row>
        <Show when={sync()}>
          <Row label="Set time automatically" hint={sync()!} />
        </Show>
      </Group>
      <Show when={picking() && clock()}>
        <ZonePicker
          current={clock()!.zone}
          onClose={() => setPicking(false)}
          onDone={(zone) => {
            setPicking(false);
            toast(`The server's time zone is now ${zoneLabel(zone)}`);
            load();
          }}
        />
      </Show>
    </>
  );
}

function ZonePicker(props: { current: string; onClose: () => void; onDone: (zone: string) => void }) {
  const [zones, setZones] = createSignal<string[]>([]);
  const [query, setQuery] = createSignal("");
  const [chosen, setChosen] = createSignal(props.current);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  onSettled(() => {
    api.timeZones().then(
      (r) => {
        setZones(r.zones);
        requestAnimationFrame(() => document.querySelector(".tz-item.selected")?.scrollIntoView({ block: "center" }));
      },
      (e) => setError(String(e?.message ?? e))
    );
  });

  const shown = createMemo(() => {
    const words = query().toLowerCase().replaceAll("_", " ").split(/\s+/).filter(Boolean);
    return zones().filter((z) => {
      const name = z.toLowerCase().replaceAll("_", " ");
      return words.every((w) => name.includes(w));
    });
  });

  async function submit() {
    if (chosen() === props.current) return props.onClose();
    setBusy(true);
    setError("");
    try {
      const ok = await withAdmin(async () => {
        await api.setTimeZone(chosen());
        return true;
      });
      if (ok) props.onDone(chosen());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Server time zone" confirm="Change" busy={busy()} error={error()} onCancel={props.onClose} onSubmit={submit}>
      <TextInput value={query()} onInput={setQuery} placeholder="Search a city or region" autofocus />
      <Show when={deviceZone && deviceZone !== props.current && zones().includes(deviceZone)}>
        <button type="button" class="btn btn-small tz-device" onClick={() => setChosen(deviceZone)}>
          Use this device's time zone ({zoneLabel(deviceZone)})
        </button>
      </Show>
      <div class="tz-list" role="listbox" aria-label="Time zones">
        <For each={shown()} keyed={(z) => z}>
          {(z) => (
            <button
              type="button"
              role="option"
              aria-selected={chosen() === z() ? "true" : "false"}
              class={["tz-item", { selected: chosen() === z() }]}
              onClick={() => setChosen(z())}
              onDblClick={() => (setChosen(z()), submit())}
            >
              <span>{zoneLabel(z())}</span>
              <span class="tz-offset">{zoneOffset(z())}</span>
            </button>
          )}
        </For>
        <Show when={zones().length && !shown().length}>
          <p class="tz-empty">No time zone matches “{query()}”.</p>
        </Show>
      </div>
      <p class="field-hint">Selected: {zoneLabel(chosen())}. Changing it needs administrative access.</p>
    </Sheet>
  );
}
