"""Encrypt insights.json once for each login that may open the Central Team Manager: admins get every group (central desk +
each school), Central Team Managers the central desk only.

    python publish_insights.py insights.json logins.json out_dir

logins.json is the Productivity & Business Dashboard's (gemseducationindia/gems-team-productivity, main). Each file is
out_dir/i-<login id, 16 hex>.enc = RSA-OAEP(SHA-256)-wrapped AES key (256 bytes) + IV (12) + AES-256-GCM(gzip(JSON)), the
same format as the dashboard's data files, so only that login's password can open it.
"""
import base64, gzip, hashlib, json, os, secrets, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM



def central_only(D):
    """The same insights with only the central desk in them (people re-numbered), for manager logins: like the auto dialler,
    managers see the central desk and only admins see the schools (Jay 28 Dec)."""
    keep = [i for i, p in enumerate(D["people"]) if p.get("g", "Central desk") == "Central desk"]
    new = {old: j for j, old in enumerate(keep)}
    E = dict(D, people=[D["people"][i] for i in keep], hyg=[D["hyg"][i] for i in keep])
    for k in ("days", "audits", "bookings"):
        E[k] = [dict(r, a=new[r["a"]]) for r in D[k] if r["a"] in new]
    E["funnel"] = [[r[0], new[r[1]]] + r[2:] for r in D["funnel"] if r[1] in new]
    return E


src, logins, out = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
os.makedirs(out, exist_ok=True)
D = json.load(open(src))
blobs = {"all": gzip.compress(json.dumps(D, separators=(",", ":")).encode(), mtime=0),
         "central": gzip.compress(json.dumps(central_only(D), separators=(",", ":")).encode(), mtime=0)}
# view-only logins that see every campus's insights (Jay 28 Dec): "Corporate". Same ids as VIEWERS in index.html
VIEWERS = {hashlib.sha256(f"gems-productivity:{n}".encode()).hexdigest()[:32] for n in ("corporate",)}
n = 0
for u, e in logins.items():
    if not (e.get("admin") or e.get("manager") or u in VIEWERS) or not e.get("pub"): continue
    blob = blobs["all" if e.get("admin") or u in VIEWERS else "central"]
    k, iv = secrets.token_bytes(32), secrets.token_bytes(12)
    pub = serialization.load_der_public_key(base64.b64decode(e["pub"]))
    wrapped = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    open(os.path.join(out, f"i-{u[:16]}.enc"), "wb").write(wrapped + iv + AESGCM(k).encrypt(iv, blob, None))
    n += 1
print(f"Encrypted for {n} logins")
