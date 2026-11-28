"""#1743 — when another program holds the engine's port, the crash dialog says so.

The shell refuses at once a program that answers 200 without the token's proof. A program
that answers anything else (404, 401, a trickle) is retried, and the engine — which binds
only after its whole startup — then fails to bind: uvicorn logs the OSError and exits 1,
with no marker line, so the dialog read "the local engine exited unexpectedly".
`run_server.py` (the file PyInstaller freezes) now reports it as a `PortInUseError`.

Entered at the MOUTH (#747): `run_server.py` in a child process, with a real listener.
"""
import os
import re
import socket
import subprocess
import sys
from pathlib import Path

from app.startup_errors import (
    MM_FATAL_PREFIX,
    FatalStartupError,
    PortInUseError,
    fatal_startup_message,
    port_in_use_message,
)

BACKEND = Path(__file__).resolve().parents[1]


def _env(tmp_path, port):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("MM_")}
    env.update(
        MM_DATABASE_PATH=str(tmp_path / "x.db"), MM_DATA_DIR=str(tmp_path / "data"),
        MM_BACKUP_DIR=str(tmp_path / "backups"), MM_PORT=str(port),
    )
    return env


def _fatal_lines(stderr: bytes) -> list[str]:
    return [line for line in stderr.decode("utf-8").splitlines() if MM_FATAL_PREFIX in line]


def test_a_port_another_program_holds_is_reported_on_the_marker_line(tmp_path):
    holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.bind(("127.0.0.1", 0))
    holder.listen(1)
    port = holder.getsockname()[1]
    try:
        r = subprocess.run([sys.executable, "run_server.py"], cwd=BACKEND, env=_env(tmp_path, port),
                           capture_output=True, timeout=180)
    finally:
        holder.close()
    assert r.returncode != 0
    lines = _fatal_lines(r.stderr)
    assert len(lines) == 1, r.stderr.decode("utf-8")[-2000:]
    assert lines[0].endswith(port_in_use_message(port))


def _run_main_with_uvicorn_exiting(code, monkeypatch, capsys):
    """`run_server.main()` in-process, with uvicorn replaced by a stub that exits `code` and
    the port reported held. Nothing is patched in `app.*`: `app.main` imports
    `emit_fatal_startup` by name, so a patch active when it first imports would outlive this
    test (it did, and silenced `test_startup_fatal.py`'s lifespan test after it)."""
    import app.main  # noqa: F401 — imported BEFORE any stub, so no app module binds one
    import run_server

    class _Stub:
        @staticmethod
        def run(*a, **k):
            raise SystemExit(code)

    monkeypatch.setattr(run_server, "_port_taken", lambda port: True)
    monkeypatch.setitem(sys.modules, "uvicorn", _Stub)
    monkeypatch.setenv("MM_PORT", "51234")
    capsys.readouterr()
    try:
        run_server.main()
    except SystemExit as exc:
        assert exc.code == code, "the exit code must pass through unchanged"
    return _fatal_lines(capsys.readouterr().err.encode("utf-8"))


def test_a_clean_exit_says_nothing(monkeypatch, capsys):
    """Only a FAILED run with the port held is reported: a normal stop is not a fatal."""
    assert _run_main_with_uvicorn_exiting(0, monkeypatch, capsys) == []


def test_a_failed_run_with_the_port_held_says_so_and_keeps_its_exit_code(monkeypatch, capsys):
    lines = _run_main_with_uvicorn_exiting(1, monkeypatch, capsys)
    assert len(lines) == 1 and lines[0].endswith(port_in_use_message(51234))


def test_port_taken_sees_a_listener_and_a_free_port():
    import run_server

    holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.bind(("127.0.0.1", 0))
    holder.listen(1)
    port = holder.getsockname()[1]
    try:
        assert run_server._port_taken(port) is True
    finally:
        holder.close()
    free = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    free.bind(("127.0.0.1", 0))
    port = free.getsockname()[1]
    free.close()
    assert run_server._port_taken(port) is False


def test_the_message_is_guidance_shown_verbatim():
    assert issubclass(PortInUseError, FatalStartupError)
    text = port_in_use_message(51234)
    assert fatal_startup_message(PortInUseError(text)) == text
    assert re.search(r"port 51234", text) and "start Mixed Measures again" in text
    assert "\n" not in text


def test_the_two_halves_say_the_same_thing():
    """The shell's words (a program answered without the proof) and the engine's (the port
    was held) end on the same remedy, so the researcher reads one instruction."""
    js = (BACKEND.parent / "electron" / "backend-process.js").read_text(encoding="utf-8")
    assert "'Quit, then start Mixed Measures again: it will choose a different port.'" in js
    assert port_in_use_message(1).endswith("Quit, then start Mixed Measures again: it will choose a different port.")
