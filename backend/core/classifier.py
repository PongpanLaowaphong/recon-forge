"""Target input classifier and scope matcher."""
from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlparse

DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$", re.I)

# Common multi-label public suffixes (lightweight; avoids extra deps)
MULTI_SUFFIX = {
    "co.uk", "org.uk", "ac.uk", "gov.uk", "co.th", "or.th", "ac.th", "go.th", "in.th",
    "com.au", "net.au", "org.au", "co.jp", "ne.jp", "or.jp", "com.br", "com.cn",
    "com.sg", "com.my", "co.id", "co.in", "co.nz", "co.za", "com.mx", "com.tr", "com.vn",
}


def classify(value: str) -> dict:
    v = value.strip()
    result = {"input": v, "type": "unknown", "host": "", "root_domain": "", "is_root": False}
    if not v:
        return result
    if "://" in v:
        p = urlparse(v)
        if p.scheme in ("http", "https") and p.hostname:
            result.update(type="url", host=p.hostname, port=p.port or (443 if p.scheme == "https" else 80))
            if DOMAIN_RE.match(p.hostname):
                result["root_domain"] = root_domain(p.hostname)
            return result
        return result
    try:
        ip = ipaddress.ip_address(v)
        result.update(type="ip", host=str(ip), private=ip.is_private)
        return result
    except ValueError:
        pass
    if "/" in v:
        try:
            net = ipaddress.ip_network(v, strict=False)
            result.update(type="cidr", host=str(net), size=net.num_addresses, private=net.is_private)
            return result
        except ValueError:
            pass
    if DOMAIN_RE.match(v):
        rd = root_domain(v.lower())
        result.update(type="domain", host=v.lower(), root_domain=rd, is_root=(rd == v.lower()))
        return result
    if re.fullmatch(r"[\w .&-]{2,64}", v):
        result.update(type="org_keyword", host=v)
    return result


def root_domain(host: str) -> str:
    parts = host.lower().strip(".").split(".")
    if len(parts) >= 3 and ".".join(parts[-2:]) in MULTI_SUFFIX:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


class Scope:
    """Scope rules: domains (with implicit subdomains), `*.domain`, IPs, CIDRs.
    Lines starting with `!` are exclusions. Empty scope => derived from targets."""

    def __init__(self, rules: list[str], targets: list[str]):
        self.include_domains: set[str] = set()
        self.include_nets: list = []
        self.exclude_domains: set[str] = set()
        self.exclude_nets: list = []
        rules = [r.strip() for r in rules if r.strip()] or list(targets)
        for r in rules:
            neg = r.startswith("!")
            r = r.lstrip("!").strip()
            c = classify(r)
            doms = self.exclude_domains if neg else self.include_domains
            nets = self.exclude_nets if neg else self.include_nets
            if r.startswith("*."):
                doms.add(r[2:].lower())
            elif c["type"] in ("domain",):
                doms.add(c["host"])
            elif c["type"] == "url" and c["host"]:
                try:
                    nets.append(ipaddress.ip_network(c["host"]))
                except ValueError:
                    doms.add(c["host"].lower())
            elif c["type"] in ("ip", "cidr"):
                nets.append(ipaddress.ip_network(c["host"], strict=False))

    @staticmethod
    def _dom_match(host: str, doms: set[str]) -> bool:
        return any(host == d or host.endswith("." + d) for d in doms)

    def host_in_scope(self, host: str) -> bool:
        host = (host or "").lower().strip().strip(".")
        if not host:
            return False
        try:
            ip = ipaddress.ip_address(host)
            if any(ip in n for n in self.exclude_nets):
                return False
            return any(ip in n for n in self.include_nets)
        except ValueError:
            pass
        if self._dom_match(host, self.exclude_domains):
            return False
        return self._dom_match(host, self.include_domains)

    def value_in_scope(self, value: str) -> bool:
        if "://" in value:
            return self.host_in_scope(urlparse(value).hostname or "")
        host = value.rsplit(":", 1)[0] if value.count(":") == 1 else value
        return self.host_in_scope(host)
