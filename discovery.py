"""Read only known MCP config files. The only writer is configure() after UI consent.

The discovery response is a strict allow-list. Never run a configured command, resolve
a hostname, probe a socket, or leak a path, URL, token or parser error from a client.
"""
from __future__ import annotations

import codecs
import hashlib
import ipaddress
import json
import os
import stat
import sys
import tempfile
import threading
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

_NAMES = {
    "codex": "Codex", "claude": "Claude Desktop", "cursor": "Cursor",
    "vscode": "VS Code", "antigravity": "Antigravity", "qwen": "Qwen Code",
    "copilot": "GitHub Copilot",
}
_SCRIPT = str(Path(__file__).resolve().with_name("mcp_stdio.py"))
_LIMIT = 2 * 1024 * 1024
_LOCK = threading.RLock()
_ENDPOINT_KEYS = ("url", "httpUrl", "serverUrl", "sseUrl", "serverURL")


class _Blocked(ValueError):
    """Safe, fixed text for display to the user."""


def _profile_root(home: Path, root: Path) -> Path:
    # A complete profile may have been moved to another local drive. Only
    # accept the same profile name at a drive root. Check every child normally.
    if (os.name == "nt" and root.parent == home and root.name in (".codex", ".gemini")
            and root.is_junction()):
        try:
            dest = Path(os.readlink(root).removeprefix("\\\\?\\"))
            if (dest.is_absolute() and len(dest.drive)==2 and dest.parent==Path(dest.anchor)
                    and dest.name==root.name and not dest.is_junction() and not dest.is_symlink()):
                import ctypes
                if ctypes.windll.kernel32.GetDriveTypeW(dest.anchor) == 3:
                    return dest
        except (OSError,ValueError):
            pass
    return root


def _locations() -> dict[str, tuple[Path, ...]]:
    home = Path.home()
    roaming = Path(os.environ.get("APPDATA") or home / "AppData/Roaming")
    gemini = _profile_root(home,Path(os.environ.get("GEMINI_HOME") or home / ".gemini"))
    codex = _profile_root(home,Path(os.environ.get("CODEX_HOME") or home / ".codex"))
    return {
        "codex": (codex / "config.toml",),
        "claude": (roaming / "Claude/claude_desktop_config.json",),
        "cursor": (home / ".cursor/mcp.json",),
        "vscode": (roaming / "Code/User/mcp.json",),
        "antigravity": (gemini / "config/mcp_config.json", gemini / "antigravity/mcp_config.json"),
        "qwen": (home / ".qwen/settings.json",),
        "copilot": (Path(os.environ.get("COPILOT_HOME") or home / ".copilot") / "mcp-config.json",),
    }


def _check_id(cid: str) -> None:
    if not isinstance(cid, str) or cid not in _NAMES:
        raise ValueError("不支持的客户端。")


def _section(cid: str) -> str:
    return {"codex": "mcp_servers", "vscode": "servers"}.get(cid, "mcpServers")


def _key(cid: str) -> str:
    return "ai_warroom" if cid == "codex" else "ai-warroom"


def _entry(cid: str, legacy=False) -> dict:
    value = {"command": sys.executable, "args": ["-X", "utf8", "-B", _SCRIPT, "--client", cid]}
    port = os.environ.get("WARROOM_PORT", "7890")
    if port != "7890" and port.isdigit() and 0 < int(port) <= 65535:
        value["args"].extend(["--port",port])
    if cid in ("vscode", "copilot"):
        value["type"] = "stdio"
    if cid == "copilot":
        value["tools"] = ["warroom_list_rooms", "warroom_read", "warroom_wait_mention",
                          "warroom_post", "warroom_task_create", "warroom_task_update"]
        if not legacy:
            value["tools"].append("warroom_team")
    return value


def snippet(client_id: str, legacy=False) -> str:
    """Only the new registration, never content taken from another app."""
    _check_id(client_id)
    entry = _entry(client_id, legacy)
    key = _key(client_id)
    if client_id == "codex":
        return "[mcp_servers." + key + "]\n" + "\n".join(
            name + " = " + json.dumps(value, ensure_ascii=False) for name, value in entry.items())
    return json.dumps({_section(client_id): {key: entry}}, ensure_ascii=False, indent=2)


def _stat(path: Path) -> os.stat_result | None:
    # Reject directory junctions, symlinks, UNC/device paths and hard-linked files.
    if not path.is_absolute() or ".." in path.parts or path.drive.startswith("\\\\") or str(path).startswith("//"):
        raise _Blocked("配置路径不安全，请手动配置。")
    if os.name == "nt" and any(part.endswith((".", " ")) or ":" in part for part in path.parts[1:]):
        raise _Blocked("配置路径不安全，请手动配置。")
    for part in (*reversed(path.parents), path):
        try:
            st = part.lstat()
        except FileNotFoundError:
            return None
        if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise _Blocked("配置路径包含链接，请手动配置。")
        if part != path and not stat.S_ISDIR(st.st_mode):
            raise _Blocked("配置路径无效，请手动配置。")
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > _LIMIT:
        raise _Blocked("配置文件类型或大小不适合自动修改。")
    return st


def _read(path: Path) -> bytes | None:
    st = _stat(path)
    if st is None:
        return None
    with path.open("rb") as stream:
        if not os.path.samestat(st, os.fstat(stream.fileno())):
            raise _Blocked("文件已被替换，请重新检测。")
        data = stream.read(_LIMIT + 1)
    if len(data) > _LIMIT:
        raise _Blocked("文件过大，请手动配置。")
    return data


def _unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise _Blocked("配置存在重复键，请先在客户端处理。")
    return result


def _parse(cid: str, text: str) -> dict:
    if cid == "codex":
        doc = tomllib.loads(text)
    else:
        def invalid(_):
            raise _Blocked("配置包含非标准 JSON，请手动配置。")
        doc = json.loads(text, object_pairs_hook=_unique, parse_constant=invalid)
    section = _section(cid)
    if not isinstance(doc, dict) or any(k != section and k.casefold() in ("mcpservers", "mcp_servers", "servers") for k in doc):
        raise _Blocked("无法确认 MCP 配置格式，请手动配置。")
    table = doc.get(section, {})
    if not isinstance(table, dict) or any(not isinstance(x, dict) for x in table.values()):
        raise _Blocked("MCP 配置格式不符，请手动配置。")
    return doc


def _local_endpoint(value) -> tuple[int, str] | None:
    if not isinstance(value, str) or any(ord(ch) < 32 for ch in value):
        return None
    try:
        u = urlsplit(value)
        if u.scheme not in ("http", "https") or not u.port or u.username is not None or not u.hostname:
            return None
        if u.hostname != "localhost" and not ipaddress.ip_address(u.hostname).is_loopback:
            return None
        return u.port, u.path
    except ValueError:
        return None


def _summarize(result: dict, table: dict) -> bool:
    conflict, ports = False, set()
    for name, entry in table.items():
        if name.casefold().replace("-", "").replace("_", "") in ("aiwarroom",):
            conflict = True
        urls = [entry[key] for key in _ENDPOINT_KEYS if key in entry]
        if not urls and isinstance(entry.get("command"), str) and entry["command"].strip() and entry.get("type", "stdio") in ("stdio", "local"):
            result["stdio_count"] += 1
            args = entry.get("args")
            if isinstance(args, list) and any(
                isinstance(x, str) and os.path.normcase(x) == os.path.normcase(_SCRIPT) for x in args
            ):
                result["registered"] = True
        for url in urls:
            endpoint = _local_endpoint(url)
            if endpoint:
                port, path = endpoint
                ports.add(port)
                if path.rstrip("/") == "/mcp" and str(port) == (os.environ.get("WARROOM_PORT") or "7890"):
                    result["registered"] = True
    result["ports"] = sorted(ports)
    return conflict


def _fields(text: str, start: int) -> dict[str, tuple[int, int, int]]:
    """Offsets of object members in already validated JSON, preserving all other bytes."""
    decoder = json.JSONDecoder()
    fields = {}
    i = start + 1
    while True:
        while text[i].isspace():
            i += 1
        if text[i] == "}":
            return fields
        key_start = i
        name, i = decoder.raw_decode(text, i)
        i = text.index(":", i) + 1
        while text[i].isspace():
            i += 1
        value_start = i
        _, i = decoder.raw_decode(text, i)
        fields[name] = (key_start, value_start, i)
        while text[i].isspace():
            i += 1
        if text[i] == "}":
            return fields
        i += 1


def _edit(cid: str, text: str, remove: bool, new_table: bool, legacy=False) -> str:
    section, key = _section(cid), _key(cid)
    doc = _parse(cid, text)
    table = doc.setdefault(section, {})
    drop_table = remove and new_table and len(table) == 1
    if remove:
        if table.get(key) != _entry(cid, legacy):
            raise _Blocked("该条目已被修改，无法自动撤回。")
        del table[key]
        if drop_table:
            del doc[section]
    else:
        table[key] = _entry(cid)
    nl = "\r\n" if "\r\n" in text else "\n"
    if cid == "codex":
        def block(eol):
            return eol + snippet(cid).replace("\n", eol) + eol
        if remove:
            matches = [block(eol) for eol in ("\n", "\r\n") if block(eol) in text]
            if len(matches) != 1 or text.count(matches[0]) != 1:
                raise _Blocked("配置块已被改写，请手动撤回。")
            left, _, right = text.partition(matches[0])
            # Another app may have appended a new table past our last newline.
            boundary = nl if left and right and not left.endswith("\n") else ""
            changed = left + boundary + right
        else:
            changed = text + block(nl)
    else:
        obj = text.index("{")
        root = _fields(text, obj)
        if section in root and not drop_table:
            obj = root[section][1]
            fields, target = _fields(text, obj), key
        else:
            fields, target = root, section
        if not remove:
            pos = list(fields.values())[-1][2] if fields else obj + 1
            sep = ("," + (nl + ("  " if target == section else "    ") if "\n" in text else " ")) if fields else ""
            value = doc[section] if target == section else _entry(cid)
            insert = sep + json.dumps(target) + ": " + json.dumps(value, ensure_ascii=False)
            changed = text[:pos] + insert + text[pos:]
        else:
            keys = list(fields)
            idx = keys.index(target)
            start, _, end = fields[target]
            if idx:
                start = fields[keys[idx - 1]][2]
            elif len(keys) > 1:
                end = fields[keys[1]][0]
            changed = text[:start] + text[end:]
    if len(changed.encode("utf-8")) > _LIMIT - 3 or _parse(cid, changed) != doc:
        raise _Blocked("无法确保其他设置保持原样，请手动配置。")
    return changed


def _proof(cid: str, new_table: bool, legacy=False) -> bytes:
    digest = hashlib.sha256(snippet(cid,legacy).encode("utf-8")).hexdigest()
    return f"AI-WarRoom 1 {cid} {int(new_table)} {digest}\n".encode("ascii")


def _inspect(cid: str):
    result = dict(id=cid, name=_NAMES[cid], detected=False, registered=False, editable=False,
                  ports=[], stdio_count=0, reason="", owned=False)
    try:
        paths = _locations()[cid]
        path = next((p for p in paths if _stat(p) is not None), None)
        if not path:
            # Missing files are never created. Do not follow an unknown profile path.
            result["reason"] = "未找到现有配置文件，可复制配置到客户端。"
            return result, None
        result["detected"] = True
        raw = _read(path)
        if raw is None:
            raise _Blocked("配置已变更，请重新检测。")
        text = raw.decode("utf-8-sig")
        doc = _parse(cid, text)
        table = doc.get(_section(cid), {})
        conflict = _summarize(result, table)
        marker = path.with_name("." + path.name + ".ai-warroom-managed")
        proof = _read(marker)
        new_table = _section(cid) not in doc
        legacy = False
        if proof is not None:
            legacy = cid=="copilot" and proof in (_proof(cid,True,True),_proof(cid,False,True))
            new_table = proof == _proof(cid, True, legacy)
            if proof != _proof(cid, new_table, legacy) or table.get(_key(cid)) != _entry(cid,legacy):
                raise _Blocked("检测到外部修改，请手动核对原有配置。")
            result["owned"] = True
        elif result["registered"]:
            raise _Blocked("已由客户端配置，保留现有条目。")
        elif conflict:
            raise _Blocked("已存在同名条目，请手动核对。")
        if not os.access(path, os.W_OK) or not os.access(path.parent, os.W_OK) or not (path.stat().st_mode & stat.S_IWRITE):
            raise _Blocked("配置文件只读，请手动配置。")
        changed = _edit(cid, text, result["owned"], new_table, legacy)
        after = (codecs.BOM_UTF8 if raw.startswith(codecs.BOM_UTF8) else b"") + changed.encode("utf-8")
        result["editable"] = True
        result["reason"] = "已写入配置，需在客户端批准并重新加载。" if result["owned"] else "可添加 AI-WarRoom，写入前会在原目录备份。"
        return result, (path, raw, after, marker, _proof(cid, new_table,legacy))
    except _Blocked as exc:
        result["reason"] = str(exc)
    except (ValueError, OSError, RecursionError, RuntimeError, OverflowError, IndexError):
        result["reason"] = "无法安全读取或修改配置，请在客户端手动添加。"
    return result, None


def discover() -> list[dict]:
    with _LOCK:
        return [_inspect(cid)[0] for cid in _NAMES]


def _write(stream, data: bytes) -> None:
    with stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _commit(plan, remove: bool) -> None:
    path, before, after, marker, proof = plan
    if _read(path) != before or _read(marker) != (proof if remove else None):
        raise _Blocked("配置已变更，请重新检测。")
    mode = stat.S_IMODE(path.stat().st_mode)
    prefix = "." + path.name + ".ai-warroom-"
    backup_fd, _ = tempfile.mkstemp(prefix=prefix, suffix=".bak", dir=path.parent)
    _write(os.fdopen(backup_fd, "wb"), before)
    fd, tmp = tempfile.mkstemp(prefix=prefix, suffix=".tmp", dir=path.parent)
    created = False
    try:
        _write(os.fdopen(fd, "wb"), after)
        os.chmod(tmp, mode)
        if not remove:
            with marker.open("xb") as out:
                created = True
                _write(out, proof)
        if _read(path) != before or _read(marker) != proof or _read(Path(tmp)) != after:
            raise _Blocked("配置已变更，请重新检测。")
        os.replace(tmp, path)
        created = False
        if remove and _read(marker) == proof:
            marker.unlink()
    finally:
        Path(tmp).unlink(missing_ok=True)
        if created and _read(marker) == proof:
            marker.unlink()


def configure(client_id: str, remove: bool = False) -> dict:
    """Add one entry on request or remove only our unchanged entry."""
    _check_id(client_id)
    if type(remove) is not bool:
        raise ValueError("撤回参数无效。")
    with _LOCK:
        state, plan = _inspect(client_id)
        if plan is None:
            raise ValueError(state["reason"])
        if remove != state["owned"]:
            raise ValueError("不能撤回非本程序写入的配置。" if remove else "已添加此配置。")
        try:
            _commit(plan, remove)
        except _Blocked:
            raise
        except (OSError, ValueError, RuntimeError, OverflowError):
            raise ValueError("未能完成配置，请检查权限并重新检测。") from None
        return _inspect(client_id)[0]

