// Pure reading and scoring. No network here, so it can be tested on saved pages.
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "-", ndash: "-", middot: "·", copy: "©", reg: "®", trade: "™", hellip: "…", rarr: "→" };
export const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === "#") { const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " "; }
  return ENT[e.toLowerCase()] ?? m;
});
const INLINE = /<\/?(?:a|b|i|em|strong|span|small|u|sup|sub|mark|font|abbr|wbr)\b[^>]*>/gi;
const squash = (s) => decode(s.replace(INLINE, "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const attrs = (tag) => { const o = {}; const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g; const body = tag.replace(/^<\/?[a-z0-9]+/i, "").replace(/\/?>$/, ""); let m; while ((m = re.exec(body))) o[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? ""); return o; };
const tags = (html, name) => (html.match(new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, "gi")) || []).map(attrs);

export function readPage(html, url) {
  const noComments = html.replace(/<!--[\s\S]*?-->/g, " ");
  const jsonld = [];
  for (const m of noComments.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { jsonld.push(JSON.parse(m[1].trim())); } catch { /* broken block: ignored, as a machine would */ } }
  const head = (noComments.match(/<head\b[\s\S]*?<\/head>/i) || [noComments.slice(0, 60000)])[0];
  const bare = noComments.replace(/<(script|style|template|svg|noscript|iframe|select)\b[\s\S]*?<\/\1>/gi, " ");
  const title = squash((bare.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || ["", ""])[1]);
  const metas = tags(head, "meta");
  const meta = (n) => (metas.find((m) => (m.name || m.property || "").toLowerCase() === n) || {}).content || "";
  const body = bare.replace(/<head\b[\s\S]*?<\/head>/i, " ").replace(/<title\b[\s\S]*?<\/title>/gi, " ");
  const main = body.replace(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi, " ");
  const text = squash(body);
  const headings = [...body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({ level: +m[1], text: squash(m[2]) })).filter((h) => h.text);
  const summaries = [...body.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi)].map((m) => squash(m[1])).filter(Boolean);
  const paras = [...main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => squash(m[1])).filter((t) => t.split(" ").length >= 8);
  const links = [];
  for (const m of body.matchAll(/<a\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/a>/gi)) { const h = attrs(`<a ${m[1]}>`).href; if (!h) continue; try { links.push({ href: new URL(h, url).href, text: squash(m[2]).slice(0, 80) }); } catch { /* not a web address */ } }
  const times = [...tags(body, "time").map((t) => t.datetime), meta("article:modified_time"), meta("article:published_time"), meta("og:updated_time")].filter(Boolean);
  return { url, title, description: meta("description"), robotsMeta: [meta("robots"), meta("googlebot")].filter(Boolean).join(", "), text, words: text ? text.split(" ").length : 0, headings, summaries, firstPara: paras[0] || "", links, jsonld, times };
}

// robots.txt, by the published standard: most specific group, longest rule, Allow wins a tie.
export function robotsAllows(txt, bot, path = "/") {
  const groups = []; let cur = null, lastUA = false;
  for (const raw of txt.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, "").trim(); const i = line.indexOf(":"); if (i < 1) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === "user-agent") { if (!lastUA) { cur = { uas: [], rules: [] }; groups.push(cur); } cur.uas.push(v.toLowerCase()); lastUA = true; }
    else if (k === "allow" || k === "disallow") { lastUA = false; if (cur && v) cur.rules.push({ allow: k === "allow", v }); }
  }
  const b = bot.toLowerCase();
  let mine = groups.filter((g) => g.uas.includes(b)); if (!mine.length) mine = groups.filter((g) => g.uas.includes("*"));
  let best = null;
  for (const r of mine.flatMap((g) => g.rules)) {
    const re = new RegExp("^" + r.v.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(path) && (!best || r.v.length > best.v.length || (r.v.length === best.v.length && r.allow))) best = r;
  }
  return !best || best.allow;
}
export const sitemapsIn = (txt) => [...txt.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);

export const SEARCH_BOTS = [["Googlebot", "Google", 8], ["OAI-SearchBot", "ChatGPT", 6], ["PerplexityBot", "Perplexity", 2], ["Bingbot", "Bing and Copilot", 2], ["Claude-SearchBot", "Claude", 2]];
export const TRAINING_BOTS = [["GPTBot", "OpenAI"], ["ClaudeBot", "Anthropic"], ["Google-Extended", "Google Gemini"]];

const flat = (node, out = []) => { if (Array.isArray(node)) node.forEach((n) => flat(n, out)); else if (node && typeof node === "object") { out.push(node); Object.values(node).forEach((v) => { if (v && typeof v === "object") flat(v, out); }); } return out; };
const types = (n) => [].concat(n["@type"] || []).map(String);
const ORG = /^(Organization|Corporation|LocalBusiness|ProfessionalService|OnlineStore|OnlineBusiness|Store|Restaurant|MedicalBusiness|LegalService|HomeAndConstructionBusiness|GeneralContractor|Dentist|Physician|RealEstateAgent|FinancialService|EducationalOrganization|NGO|Person|.*Business|.*Service|.*Store|.*Contractor)$/;
const PROFILE = /^https?:\/\/(?:[a-z0-9-]+\.)*(linkedin\.com|facebook\.com|instagram\.com|youtube\.com|tiktok\.com|x\.com|twitter\.com|pinterest\.com|yelp\.com|bbb\.org|crunchbase\.com|g2\.com|trustpilot\.com|wikipedia\.org|wikidata\.org|github\.com|substack\.com|g\.page|threads\.net|threads\.com)\//i;
const NICE = { "linkedin.com": "LinkedIn", "facebook.com": "Facebook", "instagram.com": "Instagram", "youtube.com": "YouTube", "tiktok.com": "TikTok", "x.com": "X", "twitter.com": "X", "pinterest.com": "Pinterest", "yelp.com": "Yelp", "bbb.org": "the BBB", "crunchbase.com": "Crunchbase", "g2.com": "G2", "trustpilot.com": "Trustpilot", "wikipedia.org": "Wikipedia", "wikidata.org": "Wikidata", "github.com": "GitHub", "substack.com": "Substack", "g.page": "Google", "threads.net": "Threads", "threads.com": "Threads" };
const profileName = (u) => { try { const h = new URL(u).hostname.replace(/^www\./, ""); const m = PROFILE.exec(u); return m ? NICE[m[1].toLowerCase()] || m[1] : h; } catch { return u; } };
const QWORD = /^(how|what|why|when|where|which|who|can|do|does|is|are|should|will|how much|how long)\b/i;
const KEY = [["about", /\b(about|our-story|who-we-are|team|company)\b/i], ["what you sell", /\b(services?|solutions?|products?|shop|collections?|pricing|plans?|what-we-do|work-with)\b/i], ["questions", /\b(faqs?|help|questions|how-it-works)\b/i], ["proof", /\b(reviews?|testimonials?|case-stud(?:y|ies)|results|portfolio|our-work|projects|customers|the-work)\b/i], ["news", /\b(blog|news|articles?|resources|insights|guides?|learn)\b/i]];

export function pickPages(home, max = 4) {
  const base = new URL(home.url), host = base.hostname.replace(/^www\./, ""), out = [];
  for (const [, re] of KEY) {
    const hit = home.links.find((l) => { const u = new URL(l.href); return /^https?:$/.test(u.protocol) && u.hostname.replace(/^www\./, "") === host && u.pathname !== "/" && u.pathname !== base.pathname && !/\.(pdf|jpe?g|png|zip|webp|svg|mp4)$/i.test(u.pathname) && re.test(u.pathname.replace(/[_/]/g, " ").replace(/^ /, "")) && !out.includes(u.origin + u.pathname); });
    if (hit && out.length < max) { const u = new URL(hit.href); out.push(u.origin + u.pathname); }
  }
  return out;
}

const cut = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s);
const list = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);
const plural = (n, w) => `${n.toLocaleString("en-US")} ${w}${n === 1 ? "" : "s"}`;

// facts: { home, pages[], robots: string|null (null = could not tell), xRobots, sitemap: {found, newest}|null, now }
export function score(f) {
  const { home, pages } = f, all = [home, ...pages], now = f.now || Date.now(), C = [];
  const DO = {"Access for AI search tools": "Let AI search tools in", "Permission to quote your home page": "Let Google quote your home page", "A list of your pages": "Give search tools a list of your pages", "Words that show without code": "Put your words where AI can see them", "Main pages found and read": "Link your main pages", "What you are, said up top": "Say what you are, up top", "Name and details labeled": "Label your name and details", "Profiles linked": "Link your profiles", "Buyers’ questions answered": "Answer your buyers’ questions", "Proof to point to": "Show your proof", "A recent date": "Show you’re current"};
  const add = (id, group, name, max, got, found, why, fix) => C.push({ id, group, name, todo: DO[name], max, got, state: got === null ? "unknown" : got >= max ? "pass" : got > 0 ? "part" : "fail", found, why, fix });
  const path = new URL(home.url).pathname || "/";

  if (f.robots === null) add("bots", "in", "Access for AI search tools", 20, null, "Your permissions file (robots.txt) didn’t load, so we couldn’t tell.", "That file tells each AI search tool whether it may read you.", "Check that /robots.txt opens in a browser.");
  else {
    const no = SEARCH_BOTS.filter(([b]) => !robotsAllows(f.robots, b, path)), got = SEARCH_BOTS.reduce((s, [b, , p]) => s + (robotsAllows(f.robots, b, path) ? p : 0), 0);
    const tr = TRAINING_BOTS.filter(([b]) => !robotsAllows(f.robots, b, path)).map(([, n]) => n);
    add("bots", "in", "Access for AI search tools", 20, got, (no.length ? `Your permissions file (robots.txt) blocks ${list(no.map((x) => x[1]))}.` : "Google, ChatGPT, Perplexity, Bing and Claude may all read you.") + (tr.length ? ` It also keeps ${list(tr)} from training on your pages. That’s your choice and costs no points.` : ""), "OpenAI says a site that blocks its search reader won’t be shown in ChatGPT search answers.", no.length ? `Ask whoever runs your site to allow ${list(no.map((x) => x[0]))} in robots.txt.` : "");
  }
  const dir = `${home.robotsMeta}, ${f.xRobots || ""}`.toLowerCase(), noindex = /\bnoindex\b|\bnone\b/.test(dir), nosnip = /\bnosnippet\b|max-snippet\s*:\s*0(?!\d)/.test(dir);
  add("show", "in", "Permission to quote your home page", 10, noindex ? 0 : nosnip ? 3 : 10, noindex ? "Your home page tells search engines to leave it out." : nosnip ? "Your home page tells Google not to quote it." : "Nothing on your home page stops Google from listing or quoting it.", "Google only uses pages in AI answers if it can list them and show a snippet.", noindex ? "Remove the noindex setting from your home page." : nosnip ? "Remove the nosnippet setting from your home page." : "");
  if (f.sitemap === null) add("map", "in", "A list of your pages", 5, null, "Your sitemap didn’t load, so we couldn’t tell.", "A sitemap helps search tools find pages your menu doesn’t link.", "Check that /sitemap.xml opens in a browser.");
  else add("map", "in", "A list of your pages", 5, f.sitemap.found ? 5 : 0, f.sitemap.found ? "We found your sitemap." : "We didn’t find a sitemap in the usual places.", "A sitemap helps search tools find pages your menu doesn’t link.", f.sitemap.found ? "" : "Turn on the sitemap in your site builder, then name it in robots.txt.");

  const w = home.words;
  add("text", "read", "Words that show without code", 20, w >= 250 ? 20 : w >= 80 ? 10 : 0, `We read ${plural(w, "word")} on your home page before any code ran.`, "A page that builds itself with code can look empty to a tool that doesn’t run it.", w >= 250 ? "" : w >= 80 ? "Put more of what you do in plain text on the home page, not in pictures or pop-ups." : "Ask your developer to send the page’s text from the server, so it’s there before any code runs.");
  const inner = pages.filter((p) => p.words >= 80).length;
  add("pages", "read", "Main pages found and read", 5, inner >= 3 ? 5 : inner ? 3 : 0, inner ? `We followed your links and read ${plural(inner, "more page")}.` : "We couldn’t reach a readable About, Services or Questions page from your home page.", "AI answers come from the page that covers the question, which often isn’t the home page.", inner >= 3 ? "" : "Link your About, Services and Questions pages straight from the home page.");

  const h1 = (home.headings.find((h) => h.level === 1) || {}).text || "", generic = /^(home|homepage|welcome|untitled|index|my site)$/i.test(home.title.split(/\s*[|·–—-]\s*/)[0] || "");
  const parts = [[home.title && !generic, "a page title that says what you do"], [home.description.length >= 50, "a page description"], [h1, "a main headline"]], miss = parts.filter((p) => !p[0]).map((p) => p[1]);
  add("line", "know", "What you are, said up top", 8, [0, 3, 5, 8][3 - miss.length], miss.length ? `Missing: ${list(miss)}.` : "You have a title, a description and a main headline.", "These are the first words a machine reads about you.", miss.length ? `Add ${list(miss)}. Use the words a buyer would.` : "");
  const nodes = all.flatMap((p) => flat(p.jsonld)), orgs = nodes.filter((n) => types(n).some((t) => ORG.test(t)) && n.name), org = orgs.find((n) => n.url || n.logo || n.sameAs || n.address) || orgs[0];
  add("label", "know", "Name and details labeled", 6, org ? (org.url || org.logo || org.sameAs || org.address ? 6 : 3) : 0, org ? `Your code labels you as “${cut(String(org.name), 60)}”.` : "Your code doesn’t label your business name or details.", "Google says AI answers don’t require this. It still removes doubt about which company you are.", org ? "" : "Add Organization or LocalBusiness details to your home page. Most site builders have a setting for it.");
  const profs = [...new Set([...all.flatMap((p) => p.links.map((l) => l.href)), ...nodes.flatMap((n) => [].concat(n.sameAs || []).map(String))].filter((u) => PROFILE.test(u) && !/\/(share|sharer|intent|shareArticle)\b/i.test(u)).map(profileName))];
  add("prof", "know", "Profiles linked", 6, profs.length >= 2 ? 6 : profs.length ? 3 : 0, profs.length ? `You link to ${list(profs.slice(0, 5))}.` : "We found no links to your profiles on other sites.", "Matching profiles help a machine trust that you’re one real company.", profs.length >= 2 ? "" : "Link your LinkedIn, review and social profiles in the footer, all with the same business name.");

  const qs = [...new Set(all.flatMap((p) => [...p.headings.map((h) => h.text), ...p.summaries]).filter((t) => t.endsWith("?") && QWORD.test(t) && t.split(" ").length >= 4))];
  add("ask", "repeat", "Buyers’ questions answered", 7, qs.length >= 4 ? 7 : qs.length ? 4 : 0, qs.length ? `We found ${plural(qs.length, "question")}, like “${cut(qs[0], 90)}”` : "We found no headings written as a buyer’s question.", "People ask AI full questions. A page that asks and answers the same one is easy to quote.", qs.length >= 4 ? "" : "Take the four questions buyers ask on calls. Make each a heading, with the answer in two sentences under it.");
  const rated = nodes.some((n) => n.aggregateRating || types(n).some((t) => /^(Review|AggregateRating)$/.test(t))), proofLink = all.flatMap((p) => p.links).find((l) => KEY[3][1].test((l.text + " " + new URL(l.href).pathname).replace(/[_/]/g, " "))), proofWords = all.some((p) => /\b(testimonials?|case stud(?:y|ies)|\d[\d,]*\+? (?:reviews|customers|clients|projects)|rated \d|award[- ]winning|what (?:our )?(?:clients|customers) say)\b/i.test(p.text));
  add("proof", "repeat", "Proof to point to", 7, rated || (proofLink && proofWords) ? 7 : proofLink || proofWords ? 4 : 0, rated ? "Your reviews or ratings are labeled for machines." : proofLink ? `You link to proof${proofLink.text ? `: “${cut(proofLink.text, 50)}”` : ""}.` : proofWords ? "You mention reviews or results, but they don’t have a page of their own." : "We found no reviews, case studies or results.", "A claim with proof behind it is safer for AI to repeat.", rated || (proofLink && proofWords) ? "" : "Give your best results one page: the problem, what you did and the number.");
  const stamps = [...all.flatMap((p) => p.times), ...nodes.flatMap((n) => [n.dateModified, n.datePublished]), f.sitemap && f.sitemap.newest].map((d) => Date.parse(d)).filter((t) => t > 0 && t < now + 864e5), newest = stamps.length ? Math.max(...stamps) : 0, days = newest ? Math.max(0, Math.round((now - newest) / 864e5)) : null;
  add("fresh", "repeat", "A recent date", 6, days === null ? 0 : days <= 120 ? 6 : days <= 365 ? 3 : 0, days === null ? "We found no dates on your pages." : `The newest date we found is ${new Date(newest).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}.`, "An old or missing date gives AI a reason to use a newer source.", days !== null && days <= 120 ? "" : "Update one important page and show the date you did it.");

  const known = C.filter((c) => c.got !== null), max = known.reduce((s, c) => s + c.max, 0), raw = Math.round((known.reduce((s, c) => s + c.got, 0) / max) * 100);
  const shut = noindex || (f.robots !== null && !robotsAllows(f.robots, "Googlebot", path)), total = shut ? Math.min(raw, 30) : raw;
  return { score: total, capped: shut && raw > 30, tier: total <= 40 ? "invisible" : total <= 75 ? "emerging" : "signal-strong", checks: C, read: { title: cut(home.title, 160), description: cut(home.description, 260), headline: cut(h1, 160), first: cut(home.firstPara, 320) }, pages: all.map((p) => p.url) };
}
