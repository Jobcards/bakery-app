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
//  - The admin page is at http://localhost:8080 on this PC. The app itself is at http://localhost:8080/app/
// Everything is kept in the "data" folder next to this file.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto"), os = require("os"), zlib = require("zlib");
const { verifyEvent, finalizeEvent, getPublicKey } = require("./nostr.js");

// installed as one program (JobCardsServer.exe): its files sit next to the program
const IS_EXE = (() => { try { return require("node:sea").isSea(); } catch (_) { return false; } })();
const HOME = process.env.JCS_HOME || (IS_EXE ? path.dirname(process.execPath) : __dirname);
const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(HOME, "data");
const PUB = process.env.PUBLIC_DIR || path.join(HOME, "public");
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

// ---------- backups ----------
function backupNow(why) {
  const d = new Date(), z = n => String(n).padStart(2, "0"), stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}h${z(d.getMinutes())}`;
  const name = `backup-${stamp}.jobcards.gz`, f = path.join(BAK, name);
  const lines = [JSON.stringify({ jobcardsBackup: 1, at: Date.now(), companies: cfg.companies })];
  for (const k of idx.keys()) { const e = read(k); if (e) lines.push(JSON.stringify(e)); }
  fs.writeFileSync(f + ".tmp", zlib.gzipSync(lines.join("\n"))); fs.renameSync(f + ".tmp", f);
  const all = fs.readdirSync(BAK).filter(x => x.endsWith(".jobcards.gz")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) fs.unlinkSync(path.join(BAK, old));
  log(`Backup made (${why}): ${name}, ${lines.length - 1} records`); cfg.lastBackup = Date.now(); saveCfg();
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
setInterval(() => { const d = new Date(); if (d.getHours() === 2 && Date.now() - (cfg.lastBackup || 0) > 20 * 3600e3) backupNow("nightly"); }, 10 * 60e3);
if (!cfg.lastBackup || Date.now() - cfg.lastBackup > 26 * 3600e3) setTimeout(() => { if (idx.size) backupNow("catching up"); }, 60e3);

// ---------- admin page ----------
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString("hex");
function signedIn(req) { const m = /(?:^|;\s*)jcs=([a-f0-9]{64})/.exec(req.headers.cookie || ""); return !!(m && cfg.sessions[m[1]]); }
const send = (res, code, obj, h) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...(h || {}) }); res.end(JSON.stringify(obj)); };
function body(req, max) {
  return new Promise((ok, no) => { const c = []; let n = 0; req.on("data", d => { n += d.length; if (n > max) { no(new Error("too big")); req.destroy(); } else c.push(d); }); req.on("end", () => ok(Buffer.concat(c))); req.on("error", no); });
}
const companyCounts = () => { const n = {}; for (const m of idx.values()) n[m.pubkey] = (n[m.pubkey] || 0) + 1; return n; };
async function admin(req, res, url) {
  const p = url.pathname, m = req.method;
  if (p === "/admin/api/status" && m === "GET") {
    if (!cfg.admin) return send(res, 200, { setup: true });
    if (!signedIn(req)) return send(res, 200, { signin: true });
    const n = companyCounts(), files = fs.readdirSync(BAK).filter(x => x.endsWith(".jobcards.gz")).sort().reverse();
    if (Date.now() - pairAt > 7 * 864e5) setCode();
    return send(res, 200, { code: pairCode, link: LINK, addresses: addresses(), companies: cfg.companies.map(c => ({ ...c, records: n[c.pk] || 0 })), records: idx.size,
      backups: files.map(f => ({ name: f, size: fs.statSync(path.join(BAK, f)).size })), lastBackup: cfg.lastBackup || 0, mirror: MR.status, started: stats.started });
  }
  if (p === "/admin/api/setup" && m === "POST") {
    if (cfg.admin) return send(res, 409, { error: "There is already a server password. Sign in instead" });
    const b = JSON.parse((await body(req, 1e4)).toString() || "{}"); const pw = String(b.password || "");
    if (pw.length < 8) return send(res, 400, { error: "Use a password of 8 or more characters" });
    const salt = crypto.randomBytes(16).toString("hex"); cfg.admin = { salt, hash: hashPw(pw, salt) };
    const tok = crypto.randomBytes(32).toString("hex"); cfg.sessions[tok] = Date.now(); saveCfg();
    return send(res, 200, {}, { "Set-Cookie": `jcs=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
  }
  if (p === "/admin/api/signin" && m === "POST") {
    const b = JSON.parse((await body(req, 1e4)).toString() || "{}");
    if (!cfg.admin || !crypto.timingSafeEqual(Buffer.from(hashPw(b.password || "", cfg.admin.salt)), Buffer.from(cfg.admin.hash))) { await new Promise(r => setTimeout(r, 800)); return send(res, 401, { error: "Wrong password" }); }
    const tok = crypto.randomBytes(32).toString("hex"); cfg.sessions[tok] = Date.now(); saveCfg();
    return send(res, 200, {}, { "Set-Cookie": `jcs=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
  }
  if (!signedIn(req)) return send(res, 401, { error: "Sign in" });
  if (p === "/admin/api/backup" && m === "POST") return send(res, 200, { name: backupNow("by hand") });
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
  if (p === "/" || p === "/index.html") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }); return res.end(ADMIN_HTML); }
  if ((req.headers.accept || "").includes("application/nostr+json")) { res.writeHead(200, { "Content-Type": "application/nostr+json", "Access-Control-Allow-Origin": "*" }); return res.end(JSON.stringify({ name: "Job Cards company server", software: "jobcards-server", supported_nips: [1, 11] })); }
  if (p === "/app" ) { res.writeHead(302, { Location: "/app/" }); return res.end(); }
  if (p.startsWith("/app/")) return serveFile(res, p.slice(4), PUB);
  res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found");
});
server.on("upgrade", (req, socket) => { if ((req.headers.upgrade || "").toLowerCase() === "websocket") wsAccept(req, socket); else socket.destroy(); });
server.listen(PORT, HOST, () => {
  const a = addresses();
  console.log("\nJob Cards company server is running.\n");
  console.log(`  Admin page on this PC:   ${a.local}`);
  for (const w of a.wifi) console.log(`  Server address on Wi-Fi: ${w}`);
  console.log(`\n  Companies on this server: ${cfg.companies.length}   Records kept: ${idx.size}`);
  console.log(`  Connection code: ${pairCode}  (type it in the app: Settings > Company server)`);
  if (typeof WebSocket !== "function") console.log("\n  Note: this Node.js is too old to copy in from the public relays. Install the LTS version from nodejs.org.");
  console.log("\nLeave this window open. Close it to stop the server.\n");
  mirrorRestart(); startLink(); setTimeout(announce, 3000);
  if (IS_EXE && process.env.JCS_OPEN !== "0" && !cfg.admin) require("child_process").exec(`start "" "http://localhost:${PORT}"`); // first run: open the page
});
server.on("error", e => { if (e.code === "EADDRINUSE") { console.log("The server is already running on this PC. Opening its page…"); if (IS_EXE) require("child_process").exec(`start "" "http://localhost:${PORT}"`); setTimeout(() => process.exit(0), 1500); } else throw e; });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));

const ADMIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Job Cards server</title>
<style>body{font:15px/1.45 system-ui,Segoe UI,Arial,sans-serif;margin:0;background:#F2F4F8;color:#1B2333}header{background:#23335D;color:#fff;padding:18px 24px}h1{margin:0;font-size:20px}main{max-width:860px;margin:0 auto;padding:18px}
section{background:#fff;border:1px solid #DDE3EC;border-radius:12px;padding:16px 18px;margin:0 0 14px}h2{font-size:16px;margin:0 0 8px}.code{font:700 34px/1 ui-monospace,Consolas,monospace;letter-spacing:6px;color:#23335D}.mono{font-family:ui-monospace,Consolas,monospace}
button,.btn{font:inherit;font-weight:600;background:#23335D;color:#fff;border:0;border-radius:9px;padding:9px 14px;cursor:pointer;text-decoration:none;display:inline-block}button.plain{background:#E9EDF4;color:#23335D}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:7px 6px;border-top:1px solid #EEF1F6;font-size:14px}.hint{color:#5B6577;font-size:13.5px}input{font:inherit;padding:9px 10px;border:1.5px solid #CBD3E1;border-radius:9px;width:260px}.err{color:#AF3131}.ok{color:#1E7A46}</style></head>
<body><header><h1>Job Cards company server</h1></header><main id="m">Loading…</main>
<script>
const $=s=>document.querySelector(s),api=async(p,o)=>{const r=await fetch(p,o);const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||"Error");return j};
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const kb=n=>n>1e6?(n/1e6).toFixed(1)+" MB":Math.ceil(n/1e3)+" KB",when=t=>t?new Date(t).toLocaleString():"never";
async function load(){const s=await api("/admin/api/status");
 if(s.setup)return $("#m").innerHTML=\`<section><h2>Choose a password for this server</h2><p class="hint">Only for this admin page. Keep it safe.</p><input id="pw" type="password" placeholder="8 or more characters"> <button id="go">Save</button> <span id="e" class="err"></span></section>\`,$("#go").onclick=()=>api("/admin/api/setup",{method:"POST",body:JSON.stringify({password:$("#pw").value})}).then(load).catch(e=>$("#e").textContent=e.message);
 if(s.signin)return $("#m").innerHTML=\`<section><h2>Sign in</h2><input id="pw" type="password" placeholder="Server password"> <button id="go">Sign in</button> <span id="e" class="err"></span></section>\`,$("#go").onclick=()=>api("/admin/api/signin",{method:"POST",body:JSON.stringify({password:$("#pw").value})}).then(load).catch(e=>$("#e").textContent=e.message);
 const net=s.link.state==="on"?'<span class="ok">● Online: phones can reach this server from anywhere</span>':s.link.state==="starting"?'<span>● Connecting to the internet…</span>':s.addresses.wifi.length?'<span>● Phones on this Wi-Fi only</span>':'<span class="err">● Phones cannot reach this server yet</span>';
 $("#m").innerHTML=\`<section><h2>Connect a company</h2><p>\${net}</p><p class="hint">On the company admin's phone, open the Job Cards app and go to <b>Settings &gt; Company server</b>. Type this code and tap <b>Connect</b>. That's all: the company's phones then sync through this server and everything is kept and backed up here.</p>
  <div class="code" id="code">\${s.code}</div><p class="hint">Each code works for one company. A new one appears after it's used.</p><button class="plain" id="nc">New code</button></section>
 <section><h2>Companies on this server</h2>\${s.companies.length?\`<table><tr><th>Company</th><th>Records kept</th><th>Since</th><th></th></tr>\${s.companies.map(c=>\`<tr><td>\${esc(c.name)}\${c.active===false?' <span class="err">(switched off)</span>':""}</td><td>\${c.records}</td><td>\${new Date(c.at).toLocaleDateString()}</td><td><button class="plain" data-pk="\${c.pk}" data-on="\${c.active===false}">\${c.active===false?"Switch on":"Switch off"}</button></td></tr>\`).join("")}</table>\`:'<p class="hint">None yet.</p>'}
  <p class="hint">A switched-off company's phones keep working through the public relays, but nothing new is kept here.</p></section>
 <section><h2>Backups</h2><p>Last backup: <b>\${when(s.lastBackup)}</b>. A backup is made every night at 2am and kept for 30 days. The data in it is encrypted by the phones.</p>
  <p><button id="bk">Back up now</button> <label class="btn plain" style="background:#E9EDF4;color:#23335D">Restore from a backup file<input id="rs" type="file" accept=".gz" hidden></label> <span id="bm"></span></p>
  <p class="hint">To keep a copy somewhere else, download a backup and save it on a USB stick or in Google Drive.</p>
  \${s.backups.length?\`<table>\${s.backups.map(b=>\`<tr><td class="mono">\${esc(b.name)}</td><td>\${kb(b.size)}</td><td><a class="btn plain" style="background:#E9EDF4;color:#23335D" href="/admin/backups/\${encodeURIComponent(b.name)}">Download</a></td></tr>\`).join("")}</table>\`:""}</section>
 <section><h2>Status</h2><p>Records kept: <b>\${s.records}</b>. Running since \${when(s.started)}.</p><p class="hint">Copying from public relays: \${Object.entries(s.mirror).map(([u,v])=>esc(u.replace("wss://",""))+" "+v).join(", ")||"–"}</p>
  <p class="hint">Use the app on this PC: <a href="/app/">open Job Cards</a></p></section>\`;
 $("#nc").onclick=()=>api("/admin/api/newcode",{method:"POST"}).then(load);
 $("#bk").onclick=async()=>{$("#bm").textContent="Backing up…";try{await api("/admin/api/backup",{method:"POST"});load()}catch(e){$("#bm").textContent=e.message}};
 $("#rs").onchange=async e=>{const f=e.target.files[0];if(!f||!confirm("Put back everything in "+f.name+"? Newer changes are kept."))return;$("#bm").textContent="Restoring…";try{const r=await api("/admin/api/restore",{method:"POST",body:f});$("#bm").innerHTML='<span class="ok">'+r.restored+' records put back</span>';setTimeout(load,1500)}catch(x){$("#bm").innerHTML='<span class="err">'+esc(x.message)+'</span>'}};
 document.querySelectorAll("[data-pk]").forEach(b=>b.onclick=()=>{if(b.dataset.on!=="true"&&!confirm("Switch this company off on this server?"))return;api("/admin/api/company",{method:"POST",body:JSON.stringify({pk:b.dataset.pk,active:b.dataset.on==="true"})}).then(load)});
}
load().catch(e=>$("#m").textContent=e.message);setInterval(()=>{if(!document.querySelector("input:focus"))load().catch(()=>{})},15000);
</script></body></html>`;
