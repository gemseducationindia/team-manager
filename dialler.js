// Auto dialler tab of the Central Team Manager. Reads the engine's live status (dialler-status branch, status.json, written by
// dialler.py) and sends Start / Stop / call outcome as "Auto dialler command" runs (dialler-cmd.yml). Managers and admins see
// every counsellor; a counsellor login sees only her own dialler.
(() => {
  "use strict";
  const CRM = "https://gemseducation.m.frappe.cloud/crm/leads/";
  const LISTS = { dnp: ["Last call not answered", "Parents who didn't pick up the last call"], never: ["Never connected", "Parents never reached on any call"] };
  const STATE = {
    off: ["Off", ""], calling: ["Calling: your phone rings first, then the parent", "live"],
    on_call: ["Paused while you are on a call", "wait"], wrap_up: ["Short break after your call", "wait"],
    outcome: ["Waiting for the outcome of your last call", "askst"], outside_hours: ["Outside calling hours (Mon to Sat, 9 am to 7 pm)", "wait"],
    paused_missed: ["Paused: you didn't answer 2 calls. Press Start when you are ready", "bad"], list_done: ["Nothing left to call right now", "wait"],
    engine_stopped: ["Sleeping. Starts again at 9 am", "wait"], starting: ["Starting…", "wait"],
  };
  const OUT = [["spoke", "Spoke to parent"], ["callback", "Call back later"], ["followup", "Asked for follow-up"], ["wrong", "Wrong number"], ["nopick", "Did not pick up"]];
  const RES = { answered: "Answered", no_answer: "Not answered", you_missed: "You missed it" };
  let h, C = null, EL = null, ST = null, ERR = null, timer = null, PEND = {}, INTENT = {}, SEL = {};

  const fmt = (iso) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  const mins = (s) => s < 60 ? s + "s" : Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
  const reqId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const lead = (id) => h("a", { href: CRM + id, target: "_blank", rel: "noopener" }, id.replace("CRM-LEAD-", ""));

  async function load() {
    try { ST = await C.read(); ERR = null; } catch (e) { ERR = e.message; }
    for (const [k, p] of Object.entries(PEND)) {   // a command is done once the engine shows its request id, or after 90 s
      const a = ST && ST.agents && ST.agents.find((x) => x.email === k);
      if ((a && a.req === p.req) || Date.now() - p.t > 90000) delete PEND[k];
    }
    draw();
  }
  async function send(agent, cmd, arg) {
    const req = reqId();
    if (cmd !== "outcome") PEND[agent] = { req, t: Date.now(), cmd };
    draw();
    try { await C.dispatch({ agent, cmd, arg: arg || "", req, by: C.me.name.replace(/\|/g, " ").slice(0, 60) }); }
    catch (e) { delete PEND[agent]; ERR = e.message; }
    draw();
  }

  function card(a, stale) {
    const p = PEND[a.email];
    const on = p ? p.cmd === "start" : a.on;
    let st = p ? (p.cmd === "start" ? "starting" : "off") : a.on && stale ? "engine_stopped" : a.state || "off";
    if (!a.on && !p) st = "off";
    const [txt, cls] = STATE[st] || [st, ""];
    const c = a.counts || {}, t = a.today || {};
    const ready = (k) => (c[k] && c[k].ready) || 0;
    const list = on ? a.list || "dnp" : SEL[a.email] || a.list || "dnp";   // switching list while on restarts on the new list
    // two big choice cards; locked while the dialler is on, so a stray tap can't switch lists mid-session
    const pick = h("div", { class: "lists", role: "radiogroup", "aria-label": "Which list to call" }, Object.entries(LISTS).map(([k, [l, sub]]) => {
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
    if (a.wait && a.on) {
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
      h("p", { class: "sub" }, "Calls one parent at a time from your list, Mon to Sat, 9 am to 7 pm. Your phone rings first and the parent is dialled when you answer. It pauses by itself whenever you are on any call.")),
      ST && ST.updated ? h("span", { class: "fresh" }, "Updated " + fmt(ST.updated)) : null)];
    if (!C.canSend) parts.push(h("div", { class: "banner warn" }, "This login isn't connected yet. Ask the admin (Dr Jay Vora) to open the Central Team Manager once; it then gets access automatically."));
    if (ERR) parts.push(h("div", { class: "banner bad" }, ERR));
    const stale = !ST || ST.stopped || Date.now() - new Date(ST.updated) > 90000;
    if (ST && ST.dry) parts.push(h("div", { class: "banner warn" }, "Test mode: no real calls are made."));
    if (ST && ST.errors && ST.errors.length && C.me.manager) parts.push(h("div", { class: "banner warn" }, "Recent problems: " + ST.errors.slice(0, 3).join(" · ")));
    let agents = (ST && ST.agents) || C.agents.map((a) => ({ name: a.name, email: a.email, on: false, list: "dnp" }));
    if (C.me.agent) agents = agents.filter((a) => a.email === C.me.agent);
    if (!agents.length) parts.push(h("div", { class: "panel" }, h("div", { class: "empty" }, "No dialler for this login.")));
    else parts.push(h("div", { class: "agents" }, agents.map((a) => card(a, stale))));
    if (!ST) parts.push(h("p", { class: "note" }, "Counts appear once the lists are built (8 am daily)."));
    parts.push(h("p", { class: "note" }, "Lists refresh from the CRM every 20 minutes, 8 am to 7 pm Mon to Sat, and straight away when someone presses Start. A number is dialled at most twice a day, 3 hours apart, and rests after 6 unanswered tries in a row. Leads owned by the counsellor only; Junk, Lost and converted leads are left out."));
    EL.replaceChildren(...parts);
  }

  function mount(el, ctx) {
    h = ctx.h; C = ctx; EL = el;
    draw(); load();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden && !EL.hidden) load(); }, 6000);
  }
  window.TeamDialler = { mount };
})();
