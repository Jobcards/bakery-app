// Helper for test_server.py: talks to the company server like the app does. Prints JSON results.
import { generateSecretKey, getPublicKey, finalizeEvent, SimplePool } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
const [cmd, url, ...a] = process.argv.slice(2);
const pool = new SimplePool();
const ev = (sk, tags, content, at) => finalizeEvent({ kind: 30078, created_at: at || Math.floor(Date.now() / 1000), tags, content: content || "x" }, hexToBytes(sk));
const pub = async (e) => { try { await Promise.any(pool.publish([url], e)); return { ok: true }; } catch (err) { return { ok: false, msg: String(err.errors?.[0]?.message || err.message || err) }; } };
let out;
if (cmd === "key") { const sk = bytesToHex(generateSecretKey()); out = { sk, pk: getPublicKey(hexToBytes(sk)) }; }
else if (cmd === "pair") out = await pub(ev(a[0], [["t", "mjc-pair"], ["code", a[1]]], JSON.stringify({ name: a[2] || "Test Co" })));
else if (cmd === "put") out = await pub(ev(a[0], [["d", a[1]], ["t", "mjc1"]], a[2] || "x".repeat(+a[3] || 10)));
else if (cmd === "find") { const evs = await pool.querySync([url], { kinds: [30078], "#t": ["mjc-srv"] }, { maxWait: 4000 }); evs.sort((x, y) => y.created_at - x.created_at); out = evs.map(e => ({ pk: e.pubkey, c: (e.tags.find(t => t[0] === "c") || [])[1], urls: JSON.parse(e.content).urls })); }
else if (cmd === "get") { const evs = await pool.querySync([url], { kinds: [30078], authors: [a[0]] }, { maxWait: 4000 }); out = { n: evs.length, ds: evs.map(e => e.tags.find(t => t[0] === "d")[1]).sort(), sizes: evs.map(e => e.content.length) }; }
console.log(JSON.stringify(out)); pool.close([url]); setTimeout(() => process.exit(0), 50);
