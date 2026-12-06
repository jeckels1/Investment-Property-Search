#!/usr/bin/env python3
"""Build the encrypted data file the dashboard reads.

The dashboard is a public GitHub Pages site, so MLS data is never committed in
plain text. This script reads a plain JSON file (kept outside the repo or in the
git-ignored data/raw/ folder), works out ARV estimates from the sold comps, and
writes data/listings.enc.json, encrypted with the dashboard password.

Usage:
  DASHBOARD_PASSWORD=... python3 scripts/build_data.py build  path/to/input.json
  DASHBOARD_PASSWORD=... python3 scripts/build_data.py decrypt [out.json]

Encryption: PBKDF2-SHA256 (310,000 rounds) -> AES-256-GCM. The browser decrypts
with the Web Crypto API using the same parameters (see assets/app.js).
"""
import base64
import json
import os
import statistics
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "listings.enc.json"
ITERATIONS = 310_000


def password() -> str:
    pw = os.environ.get("DASHBOARD_PASSWORD", "")
    if not pw:
        sys.exit("Set DASHBOARD_PASSWORD first.")
    return pw


def key_for(pw: str, salt: bytes) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS)
    return kdf.derive(pw.encode("utf-8"))


def arv_from_comps(listing: dict) -> dict | None:
    """ARV = subject sq ft x median $/sq ft of the top (up to 5) comparable sales.

    Comps are the highest-priced sold homes within the search radius in a +/-25%
    size band, which in practice skews toward renovated homes: the right basis
    for an after-repair value. Low/high use the lowest and highest $/sq ft.
    """
    comps = listing.get("comps")
    if not comps or not comps.get("sales"):
        return None
    ppsf = sorted(p / s for p, s in comps["sales"] if s)
    if not ppsf:
        return None
    sqft = listing["sqft"]
    n = len(ppsf)
    radius = comps.get("radius_mi", 1)
    if n >= 4 and radius <= 1:
        confidence = "high"
    elif n >= 3 and radius <= 3:
        confidence = "medium"
    else:
        confidence = "low"
    return {
        "arv": round(statistics.median(ppsf) * sqft, -3),
        "arv_low": round(ppsf[0] * sqft, -3),
        "arv_high": round(ppsf[-1] * sqft, -3),
        "ppsf": round(statistics.median(ppsf)),
        "comp_count": n,
        "radius_mi": radius,
        "confidence": confidence,
        "basis": comps.get("note"),
    }


def build(src: str) -> None:
    data = json.loads(Path(src).read_text())
    for listing in data["listings"]:
        # Reuse a valuation carried over from the previous run when no new comps were pulled.
        if listing.get("comps") or "valuation" not in listing:
            listing["valuation"] = arv_from_comps(listing)
        listing.pop("comps", None)  # keep the bundle small; valuation carries the result
    plain = json.dumps(data, separators=(",", ":")).encode("utf-8")
    salt, iv = os.urandom(16), os.urandom(12)
    cipher = AESGCM(key_for(password(), salt)).encrypt(iv, plain, None)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "v": 1,
        "kdf": "PBKDF2-SHA256",
        "iterations": ITERATIONS,
        "salt": base64.b64encode(salt).decode(),
        "iv": base64.b64encode(iv).decode(),
        "data": base64.b64encode(cipher).decode(),
    }))
    print(f"Wrote {OUT.relative_to(ROOT)}: {len(data['listings'])} listings, {len(plain):,} bytes before encryption")


def decrypt(dest: str | None) -> None:
    box = json.loads(OUT.read_text())
    key = key_for(password(), base64.b64decode(box["salt"]))
    plain = AESGCM(key).decrypt(base64.b64decode(box["iv"]), base64.b64decode(box["data"]), None)
    text = json.dumps(json.loads(plain), indent=1)
    if dest:
        Path(dest).write_text(text)
        print(f"Decrypted to {dest}")
    else:
        print(text)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "build":
        build(sys.argv[2])
    elif len(sys.argv) >= 2 and sys.argv[1] == "decrypt":
        decrypt(sys.argv[2] if len(sys.argv) > 2 else None)
    else:
        sys.exit(__doc__)
