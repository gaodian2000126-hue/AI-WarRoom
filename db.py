from __future__ import annotations

import hashlib
import json
import math
import ntpath
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = BASE_DIR / "data" / "warroom.db"

VALID_TASK_STATUSES = ("todo", "doing", "review", "done")
TEAM_LEASE_SECONDS = 30 * 60
VALID_FRAMES = ("none", "gold", "neon", "sakura", "cyber")

DEFAULT_MEMBERS = [
    ("User", "我", "群主", "#f59e0b", "", "我", "gold", "群聊发起人"),
    ("Antigravity", "Antigravity", "Gemini", "#10b981", "", "AG", "neon", "架构与综合协助"),
    ("DeepSeek", "DeepSeek", "推理", "#38bdf8", "", "DS", "cyber", "代码与深度推理"),
    ("Codex", "Codex", "开发", "#a78bfa", "", "CX", "sakura", "审查与执行"),
    ("Qwen", "千问", "通义", "#6366f1", "", "QW", "neon", "千问桌面 / API 助手"),
]

_INIT_LOCK = threading.Lock()
_INITIALIZED_PATH: str | None = None


def get_db_path() -> Path:
    env_path = os.environ.get("WARROOM_DB", "").strip()
    if env_path:
        return Path(env_path)
    return DEFAULT_DB_PATH


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class _Connection(sqlite3.Connection):
    """Close the file handle immediately after each transaction on Windows."""
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


def connect() -> sqlite3.Connection:
    db_path = get_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0, check_same_thread=False, factory=_Connection)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def _ensure_column(conn: sqlite3.Connection, table: str, col: str, ddl: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")


def init_db() -> None:
    global _INITIALIZED_PATH
    db_path = str(get_db_path().resolve())
    if _INITIALIZED_PATH == db_path:
        return
    with _INIT_LOCK:
        if _INITIALIZED_PATH == db_path:
            return
        with connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(
                """
            CREATE TABLE IF NOT EXISTS rooms (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                workspace_path TEXT NOT NULL DEFAULT '',
                announcement TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                sender TEXT NOT NULL,
                content TEXT NOT NULL,
                mentions_json TEXT NOT NULL DEFAULT '[]',
                reasoning TEXT NOT NULL DEFAULT '',
                reply_to INTEGER NOT NULL DEFAULT 0,
                attachments_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                assignee TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'todo',
                locked_files TEXT NOT NULL DEFAULT '',
                result_summary TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL DEFAULT 'User',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_plan_keys (
                room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL,
                batch_id TEXT NOT NULL,
                payload_hash TEXT NOT NULL,
                PRIMARY KEY (room_id, token_hash)
            );

            CREATE TABLE IF NOT EXISTS smart_runs (
                id TEXT PRIMARY KEY,
                room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                request_id TEXT NOT NULL,
                signature TEXT NOT NULL,
                payload TEXT NOT NULL,
                UNIQUE(room_id,request_id)
            );

            CREATE TABLE IF NOT EXISTS room_members (
                room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                member_id TEXT NOT NULL,
                joined_at TEXT NOT NULL,
                PRIMARY KEY (room_id, member_id)
            );

            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                title_color TEXT NOT NULL DEFAULT '#4f8cff',
                avatar_url TEXT NOT NULL DEFAULT '',
                avatar_emoji TEXT NOT NULL DEFAULT '',
                frame TEXT NOT NULL DEFAULT 'none',
                bio TEXT NOT NULL DEFAULT ''
            );

            CREATE INDEX IF NOT EXISTS idx_messages_room_id_id ON messages(room_id, id);
            CREATE INDEX IF NOT EXISTS idx_tasks_room_id_id ON tasks(room_id, id);
            CREATE INDEX IF NOT EXISTS idx_room_members_room_id ON room_members(room_id);
            """
            )

            # 向后兼容旧数据库增量迁移
            conn.execute("BEGIN IMMEDIATE")
            _ensure_column(conn, "rooms", "announcement", "announcement TEXT NOT NULL DEFAULT ''")
            _ensure_column(conn, "messages", "reasoning", "reasoning TEXT NOT NULL DEFAULT ''")
            _ensure_column(conn, "messages", "reply_to", "reply_to INTEGER NOT NULL DEFAULT 0")
            # 附件元数据（JSON 数组）。旧库增量迁移，历史消息默认 '[]'，读取端按空数组处理。
            _ensure_column(conn, "messages", "attachments_json", "attachments_json TEXT NOT NULL DEFAULT '[]'")
            for col, spec in (
                ("version", "INTEGER NOT NULL DEFAULT 1 CHECK(version > 0)"),
                ("batch_id", "TEXT NOT NULL DEFAULT ''"),
                ("claim_session", "TEXT NOT NULL DEFAULT ''"),
                ("claim_label", "TEXT NOT NULL DEFAULT ''"),
                ("submitted_by", "TEXT NOT NULL DEFAULT ''"),
                ("claim_expires", "REAL NOT NULL DEFAULT 0"),
                ("claim_files_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("claim_root", "TEXT NOT NULL DEFAULT ''"),
            ):
                _ensure_column(conn, "tasks", col, f"{col} {spec}")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_claim ON tasks(claim_expires, claim_session) WHERE claim_session<>''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_batch ON tasks(room_id, batch_id) WHERE batch_id<>''")

            for mid, dname, title, tcolor, aurl, aemoji, frame, bio in DEFAULT_MEMBERS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO members (id, display_name, title, title_color, avatar_url, avatar_emoji, frame, bio)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (mid, dname, title, tcolor, aurl, aemoji, frame, bio),
                )

            row = conn.execute("SELECT COUNT(*) AS cnt FROM rooms").fetchone()
            if row and row["cnt"] == 0:
                ts = now_iso()
                conn.execute(
                    "INSERT INTO rooms (name, description, workspace_path, announcement, created_at) VALUES (?, ?, ?, ?, ?)",
                    (
                        "项目协作",
                        "团队讨论、进度和交付",
                        "",
                        "进入连接中心接入 AI 客户端，使用工作台分配和跟进任务。",
                        ts,
                    ),
                )
                conn.execute(
                    "INSERT INTO rooms (name, description, workspace_path, announcement, created_at) VALUES (?, ?, ?, ?, ?)",
                    (
                        "日常讨论",
                        "自由闲聊、头脑风暴与多 AI 对话",
                        "",
                        "请在连接中心启用本群接话，或为成员配置 API。",
                        ts,
                    ),
                )
                conn.execute(
                    "INSERT INTO messages (room_id, sender, content, mentions_json, reasoning, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        1,
                        "System",
                        "欢迎使用 AI-WarRoom。打开「连接中心」接入客户端，或在「群成员」中设置 API。",
                        "[]",
                        "",
                        0,
                        ts,
                    ),
                )

            # 群成员关系迁移：旧库首次启动时把现有全部成员补进每个房间，保证旧群零破坏。
            # 只在该房间还没有任何 room_members 记录时执行，重复启动幂等。
            _member_ids = [r["id"] for r in conn.execute("SELECT id FROM members").fetchall()]
            _room_ids = [r["id"] for r in conn.execute("SELECT id FROM rooms").fetchall()]
            _stamp = now_iso()
            for _rid in _room_ids:
                _cnt = conn.execute(
                    "SELECT COUNT(*) AS c FROM room_members WHERE room_id = ?", (_rid,)
                ).fetchone()["c"]
                if not _cnt:
                    for _mid in _member_ids:
                        conn.execute(
                            "INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at) VALUES (?, ?, ?)",
                            (_rid, _mid, _stamp),
                        )

            conn.commit()
        _INITIALIZED_PATH = db_path


def _row_to_room(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "workspace_path": row["workspace_path"],
        "announcement": row["announcement"] if "announcement" in row.keys() else "",
        "created_at": row["created_at"],
    }


def _row_to_message(row: sqlite3.Row) -> dict[str, Any]:
    try:
        mentions = json.loads(row["mentions_json"] or "[]")
        if not isinstance(mentions, list):
            mentions = []
    except json.JSONDecodeError:
        mentions = []
    keys = row.keys()
    try:
        attachments = json.loads(row["attachments_json"] or "[]") if "attachments_json" in keys else []
        if not isinstance(attachments, list):
            attachments = []
    except json.JSONDecodeError:
        attachments = []
    return {
        "id": row["id"],
        "room_id": row["room_id"],
        "sender": row["sender"],
        "content": row["content"],
        "mentions": mentions,
        "reasoning": row["reasoning"] if "reasoning" in keys else "",
        "reply_to": int(row["reply_to"]) if "reply_to" in keys and row["reply_to"] else 0,
        "attachments": [a for a in attachments if isinstance(a, dict)],
        "created_at": row["created_at"],
    }


def _row_to_task(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "version": row["version"],
        "batch_id": row["batch_id"],
        "submitted_by": row["submitted_by"],
        "claim": {
            "session": row["claim_session"],
            "label": row["claim_label"],
            "expires": row["claim_expires"],
            "files": json.loads(row["claim_files_json"]),
        } if row["claim_session"] else None,
        "room_id": row["room_id"],
        "title": row["title"],
        "description": row["description"],
        "assignee": row["assignee"],
        "status": row["status"],
        "locked_files": row["locked_files"],
        "result_summary": row["result_summary"],
        "created_by": row["created_by"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_member(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "display_name": row["display_name"],
        "title": row["title"],
        "title_color": row["title_color"],
        "avatar_url": row["avatar_url"],
        "avatar_emoji": row["avatar_emoji"],
        "frame": row["frame"],
        "bio": row["bio"],
    }


def list_members() -> list[dict[str, Any]]:
    init_db()
    order_case = "CASE id WHEN 'User' THEN 0 WHEN 'Antigravity' THEN 1 WHEN 'DeepSeek' THEN 2 WHEN 'Codex' THEN 3 WHEN 'Qwen' THEN 4 ELSE 9 END"
    with connect() as conn:
        rows = conn.execute(f"SELECT * FROM members ORDER BY {order_case}, id ASC").fetchall()
        return [_row_to_member(r) for r in rows]


def get_member(member_id: str) -> dict[str, Any] | None:
    init_db()
    with connect() as conn:
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        return _row_to_member(row) if row else None


def update_member(
    member_id: str,
    display_name: str | None = None,
    title: str | None = None,
    title_color: str | None = None,
    avatar_url: str | None = None,
    avatar_emoji: str | None = None,
    frame: str | None = None,
    bio: str | None = None,
) -> dict[str, Any]:
    init_db()
    with connect() as conn:
        existing = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        if not existing:
            raise ValueError(f"成员 {member_id} 不存在")
        new_frame = existing["frame"] if frame is None else (frame if frame in VALID_FRAMES else "none")
        conn.execute(
            """
            UPDATE members
            SET display_name = ?, title = ?, title_color = ?, avatar_url = ?, avatar_emoji = ?, frame = ?, bio = ?
            WHERE id = ?
            """,
            (
                existing["display_name"] if display_name is None else (display_name.strip() or existing["display_name"]),
                existing["title"] if title is None else title.strip(),
                existing["title_color"] if title_color is None else (title_color.strip() or existing["title_color"]),
                existing["avatar_url"] if avatar_url is None else avatar_url.strip(),
                existing["avatar_emoji"] if avatar_emoji is None else avatar_emoji.strip(),
                new_frame,
                existing["bio"] if bio is None else bio.strip(),
                member_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        assert row is not None
        return _row_to_member(row)


def list_room_members(room_id: int) -> list[str]:
    """返回该群成员 id 列表；User 永远排第一位。"""
    init_db()
    with connect() as conn:
        rows = conn.execute(
            "SELECT member_id FROM room_members WHERE room_id = ?", (room_id,)
        ).fetchall()
        ids = [r["member_id"] for r in rows]
        ids.sort(key=lambda m: (m != "User", m.lower()))
        return ids


def set_room_members(room_id: int, member_ids: list[str]) -> list[str]:
    """整体替换群成员。User 不可移除；不存在的成员 id 自动忽略。"""
    init_db()
    wanted = [str(m).strip() for m in (member_ids or []) if str(m).strip()]
    if "User" not in wanted:
        wanted.insert(0, "User")
    ts = datetime.now().astimezone().isoformat(timespec="microseconds")
    with connect() as conn:
        if not conn.execute("SELECT 1 FROM rooms WHERE id = ?", (room_id,)).fetchone():
            raise ValueError(f"房间 #{room_id} 不存在")
        valid = {r["id"] for r in conn.execute("SELECT id FROM members").fetchall()}
        final = [m for m in wanted if m in valid]
        existing = {row["member_id"] for row in conn.execute(
            "SELECT member_id FROM room_members WHERE room_id = ?", (room_id,))}
        conn.executemany("DELETE FROM room_members WHERE room_id = ? AND member_id = ?",
                         ((room_id, mid) for mid in existing.difference(final)))
        for mid in final:
            conn.execute(
                "INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at) VALUES (?, ?, ?)",
                (room_id, mid, ts),
            )
        conn.commit()
    return list_room_members(room_id)


def add_room_member(room_id: int, member_id: str) -> list[str]:
    init_db()
    with connect() as conn:
        if not conn.execute("SELECT 1 FROM rooms WHERE id = ?", (room_id,)).fetchone():
            raise ValueError(f"房间 #{room_id} 不存在")
        if not conn.execute("SELECT 1 FROM members WHERE id = ?", (member_id,)).fetchone():
            raise ValueError(f"成员 {member_id} 不存在")
        conn.execute(
            "INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at) VALUES (?, ?, ?)",
            (room_id, member_id, datetime.now().astimezone().isoformat(timespec="microseconds")),
        )
        conn.commit()
    return list_room_members(room_id)


def remove_room_member(room_id: int, member_id: str) -> list[str]:
    if member_id == "User":
        raise ValueError("User 不能被移出群")
    init_db()
    with connect() as conn:
        conn.execute(
            "DELETE FROM room_members WHERE room_id = ? AND member_id = ?", (room_id, member_id)
        )
        conn.commit()
    return list_room_members(room_id)


def add_member(
    member_id: str,
    display_name: str = "",
    title: str = "",
    title_color: str = "#4f8cff",
    avatar_url: str = "",
    avatar_emoji: str = "",
    frame: str = "none",
    bio: str = "",
) -> dict[str, Any]:
    """新增自定义成员；重名直接报错，避免覆盖内置成员。"""
    init_db()
    mid = str(member_id or "").strip()
    if not mid:
        raise ValueError("成员 id 不能为空")
    if len(mid) > 32:
        raise ValueError("成员 id 过长（上限 32 字符）")
    if not all(ch.isalnum() or ch in "_-" for ch in mid):
        raise ValueError("成员 id 只允许字母、数字、下划线和连字符")
    reserved = {"user", "system"} | {str(m[0]).lower() for m in DEFAULT_MEMBERS}
    if mid.lower() in reserved:
        raise ValueError(f"{mid} 是保留名或内置成员，不能重复创建")
    with connect() as conn:
        if conn.execute("SELECT id FROM members WHERE LOWER(id) = LOWER(?)", (mid,)).fetchone():
            raise ValueError(f"成员 {mid} 已存在（id 大小写不敏感）")
        conn.execute(
            "INSERT INTO members (id, display_name, title, title_color, avatar_url, avatar_emoji, frame, bio) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                mid,
                str(display_name or mid).strip() or mid,
                str(title or "").strip(),
                str(title_color or "#4f8cff").strip() or "#4f8cff",
                str(avatar_url or "").strip(),
                str(avatar_emoji or "").strip(),
                frame if frame in VALID_FRAMES else "none",
                str(bio or "").strip(),
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM members WHERE id = ?", (mid,)).fetchone()
        assert row is not None
        return _row_to_member(row)


def delete_member(member_id: str) -> None:
    """删除自定义成员。内置成员（User + DEFAULT_MEMBERS）不可删，因为 init_db 每轮都会补齐它们。"""
    init_db()
    mid = str(member_id or "").strip()
    if not mid:
        raise ValueError("成员 id 不能为空")
    builtin = {"user"} | {str(m[0]).lower() for m in DEFAULT_MEMBERS}
    if mid.lower() in builtin:
        raise ValueError(f"{mid} 是内置成员，不能删除")
    with connect() as conn:
        row = conn.execute("SELECT id FROM members WHERE LOWER(id) = LOWER(?)", (mid,)).fetchone()
        if not row:
            raise ValueError(f"成员 {mid} 不存在")
        real_id = row["id"]
        conn.execute("DELETE FROM room_members WHERE member_id = ?", (real_id,))
        conn.execute("DELETE FROM members WHERE id = ?", (real_id,))
        conn.commit()


def list_rooms() -> list[dict[str, Any]]:
    init_db()
    with connect() as conn:
        rows = conn.execute("SELECT * FROM rooms ORDER BY id ASC").fetchall()
        return [_row_to_room(r) for r in rows]


def list_rooms_with_preview() -> list[dict[str, Any]]:
    init_db()
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT r.*, m.sender AS last_sender, m.content AS last_content, m.created_at AS last_time
            FROM rooms r
            LEFT JOIN messages m ON m.id = (
                SELECT id FROM messages WHERE room_id = r.id ORDER BY id DESC LIMIT 1
            )
            ORDER BY r.id ASC
            """
        ).fetchall()
        member_rows = conn.execute(
            "SELECT room_id, member_id FROM room_members ORDER BY room_id, member_id"
        ).fetchall()
        members_by_room: dict[int, list[str]] = {}
        for member_row in member_rows:
            members_by_room.setdefault(int(member_row["room_id"]), []).append(member_row["member_id"])
        out: list[dict[str, Any]] = []
        for r in rows:
            item = _row_to_room(r)
            item["last_sender"] = r["last_sender"] or ""
            item["last_content"] = r["last_content"] or ""
            item["last_time"] = r["last_time"] or r["created_at"]
            item["member_ids"] = members_by_room.get(int(r["id"]), [])
            out.append(item)
        return out


def get_room(room_id: int) -> dict[str, Any] | None:
    init_db()
    with connect() as conn:
        row = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        return _row_to_room(row) if row else None


def create_room(
    name: str,
    description: str = "",
    workspace_path: str = "",
    announcement: str = "",
    member_ids: list[str] | None = None,
) -> dict[str, Any]:
    init_db()
    name = name.strip()
    if not name:
        raise ValueError("群名称不能为空")
    ts = now_iso()
    with connect() as conn:
        cur = conn.execute(
            "INSERT INTO rooms (name, description, workspace_path, announcement, created_at) VALUES (?, ?, ?, ?, ?)",
            (name, description.strip(), workspace_path.strip(), announcement.strip(), ts),
        )
        room_id = int(cur.lastrowid)
        if member_ids is None:
            wanted = [r["id"] for r in conn.execute("SELECT id FROM members").fetchall()]
        else:
            valid = {r["id"] for r in conn.execute("SELECT id FROM members").fetchall()}
            wanted = [str(m).strip() for m in member_ids if str(m).strip() in valid]
            if "User" not in wanted:
                wanted.insert(0, "User")
        for mid in wanted:
            conn.execute(
                "INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at) VALUES (?, ?, ?)",
                (room_id, mid, ts),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        assert row is not None
        return _row_to_room(row)


def update_room_announcement(room_id: int, announcement: str | None = None, name: str | None = None) -> dict[str, Any]:
    init_db()
    with connect() as conn:
        existing = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        if not existing:
            raise ValueError(f"房间 #{room_id} 不存在")
        new_name = existing["name"] if name is None else (name.strip() or existing["name"])
        new_ann = existing["announcement"] if announcement is None else announcement.strip()
        conn.execute("UPDATE rooms SET name = ?, announcement = ? WHERE id = ?", (new_name, new_ann, room_id))
        conn.commit()
        row = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        assert row is not None
        return _row_to_room(row)


def list_messages(room_id: int, limit: int = 80, since_id: int = 0) -> list[dict[str, Any]]:
    init_db()
    limit = max(1, min(int(limit or 80), 200))
    since_id = max(0, int(since_id or 0))
    with connect() as conn:
        if since_id > 0:
            rows = conn.execute(
                "SELECT * FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                (room_id, since_id, limit),
            ).fetchall()
            return [_row_to_message(r) for r in rows]
        rows = conn.execute(
            "SELECT * FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?",
            (room_id, limit),
        ).fetchall()
        return [_row_to_message(r) for r in reversed(rows)]


def add_message(
    room_id: int,
    sender: str,
    content: str,
    mentions: list[str] | None = None,
    reasoning: str = "",
    reply_to: int = 0,
    attachments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    init_db()
    sender = (sender or "User").strip() or "User"
    content = (content or "").strip()
    if not content and not attachments:
        raise ValueError("消息内容不能为空")
    if get_room(room_id) is None:
        raise ValueError(f"房间 #{room_id} 不存在")
    clean_mentions = [str(m).strip() for m in (mentions or []) if str(m).strip()]
    clean_attachments = [a for a in (attachments or []) if isinstance(a, dict)]
    ts = now_iso()
    with connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO messages (room_id, sender, content, mentions_json, reasoning, reply_to, attachments_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                room_id,
                sender,
                content,
                json.dumps(clean_mentions, ensure_ascii=False),
                (reasoning or "").strip(),
                int(reply_to or 0),
                json.dumps(clean_attachments, ensure_ascii=False),
                ts,
            ),
        )
        msg_id = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
        assert row is not None
        return _row_to_message(row)


class TaskConflict(ValueError):
    """The submitted task state or requested reservation is no longer available."""


def _task_version(row, expected):
    if expected is not None:
        if type(expected) is not int or expected <= 0:
            raise ValueError("任务版本无效。")
        if row["version"] != expected:
            raise TaskConflict("任务已更新，请刷新后重试。")


def _team_text(value, size, required=False):
    if not isinstance(value, str) or len(value) > size or re.search(r"[\x00\ud800-\udfff]", value):
        raise ValueError("任务文本格式或长度不正确。")
    value = value.strip()
    if required and not value:
        raise ValueError("请填写完整的任务信息。")
    return value


def _team_id(value):
    if type(value) is not int or not 0 < value < 2**63:
        raise ValueError("群聊或任务编号无效。")
    return value


def _team_session(session):
    # Display IDs only. Do not store the private 32-byte MCP bearer session token.
    if not isinstance(session, str) or not re.fullmatch(r"[A-Za-z0-9:_-]{1,40}", session):
        raise ValueError("公开会话标识无效。")


def _claim_paths(files, legacy):
    # Explicit paths may widen the reservation, never drop the card's scope.
    if files is None:
        files = []
    if not isinstance(files, list) or len(files) > 128:
        raise ValueError("文件列表最多包含 128 个相对路径。")
    files = [line.strip() for line in legacy.splitlines() if line.strip()] + files
    result, seen = [], set()
    for raw in files:
        if (not isinstance(raw, str) or not raw or len(raw) > 1024
                or raw.startswith(("/", "\\")) or raw != raw.strip()
                or re.search(r'[\x00-\x1f\x7f\ud800-\udfff<>:"|?*]', raw)):
            raise ValueError("请填写工作区内的相对路径。")
        parts = []
        for part in unicodedata.normalize("NFC", raw).replace("\\", "/").split("/"):
            if part in ("", "."):
                continue
            device = part.partition(".")[0].rstrip(" ").upper()
            if (part.endswith((".", " ")) or len(part) > 255
                    or re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]", device)):
                raise ValueError("路径不能越出工作区或使用保留名称。")
            parts.append(part)
        if not parts:
            raise ValueError("文件路径不能为空。")
        path = "/".join(parts)
        if path.casefold() not in seen:
            seen.add(path.casefold())
            result.append(path)
    if len(result) > 128 or sum(map(len, result)) > 16384:
        raise ValueError("认领文件列表过长。")
    return result


def _resources(room, workspace, paths):
    # Lexical reservations only. Never touch an arbitrary drive, share or file.
    root = unicodedata.normalize("NFC", workspace.strip()).replace("/", "\\")
    if root.casefold().startswith("\\\\?\\unc\\"):
        root = "\\\\" + root[8:]
    elif root.startswith("\\\\?\\"):
        root = root[4:]
    scope = ("workspace",) if root else ("room", room)
    for path in paths:
        full = ntpath.normpath(ntpath.join(root, path)).casefold()
        yield scope + tuple(p.rstrip(" .") for p in full.split("\\"))


def _check_resources(conn, room, workspace, files, now):
    wanted = list(_resources(room, workspace, files))
    if not wanted:
        return
    rows = conn.execute("""
        SELECT t.room_id, t.claim_files_json, COALESCE(NULLIF(t.claim_root,''),r.workspace_path) AS workspace_path
        FROM tasks t JOIN rooms r ON r.id=t.room_id
        WHERE t.claim_session<>'' AND t.claim_expires>? AND t.claim_files_json<>'[]'
    """, (now,))
    for row in rows:
        for held in _resources(row["room_id"], row["workspace_path"], json.loads(row["claim_files_json"])):
            if any(held[:len(item)] == item or item[:len(held)] == held for item in wanted):
                raise TaskConflict("文件或上级目录正在被占用，请调整任务范围。")


def _task_in_room(conn, room_id, task_id):
    row = conn.execute("SELECT * FROM tasks WHERE room_id=? AND id=?",
                       (_team_id(room_id), _team_id(task_id))).fetchone()
    if row is None:
        raise TaskConflict("任务不存在或不可访问。")
    return row


def _release_rows(conn, condition, values):
    # Called only inside BEGIN IMMEDIATE, with fixed internal SQL predicates.
    rows = conn.execute("""
        UPDATE tasks SET status='todo', claim_session='', claim_label='', claim_expires=0,
            claim_files_json='[]', updated_at=?, version=version+1
        WHERE claim_session<>'' AND """ + condition + " RETURNING *", (now_iso(), *values)).fetchall()
    return [_row_to_task(row) for row in sorted(rows, key=lambda row: row["id"])]


def team_release_session(session):
    _team_session(session)
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return _release_rows(conn, "claim_session=?", (session,))


def team_expire(now=None):
    if now is not None and (type(now) not in (int, float) or not 0 <= now < 2**63 or not math.isfinite(now)):
        raise ValueError("过期时间无效。")
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return _release_rows(conn, "claim_expires<=?", (time.time() if now is None else now,))


def _take_claim(conn, now, room_id, task_id, session, label, files, expected_version, project_root=""):
    _team_session(session)
    label = _team_text(label, 128, True)
    row = _task_in_room(conn, room_id, task_id)
    if row["claim_session"] and row["claim_expires"] <= now:
        _release_rows(conn, "id=?", (task_id,))
        row = _task_in_room(conn, room_id, task_id)
    _task_version(row, expected_version)
    if row["claim_session"] or row["status"] != "todo":
        raise TaskConflict("只有尚未认领的待办任务可以认领。")
    paths = _claim_paths(files, row["locked_files"])
    workspace = project_root or conn.execute("SELECT workspace_path FROM rooms WHERE id=?", (room_id,)).fetchone()[0]
    _check_resources(conn, room_id, workspace, paths, now)
    conn.execute("""
        UPDATE tasks SET status='doing', submitted_by='', claim_session=?, claim_label=?, claim_expires=?,
            claim_files_json=?, claim_root=?, updated_at=?, version=version+1 WHERE id=?
    """, (session, label, now + TEAM_LEASE_SECONDS, json.dumps(paths, ensure_ascii=False),project_root, now_iso(), task_id))
    return _row_to_task(_task_in_room(conn, room_id, task_id))


def team_claim(room_id, task_id, session, label, files=None, expected_version=None):
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return _take_claim(conn, time.time(), room_id, task_id, session, label, files, expected_version)


def team_claim_batch(room_id, entries):
    if not isinstance(entries, list) or not 1 <= len(entries) <= 4:
        raise ValueError("一次可并行认领 1 至 4 张任务卡。")
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        now, tasks = time.time(), []
        for entry in entries:
            if not isinstance(entry, dict) or entry.keys() - {"task_id", "session", "label", "expected_version"}:
                raise ValueError("批量认领参数无效。")
            # Earlier reservations in this same transaction also conflict.
            tasks.append(_take_claim(conn, now, room_id, entry.get("task_id"), entry.get("session"),
                                     entry.get("label"), None, entry.get("expected_version")))
        return tasks


def team_finish(room_id, task_id, session, action, result="", expected_version=None, force=False):
    if action not in ("submit", "release", "renew") or type(force) is not bool:
        raise ValueError("认领操作无效。")
    if force and action != "release":
        raise ValueError("管理员只能强制交还任务。")
    if not force:
        _team_session(session)
    result = _team_text(result, 65536)
    if action == "submit" and not result:
        raise ValueError("请先填写交付结果。")
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _task_in_room(conn, room_id, task_id)
        _task_version(row, expected_version)
        now = time.time()
        if not row["claim_session"] or row["claim_expires"] <= now:
            raise TaskConflict("认领已失效，请重新认领。")
        if not force and row["claim_session"] != session:
            raise TaskConflict("只能操作当前会话认领的任务。")
        if action == "release":
            return _release_rows(conn, "id=?", (task_id,))[0]
        if action == "renew":
            conn.execute("""
                UPDATE tasks SET claim_expires=MAX(claim_expires,?), result_summary=?,
                    updated_at=?, version=version+1 WHERE id=?
            """, (now + TEAM_LEASE_SECONDS, result or row["result_summary"], now_iso(), task_id))
        else:
            conn.execute("""
                UPDATE tasks SET status='review', result_summary=?, submitted_by=claim_label, claim_session='', claim_label='',
                    claim_expires=0, claim_files_json='[]', updated_at=?, version=version+1 WHERE id=?
            """, (result, now_iso(), task_id))
        return _row_to_task(_task_in_room(conn, room_id, task_id))


def team_plan(room_id, items, created_by="User", plan_key=None):
    _team_id(room_id)
    if not isinstance(items, list) or not 2 <= len(items) <= 8:
        raise ValueError("每次请创建 2 至 8 张任务卡。")
    created_by = _team_text(created_by, 64, True)
    cards = []
    for item in items:
        if not isinstance(item, dict) or item.keys() - {"title", "description", "assignee", "locked_files"}:
            raise ValueError("任务卡格式无效。")
        cards.append((_team_text(item.get("title", ""), 512, True),
                      _team_text(item.get("description", ""), 65536),
                      _team_text(item.get("assignee", ""), 128),
                      _team_text(item.get("locked_files", ""), 16384)))
    token = None
    if plan_key is not None:
        token = hashlib.sha256(_team_text(plan_key, 256, True).encode()).hexdigest()
    signature = hashlib.sha256(json.dumps([created_by, cards], ensure_ascii=False).encode()).hexdigest()
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM rooms WHERE id=?", (room_id,)).fetchone():
            raise ValueError("群聊不存在。")
        prior = conn.execute("SELECT batch_id, payload_hash FROM task_plan_keys WHERE room_id=? AND token_hash=?",
                             (room_id, token)).fetchone() if token else None
        if prior:
            if prior["payload_hash"] != signature:
                raise TaskConflict("该批次已提交，内容变化后请新建批次。")
            batch = prior["batch_id"]
        else:
            batch, ts = secrets.token_hex(16), now_iso()
            if token:
                conn.execute("INSERT INTO task_plan_keys(room_id,token_hash,batch_id,payload_hash) VALUES (?,?,?,?)",
                             (room_id, token, batch, signature))
            conn.executemany("""
                INSERT INTO tasks (room_id,title,description,assignee,locked_files,created_by,created_at,updated_at,batch_id)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, [(room_id, *card, created_by, ts, ts, batch) for card in cards])
        rows = conn.execute("SELECT * FROM tasks WHERE room_id=? AND batch_id=? ORDER BY id",
                            (room_id, batch)).fetchall()
        return [_row_to_task(row) for row in rows]


def list_tasks(room_id: int) -> list[dict[str, Any]]:
    init_db()
    with connect() as conn:
        if conn.execute("SELECT 1 FROM tasks WHERE room_id=? AND claim_session<>'' AND claim_expires<=? LIMIT 1",
                        (room_id, time.time())).fetchone():
            conn.execute("BEGIN IMMEDIATE")
            _release_rows(conn, "room_id=? AND claim_expires<=?", (room_id, time.time()))
        rows = conn.execute(
            "SELECT * FROM tasks WHERE room_id = ? ORDER BY id DESC",
            (room_id,),
        ).fetchall()
        return [_row_to_task(r) for r in rows]


def create_task(
    room_id: int,
    title: str,
    description: str = "",
    assignee: str = "",
    locked_files: str = "",
    created_by: str = "User",
) -> dict[str, Any]:
    init_db()
    title = (title or "").strip()
    if not title:
        raise ValueError("任务标题不能为空")
    if get_room(room_id) is None:
        raise ValueError(f"房间 #{room_id} 不存在")
    ts = now_iso()
    with connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO tasks (room_id, title, description, assignee, status, locked_files, result_summary, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'todo', ?, '', ?, ?, ?)
            """,
            (
                room_id,
                title,
                (description or "").strip(),
                (assignee or "").strip(),
                (locked_files or "").strip(),
                (created_by or "User").strip() or "User",
                ts,
                ts,
            ),
        )
        task_id = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        assert row is not None
        return _row_to_task(row)


def update_task(
    task_id: int,
    status: str | None = None,
    assignee: str | None = None,
    locked_files: str | None = None,
    result_summary: str | None = None,
    title: str | None = None,
    description: str | None = None,
    expected_version: int | None = None,
) -> dict[str, Any]:
    init_db()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not existing:
            raise ValueError("任务不存在或不可访问。")
        if existing["claim_session"]:
            if existing["claim_expires"] > time.time():
                raise TaskConflict("任务已被认领，请先交还或提交。")
            _release_rows(conn, "id=?", (task_id,))
            existing = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        _task_version(existing, expected_version)

        new_status = existing["status"]
        if status is not None and status.strip():
            candidate = status.strip().lower()
            if candidate not in VALID_TASK_STATUSES:
                raise ValueError(f"无效状态 {candidate}，仅支持: {', '.join(VALID_TASK_STATUSES)}")
            new_status = candidate

        new_assignee = existing["assignee"] if assignee is None else assignee.strip()
        new_locked = existing["locked_files"] if locked_files is None else locked_files.strip()
        new_result = existing["result_summary"] if result_summary is None else result_summary.strip()
        submitter = existing["submitted_by"] if new_status in ("done","review") and new_result==existing["result_summary"] else ""
        new_title = existing["title"] if title is None else title.strip()
        new_description = existing["description"] if description is None else description.strip()
        if not new_title:
            raise ValueError("任务标题不能为空")
        ts = now_iso()

        conn.execute(
            """
            UPDATE tasks
            SET status = ?, assignee = ?, locked_files = ?, result_summary = ?, updated_at = ?, title = ?, description = ?,
                submitted_by = ?, version = version + 1
            WHERE id = ?
            """,
            (new_status, new_assignee, new_locked, new_result, ts, new_title, new_description, submitter, task_id),
        )
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        assert row is not None
        return _row_to_task(row)


def build_handoff_prompt(room_id: int, agent: str, mode: str = "mcp") -> dict[str, Any]:
    room = get_room(room_id)
    if room is None:
        raise ValueError(f"房间 #{room_id} 不存在")
    agent_name = (agent or "Antigravity").strip() or "Antigravity"
    ws_hint = f"（关联目录：`{room['workspace_path']}`）" if room["workspace_path"] else ""

    if mode == "cli":
        cli_path = str(BASE_DIR / "warroom_cli.py")
        prompt = (
            f"请作为【{agent_name}】加入群聊房间 #{room_id}（{room['name']}）{ws_hint}。\n"
            f"1. 运行命令看最近聊天记录：python \"{cli_path}\" read --room {room_id} --limit 20\n"
            f"2. 看完后直接用以下命令回群聊发言：python \"{cli_path}\" post --room {room_id} --sender \"{agent_name}\" --content \"<你的回复>\""
        )
    else:
        prompt = (
            f"请作为【{agent_name}】加入群聊房间 #{room_id}（{room['name']}）{ws_hint}。\n"
            f"1. 调用 `warroom_read(room_id={room_id}, limit=20)` 查看最新聊天记录。\n"
            f"2. 调用 `warroom_post(room_id={room_id}, sender=\"{agent_name}\", ...)` 直接在群里回复。"
        )

    return {
        "room_id": room_id,
        "room_name": room["name"],
        "agent": agent_name,
        "mode": mode,
        "prompt": prompt,
    }
