"""User Insights for the Central Team Manager: how each counsellor works (central desk, and each school's counsellors as in the
auto dialler, team.json school_agents), from the live CRM and the call audit. people[i].g = "Central desk" or the school.

    python insights.py insights.json [--audit ../gems-call-audit-data]

Writes one JSON for the page's User Insights tab (publish_insights.py encrypts it for the admin and manager logins).

What it measures, per counsellor per day (IST; CRM datetimes are stored in IST):
- Working day: first and last thing they did in the system (a call, a note, a task, a lead or deal change, a visit), time on
  the system (activity with gaps of up to 10 minutes joined together; a call counts from its start to its end) and the
  longest break inside the day.
- Calling: Exotel call logs only (as on the dashboard): dials, connects (Completed with talk > 0), talk time, distinct numbers,
  missed incoming calls and whether the number was called back within an hour.
- Real bookings: each GEMS Visit a counsellor created is checked against the calls to that parent's number in the 30 days
  before it (any counsellor, plus 5 minutes after, as the visit is often logged during the call). The longest connected call
  decides it: 2 min+ = after a proper conversation, under 2 min = after a brief call, none = no conversation at all. A visit
  entered for a date already past (a walk-in logged afterwards) is kept apart. Show-up = the visit's status once its date passed.
- Speed to lead: for each new enquiry (not bulk imported) owned by or assigned to them, minutes from its arrival to the first
  outgoing dial to that number, counting only working hours (9:00 to 19:00, Monday to Saturday).
- Hygiene (now): their open leads without intent after a connected call, still "New" after a connected call, never dialled,
  no next step (Contacted, no open task, no upcoming visit, no call in 7 days), visits still "Scheduled" after their date,
  overdue tasks; and per day, how many connected calls (1 min+) got a note, task or lead update the same day.
- Call audit: every scored call (gems-call-audit-data scores, nightly) with score, criteria, red flags, summary and coaching.
- Funnel: enquiries that arrived in the period, by owner: dialled, connected, Hot/Warm, visit booked, visit done, applied, enrolled.

Env: CRM_TOKEN ("key:secret"), or FRAPPE_API_KEY + FRAPPE_API_SECRET.
"""
import bisect, glob, json, os, sys, time, urllib.parse, urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone

HOST = "https://gemseducation.m.frappe.cloud"
TOKEN = (os.environ.get("CRM_TOKEN") or f"{os.environ.get('FRAPPE_API_KEY')}:{os.environ.get('FRAPPE_API_SECRET')}").strip()
IST = timezone(timedelta(hours=5, minutes=30))
SINCE = "2026-10-01"          # the central desk's numbers are clean from October (Exotel sync, call audit)
GAP = 10 * 60                 # activity closer than 10 minutes counts as one stretch of work
PROPER, BRIEF = 120, 1        # booking classes by the longest connected call before the visit (seconds)
HOT = {"Hot", "Warm"}
CENTRAL = "Central desk"


def get(doctype, fields, filters=None):
    out, start = [], 0
    while True:
        q = {"fields": json.dumps(fields), "limit_start": start, "limit_page_length": 5000, "order_by": "name asc"}
        if filters: q["filters"] = json.dumps(filters)
        url = f"{HOST}/api/resource/{urllib.parse.quote(doctype)}?{urllib.parse.urlencode(q)}"
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"Authorization": TOKEN if TOKEN.startswith("token ") else f"token {TOKEN}"})
                with urllib.request.urlopen(req, timeout=180) as r: page = json.load(r)["data"]
                break
            except Exception:
                if attempt == 3: raise
                time.sleep(5 * (attempt + 1))
        out += page
        if len(page) < 5000: return out
        start += 5000


def ts(s):
    """CRM datetime string (IST) -> epoch seconds."""
    if not s: return None
    s = str(s)[:19]
    return datetime.strptime(s, "%Y-%m-%d %H:%M:%S" if len(s) > 10 else "%Y-%m-%d").replace(tzinfo=IST).timestamp()


dstr = lambda t: datetime.fromtimestamp(t, IST).strftime("%Y-%m-%d")
mins = lambda t: (lambda d: d.hour * 60 + d.minute)(datetime.fromtimestamp(t, IST))
last10 = lambda n: "".join(ch for ch in (n or "") if ch.isdigit())[-10:]


def work_seconds(a, b):
    """Seconds between a and b inside working hours (9:00-19:00 IST, Mon-Sat)."""
    if b <= a: return 0
    total, t = 0, a
    while t < b:
        d = datetime.fromtimestamp(t, IST)
        day0 = d.replace(hour=0, minute=0, second=0, microsecond=0)
        if d.weekday() < 6:
            ws, we = day0.replace(hour=9).timestamp(), day0.replace(hour=19).timestamp()
            total += max(0, min(b, we) - max(t, ws))
        t = (day0 + timedelta(days=1)).timestamp()
    return total


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "insights.json"
    audit_dir = sys.argv[sys.argv.index("--audit") + 1] if "--audit" in sys.argv else None
    now = datetime.now(IST); NOW = now.timestamp(); TODAY = now.strftime("%Y-%m-%d")

    # ---- who: central counsellors (role GEMS Central Counsellor, not System Managers), as on the dashboard ----
    roles, full = defaultdict(set), {}
    for u in get("User", ["name", "full_name", "enabled", "roles.role"]):
        if u["enabled"]: roles[u["name"]].add(u.get("role")); full[u["name"]] = u["full_name"] or u["name"]
    # central counsellors who have left (logins disabled 18 Dec 2026, Jay): keep their past numbers
    for u, n in {"minakshi.sharma@gemsedu.in": "Minakshi Sharma", "ritu.sharma@gemsedu.in": "Ritu Sharma"}.items():
        roles[u].add("GEMS Central Counsellor"); full.setdefault(u, n)
    central = sorted(u for u, r in roles.items() if "GEMS Central Counsellor" in r and "System Manager" not in r)
    # school counsellors (Jay 28 Dec): the same people as in the auto dialler (team.json school_agents), grouped by school
    team = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "team.json")))
    school = {}
    for a in team.get("school_agents", []):
        if a["email"] in full and a["email"] not in central: school.setdefault(a["email"], a["school"])
    agents = central + list(school)
    aidx = {u: i for i, u in enumerate(agents)}
    people = [{"n": full[u].split(" ")[0], "full": full[u], "g": school.get(u, CENTRAL)} for u in agents]
    is_central = lambda u: u in central

    # ---- leads ----
    has_test = lambda *xs: "test" in " ".join(x for x in xs if x).lower()
    leads = {l["name"]: l for l in get("CRM Lead", ["name", "lead_name", "first_name", "last_name", "status", "lead_owner", "_assign",
                                                     "intent", "creation", "mobile_digits", "source", "_user_tags", "is_duplicate",
                                                     "converted", "visit_done_on", "territory"])
             if not l["is_duplicate"] and not has_test(l["lead_name"], l["first_name"], l["last_name"])}
    is_bulk = lambda l: l["source"] == "Physical form" or "bulk import" in [t.strip().lower() for t in (l["_user_tags"] or "").split(",")]
    def owners(l):
        s = {l["lead_owner"]} if l["lead_owner"] else set()
        try: s |= set(json.loads(l["_assign"] or "[]"))
        except Exception: pass
        return {u for u in s if u in aidx}
    lead_of_num = {}
    for l in sorted(leads.values(), key=lambda l: l["creation"]):
        if l["mobile_digits"]: lead_of_num[l["mobile_digits"][-10:]] = l["name"]

    # ---- calls (Exotel logs, everyone: bookings and speed-to-lead look at any counsellor's calls to the number) ----
    calls = []
    for c in get("CRM Call Log", ["name", "type", "caller", "receiver", "from", "to", "status", "duration", "start_time", "end_time",
                                  "creation", "reference_docname"], [["telephony_medium", "=", "Exotel"], ["creation", ">=", SINCE]]):
        out = c["type"] == "Outgoing"
        st = ts(c["start_time"] or c["creation"])
        dur = int(c["duration"] or 0)
        calls.append({"id": c["name"], "who": c["caller"] if out else c["receiver"], "num": last10(c["to"] if out else (c["from"] or c["caller"])),
                      "out": out, "t": st, "end": max(ts(c["end_time"]) or st, st + dur), "dur": dur,
                      "conn": c["status"] == "Completed" and dur > 0, "lead": c["reference_docname"]})
    calls.sort(key=lambda c: c["t"])
    by_num = defaultdict(list)
    for c in calls:
        if c["num"]: by_num[c["num"]].append(c)

    # ---- other activity by the counsellors ----
    A = list(agents)
    notes = get("FCRM Note", ["owner", "creation", "reference_docname"], [["owner", "in", A], ["creation", ">=", SINCE]])
    tasks_all = get("CRM Task", ["name", "owner", "creation", "status", "due_date", "assigned_to", "reference_docname", "title"])
    versions = get("Version", ["owner", "creation", "docname", "ref_doctype", "data"],
                   [["owner", "in", A], ["creation", ">=", SINCE], ["ref_doctype", "in", ["CRM Lead", "CRM Deal"]]])
    visits = get("GEMS Visit", ["name", "owner", "creation", "enquiry", "scheduled_on", "status", "attended_on", "campus"])
    deals = get("CRM Deal", ["name", "lead", "status", "creation"])
    deal_of = {}
    for d in deals:
        if d["lead"]: deal_of[d["lead"]] = d["status"]

    # events per (agent, day): list of (start, end)
    # The working day is what they start themselves: outgoing dials and CRM actions. Incoming calls ring on their phone even
    # at home (7:30 am, 9 pm), so an answered incoming call adds to time on the system only inside that window, and the ones
    # outside it are counted on their own ("answered outside").
    ev, inc_ev = defaultdict(list), defaultdict(list)
    def add(u, t0, t1=None):
        if u in aidx and t0: ev[(aidx[u], dstr(t0))].append((t0, max(t1 or t0, t0)))
    for c in calls:
        if c["out"]: add(c["who"], c["t"], c["end"])
        elif c["conn"] and c["who"] in aidx: inc_ev[(aidx[c["who"]], dstr(c["t"]))].append((c["t"], c["end"]))
    for n in notes: add(n["owner"], ts(n["creation"]))
    for t in tasks_all: add(t["owner"], ts(t["creation"]))
    for v in visits: add(v["owner"], ts(v["creation"]))
    status_ch, touched = defaultdict(int), defaultdict(set)   # (agent, day) / (agent, day) -> leads
    for v in versions:
        t = ts(v["creation"]); add(v["owner"], t)
        try: ch = json.loads(v["data"] or "{}").get("changed") or []
        except Exception: ch = []
        f = {x[0] for x in ch if isinstance(x, list) and x}
        # SLA bookkeeping fields change on their own when a call lands: not a counsellor update
        if not f - {"sla_status", "communication_status", "first_response_time", "first_responded_on", "last_response_time",
                    "last_responded_on", "modified", "visit_attempts"}: continue
        k = (aidx[v["owner"]], dstr(t))
        if "status" in f: status_ch[k] += 1
        if v["ref_doctype"] == "CRM Lead": touched[k].add(v["docname"])
    for n in notes:
        if n["reference_docname"]: touched[(aidx[n["owner"]], dstr(ts(n["creation"])))].add(n["reference_docname"])
    for t in tasks_all:
        if t["owner"] in aidx and t["reference_docname"]: touched[(aidx[t["owner"]], dstr(ts(t["creation"])))].add(t["reference_docname"])

    # ---- per agent per day ----
    rows = {}
    def row(i, d):
        k = (i, d)
        if k not in rows:
            rows[k] = {"d": d, "a": i, "start": None, "end": None, "active": 0, "brk": 0, "hours": [0] * 24,
                       "dials": 0, "out": 0, "inc": 0, "conn": 0, "talk": 0, "nums": set(), "miss": 0, "missCb": 0,
                       "long": 0, "logged": 0, "notes": 0, "tasks": 0, "status": 0, "outside": 0, "sess": []}
        return rows[k]
    for (i, d), iv in ev.items():
        iv.sort()
        r = row(i, d)
        first, last = iv[0][0], max(e for _, e in iv)
        r["start"], r["end"] = mins(first), mins(last)
        inside = [x for x in inc_ev.get((i, d), []) if first <= x[0] <= last]
        r["outside"] = len(inc_ev.get((i, d), [])) - len(inside)
        iv = sorted(iv + inside)
        sess = [[iv[0][0], iv[0][1]]]
        for s, e in iv[1:]:
            if s - sess[-1][1] <= GAP: sess[-1][1] = max(sess[-1][1], e)
            else: sess.append([s, e])
        r["active"] = round(sum(e - s for s, e in sess) / 60)
        r["brk"] = round(max((b[0] - a[1] for a, b in zip(sess, sess[1:])), default=0) / 60)
        r["sess"] = [[mins(s), max(mins(s) + 1, mins(e))] for s, e in sess]   # the day's stretches of work, minutes from midnight
    for c in calls:
        if c["who"] not in aidx: continue
        i, d = aidx[c["who"]], dstr(c["t"])
        r = row(i, d)
        r["dials"] += 1; r["talk"] += c["dur"]
        if c["num"]: r["nums"].add(c["num"])
        if c["out"]: r["out"] += 1; r["hours"][datetime.fromtimestamp(c["t"], IST).hour] += 1
        else: r["inc"] += 1
        if c["conn"]: r["conn"] += 1
        if not c["out"] and not c["conn"] and c["num"]:
            r["miss"] += 1
            later = [x for x in by_num[c["num"]] if x["out"] and c["t"] < x["t"] <= c["t"] + 3600]
            if later or any(x for x in by_num[c["num"]] if not x["out"] and x["conn"] and c["t"] < x["t"] <= c["t"] + 3600): r["missCb"] += 1
        # hygiene: a real conversation (1 min+) should leave a trace on the lead the same day
        if c["conn"] and c["dur"] >= 60:
            ld = c["lead"] if c["lead"] in leads else lead_of_num.get(c["num"])
            if ld:
                r["long"] += 1
                if ld in touched.get((i, d), ()): r["logged"] += 1
    for n in notes:
        row(aidx[n["owner"]], dstr(ts(n["creation"])))["notes"] += 1
    for t in tasks_all:
        if t["owner"] in aidx and t["creation"] >= SINCE: row(aidx[t["owner"]], dstr(ts(t["creation"])))["tasks"] += 1
    for k, n in status_ch.items(): row(*k)["status"] += n

    # ---- call audit ----
    audits = []
    if audit_dir:
        sys.path.insert(0, audit_dir)
        try: from metrics import labels_for, compute
        except Exception: labels_for = compute = None
        cj = {c["name"]: c for c in json.load(open(os.path.join(audit_dir, "calls.json")))}
        for f in glob.glob(os.path.join(audit_dir, "scores", "v1", "*.json")):
            s = json.load(open(f)); c = cj.get(s.get("call"))
            if not c or c.get("agent") not in aidx or (c.get("start_time") or "") < SINCE: continue
            m = None
            if labels_for:
                try:
                    tr = json.load(open(os.path.join(audit_dir, "transcripts", s["call"] + ".json")))
                    lab, src = labels_for(tr, s)
                    m = compute(tr, lab, src) if lab else None
                except Exception: m = None
            rn = s.get("ratings_num") or {}
            audits.append({"id": s["call"], "a": aidx[c["agent"]], "d": c["start_time"][:10], "t": c["start_time"][11:16],
                           "dur": c.get("duration") or 0, "lead": c.get("lead"), "score": s.get("score"), "out": s.get("outcome"),
                           "intent": s.get("intent"), "r": {k: v for k, v in rn.items() if v is not None},
                           "flags": [f.get("type") for f in s.get("red_flags") or []],
                           "fl": [f.get("detail") for f in s.get("red_flags") or []][:3],
                           "sum": s.get("summary"), "tip": s.get("coaching"),
                           "tp": (m or {}).get("counsellor_talk_pct"), "mono": (m or {}).get("longest_monologue_sec"),
                           "oq": (m or {}).get("open_questions")})
        audits.sort(key=lambda a: (a["d"], a["t"]))

    # ---- bookings: was there a real conversation before the visit? ----
    audit_by_lead = defaultdict(list)
    for a in audits:
        if a["lead"]: audit_by_lead[a["lead"]].append(a)
    first_visit_t = {}
    for v in sorted(visits, key=lambda v: v["creation"]):
        first_visit_t.setdefault(v["enquiry"], ts(v["creation"]))
    bookings = []
    for v in visits:
        if v["owner"] not in aidx or v["creation"] < SINCE or v["enquiry"] not in leads: continue
        l = leads[v["enquiry"]]; t = ts(v["creation"]); sch = ts(v["scheduled_on"]) or t
        num = (l["mobile_digits"] or "")[-10:]
        prior = [c for c in by_num.get(num, []) if t - 30 * 86400 <= c["t"] <= t + 300]
        longest = max((c["dur"] for c in prior if c["conn"]), default=0)
        mine = max((c["dur"] for c in prior if c["conn"] and c["who"] == v["owner"]), default=0)
        walkin = sch < t - 3600   # entered for a date already past: a walk-in logged afterwards
        cls = "w" if walkin else "p" if longest >= PROPER else "b" if longest >= BRIEF else "n"
        aud = [a for a in audit_by_lead.get(l["name"], []) if a["d"] <= dstr(t + 300)]
        aud = aud[-1] if aud else None
        bookings.append({"a": aidx[v["owner"]], "d": dstr(t), "lead": l["name"], "nm": l["lead_name"] or l["first_name"] or "",
                         "cls": cls, "long": longest, "mine": mine, "calls": len(prior), "on": (v["scheduled_on"] or "")[:10],
                         "st": v["status"], "due": sch < NOW, "re": first_visit_t.get(v["enquiry"], t) < t - 60,
                         "aud": [aud["score"], aud["out"]] if aud else None, "deal": deal_of.get(l["name"])})

    # ---- speed to lead + funnel: enquiries that arrived since SINCE, by owner ----
    funnel = []
    ld_calls = lambda l: by_num.get((l["mobile_digits"] or "")[-10:], [])
    booked_leads = {v["enquiry"] for v in visits}
    done_leads = {v["enquiry"] for v in visits if v["status"] == "Done"}
    for l in leads.values():
        if l["creation"] < SINCE or is_bulk(l): continue
        own = owners(l)
        if not own: continue
        t0 = ts(l["creation"]); cs = [c for c in ld_calls(l) if c["t"] >= t0 - 900]
        # first contact: our first dial, or a parent's call we answered (a lead made during an inbound call starts with it)
        first_out = next((c for c in cs if c["out"] or c["conn"]), None)
        # a lead the central desk worked first and then handed to the school (visit booked) is the central desk's enquiry,
        # not the school counsellor's: leave it out of her speed and funnel
        own = {u for u in own if is_central(u) or not (first_out and is_central(first_out["who"]))}
        if not own: continue
        conn = any(c["conn"] for c in cs)
        speed = round(work_seconds(t0, first_out["t"]) / 60) if first_out else None
        # still waiting: count the working minutes so far, so a lead nobody called shows up as slow, not missing
        wait = None if first_out else round(work_seconds(t0, NOW) / 60)
        flags = (1 if first_out else 0) | (2 if conn else 0) | (4 if l["intent"] in HOT else 0) \
              | (8 if (l["name"] in booked_leads or l["visit_done_on"] or l["converted"]) else 0) \
              | (16 if (l["name"] in done_leads or l["visit_done_on"]) else 0) | (32 if l["name"] in deal_of else 0) \
              | (64 if deal_of.get(l["name"]) == "Enrolled" else 0)
        for u in own:
            funnel.append([dstr(t0), aidx[u], flags, speed, wait])

    # ---- hygiene now: each counsellor's open leads ----
    open_task = defaultdict(list)
    for t in tasks_all:
        if t["status"] in ("Todo", "Backlog", "In Progress") and t["reference_docname"]: open_task[t["reference_docname"]].append(t)
    future_visit = {v["enquiry"] for v in visits if v["status"] == "Scheduled" and (ts(v["scheduled_on"]) or 0) >= NOW - 86400}
    hyg = [{"open": 0, "noIntent": [], "stillNew": [], "never": [], "noNext": [], "staleVisit": [], "overdue": []} for _ in agents]
    lead_row = lambda l, extra=None: [l["name"], l["lead_name"] or l["first_name"] or "", (l["creation"] or "")[:10]] + ([extra] if extra is not None else [])
    for l in leads.values():
        if l["status"] in ("Lost", "Junk") or l["converted"] or is_bulk(l): continue
        own = owners(l)
        if not own: continue
        cs = ld_calls(l)
        conn = [c for c in cs if c["conn"]]
        last = max((c["t"] for c in cs), default=None)
        for u in own:
            h = hyg[aidx[u]]; h["open"] += 1
            if conn and not l["intent"]: h["noIntent"].append(lead_row(l, dstr(conn[-1]["t"])))
            if conn and l["status"] == "New": h["stillNew"].append(lead_row(l, dstr(conn[-1]["t"])))
            if not cs and l["status"] == "New": h["never"].append(lead_row(l))
            if (l["status"] == "Contacted" and not open_task.get(l["name"]) and l["name"] not in future_visit
                    and (not last or last < NOW - 7 * 86400)):
                h["noNext"].append(lead_row(l, dstr(last) if last else ""))
    for v in visits:
        if v["owner"] in aidx and v["status"] == "Scheduled" and (ts(v["scheduled_on"]) or NOW) < NOW - 86400 and v["enquiry"] in leads:
            l = leads[v["enquiry"]]
            if l["status"] in ("Lost", "Junk"): continue
            hyg[aidx[v["owner"]]]["staleVisit"].append(lead_row(l, (v["scheduled_on"] or "")[:10]))
    for t in tasks_all:
        who = t["assigned_to"] if t["assigned_to"] in aidx else t["owner"]
        if who in aidx and t["status"] in ("Todo", "Backlog", "In Progress") and t["due_date"] and ts(t["due_date"]) < NOW - 86400 \
                and t["reference_docname"] in leads:
            l = leads[t["reference_docname"]]
            hyg[aidx[who]]["overdue"].append(lead_row(l, (t["due_date"] or "")[:10]))
    for h in hyg:
        for k, v in h.items():
            if isinstance(v, list): v.sort(key=lambda r: r[2], reverse=True)

    days = []
    for (i, d), r in sorted(rows.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        if d < SINCE: continue
        r["nums"] = sorted(r["nums"]); days.append(r)
    # distinct numbers need ids, not the numbers themselves
    nid = {}
    for r in days: r["nums"] = [nid.setdefault(n, len(nid)) for n in r["nums"]]

    out = {"generated": now.strftime("%Y-%m-%dT%H:%M"), "today": TODAY, "since": SINCE, "people": people, "days": days,
           "audits": audits, "bookings": bookings, "funnel": funnel, "hyg": hyg,
           "audit_upto": max((a["d"] for a in audits), default=None)}
    json.dump(out, open(out_path, "w"), separators=(",", ":"), default=list)
    print(f"{len(agents)} counsellors, {len(days)} days, {len(calls)} calls, {len(audits)} audited, {len(bookings)} bookings, "
          f"{len(funnel)} enquiries")


if __name__ == "__main__":
    main()
