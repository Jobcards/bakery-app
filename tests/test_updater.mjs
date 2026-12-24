// Runs the phone's real updater (src/vendor.js) with stand-ins for the Android parts and the update channel.
// node tests/test_updater.mjs
import { build } from "esbuild";
const store = {}, files = {}, calls = []; let down = 0, failAt = null, hang = false, web = 70;
const ls = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
globalThis.M = {
  Filesystem: { writeFile: async (o) => { files[o.path] = o.data; }, stat: async (o) => { if (!(o.path in files)) throw new Error("no file"); return {}; }, getUri: async (o) => ({ uri: "file:///data/" + o.path }),
    readdir: async () => ({ files: [...new Set(Object.keys(files).map((f) => f.split("/")[0]))].map((name) => ({ name })) }), rmdir: async (o) => { for (const f of Object.keys(files)) if (f.startsWith(o.path + "/")) delete files[f]; } },
  WebView: { setServerBasePath: async (o) => calls.push("set " + o.path), persistServerBasePath: async () => calls.push("persist") },
  App: { getInfo: async () => ({ build: "60", version: "1.0.60", id: "com.bakerytech.jobcards" }), addListener() {} } };
const mock = { name: "mock", setup(b) { b.onResolve({ filter: /^@capacitor\// }, (a) => ({ path: a.path, namespace: "m" }));
  b.onLoad({ filter: /.*/, namespace: "m" }, () => ({ contents: "export const {Filesystem,WebView,App}=globalThis.M;export const Directory={Data:'D',Cache:'C'},Share={},registerPlugin=()=>({}),Capacitor={isNativePlatform:()=>true,isPluginAvailable:()=>false};" })); } };
const out = await build({ entryPoints: ["src/vendor.js"], bundle: true, format: "iife", write: false, plugins: [mock], logLevel: "error" });
const FILES = ["index.html", "build.js", "vendor.js", "i18n.js"];
globalThis.fetch = async (url, o) => {
  if (url.includes("update.json")) return { ok: true, json: async () => ({ web, version: "1.0." + web, minNative: 12, files: FILES }) };
  const f = url.split("/web/")[1].split("?")[0]; down++;
  if (f === failAt) { if (hang) return { ok: true, arrayBuffer: () => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))) }; throw new Error("no signal"); }
  return { ok: true, arrayBuffer: async () => new TextEncoder().encode("file " + f).buffer };
};
let shown = []; const start = (b) => { globalThis.window = { APP_BUILD: b, onUpdate: (i) => shown.push(i.type) }; globalThis.localStorage = ls; (0, eval)(out.outputFiles[0].text); return window.Updater; };
let n = 0, bad = 0; const ok = (t, c, x = "") => { n++; if (!c) bad++; console.log(c ? "PASS" : "FAIL", t, x); };
const st = globalThis.setTimeout;
let U = start(60);
failAt = "vendor.js"; ok("broken download reports an error", await U.check() === "error" && !U.hasPending());
await U.markGood(); ok("what was downloaded is kept", Object.keys(files).length === 2);
hang = true; globalThis.setTimeout = (f, ms) => st(f, Math.min(ms, 30)); ok("a download that hangs gives up", await U.check() === "error"); globalThis.setTimeout = st;
failAt = null; down = 0; ok("next try finishes it, only fetching what's missing", await U.check() === "web" && down === 2 && U.hasPending() && shown.includes("web"), down);
ok("all files are there", FILES.every((f) => Buffer.from(files["www-70/" + f], "base64").toString() === "file " + f));
ok("switches to the new version", await U.apply() === true && calls.at(-1) === "set /data/www-70");
U = start(70); await U.markGood(); ok("new version opened: it's kept for next time", calls.at(-1) === "persist" && !store["upd.try"]);
ok("then it's up to date", await U.check() === "current");
web = 71; await U.check(); await U.apply(); U = start(70); ok("closed before it finished opening: gets another try", await U.check() === "web");
await U.apply(); U = start(70); ok("fails twice: that version is skipped", await U.check() === "current" && store["upd.bad"] === "71");
web = 72; ok("the next version still comes through", await U.check() === "web");
console.log(`${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
