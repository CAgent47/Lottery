# ---------------------------------------------------------------------------
# A1 Lucky Spin — SQLite persistence layer
# ---------------------------------------------------------------------------

import json
import os
import sqlite3
import time

from core.config import POOCH
from core.wheel import DEFAULT_POOCH_COLORS, DEFAULT_WHEEL_ITEMS


SQLITE_MAGIC = b"SQLite format 3\x00"
BACKUP_FORMAT = "a1-luckyspin-backup"
BAD_FILE = "این فایل، بکاپ برنامهٔ گردونه شانس A1 نیست."


class LotteryDatabase:

    EXTRA_COLUMNS = {
        "first_name": "TEXT",
        "last_name": "TEXT",
        "phone": "TEXT",
        "played_at": "TEXT",
        "purchase_section": "TEXT NOT NULL DEFAULT ''",
    }

    SCHEMA = """
        CREATE TABLE IF NOT EXISTS {name} (
            factorID INTEGER NOT NULL PRIMARY KEY,
            username TEXT,
            first_name TEXT,
            last_name TEXT,
            phone TEXT,
            lottery_check INTEGER NOT NULL DEFAULT 0,
            prize TEXT NOT NULL DEFAULT '%s',
            played_at TEXT,
            purchase_section TEXT NOT NULL DEFAULT ''
        )
    """ % POOCH

    WHEEL_SCHEMA = """
        CREATE TABLE IF NOT EXISTS wheel_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            count INTEGER NOT NULL DEFAULT 1,
            color TEXT,
            color2 TEXT,
            is_pooch INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0
        )
    """

    def __init__(self, database_path):
        self.connection = sqlite3.connect(
            str(database_path), check_same_thread=False, timeout=10
        )
        self.connection.row_factory = sqlite3.Row
        # WAL lets the admin queries (separate connections) and this one
        # read/write at the same time without "database is locked".
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute("PRAGMA busy_timeout=10000")

        self._prepare()

    def _prepare(self):
        """Create / migrate every table. Safe to run again after a restore."""
        self.connection.execute(self.SCHEMA.format(name="lottery"))
        self._add_missing_columns()

        # --- Admin Config Table ---
        self.connection.execute("""
            CREATE TABLE IF NOT EXISTS admin_config (
                key TEXT PRIMARY KEY,
                value TEXT
            )
        """)

        # --- Wheel Items Table ---
        self.connection.execute(self.WHEEL_SCHEMA)

        if self._username_is_unique():
            self._rebuild_table()

        self._seed_wheel_items_if_empty()
        self.connection.commit()

    # --- Backup / restore -------------------------------------------------

    def snapshot_to(self, dest_path):
        """Write a consistent, self-contained copy of the database to
        `dest_path` (works while the app is running, WAL included)."""
        dest = sqlite3.connect(str(dest_path))
        try:
            self.connection.backup(dest)
            # A portable single file: no -wal / -shm side files needed.
            dest.execute("PRAGMA journal_mode=DELETE")
            dest.commit()
        finally:
            dest.close()

    @staticmethod
    def inspect_backup(path):
        """Validate a backup file and return a short summary.
        Raises ValueError (Persian message) when it is not usable."""
        if not os.path.isfile(str(path)):
            raise ValueError("فایل انتخاب‌شده پیدا نشد.")
        try:
            with open(str(path), "rb") as fh:
                head = fh.read(len(SQLITE_MAGIC))
        except OSError:
            raise ValueError("فایل انتخاب‌شده خوانده نشد.")
        if head != SQLITE_MAGIC:                      # JSON backup
            data = LotteryDatabase._read_json_backup(path)
            lottery = data["lottery"]
            return {
                "customers": len(lottery),
                "played": sum(1 for r in lottery
                              if isinstance(r, dict) and r.get("lottery_check") == 1),
                "prizes": len(data.get("wheel_items") or []),
            }
        try:
            conn = sqlite3.connect(str(path))
        except sqlite3.Error:
            raise ValueError("فایل انتخاب‌شده باز نشد.")
        try:
            if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("فایل بکاپ آسیب دیده است.")
            tables = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'")}
            if "lottery" not in tables:
                raise ValueError("این فایل، بکاپ برنامهٔ گردونه شانس A1 نیست.")
            cols = {r[1] for r in conn.execute("PRAGMA table_info(lottery)")}
            if not {"factorID", "lottery_check", "prize"} <= cols:
                raise ValueError("این فایل، بکاپ برنامهٔ گردونه شانس A1 نیست.")
            total, played = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(lottery_check = 1), 0) FROM lottery"
            ).fetchone()
            prizes = 0
            if "wheel_items" in tables:
                prizes = conn.execute("SELECT COUNT(*) FROM wheel_items").fetchone()[0]
            return {"customers": total, "played": played, "prizes": prizes}
        except sqlite3.DatabaseError:
            raise ValueError("فایل انتخاب‌شده یک دیتابیس معتبر نیست.")
        finally:
            conn.close()

    # --- JSON backup (the format the app writes now) ----------------------

    def export_json(self, dest_path):
        """Write ALL data (customers, prizes, wheel layout, admin account)
        into one readable JSON file."""
        self.connection.commit()
        run = self.connection.execute
        data = {
            "format": BACKUP_FORMAT,
            "version": 1,
            "created": time.strftime("%Y-%m-%d %H:%M:%S"),
            "lottery": [dict(r) for r in run("SELECT * FROM lottery ORDER BY factorID")],
            "wheel_items": [dict(r) for r in run(
                "SELECT * FROM wheel_items ORDER BY sort_order, id")],
            "admin_config": {r["key"]: r["value"] for r in run(
                "SELECT key, value FROM admin_config")},
        }
        part = str(dest_path) + ".part"
        with open(part, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=4)
        os.replace(part, str(dest_path))

    @staticmethod
    def _read_json_backup(path):
        try:
            with open(str(path), "r", encoding="utf-8-sig") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            raise ValueError(BAD_FILE)
        if (not isinstance(data, dict) or data.get("format") != BACKUP_FORMAT
                or not isinstance(data.get("lottery"), list)):
            raise ValueError(BAD_FILE)
        return data

    def _restore_json(self, data):
        corrupt = ValueError("فایل بکاپ آسیب دیده است.")
        try:
            lottery = []
            for r in data["lottery"]:
                lottery.append((
                    int(r["factorID"]), r.get("username"), r.get("first_name"),
                    r.get("last_name"), r.get("phone"),
                    int(r.get("lottery_check") or 0), r.get("prize") or POOCH,
                    r.get("played_at"), r.get("purchase_section") or "",
                ))
            wheel = []
            for r in data.get("wheel_items") or []:
                wheel.append((
                    r.get("id"), r["name"], int(r.get("count") or 1),
                    r.get("color"), r.get("color2"),
                    int(r.get("is_pooch") or 0), int(r.get("sort_order") or 0),
                ))
            config = [(str(k), v if v is None else str(v))
                      for k, v in (data.get("admin_config") or {}).items()]
        except (KeyError, TypeError, ValueError, AttributeError):
            raise corrupt

        self.connection.commit()
        try:
            with self.connection:          # all or nothing
                run = self.connection.execute
                run("DELETE FROM lottery")
                run("DELETE FROM wheel_items")
                run("DELETE FROM admin_config")
                self.connection.executemany(
                    "INSERT OR REPLACE INTO lottery (factorID, username, first_name, "
                    "last_name, phone, lottery_check, prize, played_at, "
                    "purchase_section) VALUES (?,?,?,?,?,?,?,?,?)", lottery)
                self.connection.executemany(
                    "INSERT OR REPLACE INTO wheel_items (id, name, count, color, "
                    "color2, is_pooch, sort_order) VALUES (?,?,?,?,?,?,?)", wheel)
                self.connection.executemany(
                    "INSERT OR REPLACE INTO admin_config (key, value) VALUES (?,?)",
                    config)
        except sqlite3.Error:
            raise corrupt

    def restore_from(self, path):
        """Replace ALL data with the contents of the backup file at `path`
        (JSON backup, or an old SQLite .db backup)."""
        info = self.inspect_backup(path)           # raises ValueError
        with open(str(path), "rb") as fh:
            is_sqlite = fh.read(len(SQLITE_MAGIC)) == SQLITE_MAGIC
        if not is_sqlite:
            self._restore_json(self._read_json_backup(path))
            self._prepare()
            return info
        src = sqlite3.connect(str(path))
        try:
            self.connection.commit()
            try:
                src.backup(self.connection)
            except sqlite3.OperationalError:
                # A backup with a different page size can't be copied into a
                # WAL database: leave WAL mode first, then retry once.
                self.connection.execute("PRAGMA journal_mode=DELETE")
                src.backup(self.connection)
        finally:
            src.close()
        # The copy brought the backup's journal mode along; restore ours.
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute("PRAGMA busy_timeout=10000")
        self._prepare()                            # migrate older backups
        return info

    def _add_missing_columns(self):
        existing = {
            row["name"]
            for row in self.connection.execute("PRAGMA table_info(lottery)")
        }
        for column, kind in self.EXTRA_COLUMNS.items():
            if column not in existing:
                self.connection.execute(
                    f"ALTER TABLE lottery ADD COLUMN {column} {kind}"
                )

    def _username_is_unique(self):
        for index in self.connection.execute("PRAGMA index_list(lottery)"):
            if index["unique"]:
                columns = [
                    row["name"]
                    for row in self.connection.execute(
                        f'PRAGMA index_info("{index["name"]}")'
                    )
                ]
                if columns == ["username"]:
                    return True
        return False

    def _rebuild_table(self):
        connection = self.connection

        connection.execute("DROP TABLE IF EXISTS lottery_new")
        connection.execute(self.SCHEMA.format(name="lottery_new"))

        with connection:
            connection.execute(
                """
                INSERT INTO lottery_new
                    (factorID, username, first_name, last_name, phone,
                     lottery_check, prize, played_at, purchase_section)
                SELECT factorID, username, first_name, last_name, phone,
                       COALESCE(lottery_check, 0),
                       COALESCE(prize, ?),
                       played_at,
                       COALESCE(purchase_section, '')
                FROM lottery
                """,
                (POOCH,),
            )
            connection.execute("DROP TABLE lottery")
            connection.execute("ALTER TABLE lottery_new RENAME TO lottery")

    def get_invoice(self, factor_id):
        return self.connection.execute(
            """
            SELECT factorID, username, first_name, last_name,
                   phone, lottery_check, prize, played_at, purchase_section
            FROM lottery
            WHERE factorID = ?
            """,
            (factor_id,),
        ).fetchone()

    def register_invoice(self, first_name, last_name, phone, factor_id,
                         purchase_section=""):
        row = self.get_invoice(factor_id)
        full_name = f"{first_name} {last_name}"

        if row is not None and row["phone"] and row["phone"] != phone:
            raise ValueError(
                "این شمارهٔ فاکتور قبلاً برای مشتری دیگری ثبت شده است."
            )

        # `with connection` commits on success and ROLLS BACK on any error,
        # so a failed write can never leave the database locked.
        with self.connection:
            if row is None:
                self.connection.execute(
                    """
                    INSERT INTO lottery
                        (factorID, username, first_name, last_name,
                         phone, lottery_check, prize, purchase_section)
                    VALUES (?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (factor_id, full_name, first_name, last_name, phone,
                     POOCH, purchase_section),
                )
            elif not row["phone"]:
                self.connection.execute(
                    """
                    UPDATE lottery
                    SET username = ?, first_name = ?, last_name = ?, phone = ?,
                        purchase_section = ?
                    WHERE factorID = ?
                    """,
                    (full_name, first_name, last_name, phone,
                     purchase_section, factor_id),
                )
            elif not row["lottery_check"]:
                # Re-entering before the spin lets the customer correct the section.
                self.connection.execute(
                    "UPDATE lottery SET purchase_section = ? WHERE factorID = ?",
                    (purchase_section, factor_id),
                )

        return self.get_invoice(factor_id)

    def mark_as_played(self, factor_id, prize):
        with self.connection:
            cursor = self.connection.execute(
                """
                UPDATE lottery
                SET prize = ?, lottery_check = 1,
                    played_at = datetime('now', 'localtime')
                WHERE factorID = ? AND lottery_check = 0
                """,
                (prize, factor_id),
            )
        return cursor.rowcount == 1

    # --- Admin Methods ---

    def get_admin_config(self, key):
        row = self.connection.execute(
            "SELECT value FROM admin_config WHERE key = ?", (key,)
        ).fetchone()
        return row["value"] if row else None

    def set_admin_config(self, key, value):
        with self.connection:
            self.connection.execute(
                "INSERT INTO admin_config (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    # --- Wheel Items Methods ---

    def _insert_default_items(self):
        for i, item in enumerate(DEFAULT_WHEEL_ITEMS):
            self.connection.execute(
                """INSERT INTO wheel_items
                   (name, count, color, color2, is_pooch, sort_order)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    item["name"],
                    item["count"],
                    item.get("color"),
                    item.get("color2"),
                    int(item.get("is_pooch", 0)),
                    i,
                ),
            )

    def _seed_wheel_items_if_empty(self):
        count = self.connection.execute(
            "SELECT COUNT(*) FROM wheel_items"
        ).fetchone()[0]
        if count > 0:
            return
        self._insert_default_items()

    def reset_wheel_items(self):
        """Replace every prize with the A1 default wheel (one transaction)."""
        with self.connection:
            self.connection.execute("DELETE FROM wheel_items")
            self._insert_default_items()

    def get_wheel_items(self):
        rows = self.connection.execute(
            "SELECT * FROM wheel_items ORDER BY sort_order, id"
        ).fetchall()
        return [dict(r) for r in rows]

    def add_wheel_item(self, name, count, color):
        """Insert a non-pooch item. Raises sqlite3.IntegrityError on name clash."""
        max_order = self.connection.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM wheel_items"
        ).fetchone()[0]
        with self.connection:
            cur = self.connection.execute(
                """INSERT INTO wheel_items (name, count, color, is_pooch, sort_order)
                   VALUES (?, ?, ?, 0, ?)""",
                (name, count, color, max_order + 1),
            )
        return cur.lastrowid

    def update_wheel_item(self, item_id, *, name=None, count=None,
                          color=None, color2=None):
        fields, values = [], []
        if name is not None:
            fields.append("name = ?");       values.append(name)
        if count is not None:
            fields.append("count = ?");      values.append(count)
        if color is not None:
            fields.append("color = ?");      values.append(color)
        if color2 is not None:
            fields.append("color2 = ?");     values.append(color2)
        if not fields:
            return True
        values.append(item_id)
        with self.connection:
            cur = self.connection.execute(
                f"UPDATE wheel_items SET {', '.join(fields)} WHERE id = ?", values
            )
        return cur.rowcount == 1

    def delete_wheel_item(self, item_id):
        """Delete a wheel item — the pooch row is protected."""
        with self.connection:
            cur = self.connection.execute(
                "DELETE FROM wheel_items WHERE id = ? AND is_pooch = 0", (item_id,)
            )
        return cur.rowcount == 1

    def close(self):
        self.connection.close()

