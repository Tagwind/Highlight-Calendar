#!/usr/bin/env python3
"""
Print the rows of one table in the Flask app's SQLite database.

    python db_rows.py events                 # every row
    python db_rows.py events -n 20           # only the first 20 rows
    python db_rows.py events --last -n 20    # the last 20 rows instead
    python db_rows.py events --width 0       # don't shorten long values
    python db_rows.py events --db other.db   # a different database file

Long values are shortened to fit (--width, default 40). Token columns are hidden unless you pass
--show-secrets. The database is opened read-only, so this can't change anything.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

DEFAULT_DB = Path(__file__).resolve().parent.parent / "calendar.db"
SECRET_HINTS = ("token", "secret", "password")


def quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def connect_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        sys.exit(f"Database not found: {path}")
    conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def cell(value, column: str, width: int, show_secrets: bool) -> str:
    if value is None:
        return "NULL"
    if value and not show_secrets and any(h in column.lower() for h in SECRET_HINTS):
        return "<hidden>"
    if isinstance(value, bytes):
        return f"<blob {len(value)} bytes>"
    text = str(value).replace("\r", " ").replace("\n", " ")
    if width and len(text) > width:
        text = text[: width - 1] + "…"
    return text


def positive_int(text: str) -> int:
    n = int(text)
    if n < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return n


def main() -> None:
    parser = argparse.ArgumentParser(description="Print the rows of one table in the Flask app's SQLite database.")
    parser.add_argument("table", help="table name")
    parser.add_argument("-n", "--max-rows", type=positive_int, help="print at most this many rows (default: all)")
    parser.add_argument("--last", action="store_true", help="with -n: take the last rows instead of the first")
    parser.add_argument("--width", type=int, default=40, help="longest value to print, 0 for no limit (default: 40)")
    parser.add_argument("--show-secrets", action="store_true", help="print token and secret columns")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help=f"database file (default: {DEFAULT_DB})")
    args = parser.parse_args()

    conn = connect_readonly(args.db)
    tables = [r["name"] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    if args.table not in tables:
        sys.exit(f"No table named '{args.table}'. Tables: {', '.join(tables)}")

    table = quote(args.table)
    total = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    query = f"SELECT * FROM {table}"
    if args.max_rows:
        query = f"SELECT * FROM ({query} ORDER BY rowid DESC LIMIT {args.max_rows}) ORDER BY rowid" if args.last \
            else f"{query} ORDER BY rowid LIMIT {args.max_rows}"
    else:
        query += " ORDER BY rowid"
    try:
        cur = conn.execute(query)
    except sqlite3.OperationalError:  # a WITHOUT ROWID table has no rowid
        query = query.replace(" ORDER BY rowid DESC", "").replace(" ORDER BY rowid", "")
        cur = conn.execute(query)
    columns = [d[0] for d in cur.description]
    rows = [[cell(v, c, args.width, args.show_secrets) for v, c in zip(r, columns)] for r in cur]

    print(f"{args.table}: showing {len(rows)} of {total} {'row' if total == 1 else 'rows'}\n")
    if not rows:
        print("(no rows)")
        return
    widths = [max(len(c), *(len(r[i]) for r in rows)) for i, c in enumerate(columns)]
    print("  ".join(c.ljust(w) for c, w in zip(columns, widths)).rstrip())
    print("  ".join("-" * w for w in widths))
    for r in rows:
        print("  ".join(v.ljust(w) for v, w in zip(r, widths)).rstrip())
    conn.close()


if __name__ == "__main__":
    main()
