"""AI-WarRoom model keys, protected on Windows with user-scoped DPAPI.

The optional entropy binds an encrypted key to its member and configured endpoint.
Only this program's regular agents_api.json is migrated on desktop startup.
"""
from __future__ import annotations

import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import threading

LOCK = threading.RLock()
FIELD = "api_key_dpapi_v1"
_LIMIT = 8 * 1024 * 1024


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.c_void_p)]


def _crypt(data: bytes, context: bytes, decrypt: bool) -> bytes:
    if os.name != "nt":
        raise ValueError("此配置需要 Windows 当前用户的密钥保护功能。")
    # No machine-scope flag. Neither operation may open a credential dialog.
    api = ctypes.WinDLL("crypt32.dll", use_last_error=True)
    crypt = api.CryptUnprotectData if decrypt else api.CryptProtectData
    ptr = ctypes.POINTER(_Blob)
    crypt.argtypes = [ptr, ctypes.c_void_p, ptr, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ptr]
    crypt.restype = ctypes.c_int
    free = ctypes.WinDLL("kernel32.dll").LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    buf = ctypes.create_string_buffer(data)
    binding = ctypes.create_string_buffer(context)
    source = _Blob(len(data), ctypes.addressof(buf))
    entropy = _Blob(len(context), ctypes.addressof(binding))
    out = _Blob()
    try:
        if not crypt(ctypes.byref(source), None, ctypes.byref(entropy), None, None,
                     0x01, ctypes.byref(out)) or not out.pbData or not out.cbData:
            raise ValueError("Windows 无法处理此密钥，请检查用户和配置文件。")
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.memset(ctypes.addressof(buf), 0, ctypes.sizeof(buf))
        if out.pbData:
            ctypes.memset(out.pbData, 0, out.cbData)
            free(out.pbData)


def _context(name: str, row: dict) -> bytes:
    value = ["AI-WarRoom", FIELD, name, str(row.get("base_url") or "").strip().rstrip("/")]
    return hashlib.sha256(json.dumps(value, ensure_ascii=True).encode("ascii")).digest()


def protect(value: str, purpose: str) -> str:
    """Protect one standalone application secret, bound to an explicit purpose."""
    if not isinstance(value, str) or not value or not isinstance(purpose, str) or not purpose:
        raise ValueError("未指定密钥或用途。")
    try:
        context = hashlib.sha256(("AI-WarRoom/secret/v1/" + purpose).encode()).digest()
        return base64.b64encode(_crypt(value.encode(), context, False)).decode("ascii")
    except (OSError, ValueError, TypeError, OverflowError):
        raise ValueError("Windows 无法安全保存此密钥。") from None


def unprotect(value: str, purpose: str) -> str:
    """Return the decrypted value only for the same Windows user and purpose."""
    if not isinstance(value, str) or not value or not isinstance(purpose, str) or not purpose:
        raise ValueError("未指定密钥或用途。")
    try:
        context = hashlib.sha256(("AI-WarRoom/secret/v1/" + purpose).encode()).digest()
        return _crypt(base64.b64decode(value, validate=True), context, True).decode()
    except (OSError, ValueError, TypeError, OverflowError):
        raise ValueError("Windows 无法解密此密钥，请检查当前用户和用途。") from None


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("重复键")
    return result


def _snapshot(path: Path) -> bytes | None:
    try:
        st = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > _LIMIT:
        raise ValueError("模型配置文件类型或大小不受支持。")
    with path.open("rb") as f:
        if not os.path.samestat(st, os.fstat(f.fileno())):
            raise ValueError("模型配置文件已变化，请重试。")
        value = f.read(_LIMIT + 1)
    if len(value) > _LIMIT:
        raise ValueError("模型配置文件过大。")
    return value


def read(path: Path, legacy: Path | None = None) -> tuple[dict, bytes | None]:
    """Load without writing. Never silently replace unreadable data with defaults."""
    try:
        original = _snapshot(path)
        raw = _snapshot(legacy) if original is None and legacy is not None else original
        if raw is None:
            return {}, None
        rows = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_object)
        if original is None:
            rows = {"DeepSeek": rows}
        if not isinstance(rows, dict):
            raise ValueError
        for name, row in rows.items():
            if not isinstance(row, dict) or not isinstance(row.get("api_key", ""), str):
                raise ValueError
            if "base_url" in row and not isinstance(row["base_url"], str):
                raise ValueError
            if FIELD in row:
                if row.get("api_key") or not isinstance(row[FIELD], str):
                    raise ValueError
                encrypted = base64.b64decode(row.pop(FIELD), validate=True)
                if not encrypted:
                    raise ValueError
                row["api_key"] = _crypt(encrypted, _context(name, row), True).decode("utf-8")
        return rows, original
    except (OSError, ValueError, TypeError, OverflowError, RecursionError):
        raise ValueError("无法读取模型配置或解密密钥，请检查文件及当前 Windows 用户。原文件已保留。") from None


def write(path: Path, rows: dict, original: bytes | None, *, managed: bool) -> None:
    """Protect before creating any temporary file. Never write plaintext on a DPAPI failure."""
    try:
        result = {}
        existing = json.loads(original.decode("utf-8-sig")) if original and not managed else {}
        for name, cfg in rows.items():
            row = dict(cfg)
            if managed or FIELD in existing.get(name, {}):
                key = row.get("api_key", "")
                if key:
                    row.pop("api_key")
                    encrypted = _crypt(key.encode("utf-8"), _context(name, row), False)
                    row[FIELD] = base64.b64encode(encrypted).decode("ascii")
            result[name] = row
        data = (json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode("utf-8")
        if len(data) > _LIMIT:
            raise ValueError
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".warroom-", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            if managed and read(Path(tmp))[0] != rows:
                raise ValueError
            if _snapshot(path) != original:
                raise ValueError
            os.replace(tmp, path)
        finally:
            Path(tmp).unlink(missing_ok=True)
    except (OSError, ValueError, TypeError, OverflowError, RecursionError):
        raise ValueError("无法安全保存密钥或配置已变化，请检查 Windows 用户和文件权限后重试。") from None


def protect_existing(path: Path) -> None:
    """Upgrade the managed file once. Verify a complete decrypt before replacing it."""
    with LOCK:
        if path.parent.is_symlink() or path.parent.is_junction():
            raise ValueError("密钥目录不能是链接。")
        rows,raw=read(path)
        if raw is None:return
        if any(r.get("api_key") for r in json.loads(raw.decode("utf-8-sig")).values()):
            write(path,rows,raw,managed=True)

