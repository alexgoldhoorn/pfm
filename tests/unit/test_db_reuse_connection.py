"""Database.reuse_connection(): one shared connection per thread in a block."""

import threading

import pytest

from portf_manager.database import Database, DatabaseError


@pytest.fixture
def db(tmp_path):
    return Database(str(tmp_path / "reuse.db"))


def test_get_connection_opens_a_new_connection_outside_the_block(db):
    with db.get_connection() as a:
        pass
    with db.get_connection() as b:
        pass
    assert a is not b


def test_block_hands_out_one_connection_and_closes_it_after(db):
    with db.reuse_connection():
        with db.get_connection() as a:
            a.execute("SELECT 1").fetchone()
        with db.get_connection() as b:
            b.execute("SELECT 1").fetchone()
        assert a is b
    # closed once the block ends
    with pytest.raises(Exception):
        a.execute("SELECT 1")
    with db.get_connection() as c:
        assert c is not a


def test_nested_blocks_reuse_the_outer_connection(db):
    with db.reuse_connection():
        with db.get_connection() as outer:
            pass
        with db.reuse_connection():
            with db.get_connection() as inner:
                pass
        assert inner is outer
        # still usable after the inner block ended
        with db.get_connection() as again:
            again.execute("SELECT 1").fetchone()
        assert again is outer


def test_reads_inside_the_block_see_committed_writes(db):
    pid = db.get_or_create_portfolio("Example Portfolio", base_currency="EUR")
    with db.reuse_connection():
        assert (
            db.get_or_create_portfolio("Example Portfolio", base_currency="EUR") == pid
        )


def test_error_inside_the_block_raises_database_error_and_keeps_connection(db):
    with db.reuse_connection():
        with pytest.raises(DatabaseError):
            with db.get_connection() as conn:
                conn.execute("SELECT * FROM no_such_table")
        with db.get_connection() as conn2:
            assert conn2 is conn
            assert conn2.execute("SELECT 1").fetchone()[0] == 1


def test_other_threads_get_their_own_connection(db):
    seen = {}

    def worker():
        with db.get_connection() as c:
            seen["thread"] = c

    with db.reuse_connection():
        with db.get_connection() as main_conn:
            pass
        t = threading.Thread(target=worker)
        t.start()
        t.join()
    assert seen["thread"] is not main_conn
