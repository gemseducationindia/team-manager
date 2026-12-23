// Auto dialler tab of the Central Team Manager. Reads the engine's live status (dialler-status branch, status.json, written by
// dialler.py) and sends Start / Stop / call outcome as "Auto dialler command" runs (dialler-cmd.yml). A counsellor login (central
// desk or school, signed in with her official email) sees only her own dialler. Central Team Manager logins see the central desk;
// admins also pick a school (school counsellors, Jay 23 Dec).
// Lead card: the engine puts the dialled lead's details in status.json encrypted for the logins that may see them; the page
// opens it with the signed-in login's private key. "Save to CRM" encrypts the form to the dialler's log key and starts a
// "log" command run, which writes the call log outcome, intent, note, next contact and task to the CRM.
// Lead tab (counsellor logins, Arya/Jay 9 Dec): ONE CRM tab, opened by her click, then re-pointed to each new lead in the
// background, so the page never jumps to the CRM. Browsers never let a script open a tab behind the current one, so the page
// does not open tabs by itself. Ctrl/Cmd-click (or middle-click) on "Open lead in CRM" opens a new background tab the normal way.
(() => {
  "use strict";
  const CRM = "https://gemseducation.m.frappe.cloud/crm/leads/";
  const LISTS = { dnp: ["Last call not answered", "Parents who didn't pick up the last call"], never: ["Never connected", "Parents never reached on any call"],
    fresh: ["Fresh leads", "Never dialled yet (0 dials)"], one: ["One dial DNP", "Dialled once, didn't pick up, never connected"] };
  // school counsellors (Jay, 23 Dec): the 4 public CRM lead views, same names as in the CRM
  const SCHOOL_LISTS = { untouched: ["Fresh (untouched) leads", "New enquiries, never called"], never4: ["Never interacted (<4 calls)", "Not reached yet, fewer than 4 calls"],
    interacted: ["Interacted, visit not scheduled", "Spoke to the parent, no visit booked yet"], visit: ["Visit scheduled, not done", "Remind the family about their visit"] };
  const isSchool = (a) => !!(a.school && a.school !== "Central desk") || !!((C && C.agents.find((x) => x.email === a.email)) || {}).school;
  const listsOf = (a) => isSchool(a) ? SCHOOL_LISTS : LISTS;
  const firstOf = (a) => Object.keys(listsOf(a))[0];
  const STATE = {
    off: ["Off", ""], calling: ["Calling: your phone rings first, then the parent", "live"],
    on_call: ["Paused while you are on a call", "wait"], wrap_up: ["Short break after your call", "wait"],
    outcome: ["Waiting for the outcome of your last call", "askst"], outside_hours: ["Outside calling hours", "wait"],
    paused_missed: ["Paused: you didn't answer 2 calls. Press Start when you are ready", "bad"], list_done: ["Nothing left to call right now", "wait"],
    engine_stopped: ["Sleeping. Press Start to wake it", "wait"], not_set_up: ["Calling isn't set up for you yet. Ask the CRM desk (Senthil) to check your telephony agent", "bad"], starting: ["Starting…", "wait"],
  };
  const OUT = [["spoke", "Spoke to parent"], ["callback", "Call back later"], ["followup", "Asked for follow-up"], ["wrong", "Wrong number"], ["nopick", "Did not pick up"]];
  const CONN = new Set(["spoke", "callback", "followup"]);
  // lead status, campus and visit (Jay, 7 Dec). Campuses = CRM territories that are schools; the save job checks both lists live.
  const STATUSES = ["New", "Contacted", "Visit Scheduled", "Lost", "Junk"];
  const CAMPUSES = ["GEMS Millennium School - Gurugram", "GEMS Millennium School - Indirapuram", "GEMS Millennium School - Varanasi", "GEMS Millennium School - Raipur",
    "GEMS School of Excellence - Lucknow", "GEMS School of Excellence - Jodhpur", "GEMS Millennium School - Kalyan", "GEMS Millennium School - Vikhroli",
    "GEMS Millennium School - Kochi", "GEMS Modern Academy - Kochi", "Little GEMS - Kochi", "GEMS Modern Academy - Coimbatore"];
  const LOST = ["Chose another school", "Fee too high", "Relocating out of city", "Distance / transport not viable", "No seat in requested grade",
    "Deferred to next academic year", "Did not clear interaction", "Unreachable", "Offer lapsed", "Out of zone", "Duplicate or invalid enquiry", "Not recorded",
    "Continuing in the same previous school", "Not looking for admission", "Grade not available", "Test lead", "Wrong or invalid number",
    "Job seeker, not admission", "Already a GEMS student", "Board / curriculum not offered", "Timings / facility not suitable", "Special needs / not eligible"];
  const short = (c) => c.replace(/^GEMS /, "").replace("Millennium School", "GMS").replace("School of Excellence", "GSE").replace("Modern Academy", "GMA").replace(" - ", " ");
  // the status a call leads to: a connected call moves a New lead to Contacted, unless she picked a status herself
  const autoStatus = (f, L) => { if (!f.statusSet) f.status = L.status === "New" && CONN.has(f.outcome) ? "Contacted" : L.status || "New"; };
  const RES = { answered: "Answered", no_answer: "Not answered", you_missed: "You missed it" };
  let h, C = null, EL = null, ST = null, ERR = null, timer = null, PEND = {}, INTENT = {}, SEL = {}, GROUP = "Central desk";
  const CARDS = {};          // card.c -> opened lead card (or null if this login has no key for it)
  const FORM = {};           // agent email -> {sid, outcome, intent, next, note, task, due}
  const SAVE = {};           // call sid -> {state: saving|saved|failed, req, t, msg}
  let FOLLOW = true, FOLLOWED = null, BLOCKED = false, DIRTY = false, LEADWIN = null;
  try { FOLLOW = localStorage.getItem("dialler-follow") !== "off"; } catch (e) {}
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toB64 = (u) => { let s = ""; for (const x of new Uint8Array(u)) s += String.fromCharCode(x); return btoa(s); };
  const day = (d) => d ? new Date(String(d).slice(0, 10) + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "";
  const OUTLBL = Object.fromEntries(OUT);

  async function openCard(card) {
    if (card.c in CARDS) return CARDS[card.c];
    let v = null;
    try {
      const w = card.k && card.k[C.u.slice(0, 16)];
      if (w) {
        const k = await crypto.subtle.importKey("raw", await crypto.subtle.decrypt({ name: "RSA-OAEP" }, C.pk, b64(w)), "AES-GCM", false, ["decrypt"]);
        const c = b64(card.c);
        v = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: c.slice(0, 12) }, k, c.slice(12))));
      }
    } catch (e) { v = null; }
    return (CARDS[card.c] = v);
  }
  async function sealLog(obj) {
    const P = { name: "ECDH", namedCurve: "P-256" };
    const srv = await crypto.subtle.importKey("spki", b64(ST.logkey), P, false, []);
    const eph = await crypto.subtle.generateKey(P, true, ["deriveKey"]);
    const k = await crypto.subtle.deriveKey({ name: "ECDH", public: srv }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj))));
    const body = new Uint8Array(12 + ct.length); body.set(iv); body.set(ct, 12);
    return toB64(await crypto.subtle.exportKey("spki", eph.publicKey)) + "." + toB64(body);
  }

  // lead tab: the CRM tab she opened once follows each new lead in the background (a tab that is navigated never takes focus)
  const tabAlive = () => { try { return !!LEADWIN && !LEADWIN.closed; } catch (e) { return false; } };
  function follow(a) {
    if (!C.me.agent || !FOLLOW || !a.card || a.lead !== a.card.lead || FOLLOWED === a.card.sid) return;
    FOLLOWED = a.card.sid;
    if (!tabAlive()) return;   // no CRM tab yet: never pop one open by itself (that would pull her off this page)
    try { LEADWIN.location.href = CRM + a.card.lead; } catch (e) { LEADWIN = null; }
  }
  function openLeadTab(e, id) {   // her click: plain click opens / re-points the CRM tab and shows it; Ctrl/Cmd/middle-click = new background tab
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();
    LEADWIN = window.open(CRM + id, "gems-crm-lead"); BLOCKED = !LEADWIN; draw();
  }

  const fmt = (iso) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  const mins = (s) => s < 60 ? s + "s" : Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
  const reqId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const lead = (id) => h("a", { href: CRM + id, target: "_blank", rel: "noopener" }, id.replace("CRM-LEAD-", ""));

  async function load() {
    try { ST = await C.read(); ERR = null; } catch (e) { ERR = e.message; }
    for (const a of (ST && ST.agents) || []) {
      if (a.card) await openCard(a.card);
      if (C.me.agent === a.email) follow(a);
    }
    for (const [sid, v] of Object.entries(SAVE)) {
      if (v.state !== "saving" || !C.runOf) continue;
      try {
        const r = await C.runOf(v.req);
        if (r && r.status === "completed") { v.state = r.conclusion === "success" ? "saved" : "failed"; if (v.state === "failed") v.msg = "The CRM save failed. Please log this call in the CRM."; }
        else if (Date.now() - v.t > 15 * 60000) { v.state = "failed"; v.msg = "No answer from the save. Check the lead in the CRM."; }
      } catch (e) {}
    }
    for (const [k, p] of Object.entries(PEND)) {   // a command is done once the engine shows its request id, or after 90 s
      const a = ST && ST.agents && ST.agents.find((x) => x.email === k);
      if ((a && a.req === p.req) || Date.now() - p.t > 90000) delete PEND[k];
    }
    if (typing()) { DIRTY = true; return; }   // don't rebuild the page under her cursor
    draw();
  }
  const typing = () => { const x = document.activeElement; return !!(x && x.closest && x.closest(".logform") && /INPUT|TEXTAREA/.test(x.tagName)); };
  async function send(agent, cmd, arg, data) {
    const req = reqId();
    if (cmd !== "outcome" && cmd !== "log") PEND[agent] = { req, t: Date.now(), cmd };
    draw();
    const inputs = { agent, cmd, arg: arg || "", req, by: C.me.name.replace(/\|/g, " ").slice(0, 60) };
    if (data) inputs.data = data;
    try {
      await C.dispatch(inputs);
      if (window.DiallerUsage) {   // usage log for admins (usage.js)
        const who = agent === C.me.agent ? "" : " for " + ((((ST && ST.agents) || []).find((x) => x.email === agent) || {}).name || agent);
        const L = { ...LISTS, ...SCHOOL_LISTS };
        if (cmd === "start" || cmd === "stop") window.DiallerUsage.track(cmd === "start" ? "start" : "pause", ((L[arg] || [arg])[0] || "") + who);
        else window.DiallerUsage.track(cmd === "log" ? "saved" : "outcome", (OUTLBL[String(arg).split(":")[1]] || "") + who);
      }
    }
    catch (e) { delete PEND[agent]; ERR = e.message; draw(); throw e; }
    draw();
    return req;
  }

  async function saveLog(a, f) {
    const sid = a.card.sid;
    SAVE[sid] = { state: "saving", t: Date.now() };
    draw();
    try {
      const data = await sealLog({ v: 2, agent: a.email, lead: a.card.lead, sid, outcome: f.outcome, intent: f.intent || "", next: f.next || "",
        note: (f.note || "").slice(0, 4000), task: f.task ? { title: f.task, due: f.due || "" } : null, by: C.me.name,
        // only what she changed on the form: a status or campus set in the CRM after the call must never be overwritten (Arya, 9 Dec)
        status: f.statusSet ? f.status || "" : "", picked: !!f.statusSet, campus: f.campus !== f.campus0 ? f.campus || "" : "", lost_reason: f.status === "Lost" ? f.lost : "",
        visit: f.status === "Visit Scheduled" && f.vdate && f.vtime && (f.vdate + " " + f.vtime) !== f.booked ? { at: f.vdate + " " + f.vtime, notes: f.vnotes || "" } : null });
      SAVE[sid].req = await send(a.email, "log", `${sid}:${f.outcome}${f.intent ? ":" + f.intent : ""}`, data);
    } catch (e) { SAVE[sid] = { state: "failed", msg: e.message }; }
    draw();
  }

  // the lead card and the "log this call" form, for the last lead dialled
  function leadPanel(a) {
    const L = CARDS[a.card.c];
    const live = a.lead === a.card.lead;
    const sv = SAVE[a.card.sid] || (a.card.logged ? { state: "saved" } : null);
    const head = h("div", { class: "lphead" }, h("span", { class: "lpwho" }, C.me.agent ? "" : a.name + " · "),
      live ? h("span", { class: "lplive" }, "● On this call now") : h("span", { class: "lplast" }, "Last call · " + fmt(a.card.at)));
    if (!L) return h("div", { class: "leadpanel" }, head, h("div", { class: "empty" }, "This login can't open the lead details. ", lead(a.card.lead)));
    const name = L.lead_name || [L.first_name, L.last_name].filter(Boolean).join(" ") || "Parent";
    const row = (k, v) => v ? [h("span", null, k), h("span", null, v)] : [];
    const notes = (L.notes || []).filter((n) => n.text);
    const info = h("div", { class: "lpcard" + (live ? " live" : "") },
      h("h3", null, name), h("div", { class: "sub" }, "Parent · ", L.name.replace("CRM-LEAD-", ""), L.source ? " · " + L.source : ""),
      h("div", { class: "kv" },
        ...row("Student", L.student_name), ...row("Campus", L.territory),
        ...row("Grade", [L.grade_applied, L.academic_year].filter(Boolean).join(" · ")), ...row("Curriculum", L.curriculum),
        ...row("Status", L.status), ...row("Intent", L.intent),
        ...row("Last call", [L.last_call_outcome, day(L.last_attempt_at)].filter(Boolean).join(" · ")),
        ...row("Calls", `${L.calls_made || 0} made · ${L.calls_connected || 0} connected`),
        ...row("Visit", [L.visit_state, L.next_visit_on ? day(L.next_visit_on) : ""].filter(Boolean).join(" · ")),
        ...row("Next contact", day(L.next_contact_date)), ...row("Present school", L.current_school),
        ...row("Sibling", L.sibling_in_school ? "Already at GEMS" : ""), ...row("Enquired", day(L.creation))),
      notes.length ? h("div", { class: "lpnotes" }, notes.map((n) => h("div", null, h("b", null, `${day(n.at)}, ${n.by}: `), n.text))) : null,
      h("div", { class: "lplinks" }, h("a", { class: "open", href: CRM + L.name, target: "_blank", onclick: (e) => openLeadTab(e, L.name) }, "Open lead in CRM ↗"),
        C.me.agent ? h("label", { class: "lpfollow" }, h("input", { type: "checkbox", checked: FOLLOW, onchange: (e) => { FOLLOW = e.target.checked; try { localStorage.setItem("dialler-follow", FOLLOW ? "on" : "off"); } catch (x) {} draw(); } }),
          " CRM tab follows each new lead (in the background)") : null),
      C.me.agent && FOLLOW && !tabAlive() ? h("p", { class: "note" }, "Click Open lead in CRM once. After that, that one CRM tab moves to each new lead by itself and this page stays in front. Ctrl-click (Cmd-click on Mac) opens a lead in a new background tab.") : null,
      C.me.agent && FOLLOW && BLOCKED ? h("div", { class: "banner warn" }, "Chrome blocked the lead tab. Click the blocked pop-up icon at the right end of the address bar, choose \"Always allow pop-ups and redirects\" for this site, then click Open lead in CRM once.") : null);
    // the form
    let f = FORM[a.email];
    if (!f || f.sid !== a.card.sid) {
      const nv = L.next_visit_on ? String(L.next_visit_on) : "";
      f = FORM[a.email] = { sid: a.card.sid, outcome: a.card.answered === false ? "nopick" : "", intent: "", next: "", note: "", task: "", due: "",
        status: "", statusSet: false, campus: CAMPUSES.includes(L.territory) ? L.territory : "", campus0: CAMPUSES.includes(L.territory) ? L.territory : "", lost: "",
        vdate: nv.slice(0, 10), vtime: nv.slice(11, 16), vnotes: "", booked: nv.slice(0, 16) };
      autoStatus(f, L);
    }
    const set = (k, v) => { f[k] = v; };
    const seg = (k, opts) => h("div", { class: "seg-ctl" }, opts.map(([v, l]) => h("button", { type: "button", class: f[k] === v ? "on" : "",
      onclick: () => { f[k] = f[k] === v && k === "intent" ? "" : v; if (k === "outcome") autoStatus(f, L); draw(); } }, l)));
    const sel = (k, opts, ph, after) => h("select", { onchange: (e) => { f[k] = e.target.value; if (after) after(); draw(); } },
      ph ? h("option", { value: "", selected: !f[k] }, ph) : null, opts.map(([v, l]) => h("option", { value: v, selected: f[k] === v }, l)));
    const visit = f.status === "Visit Scheduled";
    const vat = f.vdate && f.vtime ? f.vdate + " " + f.vtime : "";
    const moved = visit && vat && vat !== f.booked;                       // a new booking, or the visit moved
    const needVisit = visit && L.status !== "Visit Scheduled" && !vat;
    const blocked = needVisit || (visit && !f.campus) || (f.status === "Lost" && !f.lost);
    const why = needVisit ? "Pick the visit date and time" : visit && !f.campus ? "Pick the campus for the visit" : f.status === "Lost" && !f.lost ? "Pick a lost reason" : "";
    const saving = sv && sv.state === "saving", saved = sv && sv.state === "saved";
    let form;
    if (saved) form = h("div", { class: "lpform done" }, h("h4", null, "Saved to the CRM ✓"),
      h("p", { class: "note" }, f.status === "Visit Scheduled" && f.vdate && (f.vdate + " " + f.vtime) !== f.booked
        ? "Visit booked for " + day(f.vdate) + ", " + f.vtime + (L.desk === "School" ? ". The lead stays with you. " : ". The " + short(f.campus) + " counsellor has the family now. ") : "Outcome, status, campus, note, next contact and task are on the lead. ", lead(a.card.lead)));
    else form = h("form", { class: "lpform logform", onsubmit: (e) => { e.preventDefault(); if (!f.outcome || saving) return; saveLog(a, f); } },
      h("h4", null, "Log this call"), h("p", { class: "note" }, "Saves straight to the CRM. No email goes to the parent."),
      h("label", null, "Outcome"), seg("outcome", OUT),
      h("label", null, "Intent"), seg("intent", [["hot", "Hot"], ["warm", "Warm"], ["cold", "Cold"]]),
      h("div", { class: "lprow" },
        h("div", null, h("label", null, "Lead status"), sel("status", STATUSES.map((x) => [x, x]), null, () => { f.statusSet = true; })),
        h("div", null, h("label", null, "Campus"), sel("campus", CAMPUSES.map((x) => [x, short(x)]), L.territory ? "Pick campus" : "None on the lead: pick"))),
      L.territory && !CAMPUSES.includes(L.territory) ? h("p", { class: "note" }, "The lead says \"" + L.territory + "\", which is not a school. Pick the right campus.") : null,
      visit ? h("div", { class: "lpvisit" },
        h("label", null, L.status === "Visit Scheduled" ? "Visit date and time (change only to move it)" : "Visit date and time"),
        h("div", { class: "lprow" }, h("input", { type: "date", value: f.vdate, oninput: (e) => { set("vdate", e.target.value); }, onchange: () => draw() }),
          h("input", { type: "time", value: f.vtime, step: 900, oninput: (e) => { set("vtime", e.target.value); }, onchange: () => draw() })),
        h("input", { type: "text", value: f.vnotes, maxlength: 300, placeholder: "Note for the school (optional)", oninput: (e) => set("vnotes", e.target.value) }),
        h("p", { class: "note" }, L.desk === "School" ? "Saving books the visit on the CRM." :
          "Saving books the visit and hands the family to the " + (f.campus ? short(f.campus) : "campus") + " counsellor (campus round robin). The lead then leaves your list.")) : null,
      f.status === "Lost" ? h("div", null, h("label", null, "Lost reason"), sel("lost", LOST.map((x) => [x, x]), "Pick a reason")) : null,
      h("label", null, "Next contact date"), h("input", { type: "date", value: f.next, oninput: (e) => set("next", e.target.value) }),
      h("label", null, "Call notes"), h("textarea", { rows: 3, maxlength: 4000, placeholder: "What did the parent say?", oninput: (e) => set("note", e.target.value) }, f.note),
      h("label", null, "Task (optional)"), h("div", { class: "lprow" },
        h("input", { type: "text", value: f.task, maxlength: 140, placeholder: "e.g. Send fee details", oninput: (e) => set("task", e.target.value) }),
        h("input", { type: "date", value: f.due, oninput: (e) => set("due", e.target.value) })),
      sv && sv.state === "failed" ? h("div", { class: "banner bad" }, sv.msg || "Couldn't save.") : null,
      h("button", { class: "btn dark lpsave", type: "submit", disabled: !f.outcome || blocked || saving || !C.canSend || !ST.logkey },
        saving ? "Saving to the CRM…" : !f.outcome ? "Pick an outcome to save" : why || (moved ? "Save and book visit" : "Save to CRM")));
    return h("div", { class: "leadpanel" }, head, h("div", { class: "lpgrid" }, info, form));
  }

  function card(a, stale) {
    const p = PEND[a.email];
    const on = p ? p.cmd === "start" : a.on;
    let st = p ? (p.cmd === "start" ? "starting" : "off") : a.on && stale ? "engine_stopped" : a.state || "off";
    if (!a.on && !p) st = "off";
    const [txt, cls] = STATE[st] || [st, ""];
    const c = a.counts || {}, t = a.today || {};
    const ready = (k) => (c[k] && c[k].ready) || 0;
    const L0 = listsOf(a), dflt = (x) => (x && x in L0 ? x : firstOf(a));
    const list = on ? dflt(a.list) : dflt(SEL[a.email] || a.list);   // switching list while on restarts on the new list
    // two big choice cards; locked while the dialler is on, so a stray tap can't switch lists mid-session
    const pick = h("div", { class: "lists", role: "radiogroup", "aria-label": "Which list to call" }, Object.entries(L0).map(([k, [l, sub]]) => {
      const sel = list === k, n = c[k] ? ready(k) : null;
      return h("button", { class: "lchoice" + (sel ? " sel" : ""), role: "radio", "aria-checked": String(sel), disabled: !!p || (on && !sel),
        title: on && !sel ? "Pause first to change the list" : c[k] ? `${c[k].total} leads, ${n} ready to call now` : "",
        onclick: () => { if (on || sel) return; SEL[a.email] = k; draw(); } },
        h("span", { class: "lradio" }), h("span", { class: "ltxt" }, h("b", null, l), h("small", null, sub)),
        h("span", { class: "lcount" }, n == null ? "–" : String(n), h("small", null, "to call")));
    }));
    const lockNote = on ? h("p", { class: "note" }, "Pause to change the list.") : null;
    const resume = on && st === "paused_missed";   // paused after two missed calls: Start picks up again
    const btn = h("button", { class: "btn " + (on && !resume ? "" : "dark"), disabled: !!p || !C.canSend,
      onclick: () => send(a.email, on && !resume ? "stop" : "start", list) }, on && !resume ? "Pause" : "Start");
    const parts = [
      h("div", { class: "arow" }, h("span", { class: "av" }, a.name[0]), h("div", null, h("div", { class: "nm" }, a.name), h("div", { class: "state dstate " + cls }, txt,
        a.lead ? h("span", null, " · ", lead(a.lead)) : null)), h("div", { style: "margin-left:auto" }, btn)),
      pick, lockNote];
    if (a.wait && a.on && !(a.card && a.card.sid === a.wait.sid && CARDS[a.card.c])) {
      const it = INTENT[a.email] || "";
      parts.push(h("div", { class: "ask" },
        h("div", null, "Parent answered on ", lead(a.wait.lead), ". How did it go?"),
        h("div", { class: "seg-ctl" }, ["hot", "warm", "cold"].map((x) => h("button", { class: it === x ? "on" : "", onclick: () => { INTENT[a.email] = it === x ? "" : x; draw(); } }, x[0].toUpperCase() + x.slice(1)))),
        h("div", { class: "seg-ctl" }, OUT.map(([k, l]) => h("button", { onclick: () => { send(a.email, "outcome", `${a.wait.sid}:${k}${it ? ":" + it : ""}`); a.wait = null; INTENT[a.email] = ""; draw(); } }, l))),
        h("p", { class: "note" }, "The next call waits up to 2 minutes for this. Notes go in the CRM as usual.")));
    }
    parts.push(h("div", { class: "parts" },
      h("div", { class: "part" }, h("span", null, "Dialled today"), h("span", null, String(t.dialled || 0))),
      h("div", { class: "part" }, h("span", null, "Parents answered"), h("span", null, `${t.answered || 0}${t.dialled ? " (" + Math.round(100 * (t.answered || 0) / t.dialled) + "%)" : ""}`)),
      h("div", { class: "part" }, h("span", null, "Talk time"), h("span", null, mins(t.talk || 0))),
      t.missed ? h("div", { class: "part" }, h("span", null, "Calls you missed"), h("span", { class: "no" }, String(t.missed))) : null));
    if (a.recent && a.recent.length) parts.push(h("div", { class: "recent" }, a.recent.slice(0, 6).map((r) => h("div", { class: "part" },
      h("span", null, fmt(r.at), " · ", lead(r.lead)), h("span", null, (r.outcome && r.result === "answered" ? r.outcome : RES[r.result] || r.result) + (r.talk ? " · " + mins(r.talk) : ""))))));
    return h("div", { class: "agent " + (on ? "on" : "off") }, parts);
  }

  function draw() {
    if (!EL) return;
    const parts = [h("div", { class: "head" }, h("div", null, h("h2", null, C.me.agent ? "My auto dialler" : "Auto dialler"),
      h("p", { class: "sub" }, "Calls one parent at a time from your list, any day, any time. Your phone rings first and the parent is dialled when you answer. It pauses by itself whenever you are on any call.")),
      ST && ST.updated ? h("span", { class: "fresh" }, "Updated " + fmt(ST.updated)) : null)];
    if (!C.canSend) parts.push(h("div", { class: "banner warn" }, "This login isn't connected yet. Ask the admin (Dr Jay Vora) to open the Central Team Manager once; it then gets access automatically."));
    if (ERR) parts.push(h("div", { class: "banner bad" }, ERR));
    const stale = !ST || ST.stopped || Date.now() - new Date(ST.updated) > 90000;
    if (ST && ST.dry) parts.push(h("div", { class: "banner warn" }, "Test mode: no real calls are made."));
    if (ST && ST.errors && ST.errors.length && C.me.manager) parts.push(h("div", { class: "banner warn" }, "Recent problems: " + ST.errors.slice(0, 3).join(" · ")));
    let agents = (ST && ST.agents) || C.agents.map((a) => ({ name: a.name, email: a.email, school: a.school, on: false, list: firstOf(a) }));
    if (C.me.agent) agents = agents.filter((a) => a.email === C.me.agent);
    else {   // managers: the central desk; admins: the central desk or one school at a time
      const grp = (a) => a.school || (C.agents.find((x) => x.email === a.email) || {}).school || "Central desk";
      const groups = [...new Set(agents.map(grp))];
      if (!C.me.admin || !groups.includes(GROUP)) GROUP = "Central desk";
      if (C.me.admin && groups.length > 1) parts.push(h("div", { class: "seg-ctl", style: "flex-wrap:wrap;margin-bottom:12px" }, groups.map((g) => {
        const n = agents.filter((a) => grp(a) === g && a.on).length;
        return h("button", { class: g === GROUP ? "on" : "", onclick: () => { GROUP = g; draw(); } }, g + (n ? ` (${n} on)` : ""));
      })));
      agents = agents.filter((a) => grp(a) === GROUP);
    }
    if (!agents.length) parts.push(h("div", { class: "panel" }, h("div", { class: "empty" }, "No dialler for this login.")));
    else {
      const panels = agents.filter((a) => a.card && (a.on || a.lead)).map(leadPanel);
      if (C.me.agent) parts.push(...panels, h("div", { class: "agents" }, agents.map((a) => card(a, stale))));
      else parts.push(h("div", { class: "agents" }, agents.map((a) => card(a, stale))), ...panels);
    }
    if (!ST) parts.push(h("p", { class: "note" }, "Counts appear once the lists are built (8 am daily)."));
    parts.push(h("p", { class: "note" }, "Lists refresh from the CRM every 20 minutes while the dialler is running, and straight away when someone presses Start. A number is dialled at most twice a day, 3 hours apart, and rests after 6 unanswered tries in a row. Leads owned by the counsellor only; Junk, Lost and converted leads are left out."));
    EL.replaceChildren(...parts);
  }

  function mount(el, ctx) {
    h = ctx.h; C = ctx; EL = el;
    if (!mount.done) { mount.done = true; document.addEventListener("focusout", () => setTimeout(() => { if (DIRTY && !typing()) { DIRTY = false; draw(); } }, 0)); }
    draw(); load();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden && !EL.hidden) load(); }, 6000);
  }
  window.TeamDialler = { mount };
})();
