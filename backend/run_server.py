"""PyInstaller entry point for the packaged Mixed Measures backend.

Dev still uses `uvicorn app.main:app`. This script is what the frozen binary runs:
it starts uvicorn programmatically (reload=False, loopback-only) on the port Electron
injects via MM_PORT. See the internal design notes

A gated preflight mode (MM_PREFLIGHT=1) imports the heavy/lazy dependencies the way the
app does at runtime and runs a real scipy computation, then exits — proving those deps
survived freezing without standing up the full API.

🔴 **RUN IT IN CI AND BY HAND — this mode existed from packaging P0 and had ZERO callers
until 2026-08-30.** It imports `scipy.stats` and executes a t-test, so it would have failed
the v1.3.2 and v1.4.0 builds on the spot; instead #858 shipped twice and was found by a
hand-run smoke four days after release. A capability nothing invokes is not a guard. It now
runs as a step in `release.yml`'s frozen-bundle smoke, and `RELEASING` §4b names it as a
hand-runnable check against an extracted build:

    MM_PREFLIGHT=1 ./dist/mm-backend/mm-backend

The module list is single-sourced in `lazy_native_imports.py` — see that file for why the
list, not scipy, is the actual defect this guards.
"""
import os
import sys


def _preflight() -> None:
    """Prove the lazy/native deps bundled correctly, inside the frozen bundle."""
    import json

    from lazy_native_imports import run_probes

    results = run_probes()
    failures = [(name, status) for name, status in results if status != "ok"]

    # Human-readable first: this is run by hand at RELEASING §4b, against an extracted
    # build, by someone deciding whether to publish.
    for name, status in results:
        print(f"  {'ok  ' if status == 'ok' else 'FAIL'}  {name}"
              + ("" if status == "ok" else f"  - {status}"), flush=True)
    # Machine-readable second, on one line, so CI and scripts need no parsing of the above.
    print("PREFLIGHT_RESULT " + json.dumps(dict(results)), flush=True)

    # 🔴 THIS OUTPUT IS ASCII-ONLY, DELIBERATELY (v1.5.0 cut, 2026-09-02). The frozen
    # Windows interpreter writes **cp1252**, so a `✅` here raises UnicodeEncodeError
    # from `print` itself — AFTER every probe has passed — and the gate exits 1 on a
    # perfectly good bundle. It shipped that way in the step's first release run: all
    # 21 probes reported `ok` and the Windows leg still failed, on the success line.
    # Both summaries were affected, so on Windows this mode could never report
    # ANYTHING correctly — a pass died on `✅`, a real failure died on `❌` before
    # reaching `sys.exit(2)`, and both surfaced as a bare exit 1.
    #
    # ⚠️ Do NOT "fix" this with PYTHONIOENCODING — that is #762 exactly: the frozen
    # interpreter ignores it (measured; `sys.stderr.encoding` stays cp1252 with the
    # variable set in the child's environ). The writer owns its encoding, so either
    # write UTF-8 bytes to `sys.stdout.buffer` as `startup_errors._write_marker_line`
    # does, or — as here, where the text is ours and carries no user data — keep it
    # ASCII. Same family as #409's ban on emoji glyphs in the UI: an ornament that
    # the destination cannot render is a defect, not a decoration.
    if failures:
        print(f"\nFAILED preflight: {len(failures)} of {len(results)} probes failed - the frozen "
              f"bundle is missing a dependency it needs at runtime (#858). Add it to "
              f"lazy_native_imports.LAZY_NATIVE_IMPORTS and/or collect it in "
              f"mixedmeasures.spec.", flush=True)
        sys.exit(2)
    print(f"\nOK preflight: all {len(results)} probes passed (imports + a real scipy "
          f"computation).", flush=True)
    sys.exit(0)


def main() -> None:
    if os.environ.get("MM_PREFLIGHT") == "1":
        _preflight()
        return

    import uvicorn
    from app.startup_errors import emit_fatal_startup

    # #1200: a failure while IMPORTING the app — a setting of the wrong kind
    # (`config.SettingsError`), an engine that cannot be built — happens before the
    # lifespan's report exists, so it reached the crash dialog as "the local engine
    # exited unexpectedly". Reported here the lifespan's way: marked, then re-raised.
    try:
        from app.main import app
    except Exception as exc:
        emit_fatal_startup(exc)
        raise

    port = int(os.environ.get("MM_PORT", "8000"))
    try:
        uvicorn.run(app, host="127.0.0.1", port=port, reload=False, log_level="info")
    except SystemExit as exc:
        # #1743: uvicorn binds only after the lifespan, and on a bind failure it logs the
        # OSError and exits 1 — no marker line, so the dialog said only "exited
        # unexpectedly". If the port is held now, that is why: say so, then exit as before.
        if exc.code not in (0, None) and _port_taken(port):
            from app.startup_errors import PortInUseError, port_in_use_message
            emit_fatal_startup(PortInUseError(port_in_use_message(port)))
        raise


def _port_taken(port: int) -> bool:
    """Can anything else be holding 127.0.0.1:<port>? A plain bind, no SO_REUSEADDR (on
    Windows that option would let this bind succeed over a listener)."""
    import socket

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.bind(("127.0.0.1", port))
    except OSError:
        return True
    finally:
        probe.close()
    return False


if __name__ == "__main__":
    main()
