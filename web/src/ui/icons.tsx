import { createUniqueId } from "solid-js";
import { accentFolder, FOLDER_COLORS, FOLDER_GLYPHS } from "../folders";
import type { JSX } from "@solidjs/web";

type P = { size?: number; class?: string };

const I = (d: () => JSX.Element, sw = 1.7) => (p: P) => (
  <svg
    class={p.class}
    width={p.size ?? 16}
    height={p.size ?? 16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={sw}
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {d()}
  </svg>
);

export const IconBack = I(() => <path d="M15 18l-6-6 6-6" />, 2);
export const IconForward = I(() => <path d="M9 18l6-6-6-6" />, 2);
export const IconArrowLeft = I(() => <path d="M19 12H5M11 6l-6 6 6 6" />, 2);
export const IconArrowRight = I(() => <path d="M5 12h14M13 6l6 6-6 6" />, 2);
export const IconArrowUp = I(() => <path d="M12 19V5M6 11l6-6 6 6" />, 2);
export const IconArrowDown = I(() => <path d="M12 5v14M6 13l6 6 6-6" />, 2);
export const IconChevronDown = I(() => <path d="M6 9l6 6 6-6" />, 2);
export const IconRefresh = I(() => <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>);
export const IconHome = I(() => <><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /></>);
export const IconDocs = I(() => <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h6" /></>);
export const IconDownloads = I(() => <><circle cx="12" cy="12" r="9" /><path d="M12 7v9M8 12l4 4 4-4" /></>);
export const IconPictures = I(() => <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 16l-5-5-9 9" /></>);
export const IconMusic = I(() => <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>);
export const IconVideos = I(() => <><rect x="2" y="5" width="15" height="14" rx="2" /><path d="M17 10l5-3v10l-5-3" /></>);
export const IconDesktop = I(() => <><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></>);
export const IconComputer = I(() => <><rect x="3" y="4" width="18" height="12" rx="1.5" /><path d="M2 20h20" /></>);
export const IconFolder = I(() => <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />);
export const IconGear = I(() => <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
export const IconLogs = I(() => <><path d="M4 6h16M4 10h16M4 14h10M4 18h7" /></>);
export const IconTmp = I(() => <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const IconTrash = I(() => <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>);
export const IconNewFolder = I(() => <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M12 11v5M9.5 13.5h5" /></>);
export const IconUpload = I(() => <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const IconShare = I(() => <><path d="M12 15V3M7 8l5-5 5 5" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>);
export const IconGrid = I(() => <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>);
export const IconList = I(() => <><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r=".8" fill="currentColor" /><circle cx="4.5" cy="12" r=".8" fill="currentColor" /><circle cx="4.5" cy="18" r=".8" fill="currentColor" /></>);
export const IconSearch = I(() => <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>, 2);
export const IconSliders = I(() => <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>);
export const IconSave = I(() => <><path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" /><path d="M7 3v5h8V3M7 21v-7h10v7" /></>);
export const IconOpen = I(() => <path d="M14 3h7v7M21 3l-9 9M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" />);
export const IconPrompt = I(() => <path d="M5 8l4 4-4 4M12 16h7" />, 2);
export const IconCopy = I(() => <><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>);
export const IconCut = I(() => <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" /></>);
export const IconPaste = I(() => <><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4V3h6v1M9 10h6M9 14h6" /></>);
export const IconRename = I(() => <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></>);
export const IconDownload = I(() => <><path d="M12 4v12M7 11l5 5 5-5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const IconRestore = I(() => <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>);
export const IconEye = I(() => <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>);
export const IconSun = I(() => <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>);
export const IconMoon = I(() => <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />);
export const IconAuto = I(() => <><circle cx="12" cy="12" r="9" /><path d="M12 3v18" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" /></>);
export const IconPower = I(() => <><path d="M12 3v9" /><path d="M6.3 6.3a8 8 0 1 0 11.4 0" /></>, 2);
export const IconInfo = I(() => <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.01" /></>, 2);
export const IconPlus = I(() => <path d="M12 5v14M5 12h14" />, 2);
export const IconFullscreen = I(() => <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);

/** Rounded-square app tile with a gradient, like desktop OS app icons. */
function Tile(p: P & { from: string; to: string; children: JSX.Element; stroke?: string }) {
  const id = createUniqueId();
  return (
    <svg class={p.class} width={p.size ?? 48} height={p.size ?? 48} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={p.from} />
          <stop offset="1" stop-color={p.to} />
        </linearGradient>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fff" stop-opacity=".35" />
          <stop offset=".5" stop-color="#fff" stop-opacity="0" />
        </linearGradient>
      </defs>
      <rect x="6" y="6" width="88" height="88" rx="21" fill={`url(#g${id})`} />
      <rect x="6" y="6" width="88" height="88" rx="21" fill={`url(#s${id})`} />
      <rect x="6.5" y="6.5" width="87" height="87" rx="20.5" fill="none" stroke={p.stroke ?? "#000"} stroke-opacity=".12" />
      {p.children}
    </svg>
  );
}

/** the accent color's shades, for the system's own icons (Files, Apps…) */
const accentShades = accentFolder;

export function FilesAppIcon(p: P) {
  return (
    <Tile {...p} from={accentShades().back[0]} to={accentShades().back[1]}>
      <path d="M24 36a5 5 0 0 1 5-5h13l5 5h24a5 5 0 0 1 5 5v25a5 5 0 0 1-5 5H29a5 5 0 0 1-5-5z" fill="#fff" opacity=".95" />
      <path d="M24 44h52v22a5 5 0 0 1-5 5H29a5 5 0 0 1-5-5z" fill="#fff" opacity=".82" />
    </Tile>
  );
}

export function TerminalAppIcon(p: P) {
  return (
    <Tile {...p} from="#3b3f4a" to="#14161b" stroke="#fff">
      <rect x="18" y="22" width="64" height="56" rx="8" fill="#0b0d12" stroke="#ffffff22" />
      <path d="M29 41l10 8-10 8" stroke="#5ee38f" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M45 59h18" stroke="#e7eaf0" stroke-width="5" stroke-linecap="round" />
    </Tile>
  );
}

export function EditorAppIcon(p: P) {
  return (
    <Tile {...p} from="#ffffff" to="#e9e9ee">
      <path d="M30 30h40M30 42h40M30 54h28M30 66h34" stroke="#b5b7c0" stroke-width="4" stroke-linecap="round" />
      <path d="M62 76l20-20 6 6-20 20H62z" fill="#ff9f0a" />
      <path d="M82 56l3-3a3 3 0 0 1 4 0l2 2a3 3 0 0 1 0 4l-3 3z" fill="#ff6b3d" />
    </Tile>
  );
}

export function AboutAppIcon(p: P) {
  return (
    <Tile {...p} from="#9aa3b5" to="#4f5666" stroke="#fff">
      <rect x="28" y="28" width="44" height="44" rx="7" fill="#1d2029" />
      <rect x="37" y="37" width="26" height="26" rx="3" fill="#9b87ff" />
      <path d="M36 20v8M50 20v8M64 20v8M36 72v8M50 72v8M64 72v8M20 36h8M20 50h8M20 64h8M72 36h8M72 50h8M72 64h8" stroke="#e9ecf3" stroke-width="4" stroke-linecap="round" />
    </Tile>
  );
}

export function TrashIcon(p: P & { full?: boolean }) {
  const id = createUniqueId();
  return (
    <svg class={p.class} width={p.size ?? 48} height={p.size ?? 48} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`t${id}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#c9ced8" stop-opacity=".75" />
          <stop offset=".5" stop-color="#f4f6fa" stop-opacity=".85" />
          <stop offset="1" stop-color="#b8bec9" stop-opacity=".75" />
        </linearGradient>
      </defs>
      {p.full && (
        <g>
          <path d="M32 30l10-14 14 6 14-8 6 16z" fill="#fff" stroke="#c8ccd4" />
          <path d="M40 28l22-8 4 10z" fill="#e8f0ff" stroke="#b9c3d6" />
        </g>
      )}
      <path d="M22 26h56l-6 62a6 6 0 0 1-6 5H34a6 6 0 0 1-6-5z" fill={`url(#t${id})`} stroke="#8d95a3" stroke-opacity=".6" />
      <ellipse cx="50" cy="26" rx="28" ry="5" fill="#dfe3ea" stroke="#8d95a3" stroke-opacity=".6" />
      <path d="M38 38l2 46M50 38v46M62 38l-2 46" stroke="#8d95a3" stroke-opacity=".55" stroke-width="2" />
    </svg>
  );
}

/** A folder, in one of the folder colors, with an optional icon drawn on it. */
export function FolderIcon(p: P & { color?: string; glyph?: string }) {
  const id = createUniqueId();
  const c = () => FOLDER_COLORS[p.color ?? ""] ?? accentFolder();
  const glyph = () => (p.glyph ? FOLDER_GLYPHS[p.glyph]?.d : undefined);
  return (
    <svg class={p.class} width={p.size ?? 48} height={p.size ?? 48} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`b${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={c().back[0]} />
          <stop offset="1" stop-color={c().back[1]} />
        </linearGradient>
        <linearGradient id={`f${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={c().front[0]} />
          <stop offset="1" stop-color={c().front[1]} />
        </linearGradient>
      </defs>
      <path d="M8 26a6 6 0 0 1 6-6h22l7 7h43a6 6 0 0 1 6 6v45a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill={`url(#b${id})`} />
      <path d="M8 36a5 5 0 0 1 5-5h74a5 5 0 0 1 5 5v42a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill={`url(#f${id})`} />
      <path d="M8 36a5 5 0 0 1 5-5h74a5 5 0 0 1 5 5" fill="none" stroke="#fff" stroke-opacity=".5" />
      {glyph() && (
        <path d={glyph()} fill="none" stroke={c().glyph} stroke-opacity=".75" stroke-width={(p.size ?? 48) < 24 ? 5 : 3} stroke-linecap="round" stroke-linejoin="round" />
      )}
    </svg>
  );
}

const extColor: Record<string, string> = {
  sh: "#34c759", bash: "#34c759", py: "#ffcc00", js: "#f5c400", ts: "#3178c6", go: "#00add8", rs: "#dea584",
  json: "#ff9500", yml: "#ff2d55", yaml: "#ff2d55", toml: "#ff2d55", conf: "#8e8e93", cfg: "#8e8e93", ini: "#8e8e93",
  md: "#5856d6", txt: "#8e8e93", log: "#636366", html: "#ff6b35", css: "#5e5ce6", csv: "#30b158", xml: "#ff9500",
  png: "#af52de", jpg: "#af52de", jpeg: "#af52de", gif: "#af52de", svg: "#af52de", webp: "#af52de",
  zip: "#a2845e", gz: "#a2845e", tar: "#a2845e", xz: "#a2845e", "7z": "#a2845e", deb: "#ff3b30", rpm: "#ff3b30",
  pdf: "#ff3b30", mp3: "#ff2d55", mp4: "#5856d6", iso: "#636366",
};

export function DocIcon(p: P & { name: string }) {
  const id = createUniqueId();
  const ext = () => (p.name.lastIndexOf(".") > 0 ? p.name.slice(p.name.lastIndexOf(".") + 1).toLowerCase() : "");
  const label = () => ext().slice(0, 4).toUpperCase();
  return (
    <svg class={p.class} width={p.size ?? 48} height={p.size ?? 48} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`d${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#ffffff" />
          <stop offset="1" stop-color="#eef0f4" />
        </linearGradient>
      </defs>
      <path d="M22 8h40l20 20v60a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4V12a4 4 0 0 1 4-4z" fill={`url(#d${id})`} stroke="#000" stroke-opacity=".14" />
      <path d="M62 8v16a4 4 0 0 0 4 4h16" fill="#e3e6ec" stroke="#000" stroke-opacity=".14" />
      {label() ? (
        <>
          <rect x="24" y="62" width="52" height="18" rx="4" fill={extColor[ext()] ?? "#8e8e93"} />
          <text x="50" y="75.5" text-anchor="middle" font-size="12" font-weight="700" font-family="Inter Variable, system-ui, sans-serif" fill="#fff">
            {label()}
          </text>
        </>
      ) : (
        <path d="M30 42h40M30 50h40M30 58h28" stroke="#c7cad2" stroke-width="3" stroke-linecap="round" />
      )}
    </svg>
  );
}

/** Small brand mark used in the menu bar and the login screen. */
/** Desktop Ultra's logo: the mark on its violet tile (the favicon is the same) */
export function BrandIcon(p: P) {
  return (
    <Tile {...p} from="#9a80ff" to="#5a38e6" stroke="#fff">
      <rect x="27" y="27" width="20" height="20" rx="6" fill="#fff" />
      <rect x="53" y="27" width="20" height="20" rx="10" fill="#fff" opacity=".75" />
      <rect x="27" y="53" width="20" height="20" rx="10" fill="#fff" opacity=".75" />
      <rect x="53" y="53" width="20" height="20" rx="6" fill="#fff" opacity=".5" />
    </Tile>
  );
}

export function LogoMark(p: P) {
  return (
    <svg class={p.class} width={p.size ?? 16} height={p.size ?? 16} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="2" width="9" height="9" rx="2.6" fill="currentColor" />
      <rect x="13" y="2" width="9" height="9" rx="4.5" fill="currentColor" opacity=".7" />
      <rect x="2" y="13" width="9" height="9" rx="4.5" fill="currentColor" opacity=".7" />
      <rect x="13" y="13" width="9" height="9" rx="2.6" fill="currentColor" opacity=".45" />
    </svg>
  );
}

export const IconLock = I(() => <><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
export const IconKey = I(() => <><circle cx="8" cy="15.5" r="4" /><path d="M10.9 12.6L19.5 4M16 7.5l2.5 2.5M13.8 9.7l2 2" /></>);
export const IconUnlock = I(() => <><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 7.7-1.5" /></>);
export const IconPlay = I(() => <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke-linejoin="round" />, 1.4);
export const IconStop = I(() => <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" />, 1.4);
export const IconWarning = I(() => <><path d="M12 4l9 16H3z" /><path d="M12 10v4.5M12 17.5v.01" /></>);
export const IconFollow = I(() => <><path d="M12 4v13" /><path d="M6 12l6 6 6-6" /><path d="M5 21h14" /></>);

export function PreviewAppIcon(p: P) {
  return (
    <Tile {...p} from="#ffa26b" to="#e2456f" stroke="#fff">
      <rect x="24" y="28" width="52" height="44" rx="7" fill="none" stroke="#fff" stroke-width="6" />
      <circle cx="61" cy="41" r="5.5" fill="#fff" />
      <path d="M29 67l14-15 10 10 7-6 13 11" fill="none" stroke="#fff" stroke-width="5.5" stroke-linejoin="round" stroke-linecap="round" />
    </Tile>
  );
}

export function ServicesAppIcon(p: P) {
  return (
    <Tile {...p} from="#4fd1c5" to="#0f8a83" stroke="#fff">
      <circle cx="50" cy="50" r="17" fill="none" stroke="#fff" stroke-width="7" />
      <path
        d="M50 22v8M50 70v8M22 50h8M70 50h8M30.2 30.2l5.7 5.7M64.1 64.1l5.7 5.7M30.2 69.8l5.7-5.7M64.1 35.9l5.7-5.7"
        stroke="#fff"
        stroke-width="8"
        stroke-linecap="round"
      />
      <circle cx="50" cy="50" r="6" fill="#d9fffb" />
    </Tile>
  );
}

export function TasksAppIcon(p: P) {
  return (
    <Tile {...p} from={accentShades().back[0]} to={accentShades().back[1]} stroke="#fff">
      <circle cx="50" cy="52" r="27" fill="#fff" />
      <path d="M50 36v17l11 7" fill="none" stroke={accentShades().back[1]} stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M27 24l-8 8M73 24l8 8" stroke="#fff" stroke-width="7" stroke-linecap="round" />
    </Tile>
  );
}

export function ActivityAppIcon(p: P) {
  return (
    <Tile {...p} from="#33364a" to="#13141c" stroke="#fff">
      <path d="M20 64h56M20 46h56M20 28h56" stroke="#ffffff" stroke-opacity=".08" stroke-width="2" />
      <path
        d="M18 58h14l7-20 10 34 9-26 6 12h18"
        fill="none"
        stroke={accentShades().front[0]}
        stroke-width="6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </Tile>
  );
}

export function LogsAppIcon(p: P) {
  return (
    <Tile {...p} from="#ffc15e" to="#f08a24">
      <rect x="24" y="20" width="52" height="62" rx="8" fill="#fffaf0" />
      <path d="M33 34h26M33 45h34M33 56h22M33 67h30" stroke="#d9a35b" stroke-width="5" stroke-linecap="round" />
      <circle cx="68" cy="34" r="4" fill="#f0443a" />
    </Tile>
  );
}

export function UsersAppIcon(p: P) {
  return (
    <Tile {...p} from="#ffb86b" to="#e8622c" stroke="#fff">
      <circle cx="62" cy="38" r="11" fill="#ffe3c9" />
      <path d="M44 74c0-11 8-19 18-19s18 8 18 19z" fill="#ffe3c9" />
      <circle cx="40" cy="42" r="13" fill="#fff" />
      <path d="M18 78c0-13 10-22 22-22s22 9 22 22z" fill="#fff" />
    </Tile>
  );
}

export function NetworkAppIcon(p: P) {
  return (
    <Tile {...p} from="#5ab0ff" to="#1f5fd6" stroke="#fff">
      <circle cx="50" cy="50" r="27" fill="none" stroke="#fff" stroke-width="5" />
      <ellipse cx="50" cy="50" rx="12" ry="27" fill="none" stroke="#fff" stroke-width="4.5" />
      <path d="M24 41h52M24 59h52" stroke="#fff" stroke-width="4.5" />
    </Tile>
  );
}

export function DisksAppIcon(p: P) {
  return (
    <Tile {...p} from="#c3c8d4" to="#6b7283" stroke="#fff">
      <rect x="20" y="28" width="60" height="44" rx="9" fill="#2a2e38" />
      <rect x="20" y="28" width="60" height="22" rx="9" fill="#3a3f4c" />
      <path d="M30 61h26" stroke="#5e6475" stroke-width="4" stroke-linecap="round" />
      <circle cx="69" cy="61" r="4" fill="#5ee38f" />
    </Tile>
  );
}

export function SettingsAppIcon(p: P) {
  return (
    <Tile {...p} from="#8f96a8" to="#3d4352" stroke="#fff">
      <path
        d="M46 18h8l2 9 7 3 8-5 6 6-5 8 3 7 9 2v8l-9 2-3 7 5 8-6 6-8-5-7 3-2 9h-8l-2-9-7-3-8 5-6-6 5-8-3-7-9-2v-8l9-2 3-7-5-8 6-6 8 5 7-3z"
        fill="#eef0f5"
      />
      <circle cx="50" cy="50" r="12" fill="#7d68ff" />
      <circle cx="50" cy="50" r="5" fill="#eef0f5" />
    </Tile>
  );
}

export const IconUser = I(() => <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" /></>);
export const IconGroup = I(() => <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.9 2.9-7 6.5-7s6.5 3.1 6.5 7" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 13.5c2.2.8 3.5 3.3 3.5 6.5" /></>);

export function CodeAppIcon(p: P) {
  return (
    <Tile {...p} from="#2b2d42" to="#111220" stroke="#fff">
      <path d="M38 34L22 50l16 16" fill="none" stroke={accentShades().front[0]} stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M62 34l16 16-16 16" fill="none" stroke={accentShades().front[0]} stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M55 28L45 72" stroke="#5ee6a0" stroke-width="6" stroke-linecap="round" />
    </Tile>
  );
}

export function AppsAppIcon(p: P) {
  return (
    <Tile {...p} from={accentShades().back[0]} to={accentShades().back[1]} stroke="#fff">
      {[30, 46, 62].flatMap((y) => [30, 46, 62].map((x) => <rect x={x} y={y} width="10" height="10" rx="3" fill="#fff" opacity={x === 46 && y === 46 ? 1 : 0.9} />))}
    </Tile>
  );
}

export function UpdatesAppIcon(p: P) {
  return (
    <Tile {...p} from="#f4f5f8" to="#c9cdd8" stroke="#fff">
      <circle cx="50" cy="50" r="27" fill="none" stroke={accentShades().back[1]} stroke-width="7" stroke-dasharray="130 40" stroke-linecap="round" transform="rotate(-62 50 50)" />
      <path d="M50 36v26M39 52l11 11 11-11" fill="none" stroke={accentShades().front[0]} stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
    </Tile>
  );
}

export function PackagesAppIcon(p: P) {
  return (
    <Tile {...p} from="#e9c28f" to="#b07a3e" stroke="#fff">
      <path d="M50 22l28 13v30L50 78 22 65V35z" fill="#f6dcb4" />
      <path d="M22 35l28 13 28-13" fill="none" stroke="#c99257" stroke-width="2.5" stroke-linejoin="round" />
      <path d="M50 48v30" stroke="#c99257" stroke-width="2.5" />
      <path d="M36 28.5l28 13v10" fill="none" stroke={accentShades().front[0]} stroke-width="7" stroke-linejoin="round" />
    </Tile>
  );
}

export function ContainersAppIcon(p: P) {
  const box = (x: number, y: number, fill: string) => (
    <g>
      <rect x={x} y={y} width="26" height="16" rx="2.5" fill={fill} />
      {[6, 11, 16, 21].map((d) => (
        <path d={`M${x + d} ${y + 3.5}v9`} stroke="#000" stroke-opacity="0.18" stroke-width="1.6" stroke-linecap="round" />
      ))}
    </g>
  );
  return (
    <Tile {...p} from="#2f3a52" to="#151b2b" stroke="#fff">
      {box(23, 56, "#8f9bb3")}
      {box(51, 56, accentShades().front[0])}
      {box(37, 38, accentShades().back[0])}
      <path d="M18 74h64" stroke="#5b6782" stroke-width="3" stroke-linecap="round" />
    </Tile>
  );
}

export function GenericAppIcon(p: P) {
  return (
    <Tile {...p} from="#5ee6a0" to="#139a64" stroke="#fff">
      <path
        d="M30 36h12a8 8 0 1 1 16 0h12v12a8 8 0 1 0 0 16v12H58a8 8 0 1 0-16 0H30V64a8 8 0 1 1 0-16z"
        fill="#fff"
      />
    </Tile>
  );
}

/** Date & Time (the clock and calendar widgets, the Date & Time settings) */
export function ClockAppIcon(p: P) {
  return (
    <Tile {...p} from="#fdfdff" to="#dcdce4">
      <circle cx="50" cy="50" r="31" fill="#1b1b22" />
      <path d="M50 24v5M50 71v5M24 50h5M71 50h5" stroke="#fff" stroke-width="3.5" stroke-linecap="round" />
      <path d="M50 50V33M50 50l11 8" stroke="#fff" stroke-width="5" stroke-linecap="round" />
      <circle cx="50" cy="50" r="3.5" fill="#ff8a3d" />
    </Tile>
  );
}

export const IconInterfaces = I(() => <><rect x="4" y="9" width="16" height="10" rx="2" /><path d="M8 9V5h8v4M8 13v2M12 13v2M16 13v2" /></>);
export const IconPorts = I(() => <><circle cx="6" cy="12" r="2" /><circle cx="18" cy="6" r="2" /><circle cx="18" cy="18" r="2" /><path d="M8 11l8-4M8 13l8 4" /></>);
export const IconShield = I(() => <><path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z" /><path d="M9 12l2.2 2.2L15.5 10" /></>);
export const IconBox = I(() => <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>);
export const IconLayers = I(() => <><path d="M12 4l9 4.5-9 4.5-9-4.5z" /><path d="M3 12.5l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5" /></>);
export const IconCylinder = I(() => <><ellipse cx="12" cy="6" rx="7" ry="2.8" /><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8" /></>);
export const IconStack = I(() => <><rect x="4" y="4" width="16" height="5" rx="1.5" /><rect x="4" y="10.5" width="16" height="5" rx="1.5" /><rect x="4" y="17" width="16" height="3.5" rx="1.5" /><path d="M7.5 6.5h.01M7.5 13h.01" /></>);
export const IconCompass = I(() => <><circle cx="12" cy="12" r="8.5" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></>);
export const IconCheck = I(() => <path d="M5 12.5l4.5 4.5L19 7.5" />);
export const IconPencil = I(() => <><path d="M15 5l4 4L9 19H5v-4z" /><path d="M13 7l4 4" /></>);
