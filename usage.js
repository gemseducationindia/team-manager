// Auto dialler usage log (Jay, 23 Dec): who signs in to the dialler / Central Team Manager, when they are active, what they do
// (Start, Pause, saved calls), from which IP address and rough place. Events are kept in this browser and sent in small batches
// sealed to the dialler's log key (dialler-usage.yml → dialler.py usage), which saves each one sealed to the ADMIN logins only.
// Admins read it on the Auto dialler tab → Usage. A browser can't see its own public IP, so it asks a "what is my IP" service.
(() => {
  "use strict";
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  const Q = "gems-dialler-usage", VISIT = "gems-dialler-visit", NEW_VISIT = 30 * 60e3, BEAT = 5 * 60e3;
  const IPK = "gems-hub-ip", IP_TTL = 10 * 60e3, IPRE = /^[0-9a-f.:]{3,45}$/i, LOCK = "gems-hub-iploc";   // shared with the Reports Hub
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toB64 = (u) => { let s = ""; for (const x of new Uint8Array(u)) s += String.fromCharCode(x); return btoa(s); };
  const read = () => { try { return JSON.parse(ls.get(Q)) || []; } catch (e) { return []; } };
  let C = null, timer = null, sending = false, ipP = null, sentAt = Date.now();
  const locP = {};

  const ipNow = () => { try { const c = JSON.parse(ls.get(IPK)); return c && Date.now() - c.t < IP_TTL ? c.ip : null; } catch (e) { return null; } };
  function getIp() {
    const c = ipNow(); if (c) return Promise.resolve(c);
    return ipP || (ipP = (async () => {
      for (const [url, pick] of [["https://api64.ipify.org?format=json", (t) => JSON.parse(t).ip], ["https://api.ipify.org?format=json", (t) => JSON.parse(t).ip], ["https://icanhazip.com/", (t) => t]]) {
        try {
          const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(4000) });
          const ip = r.ok && String(pick(await r.text()) || "").trim();
          if (ip && IPRE.test(ip)) { ls.set(IPK, JSON.stringify({ ip, t: Date.now() })); return ip; }
        } catch (e) {}
      }
      return null;
    })().finally(() => { ipP = null; }));
  }
  const locs = () => { try { return JSON.parse(ls.get(LOCK)) || {}; } catch (e) { return {}; } };
  const locOf = (ip) => (ip && locs()[ip]) || null;
  const isp = (o) => String(o || "").replace(/^AS\d+\s+/, "").split(/,| AS for /)[0].replace(/\b(private|pvt|ltd|limited|llc|inc)\b\.?/gi, "").replace(/\s+/g, " ").replace(/[\s,.]+$/, "").trim();
  const fmtLoc = (city, region, cc, org) => {
    const place = [city, region].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(", ") + (cc && cc !== "IN" && cc !== "India" ? ", " + cc : "");
    return [place, isp(org)].filter(Boolean).join(" · ").slice(0, 80) || null;
  };
  function getLoc(ip) {
    if (!ip) return Promise.resolve(null);
    const c = locOf(ip); if (c) return Promise.resolve(c);
    return locP[ip] || (locP[ip] = (async () => {
      const e = encodeURIComponent(ip);
      for (const [url, pick] of [[`https://ipinfo.io/${e}/json`, (j) => fmtLoc(j.city, j.region, j.country, j.org)],
        [`https://ipapi.co/${e}/json/`, (j) => !j.error && fmtLoc(j.city, j.region, j.country_code, j.org)],
        [`https://ipwho.is/${e}`, (j) => j.success !== false && fmtLoc(j.city, j.region, j.country_code, j.connection && j.connection.isp)]]) {
        try {
          const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(4000) });
          const loc = r.ok && pick(await r.json());
          if (loc) { const m = locs(), k = Object.keys(m); if (k.length > 30) delete m[k[0]]; m[ip] = loc; ls.set(LOCK, JSON.stringify(m)); return loc; }
        } catch (e) {}
      }
      return null;
    })().finally(() => { delete locP[ip]; }));
  }
  const device = () => { const u = navigator.userAgent; return (/Mobi|Android|iPhone/.test(u) ? "Phone" : "Computer") + " · " + (/Edg\//.test(u) ? "Edge" : /Chrome\//.test(u) ? "Chrome" : /Firefox\//.test(u) ? "Firefox" : /Safari\//.test(u) ? "Safari" : "Browser"); };

  // e: in (sign-in), visit (page opened again after 30 min away), active (page in view, one growing stretch {at, to}), out (sign-out),
  // start / pause (with the list), saved (a call saved to the CRM, with the lead), outcome (quick outcome button)
  function track(e, r, u) {
    u = u || (C && C.u); if (!u) return;
    const q = read().filter((x) => x.u === u).slice(-150), ip = ipNow(), loc = locOf(ip);
    q.push(Object.assign({ at: new Date().toISOString(), u, e }, r ? { r: String(r).slice(0, 120) } : {}, ip ? { ip } : {}, loc ? { loc } : {}));
    if (!ip) getIp().then(getLoc); else if (!loc) getLoc(ip);
    ls.set(Q, JSON.stringify(q));
    clearTimeout(timer); timer = setTimeout(flush, e === "in" || e === "out" ? 2000 : 30000);
  }
  // time active: checked every 5 minutes while the page is in view; sent every 30 minutes, with the next event, or when the page closes
  function beat() {
    if (!C || document.hidden) return;
    const now = Date.now(), q = read(), last = q.filter((x) => x.u === C.u && x.e === "active").pop(), ip = ipNow(), loc = locOf(ip);
    if (last && now - Date.parse(last.to) < 2 * BEAT && last.ip === (ip || last.ip)) last.to = new Date(now).toISOString();
    else q.push(Object.assign({ at: new Date(now - BEAT).toISOString(), to: new Date(now).toISOString(), u: C.u, e: "active" }, ip ? { ip } : {}, loc ? { loc } : {}));
    ls.set(Q, JSON.stringify(q)); ls.set(VISIT, String(now));
    if (!ip) getIp().then(getLoc);
    if (now - sentAt > 30 * 60e3) flush();
  }
  async function seal(logkey, obj) {
    const P = { name: "ECDH", namedCurve: "P-256" };
    const srv = await crypto.subtle.importKey("spki", b64(logkey), P, false, []);
    const eph = await crypto.subtle.generateKey(P, true, ["deriveKey"]);
    const k = await crypto.subtle.deriveKey({ name: "ECDH", public: srv }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj))));
    const body = new Uint8Array(12 + ct.length); body.set(iv); body.set(ct, 12);
    return toB64(await crypto.subtle.exportKey("spki", eph.publicKey)) + "." + toB64(body);
  }
  async function flush(keepalive) {
    if (sending || !C || !C.token()) return;
    const u16 = C.u.slice(0, 16);
    if (!keepalive && read().some((x) => x.u === C.u && (!x.ip || !x.loc))) await getLoc(await getIp());
    const ip = ipNow();
    const q = read().filter((x) => x.u === C.u).slice(0, 40)
      .map((x) => (x.ip || !ip || Date.now() - Date.parse(x.at) > 15 * 60e3 ? x : Object.assign({}, x, { ip })))
      .map((x) => (x.loc || !locOf(x.ip) ? x : Object.assign({}, x, { loc: locOf(x.ip) })));
    if (!q.length) return;
    sending = true;
    try {
      const logkey = await C.logkey(); if (!logkey) return;
      const data = await seal(logkey, { u: u16, name: C.name(), agent: C.agent() || "", ua: device(),
        ev: q.map(({ at, e, r, ip, loc, to }) => Object.assign({ at, e }, r ? { r } : {}, ip ? { ip } : {}, loc ? { loc } : {}, to ? { to } : {})) });
      const r = await fetch(`https://api.github.com/repos/${C.repo}/actions/workflows/dialler-usage.yml/dispatches`, { method: "POST", keepalive: !!keepalive,
        headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + C.token(), "X-GitHub-Api-Version": "2022-11-28" },
        body: JSON.stringify({ ref: "main", inputs: { u: u16, data } }) });
      if (r.ok) { sentAt = Date.now(); const sent = new Set(q.map((x) => x.at + x.e)); ls.set(Q, JSON.stringify(read().filter((x) => !sent.has(x.at + x.e)))); }
    } catch (e) {} finally { sending = false; }
  }
  function start(ctx, signedIn) {
    C = ctx;
    const last = +ls.get(VISIT) || 0;
    if (signedIn) track("in"); else if (Date.now() - last > NEW_VISIT) track("visit");
    ls.set(VISIT, String(Date.now()));
    getIp().then(getLoc);
    if (start.done) return; start.done = true;
    setInterval(beat, BEAT);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - (+ls.get(VISIT) || 0) > NEW_VISIT) track("visit"); if (!document.hidden) ls.set(VISIT, String(Date.now())); });
    addEventListener("pagehide", () => { if (read().length) flush(true); });
    flush();
  }

  // ---------- admins: the Usage view ----------
  const EV = { in: "Signed in", visit: "Opened the page", active: "Active", out: "Signed out", start: "Pressed Start", pause: "Pressed Pause", saved: "Saved a call", outcome: "Logged an outcome" };
  const fmt = (s) => new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const mins = (r) => r.e === "active" && r.to ? Math.max(0, Math.round((Date.parse(r.to) - Date.parse(r.at)) / 60e3)) : 0;
  const dur = (m) => m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "");
  const ago = (s) => { const m = Math.round((Date.now() - Date.parse(s)) / 60e3); return m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
  async function openRec(line, pk, u16) {
    try {
      const j = JSON.parse(line), w = j.k && j.k[u16]; if (!w) return null;
      const k = await crypto.subtle.importKey("raw", await crypto.subtle.decrypt({ name: "RSA-OAEP" }, pk, b64(w)), "AES-GCM", false, ["decrypt"]);
      const c = b64(j.c);
      return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: c.slice(0, 12) }, k, c.slice(12))));
    } catch (e) { return null; }
  }
  async function load(ctx) {
    const months = [0, 1, 2].map((i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return d.toISOString().slice(0, 7); });
    const out = [];
    for (const m of months) {
      const r = await fetch(`https://raw.githubusercontent.com/${ctx.repo}/dialler-usage/usage/${m}.jsonl?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) continue;
      const lines = (await r.text()).split("\n").filter(Boolean);
      out.push(...(await Promise.all(lines.map((l) => openRec(l, ctx.pk, ctx.u.slice(0, 16))))).filter(Boolean).flat());
    }
    // a page that closed while sending sends the same events again next time: keep each once, an active stretch at its longest
    const once = new Map();
    for (const r of out) if (r.site !== "hub") { const k = [r.u, r.at, r.e].join("|"), o = once.get(k); if (!o || (r.to || "") > (o.to || "")) once.set(k, r); }
    return [...once.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  }
  // el: container; ctx: {h, pk, u, repo, agents: [{name, email, school}]}
  async function view(el, ctx) {
    const h = ctx.h;
    el.replaceChildren(h("div", { class: "panel" }, h("div", { class: "empty" }, "Loading usage…")));
    let R;
    try { R = await load(ctx); } catch (e) { el.replaceChildren(h("div", { class: "banner bad" }, "Couldn't read the usage log.")); return; }
    const S = { q: "", who: null };
    const who = (k) => (k && ctx.agents.find((a) => a.id === k || a.email === k)) || {};   // events carry her id (her email before 30 Dec 2026)
    const nameOf = (r) => who(r.agent).name || r.name || r.u;
    const people = () => {
      const by = {};
      for (const r of R) (by[r.u] = by[r.u] || []).push(r);
      const rows = Object.entries(by).map(([u, rs]) => {
        const last = rs[0], seen = rs.map((r) => r.to || r.at).sort().pop(), ins = rs.filter((r) => r.e === "in" || r.e === "visit"), lastIn = ins[0], d7 = Date.now() - 7 * 864e5;
        return { u, name: nameOf(last), agent: who(last.agent).email || last.agent, school: who(last.agent).school || (last.agent ? "Central desk" : "Manager / admin"),
          last, seen, lastIn, mins: rs.filter((r) => Date.parse(r.at) >= d7).reduce((t, r) => t + mins(r), 0), sessions: ins.filter((r) => Date.parse(r.at) >= d7).length, actions: rs.filter((r) => ["start", "pause", "saved", "outcome"].includes(r.e) && Date.parse(r.at) >= d7).length,
          ips: [...new Set(rs.map((r) => r.ip).filter(Boolean))] };
      });
      // counsellors with a dialler who have never opened it
      for (const a of ctx.agents) if (!rows.some((r) => r.agent === a.email)) rows.push({ u: null, name: a.name, agent: a.email, school: a.school || "Central desk", last: null, seen: "", lastIn: null, mins: 0, sessions: 0, actions: 0, ips: [] });
      return rows.sort((a, b) => a.seen < b.seen ? 1 : -1);
    };
    const draw = () => {
      const rows = people(), q = S.q.trim().toLowerCase();
      const match = (r) => !q || [r.name, nameOf(r), who(r.agent).email || r.agent, r.school, r.ip, r.loc, r.e].some((x) => String(x || "").toLowerCase().includes(q));
      const table = h("table", { class: "utable" }, h("thead", null, h("tr", null, ["Person", "School", "Last signed in", "Last active", "Last IP and place", "Sign-ins (7 days)", "Time active (7 days)", "Actions (7 days)"].map((t) => h("th", null, t)))),
        h("tbody", null, rows.filter((r) => !q || match({ name: r.name, agent: r.agent, school: r.school, ip: r.ips.join(" "), loc: r.last && r.last.loc })).map((r) => h("tr", { class: r.u && S.who === r.u ? "sel" : "", onclick: () => { if (r.u) { S.who = S.who === r.u ? null : r.u; draw(); } } },
          h("td", null, h("b", null, r.name), r.agent && r.agent !== r.name ? h("div", { class: "note" }, r.agent) : null),
          h("td", null, r.school),
          h("td", null, r.lastIn ? fmt(r.lastIn.at) : h("span", { class: "no" }, "Never")),
          h("td", null, r.last ? ago(r.seen) : "–"),
          h("td", null, r.last && r.last.ip ? [r.last.ip, r.last.loc ? h("div", { class: "note" }, r.last.loc) : null, r.ips.length > 1 ? h("div", { class: "note" }, r.ips.length + " different IPs") : null] : "–"),
          h("td", null, String(r.sessions)), h("td", null, r.mins ? dur(r.mins) : "–"), h("td", null, String(r.actions))))));
      const feed = R.filter((r) => (!S.who || r.u === S.who) && match(r)).slice(0, 200);
      el.replaceChildren(
        h("div", { class: "head" }, h("div", null, h("h2", null, "Auto dialler usage"), h("p", { class: "sub" }, "Who opens the dialler, when they are active, what they press, and from which IP address. Only admins can see this.")),
          h("button", { class: "btn", onclick: () => view(el, ctx) }, "Refresh")),
        h("input", { type: "search", placeholder: "Search a name, school, IP or place", value: S.q, style: "width:100%;max-width:420px;margin:4px 0 12px", oninput: (e) => { S.q = e.target.value; clearTimeout(draw.t); draw.t = setTimeout(draw, 250); } }),
        h("div", { class: "panel", style: "overflow:auto" }, table),
        h("h3", { style: "margin:18px 0 8px" }, S.who ? "History: " + ((rows.find((r) => r.u === S.who) || {}).name || "") : "Latest activity"),
        h("div", { class: "panel", style: "overflow:auto" }, feed.length ? h("table", { class: "utable" }, h("thead", null, h("tr", null, ["When", "Person", "What", "IP", "Place", "Device"].map((t) => h("th", null, t)))),
          h("tbody", null, feed.map((r) => h("tr", null, h("td", null, fmt(r.at)), h("td", null, nameOf(r)), h("td", null, (EV[r.e] || r.e) + (mins(r) ? " for " + dur(mins(r)) : "") + (r.r ? " · " + r.r : "")), h("td", null, r.ip || "–"), h("td", null, r.loc || "–"), h("td", null, r.ua || "–")))))
          : h("div", { class: "empty" }, "No activity yet.")),
        h("p", { class: "note" }, "Tracking started on 23 Dec 2026. Places are rough (city level); on mobile data they often show the operator's hub city."));
    };
    draw();
  }
  window.DiallerUsage = { start, track, flush, view };
})();
