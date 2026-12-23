// Job Cards company server.
// One program, nothing else to install except Node.js. Run:  node server.js   (or double-click "Start Server.bat")
//
// What it does:
//  - Phones of the companies paired with this server sync through it (it speaks the same language as the
//    phone-to-phone relays the app already uses). It only accepts data from paired companies: other people's phones
//    can't use it, and companies on other servers never mix with this one.
//  - It keeps a full copy of each paired company's data, also pulling in anything the phones sent through the public
//    relays, so nothing is lost if a phone is lost or a public relay forgets.
//  - The data is end-to-end encrypted by the phones. This server stores it but can't read it.
//  - Backups: one every night, kept 30 days, plus "Back up now". A backup file can be copied anywhere (USB, Google
//    Drive) and put back with "Restore".
//  - On this PC, http://localhost:8080 is the app itself. Sign in as the company admin: the company joins this server
//    by itself, and the server's controls (backups, connection code) are under the Server tab.
// Everything is kept in the "data" folder next to this file.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto"), os = require("os"), zlib = require("zlib");
const { verifyEvent, finalizeEvent, getPublicKey } = require("./nostr.js");

// installed as one program (JobCardsServer.exe): its files sit next to the program
const IS_EXE = (() => { try { return require("node:sea").isSea(); } catch (_) { return false; } })();
const HOME = process.env.JCS_HOME || (IS_EXE ? path.dirname(process.execPath) : __dirname);
// installed from the Microsoft Store: the program folder can't be written to, and the Store does the program updates.
// The data and the app part live in the user's own app data folder instead.
const STORE = process.env.JCS_STORE === "1" || /[\\/]WindowsApps[\\/]/i.test(process.execPath);
const UDIR = STORE ? path.join(process.env.LOCALAPPDATA || os.homedir(), "Workforce") : HOME;
const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(UDIR, "data");
const PUB = process.env.PUBLIC_DIR || path.join(UDIR, "public");
if (STORE && !process.env.PUBLIC_DIR) { // first start, or the Store brought a newer program: copy its app part out
  try { const shipped = path.join(HOME, "public"), mark = path.join(PUB, ".from-build"), have = +(fs.existsSync(mark) ? fs.readFileSync(mark, "utf8") : 0) || 0, built = +(process.env.JCS_BUILT || 0) || 0;
    if (fs.existsSync(shipped) && (!fs.existsSync(PUB) || built > have)) { fs.cpSync(shipped, PUB, { recursive: true, force: true }); fs.writeFileSync(mark, String(built)); } } catch (_) {}
}
// "Workforce" opened from the Start menu: start the server if it isn't running, then open the app in its own window
const OPEN = process.argv.includes("--open");
function openWindow() {
  if (process.platform !== "win32") return;
  const url = `http://localhost:${+process.env.PORT || 8080}`, cp = require("child_process");
  const tryRun = (cmd, args) => { try { const c = cp.spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false }); c.on("error", () => {}); c.unref(); return true; } catch (_) { return false; } };
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map(d => path.join(d, "Microsoft", "Edge", "Application", "msedge.exe")).find(f => fs.existsSync(f));
  if (edge && tryRun(edge, [`--app=${url}`, "--window-size=1200,860"])) return;
  tryRun("cmd", ["/c", "start", "", url]);
}
// version: written in when GitHub builds the installer (0 when run from the zip / for testing)
const BUILD = +(process.env.JCS_BUILT || 0) || 0;
// the installed server only listens on this PC; phones reach it through its internet link (see "internet link" below)
const HOST = process.env.HOST || (IS_EXE ? "127.0.0.1" : "0.0.0.0");
const EVD = path.join(DATA, "events"), BAK = path.join(DATA, "backups"), CFG = path.join(DATA, "config.json");
const MIRROR = (process.env.MIRROR_RELAYS ?? "wss://nos.lol,wss://relay.damus.io,wss://relay.primal.net,wss://offchain.pub").split(",").map(s => s.trim()).filter(Boolean);
const KEEP_BACKUPS = 30, KIND = 30078, APP_TAGS = ["mjc1", "mjc1f", "mjc-log", "mjc-link", "mjc-login"];
fs.mkdirSync(EVD, { recursive: true }); fs.mkdirSync(BAK, { recursive: true });

// ---------- settings: paired companies, admin password, pairing code ----------
let cfg = { companies: [], admin: null, sessions: {} };
try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(CFG, "utf8")) }; } catch (_) {}
const saveCfg = () => { const t = CFG + ".tmp"; fs.writeFileSync(t, JSON.stringify(cfg, null, 1)); fs.renameSync(t, CFG); };
// the connection code a company admin types in the app. It stays the same until a company uses it (or a week passes).
const ABC = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
function newCode() { let c = ""; for (let i = 0; i < 8; i++) c += ABC[crypto.randomInt(0, ABC.length)]; return c.slice(0, 4) + "-" + c.slice(4); }
const normCode = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const codeHash = c => crypto.createHash("sha256").update("mjc-srv|" + normCode(c)).digest("hex").slice(0, 32);
if (!cfg.code || Date.now() - (cfg.codeAt || 0) > 7 * 864e5) { cfg.code = newCode(); cfg.codeAt = Date.now(); }
if (!cfg.sk) cfg.sk = crypto.randomBytes(32).toString("hex"); // this server's own key: it signs where phones can find it
saveCfg();
let pairCode = cfg.code, pairAt = cfg.codeAt;
function setCode() { pairCode = cfg.code = newCode(); pairAt = cfg.codeAt = Date.now(); saveCfg(); announce(); }
const allowed = pk => cfg.companies.some(c => c.pk === pk && c.active !== false);
const log = (...a) => console.log(new Date().toLocaleString(), "-", ...a);

// ---------- event store: the latest copy of each record, one file each ----------
const keyOf = e => (e.kind >= 30000 && e.kind < 40000) ? `${e.pubkey}:${e.kind}:${(e.tags.find(t => t[0] === "d") || [])[1] || ""}` : e.id;
const fileOf = k => { const h = crypto.createHash("sha1").update(k).digest("hex"); return path.join(EVD, h.slice(0, 2), h + ".json"); };
const idx = new Map(); // key -> {id, pubkey, kind, created_at, t:[...], d, p:[...]}
const meta = e => ({ id: e.id, pubkey: e.pubkey, kind: e.kind, created_at: e.created_at, tags: e.tags.filter(t => ["t", "d", "p"].includes(t[0])).map(t => [t[0], t[1]]) });
for (const dir of fs.readdirSync(EVD)) {
  const full = path.join(EVD, dir); if (!fs.statSync(full).isDirectory()) continue;
  for (const f of fs.readdirSync(full)) { try { const e = JSON.parse(fs.readFileSync(path.join(full, f), "utf8")); idx.set(keyOf(e), meta(e)); } catch (_) {} }
}
const subs = new Set(); // live connections
function store(e, from) { // returns [stored?, message]
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !Array.isArray(e.tags)) return [false, "invalid: bad event"];
  if (!allowed(e.pubkey)) return [false, "blocked: this company isn't on this server"];
  if (JSON.stringify(e).length > 400000) return [false, "invalid: too big"];
  if (!verifyEvent(e)) return [false, "invalid: bad signature"];
  const k = keyOf(e), old = idx.get(k);
  if (old && (old.created_at > e.created_at || (old.created_at === e.created_at && old.id <= e.id))) return [true, "duplicate: have it"];
  const f = fileOf(k); fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(e)); fs.renameSync(t, f);
  idx.set(k, meta(e)); stats.stored++;
  for (const c of subs) c.offer(e, from);
  return [true, ""];
}
const read = k => { try { return JSON.parse(fs.readFileSync(fileOf(k), "utf8")); } catch (_) { return null; } };
function match(f, m) {
  if (f.ids && !f.ids.includes(m.id)) return false;
  if (f.kinds && !f.kinds.includes(m.kind)) return false;
  if (f.authors && !f.authors.includes(m.pubkey)) return false;
  if (f.since && m.created_at < f.since) return false;
  if (f.until && m.created_at > f.until) return false;
  for (const [k, v] of Object.entries(f)) if (k[0] === "#" && Array.isArray(v) && !m.tags.some(t => t[0] === k.slice(1) && v.includes(t[1]))) return false;
  return true;
}
function query(filters) {
  const out = new Map();
  for (const f of filters) {
    let hits = []; for (const [k, m] of idx) if (match(f, m)) hits.push([k, m]);
    if (f.limit) { hits.sort((a, b) => b[1].created_at - a[1].created_at); hits = hits.slice(0, Math.min(+f.limit, 5000)); }
    for (const [k] of hits) out.set(k, 1);
  }
  return [...out.keys()].map(read).filter(Boolean);
}
const stats = { stored: 0, started: Date.now() };

// ---------- websocket (the phones connect here) ----------
function wsFrame(str) {
  const p = Buffer.from(str), n = p.length;
  const h = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([h, p]);
}
function wsAccept(req, socket) {
  const key = req.headers["sec-websocket-key"]; if (!key) return socket.destroy();
  const acc = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acc + "\r\n\r\n");
  socket.setNoDelay(true);
  let buf = Buffer.alloc(0), frag = [], alive = true;
  const conn = { subs: new Map(), send: s => { if (alive) try { socket.write(wsFrame(s)); } catch (_) {} },
    offer(e, from) { if (from === conn) return; for (const [id, fs_] of conn.subs) if (fs_.some(f => match(f, meta(e)))) conn.send(JSON.stringify(["EVENT", id, e])); } };
  subs.add(conn);
  const close = () => { if (!alive) return; alive = false; subs.delete(conn); try { socket.end(); } catch (_) {} };
  socket.on("close", close); socket.on("error", close);
  const ping = setInterval(() => { if (!alive) return clearInterval(ping); try { socket.write(Buffer.from([0x89, 0])); } catch (_) {} }, 30000);
  socket.on("data", chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 8e6) return close();
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80; let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const mk = masked ? buf.subarray(off, off + 4) : null; if (masked) off += 4;
      if (buf.length < off + len) return;
      const pl = Buffer.from(buf.subarray(off, off + len)); buf = buf.subarray(off + len);
      if (mk) for (let i = 0; i < pl.length; i++) pl[i] ^= mk[i & 3];
      if (op === 8) { try { socket.write(Buffer.from([0x88, 0])); } catch (_) {} return close(); }
      if (op === 9) { try { socket.write(Buffer.concat([Buffer.from([0x8a, pl.length]), pl])); } catch (_) {} continue; }
      if (op === 10) continue;
      if (op === 1 || op === 2 || op === 0) { frag.push(pl); if (!fin) continue; const msg = Buffer.concat(frag).toString("utf8"); frag = []; onMsg(conn, msg); }
    }
  });
}
function onMsg(conn, raw) {
  let m; try { m = JSON.parse(raw); } catch (_) { return; }
  if (!Array.isArray(m)) return;
  if (m[0] === "EVENT") {
    const e = m[1];
    if (e && Array.isArray(e.tags) && e.tags.some(t => t[0] === "t" && t[1] === "mjc-pair")) return conn.send(JSON.stringify(["OK", e.id, ...pair(e)]));
    const [ok, msg] = store(e, conn); conn.send(JSON.stringify(["OK", e && e.id, ok, msg]));
  } else if (m[0] === "REQ" && typeof m[1] === "string") {
    const fs_ = m.slice(2).filter(f => f && typeof f === "object");
    conn.subs.set(m[1], fs_);
    for (const e of query(fs_)) conn.send(JSON.stringify(["EVENT", m[1], e]));
    conn.send(JSON.stringify(["EOSE", m[1]]));
  } else if (m[0] === "CLOSE") conn.subs.delete(m[1]);
}
// a company admin pairs their company with this server: the app sends a signed note with the code shown on this PC
function pair(e) {
  if (!verifyEvent(e)) return [false, "invalid: bad signature"];
  const code = (e.tags.find(t => t[0] === "code") || [])[1];
  if (Math.abs(e.created_at - Date.now() / 1000) > 900) return [false, "invalid: check the phone's date and time"];
  if (!code || normCode(code) !== normCode(pairCode) || Date.now() - pairAt > 7 * 864e5) return [false, "invalid: wrong or old code. Look at the code on the server again"];
  let name = ""; try { name = String(JSON.parse(e.content).name || "").slice(0, 80); } catch (_) {}
  const had = cfg.companies.find(c => c.pk === e.pubkey);
  if (had) { had.name = name || had.name; had.active = true; } else cfg.companies.push({ pk: e.pubkey, name: name || "Company", at: Date.now(), active: true });
  saveCfg(); setCode();
  log(`Company paired: ${name || e.pubkey.slice(0, 12)}`); mirrorRestart();
  return [true, "paired:" + getPublicKey(Buffer.from(cfg.sk, "hex"))];
}

// ---------- copy in anything the phones sent through the public relays ----------
const MR = { socks: [], last: {}, status: {} };
function mirrorRestart() { for (const s of MR.socks) try { s.close(); } catch (_) {} MR.socks = []; if (cfg.companies.length && MIRROR.length && typeof WebSocket === "function") for (const url of MIRROR) mirrorOne(url, 0); }
function mirrorOne(url, attempt) {
  const pks = cfg.companies.filter(c => c.active !== false).map(c => c.pk); if (!pks.length) return;
  let ws; try { ws = new WebSocket(url); } catch (_) { return; }
  MR.socks.push(ws); let until = null, n = 0, live = false;
  const histReq = () => ws.send(JSON.stringify(["REQ", "h", { kinds: [KIND], authors: pks, limit: 500, ...(until ? { until } : {}) }]));
  ws.onopen = () => { MR.status[url] = "connected"; histReq(); };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m[0] === "EVENT") { const e = m[2]; if (e && e.created_at) { n++; if (m[1] === "h") until = Math.min(until || Infinity, e.created_at); store(e, null); } }
    else if (m[0] === "EOSE" && m[1] === "h") {
      if (n >= 450 && until) { n = 0; until = until - 1; ws.send(JSON.stringify(["CLOSE", "h"])); histReq(); return; } // more history: next page
      ws.send(JSON.stringify(["CLOSE", "h"]));
      if (!live) { live = true; ws.send(JSON.stringify(["REQ", "l", { kinds: [KIND], authors: pks, since: Math.floor(Date.now() / 1000) - 600 }])); }
      MR.last[url] = Date.now();
    }
  };
  ws.onclose = () => { MR.status[url] = "reconnecting"; if (MR.socks.includes(ws)) { MR.socks = MR.socks.filter(s => s !== ws); setTimeout(() => mirrorOne(url, attempt + 1), Math.min(300000, 5000 * 2 ** Math.min(attempt, 6))); } };
  ws.onerror = () => {};
}

// ---------- updates ----------
// Everything comes from the same place as the phones' updates: the jobcards/bakery-app GitHub project.
//  - the app part (what you see) updates straight away, like on the phones
//  - the server program itself updates at night (or when the PC starts): it downloads the new installer and runs it
//    quietly; the data folder is kept
const UPD = (process.env.JCS_UPDATE_URL || "https://raw.githubusercontent.com/jobcards/bakery-app/updates/").replace(/\/?$/, "/");
const UP = { state: "", checked: 0, latest: 0 };
const webBuild = () => cfg.webBuild || BUILD;
async function getJSON(u) { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }
async function checkUpdates(now) {
  if (process.env.JCS_UPDATES === "0" || typeof fetch !== "function") return;
  try {
    const u = await getJSON(UPD + "update.json?t=" + Date.now()); UP.checked = Date.now(); UP.latest = +u.web || 0;
    if (UP.latest > webBuild() && Array.isArray(u.files)) { // app part
      const tmp = PUB + ".new"; fs.rmSync(tmp, { recursive: true, force: true });
      for (const f of u.files) { if (f.includes("..")) continue; const r = await fetch(UPD + "web/" + f, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error("file " + f);
        const out = path.join(tmp, f); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, Buffer.from(await r.arrayBuffer())); }
      fs.cpSync(tmp, PUB, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true });
      cfg.webBuild = UP.latest; saveCfg(); log(`App updated to 1.0.${UP.latest}`);
    }
    // the server program (installed version on Windows only)
    const h = new Date().getHours();
    if (IS_EXE && !STORE && process.platform === "win32" && BUILD && UP.latest > BUILD && (now || h >= 1 && h < 5) && Date.now() - (cfg.setupTry || 0) > 6 * 3600e3) {
      const url = `https://github.com/jobcards/bakery-app/releases/download/build-${UP.latest}/JobCardsServerSetup.exe`;
      const r = await fetch(url, { signal: AbortSignal.timeout(600000) }); if (!r.ok) { UP.state = "waiting for the new installer"; return; }
      const buf = Buffer.from(await r.arrayBuffer()); if (buf.length < 1e6) return;
      const f = path.join(DATA, "update-setup.exe"); fs.writeFileSync(f, buf); cfg.setupTry = Date.now(); saveCfg();
      log(`Installing server update 1.0.${UP.latest}…`); UP.state = "installing";
      require("child_process").spawn(f, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    }
  } catch (e) { UP.state = "couldn't check (" + e.message + ")"; }
}
setInterval(() => checkUpdates(false), 3 * 3600e3);
setTimeout(() => checkUpdates(true), 20000); // the PC just started: a good time to update

// ---------- backups ----------
// Schedule (how often, what time, how many to keep) is set in the app's Server tab. Each backup can also be copied to
// other places: a second drive, a USB stick, or a cloud folder on this PC (Google Drive, OneDrive, Dropbox).
// A place that isn't there at backup time (USB stick out) gets the latest backup as soon as it is back.
const BAKSUB = "Workforce backups";
const bakCfg = () => ({ freq: "daily", hour: 2, keep: KEEP_BACKUPS, copies: [], ...(cfg.bak || {}) });
const FREQ = { "6h": 6 * 3600e3, "12h": 12 * 3600e3, daily: 864e5, weekly: 7 * 864e5 };
function backupDue(now = new Date()) {
  const b = bakCfg(), since = now.getTime() - (cfg.lastBackup || 0);
  if (b.freq === "6h" || b.freq === "12h") return since >= FREQ[b.freq] - 6 * 60e3;
  if (b.freq === "weekly") return now.getDay() === 0 && now.getHours() === b.hour && since > 6 * 864e5;
  return now.getHours() === b.hour && since > 20 * 3600e3;
}
function copyOut(name) {
  const b = bakCfg(), src = path.join(BAK, name); cfg.bakStatus = cfg.bakStatus || {};
  for (const c of b.copies) {
    const st = cfg.bakStatus[c.path] = { ...(cfg.bakStatus[c.path] || {}), tried: Date.now() };
    try {
      if (!fs.existsSync(c.path)) throw new Error("not plugged in or not found");
      const dir = path.join(c.path, BAKSUB); fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(src, path.join(dir, name + ".tmp")); fs.renameSync(path.join(dir, name + ".tmp"), path.join(dir, name));
      const all = fs.readdirSync(dir).filter(x => x.endsWith(".jobcards.gz")).sort();
      for (const old of all.slice(0, Math.max(0, all.length - b.keep))) { try { fs.unlinkSync(path.join(dir, old)); } catch (_) {} }
      Object.assign(st, { ok: true, last: name, at: Date.now(), err: "" });
    } catch (e) { Object.assign(st, { ok: false, err: e.message }); log(`Backup copy to ${c.path} failed: ${e.message}`); }
  }
  saveCfg();
}
// a place that missed the latest backup (USB stick was out, laptop drive asleep): catch it up when it is back
function catchUpCopies() {
  const latest = fs.readdirSync(BAK).filter(x => x.endsWith(".jobcards.gz")).sort().pop(); if (!latest) return;
  const st = cfg.bakStatus || {};
  if (bakCfg().copies.some(c => st[c.path]?.last !== latest && fs.existsSync(c.path))) copyOut(latest);
}
// places worth offering: other drives (USB sticks show as removable) and cloud folders on this PC
function bakPlaces() {
  const out = [], home = os.homedir(), seen = new Set(), add = (p, label, kind) => { if (p && !seen.has(p.toLowerCase()) && fs.existsSync(p)) { seen.add(p.toLowerCase()); out.push({ path: p, label, kind }); } };
  if (process.platform === "win32") {
    let disks = [];
    try { disks = JSON.parse(require("child_process").execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,VolumeName | ConvertTo-Json"], { timeout: 8000, windowsHide: true }).toString() || "[]"); if (!Array.isArray(disks)) disks = [disks]; } catch (_) {}
    const sys = (process.env.SystemDrive || "C:").toUpperCase();
    for (const d of disks) { const id = String(d.DeviceID || "").toUpperCase(); if (!id || id === sys) continue;
      const kind = d.DriveType === 2 ? "usb" : d.DriveType === 4 ? "network" : d.DriveType === 3 ? "drive" : ""; if (!kind) continue;
      add(id + "\\", `${d.VolumeName || (kind === "usb" ? "USB stick" : kind === "network" ? "Network drive" : "Drive")} (${id})`, kind); }
    for (const L of "DEFGHIJKLMNOPQRSTUVWXYZ") add(`${L}:\\My Drive`, `Google Drive (${L}:)`, "cloud");
  } else {
    for (const base of ["/media", "/mnt", "/Volumes"]) { try { for (const u of fs.readdirSync(base)) { const p1 = path.join(base, u); add(p1, u, "drive"); try { for (const v of fs.readdirSync(p1)) if (fs.statSync(path.join(p1, v)).isDirectory()) add(path.join(p1, v), v, "usb"); } catch (_) {} } } catch (_) {} }
  }
  try { for (const n of fs.readdirSync(home)) { if (/^OneDrive/i.test(n)) add(path.join(home, n), n.replace(/^OneDrive\s*-\s*/i, "OneDrive: "), "cloud"); if (/^(Google Drive|Dropbox|iCloudDrive|Box)$/i.test(n)) add(path.join(home, n), n, "cloud"); } } catch (_) {}
  add(path.join(home, "Documents"), "Documents on this PC", "drive");
  return out;
}
function backupNow(why) {
  const d = new Date(), z = n => String(n).padStart(2, "0"), stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}h${z(d.getMinutes())}`;
  const name = `backup-${stamp}.jobcards.gz`, f = path.join(BAK, name);
  const lines = [JSON.stringify({ jobcardsBackup: 1, at: Date.now(), companies: cfg.companies })];
  for (const k of idx.keys()) { const e = read(k); if (e) lines.push(JSON.stringify(e)); }
  fs.writeFileSync(f + ".tmp", zlib.gzipSync(lines.join("\n"))); fs.renameSync(f + ".tmp", f);
  const all = fs.readdirSync(BAK).filter(x => x.endsWith(".jobcards.gz")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - bakCfg().keep))) fs.unlinkSync(path.join(BAK, old));
  log(`Backup made (${why}): ${name}, ${lines.length - 1} records`); cfg.lastBackup = Date.now(); saveCfg();
  copyOut(name);
  return name;
}
function restore(buf) {
  let text; try { text = zlib.gunzipSync(buf).toString("utf8"); } catch (_) { text = buf.toString("utf8"); }
  const lines = text.split("\n").filter(Boolean); let head; try { head = JSON.parse(lines[0]); } catch (_) {}
  if (!head || !head.jobcardsBackup) throw new Error("This isn't a Job Cards backup file");
  for (const c of head.companies || []) if (!cfg.companies.some(x => x.pk === c.pk)) cfg.companies.push(c);
  saveCfg(); let n = 0;
  for (const l of lines.slice(1)) { try { const [ok, msg] = store(JSON.parse(l), null); if (ok && !msg) n++; } catch (_) {} }
  mirrorRestart(); log(`Backup restored: ${n} records put back`); return n;
}
setInterval(() => { try { if (backupDue()) backupNow("scheduled"); else catchUpCopies(); } catch (e) { log("Backup failed: " + e.message); } }, 5 * 60e3);
{ const late = (FREQ[bakCfg().freq] || 864e5) + 6 * 3600e3; if (!cfg.lastBackup || Date.now() - cfg.lastBackup > late) setTimeout(() => { if (idx.size) backupNow("catching up"); }, 60e3); }

// ---------- admin page ----------
// the server's controls only answer on this PC itself (not through the internet link). Inside the app they show
// once a company admin has signed in, so there's no separate server password.
function onThisPC(req) {
  const a = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  return (a === "127.0.0.1" || a === "::1") && !req.headers["cf-connecting-ip"] && !req.headers["cf-ray"] && !req.headers["x-forwarded-for"];
}
const send = (res, code, obj, h) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...(h || {}) }); res.end(JSON.stringify(obj)); };
function body(req, max) {
  return new Promise((ok, no) => { const c = []; let n = 0; req.on("data", d => { n += d.length; if (n > max) { no(new Error("too big")); req.destroy(); } else c.push(d); }); req.on("end", () => ok(Buffer.concat(c))); req.on("error", no); });
}
const companyCounts = () => { const n = {}; for (const m of idx.values()) n[m.pubkey] = (n[m.pubkey] || 0) + 1; return n; };
async function admin(req, res, url) {
  const p = url.pathname, m = req.method;
  if (!onThisPC(req)) return send(res, 403, { error: "Only on the server's own PC" });
  if (p === "/admin/api/status" && m === "GET") {
    const n = companyCounts(), files = fs.readdirSync(BAK).filter(x => x.endsWith(".jobcards.gz")).sort().reverse();
    if (Date.now() - pairAt > 7 * 864e5) setCode();
    return send(res, 200, { server: true, version: `1.0.${Math.max(BUILD, webBuild())}`, program: BUILD, update: UP, pk: getPublicKey(Buffer.from(cfg.sk, "hex")), urls: phoneUrls(), local: `ws://localhost:${PORT}`, code: pairCode, link: LINK, addresses: addresses(), companies: cfg.companies.map(c => ({ ...c, records: n[c.pk] || 0 })), records: idx.size,
      backups: files.map(f => ({ name: f, size: fs.statSync(path.join(BAK, f)).size })), lastBackup: cfg.lastBackup || 0, bak: bakCfg(), bakStatus: cfg.bakStatus || {}, bakDir: BAK, mirror: MR.status, started: stats.started });
  }
  // a company admin signed in to the app on this PC: the company joins this server without a code
  if (p === "/admin/api/pairlocal" && m === "POST") {
    let e; try { e = JSON.parse((await body(req, 1e5)).toString()); } catch (_) {}
    if (!e || !verifyEvent(e) || !e.tags.some(t => t[0] === "t" && t[1] === "mjc-pair") || Math.abs(e.created_at - Date.now() / 1000) > 900) return send(res, 400, { error: "Bad request" });
    let name = ""; try { name = String(JSON.parse(e.content).name || "").slice(0, 80); } catch (_) {}
    const had = cfg.companies.find(c => c.pk === e.pubkey);
    if (had) { had.name = name || had.name; had.active = true; } else cfg.companies.push({ pk: e.pubkey, name: name || "Company", at: Date.now(), active: true });
    saveCfg(); log(`Company joined on this PC: ${name || e.pubkey.slice(0, 12)}`); mirrorRestart(); announce();
    return send(res, 200, { pk: getPublicKey(Buffer.from(cfg.sk, "hex")), urls: phoneUrls(), local: `ws://localhost:${PORT}` });
  }
  if (p === "/admin/api/backup" && m === "POST") return send(res, 200, { name: backupNow("by hand") });
  if (p === "/admin/api/backupplaces" && m === "GET") return send(res, 200, { places: bakPlaces() });
  if (p === "/admin/api/backupcfg" && m === "POST") {
    let b; try { b = JSON.parse((await body(req, 2e4)).toString() || "{}"); } catch (_) { return send(res, 400, { error: "Bad request" }); }
    const cur = bakCfg(), n = { freq: FREQ[b.freq] ? b.freq : cur.freq, hour: Number.isInteger(+b.hour) && +b.hour >= 0 && +b.hour < 24 ? +b.hour : cur.hour, keep: Math.max(3, Math.min(365, +b.keep || cur.keep)), copies: cur.copies };
    if (Array.isArray(b.copies)) {
      const copies = [];
      for (const c of b.copies.slice(0, 6)) { const pth = String(c.path || "").trim(); if (!pth || !path.isAbsolute(pth)) return send(res, 400, { error: `"${pth}" isn't a full folder path` });
        if (!copies.some(x => x.path.toLowerCase() === pth.toLowerCase())) copies.push({ path: pth, label: String(c.label || pth).slice(0, 80) }); }
      for (const c of copies) if (!cur.copies.some(x => x.path === c.path)) { // a new place: check it can be written to
        try { if (!fs.existsSync(c.path)) throw new Error("not found"); const t = path.join(c.path, BAKSUB); fs.mkdirSync(t, { recursive: true }); fs.writeFileSync(path.join(t, ".write-test"), "ok"); fs.unlinkSync(path.join(t, ".write-test")); }
        catch (e) { return send(res, 400, { error: `Can't save backups in ${c.path} (${e.message})` }); } }
      n.copies = copies;
    }
    cfg.bak = n; saveCfg(); log(`Backup schedule: ${n.freq}, ${n.hour}:00, keep ${n.keep}, copies to ${n.copies.map(c => c.path).join(", ") || "nowhere else"}`);
    if (n.copies.length) catchUpCopies();
    return send(res, 200, { bak: n, bakStatus: cfg.bakStatus || {} });
  }
  if (p.startsWith("/admin/backups/") && m === "GET") {
    const f = path.basename(decodeURIComponent(p.slice(15))); const full = path.join(BAK, f);
    if (!f.endsWith(".jobcards.gz") || !fs.existsSync(full)) return send(res, 404, { error: "Not found" });
    res.writeHead(200, { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${f}"` }); return fs.createReadStream(full).pipe(res);
  }
  if (p === "/admin/api/restore" && m === "POST") { try { return send(res, 200, { restored: restore(await body(req, 2e9)) }); } catch (e) { return send(res, 400, { error: e.message }); } }
  if (p === "/admin/api/company" && m === "POST") {
    const b = JSON.parse((await body(req, 1e4)).toString() || "{}"); const c = cfg.companies.find(x => x.pk === b.pk);
    if (!c) return send(res, 404, { error: "No such company" });
    if (typeof b.active === "boolean") c.active = b.active;
    if (b.remove === true) cfg.companies = cfg.companies.filter(x => x !== c);
    saveCfg(); mirrorRestart(); return send(res, 200, {});
  }
  if (p === "/admin/api/update" && m === "POST") { await checkUpdates(true); return send(res, 200, { update: UP, version: `1.0.${Math.max(BUILD, webBuild())}` }); }
  if (p === "/admin/api/newcode" && m === "POST") { setCode(); return send(res, 200, { code: pairCode }); }
  send(res, 404, { error: "Not found" });
}
const addresses = () => {
  const ips = HOST === "127.0.0.1" ? [] : Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === "IPv4" && !i.internal).map(i => i.address);
  return { local: `http://localhost:${PORT}`, wifi: ips.map(ip => `${ip}:${PORT}`), public: process.env.PUBLIC_ADDRESS || LINK.url || "" };
};
// every address phones can use, best first
const phoneUrls = () => { const a = addresses(); return [...new Set([process.env.PUBLIC_ADDRESS, LINK.url && LINK.url.replace(/^https:/, "wss:"), ...a.wifi.map(w => "ws://" + w)].filter(Boolean))]; };

// ---------- internet link ----------
// So phones on mobile data can reach this PC without anyone opening the router: a free Cloudflare link
// (cloudflared, installed next to the server). Its address can change when the PC restarts; the server tells the
// phones the new one (see "where phones find this server").
const LINK = { url: "", state: "off", tries: 0 };
function startLink() {
  if (IS_EXE && process.platform === "win32" && !LINK.cleaned) { LINK.cleaned = 1; try { require("child_process").execSync("taskkill /F /IM cloudflared.exe", { stdio: "ignore", windowsHide: true }); } catch (_) {} } // an old link left behind
  const exe = process.env.CLOUDFLARED || [path.join(HOME, "cloudflared.exe"), path.join(HOME, "cloudflared")].find(f => fs.existsSync(f));
  if (!exe || process.env.JCS_LINK === "0") { LINK.state = "off"; return; }
  LINK.state = "starting";
  const cp = require("child_process").spawn(exe, ["tunnel", "--no-autoupdate", "--url", `http://localhost:${PORT}`], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const look = d => { const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(d)); if (m && m[0] !== LINK.url) { LINK.url = m[0]; LINK.state = "on"; LINK.tries = 0; log(`Internet link ready: ${LINK.url}`); setTimeout(announce, 4000); } };
  cp.stdout.on("data", look); cp.stderr.on("data", look);
  cp.on("exit", () => { LINK.url = ""; LINK.state = "starting"; LINK.tries++; setTimeout(startLink, Math.min(300000, 5000 * 2 ** Math.min(LINK.tries, 6))); });
  cp.on("error", () => { LINK.state = "off"; });
  process.on("exit", () => { try { cp.kill(); } catch (_) {} });
}

// ---------- where phones find this server ----------
// The server puts a small signed note on the public relays: "the server with this connection code is at these
// addresses". The app finds it by the code alone, and phones of paired companies keep finding its current address.
let annT = null;
function announce() {
  clearTimeout(annT); annT = setTimeout(announce, 15 * 60e3);
  const urls = phoneUrls(); if (!urls.length || !MIRROR.length || typeof WebSocket !== "function") return;
  const ev = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), tags: [["d", "mjc-srv"], ["t", "mjc-srv"], ["c", codeHash(pairCode)]], content: JSON.stringify({ urls, v: 1 }) }, Buffer.from(cfg.sk, "hex"));
  for (const url of MIRROR) { try { const ws = new WebSocket(url); const t = setTimeout(() => { try { ws.close(); } catch (_) {} }, 15000);
    ws.onopen = () => ws.send(JSON.stringify(["EVENT", ev])); ws.onmessage = () => { clearTimeout(t); try { ws.close(); } catch (_) {} }; ws.onerror = () => {}; } catch (_) {} }
}

// ---------- web ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".ico": "image/x-icon" };
function serveFile(res, rel, root) {
  if (rel.endsWith("/")) rel += "index.html";
  const f = path.normalize(path.join(root, rel));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
  fs.createReadStream(f).pipe(res);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x"), p = decodeURIComponent(url.pathname);
  if (p.startsWith("/admin/")) return admin(req, res, url).catch(e => { if (!res.headersSent) send(res, 500, { error: "Server error" }); console.error(e); });

  if ((req.headers.accept || "").includes("application/nostr+json")) { res.writeHead(200, { "Content-Type": "application/nostr+json", "Access-Control-Allow-Origin": "*" }); return res.end(JSON.stringify({ name: "Job Cards company server", software: "jobcards-server", supported_nips: [1, 11] })); }
  if (p === "/app" ) { res.writeHead(302, { Location: "/app/" }); return res.end(); }
  if (p.startsWith("/app/")) return serveFile(res, p.slice(4), PUB);
  serveFile(res, p, PUB); // the app itself is the server's page
});
server.on("upgrade", (req, socket) => { if ((req.headers.upgrade || "").toLowerCase() === "websocket") wsAccept(req, socket); else socket.destroy(); });
server.listen(PORT, HOST, () => {
  const a = addresses();
  console.log("\nJob Cards company server is running.\n");
  console.log(`  Open on this PC:         ${a.local}`);
  for (const w of a.wifi) console.log(`  Server address on Wi-Fi: ${w}`);
  console.log(`\n  Companies on this server: ${cfg.companies.length}   Records kept: ${idx.size}`);
  console.log(`  Connection code: ${pairCode}  (type it in the app: Settings > Company server)`);
  if (typeof WebSocket !== "function") console.log("\n  Note: this Node.js is too old to copy in from the public relays. Install the LTS version from nodejs.org.");
  console.log("\nLeave this window open. Close it to stop the server.\n");
  mirrorRestart(); startLink(); setTimeout(announce, 3000);
  if (OPEN) setTimeout(openWindow, 400);
});
server.on("error", e => { if (e.code === "EADDRINUSE") { console.log("The server is already running on this PC."); if (OPEN) openWindow(); setTimeout(() => process.exit(0), 800); } else throw e; });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
