"""#1989 — the preview returns #1936's withdrawal sentence on its own, so "Restore complete"
can say it again.

The preview named the withdrawn participant once, before the act; the restore replaces the
database the withdrawal record lives in, and after the reload nothing in the app says whom to
withdraw again. The client repeats `RestorePreview.withdrawal_warning` on the restored screen
(`RestoreBackupDialog.tsx`); this file pins that the field carries exactly the sentence the
preview puts first, at both of Backup history's doors, and nothing when there is nothing to say.

The fixture is #1936's (`test_restore_withdrawn_1936.py::Site`): a real database with the
app's whole schema, and a withdrawal made the way the withdraw endpoint makes it.
"""

import asyncio

from app.routers import backup as backup_router
from app.schemas.backup import RestorePreview
from app.services.backup import WITHDRAWN_NOT_CHECKED_WARNING
from tests.test_restore_withdrawn_1936 import P07_ALONE, USER, site  # noqa: F401 — the fixture


def test_the_local_door_returns_the_sentence_it_puts_first(site):  # noqa: F811
    before = site.backup()
    site.withdraw(1, "P07")
    preview = site.preview(before)
    assert preview.withdrawal_warning == P07_ALONE
    assert preview.warnings[0] == preview.withdrawal_warning


def test_the_upload_door_returns_it_too(site):  # noqa: F811
    before = site.backup()
    site.withdraw(1, "P07")
    payload = before.read_bytes()

    class _Upload:
        filename = "picked.mmbackup"
        _chunks = [payload, b""]

        async def read(self, n):
            return self._chunks.pop(0)

    with site.factory() as s:
        preview = asyncio.run(backup_router.backup_validate(file=_Upload(), user=USER, db=s))
    assert preview.withdrawal_warning == P07_ALONE


def test_nothing_to_say_is_none_beside_other_warnings(site, monkeypatch):  # noqa: F811
    """The field is the withdrawal sentence only — never another warning (here the disk-space
    one), which the restored screen must not repeat as if it were about a person."""
    monkeypatch.setattr(backup_router, "_free_bytes_where_a_restore_unpacks", lambda: 1)
    preview = site.preview(site.backup())
    assert len(preview.warnings) == 1 and "free" in preview.warnings[0]
    assert preview.withdrawal_warning is None


def test_a_backup_from_after_the_withdrawal_carries_none(site):  # noqa: F811
    site.withdraw(1, "P07")
    assert site.preview(site.backup()).withdrawal_warning is None


def test_what_could_not_be_checked_is_carried_too(site):  # noqa: F811
    """The not-checked sentence is as actionable after the restore as before it."""
    before = site.backup()
    site.withdraw(1, "P07")
    with site.engine.begin() as conn:
        conn.exec_driver_sql("DROP TABLE removal_tombstones")
    assert site.preview(before).withdrawal_warning == WITHDRAWN_NOT_CHECKED_WARNING


def test_the_field_is_on_the_wire():
    """Declared on the response model, so FastAPI serialises it (`extra='ignore'` would drop
    an undeclared key in production, #855)."""
    assert "withdrawal_warning" in RestorePreview.model_fields
