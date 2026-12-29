import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { readPage, pickPages, score, sitemapsIn } from "../../lib.mjs";

const ORIGINS = new Set(["https://frdtlab.com", "https://www.frdtlab.com"]);
const UA = "Mozilla/5.0 (compatible; FRDTLAB-Scorecard/3.0; +https://frdtlab.com/scorecard)";
const MAX = 1_500_000;

// Only public web addresses: nothing on a private network, no odd ports, no logins in the address.
export function privateIP(ip) {
  const v4 = ip.toLowerCase().replace(/^::ffff:/, "");
  if (isIP(v4) === 4) { const [a, b] = v4.split(".").map(Number); return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19)); }
  return !/^[23][0-9a-f]{3}:/i.test(ip) || /^2002:|^2001:0{0,4}:|^2001:db8:/i.test(ip);
}
export class Refused extends Error {}
export async function guard(u, dns = lookup) {
  const url = new URL(u);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && !["80", "443"].includes(url.port)) || isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes(".")) throw new Refused("address");
  let ips; try { ips = await dns(url.hostname, { all: true }); } catch { throw new Refused("notfound"); }
  if (!ips.length || ips.some((i) => privateIP(i.address))) throw new Refused("address");
  return { url, ip: ips[0] };
}
// Connects only to the exact public address that was just checked, so a name can't switch to a private one in between.
function pinned(u, { headers, signal, ip }) {
  return new Promise((yes, no) => {
    const url = new URL(u), lookup1 = (_h, o, cb) => (o && o.all ? cb(null, [ip]) : cb(null, ip.address, ip.family));
    const r = (url.protocol === "https:" ? https : http).get(url, { headers: { ...headers, "accept-encoding": "gzip, deflate, br" }, signal, lookup: lookup1, agent: false }, (res) => {
      const enc = String(res.headers["content-encoding"] || "").toLowerCase(), un = enc === "br" ? zlib.createBrotliDecompress() : enc === "gzip" || enc === "deflate" ? zlib.createUnzip() : null;
      const body = un ? res.pipe(un) : res; if (un) res.on("error", (e) => un.destroy(e));
      body.cancel = () => { res.destroy(); };
      yes({ status: res.statusCode, headers: { get: (k) => { const v = res.headers[k]; return Array.isArray(v) ? v.join(", ") : v ?? null; } }, body });
    });
    r.on("error", no);
  });
}
async function get(u, { ms = 7000, until = Infinity, type, dns, fetcher = pinned } = {}) {
  const left = Math.min(ms, until - Date.now()); if (left < 200) throw new Error("time");
  const stop = AbortSignal.timeout(left); let url = u;
  for (let hop = 0; hop < 5; hop++) {
    const { ip } = await guard(url, dns);
    const r = await fetcher(url, { ip, signal: stop, headers: { "user-agent": UA, accept: type || "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "accept-language": "en-US,en;q=0.8" } });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { r.body?.cancel(); url = new URL(r.headers.get("location"), url).href; continue; }
    const chunks = []; let n = 0; if (r.body) for await (const c of r.body) { chunks.push(c); n += c.length; if (n > MAX) break; }
    return { status: r.status, url, headers: r.headers, text: new TextDecoder().decode(Buffer.concat(chunks)) };
  }
  throw new Error("redirects");
}
const quiet = (p) => p.catch(() => null);
export function cleanAddress(s) {
  s = String(s || "").trim(); if (!s || s.length > 300 || /\s/.test(s)) return null;
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/]+\.[a-z]+:\d/i.test(s) ? s : "https://" + s); return /^https?:$/.test(u.protocol) && /\.[a-z0-9-]{2,}$/i.test(u.hostname) ? u.origin + "/" : null; } catch { return null; }
}

export async function check(address, opts = {}) {
  const start = cleanAddress(address); if (!start) return [400, { error: "address" }];
  opts = { until: Date.now() + 16000, ...opts }; // one check never runs longer than this
  let h; try { h = await get(start, opts); } catch (e) { if (e instanceof Refused) return [400, { error: e.message }]; try { h = await get(start.replace("https:", "http:"), opts); } catch { return [502, { error: "unreachable" }]; } }
  if (h.status === 401 || h.status === 403 || h.status === 429 || h.status === 503) return [502, { error: "turned_away" }];
  if (h.status >= 400) return [502, { error: "unreachable" }];
  if (!/html/i.test(h.headers.get("content-type") || "html")) return [502, { error: "unreachable" }];
  if (/<title>\s*(just a moment|attention required|access denied|verifying you are human)/i.test(h.text)) return [502, { error: "turned_away" }];
  const home = readPage(h.text, h.url), origin = new URL(h.url).origin;
  const [rb, ...inner] = await Promise.all([quiet(get(origin + "/robots.txt", { ...opts, ms: 5000 })), ...pickPages(home).map((u) => quiet(get(u, { ...opts, ms: 6000 })))]);
  // A missing robots.txt (4xx) allows everyone; a server error means we can't tell.
  const robots = !rb || rb.status >= 500 ? null : rb.status >= 400 || /^\s*<(!doctype|html)/i.test(rb.text) ? "" : rb.text;
  const named = robots ? sitemapsIn(robots) : []; let sitemap = { found: false }, unsure = false;
  for (const u of [...named.slice(0, 1), origin + "/sitemap.xml", origin + "/sitemap_index.xml"]) {
    const m = await quiet(get(u, { ...opts, ms: 4000, type: "application/xml,text/xml,*/*" })); if (!m || m.status >= 500) { unsure = true; continue; }
    if (m.status < 400 && /<(urlset|sitemapindex)\b/i.test(m.text)) { const d = [...m.text.matchAll(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/gi)].map((x) => x[1]).filter((x) => Date.parse(x) <= Date.now() + 864e5).sort((a, b) => Date.parse(b) - Date.parse(a)); sitemap = { found: true, newest: d[0] }; break; }
  }
  if (!sitemap.found && unsure) sitemap = null;
  const pages = inner.filter((p) => p && p.status < 400 && /html/i.test(p.headers.get("content-type") || "")).map((p) => readPage(p.text, p.url)).filter((p, i, a) => p.url !== home.url && a.findIndex((q) => q.url === p.url) === i);
  return [200, { site: new URL(home.url).hostname.replace(/^www\./, ""), ...score({ home, pages, robots, xRobots: h.headers.get("x-robots-tag") || "", sitemap }) }];
}

export default async (req) => {
  const origin = req.headers.get("origin") || "", ok = ORIGINS.has(origin);
  const H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", vary: "Origin", "x-content-type-options": "nosniff", ...(ok ? { "access-control-allow-origin": origin } : {}) };
  if (req.method === "OPTIONS") return new Response(null, { status: ok ? 204 : 403, headers: { ...H, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
  if (!ok || req.method !== "POST") return new Response('{"error":"not_allowed"}', { status: 403, headers: H });
  let body; try { const t = await req.text(); if (t.length > 1000) throw 0; body = JSON.parse(t); } catch { return new Response('{"error":"address"}', { status: 400, headers: H }); }
  try { const [status, out] = await check(body && body.site); return new Response(JSON.stringify(out), { status, headers: H }); }
  catch { return new Response('{"error":"unreachable"}', { status: 502, headers: H }); }
};
export const config = { path: "/site-check", rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 180, windowLimit: 8 } };
