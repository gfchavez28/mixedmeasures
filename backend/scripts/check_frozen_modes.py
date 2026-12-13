"""Run the PACKAGED engine's two recovery modes inside the frozen bundle (#1935).

    python scripts/check_frozen_modes.py ./dist/mm-backend/mm-backend[.exe]

The release workflow runs this on EVERY leg — Windows included, where the boot smoke does
not run — after the preflight and before anything is packaged, signed or published.

Why: the recovery-key import stores a key only after the engine prints `MM-KEY-CHECK:
opens` (`run_server.py::_key_check`, #1742), and the crash dialog's *Restore the newest
backup* is the engine's `MM_STARTUP_RESTORE=find|run` (#1742's second half). Both are
tested from source (`test_key_check_1742.py`, `test_startup_restore_1742.py`), and no
release step entered either INSIDE the frozen bundle: a module PyInstaller did not
collect, or a line the frozen Windows interpreter cannot print (#873), would break them
on exactly the day a researcher has no other way in. That is #858's shape — a path the
suite proves from source and no release step enters in the artifact.

What it does, in a folder of its own (`--work`, else a new temporary one, kept):
  1. builds a first-launch install with the SOURCE app, in a child process: an encrypted
     database migrated to head under a throwaway key, and one Automatic backup;
  2. asks the ENGINE under test, each in a process of its own:
     - the key check with that key            -> `MM-KEY-CHECK: opens`
     - the key check with another key         -> `MM-KEY-CHECK: not_a_database`, the
       database's bytes and side files unchanged (a wrong key writes nothing)
     - the startup restore's `find`           -> `"result": "found"`, naming that backup
     - the startup restore's `run` of it      -> `"result": "restored"`, its "Before a
       restore" backup in the folder
     - the key check again                    -> `opens` (the restored file reads)
     Each must exit 0, print exactly one such line, print it in ASCII, and start no
     server (no `MM-FATAL` or `MM-PHASE` line).

The engine is the command line given: the frozen binary in the release run, or
`<python> run_server.py` in the suite's own run of this script
(`tests/test_frozen_modes_check_1935.py`), which also proves it fails when an engine
answers wrongly. Exit 0 with an OK line when every check passed; 1 naming the first
check that failed, with the engine's output. This script's own output is ASCII: the
Windows runner's console is cp1252 (#873).
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from app.startup_errors import KEY_CHECK_PREFIX, STARTUP_RESTORE_PREFIX  # noqa: E402

#: Throwaway keys for a throwaway install — never a real one.
KEY = "5a" * 32
OTHER_KEY = "a5" * 32
SIDES = ("-wal", "-shm", "-journal")
#: Each mode answers in seconds; a cold Windows runner is slow, and an engine that does not
#: know a mode starts the SERVER instead and never exits — this is how long that may take
#: to be called a failure (`--timeout`).
STEP_TIMEOUT_SECONDS = 300


class CheckFailed(Exception):
    pass


def _free_port() -> str:
    """For an engine that ignores the mode and starts its server: never the default 8000."""
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return str(s.getsockname()[1])


def _env(work: Path, key: str, **extra: str) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("MM_")}
    env.update(
        MM_PORT=_free_port(),
        MM_DATABASE_PATH=str(work / "live.db"),
        MM_DATA_DIR=str(work / "data"),
        MM_BACKUP_DIR=str(work / "backups"),
        MM_ENCRYPTION_ENABLED="true",
        MM_ENCRYPTION_KEY=key,
        MM_AUTO_BACKUP_INTERVAL_HOURS="0",
        PYTHONDONTWRITEBYTECODE="1",
        **extra,
    )
    return env


def make_fixture() -> None:
    """In a child process whose environment names the install: migrate, back up."""
    from app.config import get_backup_dir, get_documents_dir, get_media_dir, get_settings
    from app.database import run_migrations
    from app.services.backup import create_backup

    run_migrations()
    info = create_backup(Path(get_settings().mm_database_path), get_documents_dir(),
                         get_media_dir(), get_backup_dir(), "auto", False)
    print("FIXTURE " + json.dumps({"backup": info.filename}), flush=True)


def _ascii(data: bytes) -> str:
    return data.decode("utf-8", "replace").encode("ascii", "backslashreplace").decode("ascii")


def _run(engine: list[str], work: Path, env: dict, what: str) -> tuple[str, str]:
    try:
        r = subprocess.run(engine, cwd=work, env=env, capture_output=True, timeout=STEP_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired as exc:  # run() has killed it
        raise CheckFailed(
            f"{what}: no answer within {STEP_TIMEOUT_SECONDS} s - an engine that does not know "
            f"this mode starts its server instead\n--- stdout ---\n{_ascii(exc.stdout or b'')[-3000:]}"
            f"\n--- stderr ---\n{_ascii(exc.stderr or b'')[-3000:]}") from None
    out, err = r.stdout, r.stderr
    detail = f"exit {r.returncode}\n--- stdout ---\n{_ascii(out)[-3000:]}\n--- stderr ---\n{_ascii(err)[-3000:]}"
    if r.returncode != 0:
        raise CheckFailed(f"{what}: the engine did not exit 0\n{detail}")
    try:
        text = out.decode("ascii")
    except UnicodeDecodeError:
        raise CheckFailed(f"{what}: the engine's output is not ASCII (#873)\n{detail}") from None
    for marker in (b"MM-FATAL", b"MM-PHASE"):
        if marker in out or marker in err:
            raise CheckFailed(f"{what}: a startup ran ({marker.decode()} printed)\n{detail}")
    return text, detail


def _one_line(text: str, prefix: str, what: str, detail: str) -> str:
    lines = [ln[len(prefix):] for ln in text.splitlines() if ln.startswith(prefix)]
    if len(lines) != 1:
        raise CheckFailed(f"{what}: expected exactly one {prefix.strip()} line, got {len(lines)}\n{detail}")
    return lines[0].strip()


def _key_check(engine, work, key, what) -> str:
    text, detail = _run(engine, work, _env(work, key, MM_KEY_CHECK="1"), what)
    return _one_line(text, KEY_CHECK_PREFIX, what, detail), detail


def _restore(engine, work, step, what, backup=None) -> tuple[dict, str]:
    extra = {"MM_STARTUP_RESTORE": step}
    if backup is not None:
        extra["MM_STARTUP_RESTORE_BACKUP"] = backup
    text, detail = _run(engine, work, _env(work, KEY, **extra), what)
    line = _one_line(text, STARTUP_RESTORE_PREFIX, what, detail)
    try:
        return json.loads(line), detail
    except ValueError:
        raise CheckFailed(f"{what}: the line is not JSON: {line!r}\n{detail}") from None


def _footprint(db: Path) -> dict:
    """What a wrong key must not change: the file's bytes and which side files exist."""
    return {
        "sha256": hashlib.sha256(db.read_bytes()).hexdigest(),
        "sides": sorted(s for s in SIDES if Path(f"{db}{s}").exists()),
    }


def check(engine: list[str], work: Path) -> list[str]:
    passed: list[str] = []

    fixture = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--make-fixture"],
                             cwd=work, env=_env(work, KEY), capture_output=True,
                             timeout=STEP_TIMEOUT_SECONDS)
    made = [ln for ln in fixture.stdout.decode("utf-8", "replace").splitlines() if ln.startswith("FIXTURE ")]
    if fixture.returncode != 0 or len(made) != 1:
        raise CheckFailed("the fixture (source app) could not be made\n"
                          f"exit {fixture.returncode}\n{_ascii(fixture.stdout)[-3000:]}\n{_ascii(fixture.stderr)[-3000:]}")
    backup = json.loads(made[0][len("FIXTURE "):])["backup"]
    db = work / "live.db"
    if db.read_bytes()[:16] == b"SQLite format 3\x00":
        raise CheckFailed("the fixture database is not encrypted")

    what = "key check, the right key"
    result, detail = _key_check(engine, work, KEY, what)
    if result != "opens":
        raise CheckFailed(f"{what}: expected 'opens', got {result!r}\n{detail}")
    passed.append(what)

    what = "key check, another key"
    before = _footprint(db)
    result, detail = _key_check(engine, work, OTHER_KEY, what)
    if result != "not_a_database":
        raise CheckFailed(f"{what}: expected 'not_a_database', got {result!r}\n{detail}")
    if _footprint(db) != before:
        raise CheckFailed(f"{what}: the database changed ({before} -> {_footprint(db)})\n{detail}")
    passed.append(what)

    what = "startup restore, find"
    answer, detail = _restore(engine, work, "find", what)
    if answer.get("result") != "found" or (answer.get("backup") or {}).get("filename") != backup:
        raise CheckFailed(f"{what}: expected 'found' naming {backup}, got {answer!r}\n{detail}")
    passed.append(what)

    what = "startup restore, run"
    answer, detail = _restore(engine, work, "run", what, backup)
    kept = answer.get("pre_restore_backup")
    if answer.get("result") != "restored" or not kept or not (work / "backups" / kept).is_file():
        raise CheckFailed(f"{what}: expected 'restored' with its Before-a-restore backup, got {answer!r}\n{detail}")
    passed.append(what)

    what = "key check, the restored database"
    result, detail = _key_check(engine, work, KEY, what)
    if result != "opens":
        raise CheckFailed(f"{what}: expected 'opens', got {result!r}\n{detail}")
    passed.append(what)
    return passed


def main() -> int:
    global STEP_TIMEOUT_SECONDS
    if sys.argv[1:] == ["--make-fixture"]:
        make_fixture()
        return 0
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--work", help="a NEW or empty folder for the throwaway install")
    parser.add_argument("--timeout", type=int, default=STEP_TIMEOUT_SECONDS,
                        help="seconds each engine run may take (default %(default)s)")
    parser.add_argument("engine", nargs=argparse.REMAINDER, help="the engine command line")
    args = parser.parse_args()
    STEP_TIMEOUT_SECONDS = args.timeout
    if not args.engine:
        parser.error("name the engine: the frozen binary, or <python> run_server.py")
    # The engine runs with its cwd in the work folder, so a relative path to a file
    # (`./dist/mm-backend/mm-backend`, `run_server.py`) is made absolute first — by
    # `abspath`, never `resolve()`, which follows a venv's `python` symlink out of the venv.
    engine = [os.path.abspath(a) if Path(a).is_file() else a for a in args.engine]
    if args.work:
        work = Path(args.work).resolve()
        work.mkdir(parents=True, exist_ok=True)
        if any(work.iterdir()):
            parser.error(f"--work must be new or empty: {work}")
    else:
        work = Path(tempfile.mkdtemp(prefix="mm-frozen-modes-"))
    print(f"engine: {' '.join(engine)}\nwork:   {work}", flush=True)
    try:
        passed = check(engine, work)
    except CheckFailed as exc:
        print(f"FAIL {exc}", flush=True)
        return 1
    for what in passed:
        print(f"  ok  {what}", flush=True)
    print(f"OK frozen modes: all {len(passed)} checks passed (the key check and the startup restore, #1935)",
          flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
