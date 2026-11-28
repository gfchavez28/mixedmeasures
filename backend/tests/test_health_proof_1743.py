"""#1743 — /health proves the engine holds this launch's token, without the token travelling.

The desktop shell checks its saved port is free and lets it go; the engine binds it only
after its whole startup. Another program listening there in that gap used to pass the
startup probe (any 200) and get the app window and the per-launch token. Now the shell
sends a random challenge and accepts only HMAC-SHA256(token, "mm-health-proof:" + challenge).

The expected value below was computed by `openssl`, independently of both implementations:

    printf '%s' 'mm-health-proof:00112233445566778899aabbccddeeff' \
      | openssl dgst -sha256 -hmac '0123…cdef' -r

`electron/backend-process.test.js` pins the shell's half to the same vector.
"""
import asyncio
import json
import re
from pathlib import Path

from starlette.testclient import TestClient

import app.main as app_main
from app.database import Base, engine

TOKEN = "0123456789abcdef" * 4  # gitleaks:allow -- a published test vector, not a credential (#1794)
CHALLENGE = "00112233445566778899aabbccddeeff"
EXPECTED = "abc14843129e26d8a0cc954ebc14fe24778905a63f5b660ad051e407a49a7d55"


def _body(challenge):
    response = asyncio.run(app_main.health_check(challenge))
    return json.loads(response.body)


def test_the_proof_matches_the_openssl_vector():
    assert app_main.health_proof(TOKEN, CHALLENGE) == EXPECTED


def test_a_packaged_engine_answers_a_challenge_with_its_proof(monkeypatch):
    monkeypatch.setattr(app_main, "_LOOPBACK_TOKEN", TOKEN)
    assert _body(CHALLENGE)["proof"] == EXPECTED


def test_the_challenge_arrives_as_a_query_parameter(monkeypatch):
    """Through the real routing, as the shell sends it — not only by direct call."""
    monkeypatch.setattr(app_main, "_LOOPBACK_TOKEN", TOKEN)
    Base.metadata.create_all(bind=engine)
    with TestClient(app_main.app, raise_server_exceptions=False) as c:
        resp = c.get(f"/health?challenge={CHALLENGE}")
    assert resp.status_code in (200, 503)
    assert resp.json()["proof"] == EXPECTED


def test_no_challenge_no_proof(monkeypatch):
    monkeypatch.setattr(app_main, "_LOOPBACK_TOKEN", TOKEN)
    assert "proof" not in _body(None)


def test_no_token_no_proof(monkeypatch):
    """Dev uvicorn and the test suite run without a token: nothing to prove, nothing sent."""
    monkeypatch.setattr(app_main, "_LOOPBACK_TOKEN", "")
    assert "proof" not in _body(CHALLENGE)


def test_the_engine_signs_only_a_challenge_shaped_like_the_shells(monkeypatch):
    """16 random bytes as lowercase hex. The engine must not sign words a caller chose."""
    monkeypatch.setattr(app_main, "_LOOPBACK_TOKEN", TOKEN)
    for bad in (
        "",
        CHALLENGE[:-1],                 # 31
        CHALLENGE + "0",                # 33
        CHALLENGE.upper(),
        "g" * 32,
        CHALLENGE + "\n",
        "mm-health-proof:" + CHALLENGE,
    ):
        assert "proof" not in _body(bad), bad


def test_the_proof_depends_on_the_token_and_the_challenge():
    other_token = "f" * 64
    other_challenge = "ff" * 16
    assert app_main.health_proof(other_token, CHALLENGE) != EXPECTED
    assert app_main.health_proof(TOKEN, other_challenge) != EXPECTED


class TestCrossLanguageContract:
    """Hand-mirrored in `electron/backend-process.js`, like the startup markers."""

    def _js(self) -> str:
        js = Path(__file__).resolve().parents[2] / "electron" / "backend-process.js"
        assert js.exists()
        return js.read_text(encoding="utf-8")

    def test_the_shell_signs_the_same_words(self):
        found = re.search(r"^const HEALTH_PROOF_PREFIX = '([^']*)'", self._js(), re.M)
        assert found and found.group(1) == app_main.HEALTH_PROOF_PREFIX

    def test_the_shell_sends_a_challenge_the_engine_will_sign(self):
        found = re.search(r"randomBytes\((\d+)\)\.toString\('hex'\)", self._js())
        assert found and int(found.group(1)) * 2 == 32
