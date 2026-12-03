"""Encrypt insights.json once for each login that may open the Central Team Manager (admins and Central Team Managers).

    python publish_insights.py insights.json logins.json out_dir

logins.json is the Productivity & Business Dashboard's (gemseducationindia/gems-team-productivity, main). Each file is
out_dir/i-<login id, 16 hex>.enc = RSA-OAEP(SHA-256)-wrapped AES key (256 bytes) + IV (12) + AES-256-GCM(gzip(JSON)), the
same format as the dashboard's data files, so only that login's password can open it.
"""
import base64, gzip, json, os, secrets, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

src, logins, out = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
os.makedirs(out, exist_ok=True)
blob = gzip.compress(open(src, "rb").read(), mtime=0)
n = 0
for u, e in logins.items():
    if not (e.get("admin") or e.get("manager")): continue
    k, iv = secrets.token_bytes(32), secrets.token_bytes(12)
    pub = serialization.load_der_public_key(base64.b64decode(e["pub"]))
    wrapped = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    open(os.path.join(out, f"i-{u[:16]}.enc"), "wb").write(wrapped + iv + AESGCM(k).encrypt(iv, blob, None))
    n += 1
print(f"Encrypted for {n} logins")
