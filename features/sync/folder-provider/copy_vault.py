"""Manually copy one opaque vault between private local test-provider folders."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import re
import runpy
import sqlite3
import stat

# Reuse the provider's exact schema and limits without starting its HTTP server.
provider = runpy.run_path(str(Path(__file__).resolve().parents[1] / "test-provider/server.py"))
DATABASE = "ciphertext.sqlite"


def check_private(path, directory=False):
    if path.resolve(strict=True) != path:
        raise ValueError("Use a direct path without symbolic links")
    info = path.lstat()
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Use owner-only folders and files")
    if directory:
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError("Expected a directory")
    elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Expected a private regular database without links")


def connect(folder, mode):
    check_private(folder, directory=True)
    path = folder / DATABASE
    check_private(path)
    # The provider uses rollback journals. Never recover or follow a stray
    # journal in a transferred folder. Require a clean, stopped provider.
    for suffix in ("-journal", "-wal", "-shm"):
        if os.path.lexists(str(path) + suffix):
            raise ValueError("SQLite side file present. Stop or recover the provider first")
    connection = sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True)
    connection.execute("PRAGMA trusted_schema=OFF")
    connection.execute("PRAGMA foreign_keys=ON")
    return connection


def copy_vault(source, destination, vault, create):
    if not provider["UUID"].fullmatch(vault):
        raise ValueError("Expected a lowercase vault UUID")
    with closing(connect(source, "ro")) as reader:
        # Pin metadata, head and every retained object to one SQLite snapshot.
        reader.execute("BEGIN")
        row = reader.execute("SELECT name FROM vaults WHERE id=?", (vault,)).fetchone()
        if not row or not reader.execute(
            "SELECT 1 FROM objects WHERE vault=? AND id='head'", (vault,)
        ).fetchone():
            raise ValueError("Vault missing or has no published head")
        name = row[0]
        if not isinstance(name, str) or not name.strip() or len(name.encode()) > 256:
            raise ValueError("Invalid vault name")
        if create:
            check_private(destination.parent, directory=True)
            destination.mkdir(mode=0o700)
            provider["Store"](destination / DATABASE)
        with closing(connect(destination, "rw")) as writer, writer:
            writer.execute("BEGIN IMMEDIATE")
            if writer.execute("SELECT 1 FROM vaults WHERE id=?", (vault,)).fetchone():
                raise ValueError("Destination already contains this vault")
            writer.execute("INSERT INTO vaults (id, name) VALUES (?, ?)", (vault, name))
            # Reject oversized blobs before materializing them in Python.
            rows = reader.execute("""
                SELECT id, revision, epoch,
                       CASE WHEN typeof(data)='blob' AND length(data) BETWEEN 1 AND ?
                            THEN data END
                FROM objects WHERE vault=?
            """, (provider["MAX_BYTES"], vault))
            for key, revision, epoch, data in rows:
                if (not isinstance(key, str) or not provider["OBJECT"].fullmatch(key)
                        or not isinstance(revision, str) or not re.fullmatch(r'"[0-9a-f]{32}"', revision)
                        or epoch is not None and (not isinstance(epoch, int) or not 0 <= epoch <= 2147483647)
                        or data is None):
                    raise ValueError("Invalid provider object")
                writer.execute(
                    "INSERT INTO objects (vault, id, revision, data, epoch) VALUES (?, ?, ?, ?, ?)",
                    (vault, key, revision, data, epoch),
                )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--destination", required=True, type=Path)
    parser.add_argument("--vault", required=True)
    parser.add_argument("--create", action="store_true", help="Create a new snapshot folder")
    args = parser.parse_args()
    if os.name != "posix":
        parser.error("Requires POSIX ownership and permissions")
    try:
        copy_vault(args.source.absolute(), args.destination.absolute(), args.vault, args.create)
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.error(str(error))
    print("Copied one vault. Native authentication is still required.")
