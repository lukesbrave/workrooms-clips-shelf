// Clips shelf: every clip BraveBrand has made, filed in a folder per long video, each tagged Draft, Scheduled or
// Published, with the folder's DM keyword.
//
// Data: the Canvas of the "Clips shelf data" channel, written from content-workshop tools/clips-feed.py (the content
// library's clip sets + Social studio posts). This plugin copies the feed into that Canvas itself when it runs on
// Brave-HQ (the only machine where the feed file exists); everywhere else the command finds nothing and it only reads.
// Moving a clip to another folder by hand is kept in the Canvas of the "Clips shelf folders" channel (`moves`,
// `folders`), newest change wins, so every device agrees. Nothing at the source (Social studio, YouTube, Instagram)
// is changed.

export const inject = ["react", "pages", "relay", "host"];

const DATA = "3461aafc-7767-47b4-976f-9885c7112268";
const FOLDERS = "16081542-6e6b-41b0-b9d2-be778fc95cba";
const SYNC_MS = 60000;
const POLL_MS = 60000;

export const STATUS = {
  draft: { label: "Draft", bg: "#6B7280" },
  scheduled: { label: "Scheduled", bg: "#2563EB" },
  published: { label: "Published", bg: "#0E7A45" },
};
const ORDER = ["draft", "scheduled", "published"];
// Clip tags drawn like the Workshop board's chips (.wb-chip): small rounded tag, soft tint, text in the tint's colour.
// Scheduled = the board's Publish blue, Published = its Learn teal (where published work goes), Draft = plain.
export const TAG = { draft: null, scheduled: "#3D8BFF", published: "#2EC4B6" };
const BOARD_FONT = '"BB Geist","Inter Variable",system-ui,sans-serif';
const PREVIEW_MAX = 16 * 1024 * 1024;
const MAX_COLS = 8;
const PLAT = { instagram: "IG", facebook: "FB", youtube: "YT", tiktok: "TT", linkedin: "LI" };
const BRANDS = [["all", "All"], ["bravebrand", "BraveBrand"], ["paul-counsel", "Paul Counsel"]];

const unfence = (t) => String(t || "").replace(/^\s*```(?:json)?\s*/, "").replace(/\s*```\s*$/, "");

/** The feed from the data Canvas, or null when it isn't one. */
export function parseFeed(text) {
  try {
    const d = JSON.parse(unfence(text));
    if (!d || !Array.isArray(d.folders) || !Array.isArray(d.clips)) return null;
    return d;
  } catch {
    return null;
  }
}

/** Hand moves: { moves: { clipId: { folder|null, t } }, folders: { id: { title, brand, t } } }. */
export function parseMoves(text) {
  const out = { v: 1, moves: {}, folders: {} };
  try {
    const d = JSON.parse(unfence(text));
    for (const [k, v] of Object.entries((d && d.moves) || {})) if (v && typeof v.t === "number") out.moves[k] = { folder: v.folder || null, t: v.t };
    for (const [k, v] of Object.entries((d && d.folders) || {})) if (v && v.title && typeof v.t === "number") out.folders[k] = { title: String(v.title), brand: v.brand || "bravebrand", t: v.t };
  } catch {}
  return out;
}

/** Two copies of the moves, merged: per key, the newer change wins. */
export function mergeMoves(a, b) {
  const out = { v: 1, moves: { ...a.moves }, folders: { ...a.folders } };
  for (const [k, v] of Object.entries(b.moves)) if (!out.moves[k] || out.moves[k].t < v.t) out.moves[k] = v;
  for (const [k, v] of Object.entries(b.folders)) if (!out.folders[k] || out.folders[k].t < v.t) out.folders[k] = v;
  return out;
}

const stable = (m) => JSON.stringify({ v: 1, moves: sortObj(m.moves), folders: sortObj(m.folders) });
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

/** Folders with their clips, hand moves applied, newest activity first. */
export function shelf(feed, moves) {
  const folders = new Map();
  for (const f of (feed && feed.folders) || []) folders.set(f.id, { ...f, clips: [] });
  for (const [id, f] of Object.entries(moves.folders)) if (!folders.has(id)) folders.set(id, { id, title: f.title, brand: f.brand, kind: "mine", clips: [] });
  for (const c of (feed && feed.clips) || []) {
    const m = moves.moves[c.id];
    const to = m && m.folder && folders.has(m.folder) ? m.folder : c.folder;
    const f = folders.get(to);
    if (f) f.clips.push({ ...c, folder: to, moved: to !== c.folder, auto: c.folder });
  }
  const list = [...folders.values()];
  for (const f of list) {
    // Drafts, then scheduled (next one first), then published (newest first).
    f.clips.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
      (a.status === "scheduled" ? ((a.at || "") < (b.at || "") ? -1 : 1) : ((b.at || "") < (a.at || "") ? -1 : 1)));
    f.counts = { draft: 0, scheduled: 0, published: 0 };
    for (const c of f.clips) f.counts[c.status] = (f.counts[c.status] || 0) + 1;
    f.latest = f.clips.reduce((m, c) => ((c.at || "") > m ? c.at || "" : m), f.at || "");
  }
  // Folders with work still to go out come first, then the rest by their newest clip; empty hand-made folders last.
  return list.sort((a, b) =>
    (b.clips.length > 0) - (a.clips.length > 0) ||
    (b.counts.draft + b.counts.scheduled > 0) - (a.counts.draft + a.counts.scheduled > 0) ||
    (b.latest > a.latest ? 1 : b.latest < a.latest ? -1 : 0));
}

/** Does a clip pass the filters? */
export function keep(c, brand, status, q) {
  if (brand !== "all" && c.brand !== brand) return false;
  if (status !== "all" && c.status !== status) return false;
  return !q || (c.title || "").toLowerCase().includes(q);
}

/** The feed without its timestamp, to tell a real change from a re-run. */
export const body = (d) => JSON.stringify({ ...d, at: undefined });

/** Brave-HQ only: copy the feed file into the data Canvas when it changed. */
export async function syncOnce(ctx, log) {
  const snap = ctx.relay.snapshot();
  if (snap.status !== "ready") return "not connected";
  const out = await ctx.host.runCommand("feed");
  const feed = out && parseFeed(out);
  if (!feed || !feed.clips.length) return "no feed here";
  if (log.last === body(feed)) return "unchanged";
  const head = await snap.session.canvas.read(DATA);
  const now = head && parseFeed(head.content);
  if (!now || body(now) !== body(feed)) await snap.session.canvas.save(DATA, JSON.stringify(feed), head ? head.id : undefined);
  log.last = body(feed);
  return "saved";
}

function when(c) {
  const t = Date.parse(c.at || "");
  if (!t) return "";
  const d = new Date(t);
  const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  if (c.status === "scheduled") return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${day}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  return c.status === "draft" ? `Made ${day}` : day;
}

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const { useState, useEffect, useMemo, useRef } = React;

  // Brave-HQ: keep the data Canvas in step with the feed file. Elsewhere the command returns nothing and this is idle.
  ctx.effect(() => {
    const log = { last: null };
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try { await syncOnce(ctx, log); } catch (e) { log.last = null; console.warn("Clips shelf sync", e); }
      busy = false;
    };
    const first = setTimeout(run, 8000), timer = setInterval(run, SYNC_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  });

  const pill = (text, bg, extra) => h("span", { style: { background: bg, color: "#fff", fontSize: 11, fontWeight: 600, padding: "2px 7px", borderRadius: 999, whiteSpace: "nowrap", ...extra } }, text);
  const chip = (text, on, onClick, key) => h("button", {
    key, type: "button", onClick, "aria-pressed": on,
    style: { border: "1px solid var(--border, rgba(127,127,127,.3))", background: on ? "var(--foreground, #111)" : "transparent",
      color: on ? "var(--background, #fff)" : "inherit", borderRadius: 999, padding: "4px 11px", fontSize: 12.5, cursor: "pointer" },
  }, text);
  const muted = { color: "var(--muted-foreground, #888)" };

  function useData() {
    const [snap, setSnap] = useState(() => ctx.relay.snapshot());
    useEffect(() => ctx.relay.subscribe(() => setSnap(ctx.relay.snapshot())), []);
    const [feed, setFeed] = useState(null);
    const [moves, setMoves] = useState(() => parseMoves("{}"));
    const [err, setErr] = useState("");
    const movesRef = useRef(moves);
    movesRef.current = moves;
    const session = snap.status === "ready" ? snap.session : null;
    useEffect(() => {
      if (!session) return undefined;
      let gone = false;
      const load = async () => {
        try {
          const [d, m] = await Promise.all([session.canvas.read(DATA), session.canvas.read(FOLDERS).catch(() => null)]);
          if (gone) return;
          const f = d && parseFeed(d.content);
          if (f) setFeed(f); else setErr("No clips yet: the feed hasn't been copied in.");
          if (m) setMoves((cur) => mergeMoves(cur, parseMoves(m.content)));
          if (f) setErr("");
        } catch (e) {
          if (!gone) setErr(`Couldn't load the clips. ${(e && e.message) || e}`);
        }
      };
      load();
      const t = setInterval(load, POLL_MS);
      return () => { gone = true; clearInterval(t); };
    }, [session]);
    // A hand move: shown at once, then merged into the shared copy.
    const change = async (fn) => {
      const next = fn(movesRef.current);
      setMoves(next);
      if (!session) return;
      for (let i = 0; i < 3; i++) {
        try {
          const head = await session.canvas.read(FOLDERS);
          const merged = head ? mergeMoves(parseMoves(head.content), next) : next;
          setMoves((cur) => mergeMoves(cur, merged));
          if (head && stable(parseMoves(head.content)) === stable(merged)) return;
          await session.canvas.save(FOLDERS, stable(merged), head ? head.id : undefined);
          return;
        } catch (e) {
          if (i === 2) setErr(`Couldn't save the move. ${(e && e.message) || e}`);
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    };
    return { feed, moves, err, change, ready: !!session };
  }

  function Thumb({ src, ratio, alt }) {
    const [bad, setBad] = useState(false);
    return h("div", { style: { position: "relative", width: "100%", aspectRatio: ratio, background: "var(--muted, rgba(127,127,127,.15))", borderRadius: 10, overflow: "hidden" } },
      src && !bad ? h("img", { src, alt: alt || "", loading: "lazy", onError: () => setBad(true), style: { width: "100%", height: "100%", objectFit: "cover", display: "block" } }) : null);
  }

  const tag = (text, color, extra) => h("span", { style: {
    display: "inline-flex", alignItems: "center", gap: 5, borderRadius: 6, padding: "2px 7px", fontSize: 11.5, lineHeight: 1.35,
    fontFamily: BOARD_FONT, whiteSpace: "nowrap",
    background: color ? `color-mix(in srgb, ${color} 22%, transparent)` : "color-mix(in srgb, currentColor 7%, transparent)",
    color: color ? `color-mix(in srgb, ${color} 70%, var(--text-standard, currentColor))` : "var(--text-subtle, #888)", ...extra } }, text);

  /** The clip's frame: its picture with a play button; pressing it loads the small preview and plays it in place.
   * Workrooms plays video only from local (blob) addresses, so the file comes in through the host first. */
  function Player({ c }) {
    const [state, setState] = useState("idle"); // idle | loading | playing | failed
    const [src, setSrc] = useState(null);
    useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
    const canPlay = !!(c.preview && ctx.host && typeof ctx.host.requestBytes === "function");
    const play = async () => {
      if (!canPlay) { const l = (c.platforms || []).find((p) => p.url); if (l) window.open(l.url, "_blank", "noreferrer"); return; }
      setState("loading");
      try {
        const r = await ctx.host.requestBytes({ url: c.preview, maxBytes: PREVIEW_MAX, timeoutMs: 30000 });
        if (r.status !== 200) throw new Error("HTTP " + r.status);
        setSrc(URL.createObjectURL(new Blob([r.body], { type: "video/mp4" })));
        setState("playing");
      } catch (e) {
        console.warn("Clips shelf preview", e);
        setState("failed");
      }
    };
    const box = { position: "relative", width: "100%", aspectRatio: "9 / 16", borderRadius: 10, overflow: "hidden", background: "#000" };
    if (state === "playing" && src)
      return h("div", { style: box }, h("video", { src, controls: true, autoPlay: true, playsInline: true, style: { width: "100%", height: "100%", objectFit: "contain", display: "block" } }));
    const label = state === "loading" ? "Loading…" : state === "failed" ? "Couldn't load, try again" : canPlay ? "Play" : (c.platforms || []).some((p) => p.url) ? "Watch on the platform" : "";
    return h("div", { style: box },
      h(Thumb, { src: c.thumb, ratio: "9 / 16", alt: c.title }),
      label ? h("button", { type: "button", onClick: play, disabled: state === "loading", "aria-label": `${label}: ${c.title}`, title: label,
        style: { position: "absolute", inset: 0, border: "none", background: "transparent", cursor: "pointer", display: "grid", placeItems: "center", padding: 0 } },
        h("span", { style: { width: 46, height: 46, borderRadius: "50%", background: "rgba(0,0,0,.55)", display: "grid", placeItems: "center", boxShadow: "0 2px 10px rgba(0,0,0,.35)" } },
          state === "loading"
            ? h("span", { style: { color: "#fff", fontSize: 11 } }, "…")
            : h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", "aria-hidden": true }, h("path", { d: canPlay ? "M8 5v14l11-7z" : "M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5", fill: canPlay ? "#fff" : "none", stroke: canPlay ? "none" : "#fff", strokeWidth: 2 }))),
        state === "failed" ? h("span", { style: { position: "absolute", bottom: 8, left: 8, right: 8, fontSize: 11, color: "#fff", background: "rgba(0,0,0,.6)", borderRadius: 6, padding: "3px 6px" } }, label) : null) : null);
  }

  function Counts({ counts }) {
    return h("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" } },
      ORDER.filter((s) => counts[s]).map((s) => pill(`${counts[s]} ${STATUS[s].label.toLowerCase()}`, STATUS[s].bg, { key: s })));
  }

  /** A folder, the way a video library shows one: a framed collage (the long video big on the left, two of its clips
   * stacked on the right), then a bold title and one quiet line of facts. */
  function FolderCard({ f, open }) {
    const [hover, setHover] = useState(false);
    const clipPics = f.clips.filter((c) => c.thumb).slice(0, f.thumb ? 2 : 3).map((c) => c.thumb);
    const pics = f.thumb ? [f.thumb, ...clipPics] : clipPics;
    const img = (src, key) => h("img", { key, src, alt: "", loading: "lazy", style: { width: "100%", height: "100%", objectFit: "cover", display: "block", borderRadius: 10, minHeight: 0 } });
    const blank = (key) => h("div", { key, style: { borderRadius: 10, background: "color-mix(in srgb, currentColor 8%, transparent)" } });
    // Fixed-shape frame: the long video's 16:9 picture (66% wide, so the frame is 16:5.95) on the left, two clips
    // stacked on the right; pictures fill their cells, so tall clip frames can't stretch the card.
    const collage = h("div", { style: { display: "grid", gridTemplateColumns: "66% minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8, aspectRatio: "16 / 5.95" } },
      h("div", { style: { gridRow: "1 / span 2", minHeight: 0, display: "grid" } }, pics[0] ? img(pics[0], "a") : blank("a")),
      pics[1] ? img(pics[1], "b") : blank("b"), pics[2] ? img(pics[2], "c") : blank("c"));
    const facts = [`${f.shown.length} clip${f.shown.length === 1 ? "" : "s"}`];
    return h("button", { type: "button", onClick: open, onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false),
      style: { all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", flexDirection: "column", gap: 12, minWidth: 0, fontFamily: BOARD_FONT } },
      h("div", { style: { padding: 8, borderRadius: 20, transition: "background .15s, transform .15s", transform: hover ? "translateY(-2px)" : "none",
        background: hover ? "color-mix(in srgb, currentColor 16%, transparent)" : "color-mix(in srgb, currentColor 9%, transparent)" } }, collage),
      h("div", { style: { padding: "0 4px", display: "grid", gap: 6 } },
        h("div", { style: { fontWeight: 700, fontSize: 18, lineHeight: 1.25, letterSpacing: "-0.01em" } }, f.title),
        h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 14, color: "var(--text-subtle, #888)" } },
          h("span", null, facts.join(" · ")),
          f.keyword ? tag(`DM ${f.keyword}`, f.keyword_live ? "#FF8A00" : null, { title: f.keyword_live ? "Keyword is live" : "Keyword set, not live" }) : null,
          ORDER.filter((st) => f.shownCounts[st]).map((st) => tag(`${f.shownCounts[st]} ${STATUS[st].label.toLowerCase()}`, TAG[st], { key: st })))));
  }

  const rowStyle = (hover) => ({ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 16, padding: 8, borderRadius: 14, fontFamily: BOARD_FONT,
    background: hover ? "color-mix(in srgb, currentColor 9%, transparent)" : "color-mix(in srgb, currentColor 4%, transparent)" });
  const sub = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13.5, color: "var(--text-subtle, #888)" };
  const ago = (iso) => { const t = Date.parse(iso || ""); return t ? new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""; };

  /** List view of a folder: long-video picture, title, facts, newest clip date. */
  function FolderRow({ f, open }) {
    const [hover, setHover] = useState(false);
    const pic = f.thumb || (f.clips.find((c) => c.thumb) || {}).thumb;
    return h("button", { type: "button", onClick: open, onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false), style: rowStyle(hover) },
      h("div", { style: { flex: "0 0 168px", aspectRatio: "16 / 9", borderRadius: 9, overflow: "hidden", background: "color-mix(in srgb, currentColor 8%, transparent)" } },
        pic ? h("img", { src: pic, alt: "", loading: "lazy", style: { width: "100%", height: "100%", objectFit: "cover", display: "block" } }) : null),
      h("div", { style: { flex: 1, minWidth: 0, display: "grid", gap: 6 } },
        h("div", { style: { fontWeight: 700, fontSize: 16.5, lineHeight: 1.25, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, f.title),
        h("div", { style: sub },
          h("span", null, `${f.shown.length} clip${f.shown.length === 1 ? "" : "s"}`),
          f.keyword ? tag(`DM ${f.keyword}`, f.keyword_live ? "#FF8A00" : null) : null,
          ORDER.filter((st) => f.shownCounts[st]).map((st) => tag(`${f.shownCounts[st]} ${STATUS[st].label.toLowerCase()}`, TAG[st], { key: st })))),
      h("div", { style: { flex: "0 0 auto", fontSize: 13, color: "var(--text-subtle, #888)", paddingRight: 8 } }, f.latest ? `Latest ${ago(f.latest)}` : ""));
  }

  /** List view of a clip: small frame (opens the post), title, status, platforms, date. */
  function ClipRow({ c }) {
    const plats = [];
    for (const p of c.platforms || []) if (!plats.some((x) => x.p === p.p && x.url === p.url)) plats.push(p);
    return h("div", { style: { ...rowStyle(false), cursor: "default" } },
      h("div", { style: { flex: "0 0 54px" } }, h(Thumb, { src: c.thumb, ratio: "9 / 16", alt: c.title })),
      h("div", { style: { flex: 1, minWidth: 0, display: "grid", gap: 6 } },
        h("div", { style: { fontWeight: 600, fontSize: 15, lineHeight: 1.3 } }, c.title),
        h("div", { style: sub },
          tag(STATUS[c.status] ? STATUS[c.status].label : c.status, TAG[c.status]),
          plats.map((p, i) => p.url
            ? h("a", { key: i, href: p.url, target: "_blank", rel: "noreferrer", style: { textDecoration: "none", color: "inherit" } }, tag(PLAT[p.p] || p.p, null, { color: "var(--text-standard, inherit)" }))
            : h("span", { key: i }, tag(PLAT[p.p] || p.p, null, { opacity: 0.6 }))))),
      h("div", { style: { flex: "0 0 auto", fontSize: 13, color: "var(--text-subtle, #888)", paddingRight: 8 } }, when(c)));
  }

  /** A row of choices in one tinted bar, the selected one raised (like a library's tabs). */
  const tabs = (items, value, set) => h("div", { role: "tablist", style: { display: "inline-flex", gap: 2, padding: 3, borderRadius: 12, background: "color-mix(in srgb, currentColor 7%, transparent)", fontFamily: BOARD_FONT } },
    items.map(([k, l]) => h("button", { key: k, type: "button", role: "tab", "aria-selected": value === k, onClick: () => set(k),
      style: { border: "none", cursor: "pointer", fontSize: 14, padding: "6px 13px", borderRadius: 9, fontFamily: "inherit",
        fontWeight: value === k ? 600 : 400,
        background: value === k ? "var(--surface-panel, var(--background, #fff))" : "transparent",
        color: value === k ? "var(--text-standard, inherit)" : "var(--text-subtle, #888)",
        boxShadow: value === k ? "0 1px 3px rgba(0,0,0,.18)" : "none" } }, l)));

  function ClipCard({ c, folders, onMove }) {
    const [menu, setMenu] = useState(false);
    const plats = [];
    for (const p of c.platforms || []) if (!plats.some((x) => x.p === p.p && x.url === p.url)) plats.push(p);
    const chipLink = { textDecoration: "none", color: "inherit" };
    return h("div", { className: "ui-card", style: { padding: 8, display: "flex", flexDirection: "column", gap: 7, border: "1px solid var(--border, rgba(127,127,127,.25))", borderRadius: 14, position: "relative", fontFamily: BOARD_FONT } },
      h(Player, { c }),
      // Status on its own line, the platforms on the line under it.
      h("div", { style: { display: "flex" } }, tag(STATUS[c.status] ? STATUS[c.status].label : c.status, TAG[c.status])),
      h("div", { style: { display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center", marginTop: -2 } },
        plats.map((p, i) => p.url
          ? h("a", { key: i, href: p.url, target: "_blank", rel: "noreferrer", title: `Open on ${p.p}`, style: chipLink }, tag(PLAT[p.p] || p.p, null, { color: "var(--text-standard, inherit)" }))
          : h("span", { key: i, title: `${p.p}: ${p.status}` }, tag(PLAT[p.p] || p.p, null, { opacity: 0.6 })))),
      h("div", { style: { fontWeight: 500, fontSize: 13.5, lineHeight: 1.35 }, title: c.title }, c.title),
      h("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--text-subtle, #888)" } },
        h("span", null, when(c)),
        h("span", { style: { flex: 1 } }),
        h("button", { type: "button", onClick: () => setMenu(!menu), "aria-expanded": menu, title: "Move to another folder", style: { border: "none", background: "transparent", cursor: "pointer", fontSize: 11.5, padding: 0, color: "inherit" } }, "Move")),
      c.moved ? h("div", { style: { fontSize: 11, ...muted } }, "Moved here by hand") : null,
      menu ? h(MoveMenu, { c, folders, close: () => setMenu(false), onMove }) : null);
  }

  function MoveMenu({ c, folders, close, onMove }) {
    const [name, setName] = useState("");
    const pick = (fid) => { onMove(c, fid); close(); };
    const row = (label, onClick, key, strong) => h("button", { key, type: "button", onClick, style: { display: "block", width: "100%", textAlign: "left", border: "none", background: "transparent", color: "inherit", padding: "5px 8px", fontSize: 12.5, cursor: "pointer", fontWeight: strong ? 600 : 400, borderRadius: 6 } }, label);
    return h("div", { style: { position: "absolute", zIndex: 5, left: 6, right: 6, bottom: 34, maxHeight: 300, overflow: "auto", background: "var(--popover, var(--background, #fff))", border: "1px solid var(--border, rgba(127,127,127,.35))", borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,.25)", padding: 4 } },
      c.moved ? row("↩ Back to where it was filed automatically", () => pick(null), "auto", true) : null,
      folders.filter((f) => f.id !== c.folder && (f.brand === c.brand || f.kind === "mine")).map((f) => row(f.title, () => pick(f.id), f.id)),
      h("form", { onSubmit: (e) => { e.preventDefault(); if (name.trim()) { onMove(c, { title: name.trim(), brand: c.brand }); close(); } }, style: { display: "flex", gap: 4, padding: 4 } },
        h("input", { value: name, onChange: (e) => setName(e.target.value), placeholder: "New folder…", style: { flex: 1, minWidth: 0, fontSize: 12.5, padding: "4px 6px" } }),
        h("button", { type: "submit", style: { fontSize: 12 } }, "Add")),
      row("Cancel", close, "x"));
  }

  function Shelf() {
    const { feed, moves, err, change, ready } = useData();
    const [brand, setBrand] = useState("all");
    const [status, setStatus] = useState("all");
    const [q, setQ] = useState("");
    const [open, setOpen] = useState(null);
    // Zoom = how many columns (text never scales): + fewer, bigger tiles, down to 1; − more, up to MAX_COLS.
    // Kept per device with grid/list (a big screen wants more columns than a laptop).
    const saved = (k, d) => { try { const v = JSON.parse(localStorage.getItem("bravebrand.clips-shelf." + k)); return v == null ? d : v; } catch { return d; } };
    const [cols, setColsRaw] = useState(() => { const v = saved("cols", 4); return Number.isInteger(v) && v >= 1 && v <= MAX_COLS ? v : 4; });
    const [view, setViewRaw] = useState(() => saved("view", "grid"));
    const setCols = (n) => { const v = Math.min(MAX_COLS, Math.max(1, n)); setColsRaw(v); try { localStorage.setItem("bravebrand.clips-shelf.cols", JSON.stringify(v)); } catch {} };
    const setView = (v) => { setViewRaw(v); try { localStorage.setItem("bravebrand.clips-shelf.view", JSON.stringify(v)); } catch {} };
    const colsRef = useRef(cols); colsRef.current = cols;
    const pageRef = useRef(null);
    // Pinch or ⌘-scroll over the page changes the columns, one step per firm gesture.
    useEffect(() => {
      const el = pageRef.current;
      if (!el) return undefined;
      let acc = 0;
      const onWheel = (e) => {
        if (!(e.metaKey || e.ctrlKey)) return;
        e.preventDefault();
        acc += e.deltaY;
        if (Math.abs(acc) < 60) return;
        setCols(colsRef.current + (acc < 0 ? -1 : 1));
        acc = 0;
      };
      el.addEventListener("wheel", onWheel, { passive: false });
      return () => el.removeEventListener("wheel", onWheel);
    }, []);
    const all = useMemo(() => shelf(feed, moves), [feed, moves]);
    const ql = q.trim().toLowerCase();
    const folders = useMemo(() => all.map((f) => {
      const titleHit = ql && f.title.toLowerCase().includes(ql);
      const shown = f.clips.filter((c) => keep(c, brand, status, titleHit ? "" : ql));
      const shownCounts = { draft: 0, scheduled: 0, published: 0 };
      for (const c of shown) shownCounts[c.status]++;
      return { ...f, shown, shownCounts };
    }), [all, brand, status, ql]);
    const visible = folders.filter((f) => f.shown.length && (brand === "all" || f.brand === brand));
    const totals = { draft: 0, scheduled: 0, published: 0 };
    for (const f of all) for (const c of f.clips) if (keep(c, brand, "all", "")) totals[c.status]++;

    const onMove = (c, to) => change((m) => {
      const t = Date.now();
      if (to && typeof to === "object") {
        const id = "mine:" + to.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) + "-" + t.toString(36);
        return { v: 1, moves: { ...m.moves, [c.id]: { folder: id, t } }, folders: { ...m.folders, [id]: { title: to.title, brand: to.brand, t } } };
      }
      return { v: 1, moves: { ...m.moves, [c.id]: { folder: to, t } }, folders: m.folders };
    });

    const zbtn = { border: "none", background: "transparent", color: "var(--text-standard, inherit)", width: 30, height: 30, borderRadius: 9, cursor: "pointer", fontSize: 17, fontFamily: BOARD_FONT };
    const cur = open && folders.find((f) => f.id === open);
    const top = h("div", { style: { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 26 } },
      tabs(BRANDS, brand, setBrand),
      tabs([["all", `All ${totals.draft + totals.scheduled + totals.published}`], ...ORDER.map((st) => [st, `${STATUS[st].label} ${totals[st]}`])], status, setStatus),
      h("span", { style: { flex: 1 } }),
      h("input", { value: q, onChange: (e) => setQ(e.target.value), placeholder: "Search clips or videos", "aria-label": "Search", style: { minWidth: 220, padding: "8px 12px", fontSize: 14, borderRadius: 10, fontFamily: BOARD_FONT } }),
      tabs([["grid", "▦ Grid"], ["list", "☰ List"]], view, setView),
      h("div", { style: { display: "inline-flex", alignItems: "center", gap: 2, padding: 3, borderRadius: 12, background: "color-mix(in srgb, currentColor 7%, transparent)" } },
        h("button", { type: "button", onClick: () => setCols(cols + 1), disabled: cols >= MAX_COLS, title: "Zoom out: more columns", "aria-label": "Zoom out", style: zbtn }, "−"),
        h("span", { style: { padding: "0 6px", fontSize: 12.5, color: "var(--text-subtle, #888)", minWidth: 62, textAlign: "center" } }, `${cols} column${cols === 1 ? "" : "s"}`),
        h("button", { type: "button", onClick: () => setCols(cols - 1), disabled: cols <= 1, title: "Zoom in: fewer, bigger tiles", "aria-label": "Zoom in", style: zbtn }, "+")));
    const cgrid = (n, gap) => ({ display: "grid", gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap });
    const grid = (min) => ({ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`, gap: 12 });

    let main;
    if (!feed) main = h("p", { style: muted }, err || (ready ? "Loading clips…" : "Connecting…"));
    else if (cur) {
      main = h("div", null,
        h("div", { style: { display: "flex", gap: 14, alignItems: "flex-start", marginBottom: 14, flexWrap: "wrap" } },
          cur.thumb ? h("div", { style: { width: 200, flex: "0 0 auto" } }, h(Thumb, { src: cur.thumb, ratio: "16 / 9" })) : null,
          h("div", { style: { flex: 1, minWidth: 200, display: "flex", flexDirection: "column", gap: 6 } },
            h("h2", { style: { margin: 0, fontSize: 18 } }, cur.title),
            h("div", { style: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 13 } },
              cur.url ? h("a", { href: cur.url, target: "_blank", rel: "noreferrer", style: { textDecoration: "none", color: "inherit" } }, tag("Watch the long video ↗", null, { color: "var(--text-standard, inherit)" })) : h("span", { style: muted }, cur.kind === "none" ? "These clips aren't matched to a long video yet." : "No long video"),
              cur.keyword ? pill(`DM keyword ${cur.keyword}${cur.keyword_live ? " · live" : " · not live"}`, cur.keyword_live ? "#B45309" : "#9CA3AF") : null),
            h(Counts, { counts: cur.shownCounts }))),
        cur.shown.length ? (view === "list"
            ? h("div", { style: { display: "grid", gap: 8 } }, cur.shown.map((c) => h(ClipRow, { key: c.id, c })))
            : h("div", { style: cgrid(Math.min(MAX_COLS * 2, cols * 2), 12) }, cur.shown.map((c) => h(ClipCard, { key: c.id, c, folders: all, onMove }))))
          : h("p", { style: muted }, "No clips here match the filters."));
    } else {
      main = visible.length ? (view === "list"
          ? h("div", { style: { display: "grid", gap: 6 } }, visible.map((f) => h(FolderRow, { key: f.id, f, open: () => setOpen(f.id) })))
          : h("div", { style: { ...cgrid(cols, 28), rowGap: 34 } }, visible.map((f) => h(FolderCard, { key: f.id, f, open: () => setOpen(f.id) }))))
        : h("p", { style: muted }, "No clips match the filters.");
    }
    const updated = feed && feed.at ? `Updated ${new Date(feed.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
    return h("div", { ref: pageRef, style: { height: "100%", overflow: "auto", boxSizing: "border-box", fontFamily: BOARD_FONT } },
     h("div", { style: { padding: "14px clamp(16px, 2.4vw, 40px) 48px", boxSizing: "border-box" } },
      cur ? h("div", { style: { display: "flex", alignItems: "baseline", gap: 12, marginBottom: 16 } },
          h("button", { type: "button", onClick: () => setOpen(null), style: { border: "none", background: "transparent", cursor: "pointer", fontSize: 15, padding: 0, color: "inherit", fontFamily: "inherit" } }, "← All videos"),
          h("span", { style: { fontSize: 13, ...muted } }, updated))
        : h("div", { style: { display: "flex", alignItems: "flex-end", gap: 16, marginBottom: 18, flexWrap: "wrap" } },
          h("h1", { style: { margin: 0, fontSize: "clamp(34px, 3.2vw, 48px)", fontWeight: 800, letterSpacing: "-0.025em", lineHeight: 1 } }, "Clips"),
          h("span", { style: { fontSize: 13, paddingBottom: 6, ...muted } }, updated)),
      err && feed ? h("div", { style: { fontSize: 12, color: "#B91C1C", marginBottom: 8 } }, err) : null,
      top, main));
  }

  ctx.pages.register({ id: "clips", title: "Clips", primary: true, layout: "workspace", component: Shelf });
}
