"""
Application logic shared by the Android WebView bridge and the desktop dev
server. No Kivy imports here, so it is easy to test.

The web UI calls it as  backend.handle(method, params) -> dict.
"""
import logging
import random
import re
import sqlite3
import threading
import hashlib
import json
import secrets
import time
from collections import Counter
from pathlib import Path

from core.config import POOCH
from core.database import LotteryDatabase
from core.utils import digits_only, normalize_phone
from core.wheel import DEFAULT_LAYOUT, DEFAULT_POOCH_COLORS, build_arrangement
from dbmanagement import dbconnect, queries
from purchase.column import SECTIONS as PURCHASE_SECTIONS
from services import BACKUP_PREFIX, default_services

log = logging.getLogger("a1.backend")
_rng = random.SystemRandom()

_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")

# admin_config key that stores the wheel order chosen in the admin panel.
LAYOUT_KEY = "wheel_layout"


def _fail(message):
    return {"ok": False, "error": message}


class Backend:

    PER_PAGE = 10

    def __init__(self, database_path, services=None):
        dbconnect.configure(database_path)
        self.db = LotteryDatabase(database_path)
        self._lock = threading.Lock()
        self._data_dir = Path(database_path).resolve().parent
        # Saving to Downloads / picking a file (Android or desktop).
        self.services = services if services is not None else default_services()

        # Admin Security Variables
        self._admin_sessions = set()
        self._login_attempts = {}
        self._lockout_until = {}

        # Wheel cache — rebuilt on startup and after any admin change.
        self._wheel_cache = None
        self._reload_wheel_cache()

    def close(self):
        self.db.close()

    def handle(self, method, params):
        fn = getattr(self, f"rpc_{method}", None) \
            if isinstance(method, str) and method.isidentifier() else None
        if fn is None or not callable(fn):
            return _fail("درخواست نامعتبر است.")
        try:
            with self._lock:
                return fn(params if isinstance(params, dict) else {})
        except sqlite3.Error:
            log.exception("database error")
            self._safe_rollback()
            return _fail("خطا در پایگاه داده.")
        except Exception:
            log.exception("unexpected error")
            self._safe_rollback()
            return _fail("مشکلی پیش آمد.")

    def _safe_rollback(self):
        """Never leave a half-finished transaction (and its lock) behind."""
        try:
            self.db.connection.rollback()
        except sqlite3.Error:
            pass

    # ---- Wheel cache

    # ---- Wheel layout (order of the sectors) ----------------------------

    def _load_layout(self):
        raw = self.db.get_admin_config(LAYOUT_KEY)
        if not raw:
            return None
        try:
            data = json.loads(raw)
        except ValueError:
            return None
        if not isinstance(data, list):
            return None
        return [str(x) for x in data]

    def _save_layout(self, gifts):
        self.db.set_admin_config(
            LAYOUT_KEY, json.dumps(gifts, ensure_ascii=False)
        )

    def _rename_in_layout(self, old, new):
        layout = self._load_layout()
        if layout:
            self._save_layout([new if n == old else n for n in layout])

    @staticmethod
    def _insert_spread(seq, name):
        """Insert `name` into the circular list, preferring a spot where
        neither neighbour is the same prize."""
        n = len(seq)
        if n == 0:
            return [name]
        good = [i for i in range(n) if seq[i - 1] != name and seq[i] != name]
        i = _rng.choice(good) if good else _rng.randrange(n + 1)
        return seq[:i] + [name] + seq[i:]

    @classmethod
    def _reconcile_layout(cls, saved, counts):
        """Make a saved order match the current prize counts: surplus
        sectors are dropped, missing ones are spread into free spots."""
        used = Counter()
        out = []
        for name in saved:
            if used[name] < counts.get(name, 0):
                out.append(name)
                used[name] += 1
        for name, count in counts.items():
            for _ in range(count - used[name]):
                out = cls._insert_spread(out, name)
        return out

    @staticmethod
    def _count_adjacent_duplicates(gifts):
        n = len(gifts)
        if n < 2:
            return 0
        return sum(1 for i in range(n) if gifts[i] == gifts[(i + 1) % n])

    def _reload_wheel_cache(self, reshuffle=False):
        items = self.db.get_wheel_items()
        counts = {i["name"]: i["count"] for i in items if i["count"] > 0}

        saved = None if reshuffle else self._load_layout()
        if saved is None and not reshuffle:
            # Fresh database: start from the standard A1 order.
            saved = list(DEFAULT_LAYOUT)
        if saved is not None and counts:
            gifts = self._reconcile_layout(saved, counts)
        else:
            gifts = build_arrangement(items)
            if gifts is None:
                log.warning("Wheel arrangement infeasible; using naive order.")
                gifts = []
                for item in items:
                    if item["count"] > 0:
                        gifts.extend([item["name"]] * item["count"])
        # Persist so the wheel keeps the same order across restarts.
        self._save_layout(gifts)

        prize_colors = {
            i["name"]: i["color"]
            for i in items
            if not i["is_pooch"] and i.get("color")
        }

        pooch_row = next((i for i in items if i["is_pooch"]), None)
        if pooch_row and pooch_row.get("color"):
            pooch_colors = [
                pooch_row["color"],
                pooch_row.get("color2") or DEFAULT_POOCH_COLORS[1],
            ]
        else:
            pooch_colors = list(DEFAULT_POOCH_COLORS)

        self._wheel_cache = {
            "gifts": gifts,
            "prize_colors": prize_colors,
            "pooch_colors": pooch_colors,
            "items": items,
        }

    def _valid_prize_names(self):
        return {item["name"] for item in self._wheel_cache["items"]}

    # ---- User RPC methods -----------------------------------------------

    def rpc_config(self, _p):
        cache = self._wheel_cache
        return {
            "ok": True,
            "gifts": cache["gifts"],
            "pooch": POOCH,
            "prizeColors": cache["prize_colors"],
            "poochColors": cache["pooch_colors"],
            "purchaseSections": list(PURCHASE_SECTIONS),
        }

    def rpc_register(self, p):
        invoice, err = self._parse_invoice(p.get("invoice", ""))
        if err:
            return err

        data, err = self._validate_user_fields(p)
        if err:
            return err

        section, err = self._validate_purchase_section(p)
        if err:
            return err

        try:
            row = self.db.register_invoice(
                data["first"], data["last"], data["phone"], invoice, section
            )
        except ValueError as exc:
            return _fail(str(exc))

        if row["lottery_check"] == 1:
            return _fail(
                f"این فاکتور قبلاً استفاده شده است (نتیجه: {row['prize'] or POOCH}). "
                "شمارهٔ فاکتور جدیدی وارد کنید."
            )
        return {
            "ok": True,
            "name": f"{data['first']} {data['last']}",
            "invoice": invoice,
            "purchase_section": section,
        }

    def rpc_spin(self, p):
        invoice = int(digits_only(p.get("invoice", "")) or 0)
        row = self.db.get_invoice(invoice)
        if row is None or row["lottery_check"] == 1:
            return _fail("این فاکتور قبلاً استفاده شده است.")

        gifts = self._wheel_cache["gifts"]
        if not gifts:
            return _fail("گردونه هنوز تنظیم نشده است.")

        index = _rng.randrange(len(gifts))
        prize = gifts[index]
        if not self.db.mark_as_played(invoice, prize):
            return _fail("این فاکتور قبلاً استفاده شده است.")
        return {"ok": True, "index": index, "prize": prize}

    def rpc_exit(self, _p):
        return {"ok": True}

    # ---- Admin Security & Helpers ---------------------------------------

    def _hash_password(self, password, salt=None):
        if salt is None:
            salt = secrets.token_bytes(16)
        pwd_hash = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 100000)
        return salt.hex() + ":" + pwd_hash.hex()

    def _verify_password(self, password, stored):
        salt_hex, hash_hex = stored.split(':')
        salt = bytes.fromhex(salt_hex)
        expected = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 100000)
        return secrets.compare_digest(expected.hex(), hash_hex)

    def _is_admin_locked(self, ip="local"):
        if ip in self._lockout_until:
            if time.time() < self._lockout_until[ip]:
                return True
            del self._lockout_until[ip]
            self._login_attempts[ip] = 0
        return False

    def _record_failed_attempt(self, ip="local"):
        self._login_attempts[ip] = self._login_attempts.get(ip, 0) + 1
        if self._login_attempts[ip] >= 5:
            self._lockout_until[ip] = time.time() + 300
            return True
        return False

    def _check_auth(self, p):
        token = p.get("token")
        return token in self._admin_sessions

    # ---- Shared validation helpers --------------------------------------

    def _parse_invoice(self, raw):
        invoice_raw = digits_only(raw)
        if not invoice_raw:
            return None, _fail("شمارهٔ فاکتور را وارد کنید.")
        invoice = int(invoice_raw) if len(invoice_raw) <= 12 else 0
        if not 0 < invoice < 10 ** 12:
            return None, _fail("شمارهٔ فاکتور باید یک عدد صحیح مثبت باشد.")
        return invoice, None

    def _validate_user_fields(self, p):
        first = " ".join(str(p.get("first", "")).split())[:60]
        last = " ".join(str(p.get("last", "")).split())[:60]
        phone_raw = str(p.get("phone", "")).strip()

        if not (first and last and phone_raw):
            return None, _fail("لطفاً نام، نام خانوادگی و شمارهٔ موبایل را وارد کنید.")

        phone = normalize_phone(phone_raw)
        if phone is None:
            return None, _fail("شمارهٔ موبایل نامعتبر است (نمونه: 09123456789).")

        return {"first": first, "last": last, "phone": phone}, None

    def _validate_purchase_section(self, p, required=True):
        section = " ".join(str(p.get("purchase_section", "")).split())
        if not section:
            if required:
                return None, _fail("لطفاً بخش خرید را انتخاب کنید.")
            return "", None
        if section not in PURCHASE_SECTIONS:
            return None, _fail("بخش خرید انتخاب‌شده معتبر نیست.")
        return section, None

    def _validate_status_prize(self, p, existing_played_at=None, existing_prize=None):
        prize = str(p.get("prize", POOCH))
        # Accept the prize if it is a valid current gift, OR it matches the
        # user's stored prize (handles renaming/deleting gifts safely).
        if prize not in self._valid_prize_names() and prize != existing_prize:
            return None, _fail("جایزهٔ انتخاب‌شده معتبر نیست.")

        try:
            played = int(p.get("played", 0))
            if played not in (0, 1):
                raise ValueError
        except (TypeError, ValueError):
            return None, _fail("وضعیت بازی نامعتبر است.")

        played_at = p.get("played_at")
        if played:
            if played_at:
                played_at = str(played_at)[:30]
            elif existing_played_at:
                played_at = existing_played_at
            else:
                played_at = time.strftime("%Y-%m-%d %H:%M:%S")
        else:
            played_at = None

        return {"prize": prize, "played": played, "played_at": played_at}, None

    def _validate_wheel_item(self, p):
        name = " ".join(str(p.get("name", "")).split())[:40]
        if not name:
            return None, _fail("نام جایزه را وارد کنید.")
        if name == POOCH:
            return None, _fail("نام «پوچ» رزرو شده است.")

        try:
            count = int(p.get("count", 1))
        except (TypeError, ValueError):
            return None, _fail("تعداد باید یک عدد صحیح باشد.")
        if not 1 <= count <= 100:
            return None, _fail("تعداد باید بین ۱ تا ۱۰۰ باشد.")

        color = str(p.get("color", "")).strip()
        if not _HEX_COLOR_RE.match(color):
            return None, _fail("رنگ باید در قالب #RRGGBB باشد.")

        return {"name": name, "count": count, "color": color}, None

    def _wheel_is_feasible(self, items):
        """True if the given list of items can be arranged on the wheel."""
        counts = {i["name"]: i["count"] for i in items if i["count"] > 0}
        if not counts:
            return False
        total = sum(counts.values())
        return max(counts.values()) * 2 <= total

    # ---- Admin RPC methods ----------------------------------------------

    def rpc_admin_status(self, _p):
        setup_done = self.db.get_admin_config("admin_pass") is not None
        return {"ok": True, "initialized": setup_done}

    def rpc_admin_setup(self, p):
        if self.db.get_admin_config("admin_pass") is not None:
            return _fail("مدیر قبلاً تنظیم شده است.")

        username = str(p.get("username", "")).strip()
        password = str(p.get("password", ""))

        if len(username) < 4 or len(password) < 8:
            return _fail("نام کاربری حداقل ۴ و رمز عبور حداقل ۸ کاراکتر باشد.")

        hashed = self._hash_password(password)
        self.db.set_admin_config("admin_user", username)
        self.db.set_admin_config("admin_pass", hashed)
        return {"ok": True}

    def rpc_admin_login(self, p):
        if self._is_admin_locked():
            return _fail("تلاش‌های ناموفق زیاد. لطفاً ۵ دقیقه دیگر تلاش کنید.")

        username = str(p.get("username", "")).strip()
        password = str(p.get("password", ""))

        stored_user = self.db.get_admin_config("admin_user")
        stored_pass = self.db.get_admin_config("admin_pass")

        if not stored_user or not stored_pass:
            return _fail("پنل مدیریت هنوز راه‌اندازی نشده است.")

        if username == stored_user and self._verify_password(password, stored_pass):
            self._login_attempts["local"] = 0
            token = secrets.token_hex(32)
            self._admin_sessions.add(token)
            return {"ok": True, "token": token}

        locked = self._record_failed_attempt()
        if locked:
            return _fail("رمز عبور اشتباه است. حساب شما به مدت ۵ دقیقه قفل شد.")
        return _fail("نام کاربری یا رمز عبور اشتباه است.")

    def rpc_admin_logout(self, p):
        token = p.get("token")
        if token in self._admin_sessions:
            self._admin_sessions.remove(token)
        return {"ok": True}

    def rpc_admin_dashboard(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        try:
            page = int(p.get("page", 1))
        except (TypeError, ValueError):
            page = 1
        search = str(p.get("search", ""))[:60]

        users, total, page = queries.get_users_paginated(search, page, self.PER_PAGE)
        return {
            "ok": True,
            "stats": queries.get_stats(),
            "prizes": queries.get_prize_breakdown(),
            "sections": queries.get_section_stats(PURCHASE_SECTIONS),
            "users": users,
            "total": total,
            "page": page,
            "per_page": self.PER_PAGE,
        }

    # ---- Admin — purchase sections --------------------------------------

    def rpc_admin_delete_section(self, p):
        """Delete ALL invoices of one purchase section (daily reset)."""
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        section, err = self._validate_purchase_section(p)
        if err:
            return err

        deleted = queries.delete_section_users(section)
        if deleted is None:
            return _fail("حذف انجام نشد.")
        log.info("Admin deleted %s invoices of section %r", deleted, section)
        return {"ok": True, "deleted": deleted}

    # ---- Admin — backup & restore ---------------------------------------

    def _auth_or_fresh(self, p):
        """Backup actions need an admin token — except on a fresh install
        (no admin account yet), so a reinstalled app can restore its data
        before anything is set up."""
        return self._check_auth(p) or self.db.get_admin_config("admin_pass") is None

    def _backup_work_dir(self):
        folder = self._data_dir / "backup_tmp"
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def _save_safety_copy(self):
        """Keep the data we are about to overwrite (last 5 copies)."""
        folder = self._data_dir / "backups"
        folder.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y-%m-%d_%H-%M-%S")
        self.db.snapshot_to(folder / ("before_restore_%s.db" % stamp))
        old = sorted(folder.glob("before_restore_*.db"))
        for path in old[:-5]:
            try:
                path.unlink()
            except OSError:
                pass

    def rpc_admin_backup_export(self, p):
        """Save one .json file with ALL data into the phone's Download folder."""
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        work = self._backup_work_dir()
        for leftover in list(work.glob("*.db")) + list(work.glob("*.json")):
            try:
                leftover.unlink()
            except OSError:
                pass

        filename = BACKUP_PREFIX + time.strftime("%Y-%m-%d_%H-%M-%S") + ".json"
        tmp = work / filename
        self.db.export_json(tmp)
        info = self.db.inspect_backup(tmp)

        self.services.reset()
        result = self.services.save_backup(str(tmp), filename)
        if result.get("ok"):
            try:
                tmp.unlink()
            except OSError:
                pass
            return {"ok": True, "pending": False, "filename": filename,
                    "where": result.get("where", ""), **info}
        if result.get("fallback"):
            # Ask the user where to save with the system screen.
            self.services.start_save_as(str(tmp), filename)
            return {"ok": True, "pending": True, "filename": filename, **info}
        return _fail("ذخیرهٔ بکاپ ممکن نشد: " + str(result.get("error", "")))

    def rpc_admin_backup_pick(self, p):
        if not self._auth_or_fresh(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        self.services.work_dir = str(self._backup_work_dir())
        self.services.start_pick()
        return {"ok": True}

    def rpc_admin_backup_status(self, p):
        """Progress of a save-as / pick started earlier (the UI polls this)."""
        if not self._auth_or_fresh(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        status = dict(self.services.status())
        if status["state"] == "picked":
            try:
                status["summary"] = self.db.inspect_backup(
                    self.services.picked_path())
            except ValueError as exc:
                self.services.reset()
                self.services.skip_auto = True   # next try: let the user choose
                status.update(state="error", error=str(exc))
        return {"ok": True, **status}

    def rpc_admin_backup_import(self, p):
        """Replace everything with the backup the user picked."""
        if not self._auth_or_fresh(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        path = self.services.picked_path()
        if not path:
            return _fail("ابتدا فایل بکاپ را انتخاب کنید.")

        try:
            self._save_safety_copy()
        except Exception:
            log.exception("could not keep a safety copy before restoring")

        try:
            info = self.db.restore_from(path)
        except ValueError as exc:
            return _fail(str(exc))

        # The admin account also comes from the backup: sign everyone out.
        self._admin_sessions.clear()
        self._reload_wheel_cache()
        self.services.reset()
        log.info("Restored backup: %s", info)
        return {"ok": True, **info}

    # ---- Admin CRUD — users ---------------------------------------------

    def rpc_admin_create_user(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        invoice, err = self._parse_invoice(p.get("invoice", ""))
        if err:
            return err

        data, err = self._validate_user_fields(p)
        if err:
            return err

        status, err = self._validate_status_prize(p)
        if err:
            return err

        section, err = self._validate_purchase_section(p, required=False)
        if err:
            return err

        ok = queries.create_user(
            invoice,
            data["first"], data["last"], data["phone"],
            prize=status["prize"],
            lottery_check=status["played"],
            played_at=status["played_at"],
            purchase_section=section,
        )
        if not ok:
            return _fail("ثبت کاربر ممکن نشد. احتمالاً شمارهٔ فاکتور تکراری است.")
        return {"ok": True}

    def rpc_admin_update_user(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        invoice, err = self._parse_invoice(p.get("invoice", ""))
        if err:
            return err

        existing = self.db.get_invoice(invoice)
        if existing is None:
            return _fail("کاربر مورد نظر یافت نشد.")

        data, err = self._validate_user_fields(p)
        if err:
            return err

        status, err = self._validate_status_prize(
            p,
            existing_played_at=existing["played_at"] if existing["lottery_check"] == 1 else None,
            existing_prize=existing["prize"],
        )
        if err:
            return err

        section = p.get("purchase_section")
        if section is None:
            section = existing["purchase_section"] or ""
            if section and section not in PURCHASE_SECTIONS:
                section = ""  # clear a stale/invalid stored value
        section, err = self._validate_purchase_section(
            {"purchase_section": section}, required=False
        )
        if err:
            return err

        ok = queries.edit_user(
            invoice,
            data["first"], data["last"], data["phone"],
            status["played"], status["prize"], status["played_at"],
            purchase_section=section,
        )
        if not ok:
            return _fail("ویرایش کاربر ممکن نشد.")
        return {"ok": True}

    def rpc_admin_delete_user(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        invoice, err = self._parse_invoice(p.get("invoice", ""))
        if err:
            return err

        ok = queries.delete_factor(invoice)
        if not ok:
            return _fail("کاربر مورد نظر یافت نشد.")
        return {"ok": True}

    # ---- Admin CRUD — wheel items ---------------------------------------

    def rpc_admin_list_wheel(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        cache = self._wheel_cache
        return {
            "ok": True,
            "items": cache["items"],
            "pooch": POOCH,
            "layout": cache["gifts"],
            "prizeColors": cache["prize_colors"],
            "poochColors": cache["pooch_colors"],
        }

    def rpc_admin_save_layout(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        layout = p.get("layout")
        if not isinstance(layout, list) or not all(isinstance(x, str) for x in layout):
            return _fail("چیدمان نامعتبر است.")

        counts = Counter({
            i["name"]: i["count"]
            for i in self._wheel_cache["items"] if i["count"] > 0
        })
        if Counter(layout) != counts:
            return _fail(
                "چیدمان با جوایز فعلی هماهنگ نیست. صفحه را تازه کنید و دوباره تلاش کنید."
            )

        self._save_layout(layout)
        self._reload_wheel_cache()
        return {
            "ok": True,
            "duplicates": self._count_adjacent_duplicates(layout),
        }

    def rpc_admin_reset_wheel(self, p):
        """Restore the standard A1 wheel: default prizes, colors and order."""
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        self.db.reset_wheel_items()
        self._save_layout(list(DEFAULT_LAYOUT))
        self._reload_wheel_cache()
        return {"ok": True}

    def rpc_admin_shuffle_wheel(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")
        self._reload_wheel_cache(reshuffle=True)
        return {"ok": True}

    def rpc_admin_create_wheel_item(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        data, err = self._validate_wheel_item(p)
        if err:
            return err

        proposed = self._wheel_cache["items"] + [{
            "name": data["name"], "count": data["count"], "is_pooch": 0,
        }]
        if not self._wheel_is_feasible(proposed):
            return _fail(
                "چیدمان این مقادیر ممکن نیست. تعداد هیچ جایزه‌ای نباید "
                "از نصف کل بخش‌های گردونه بیشتر باشد."
            )

        try:
            self.db.add_wheel_item(data["name"], data["count"], data["color"])
        except sqlite3.IntegrityError:
            return _fail("نام این جایزه قبلاً استفاده شده است.")

        self._reload_wheel_cache()
        return {"ok": True}

    def rpc_admin_update_wheel_item(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        try:
            item_id = int(p.get("id", 0))
        except (TypeError, ValueError):
            return _fail("شناسهٔ جایزه نامعتبر است.")

        current = next(
            (i for i in self._wheel_cache["items"] if i["id"] == item_id), None
        )
        if current is None:
            return _fail("جایزه یافت نشد.")

        is_pooch = bool(current["is_pooch"])

        if is_pooch:
            # Pooch: name is fixed, only count + colours can change.
            try:
                count = int(p.get("count", current["count"]))
            except (TypeError, ValueError):
                return _fail("تعداد باید یک عدد صحیح باشد.")
            if not 1 <= count <= 100:
                return _fail("تعداد باید بین ۱ تا ۱۰۰ باشد.")

            color = str(p.get("color", current.get("color") or DEFAULT_POOCH_COLORS[0])).strip()
            color2 = str(p.get("color2", current.get("color2") or DEFAULT_POOCH_COLORS[1])).strip()
            if not _HEX_COLOR_RE.match(color):
                return _fail("رنگ اول باید در قالب #RRGGBB باشد.")
            if not _HEX_COLOR_RE.match(color2):
                return _fail("رنگ دوم باید در قالب #RRGGBB باشد.")

            updated = {**current, "count": count, "color": color, "color2": color2}
            proposed = [updated if i["id"] == item_id else i
                        for i in self._wheel_cache["items"]]
            if not self._wheel_is_feasible(proposed):
                return _fail(
                    "این تغییر چیدمان گردونه را ناممکن می‌کند. تعداد «پوچ» نباید "
                    "از نصف کل بخش‌ها بیشتر باشد."
                )
            self.db.update_wheel_item(
                item_id, count=count, color=color, color2=color2
            )
        else:
            data, err = self._validate_wheel_item(p)
            if err:
                return err

            updated = {**current, **data}
            proposed = [updated if i["id"] == item_id else i
                        for i in self._wheel_cache["items"]]
            if not self._wheel_is_feasible(proposed):
                return _fail(
                    "این تغییر چیدمان گردونه را ناممکن می‌کند. تعداد هیچ جایزه‌ای "
                    "نباید از نصف کل بخش‌ها بیشتر باشد."
                )
            try:
                self.db.update_wheel_item(
                    item_id, name=data["name"],
                    count=data["count"], color=data["color"],
                )
            except sqlite3.IntegrityError:
                return _fail("نام این جایزه قبلاً استفاده شده است.")
            if data["name"] != current["name"]:
                self._rename_in_layout(current["name"], data["name"])

        self._reload_wheel_cache()
        return {"ok": True}

    def rpc_admin_delete_wheel_item(self, p):
        if not self._check_auth(p):
            return _fail("دسترسی غیرمجاز. لطفاً دوباره وارد شوید.")

        try:
            item_id = int(p.get("id", 0))
        except (TypeError, ValueError):
            return _fail("شناسهٔ جایزه نامعتبر است.")

        target = next(
            (i for i in self._wheel_cache["items"] if i["id"] == item_id), None
        )
        if target is None:
            return _fail("جایزه یافت نشد.")
        if target["is_pooch"]:
            return _fail("جایزهٔ «پوچ» قابل حذف نیست.")

        remaining = [i for i in self._wheel_cache["items"] if i["id"] != item_id]
        if not self._wheel_is_feasible(remaining):
            return _fail(
                "حذف این جایزه چیدمان گردونه را ناممکن می‌کند. ابتدا جایزهٔ "
                "دیگری اضافه کنید یا تعداد جوایز موجود را افزایش دهید."
            )

        if not self.db.delete_wheel_item(item_id):
            return _fail("حذف جایزه ممکن نشد.")

        self._reload_wheel_cache()
        return {"ok": True}

