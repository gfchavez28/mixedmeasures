"""The Docker Compose stack publishes its port on this computer only (#1740).

`docker-compose.yml` mapped `"80:80"` — every network interface — while the engine has
no login (the local coder is auto-provisioned) and its Host check accepts any request
that SAYS it is for `localhost`. So anyone on the network who sent `Host: localhost`
reached every project, and nobody else could use the stack at all (a browser elsewhere
sends the host's own name and is refused). Decided 2026-11-21 (the developer): bind to
loopback. The file ships in the public repo (`scripts/sync-public.sh`).

Read line by line rather than with a YAML library, which the backend does not pin.
"""

import re
from pathlib import Path

import pytest

COMPOSE = Path(__file__).resolve().parents[2] / "docker-compose.yml"


def published_ports(text: str) -> list[str]:
    """Every entry under a `ports:` key — the ports a service PUBLISHES on the host
    (`expose:` is internal to the stack and not read)."""
    found: list[str] = []
    lines = text.splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"^(\s*)ports:\s*(#.*)?$", line)
        if not m:
            continue
        indent = len(m.group(1))
        for item in lines[i + 1:]:
            if not item.strip() or item.lstrip().startswith("#"):
                continue
            if len(item) - len(item.lstrip()) <= indent:
                break
            entry = re.match(r"^\s*-\s*[\"']?([^\"'#\s]+)", item)
            if entry:
                found.append(entry.group(1))
    return found


def exposed_beyond_this_computer(ports: list[str]) -> list[str]:
    return [p for p in ports if not p.startswith("127.0.0.1:")]


def test_the_scan_reads_the_real_file_and_finds_the_published_port():
    text = COMPOSE.read_text(encoding="utf-8")
    assert "mixedmeasures-nginx" in text, "not the stack's compose file"
    assert published_ports(text), "the ports scan has gone blind"


def test_every_published_port_is_on_this_computer_only():
    ports = published_ports(COMPOSE.read_text(encoding="utf-8"))
    assert exposed_beyond_this_computer(ports) == [], (
        f"{exposed_beyond_this_computer(ports)} publish beyond this computer. The engine has "
        "no login, so bind to 127.0.0.1 — or add authentication first (#1740)."
    )


@pytest.mark.parametrize("entry", ['"80:80"', "'8080:80'", '"0.0.0.0:80:80"', "80"])
def test_the_scan_flags_a_port_open_to_the_network(entry):
    """Falsifier: the shapes a port open to every interface is written in."""
    fixture = f"services:\n  web:\n    ports:\n      - {entry}\n    restart: always\n"
    assert exposed_beyond_this_computer(published_ports(fixture)) != []
