"""A copy of the database is saved right before a schema migration runs."""

import os
import sqlite3
import time

import pytest

from portf_manager import database as dbmod
from portf_manager.database import DATABASE_VERSION, Database, DatabaseError


def _make_old_db(path, version=DATABASE_VERSION - 1):
    """A current DB stamped one version back: opening it runs the last migration."""
    db = Database(path)
    db.set_setting("marker", "kept")
    raw = sqlite3.connect(path)
    raw.execute("DELETE FROM database_version")
    raw.execute("INSERT INTO database_version (version) VALUES (?)", (version,))
    raw.commit()
    raw.close()


def _version(path):
    raw = sqlite3.connect(path)
    try:
        return raw.execute("SELECT MAX(version) FROM database_version").fetchone()[0]
    finally:
        raw.close()


def test_unset_env_migrates_without_a_copy(tmp_path, monkeypatch):
    monkeypatch.delenv(dbmod.MIGRATION_BACKUP_ENV, raising=False)
    path = str(tmp_path / "portfolio.db")
    _make_old_db(path)
    Database(path)
    assert _version(path) == DATABASE_VERSION


def test_copy_is_taken_before_migrating_and_holds_the_old_version(
    tmp_path, monkeypatch
):
    backups = tmp_path / "bk"
    backups.mkdir()
    path = str(tmp_path / "portfolio.db")
    _make_old_db(path)
    monkeypatch.setenv(dbmod.MIGRATION_BACKUP_ENV, str(backups))
    db = Database(path)
    (copy,) = backups.iterdir()
    v_old = DATABASE_VERSION - 1
    assert copy.name.startswith(f"portfolio.pre-v{v_old}-to-v{DATABASE_VERSION}-")
    assert _version(str(copy)) == v_old  # the copy is the pre-migration state
    assert _version(path) == DATABASE_VERSION
    raw = sqlite3.connect(str(copy))
    assert (
        raw.execute("SELECT value FROM app_settings WHERE key='marker'").fetchone()[0]
        == "kept"
    )
    raw.close()
    assert db.get_setting("marker") == "kept"


def test_no_copy_when_nothing_to_migrate(tmp_path, monkeypatch):
    backups = tmp_path / "bk"
    backups.mkdir()
    monkeypatch.setenv(dbmod.MIGRATION_BACKUP_ENV, str(backups))
    path = str(tmp_path / "portfolio.db")
    Database(path)  # fresh DB: created, not migrated
    Database(path)  # current DB: nothing to do
    assert list(backups.iterdir()) == []


def test_missing_backup_dir_refuses_the_migration(tmp_path, monkeypatch):
    path = str(tmp_path / "portfolio.db")
    _make_old_db(path)
    monkeypatch.setenv(dbmod.MIGRATION_BACKUP_ENV, str(tmp_path / "not-mounted"))
    with pytest.raises(DatabaseError, match="refusing to migrate"):
        Database(path)
    assert _version(path) == DATABASE_VERSION - 1  # untouched
    assert not (tmp_path / "not-mounted").exists()  # never created


def test_keeps_only_the_newest_copies(tmp_path, monkeypatch):
    backups = tmp_path / "bk"
    backups.mkdir()
    now = time.time()
    for i in range(dbmod.MIGRATION_BACKUP_KEEP + 3):
        f = backups / f"portfolio.pre-v{i}-to-v{i + 1}-20260101-0000{i:02d}.db"
        f.write_bytes(b"x")
        os.utime(f, (now - 1000 + i, now - 1000 + i))
    other = backups / "unrelated.db"
    other.write_bytes(b"y")
    path = str(tmp_path / "portfolio.db")
    _make_old_db(path)
    monkeypatch.setenv(dbmod.MIGRATION_BACKUP_ENV, str(backups))
    Database(path)
    copies = sorted(p.name for p in backups.glob("portfolio.pre-v*.db"))
    assert len(copies) == dbmod.MIGRATION_BACKUP_KEEP
    assert not (backups / "portfolio.pre-v0-to-v1-20260101-000000.db").exists()
    assert any(n.startswith(f"portfolio.pre-v{DATABASE_VERSION - 1}-") for n in copies)
    assert other.exists()
