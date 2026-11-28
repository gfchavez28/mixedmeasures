"""Does this Python environment hold exactly the versions a lock file pins? (#1345)

CI and the release build install `requirements-dev-lock.txt` / `requirements-build-lock.txt`
with --require-hashes. A local run of the suite tests whatever the local venv holds, so
`scripts/release-local-checks.sh` — the stand-in for CI when the month's minutes are spent —
asks this first: a local green on other versions is evidence about other versions.

    python scripts/venv_matches_lock.py requirements-dev-lock.txt

Exit 0 when every package the lock pins FOR THIS PLATFORM is installed at its pinned version;
1 with the differences listed otherwise; 2 when the lock pins nothing this could read (a
check that read nothing would otherwise pass). Extra installed packages are not an error.
To match (`python -m pip`, because on Windows pip refuses to replace itself otherwise, and
the dev lock pins pip):

    python -m pip install --require-hashes -r requirements-dev-lock.txt
"""
import re
import sys
from importlib import metadata
from pathlib import Path

from packaging.markers import Marker
from packaging.utils import canonicalize_name

_ENTRY = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+?)(?:\s*;\s*([^\\]*?))?\s*\\?$")


def pins_for_this_platform(lock: Path) -> dict[str, str]:
    pins: dict[str, str] = {}
    for line in lock.read_text(encoding="utf-8").splitlines():
        found = _ENTRY.match(line)
        if not found:
            continue
        name, version, marker = found.groups()
        if marker and not Marker(marker).evaluate():
            continue
        pins[canonicalize_name(name)] = version
    return pins


def installed() -> dict[str, str]:
    return {canonicalize_name(d.metadata["Name"]): d.version for d in metadata.distributions()}


def differences(lock: Path) -> list[str]:
    have = installed()
    out = []
    for name, version in sorted(pins_for_this_platform(lock).items()):
        got = have.get(name)
        if got != version:
            out.append(f"  {name}: lock {version}, installed {got or 'nothing'}")
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    lock = Path(argv[1])
    if not pins_for_this_platform(lock):
        print(f"refusing: read no pinned package for this platform from {lock}")
        return 2
    diff = differences(lock)
    if diff:
        print(f"This environment ({sys.prefix}) does not hold what {lock.name} pins:")
        print("\n".join(diff))
        print(f"To match it: python -m pip install --require-hashes -r {lock.name}")
        return 1
    print(f"OK    this environment holds every package {lock.name} pins for this platform")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
