"""Structured output parsers. Each parser returns a list of finding dicts:
    {"kind": str, "value": str, "host": str, "severity": str, "data": dict}
Kinds: subdomain | ip | port | url | tech | directory | param | endpoint |
       screenshot | vuln | tls | info
"""
from __future__ import annotations

import ipaddress
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

DOMAIN_LINE = re.compile(r"^(?:\*\.)?([a-z0-9][a-z0-9._-]*\.[a-z]{2,63})\.?$", re.I)
URL_RE = re.compile(r"https?://[^\s\"'<>\]\[]+", re.I)
ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def F(kind: str, value: str, host: str = "", severity: str = "info", **data) -> dict:
    return {"kind": kind, "value": value, "host": host, "severity": severity, "data": data}


def _text(path: Path | None, stdout: str) -> str:
    if path and path.exists() and path.stat().st_size:
        try:
            return path.read_text(errors="replace")
        except OSError:
            pass
    return stdout


def _jsonl(path: Path | None, stdout: str):
    for line in _text(path, stdout).splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            yield json.loads(line)
        except json.JSONDecodeError:
            continue


def _json(path: Path | None, stdout: str):
    txt = _text(path, stdout).strip()
    if not txt:
        return None
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        return None


def _is_ip(v: str) -> bool:
    try:
        ipaddress.ip_address(v)
        return True
    except ValueError:
        return False


def host_of(url: str) -> str:
    return urlparse(url).hostname or ""


# ------------------------------------------------------------------ parsers
def raw_text(path, stdout, ctx):
    return []  # raw output is kept in the job log; no structured findings


def lines_subdomain(path, stdout, ctx):
    out = []
    for line in _text(path, stdout).splitlines():
        line = ANSI.sub("", line).strip().split(",")[0].split()[0] if line.strip() else ""
        m = DOMAIN_LINE.match(line)
        if m:
            d = m.group(1).lower()
            out.append(F("subdomain", d, d))
    return out


def lines_ip(path, stdout, ctx):
    out = []
    for line in _text(path, stdout).splitlines():
        tok = line.strip().split()[0] if line.strip() else ""
        if _is_ip(tok):
            out.append(F("ip", tok, tok))
    return out


def lines_url(path, stdout, ctx):
    out = []
    for m in URL_RE.finditer(ANSI.sub("", _text(path, stdout))):
        u = m.group(0).rstrip(".,;)")
        out.append(F("endpoint", u, host_of(u)))
    return out


def jsonl_subfinder(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        h = (o.get("host") or "").lower()
        if h:
            out.append(F("subdomain", h, h, source=o.get("source")))
    return out or lines_subdomain(path, stdout, ctx)


def jsonl_dnsx(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        h = (o.get("host") or "").lower()
        if not h:
            continue
        ips = (o.get("a") or []) + (o.get("aaaa") or [])
        out.append(F("subdomain", h, h, resolved=True, a=ips, cname=o.get("cname", [])))
        for ip in ips:
            out.append(F("ip", ip, ip, from_host=h))
    return out


def jsonl_httpx(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        url = o.get("url")
        if not url:
            continue
        host = o.get("host") or host_of(url)
        techs = o.get("tech") or o.get("technologies") or []
        out.append(F("url", url, host_of(url), status=o.get("status_code") or o.get("status-code"),
                     title=o.get("title"), webserver=o.get("webserver"), tech=techs,
                     ip=host, cdn=o.get("cdn_name") or o.get("cdn"),
                     content_length=o.get("content_length") or o.get("content-length")))
        for t in techs:
            out.append(F("tech", f"{host_of(url)}|{t}", host_of(url), tech=t, url=url))
        if o.get("webserver"):
            out.append(F("tech", f"{host_of(url)}|{o['webserver']}", host_of(url), tech=o["webserver"], url=url))
    return out


def jsonl_naabu(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        host = o.get("host") or o.get("ip")
        port = o.get("port")
        if isinstance(port, dict):
            port = port.get("Port")
        if host and port:
            out.append(F("port", f"{host}:{port}/tcp", host, port=int(port), proto="tcp", ip=o.get("ip")))
    if not out:
        for line in _text(path, stdout).splitlines():
            m = re.match(r"^([\w.\-]+):(\d+)$", line.strip())
            if m:
                out.append(F("port", f"{m[1]}:{m[2]}/tcp", m[1], port=int(m[2]), proto="tcp"))
    return out


def xml_nmap(path, stdout, ctx):
    out = []
    txt = _text(path, "")
    if not txt.strip():
        return out
    try:
        root = ET.fromstring(txt)
    except ET.ParseError:
        return out
    for h in root.findall("host"):
        addr_el = h.find("address[@addrtype='ipv4']")
        if addr_el is None:
            addr_el = h.find("address")
        addr = addr_el.get("addr") if addr_el is not None else ""
        hn = h.find("hostnames/hostname")
        name = hn.get("name") if hn is not None else ""
        host = name or addr
        for p in h.findall("ports/port"):
            st = p.find("state")
            if st is None or st.get("state") != "open":
                continue
            svc = p.find("service")
            sd = svc.attrib if svc is not None else {}
            port = int(p.get("portid"))
            proto = p.get("protocol", "tcp")
            version = " ".join(x for x in (sd.get("product"), sd.get("version"), sd.get("extrainfo")) if x)
            scripts = {s.get("id"): s.get("output") for s in p.findall("script")}
            out.append(F("port", f"{host}:{port}/{proto}", host, port=port, proto=proto, ip=addr,
                         service=sd.get("name", ""), version=version, tunnel=sd.get("tunnel", ""),
                         scripts=scripts))
        if addr:
            out.append(F("ip", addr, addr, hostname=name))
    return out


def json_masscan(path, stdout, ctx):
    data = _json(path, stdout)
    out = []
    if isinstance(data, list):
        for o in data:
            for p in o.get("ports", []):
                out.append(F("port", f"{o['ip']}:{p['port']}/{p.get('proto', 'tcp')}", o["ip"],
                             port=p["port"], proto=p.get("proto", "tcp")))
    return out


def rustscan(path, stdout, ctx):
    out = []
    for line in _text(path, stdout).splitlines():
        m = re.match(r"^([\w.\-:]+)\s*->\s*\[([\d,]+)\]", line.strip())
        if m:
            for port in m[2].split(","):
                out.append(F("port", f"{m[1]}:{port}/tcp", m[1], port=int(port), proto="tcp"))
    return out


def arpscan(path, stdout, ctx):
    out = []
    for line in _text(path, stdout).splitlines():
        parts = line.split("\t")
        if len(parts) >= 2 and _is_ip(parts[0].strip()):
            out.append(F("ip", parts[0].strip(), parts[0].strip(), mac=parts[1].strip(),
                         vendor=parts[2].strip() if len(parts) > 2 else ""))
    return out


def json_ffuf(path, stdout, ctx):
    data = _json(path, stdout) or {}
    out = []
    for r in data.get("results", []):
        url = r.get("url", "")
        host = r.get("host") or host_of(url)
        if "Host" in str((data.get("config") or {}).get("headers", {})) and r.get("input", {}).get("FUZZ"):
            vh = r.get("host") or r["input"]["FUZZ"]
            out.append(F("subdomain", vh.lower(), vh.lower(), vhost=True, status=r.get("status")))
            continue
        out.append(F("directory", url, host_of(url), status=r.get("status"), length=r.get("length"),
                     words=r.get("words"), redirect=r.get("redirectlocation")))
    return out


def jsonl_feroxbuster(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        if o.get("type") == "response" and o.get("url"):
            out.append(F("directory", o["url"], host_of(o["url"]), status=o.get("status"),
                         length=o.get("content_length")))
    return out


def gobuster(path, stdout, ctx):
    out = []
    base = ctx.get("target", "").rstrip("/")
    for line in _text(path, stdout).splitlines():
        m = re.match(r"^(/\S*)\s+\(Status:\s*(\d+)\)", line.strip())
        if m:
            url = base + m[1]
            out.append(F("directory", url, host_of(url), status=int(m[2])))
    return out


def json_arjun(path, stdout, ctx):
    data = _json(path, stdout) or {}
    out = []
    for url, info in data.items():
        for p in (info.get("params") or []):
            out.append(F("param", f"{url}?{p}", host_of(url), param=p, method=info.get("method")))
    return out


def jsonl_katana(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        req = o.get("request") or {}
        u = req.get("endpoint") or o.get("endpoint") or o.get("url")
        if u:
            out.append(F("endpoint", u, host_of(u), method=req.get("method"),
                         status=(o.get("response") or {}).get("status_code")))
    return out or lines_url(path, stdout, ctx)


def jsonl_gowitness(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        url = o.get("url")
        fn = o.get("file_name") or o.get("filename")
        if url and fn:
            out.append(F("screenshot", url, host_of(url), file=f"screenshots/{Path(fn).name}",
                         title=o.get("title"), status=o.get("response_code")))
    if not out:  # fall back to directory listing
        shots = Path(ctx.get("output_dir", ".")) / "screenshots"
        if shots.exists():
            for p in shots.glob("*.*"):
                if p.suffix.lower() in (".png", ".jpg", ".jpeg"):
                    out.append(F("screenshot", p.stem, "", file=f"screenshots/{p.name}"))
    return out


def jsonl_nuclei(path, stdout, ctx):
    out = []
    for o in _jsonl(path, stdout):
        info = o.get("info") or {}
        matched = o.get("matched-at") or o.get("host") or ""
        tid = o.get("template-id") or o.get("templateID") or "?"
        out.append(F("vuln", f"{tid}|{matched}", host_of(matched) or o.get("host", ""),
                     (info.get("severity") or "info").lower(), name=info.get("name"),
                     template=tid, matched=matched, tags=info.get("tags"),
                     description=info.get("description"), extracted=o.get("extracted-results"),
                     reference=info.get("reference")))
    return out


def json_testssl(path, stdout, ctx):
    data = _json(path, stdout)
    out = []
    if isinstance(data, dict):
        data = data.get("scanResult", [data])
    rows = data if isinstance(data, list) else []
    sev_map = {"CRITICAL": "critical", "HIGH": "high", "MEDIUM": "medium", "LOW": "low",
               "WARN": "low", "INFO": "info", "OK": "info"}
    for r in rows:
        sev = sev_map.get(str(r.get("severity", "")).upper(), "info")
        if sev == "info" and str(r.get("severity", "")).upper() == "OK":
            continue
        host = f"{r.get('ip', '')}:{r.get('port', '')}"
        out.append(F("tls", f"{r.get('id')}|{host}", r.get("ip", "").split("/")[0], sev,
                     id=r.get("id"), finding=r.get("finding"), cve=r.get("cve"), port=r.get("port")))
    return out


def json_whatweb(path, stdout, ctx):
    out = []
    data = _json(path, stdout)
    rows = data if isinstance(data, list) else list(_jsonl(path, stdout))
    for r in rows:
        url = r.get("target", "")
        for plugin in (r.get("plugins") or {}):
            if plugin in ("Country", "IP", "HTTPServer", "Title", "RedirectLocation", "UncommonHeaders"):
                continue
            out.append(F("tech", f"{host_of(url)}|{plugin}", host_of(url), tech=plugin, url=url))
    return out


def json_wafw00f(path, stdout, ctx):
    data = _json(path, stdout)
    out = []
    for r in data if isinstance(data, list) else []:
        if r.get("detected"):
            fw = r.get("firewall") or "Generic WAF"
            url = r.get("url", "")
            out.append(F("tech", f"{host_of(url)}|WAF:{fw}", host_of(url), tech=f"WAF: {fw}",
                         manufacturer=r.get("manufacturer"), url=url))
    return out


def json_nikto(path, stdout, ctx):
    data = _json(path, stdout)
    out = []
    items = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    for host in items:
        for v in (host or {}).get("vulnerabilities", []):
            url = (host.get("host") or "") + (v.get("url") or "")
            out.append(F("vuln", f"nikto-{v.get('id')}|{url}", host.get("host", ""), "low",
                         name=v.get("msg"), matched=url, template=f"nikto-{v.get('id')}"))
    return out


PARSERS: dict[str, Callable] = {
    "raw_text": raw_text,
    "lines_subdomain": lines_subdomain,
    "lines_ip": lines_ip,
    "lines_url": lines_url,
    "jsonl_subfinder": jsonl_subfinder,
    "jsonl_dnsx": jsonl_dnsx,
    "jsonl_httpx": jsonl_httpx,
    "jsonl_naabu": jsonl_naabu,
    "xml_nmap": xml_nmap,
    "json_masscan": json_masscan,
    "rustscan": rustscan,
    "arpscan": arpscan,
    "json_ffuf": json_ffuf,
    "jsonl_feroxbuster": jsonl_feroxbuster,
    "gobuster": gobuster,
    "json_arjun": json_arjun,
    "jsonl_katana": jsonl_katana,
    "jsonl_gowitness": jsonl_gowitness,
    "jsonl_nuclei": jsonl_nuclei,
    "json_testssl": json_testssl,
    "json_whatweb": json_whatweb,
    "json_wafw00f": json_wafw00f,
    "json_nikto": json_nikto,
}

# Flags that must remain in a command for its structured parser to work.
STRUCTURED_MARKERS: dict[str, list[str]] = {
    "jsonl_subfinder": ["-oJ", "-json"],
    "jsonl_dnsx": ["-json", "-j"],
    "jsonl_httpx": ["-json", "-j"],
    "jsonl_naabu": ["-json", "-j"],
    "xml_nmap": ["-oX", "-oA"],
    "json_masscan": ["-oJ"],
    "json_ffuf": ["-of json", "-o "],
    "jsonl_feroxbuster": ["--json"],
    "json_arjun": ["-oJ"],
    "jsonl_katana": ["-j", "-jsonl"],
    "jsonl_gowitness": ["--write-jsonl"],
    "jsonl_nuclei": ["-jsonl", "-j", "-json"],
    "json_testssl": ["--jsonfile", "--json"],
    "json_whatweb": ["--log-json"],
    "json_wafw00f": ["-f json"],
    "json_nikto": ["-Format json"],
}


def effective_parser(parser: str, command: str) -> tuple[str, str | None]:
    """Return (parser, warning). Falls back to raw_text if structured flags were removed."""
    markers = STRUCTURED_MARKERS.get(parser)
    if not markers:
        return parser, None
    if any(m in command for m in markers):
        return parser, None
    return "raw_text", (f"Structured output flag ({' / '.join(markers)}) not found - "
                        f"falling back to raw_text viewer.")


def parse(parser: str, path: Path | None, stdout: str, ctx: dict) -> list[dict]:
    fn = PARSERS.get(parser, raw_text)
    try:
        return fn(path, stdout, ctx)
    except Exception as e:  # noqa: BLE001
        return [F("info", f"parser-error:{parser}:{e}", "")]
