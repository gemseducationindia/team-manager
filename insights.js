// User Insights tab of the Central Team Manager. Reads the encrypted insights file this login can open (built by
// insights.py, published by refresh_insights.sh to the team-insights branch) and shows how each counsellor works: the central desk, or one school at a time (admins).
(() => {
  "use strict";
  const COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#6a4ce2", "#ee7fac"];   // one per counsellor, fixed order
  const CRM = "https://gemseducation.m.frappe.cloud/crm/leads/";
  const CRIT = { opening: "Opening", discovery: "Understanding the need", knowledge: "School knowledge", objections: "Handling concerns",
    next_step: "Next step fixed", close: "Close and recap", communication: "Communication" };
  const FLAGS = { inaccurate_claim: "Wrong information given", fee_issue: "Fee mistake", uncertain_info: "Unsure answers",
    crm_data: "CRM data not captured", hot_lead_risk: "Hot lead at risk", missed_future_lead: "Missed a future lead",
    process_gap: "Process not followed", conduct: "Conduct" };
  const LATE = 10 * 60, EARLY = 18 * 60;   // "started after 10:00", "finished before 18:00"

  let h, D = null, FULL = null, S = { period: "last7", from: null, to: null, who: -1, trend: "active", open: {}, group: "Central desk" }, EL = null, CTX = null;

  // ---------- groups (Jay 28 Dec): the central desk and each school's counsellors, as in the auto dialler ----------
  // Admins pick a group; manager logins only get the central desk in their file. D = FULL cut to one group, people re-numbered,
  // so everything below works on one team at a time.
  const CENTRAL = "Central desk";
  const grpOf = (p) => p.g || CENTRAL;
  function view(F, g) {
    const keep = F.people.map((p, i) => grpOf(p) === g ? i : -1).filter((i) => i >= 0);
    const nw = new Map(keep.map((o, j) => [o, j]));
    const re = (xs) => xs.filter((r) => nw.has(r.a)).map((r) => Object.assign({}, r, { a: nw.get(r.a) }));
    return Object.assign({}, F, { people: keep.map((i) => F.people[i]), hyg: keep.map((i) => F.hyg[i]), days: re(F.days), audits: re(F.audits),
      bookings: re(F.bookings), funnel: F.funnel.filter((r) => nw.has(r[1])).map((r) => [r[0], nw.get(r[1])].concat(r.slice(2))) });
  }
  function setGroup(g) {
    const groups = [...new Set(FULL.people.map(grpOf))];
    S.group = groups.includes(g) ? g : groups.includes(CENTRAL) ? CENTRAL : groups[0];
    S.who = -1; D = view(FULL, S.group);
  }

  // ---------- load ----------
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function gunzip(buf) {
    const ds = new DecompressionStream("gzip");
    return new Response(new Blob([buf]).stream().pipeThrough(ds)).text();
  }
  async function load(ctx) {
    const url = `https://raw.githubusercontent.com/${ctx.repo}/team-insights/i-${ctx.u.slice(0, 16)}.enc?t=${Date.now()}`;
    const r = await fetch(url, { cache: "no-store" });
    if (r.status === 404) throw new Error("Insights for this login aren't published yet. They appear after the next refresh (hourly, 9 am to 9 pm).");
    if (!r.ok) throw new Error("Couldn't load the insights (" + r.status + ")");
    const buf = new Uint8Array(await r.arrayBuffer());
    const key = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, ctx.pk, buf.slice(0, 256));
    const k = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(256, 268) }, k, buf.slice(268));
    return JSON.parse(await gunzip(plain));
  }

  // ---------- dates ----------
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const PERIODS = [["today", "Today"], ["yesterday", "Yesterday"], ["thisweek", "This week"], ["last7", "Last 7 days"], ["thismonth", "This month"],
    ["lastmonth", "Last month"], ["all", "Since 1 Oct"], ["custom", "Custom"]];
  function range() {
    const t = D.today, d = parse(t);
    switch (S.period) {
      case "today": return [t, t];
      case "yesterday": { let y = addDays(t, -1); if (parse(y).getDay() === 0) y = addDays(y, -1); return [y, y]; }   // Sunday off: Saturday
      case "thisweek": return [addDays(t, -((d.getDay() + 6) % 7)), t];
      case "last7": return [addDays(t, -6), t];
      case "thismonth": return [t.slice(0, 8) + "01", t];
      case "lastmonth": { const f = new Date(d.getFullYear(), d.getMonth() - 1, 1), l = new Date(d.getFullYear(), d.getMonth(), 0); return [iso(f), iso(l)]; }
      case "all": return [D.since, t];
      default: return [S.from || addDays(t, -6), S.to || t];
    }
  }
  const fmtDate = (s) => parse(s).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const fmtDay = (s) => parse(s).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

  // ---------- formatting ----------
  const clock = (m) => m == null || isNaN(m) ? "–" : (() => { m = Math.round(m); let hh = Math.floor(m / 60), mm = m % 60; const ap = hh >= 12 ? "pm" : "am"; hh = hh % 12 || 12; return `${hh}:${String(mm).padStart(2, "0")} ${ap}`; })();
  const hrs = (m) => m == null || isNaN(m) ? "–" : `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;
  const minsTxt = (m) => m == null || isNaN(m) ? "–" : m < 60 ? Math.round(m) + " min" : hrs(m);
  const pct = (a, b) => b ? Math.round(100 * a / b) : null;
  const pctTxt = (v) => v == null ? "–" : v + "%";
  const num = (v) => v == null || isNaN(v) ? "–" : Math.round(v).toLocaleString("en-IN");
  const dec = (v, n = 1) => v == null || isNaN(v) ? "–" : (Math.round(v * 10 ** n) / 10 ** n).toLocaleString("en-IN");
  const avg = (xs) => { xs = xs.filter((x) => x != null && !isNaN(x)); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const median = (xs) => { xs = xs.filter((x) => x != null).sort((a, b) => a - b); if (!xs.length) return null; const m = xs.length >> 1; return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2; };
  const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);

  // ---------- numbers for a period ----------
  function compute() {
    const [f, t] = range(), P = D.people, n = P.length;
    const inR = (d) => d >= f && d <= t;
    const M = P.map(() => ({}));
    const team = {};
    const days = D.days.filter((r) => inR(r.d));
    const per = (i) => i < 0 ? days : days.filter((r) => r.a === i);
    const calc = (rows) => {
      const worked = rows.filter((r) => r.start != null);
      const nums = new Set(); rows.forEach((r) => r.nums.forEach((x) => nums.add(x)));
      const o = {
        daysWorked: worked.length, start: avg(worked.map((r) => r.start)), end: avg(worked.map((r) => r.end)),
        active: avg(worked.map((r) => r.active)), span: avg(worked.map((r) => r.end - r.start)), brk: avg(worked.map((r) => r.brk)),
        late: worked.filter((r) => r.start > LATE).length, early: worked.filter((r) => r.end < EARLY).length, outside: sum(rows.map((r) => r.outside)),
        dials: sum(rows.map((r) => r.dials)), out: sum(rows.map((r) => r.out)), inc: sum(rows.map((r) => r.inc)), conn: sum(rows.map((r) => r.conn)),
        talk: sum(rows.map((r) => r.talk)), nums: nums.size, miss: sum(rows.map((r) => r.miss)), missCb: sum(rows.map((r) => r.missCb)),
        long: sum(rows.map((r) => r.long)), logged: sum(rows.map((r) => r.logged)), notes: sum(rows.map((r) => r.notes)),
        tasks: sum(rows.map((r) => r.tasks)), status: sum(rows.map((r) => r.status)), activeTot: sum(worked.map((r) => r.active)),
      };
      o.connRate = pct(o.conn, o.dials); o.talkPerConn = o.conn ? o.talk / o.conn / 60 : null;
      o.dialsPerHour = o.activeTot ? o.out / (o.activeTot / 60) : null; o.cbRate = pct(o.missCb, o.miss); o.loggedRate = pct(o.logged, o.long);
      o.perDay = (x) => o.daysWorked ? x / o.daysWorked : null;
      return o;
    };
    // bookings
    const bk = D.bookings.filter((b) => inR(b.d));
    const calcB = (rows) => {
      const real = rows.filter((b) => b.cls !== "w"), due = real.filter((b) => b.due);
      // show-up counts only visits whose result was entered (Done, No Show, Cancelled); ones still "Scheduled" are listed apart
      const show = (xs) => { xs = xs.filter((b) => b.st !== "Scheduled"); return pct(xs.filter((b) => b.st === "Done").length, xs.length); };
      const dueOf = (c) => due.filter((b) => b.cls === c);
      return { n: real.length, p: real.filter((b) => b.cls === "p").length, b: real.filter((b) => b.cls === "b").length, none: real.filter((b) => b.cls === "n").length,
        w: rows.filter((b) => b.cls === "w").length, re: real.filter((b) => b.re).length, due: due.length, done: due.filter((b) => b.st === "Done").length,
        noShow: due.filter((b) => b.st === "No Show").length, cancelled: due.filter((b) => b.st === "Cancelled").length,
        notUpd: due.filter((b) => b.st === "Scheduled").length, show: show(due), showP: show(dueOf("p")), showB: show(dueOf("b").concat(dueOf("n"))),
        applied: real.filter((b) => b.deal).length, properPct: pct(real.filter((b) => b.cls === "p").length, real.length),
        mine: pct(real.filter((b) => b.mine >= 120).length, real.length) };
    };
    // audits
    const au = D.audits.filter((a) => inR(a.d));
    const calcA = (rows) => {
      const sc = rows.filter((a) => a.score != null);
      const crit = {}; Object.keys(CRIT).forEach((k) => { const v = rows.map((a) => a.r[k]).filter((x) => x != null); crit[k] = v.length ? Math.round(50 * avg(v)) : null; });
      const flags = {}; rows.forEach((a) => a.flags.forEach((fl) => { flags[fl] = (flags[fl] || 0) + 1; }));
      return { n: sc.length, score: avg(sc.map((a) => a.score)), good: pct(sc.filter((a) => a.score >= 75).length, sc.length),
        weak: pct(sc.filter((a) => a.score < 55).length, sc.length), crit, flags, flagCalls: pct(rows.filter((a) => a.flags.length).length, rows.length),
        tp: avg(rows.map((a) => a.tp)), mono: avg(rows.map((a) => a.mono)), oq: avg(rows.filter((a) => a.dur >= 120).map((a) => a.oq)),
        booked: rows.filter((a) => a.out === "Visit booked").length, rows };
    };
    // enquiries that came in during the period
    const fu = D.funnel.filter((x) => inR(x[0]));
    const calcF = (rows) => {
      const has = (b) => rows.filter((x) => x[2] & b).length;
      const sp = rows.map((x) => x[3]).filter((x) => x != null);
      const waiting = rows.filter((x) => x[3] == null);
      return { n: rows.length, dialled: has(1), conn: has(2), hot: has(4), booked: has(8), done: has(16), applied: has(32), enrolled: has(64),
        speed: median(sp), in15: pct(sp.filter((x) => x <= 15).length, rows.length), in60: pct(sp.filter((x) => x <= 60).length, rows.length),
        waiting: waiting.length, waitingLong: waiting.filter((x) => x[4] > 60).length };
    };
    for (let i = -1; i < n; i++) {
      const o = calc(per(i));
      o.bk = calcB(i < 0 ? bk : bk.filter((b) => b.a === i));
      o.au = calcA(i < 0 ? au : au.filter((a) => a.a === i));
      o.fu = calcF(i < 0 ? fu : fu.filter((x) => x[1] === i));
      if (i < 0) Object.assign(team, o); else M[i] = o;
    }
    return { f, t, M, team, days, bk, au, nDays: new Set(days.map((r) => r.d)).size };
  }

  // ---------- scorecard: metric rows, one column per counsellor + team ----------
  // better: "hi" or "lo" marks the best counsellor green and flags the weakest amber when the gap is real
  function scorecard(title, sub, C, rows) {
    const P = D.people;
    const head = h("tr", null, h("th", null, ""), ...P.map((p, i) => h("th", null, h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }), p.n)), h("th", { class: "tm" }, "Team"));
    const body = rows.filter(Boolean).map(([label, get, fmt, better, hint]) => {
      const vals = C.M.map((m) => get(m));
      const nums = vals.filter((v) => v != null && !isNaN(v));
      let best = null, worst = null;
      if (better && nums.length >= 2) {
        const hi = Math.max(...nums), lo = Math.min(...nums);
        const spread = hi - lo, ref = Math.max(Math.abs(hi), Math.abs(lo), 1);
        if (spread / ref >= 0.1 || (fmt === clock && spread >= 15)) { best = better === "hi" ? hi : lo; worst = better === "hi" ? lo : hi; }
      }
      return h("tr", null, h("td", { class: "ml" }, label, hint ? h("span", { class: "hint", title: hint }, " ⓘ") : null),
        ...vals.map((v) => h("td", { class: v === best ? "best" : v === worst ? "worst" : null }, fmt(v))),
        h("td", { class: "tm" }, fmt(get(C.team))));
    });
    return h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, title), sub ? h("span", { class: "fresh" }, sub) : null),
      h("div", { class: "tscroll" }, h("table", { class: "sc" }, h("thead", null, head), h("tbody", null, body))));
  }

  // ---------- highlights: the goods and the bads, per counsellor ----------
  function highlights(C) {
    const T = C.team, P = D.people;
    const cards = P.map((p, i) => {
      const m = C.M[i], good = [], bad = [];
      if (!m.daysWorked && !m.dials) return null;
      const others = C.M.filter((x, j) => j !== i && x.daysWorked);
      const oAvg = (g) => avg(others.map(g));
      // working day
      if (m.start != null && oAvg((x) => x.start) != null) {
        const d = m.start - oAvg((x) => x.start);
        if (d >= 20) bad.push(`Starts ${Math.round(d)} min later than the others on average (${clock(m.start)}).`);
        if (d <= -20) good.push(`First to start: ${clock(m.start)} on average.`);
      }
      if (m.active != null && oAvg((x) => x.active) != null) {
        const d = m.active - oAvg((x) => x.active);
        if (d <= -45) bad.push(`${minsTxt(-d)} less on the system a day than the others (${hrs(m.active)}).`);
        if (d >= 45) good.push(`Most time on the system: ${hrs(m.active)} a day.`);
      }
      if (m.late >= 2) bad.push(`Started after 10 am on ${m.late} of ${m.daysWorked} days.`);
      if (m.brk != null && m.brk >= 75) bad.push(`Longest break averages ${minsTxt(m.brk)} a day.`);
      // calling
      if (m.connRate != null && T.connRate != null) {
        if (m.connRate >= T.connRate + 7) good.push(`Best connect rate: ${m.connRate}% of dials answered.`);
        if (m.connRate <= T.connRate - 7) bad.push(`Connect rate ${m.connRate}% vs ${T.connRate}% for the team.`);
      }
      if (m.miss >= 3 && m.cbRate != null && m.cbRate < 50) bad.push(`Called back only ${m.cbRate}% of missed calls within an hour (${m.miss} missed).`);
      // bookings
      const b = m.bk;
      if (b.n >= 3) {
        if (b.properPct >= 85) good.push(`${b.properPct}% of visits booked after a proper conversation (2 min+).`);
        else if (b.properPct < 75) bad.push(`Only ${b.properPct}% of visits booked after a proper conversation; ${b.b + b.none} after a brief call or none.`);
        if (b.none) bad.push(`${b.none} visit${b.none > 1 ? "s" : ""} booked with no conversation at all.`);
        if (b.due >= 5 && T.bk.show != null) {
          if (b.show >= T.bk.show + 8) good.push(`Parents turn up: ${b.show}% of due visits done (team ${T.bk.show}%).`);
          if (b.show <= T.bk.show - 8) bad.push(`Low show-up: ${b.show}% of due visits done (team ${T.bk.show}%).`);
        }
        if (b.notUpd >= 3) bad.push(`${b.notUpd} past visits still marked Scheduled: done or no-show not updated.`);
      }
      // call audit
      const a = m.au;
      if (a.n >= 5) {
        if (a.score >= (T.au.score || 0) + 5) good.push(`Best call audit average: ${Math.round(a.score)} (team ${Math.round(T.au.score)}).`);
        if (a.score <= (T.au.score || 0) - 5) bad.push(`Call audit average ${Math.round(a.score)} vs ${Math.round(T.au.score)} for the team.`);
        const cr = Object.entries(a.crit).filter(([, v]) => v != null).sort((x, y) => y[1] - x[1]);
        if (cr.length) { good.push(`Strongest on calls: ${CRIT[cr[0][0]].toLowerCase()} (${cr[0][1]}%).`); bad.push(`Weakest on calls: ${CRIT[cr[cr.length - 1][0]].toLowerCase()} (${cr[cr.length - 1][1]}%).`); }
        const fl = Object.entries(a.flags).sort((x, y) => y[1] - x[1])[0];
        if (fl && fl[1] >= 3) bad.push(`Red flag seen ${fl[1]} times: ${FLAGS[fl[0]] || fl[0]}.`);
        if (a.tp != null && a.tp > 65) bad.push(`Talks ${Math.round(a.tp)}% of the call: lets the parent speak too little.`);
      }
      // hygiene
      if (m.long >= 5) {
        if (m.loggedRate >= 90) good.push(`Logs ${m.loggedRate}% of conversations in the CRM the same day.`);
        if (m.loggedRate < 75) bad.push(`Only ${m.loggedRate}% of conversations (1 min+) got a note or update the same day.`);
      }
      const hy = D.hyg[i];
      if (hy.noIntent.length >= 20) bad.push(`${hy.noIntent.length} open leads spoken to but intent (Hot/Warm/Cold) not set.`);
      if (hy.never.length >= 10) bad.push(`${hy.never.length} new leads never dialled.`);
      // speed to lead
      const f = m.fu;
      if (f.n >= 5 && f.speed != null && T.fu.speed != null) {
        if (f.speed <= T.fu.speed * 0.75) good.push(`Fastest to new enquiries: first call in ${minsTxt(f.speed)} (median, working hours).`);
        if (f.speed >= T.fu.speed * 1.25) bad.push(`Slow to new enquiries: first call after ${minsTxt(f.speed)} (median, working hours).`);
      }
      return h("div", { class: "hl" }, h("div", { class: "hlh" }, h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }), h("b", null, p.full)),
        h("div", { class: "hlc" },
          h("div", null, h("div", { class: "hlt ok" }, "Doing well"), good.length ? h("ul", null, good.slice(0, 5).map((x) => h("li", null, x))) : h("p", { class: "note" }, "Nothing stands out yet.")),
          h("div", null, h("div", { class: "hlt bad" }, "Needs attention"), bad.length ? h("ul", null, bad.slice(0, 6).map((x) => h("li", null, x))) : h("p", { class: "note" }, "Nothing to flag."))));
    }).filter(Boolean);
    return h("section", { class: "hls" }, cards);
  }

  // ---------- working day: a timeline for one day, a grid for longer periods ----------
  function dayView(C) {
    const P = D.people;
    if (C.f === C.t) {
      const W0 = 7 * 60, W1 = 22 * 60, x = (m) => Math.max(0, Math.min(100, 100 * (m - W0) / (W1 - W0)));
      const ticks = []; for (let m = 8 * 60; m <= 21 * 60; m += 60) ticks.push(m);
      const rows = P.map((p, i) => {
        const r = C.days.find((d) => d.a === i);
        return h("div", { class: "tl" }, h("div", { class: "tln" }, p.n),
          h("div", { class: "tlb" }, ...ticks.map((m) => h("span", { class: "tick", style: `left:${x(m)}%` })),
            ...(r ? r.sess.map(([s, e]) => h("span", { class: "seg", style: `left:${x(s)}%;width:${Math.max(0.4, x(e) - x(s))}%;background:${COLORS[i % COLORS.length]}`, title: `${clock(s)} – ${clock(e)}` })) : [])),
          h("div", { class: "tlv" }, r && r.start != null ? `${clock(r.start)} – ${clock(r.end)} · ${hrs(r.active)} on system` : "No activity"));
      });
      return h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "The day, hour by hour"), h("span", { class: "fresh" }, "Bars = stretches of work (dials, CRM updates, calls); gaps = breaks over 10 min")),
        h("div", { class: "pbody" }, h("div", { class: "tl axis" }, h("div", { class: "tln" }), h("div", { class: "tlb bare" }, ...ticks.map((m) => h("span", { class: "tlab", style: `left:${x(m)}%` }, clock(m).replace(":00", "")))), h("div", { class: "tlv" })), ...rows));
    }
    // several days: one row per counsellor, one cell per day (hours on system, start-end on hover)
    const dates = [...new Set(C.days.map((r) => r.d))].sort();
    if (!dates.length) return null;
    const max = Math.max(...C.days.map((r) => r.active || 0), 1);
    return h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "Hours on the system, day by day"), h("span", { class: "fresh" }, "Darker = longer. Hover a day for start, end and break")),
      h("div", { class: "tscroll" }, h("table", { class: "grid" },
        h("thead", null, h("tr", null, h("th", null, ""), ...dates.map((d) => h("th", null, parse(d).toLocaleDateString("en-IN", { day: "numeric" }), h("br"), parse(d).toLocaleDateString("en-IN", { weekday: "narrow" }))))),
        h("tbody", null, P.map((p, i) => h("tr", null, h("td", { class: "ml" }, p.n), ...dates.map((d) => {
          const r = C.days.find((x) => x.a === i && x.d === d);
          if (!r || r.start == null) return h("td", { class: "off", title: `${fmtDay(d)}: no activity` }, "");
          const a = 0.12 + 0.88 * r.active / max;
          return h("td", { style: `background:rgba(4,30,66,${a.toFixed(2)});color:${a > 0.5 ? "#fff" : "var(--ink)"}`,
            title: `${fmtDay(d)}: ${clock(r.start)} – ${clock(r.end)}, ${hrs(r.active)} on system, longest break ${minsTxt(r.brk)}, ${r.out} dials` }, (r.active / 60).toFixed(1));
        })))))));
  }

  // ---------- trend chart (one metric, one line per counsellor) ----------
  const TRENDS = { active: ["Hours on system", (r) => r.active / 60, (v) => dec(v) + "h"], out: ["Outgoing dials", (r) => r.out, num],
    conn: ["Connected calls", (r) => r.conn, num], talk: ["Talk time (hours)", (r) => r.talk / 3600, (v) => dec(v) + "h"], start: ["Start time", (r) => r.start, clock] };
  function trend(C) {
    const dates = [...new Set(C.days.map((r) => r.d))].sort();
    if (dates.length < 3) return null;
    const [label, get, fmt] = TRENDS[S.trend];
    const P = D.people, W = 900, H = 220, L = 52, R = 70, T = 12, B = 26;
    const series = P.map((p, i) => dates.map((d) => { const r = C.days.find((x) => x.a === i && x.d === d && x.start != null); return r ? get(r) : null; }));
    const all = series.flat().filter((v) => v != null);
    if (!all.length) return null;
    let lo = S.trend === "start" ? Math.min(...all) - 15 : 0, hi = Math.max(...all); if (hi === lo) hi = lo + 1;
    const X = (j) => L + (W - L - R) * (dates.length === 1 ? 0.5 : j / (dates.length - 1)), Y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    const NS = "http://www.w3.org/2000/svg", el = (t, a, ...k) => { const e = document.createElementNS(NS, t); for (const [x, v] of Object.entries(a)) e.setAttribute(x, v); k.forEach((c) => e.append(c)); return e; };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": label + " by day" });
    for (let g = 0; g <= 4; g++) { const v = lo + (hi - lo) * g / 4; svg.append(el("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: "gl" }), el("text", { x: L - 8, y: Y(v) + 4, class: "ax", "text-anchor": "end" }, fmt(v))); }
    const step = Math.ceil(dates.length / 10);
    dates.forEach((d, j) => { if (j % step === 0) svg.append(el("text", { x: X(j), y: H - 6, class: "ax", "text-anchor": "middle" }, fmtDate(d))); });
    series.forEach((s, i) => {
      let dpath = "", pen = false;
      s.forEach((v, j) => { if (v == null) { pen = false; return; } dpath += (pen ? "L" : "M") + X(j).toFixed(1) + "," + Y(v).toFixed(1); pen = true; });
      svg.append(el("path", { d: dpath, fill: "none", stroke: COLORS[i % COLORS.length], "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      s.forEach((v, j) => { if (v != null) svg.append(el("circle", { cx: X(j), cy: Y(v), r: 3.5, fill: COLORS[i % COLORS.length], stroke: "#fff", "stroke-width": 1.5 })); });
      const lj = s.map((v, j) => v == null ? -1 : j).filter((j) => j >= 0).pop();
      if (lj != null && lj >= 0) svg.append(el("text", { x: X(lj) + 8, y: Y(s[lj]) + 4, class: "dl" }, P[i].n));
    });
    // hover: a crosshair and the day's values
    const tip = h("div", { class: "tip", hidden: true });
    const cross = el("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" }); svg.append(cross);
    const hit = el("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
    hit.addEventListener("mousemove", (e) => {
      const bb = svg.getBoundingClientRect(), xv = (e.clientX - bb.left) * W / bb.width;
      const j = Math.max(0, Math.min(dates.length - 1, Math.round((xv - L) / ((W - L - R) / Math.max(1, dates.length - 1)))));
      cross.setAttribute("x1", X(j)); cross.setAttribute("x2", X(j)); cross.setAttribute("visibility", "visible");
      tip.replaceChildren(h("b", null, fmtDay(dates[j])), ...P.map((p, i) => h("div", null, h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }), `${p.n}: ${series[i][j] == null ? "off" : fmt(series[i][j])}`)));
      tip.hidden = false; tip.style.left = Math.min(bb.width - 170, Math.max(0, (X(j) * bb.width / W) + 12)) + "px";
    });
    hit.addEventListener("mouseleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
    svg.append(hit);
    const pick = h("div", { class: "seg-ctl" }, Object.entries(TRENDS).map(([k, [lb]]) => h("button", { class: S.trend === k ? "on" : null, onclick: () => { S.trend = k; draw(); } }, lb)));
    const legend = h("div", { class: "legend" }, P.map((p, i) => h("span", null, h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }), p.n)));
    return h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "Trend"), pick), h("div", { class: "pbody" }, legend, h("div", { class: "chartwrap" }, svg, tip)));
  }

  // ---------- lists you can open ----------
  const leadLink = (id, label) => h("a", { href: CRM + id, target: "_blank", rel: "noopener" }, label || id);
  function toggle(key, title, count, build, tone) {
    const open = !!S.open[key];
    return h("div", { class: "drill" + (open ? " open" : "") },
      h("button", { class: "drh", onclick: () => { S.open[key] = !open; draw(); } }, h("span", { class: "chev" }, open ? "▾" : "▸"), h("span", null, title), h("span", { class: "cnt " + (tone || "") }, String(count))),
      open ? h("div", { class: "drb" }, build()) : null);
  }
  const whoChips = () => h("div", { class: "chips" }, [h("button", { class: "chip" + (S.who < 0 ? " sel" : ""), onclick: () => { S.who = -1; draw(); } }, "Everyone"),
    ...D.people.map((p, i) => h("button", { class: "chip" + (S.who === i ? " sel" : ""), onclick: () => { S.who = i; draw(); } }, h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }), p.n))]);
  const mineOnly = (xs, key = "a") => S.who < 0 ? xs : xs.filter((x) => x[key] === S.who);
  const CLS = { p: "Proper conversation", b: "Brief call only", n: "No conversation", w: "Walk-in logged after" };
  const leadTable = (rows, cols) => rows.length ? h("table", { class: "lt" }, h("thead", null, h("tr", null, cols.map((c) => h("th", null, c[0])))),
    h("tbody", null, rows.slice(0, 200).map((r) => h("tr", null, cols.map((c) => h("td", null, c[1](r)))))))
    : h("p", { class: "note" }, "None.");

  // ---------- page ----------
  function draw() {
    if (!D) return;
    const C = compute(), P = D.people, M = C.M;
    const [f, t] = [C.f, C.t];
    const parts = [];
    // period: one row of pill buttons; "Custom" opens a single from → to box underneath
    const pills = h("div", { class: "periods", role: "tablist", "aria-label": "Period" }, PERIODS.map(([k, l]) =>
      h("button", { class: "pp" + (S.period === k ? " on" : ""), role: "tab", "aria-selected": String(S.period === k),
        onclick: () => { if (k === "custom" && S.period !== "custom") { S.from = f; S.to = t; } S.period = k; draw(); } }, l)));
    const range = S.period === "custom" ? h("div", { class: "drange" },
      h("label", null, h("span", null, "From"), h("input", { type: "date", value: f, min: D.since, max: t, onchange: (e) => { if (e.target.value) { S.from = e.target.value; draw(); } } })),
      h("span", { class: "arrow" }, "→"),
      h("label", null, h("span", null, "To"), h("input", { type: "date", value: t, min: f, max: D.today, onchange: (e) => { if (e.target.value) { S.to = e.target.value; draw(); } } }))) : null;
    const upd = new Date(D.generated + "+05:30").toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const groups = [...new Set(FULL.people.map(grpOf))];
    const gpick = groups.length > 1 ? h("div", { class: "seg-ctl", style: "flex-wrap:wrap;margin-bottom:12px", role: "tablist", "aria-label": "Team" }, groups.map((g) =>
      h("button", { class: g === S.group ? "on" : "", role: "tab", "aria-selected": String(g === S.group), onclick: () => { setGroup(g); draw(); } },
        g + ` (${FULL.people.filter((p) => grpOf(p) === g).length})`))) : null;
    parts.push(h("div", { class: "ihead" },
      h("div", null, h("h2", null, "User insights"),
        h("p", { class: "sub" }, `How ${S.group === CENTRAL ? "the central desk" : S.group + "'s counsellors"} work${S.group === CENTRAL ? "s" : ""}: ${f === t ? fmtDay(f) : fmtDate(f) + " to " + fmtDate(t)}.`, h("span", { class: "fresh" }, " · Updated " + upd))),
      gpick, pills, range));
    if (!C.days.length) { parts.push(h("div", { class: "panel" }, h("div", { class: "empty" }, "No activity in this period yet."))); EL.replaceChildren(...parts); return; }

    parts.push(highlights(C));

    // working day
    parts.push(dayView(C));
    parts.push(scorecard("Working day", C.nDays > 1 ? "Averages per day worked" : null, C, [
      C.nDays > 1 ? ["Days worked", (m) => m.daysWorked, num] : null,
      ["Starts", (m) => m.start, clock, "lo", "First dial or CRM update of the day"],
      ["Finishes", (m) => m.end, clock, "hi", "Last dial or CRM update of the day"],
      ["Time on the system", (m) => m.active, hrs, "hi", "Dials, calls and CRM updates, joining gaps of up to 10 minutes"],
      ["First to last activity", (m) => m.span, hrs],
      ["Longest break", (m) => m.brk, minsTxt, "lo"],
      C.nDays > 1 ? ["Days started after 10 am", (m) => m.late, num, "lo"] : null,
      C.nDays > 1 ? ["Days finished before 6 pm", (m) => m.early, num, "lo"] : null,
      ["Calls answered outside working time", (m) => m.outside, num, null, "Incoming calls answered before their first or after their last activity: on the phone away from the desk"],
    ]));
    parts.push(trend(C));

    // calling
    parts.push(scorecard("Calling", "Exotel calls", C, [
      ["Outgoing dials", (m) => m.out, num, "hi"],
      ["Incoming calls", (m) => m.inc, num],
      ["Connected calls", (m) => m.conn, num, "hi"],
      ["Connect rate", (m) => m.connRate, pctTxt, "hi", "Connected calls out of all calls"],
      ["Talk time", (m) => m.talk / 60, hrs, "hi"],
      ["Average connected call", (m) => m.talkPerConn, (v) => v == null ? "–" : dec(v) + " min", "hi"],
      ["Parents reached (numbers)", (m) => m.nums, num, "hi"],
      ["Dials per hour on the system", (m) => m.dialsPerHour, (v) => dec(v), "hi"],
      ["Missed incoming calls", (m) => m.miss, num, "lo"],
      ["Missed calls returned within 1 hour", (m) => m.cbRate, pctTxt, "hi", "Called back, or the parent got through again, within an hour"],
    ]));

    // bookings
    parts.push(scorecard("Real bookings", "Is a visit booked after a proper conversation with the parent?", C, [
      ["Visits booked", (m) => m.bk.n, num, "hi", "GEMS Visits they created (walk-ins logged after the fact left out)"],
      ["After a proper conversation (2 min+)", (m) => m.bk.properPct, pctTxt, "hi", "Longest connected call to that number in the 30 days before the booking was 2 minutes or more"],
      ["After a brief call only (under 2 min)", (m) => m.bk.b, num, "lo"],
      ["With no conversation at all", (m) => m.bk.none, num, "lo"],
      ["…the conversation was their own", (m) => m.bk.mine, pctTxt, "hi", "They themselves had the 2 min+ call, not a colleague"],
      ["Rebooked (lead already had a visit)", (m) => m.bk.re, num],
      ["Visits now due", (m) => m.bk.due, num],
      ["Show-up: visit done", (m) => m.bk.show, pctTxt, "hi", "Done out of due visits whose result was entered (Done, No Show or Cancelled)"],
      ["Show-up after a proper conversation", (m) => m.bk.showP, pctTxt],
      ["Show-up after a brief or no call", (m) => m.bk.showB, pctTxt],
      ["No-shows", (m) => m.bk.noShow, num, "lo"],
      ["Past visits never updated", (m) => m.bk.notUpd, num, "lo", "Visit date passed, still marked Scheduled"],
      ["Bookings that became applications", (m) => m.bk.applied, num, "hi"],
    ]));
    const doubt = mineOnly(C.bk.filter((b) => b.cls === "b" || b.cls === "n")).sort((a, b) => a.long - b.long);
    parts.push(h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "Bookings to check"), whoChips()), h("div", { class: "pbody" },
      toggle("doubt", "Visits booked after a brief call or no call", doubt.length, () => leadTable(doubt, [
        ["Booked", (b) => fmtDate(b.d)], ["By", (b) => P[b.a].n], ["Lead", (b) => leadLink(b.lead, b.nm || b.lead)],
        ["Longest call", (b) => b.long ? b.long + " s" : "none"], ["Calls before", (b) => b.calls], ["Visit on", (b) => b.on ? fmtDate(b.on) : "–"], ["Status", (b) => b.st]]), doubt.length ? "warn" : ""),
      toggle("noupd", "Past visits never updated (still Scheduled)", mineOnly(C.bk.filter((b) => b.due && b.st === "Scheduled")).length, () => leadTable(mineOnly(C.bk.filter((b) => b.due && b.st === "Scheduled")), [
        ["Booked", (b) => fmtDate(b.d)], ["By", (b) => P[b.a].n], ["Lead", (b) => leadLink(b.lead, b.nm || b.lead)], ["Visit was on", (b) => b.on ? fmtDate(b.on) : "–"], ["Booking", (b) => CLS[b.cls]]]), "warn"))));

    // call audit
    const A = (k) => (m) => m.au.crit[k];
    parts.push(scorecard("Call audit", D.audit_upto ? `Scored calls of 1 min+, up to ${fmtDate(D.audit_upto)} (scored nightly)` : "Scored nightly", C, [
      ["Calls audited", (m) => m.au.n, num],
      ["Average score", (m) => m.au.score, (v) => v == null ? "–" : Math.round(v) + "/100", "hi"],
      ["Good calls (75+)", (m) => m.au.good, pctTxt, "hi"],
      ["Calls needing work (under 55)", (m) => m.au.weak, pctTxt, "lo"],
      ...Object.keys(CRIT).map((k) => [CRIT[k], A(k), pctTxt, "hi"]),
      ["Calls with a red flag", (m) => m.au.flagCalls, pctTxt, "lo"],
      ["Counsellor's share of talking", (m) => m.au.tp, (v) => v == null ? "–" : Math.round(v) + "%", "lo", "Good is under 55%: the parent should talk"],
      ["Longest monologue", (m) => m.au.mono, (v) => v == null ? "–" : Math.round(v) + " s", "lo"],
      ["Open questions per call (2 min+)", (m) => m.au.oq, (v) => dec(v), "hi"],
    ]));
    const flagRows = Object.keys(FLAGS).filter((k) => C.team.au.flags[k]);
    const auList = mineOnly(C.au.filter((a) => a.score != null));
    const best = [...auList].sort((a, b) => b.score - a.score).slice(0, 5), worst = [...auList].sort((a, b) => a.score - b.score).slice(0, 5);
    const callCard = (a) => h("div", { class: "call" }, h("div", { class: "cm" }, h("span", { class: "sc-pill " + (a.score >= 75 ? "ok" : a.score < 55 ? "bad" : "mid") }, a.score),
      h("b", null, P[a.a].n), h("span", { class: "fresh" }, `${fmtDate(a.d)} ${a.t} · ${Math.round(a.dur / 60)} min · ${a.out || ""}`), a.lead ? leadLink(a.lead, "Lead") : null),
      h("p", null, a.sum), a.fl && a.fl.length ? h("p", { class: "flag" }, "⚑ " + a.fl.join(" · ")) : null, a.tip ? h("p", { class: "tipx" }, "Coaching: " + a.tip) : null);
    parts.push(h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "The goods and the bads on calls"), whoChips()), h("div", { class: "pbody" },
      flagRows.length ? h("div", null, h("div", { class: "note", style: "margin-bottom:6px" }, "Red flags found by the audit in this period:"),
        h("table", { class: "sc mini" }, h("thead", null, h("tr", null, h("th", null, ""), ...P.map((p) => h("th", null, p.n)), h("th", { class: "tm" }, "Team"))),
          h("tbody", null, flagRows.map((k) => h("tr", null, h("td", { class: "ml" }, FLAGS[k]), ...M.map((m) => h("td", null, m.au.flags[k] || "–")), h("td", { class: "tm" }, C.team.au.flags[k])))))) : null,
      toggle("best", "Best calls: what good looks like", best.length, () => h("div", { class: "calls" }, best.map(callCard)), "ok"),
      toggle("worst", "Calls to review with the counsellor", worst.length, () => h("div", { class: "calls" }, worst.map(callCard)), "warn"))));

    // hygiene
    const H = D.hyg;
    parts.push(scorecard("CRM hygiene", "Logging in the period, and their open leads right now", C, [
      ["Conversations logged the same day", (m) => m.loggedRate, pctTxt, "hi", "Connected calls of 1 min+ where they added a note, task or lead update on that lead the same day"],
      ["Notes added", (m) => m.notes, num, "hi"],
      ["Tasks created", (m) => m.tasks, num, "hi"],
      ["Status updates", (m) => m.status, num, "hi"],
    ]));
    const hygRow = (label, key, extra, hint) => {
      const rows = P.map((p, i) => ({ i, list: H[i][key] }));
      const list = (S.who < 0 ? rows : rows.filter((r) => r.i === S.who)).flatMap((r) => r.list.map((x) => [r.i, ...x]));
      const tot = list.length;
      return toggle("h-" + key, `${label}: ${P.map((p, i) => `${p.n} ${H[i][key].length}`).join(" · ")}`, tot, () => h("div", null, hint ? h("p", { class: "note" }, hint) : null,
        leadTable(list, [["Owner", (r) => P[r[0]].n], ["Lead", (r) => leadLink(r[1], r[2] || r[1])], ["Enquired", (r) => r[3] ? fmtDate(r[3]) : "–"], ...(extra ? [[extra, (r) => r[4] ? fmtDate(r[4]) : "never"]] : [])])), tot ? "warn" : "ok");
    };
    parts.push(h("section", { class: "panel" }, h("div", { class: "ph" }, h("h3", null, "Open leads to fix now"), whoChips()), h("div", { class: "pbody" },
      h("p", { class: "note" }, `Open leads they own or are assigned: ${P.map((p, i) => `${p.n} ${num(H[i].open)}`).join(" · ")}. Bulk imports, Lost, Junk and converted leads left out.`),
      hygRow("Spoken to, intent not set", "noIntent", "Last connected call", "A connected call happened but Hot / Warm / Cold was never chosen."),
      hygRow("Spoken to, still New", "stillNew", "Last connected call", "The status should have moved to Contacted (or further) after the conversation."),
      hygRow("Never dialled", "never", null, "Status New and no call to or from the number."),
      hygRow("No next step", "noNext", "Last call", "Contacted, no open task, no upcoming visit and no call in 7 days: going cold."),
      hygRow("Visit date passed, still Scheduled", "staleVisit", "Visit was on", "Mark the visit Done, No Show or Cancelled."),
      hygRow("Overdue tasks", "overdue", "Task due", null))));

    // speed + funnel
    parts.push(scorecard("Speed to new enquiries", "Enquiries that came in during the period (not bulk imports); working hours 9 am to 7 pm, Mon to Sat", C, [
      ["New enquiries", (m) => m.fu.n, num],
      ["First call after (median)", (m) => m.fu.speed, minsTxt, "lo", "Working minutes from the enquiry arriving to the first dial (or a parent's call answered)"],
      ["Called within 15 min", (m) => m.fu.in15, pctTxt, "hi"],
      ["Called within 1 hour", (m) => m.fu.in60, pctTxt, "hi"],
      ["Not called yet", (m) => m.fu.waiting, num, "lo"],
    ]));
    const fr = (k) => (m) => m.fu.n ? pct(m.fu[k], m.fu.n) : null;
    parts.push(scorecard("Enquiry funnel", "Out of the enquiries that came in during the period", C, [
      ["Enquiries", (m) => m.fu.n, num],
      ["Dialled", fr("dialled"), pctTxt, "hi"],
      ["Spoke to the parent", fr("conn"), pctTxt, "hi"],
      ["Hot or Warm", fr("hot"), pctTxt, "hi"],
      ["Visit booked", fr("booked"), pctTxt, "hi"],
      ["Visit done", fr("done"), pctTxt, "hi"],
      ["Applied", fr("applied"), pctTxt, "hi"],
      ["Enrolled", fr("enrolled"), pctTxt, "hi"],
    ]));
    parts.push(h("p", { class: "note" }, "Green = best on the team, amber = weakest, shown only where the gap is real. Calls come from Exotel; visits, notes, tasks and leads from the CRM; call scores from the nightly call audit. Refreshed every hour, 9 am to 9 pm."));
    EL.replaceChildren(...parts.filter(Boolean));
    // on a narrow screen the period pills scroll sideways: keep the chosen one in view
    const bar = EL.querySelector(".periods"), on = bar && bar.querySelector(".pp.on");
    if (on && (on.offsetLeft + on.offsetWidth > bar.scrollLeft + bar.clientWidth || on.offsetLeft < bar.scrollLeft)) bar.scrollLeft = on.offsetLeft - 8;
  }

  async function mount(el, ctx) {
    EL = el; CTX = ctx; h = ctx.h;
    if (FULL) { draw(); return; }
    el.replaceChildren(h("div", { class: "panel" }, h("div", { class: "empty" }, "Loading insights…")));
    try { FULL = await load(ctx); setGroup(S.group); draw(); }
    catch (e) { el.replaceChildren(h("div", { class: "banner warn" }, e.message)); }
  }
  async function reload() { if (!CTX) return; D = FULL = null; await mount(EL, CTX); }
  window.TeamInsights = { mount, reload, _set: (d, el, hh) => { FULL = d; EL = el; h = hh; setGroup(S.group); draw(); } };
})();
