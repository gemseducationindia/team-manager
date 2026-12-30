"""Auto dialler for the central desk and the school counsellors (Jay, 23 Dec: TEAM_JSON "school_agents", see staff.py): one call at a time
per counsellor, paced by the counsellor. Each signs in with her official email and her school's password and sees only her own dialler.

    python dialler.py lists            # read only: today's lists per counsellor (DNP / never connected / fresh / one dial DNP), with counts
    python dialler.py run              # the engine (Actions: .github/workflows/dialler.yml). DRY=1 = no calls, no CRM writes
    python dialler.py kick             # start the engine run if none is running (Actions: dialler-cmd.yml)
    python dialler.py save             # write a call logged on the page to the CRM (Actions: dialler-cmd.yml, cmd "log")

How it works
- School counsellors' lists (Jay, 23 Dec) are the 4 public CRM lead views, filters and order read live from the CRM:
    untouched = "Fresh (untouched) leads" (200), never4 = "Never interacted (<4 calls)" (197),
    interacted = "Interacted, visit not scheduled" (198), visit = "Visit scheduled, not done" (199); owned by her, open.
- Central desk lists, built from live CRM for leads OWNED by the counsellor (lead_owner), open (not Junk/Lost, not converted):
    dnp    = on Exotel, the last outgoing call to the number was not answered and no incoming call came from it since (Jay, 7 Dec)
    never  = on Exotel, no answered outgoing call and no incoming call at all, and the CRM shows no connected call either
    fresh  = Fresh leads (Jay, 16 Dec): never dialled. No outgoing call on Exotel, no incoming call either, and no call on the CRM
    one    = One dial DNP (Jay, 16 Dec): dialled exactly once on Exotel, not answered, no incoming call, and no connect on the CRM
  One entry per phone number (siblings and duplicates share a number: dialled once). Order: enquiries from the last
  new_lead_days first (newest first), then the number dialled longest ago (never dialled first).
- Limits per number (team.json "dialler"): at most max_per_day dials a day, at least min_gap_hours apart, and after
  max_unanswered dials in a row with no connect the number rests (taken off the dialler).
- Switches: the page starts the "Auto dialler command" run (dialler-cmd.yml) whose run name carries the command
  ("dialler|<agent id>|start|dnp|<req>|<login id>", stop, outcome). The engine reads those run names from the Actions API, so a
  command reaches it in a few seconds, and on start it rebuilds who is on from the latest start/stop per counsellor.
- Before every dial, for each counsellor who is on: inside the calling window (team.json: any hour, every day since 18 Dec), not on any Exotel call
  (Exotel shows her phone busy, or a call to or from her phone is queued, ringing or in progress), and wrap_up seconds since her
  last call ended. Then Exotel "connect": her phone rings first, the parent is dialled only after she answers, from her own
  ExoPhone. So inbound and outbound calls pause the dialler by themselves, and no parent ever waits for a free agent.
- If she does not answer her own leg missed_agent_pause times in a row, her dialler pauses until she presses Start again.
- Every call where the parent was dialled is written to the CRM as a CRM Call Log linked to the lead (not answered: outcome
  "Did not pick up"). After a call the parent answered, the dialler waits up to outcome_wait_secs for her outcome from the page.
- Status is force-pushed to the dialler-status branch (status.json) for the page. Who is on, their lists and leads are ENCRYPTED for
  admins, managers (central desk) and each counsellor (her own); only the engine's time, window and log key are readable.
- Lead card: when a number is dialled, the lead's details (parent, student, campus, grade, curriculum, last note...) are read
  from the CRM and put in status.json ENCRYPTED: one AES key, wrapped with the RSA public key of each login allowed to see it
  (the counsellor's own login, managers, admins; logins.json of the dashboard). Nothing readable about a parent is public.
- Log the call: the page encrypts the form (outcome, intent, next contact, notes, task) to the dialler's log key (ECDH P-256,
  derived from CRM_TOKEN, public half in status.json "logkey") and starts dialler-cmd.yml with cmd "log". That job
  (dialler.py save) decrypts it and writes the CRM: call log outcome + intent (the CRM copies intent to the lead), a note on
  the lead (linked to the call log), next contact date on the lead, and a task assigned to the counsellor. No emails to parents.
- Lead status (Jay, 7 Dec): when the parent answers a dialler call, or a call is logged on the page, the lead's SLA status goes
  Open -> Replied, and if the call connected a New lead becomes Contacted (only from New).
- Status, campus and visit on the page (Jay, 7 Dec): the form shows the lead's status (Contacted picked by itself after a connected
  call), a campus to set or fix, and Visit Scheduled asks for a date and time. Saving books the visit through the CRM's own
  gems_crm.visits.book (status Visit Scheduled, family handed to the school's counsellor by the campus round robin), then checks
  the hand-off and uses gems_crm.desks.hand_over if the lead is still on the corporate desk. Lost needs a lost reason.

Needs CRM_TOKEN (or FRAPPE_API_KEY + FRAPPE_API_SECRET), EXOTEL_API_KEY + EXOTEL_API_TOKEN, and for run/kick GITHUB_TOKEN +
GITHUB_REPOSITORY (set by Actions).
"""
import base64, hashlib, html, json, os, re, secrets, subprocess, sys, tempfile, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
import staff

HERE = os.path.dirname(os.path.abspath(__file__))
CFG = json.load(open(os.path.join(HERE, "team.json")))
D = CFG["dialler"]
AGENTS = staff.AGENTS   # TEAM_JSON secret: central desk first, then school counsellors (dialler only, never round robin)
CRM = "https://gemseducation.m.frappe.cloud"
EXO1 = "https://api.in.exotel.com/v1/Accounts/gemsedu2m"
EXO2 = "https://ccm-api.in.exotel.com/v2/accounts/gemsedu2m"
IST = timezone(timedelta(hours=5, minutes=30))
DRY = os.environ.get("DRY") == "1"
REPO = os.environ.get("GITHUB_REPOSITORY", "gemseducationindia/team-manager")
GH = os.environ.get("GITHUB_TOKEN", "")
crm_tok = os.environ.get("CRM_TOKEN") or f"{os.environ.get('FRAPPE_API_KEY', '')}:{os.environ.get('FRAPPE_API_SECRET', '')}"
exo_auth = "Basic " + base64.b64encode(f"{os.environ.get('EXOTEL_API_KEY', '')}:{os.environ.get('EXOTEL_API_TOKEN', '')}".encode()).decode()
CONNECTED = {"Spoke to parent", "Call back later", "Asked for follow-up"}
OUTCOMES = {"spoke": "Spoke to parent", "callback": "Call back later", "followup": "Asked for follow-up", "nopick": "Did not pick up", "wrong": "Wrong number"}
INTENTS = {"hot": "Hot", "warm": "Warm", "cold": "Cold"}
LISTS = ("dnp", "never", "fresh", "one")
# school counsellors (Jay, 23 Dec): their 4 lists are the CRM's public lead views, read live so the dialler always matches the CRM
SCHOOL_VIEWS = {"untouched": 200, "never4": 197, "interacted": 198, "visit": 199}
first_list = lambda a: "untouched" if a.get("school") else "dnp"
MAX_RUN = 5 * 3600 + 40 * 60   # an Actions job may run 6 hours: hand over to a fresh run before that


def now(): return datetime.now(IST)
def ist(s): return datetime.strptime(s[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=IST) if s else None
def last10(p): d = re.sub(r"\D", "", str(p or "")); return d[-10:] if len(d) >= 10 else ""
def log(*a): print(now().strftime("%H:%M:%S"), *(staff.scrub(x) for x in a), flush=True)   # run logs are public


def http(method, url, body=None, auth=None, form=False):
    if body is None: data = None
    elif form: data = urllib.parse.urlencode(body).encode()
    else: data = json.dumps(body).encode()
    headers = {"Authorization": auth, "Accept": "application/json"}
    if data is not None: headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
    for i in range(4):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r: return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors="replace")[:400]
            if e.code < 500 and e.code != 429 or i == 3: raise RuntimeError(f"{method} {url.split('?')[0]} -> {e.code}: {msg}")
        except urllib.error.URLError:
            if i == 3: raise
        time.sleep(2 ** i)


crm = lambda m, p, b=None: http(m, CRM + p, b, "token " + crm_tok)
gh = lambda m, p, b=None: http(m, f"https://api.github.com/repos/{REPO}" + p, b, "Bearer " + GH)


def crm_list(doctype, fields, filters, order="creation asc"):
    out, start = [], 0
    while True:
        q = urllib.parse.urlencode({"fields": json.dumps(fields), "filters": json.dumps(filters), "order_by": order,
                                    "limit_start": start, "limit_page_length": 2000})
        page = crm("GET", f"/api/resource/{urllib.parse.quote(doctype)}?{q}")["data"]
        out += page; start += len(page)
        if len(page) < 2000: return out


# ---------------------------------------------------------------- lists
def calls_by_number(days=30):
    # outgoing calls per number (last 10 digits), oldest first: [(time, connected?)]
    since = (now() - timedelta(days=days)).strftime("%Y-%m-%d")
    rows = crm_list("CRM Call Log", ["to", "start_time", "creation", "call_outcome", "status", "duration"],
                    [["type", "=", "Outgoing"], ["creation", ">=", since]])
    by = {}
    for r in rows:
        n = last10(r["to"])
        # connected: a connected outcome, or a completed call of 20 s+ with no "did not pick up" (the popup was skipped)
        conn = r["call_outcome"] in CONNECTED or (r["call_outcome"] not in ("Did not pick up", "Wrong number") and r["status"] == "Completed" and (r["duration"] or 0) >= 20)
        if n: by.setdefault(n, []).append((ist(r["start_time"] or r["creation"]), conn))
    for v in by.values(): v.sort(key=lambda x: x[0])
    return by


def number_state(hist, extra=()):
    # hist: [(time, connected)] for one number, plus calls this engine made today
    hist = sorted(list(hist) + list(extra), key=lambda x: x[0])
    t = now(); today = t.date()
    today_n = sum(1 for x in hist if x[0].date() == today)
    last = hist[-1][0] if hist else None
    streak = 0
    for x in reversed(hist):
        if x[1]: break
        streak += 1
    if streak >= D["max_unanswered"]: return "resting", last
    if today_n >= D["max_per_day"]: return "done_today", last
    if last and t - last < timedelta(hours=D["min_gap_hours"]): return "later", last
    return "ready", last


# ---------------------------------------------------------------- Exotel call history (who really spoke to whom)
EXO_SINCE = "2026-10-01"          # first calls on this Exotel account
_EXO = {"calls": {}, "until": None}


def exo_day(day, start="00:00:00"):
    out, u = [], "/v1/Accounts/gemsedu2m/Calls.json?" + urllib.parse.urlencode(
        {"DateCreated": f"gte:{day} {start};lte:{day} 23:59:59", "PageSize": 100})
    while u:
        j = http("GET", "https://api.in.exotel.com" + u, auth=exo_auth)
        out += j.get("Calls") or []
        u = (j.get("Metadata") or {}).get("NextPageUri") if j.get("Calls") else None
    return out


def exo_history():
    """{last 10 digits: [(time, "out"|"in", answered)]} from every Exotel call since EXO_SINCE. The first call pulls it all (by day,
    in parallel); later calls fetch only the last two hours again. Outgoing (outbound-api: the counsellor's phone first, then the
    parent) counts as answered when Exotel marks it completed, which it does only when the parent's leg completed; outbound-dial
    (dialled straight from a counsellor's phone) the same. Incoming = any call from the parent's number (answered or not)."""
    from concurrent.futures import ThreadPoolExecutor
    t = now()
    if _EXO["until"] is None:
        d0 = datetime.strptime(EXO_SINCE, "%Y-%m-%d").date()
        days = [(d0 + timedelta(days=i)).isoformat() for i in range((t.date() - d0).days + 1)]
        with ThreadPoolExecutor(6) as ex:
            for calls in ex.map(exo_day, days):
                for c in calls: _EXO["calls"][c["Sid"]] = c
    else:
        f = _EXO["until"] - timedelta(hours=2)
        for day in sorted({f.date().isoformat(), t.date().isoformat()}):
            for c in exo_day(day, f.strftime("%H:%M:%S") if day == f.date().isoformat() else "00:00:00"): _EXO["calls"][c["Sid"]] = c
    _EXO["until"] = t
    by = {}
    for c in _EXO["calls"].values():
        if c.get("Direction") in ("outbound-api", "outbound-dial"): n, way, ok = last10(c.get("To")), "out", c.get("Status") == "completed"
        elif c.get("Direction") == "inbound": n, way, ok = last10(c.get("From")), "in", c.get("Status") == "completed"
        else: continue
        when = ist(c.get("StartTime") or c.get("DateCreated"))
        if n and when: by.setdefault(n, []).append((when, way, ok))
    for v in by.values(): v.sort(key=lambda x: x[0])
    return by


def exo_dnp(h):
    """Jay's rule (7 Dec): the last outgoing call was not answered, and no incoming call from the number since."""
    outs = [x for x in h if x[1] == "out"]
    if not outs or outs[-1][2]: return False
    return not any(x[1] == "in" and x[0] >= outs[-1][0] for x in h)


def exo_never(h):
    """Never connected (7 Dec): no answered outgoing call and no incoming call at all on Exotel."""
    return not any((x[1] == "out" and x[2]) or x[1] == "in" for x in h)


def exo_outs(h):
    return [x for x in h if x[1] == "out"]


def crm_no_connect(l):
    return not (l["calls_connected"] or 0) and l["last_call_outcome"] not in CONNECTED


def exo_fresh(h, l):
    """Fresh leads (Jay, 16 Dec): 0 dials till date. Nothing on Exotel for the number (no outgoing, no incoming) and no call
    outcome on the CRM lead (a call logged by hand counts as a dial)."""
    return not h and not l["last_call_outcome"] and crm_no_connect(l)


def exo_one(h, l):
    """One dial DNP (Jay, 16 Dec): exactly 1 outgoing call on Exotel, not answered, no incoming call, no connect on the CRM."""
    o = exo_outs(h)
    return len(o) == 1 and not o[0][2] and not any(x[1] == "in" for x in h) and crm_no_connect(l)


def build_lists(engine_calls=None):
    """{email: {"dnp": [entry...], "never": [...], "fresh": [...], "one": [...], "counts": {...}}}; entry = {lead, phone, state, last}"""
    engine_calls = engine_calls or {}
    emails = [a["email"] for a in AGENTS if not a.get("school")]
    leads = crm_list("CRM Lead", ["name", "lead_owner", "mobile_no", "phone", "creation", "last_call_outcome", "calls_connected", "status"],
                     [["lead_owner", "in", emails], ["converted", "=", 0], ["status", "not in", ["Junk", "Lost"]]])
    hist = calls_by_number()
    exo = exo_history()
    cutoff = now() - timedelta(days=D["new_lead_days"])
    out = {}
    for a in AGENTS:
        if a.get("school"): continue
        mine = [l for l in leads if l["lead_owner"] == a["email"]]
        res = {"counts": {}}
        for kind in LISTS:
            num = lambda l: last10(l["mobile_no"]) or last10(l["phone"])
            # Exotel's own call history decides (Jay, 7 Dec); the CRM's counts can miss calls made outside the CRM
            if kind == "dnp": pick = [l for l in mine if exo_dnp(exo.get(num(l), []))]
            elif kind == "never": pick = [l for l in mine if exo_never(exo.get(num(l), [])) and crm_no_connect(l)]
            elif kind == "fresh": pick = [l for l in mine if exo_fresh(exo.get(num(l), []), l)]
            else: pick = [l for l in mine if exo_one(exo.get(num(l), []), l)]
            seen, entries = set(), []
            for l in sorted(pick, key=lambda l: l["creation"], reverse=True):   # newest lead keeps a shared number
                n = last10(l["mobile_no"]) or last10(l["phone"])
                if not n or n[0] not in "6789" or n in seen: continue
                seen.add(n)
                state, last = number_state(hist.get(n, []), engine_calls.get(n, []))
                entries.append({"lead": l["name"], "phone": "0" + n, "state": state, "last": last.isoformat() if last else None,
                                "new": ist(l["creation"]) >= cutoff, "created": l["creation"]})
            # enquiries from the last new_lead_days first (newest first), then the number dialled longest ago (never dialled first)
            entries = sorted([e for e in entries if e["new"]], key=lambda e: e["created"], reverse=True) + \
                sorted([e for e in entries if not e["new"]], key=lambda e: e["last"] or "")
            res[kind] = entries
            c = {"total": len(entries)}
            for e in entries: c[e["state"]] = c.get(e["state"], 0) + 1
            res["counts"][kind] = c
        out[a["email"]] = res
    school = [a for a in AGENTS if a.get("school")]
    if school: out.update(school_lists(school, hist, engine_calls))
    return out


def school_lists(agents, hist, engine_calls):
    """{email: {view key: [entry...], "counts": {...}}} for school counsellors: each CRM view's own filters and order, plus
    owned by the counsellor, open (not converted, not Junk/Lost). Per-number limits as for the central desk."""
    emails = [a["email"] for a in agents]
    out = {e: {"counts": {}} for e in emails}
    for key, vid in SCHOOL_VIEWS.items():
        v = crm("GET", f"/api/resource/CRM%20View%20Settings/{vid}")["data"]
        f = json.loads(v.get("filters") or "{}")
        flt = [[k, x[0], x[1]] if isinstance(x, list) else [k, "=", x] for k, x in f.items()]
        flt += [["lead_owner", "in", emails], ["converted", "=", 0], ["status", "not in", ["Junk", "Lost"]]]
        leads = crm_list("CRM Lead", ["name", "lead_owner", "mobile_no", "phone", "creation"], flt, order=v.get("order_by") or "creation desc")
        seen = {e: set() for e in emails}
        lists = {e: [] for e in emails}
        for l in leads:
            n = last10(l["mobile_no"]) or last10(l["phone"])
            o = l["lead_owner"]
            if not n or n[0] not in "6789" or n in seen[o]: continue
            seen[o].add(n)
            state, last = number_state(hist.get(n, []), engine_calls.get(n, []))
            lists[o].append({"lead": l["name"], "phone": "0" + n, "state": state, "last": last.isoformat() if last else None, "created": l["creation"]})
        for e in emails:
            out[e][key] = lists[e]
            c = {"total": len(lists[e])}
            for x in lists[e]: c[x["state"]] = c.get(x["state"], 0) + 1
            out[e]["counts"][key] = c
    return out


# ---------------------------------------------------------------- Exotel
def exo_recent():
    j = http("GET", EXO1 + "/Calls.json?PageSize=100&SortBy=DateCreated:desc", auth=exo_auth)
    return j.get("Calls", [])


def exo_device_busy(user_id):
    try:
        devs = http("GET", f"{EXO2}/users/{user_id}?fields=devices", auth=exo_auth)["response"]["data"].get("devices", [])
        d = next((d for d in devs if d.get("name") == "Primary Device"), None) or next((d for d in devs if not str(d.get("contact_uri", "")).startswith("sip:")), None)
        return bool(d and d.get("status") == "busy")
    except Exception as e:
        log("device check failed", user_id, str(e)[:120]); return False


def agent_busy(a, recent):
    """(busy?, reason). Any call to or from her phone that is live, or ended less than wrap-up seconds ago."""
    me = last10(a["phone"])
    t = now()
    for c in recent:
        if me not in (last10(c.get("From")), last10(c.get("To"))): continue
        if c.get("Status") in ("queued", "ringing", "in-progress"): return True, "on_call"
        end = ist(c.get("EndTime"))
        if end and (t - end).total_seconds() < D["wrapup_secs"]: return True, "wrap_up"
    if exo_device_busy(a["exotel_user"]): return True, "on_call"
    return False, None


def exo_dial(a, phone, lead):
    if DRY:
        log(f"DRY would dial {a['name']} -> lead {lead}"); return "dry-" + str(int(time.time()))
    j = http("POST", EXO1 + "/Calls/connect.json", {
        "From": a["phone"], "To": phone, "CallerId": a["caller_id"], "CallType": "trans",
        "TimeLimit": 3600, "TimeOut": D["parent_ring_secs"], "Record": "true", "CustomField": lead}, auth=exo_auth, form=True)
    return j["Call"]["Sid"]


def exo_call(sid):
    if sid.startswith("dry-"):
        return {"Status": "no-answer" if time.time() - int(sid[4:]) > 8 else "in-progress", "Details": {"Leg1Status": "completed", "Leg2Status": "no-answer", "ConversationDuration": 0}}
    return http("GET", f"{EXO1}/Calls/{sid}.json?details=true", auth=exo_auth)["Call"]


# ---------------------------------------------------------------- CRM writes
def crm_log_call(a, cur, c):
    det = c.get("Details") or {}
    talk = int(det.get("ConversationDuration") or 0)
    leg2 = det.get("Leg2Status") or c.get("Status")
    answered = talk > 0
    status = "Completed" if answered else {"busy": "Busy", "failed": "Failed", "canceled": "Canceled"}.get(leg2, "No Answer")
    doc = {"doctype": "CRM Call Log", "name": cur["sid"], "id": cur["sid"], "telephony_medium": "Exotel", "type": "Outgoing",
           "from": a["phone"], "to": cur["phone"], "medium": a["caller_id"], "caller": a["email"], "status": status,
           "duration": talk, "start_time": (c.get("StartTime") or cur["started"][:19].replace("T", " "))[:19],
           "end_time": (c.get("EndTime") or now().strftime("%Y-%m-%d %H:%M:%S"))[:19],
           "reference_doctype": "CRM Lead", "reference_docname": cur["lead"], "recording_url": c.get("RecordingUrl") or "",
           "call_outcome": "" if answered else "Did not pick up"}
    if DRY: log("DRY would log call", {k: v for k, v in doc.items() if k not in ("from", "to")}); return
    try: crm("POST", "/api/resource/CRM%20Call%20Log", doc)
    except Exception as e: log("CRM call log failed", cur["lead"], str(e)[:200])
    try: lead_touch(cur["lead"], answered)  # every dialled lead counts as catered (Jay, 7 Dec), answered or not
    except Exception as e: log("lead status", cur["lead"], str(e)[:200])


def lead_touch(lead, connected):
    """Jay, 7 Dec: a catered (dialled, answered or not) lead's SLA status goes Open -> Replied, and a lead whose call connected goes New -> Contacted
    (only from New; later stages are never moved back). Returns what changed."""
    d = crm("GET", f"/api/resource/CRM%20Lead/{urllib.parse.quote(lead)}")["data"]
    upd = {}
    if d.get("communication_status") == "Open": upd["communication_status"] = "Replied"
    if connected and d.get("status") == "New": upd["status"] = "Contacted"
    if upd and not DRY: crm("PUT", f"/api/resource/CRM%20Lead/{urllib.parse.quote(lead)}", upd)
    return upd


def crm_outcome(sid, outcome, intent):
    body = {"call_outcome": outcome}
    if intent: body["intent"] = intent
    if DRY: log("DRY would set outcome", sid, body); return
    crm("PUT", f"/api/resource/CRM%20Call%20Log/{sid}", body)


# ---------------------------------------------------------------- lead card (encrypted) and the log key
CARD_FIELDS = ["name", "lead_name", "first_name", "last_name", "student_name", "territory", "grade_applied", "academic_year", "curriculum",
               "status", "intent", "last_call_outcome", "last_attempt_at", "calls_made", "calls_connected", "visit_state", "next_visit_on",
               "next_contact_date", "source", "utm_campaign", "current_school", "sibling_in_school", "creation", "desk"]
def enrich_agents():
    """School counsellors (TEAM_JSON "school_agents") carry no phone numbers: their own phone and calling
    number come from the CRM Telephony Agent, their Exotel user id from Exotel's Users API (matched by email)."""
    need = [a for a in AGENTS if not a.get("phone")]
    if not need: return
    tel = {t["user"]: t for t in crm_list("CRM Telephony Agent", ["user", "mobile_no", "exotel_number"], [])}
    users, off = {}, 0
    while True:
        page = http("GET", f"{EXO2}/users?fields=devices&offset={off}", auth=exo_auth)["response"]
        page = [x.get("data", x) for x in page] if isinstance(page, list) else page.get("data", [])
        for x in page: users[str(x.get("email", "")).lower()] = x.get("id")
        if len(page) < 20: break
        off += 20
    for a in need:
        t = tel.get(a["email"]) or {}
        n = last10(t.get("mobile_no"))
        a["phone"] = "0" + n if n else ""
        a["caller_id"] = t.get("exotel_number") or ""
        a["exotel_user"] = users.get(a["email"].lower())
        if not (a["phone"] and a["caller_id"] and a["exotel_user"]): log("no dialler setup for", a["name"], a["email"])


b64e, person_of, seal = staff.b64e, staff.person_of, staff.seal


def recipients():
    """Login public keys: {"admins", "managers", "own": {agent id: her own counsellor login(s)}}."""
    L = staff.logins()
    return {"admins": staff.admin_keys(L), "managers": staff.manager_keys(L), "own": {a["id"]: staff.own_keys(L, a) for a in AGENTS}, "logins": L}


def sealed(st, keys):
    """The status as published: what the engine is doing is public, who is calling whom is not. "all" opens for admins, "desk"
    (central desk only) for Central Team Managers, "own" for each counsellor's own login. ids: people who have a dialler."""
    pub = {k: v for k, v in st.items() if k not in ("agents", "errors")}
    pub["ids"] = [x["id"] for x in st["agents"]]
    desk = [x for x in st["agents"] if x["school"] == "Central desk"]
    pub["all"] = seal({"agents": st["agents"], "errors": st["errors"]}, keys["admins"])
    pub["desk"] = seal({"agents": desk, "errors": st["errors"]}, keys["managers"])
    pub["own"] = {x["id"]: seal({"agents": [x]}, keys["own"][x["id"]]) for x in st["agents"] if keys["own"].get(x["id"])}
    return pub


def strip_html(s):
    s = re.sub(r"<(br|/p|/div|/li)[^>]*>", "\n", s or "", flags=re.I)
    return re.sub(r"\n{3,}", "\n\n", html.unescape(re.sub(r"<[^>]+>", "", s))).strip()


def lead_card(lead):
    d = crm("GET", f"/api/resource/CRM%20Lead/{urllib.parse.quote(lead)}")["data"]
    card = {k: d.get(k) for k in CARD_FIELDS}
    try:
        q = urllib.parse.urlencode({"fields": json.dumps(["title", "content", "owner", "creation"]), "order_by": "creation desc", "limit_page_length": 2,
                                    "filters": json.dumps([["reference_doctype", "=", "CRM Lead"], ["reference_docname", "=", lead]])})
        card["notes"] = [{"at": n["creation"][:16], "by": n["owner"].split("@")[0].split(".")[0].title(), "text": strip_html(n["content"] or n["title"])[:500]}
                         for n in crm("GET", "/api/resource/FCRM%20Note?" + q)["data"]]
    except Exception as e: log("notes", str(e)[:120])
    return card


def log_key():
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    seed = HKDF(hashes.SHA256(), 48, b"gems-dialler", b"call-log-key").derive(crm_tok.encode())
    n = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551   # P-256 group order
    return ec.derive_private_key(int.from_bytes(seed, "big") % (n - 1) + 1, ec.SECP256R1())


def log_pub():
    from cryptography.hazmat.primitives import serialization
    return b64e(log_key().public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))


def open_log(data):
    """data = b64(ephemeral P-256 SPKI) "." b64(iv 12 + AES-GCM): AES key = ECDH shared secret (WebCrypto deriveKey ECDH -> AES-GCM 256)."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    epk, _, body = data.strip().partition(".")
    shared = log_key().exchange(ec.ECDH(), serialization.load_der_public_key(base64.b64decode(epk)))
    raw = base64.b64decode(body)
    return json.loads(AESGCM(shared).decrypt(raw[:12], raw[12:], None))


# ---------------------------------------------------------------- usage log (dialler-usage.yml, Jay 23 Dec: admins only)
USAGE_BRANCH = "dialler-usage"


def usage():
    """Sign-ins, visits, activity and dialler actions sent by the page (sealed to the log key), with IP and rough place.
    Each batch of events is appended as one line (a sealed list; the first line, 23 Dec, is a single event) to usage/<YYYY-MM>.jsonl on the dialler-usage branch, sealed to the ADMIN logins only
    (logins.json "admin"), so nobody else can read who did what or from where."""
    f = open_log(os.environ.get("DIALLER_DATA", ""))
    u = re.sub(r"[^0-9a-f]", "", os.environ.get("DIALLER_U", ""))[:16]
    if not u or f.get("u") != u: sys.exit("login mismatch")
    L = staff.logins()
    if u not in L: sys.exit("unknown login")
    admins = staff.admin_keys(L)
    if not admins: sys.exit("no admin logins")
    clean = lambda x, n: re.sub(r"[\x00-\x1f]", " ", str(x or ""))[:n]
    lines = {}
    for ev in (f.get("ev") or [])[:200]:
        at = clean(ev.get("at"), 30)
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T[\d:.]+Z?", at): continue
        rec = {"at": at, "u": u, "name": clean(f.get("name"), 80), "agent": clean(f.get("agent"), 80), "e": clean(ev.get("e"), 20),
               "r": clean(ev.get("r"), 120), "ip": clean(ev.get("ip"), 45), "loc": clean(ev.get("loc"), 80), "ua": clean(f.get("ua"), 60)}
        if f.get("site") == "hub": rec["site"] = "hub"   # a counsellor on the Reports Hub (she has no Pulse token to log it with)
        to = clean(ev.get("to"), 30)
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}T[\d:.]+Z?", to): rec["to"] = to   # end of an "active" stretch
        lines.setdefault(at[:7], []).append(rec)
    n = sum(len(v) for v in lines.values())
    lines = {m: [json.dumps(seal(v, admins), separators=(",", ":"))] for m, v in lines.items()}   # one sealed line per batch
    if not lines: print("no events"); return
    if DRY or not GH:
        print("DRY usage", {m: len(v) for m, v in lines.items()}); return
    url = f"https://x-access-token:{GH}@github.com/{REPO}.git"
    for i in range(6):
        d = tempfile.mkdtemp()
        have = subprocess.run(["git", "clone", "-q", "--depth", "1", "-b", USAGE_BRANCH, url, d]).returncode == 0
        if not have:
            subprocess.run(["git", "init", "-q", "-b", USAGE_BRANCH], cwd=d, check=True)
        os.makedirs(os.path.join(d, "usage"), exist_ok=True)
        for m, ls in lines.items():
            with open(os.path.join(d, "usage", m + ".jsonl"), "a") as fh: fh.write("\n".join(ls) + "\n")
        subprocess.run(["git", "add", "usage"], cwd=d, check=True)
        subprocess.run(["git", "-c", "user.name=GEMS Auto dialler", "-c", "user.email=gemseducationindia@users.noreply.github.com",
                        "commit", "-q", "-m", "Dialler usage"], cwd=d, check=True)
        if subprocess.run(["git", "push", "-q", url, "HEAD:" + USAGE_BRANCH], cwd=d).returncode == 0:
            print("saved", n, "events"); return
        time.sleep(2 + 3 * i)   # someone else appended at the same moment: start again from the new head
    sys.exit("usage push failed")


# ---------------------------------------------------------------- save a call logged on the page (dialler-cmd.yml, cmd "log")
def save():
    staff.need()
    inp_agent = os.environ.get("DIALLER_AGENT", "")
    f = open_log(os.environ.get("DIALLER_DATA", ""))
    a = staff.find(f.get("agent"))
    if not a or f.get("agent") != inp_agent: sys.exit("agent mismatch")
    lead, sid = f.get("lead") or "", f.get("sid") or ""
    if not re.fullmatch(r"CRM-LEAD-\d{4}-\d+", lead): sys.exit("bad lead id")
    outcome = OUTCOMES.get(f.get("outcome")); intent = INTENTS.get(f.get("intent"))
    nxt = f.get("next") if re.fullmatch(r"\d{4}-\d{2}-\d{2}", f.get("next") or "") else None
    note = (f.get("note") or "").strip()[:4000]
    task = f.get("task") or {}
    by = re.sub(r"[^\w .'-]", "", f.get("by") or a["name"])[:60]
    done = []
    d = crm("GET", f"/api/resource/CRM%20Lead/{lead}")["data"]
    note_name = None
    if note:
        body = "<p>" + "<br>".join(html.escape(x) for x in note.splitlines()) + "</p>"
        if DRY: log("DRY would add note"); note_name = "dry-note"
        else: note_name = crm("POST", "/api/resource/FCRM%20Note", {"title": f"Call note by {by} (auto dialler)", "content": body,
                                                                     "reference_doctype": "CRM Lead", "reference_docname": lead})["data"]["name"]
        done.append("note")
    # the call log: the engine writes it when the call ends, so wait for it if the form was saved during the call
    have = False
    if sid and not sid.startswith("dry-"):
        for i in range(40):
            try: crm("GET", f"/api/resource/CRM%20Call%20Log/{sid}"); have = True; break
            except RuntimeError as e:
                if "404" not in str(e): raise
            time.sleep(15)
    lead_upd = {}
    if have:
        body = {k: v for k, v in (("call_outcome", outcome), ("intent", intent), ("note", note_name)) if v}
        if body and not DRY: crm("PUT", f"/api/resource/CRM%20Call%20Log/{sid}", body)
        done.append("call log")
    if intent: lead_upd["intent"] = intent   # the CRM copies a call's intent to the lead, but not always (older calls): set it too
    if nxt: lead_upd["next_contact_date"] = nxt
    if lead_upd:
        if DRY: log("DRY would update lead", lead_upd)
        else: crm("PUT", f"/api/resource/CRM%20Lead/{lead}", lead_upd)
        done.append("lead")
    # campus, status and visit picked on the page (Jay, 7 Dec)
    # only a status she picked on the form is written (Arya, 9 Dec): pages from before 9 Dec sent the status shown on the card
    # even when she hadn't touched it, which put back New/Contacted over a Junk, Lost or visit she had just set in the CRM
    if not f.get("picked"): f["status"] = ""
    want = f.get("status") or ""
    moved = lead_touch(lead, outcome in CONNECTED and not want)   # a status she picked wins over the automatic New -> Contacted
    if moved: done.append("lead " + ", ".join(f"{k}={v}" for k, v in moved.items()))
    done += lead_stage(lead, d, f, a)
    if (task.get("title") or "").strip():
        due = task.get("due") if re.fullmatch(r"\d{4}-\d{2}-\d{2}", task.get("due") or "") else None
        t = {"title": task["title"].strip()[:140], "description": f"Added by {by} from the auto dialler", "status": "Todo", "priority": "Medium",
             "reference_doctype": "CRM Lead", "reference_docname": lead, "assigned_to": a["email"]}
        if due: t["due_date"] = due + " 10:00:00"
        if DRY: log("DRY would add task", {k: v for k, v in t.items() if k != "title"})
        else: crm("POST", "/api/resource/CRM%20Task", t)
        done.append("task")
    kinds = sorted({x.split(" ")[0] for x in done})   # public log: what was saved, never for whom
    print("saved:", ", ".join(kinds) or "nothing to save", "" if have or not sid else "(call log not found, outcome not set)")


STATUSES = ("New", "Contacted", "Visit Scheduled", "Lost", "Junk")


def campuses():
    """The campuses a lead can belong to: CRM territories with a campus address (the 12 schools), not the regions."""
    return {t["name"] for t in crm_list("CRM Territory", ["name", "gems_address", "is_group"], [["is_group", "=", 0]]) if t.get("gems_address")}


def lead_stage(lead, d, f, a):
    """Campus, status and visit from the page. Visit Scheduled books the visit the way the CRM's own Book a visit button does
    (gems_crm.visits.book), which sets the status and hands a corporate-desk family to the school's counsellor (campus round robin);
    if the lead is somehow still on the corporate desk after that, it is handed over with the CRM's Hand to school (gems_crm.desks.hand_over).
    No message goes to the parent: GEMS Admissions Settings keeps every family message off. Returns what changed."""
    done, q = [], urllib.parse.quote(lead)
    campus, want = f.get("campus") or "", f.get("status") or ""
    if (f.get("v") or 1) < 2: campus = ""   # pages from before 9 Dec always sent the card's campus: keep the CRM's own
    if campus and campus != d.get("territory"):
        if campus not in campuses(): staff.stop(f"unknown campus {campus!r}")
        if DRY: log("DRY would set campus", campus)
        else: crm("PUT", f"/api/resource/CRM%20Lead/{q}", {"territory": campus})
        done.append("campus")
    elif not campus: campus = d.get("territory") or ""
    if not want or want not in STATUSES: return done
    if want == "Visit Scheduled":
        v = f.get("visit") or {}
        at = v.get("at") or ""
        if not at and d.get("status") == "Visit Scheduled": return done   # already booked and not moved
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", at): sys.exit("visit needs a date and time")
        if not campus: sys.exit("visit needs a campus")
        notes = (v.get("notes") or "").strip()[:1000]
        if DRY: log("DRY would book visit", at, campus); return done + ["visit"]
        args = {"enquiry": lead, "scheduled_on": at + ":00"}
        if notes: args["notes"] = notes
        crm("POST", "/api/method/gems_crm.visits.book", args)
        done.append("visit booked " + at)
        e = crm("GET", f"/api/resource/CRM%20Lead/{q}")["data"]
        if e.get("status") != "Visit Scheduled":
            crm("PUT", f"/api/resource/CRM%20Lead/{q}", {"status": "Visit Scheduled"})
        if e.get("desk") == "Central":
            r = crm("POST", "/api/method/gems_crm.desks.hand_over", {"doctype": "CRM Lead", "name": lead, "campus": campus}).get("message") or {}
            log("handed over", lead, "->", (r.get("counsellor") or "?"))
        e = crm("GET", f"/api/resource/CRM%20Lead/{q}")["data"]
        # a school counsellor's own lead stays hers after she books the visit (Jay, 23 Dec); a central lead goes to the school
        if a.get("school") and e.get("lead_owner") != a["email"] and campus == a.get("campus"):
            crm("PUT", f"/api/resource/CRM%20Lead/{q}", {"lead_owner": a["email"]})
            log("kept owner", lead, a["email"], "was", e.get("lead_owner"))
            e = crm("GET", f"/api/resource/CRM%20Lead/{q}")["data"]
        done.append(f"school {e.get('desk')} owner {str(e.get('lead_owner') or '').split('@')[0]}")
        return done
    if want == d.get("status"): return done
    upd = {"status": want}
    if want == "Lost":
        reason = f.get("lost_reason") or ""
        names = {r["name"] for r in crm_list("CRM Lost Reason", ["name"], [])}
        if reason not in names: sys.exit("Lost needs a lost reason from the CRM list")
        upd["lost_reason"] = reason
    if DRY: log("DRY would set", upd)
    else: crm("PUT", f"/api/resource/CRM%20Lead/{q}", upd)
    return done + ["status " + want]


# ---------------------------------------------------------------- commands (run names of dialler-cmd.yml)
def read_commands(pages=1):
    out = []
    for p in range(1, pages + 1):
        runs = gh("GET", f"/actions/workflows/dialler-cmd.yml/runs?per_page=100&page={p}").get("workflow_runs", [])
        for r in runs:
            parts = (r.get("display_title") or "").split("|")
            if len(parts) < 6 or parts[0] != "dialler": continue
            out.append({"id": r["id"], "at": r["created_at"], "agent": parts[1], "cmd": parts[2], "arg": parts[3], "req": parts[4], "by": parts[5]})
        if len(runs) < 100: break
    return sorted(out, key=lambda x: x["id"])


def start_engine():
    gh("POST", "/actions/workflows/dialler.yml/dispatches", {"ref": "main"})


# ---------------------------------------------------------------- status branch
def publish(st):
    if DRY or not GH:
        open(os.path.join(tempfile.gettempdir(), "dialler-status.json"), "w").write(json.dumps(st, indent=1)); return
    d = tempfile.mkdtemp()
    json.dump(st, open(os.path.join(d, "status.json"), "w"), indent=1)
    url = f"https://x-access-token:{GH}@github.com/{REPO}.git"
    subprocess.run(["git", "init", "-q", "-b", "dialler-status"], cwd=d, check=True)
    subprocess.run(["git", "add", "status.json"], cwd=d, check=True)
    subprocess.run(["git", "-c", "user.name=GEMS Auto dialler", "-c", "user.email=gemseducationindia@users.noreply.github.com",
                    "commit", "-q", "-m", "Dialler status"], cwd=d, check=True)
    for i in range(3):
        if subprocess.run(["git", "push", "-q", "-f", url, "dialler-status"], cwd=d).returncode == 0: return
        time.sleep(2 ** i)
    log("status push failed")


# ---------------------------------------------------------------- engine
def in_window(t=None):
    t = t or now()
    if t.weekday() not in D["days"]: return False
    hm = t.strftime("%H:%M")
    return D["start"] <= hm < D["end"]


class Agent:
    def __init__(self, a):
        self.a = a; self.on = False; self.list = first_list(a); self.since = None; self.by = ""
        self.paused = None          # engine pause reason ("missed")
        self.cur = None             # live call {sid, lead, phone, started}
        self.wait = None            # waiting for outcome {sid, lead, until}
        self.missed = 0; self.state = "off"; self.last_req = ""
        self.today = {"date": now().date().isoformat(), "dialled": 0, "answered": 0, "talk": 0, "missed": 0}
        self.recent = []            # last few calls for the page: {at, lead, result, talk, outcome}
        self.card = None            # encrypted lead card of the last dialled lead {lead, sid, at, k, c}
        self.logged = set()         # call sids already logged from the page

    def count(self, k, n=1):
        if self.today["date"] != now().date().isoformat(): self.today = {"date": now().date().isoformat(), "dialled": 0, "answered": 0, "talk": 0, "missed": 0}
        self.today[k] += n


def run():
    staff.need()
    t0 = time.time()
    me = int(os.environ.get("GITHUB_RUN_ID", "0") or 0)
    try: enrich_agents()
    except Exception as e: log("school counsellor setup", str(e)[:150])
    A = {a["id"]: Agent(a) for a in AGENTS}
    engine_calls = {}               # number -> [(time, connected)] made by this run, so limits hold before the CRM catches up
    dialling = set()                # numbers on a live call (a duplicate owned by two counsellors is not called twice)
    lists, lists_at = None, 0
    seen_cmd = 0
    pushed, last_push = None, 0
    idle_since = time.time()
    rebuild = [False]               # a Start asks for a fresh list straight away
    cmd_at = 0
    errors = []
    keys, keys_at = {}, 0
    try: logkey = log_pub()
    except Exception as e: logkey = None; log("log key", e)

    def load_keys():   # who may open what; a failure keeps the last good keys and tries again in a minute
        nonlocal keys, keys_at
        try: keys = recipients(); keys_at = time.time()
        except Exception as e: log("logins", str(e)[:120]); keys_at = time.time() - 4 * 60
    load_keys()

    def apply(c):
        a = staff.find(c["agent"]); ag = a and A.get(a["id"])
        if not ag: return
        if c["cmd"] == "start":
            ag.on = True; ag.list = c["arg"] if c["arg"] in (SCHOOL_VIEWS if ag.a.get("school") else LISTS) else first_list(ag.a); ag.since = c["at"]; ag.by = staff.label(c["by"], keys.get("logins", {})); ag.paused = None; ag.missed = 0
            rebuild[0] = True
        elif c["cmd"] == "stop":
            ag.on = False; ag.since = c["at"]; ag.by = staff.label(c["by"], keys.get("logins", {}))
        elif c["cmd"] == "outcome":
            sid, _, rest = c["arg"].partition(":")
            oc, _, it = rest.partition(":")
            if oc in OUTCOMES:
                try: crm_outcome(sid, OUTCOMES[oc], INTENTS.get(it))
                except Exception as e: errors.insert(0, f"{now():%H:%M} outcome for {ag.a['name']}: {str(e)[:120]}")
                for r in ag.recent:
                    if r.get("sid") == sid: r["outcome"] = OUTCOMES[oc]
            if ag.wait and ag.wait["sid"] == sid: ag.wait = None
        elif c["cmd"] == "log":     # saved from the page; the "log" job writes the CRM, the engine only moves on
            sid, _, rest = c["arg"].partition(":")
            oc = rest.partition(":")[0]
            ag.logged.add(sid)
            for r in ag.recent:
                if r.get("sid") == sid and oc in OUTCOMES: r["outcome"] = OUTCOMES[oc]
            if ag.wait and ag.wait["sid"] == sid: ag.wait = None
            if ag.card and ag.card.get("sid") == sid: ag.card["logged"] = True
        ag.last_req = c["req"]

    # who is on: the latest start/stop per counsellor
    try:
        for c in read_commands(pages=5):
            if c["cmd"] in ("start", "stop"): apply(c)
            seen_cmd = max(seen_cmd, c["id"])
    except Exception as e:
        log("couldn't read commands", e); errors.insert(0, f"{now():%H:%M} commands: {str(e)[:120]}")
    for ag in A.values(): ag.wait = None
    log("on:", [ag.a["name"] for ag in A.values() if ag.on])

    while True:
        t = now()
        # commands (every 8 s: the Actions API allows 1,000 calls an hour for this run)
        if time.time() - cmd_at >= 8:
          cmd_at = time.time()
          try:
            for c in read_commands():
                if c["id"] > seen_cmd: log("command", c["agent"], c["cmd"], c["arg"]); apply(c); seen_cmd = c["id"]
          except Exception as e: log("commands", str(e)[:120])
        anyone = any(ag.on for ag in A.values())
        # lists: at start, every 20 minutes, and after a switch-on
        if lists is None or rebuild[0] or time.time() - lists_at > 20 * 60:
            if rebuild[0]: keys_at = 0   # someone pressed Start: her login may be new
            rebuild[0] = False
            try: lists = build_lists(engine_calls); lists_at = time.time()
            except Exception as e: log("lists", e); errors.insert(0, f"{t:%H:%M} lists: {str(e)[:150]}")
        if time.time() - keys_at > 5 * 60: load_keys()
        recent = []
        if anyone and in_window(t):
            try: recent = exo_recent()
            except Exception as e: log("exotel", str(e)[:120]); errors.insert(0, f"{t:%H:%M} Exotel: {str(e)[:120]}")
        for ag in A.values():
            a = ag.a
            # a live call: follow it to the end
            if ag.cur:
                try: c = exo_call(ag.cur["sid"])
                except Exception as e: log("call status", e); continue
                if c.get("Status") in ("completed", "failed", "busy", "no-answer", "canceled"):
                    det = c.get("Details") or {}
                    talk = int(det.get("ConversationDuration") or 0)
                    leg1 = det.get("Leg1Status")
                    n = last10(ag.cur["phone"]); dialling.discard(n)
                    agent_up = leg1 == "completed" or talk > 0 or det.get("Leg2Status") not in (None, "", "null")
                    if not agent_up:
                        ag.missed += 1; ag.count("missed")
                        ag.recent.insert(0, {"at": t.isoformat(timespec="seconds"), "lead": ag.cur["lead"], "result": "you_missed"})
                        if ag.missed >= D["missed_agent_pause"]: ag.paused = "missed"; log(a["name"], "paused: missed", ag.missed)
                    else:
                        ag.missed = 0; ag.count("dialled")
                        engine_calls.setdefault(n, []).append((t, talk > 0))
                        crm_log_call(a, ag.cur, c)
                        res = "answered" if talk > 0 else "no_answer"
                        if talk > 0 and ag.cur["sid"] not in ag.logged:
                            ag.wait = {"sid": ag.cur["sid"], "lead": ag.cur["lead"], "until": (t + timedelta(seconds=D["outcome_wait_secs"])).isoformat(timespec="seconds")}
                        if talk > 0:
                            ag.count("answered"); ag.count("talk", talk)
                        ag.recent.insert(0, {"at": t.isoformat(timespec="seconds"), "lead": ag.cur["lead"], "sid": ag.cur["sid"], "result": res, "talk": talk,
                                             "outcome": None if talk > 0 else "Did not pick up"})
                        if talk == 0 and ag.card and ag.card.get("sid") == ag.cur["sid"]: ag.card["answered"] = False
                    del ag.recent[12:]
                    for e in (lists or {}).get(a["email"], {}).get(ag.list, []):
                        if e["phone"] == ag.cur["phone"]: e["state"], e["last"] = number_state([], engine_calls.get(n, []))[0], t.isoformat()
                    ag.cur = None
                else:
                    ag.state = "calling"; continue
            if not ag.on: ag.state = "off"; continue
            if not (a.get("phone") and a.get("caller_id") and a.get("exotel_user")): ag.state = "not_set_up"; continue
            if ag.paused: ag.state = "paused_missed"; continue
            if not in_window(t): ag.state = "outside_hours"; continue
            if ag.wait and t.isoformat() < ag.wait["until"]: ag.state = "outcome"; continue
            ag.wait = None
            busy, why = agent_busy(a, recent)
            if busy: ag.state = why; continue
            # next number
            q = (lists or {}).get(a["email"], {}).get(ag.list, [])
            nxt = None
            for e in q:
                if e["state"] != "ready" or last10(e["phone"]) in dialling: continue
                st, _ = number_state([], engine_calls.get(last10(e["phone"]), []))
                if st != "ready": e["state"] = st; continue
                nxt = e; break
            if not nxt: ag.state = "list_done"; continue
            try:
                sid = exo_dial(a, nxt["phone"], nxt["lead"])
                ag.cur = {"sid": sid, "lead": nxt["lead"], "phone": nxt["phone"], "started": t.isoformat(timespec="seconds")}
                nxt["state"] = "calling"; dialling.add(last10(nxt["phone"])); ag.state = "calling"
                log(a["name"], "dialling", nxt["lead"])
                ag.card = None
                if keys:
                    try: ag.card = dict(seal(lead_card(nxt["lead"]), {**keys["admins"], **keys["managers"], **keys["own"][a["id"]]}), lead=nxt["lead"], sid=sid, at=t.isoformat(timespec="seconds"))
                    except Exception as e: log("card", str(e)[:150])
            except Exception as e:
                nxt["state"] = "failed"; errors.insert(0, f"{t:%H:%M} dial for {a['name']}: {str(e)[:150]}"); log("dial failed", e)
        # publish
        st = {"updated": t.isoformat(timespec="seconds"), "run": me, "window": f"{D['start']}-{D['end']}", "in_window": in_window(t), "dry": DRY,
              "errors": errors[:8], "logkey": logkey, "agents": []}
        for ag in A.values():
            L = (lists or {}).get(ag.a["email"], {})
            q = L.get(ag.list, [])
            st["agents"].append({"id": ag.a["id"], "name": ag.a["name"], "email": ag.a["email"], "school": ag.a.get("school") or "Central desk", "campus": ag.a.get("campus") or "", "on": ag.on, "list": ag.list, "state": ag.state, "since": ag.since, "by": ag.by,
                                 "req": ag.last_req, "lead": ag.cur["lead"] if ag.cur else None, "sid": ag.cur["sid"] if ag.cur else None, "card": ag.card, "wait": ag.wait, "today": ag.today, "recent": ag.recent[:8],
                                 "counts": L.get("counts", {}), "next": [e["lead"] for e in q if e["state"] == "ready"][:5]})
        body = json.dumps({k: v for k, v in st.items() if k != "updated"}, sort_keys=True, default=str)
        if body != pushed or time.time() - last_push > 60:
            try:
                if keys: publish(sealed(st, keys)); pushed, last_push = body, time.time()
            except Exception as e: log("publish", e)
        # stop: nobody on for 10 minutes, after the window, or near the 6-hour job limit (hand over to a fresh run)
        busy_any = any(ag.cur for ag in A.values())
        # stay up all working day (8 am to 7 pm, Mon to Sat) so the lists on the page keep refreshing every 20 minutes;
        # outside those hours the engine runs only while someone is on (Start wakes it at any hour)
        workday = t.weekday() in range(6) and "08:00" <= t.strftime("%H:%M") < "19:00"
        if anyone or busy_any or workday: idle_since = time.time()
        if not busy_any:
            if time.time() - idle_since > 10 * 60 or (not anyone and not in_window(t) and t.strftime("%H:%M") >= D["end"]):
                log("stopping: " + ("calling hours over" if anyone else "nobody on")); break
            if time.time() - t0 > MAX_RUN:
                log("handing over to a fresh run")
                if GH and not DRY: start_engine()
                break
        time.sleep(4)
    for ag in A.values(): ag.state = "off" if not ag.on else "engine_stopped"
    st["agents"] = [dict(x, state=A[x["id"]].state, lead=None) for x in st["agents"]]
    st["updated"] = now().isoformat(timespec="seconds"); st["stopped"] = True
    try:
        if keys: publish(sealed(st, keys))
    except Exception as e: log("publish", e)


def kick():
    # always ask for an engine: if one is running, this queues one more that starts when it stops (the concurrency group keeps
    # at most one waiting), so a Start pressed just as the engine goes idle is never lost
    if os.environ.get("DIALLER_CMD") == "start": start_engine(); print("engine requested")


def show_lists():
    staff.need(); enrich_agents()
    L = build_lists()
    for a in AGENTS:
        c = L[a["email"]]["counts"]
        print(a["name"] if not os.environ.get("GITHUB_ACTIONS") else a["id"], json.dumps(c))
        for kind in (tuple(SCHOOL_VIEWS) if a.get("school") else LISTS):
            print("  first", kind, [e["lead"] for e in L[a["email"]][kind] if e["state"] == "ready"][:5])


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "lists": show_lists()
    elif cmd == "run": run()
    elif cmd == "kick": kick()
    elif cmd == "save": save()
    elif cmd == "usage": usage()
    else: sys.exit(__doc__)
