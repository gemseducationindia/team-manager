"""Who is on the team, without naming anyone in this public repo.

The people (names, emails, phones, Exotel ids) are in the TEAM_JSON secret (Settings → Secrets and variables → Actions). To run by
hand, set TEAM_JSON or keep an untracked staff.json next to this file (.gitignore keeps it out of the repo). Shape:

    {"agents": [{"name", "email", "exotel_user", "phone", "caller_id"}],            central desk
     "school_agents": [{"name", "email", "campus", "school"}],                      auto dialler only
     "past": {"<email>": "<full name>"}}                                            left, but kept in User Insights

In public (run names, status files, logs) a person is only their id: person_of(email), the same hash as "person" in the
dashboard's logins.json. What the pages show is sealed to the logins that may see it. Run logs are public too: print through scrub().
"""
import base64, hashlib, json, os, re, secrets, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LOGINS_URL = "https://raw.githubusercontent.com/gemseducationindia/gems-team-productivity/main/logins.json"
b64e = lambda b: base64.b64encode(b).decode()
person_of = lambda email: hashlib.sha256(("gems-productivity:person:" + email.split("@")[0].strip().lower()).encode()).hexdigest()[:16]


def _load():
    raw, p = os.environ.get("TEAM_JSON", "").strip(), os.path.join(HERE, "staff.json")
    if not raw and os.path.exists(p): raw = open(p, encoding="utf-8").read()
    if not raw: return {"agents": [], "school_agents": [], "past": {}}
    try:
        t = json.loads(raw)
        out = {"agents": list(t["agents"]), "school_agents": list(t.get("school_agents", [])), "past": dict(t.get("past", {}))}
        for a in out["agents"] + out["school_agents"]:
            a["name"], a["email"] = str(a["name"]), a["email"].strip().lower(); a["id"] = person_of(a["email"])
    except (ValueError, KeyError, TypeError, AttributeError): sys.exit("TEAM_JSON is not valid (see staff.py for its shape)")
    ids = [a["id"] for a in out["agents"] + out["school_agents"]]
    if len(set(ids)) != len(ids): sys.exit("TEAM_JSON: two people share the same name before the @")
    return out


TEAM = _load()
AGENTS = TEAM["agents"] + TEAM["school_agents"]   # central desk first, then school counsellors


def need():
    if not TEAM["agents"]: sys.exit("The TEAM_JSON secret is not set (see staff.py)")


def find(key):
    """An agent by id, or by email (typed by hand, or sent by a page opened before the emails were taken out of the run names)."""
    key = str(key or "").strip().lower()
    return next((a for a in AGENTS if key and key in (a["id"], a["email"])), None)


# ---- public logs
_NAMES = sorted({(n, a["id"]) for a in AGENTS for n in (a["email"], a["name"])} | {(n, person_of(e)) for e, f in TEAM["past"].items() for n in (e, f, f.split(" ")[0])},
                key=lambda x: -len(x[0]))


def scrub(x):
    """Text that is safe in a public run log: no staff names, emails, phone numbers or lead ids."""
    s = str(x).replace("%40", "@")
    for n, i in _NAMES: s = re.sub(r"(?<!\w)" + re.escape(n) + r"(?!\w)", "#" + i[:6], s, flags=re.I)
    s = re.sub(r"[\w.+-]+@[\w-]+(\.[\w-]+)+", "<email>", s)
    s = re.sub(r"CRM-LEAD-\d{4}-\d+", "<lead>", s)
    return re.sub(r"(?<![\w.])\+?\d{10,13}(?![\w.])", "<number>", s)


def _hook(kind, err, tb):
    import traceback
    sys.stderr.write(scrub("".join(traceback.format_exception(kind, err, tb))))


sys.excepthook = _hook


def stop(msg): sys.exit(scrub(msg))


# ---- sealing
def logins():
    L = json.loads(urllib.request.urlopen(LOGINS_URL + "?t=" + str(int(time.time())), timeout=30).read())
    return {u[:16]: e for u, e in L.items() if e.get("pub")}


admin_keys = lambda L: {u: e["pub"] for u, e in L.items() if e.get("admin")}
manager_keys = lambda L: {u: e["pub"] for u, e in L.items() if e.get("manager") and not e.get("admin")}
own_keys = lambda L, a: {u: e["pub"] for u, e in L.items() if e.get("campuses") == "counsellor" and e.get("person") == a["id"]}


def label(u, L):
    """How a login is shown as "by": the counsellor's name, else Admin / Manager. Older pages send a name: kept as it is."""
    e = L.get(str(u or "")[:16])
    if not e: return str(u or "")[:80]
    a = find(e.get("person")) if e.get("campuses") == "counsellor" else None
    return a["name"] if a else "Admin" if e.get("admin") else "Manager" if e.get("manager") else "Another login"


def seal(obj, keys, own_secret=None):
    """{"k": {login id: RSA-OAEP(key)}, "c": iv + AES-256-GCM(JSON)}. own_secret: also lets this repo's own runs open it (unseal)."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    k, iv = secrets.token_bytes(32), secrets.token_bytes(12)
    oaep = padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
    out = {"k": {u: b64e(serialization.load_der_public_key(base64.b64decode(pub)).encrypt(k, oaep)) for u, pub in keys.items()},
           "c": b64e(iv + AESGCM(k).encrypt(iv, json.dumps(obj, default=str).encode(), None))}
    if own_secret:
        n = secrets.token_bytes(12); out["r"] = b64e(n + AESGCM(_run_key(own_secret)).encrypt(n, k, None))
    return out


def _run_key(secret):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(hashes.SHA256(), 32, b"gems-team-manager", b"status-key").derive(secret.encode())


def unseal(box, own_secret):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    r, c = base64.b64decode(box["r"]), base64.b64decode(box["c"])
    k = AESGCM(_run_key(own_secret)).decrypt(r[:12], r[12:], None)
    return json.loads(AESGCM(k).decrypt(c[:12], c[12:], None))
