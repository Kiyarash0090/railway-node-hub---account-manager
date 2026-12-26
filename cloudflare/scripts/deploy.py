#!/usr/bin/env python3
"""Deploy/update the Worker + static assets + D1 binding via Cloudflare API.

Used because the connected credential is a Global API Key (no wrangler login
token). Normal redeploys never need secret values: metadata sends
keep_bindings=["secret_text"] so SESSION_SECRET / TOKEN_ENCRYPTION_KEY
survive in place, while the D1 and assets bindings are re-declared
explicitly. Secret values are generated in memory and sent only on the very
first creation, via --init-secrets; they are never printed or stored on disk.
WARNING: --init-secrets ROTATES both secrets. Never run it on a Worker whose
D1 already holds encrypted tokens — they would become unreadable (recovery =
restore from a backup file after re-init). Re-running without the flag
updates the same Worker in place and creates nothing new.

Usage: CF_EMAIL=... CF_API_KEY=... CF_ACCOUNT_ID=... D1_ID=... \
       python3 scripts/deploy.py [--init-secrets]
Requires: dist/ (vite build) and dist-worker/index.js (wrangler dry-run bundle).
"""
import argparse
import base64
import hashlib
import json
import mimetypes
import os
import secrets
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EMAIL = os.environ["CF_EMAIL"]
API_KEY = os.environ["CF_API_KEY"]  # Cloudflare Global API Key
ACCOUNT = os.environ["CF_ACCOUNT_ID"]
WORKER = os.environ.get("WORKER_NAME", "railway-node-hub")
D1_ID = os.environ["D1_ID"]  # your D1 database id
API = "https://api.cloudflare.com/client/v4"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")


def call(method, path, body=None, content_type="application/json", bearer=None):
    headers = {"X-Auth-Email": EMAIL, "X-Auth-Key": API_KEY,
               "Content-Type": content_type}
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    req = urllib.request.Request(f"{API}{path}", data=body, method=method, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        return e.code, {"http_status": e.code, "body": e.read().decode("utf-8", "replace")[:3000]}


def multipart(parts):
    """parts: list of (name, filename_or_None, content_type, bytes)"""
    boundary = f"----panel{uuid.uuid4().hex}"
    out = b""
    for name, filename, ctype, data in parts:
        out += f"--{boundary}\r\n".encode()
        disp = f'Content-Disposition: form-data; name="{name}"'
        if filename:
            disp += f'; filename="{filename}"'
        out += f"{disp}\r\nContent-Type: {ctype}\r\n\r\n".encode() + data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return out, f"multipart/form-data; boundary={boundary}"


SECRET_NAMES = ("SESSION_SECRET", "TOKEN_ENCRYPTION_KEY")


def check_existing_secrets():
    """Abort a keep_bindings redeploy if the secret bindings are not there."""
    status, resp = call(
        "GET", f"/accounts/{ACCOUNT}/workers/scripts/{WORKER}/settings")
    if not resp.get("success"):
        raise SystemExit(
            f"cannot read existing worker settings ({status}); if this is the "
            "first deploy use --init-secrets, otherwise stop and investigate")
    present = {b.get("name") for b in resp["result"].get("bindings") or []
               if b.get("type") == "secret_text"}
    globals()["DO_ALREADY_BOUND"] = any(
        b.get("type") == "durable_object_namespace"
        for b in resp["result"].get("bindings") or [])
    missing = [n for n in SECRET_NAMES if n not in present]
    if missing:
        raise SystemExit(
            f"secret bindings missing on {WORKER}: {missing}. Refusing to "
            "redeploy without them. --init-secrets would create fresh ones "
            "but ROTATES the encryption key (existing encrypted tokens in "
            "D1 become unreadable; restore from backup afterwards).")


def generate_secrets():
    return {name: base64.b64encode(secrets.token_bytes(32)).decode()
            for name in SECRET_NAMES}


def upload_assets():
    dist = ROOT / "dist"
    manifest = {}
    by_hash = {}
    for path in sorted(dist.rglob("*")):
        if not path.is_file():
            continue
        rel = "/" + path.relative_to(dist).as_posix()
        content = path.read_bytes()
        ext = path.suffix.lstrip(".")
        digest = hashlib.sha256(base64.b64encode(content) + ext.encode()).hexdigest()[:32]
        manifest[rel] = {"hash": digest, "size": len(content)}
        by_hash[digest] = (path, content)
    status, resp = call(
        "POST", f"/accounts/{ACCOUNT}/workers/scripts/{WORKER}/assets-upload-session",
        json.dumps({"manifest": manifest}).encode())
    if not resp.get("success"):
        raise SystemExit(f"assets session failed {status}: {resp}")
    result = resp["result"]
    jwt, buckets = result["jwt"], result.get("buckets") or []
    print(f"assets: {len(manifest)} files, {sum(len(b) for b in buckets)} to upload")
    completion = jwt
    for bucket in buckets:
        parts = []
        for h in bucket:
            path, content = by_hash[h]
            ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            parts.append((h, h, ctype, base64.b64encode(content)))
        body, ctype = multipart(parts)
        status, resp = call("POST", f"/accounts/{ACCOUNT}/workers/assets/upload?base64=true",
                             body, ctype, bearer=jwt)
        if resp.get("result", {}).get("jwt"):
            completion = resp["result"]["jwt"]
        elif not resp.get("success"):
            raise SystemExit(f"asset upload failed {status}: {resp}")
    return completion


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--init-secrets", action="store_true",
        help="first creation only: generate fresh SESSION_SECRET / "
             "TOKEN_ENCRYPTION_KEY in memory and send them as secret "
             "bindings (rotates existing ones; see module docstring)")
    args = parser.parse_args()
    if not args.init_secrets:
        check_existing_secrets()
    assets_jwt = upload_assets()
    worker_js = (ROOT / "dist-worker" / "index.js").read_bytes()
    bindings = [
        {"type": "d1", "name": "DB", "id": D1_ID},
        {"type": "assets", "name": "ASSETS"},
        {"type": "durable_object_namespace", "name": "BALE_POLLER",
         "class_name": "BalePollerDO"},
    ]
    metadata = {
        "main_module": "index.js",
        "compatibility_date": "2025-12-01",
        "bindings": bindings,
        "assets": {
            "jwt": assets_jwt,
            "config": {
                "not_found_handling": "single-page-application",
                "run_worker_first": ["/api/*"],
            },
        },
        "observability": {"enabled": True},
    }
    if not globals().get("DO_ALREADY_BOUND"):
        # First deploy with the poller: create its SQLite-backed DO
        # class. Later deploys omit migrations; the class persists.
        metadata["migrations"] = {
            "new_tag": "v1",
            "new_sqlite_classes": ["BalePollerDO"],
        }
        print("migrations: creating SQLite DO class BalePollerDO (tag v1)")
    if args.init_secrets:
        fresh = generate_secrets()
        bindings += [{"type": "secret_text", "name": name, "text": fresh[name]}
                     for name in SECRET_NAMES]
        print("init-secrets: fresh secret bindings will be set (values not stored)")
    else:
        metadata["keep_bindings"] = ["secret_text"]
        print("keep_bindings: existing secret_text bindings preserved")
    body, ctype = multipart([
        ("metadata", None, "application/json", json.dumps(metadata).encode()),
        ("index.js", "index.js", "application/javascript+module", worker_js),
    ])
    status, resp = call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{WORKER}", body, ctype)
    if not resp.get("success"):
        raise SystemExit(f"worker upload failed {status}: {resp}")
    print(f"worker {WORKER} uploaded, id={resp['result'].get('id')}")
    status, resp = call("POST", f"/accounts/{ACCOUNT}/workers/scripts/{WORKER}/subdomain",
                        json.dumps({"enabled": True}).encode())
    print("subdomain enabled:", resp.get("success"), resp.get("errors") or "")
    # Phase 2 cron rotation on the same Worker (no new resource).
    status, resp = call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{WORKER}/schedules",
                        json.dumps([{"cron": "* * * * *"}]).encode())
    if not resp.get("success"):
        raise SystemExit(f"cron schedule failed {status}: {resp}")
    print("cron schedules:", [r.get("cron") for r in resp.get("result", {}).get("schedules", [])])


if __name__ == "__main__":
    main()
