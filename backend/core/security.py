"""Local app security: token auth, Host/Origin validation, safe command builder."""
from __future__ import annotations

import hmac
import re
import secrets
import shlex
from typing import Any

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

SESSION_TOKEN: str = secrets.token_urlsafe(32)

ALLOWED_HOSTNAMES = {"127.0.0.1", "localhost"}
FRONTEND_PORT = 3000


def allowed_origins(backend_port: int) -> set[str]:
    out = set()
    for h in ALLOWED_HOSTNAMES:
        for p in (FRONTEND_PORT, backend_port):
            out.add(f"http://{h}:{p}")
    return out


def _hostname(host_header: str) -> str:
    host_header = host_header.strip().lower()
    if host_header.startswith("["):
        return host_header.split("]")[0] + "]"
    return host_header.rsplit(":", 1)[0] if ":" in host_header else host_header


def check_token(candidate: str | None) -> bool:
    return bool(candidate) and hmac.compare_digest(candidate, SESSION_TOKEN)


def host_origin_ok(headers: dict[str, str], backend_port: int) -> tuple[bool, str]:
    host = headers.get("host", "")
    if _hostname(host) not in ALLOWED_HOSTNAMES:
        return False, "Invalid Host header"
    origin = headers.get("origin")
    if origin and origin not in allowed_origins(backend_port):
        return False, "Invalid Origin header"
    return True, ""


class LocalSecurityMiddleware(BaseHTTPMiddleware):
    """Rejects non-loopback Host/Origin and requests without a valid X-Auth-Token.

    Browsers cannot attach custom headers to <img> and WebSocket requests, so a
    `token` query param is accepted *only* for /ws/* and /api/files/* routes.
    """

    def __init__(self, app, backend_port: int = 8000):
        super().__init__(app)
        self.backend_port = backend_port

    async def dispatch(self, request: Request, call_next):
        headers = {k.lower(): v for k, v in request.headers.items()}
        ok, reason = host_origin_ok(headers, self.backend_port)
        if not ok:
            return JSONResponse({"detail": reason}, status_code=403)
        if request.method == "OPTIONS":  # CORS preflight; handled by CORSMiddleware
            return await call_next(request)
        path = request.url.path
        if path in ("/api/health",):
            return await call_next(request)
        token = headers.get("x-auth-token")
        if not token and path.startswith("/api/files/"):
            token = request.query_params.get("token")
        if not check_token(token):
            return JSONResponse({"detail": "Invalid or missing X-Auth-Token"}, status_code=401)
        return await call_next(request)


# --------------------------------------------------------------------------
# Safe command builder
# --------------------------------------------------------------------------
VAR_RE = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
SHELL_META = re.compile(r"[|;&`$<>]|\$\(")


def render_template(template: str, variables: dict[str, Any], extra_flags: str = "") -> list[str]:
    """Render a command template into an argv list WITHOUT a shell.

    The template is tokenised first with shlex, then variables are substituted
    inside each token, so target values can never inject extra arguments.
    A token that is exactly `{{var}}` where var is a list is spliced (empty list
    => token dropped). Extra flags are shlex-split and appended.
    """
    argv: list[str] = []
    for tok in shlex.split(template):
        m = VAR_RE.fullmatch(tok)
        if m:
            val = variables.get(m.group(1), "")
            if isinstance(val, (list, tuple)):
                argv.extend(str(v) for v in val)
                continue
            if val in ("", None):
                continue
            argv.append(str(val))
            continue
        argv.append(VAR_RE.sub(lambda mm: _scalar(variables.get(mm.group(1), "")), tok))
    if extra_flags.strip():
        argv.extend(shlex.split(extra_flags))
    return argv


def render_shell(template: str, variables: dict[str, Any]) -> str:
    """Render for explicit `bash -c` mode. Every substituted value is shell-quoted."""
    def sub(mm):
        val = variables.get(mm.group(1), "")
        if isinstance(val, (list, tuple)):
            return " ".join(shlex.quote(str(v)) for v in val)
        return shlex.quote(str(val)) if val != "" else ""
    return VAR_RE.sub(sub, template)


def _scalar(val: Any) -> str:
    if isinstance(val, (list, tuple)):
        return ",".join(str(v) for v in val)
    return "" if val is None else str(val)


def has_shell_meta(cmd: str) -> bool:
    return bool(SHELL_META.search(cmd))


def preview(argv: list[str]) -> str:
    return shlex.join(argv)
