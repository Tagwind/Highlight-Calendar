#!/usr/bin/env python3
"""
Print the schema of the Flask app's SQLite database.

First a list of every table, then each table's columns, foreign keys and indexes.

    python db_schema.py                 # uses calendar.db next to this script
    python db_schema.py --sql           # also print each table's CREATE TABLE statement
    python db_schema.py --db other.db   # a different database file

The database is opened read-only, so this can't change anything.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

DEFAULT_DB = Path(__file__).resolve().parent.parent / "calendar.db"


def connect_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        sys.exit(f"Database not found: {path}")
    conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def render(headers: list[str], rows: list[list[str]], indent: str = "  ") -> str:
    """A plain-text table with each column as wide as its widest cell."""
    widths = [max(len(str(c)) for c in col) for col in zip(headers, *rows)]
    line = lambda cells: indent + "  ".join(str(c).ljust(w) for c, w in zip(cells, widths)).rstrip()
    rule = indent + "  ".join("-" * w for w in widths)
    return "\n".join([line(headers), rule, *(line(r) for r in rows)])


def table_names(conn: sqlite3.Connection) -> list[str]:
    cur = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    return [r["name"] for r in cur]


def describe_table(conn: sqlite3.Connection, name: str, show_sql: bool) -> str:
    out = []
    count = conn.execute(f"SELECT COUNT(*) FROM {quote(name)}").fetchone()[0]
    title = f"{name}  ({count} {'row' if count == 1 else 'rows'})"
    out += [title, "=" * len(title), ""]

    indexes = list(conn.execute(f"PRAGMA index_list({quote(name)})"))
    unique_cols = set()
    for ix in indexes:
        if ix["unique"]:
            cols = [c["name"] for c in conn.execute(f"PRAGMA index_info({quote(ix['name'])})")]
            if len(cols) == 1:
                unique_cols.add(cols[0])

    rows = []
    for c in conn.execute(f"PRAGMA table_info({quote(name)})"):
        flags = []
        if c["pk"]:
            flags.append("PK")
        if c["notnull"]:
            flags.append("NOT NULL")
        if c["name"] in unique_cols and not c["pk"]:
            flags.append("UNIQUE")
        rows.append([c["name"], c["type"] or "-", ", ".join(flags) or "-",
                     "-" if c["dflt_value"] is None else c["dflt_value"]])
    out += ["Columns:", render(["name", "type", "constraints", "default"], rows)]

    fks = list(conn.execute(f"PRAGMA foreign_key_list({quote(name)})"))
    if fks:
        fk_rows = [[f["from"], f"{f['table']}.{f['to']}", f["on_update"], f["on_delete"]] for f in fks]
        out += ["", "Foreign keys:", render(["column", "references", "on update", "on delete"], fk_rows)]

    if indexes:
        ix_rows = []
        for ix in indexes:
            cols = [c["name"] for c in conn.execute(f"PRAGMA index_info({quote(ix['name'])})")]
            ix_rows.append([ix["name"], ", ".join(str(c) for c in cols), "yes" if ix["unique"] else "no"])
        out += ["", "Indexes:", render(["name", "columns", "unique"], ix_rows)]

    if show_sql:
        sql = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone()[0]
        out += ["", "SQL:", *("  " + line for line in sql.splitlines())]
    return "\n".join(out)


def main() -> None:
    parser = argparse.ArgumentParser(description="Print the schema of the Flask app's SQLite database.")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help=f"database file (default: {DEFAULT_DB})")
    parser.add_argument("--sql", action="store_true", help="also print each table's CREATE TABLE statement")
    args = parser.parse_args()

    conn = connect_readonly(args.db)
    names = table_names(conn)

    print(f"Database: {args.db}")
    print(f"\nTables ({len(names)})")
    print("-" * 20)
    for n in names:
        print(f"  {n}")

    for n in names:
        print("\n")
        print(describe_table(conn, n, args.sql))
    conn.close()


if __name__ == "__main__":
    main()
