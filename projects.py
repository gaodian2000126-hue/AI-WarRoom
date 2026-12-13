"""Bounded local project previews. The caller owns selection and approval.

Only review data belongs in the independent work directories. A trusted review
record must retain BOTH digests returned by stage, including across restarts.
No program from the project or its work directories is run or imported.
"""
from __future__ import annotations

import contextlib
import difflib
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import threading
import unicodedata


_MAX_FILE = 32 * 1024
_MAX_TOTAL = 96 * 1024
_MAX_DIFF = 80 * 1024
_MAX_ITEMS = 16
_MAX_SCAN = 200
_LOCK = threading.RLock()
_LOCAL = threading.local()
_BOM = b'\xef\xbb\xbf'
_REPARSE = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 1024)
_HIDDEN = getattr(stat, 'FILE_ATTRIBUTE_HIDDEN', 2) | getattr(stat, 'FILE_ATTRIBUTE_SYSTEM', 4)
_EXT = set("""
    py pyi js mjs cjs ts tsx jsx vue svelte html htm css scss less
    md markdown rst txt csv json xml sql c cc cpp cxx h hh hpp cs java kt
    kts scala go rs rb php lua swift dart r jl tex graphql proto
""".split())
_SKIP = set("""
    node_modules bower_components vendor third_party third-party venv virtualenv
    site-packages __pycache__ dist build bin obj out target coverage temp tmp
    logs log backups backup cache caches packages runtime deps generated
    appdata windows programdata system32 recover recovery recycler
    ssh gnupg credentials secrets keys private certificates profiles
""".casefold().split())
_SENSITIVE = re.compile(
    r'(?:^|[._ -])(?:env(?:ironment)?|config(?:uration)?|settings|appsettings|secrets?|'
    r'credentials?|passw(?:or)?ds?|passwd|tokens?|keys?|api[_-]?key|private|auth|oauth|'
    r'cookies?|sessions?|keystore|id_rsa|id_ed25519|npmrc|netrc|pem|p12|keychain)(?:[._ -]|$)'
    r'|^(?:launchsettings|localsettings|webconfig|service[-_]?account|firebase-adminsdk|tsconfig|'
    r'package(?:-lock)?|composer(?:\.lock)?|pnpm-lock|yarn\.lock)(?:[._ -]|$)'
    r'|(?:\.min\.|\.lock$|\.generated\.)', re.I)
_SECRET = re.compile(
    r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|'
    r'\b(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA|AIza|xox[baprs]-)[\w-]{12,}|'
    r'\bbearer[ \t]+[a-z0-9._~+/-]{8,}|'
    r'\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|'
    r'://[^/\s:@]+:[^/\s@]+@|'
    r'(?:^|[^\w])(?:[\w-]*[_-])?(?:apikey|api[_-]?key|access[_-]?key|secret[_-]?key|'
    r'private[_-]?key|password|passwd|pwd|secret|client[_-]?secret|access[_-]?token|'
    r'refresh[_-]?token|auth[_-]?token|token|authorization)["\x27]?[ \t]*[:=][ \t]*'
    r'["\x27]?[^\s"\x27,;}\]]+', re.I)
_DEVICE = re.compile(r'(?:con|aux|prn|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])', re.I)
_UNSAFE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200b-\u200f'
                     r'\u2028-\u202e\u2066-\u2069\ud800-\udfff\ufeff]')


def _require(ok, reason='项目文件路径或格式不受支持。'):
    if not ok:
        raise ValueError(reason)


def _api(fn):
    @functools.wraps(fn)
    def guarded(*args, **kwargs):
        try:
            with _LOCK, contextlib.ExitStack() as handles:
                _LOCAL.handles, _LOCAL.pinned = handles, set()
                try:
                    return fn(*args, **kwargs)
                finally:
                    del _LOCAL.handles, _LOCAL.pinned
        except (OSError, UnicodeError, TypeError, RecursionError, OverflowError):
            raise ValueError('无法安全访问项目或暂存文件，请检查目录和文件权限。') from None
    return guarded


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _hash(value):
    _require(isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value), '文件摘要无效。')
    return value


def _name(part):
    folded = unicodedata.normalize('NFKC', part).casefold()
    _require(part and len(part) <= 160 and part == part.strip() and not part.startswith('.')
             and not part.endswith('.') and folded not in _SKIP and not _SENSITIVE.search(folded)
             and re.fullmatch(r'[\w .+@()\[\]-]+', part)
             and not _DEVICE.fullmatch(folded.split('.')[0].rstrip(' ')))


def _relative(value):
    _require(isinstance(value, str) and 0 < len(value) <= 384 and '\\' not in value)
    pieces = value.split('/')
    _require(len(pieces) <= 10)
    for part in pieces:
        _name(part)
    _require('.' in pieces[-1] and pieces[-1].rsplit('.', 1)[-1].lower() in _EXT,
             '只允许安全的源码或文本文件。')
    return value


def _attrs(st):
    return getattr(st, 'st_file_attributes', 0)


def _regular(st):
    _require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and not _attrs(st) & (_REPARSE | _HIDDEN),
             '拒绝链接、隐藏文件或非普通文件。')


def _identity(st):
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns]


def _pin(path):
    # An NTFS directory cannot be exchanged for a junction while this
    # non-delete-sharing handle is live. No file content access is requested.
    if os.name != 'nt' or path in _LOCAL.pinned:
        return
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    create, close = kernel.CreateFileW, kernel.CloseHandle
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    close.argtypes = [wintypes.HANDLE]
    # FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING, BACKUP_SEMANTICS |
    # OPEN_REPARSE_POINT. Inspect the directory again after acquiring the handle.
    h = create(str(path), 0, 3, None, 3, 0x02200000, None)
    _require(h != ctypes.c_void_p(-1).value, '无法锁定安全目录，请检查目录权限。')
    _LOCAL.handles.callback(close, h)
    _LOCAL.pinned.add(path)


def _folder(path, visible=False):
    _pin(path)
    st = path.lstat()
    _require(stat.S_ISDIR(st.st_mode) and not _attrs(st) & _REPARSE
             and not (visible and _attrs(st) & _HIDDEN), '目录含链接、隐藏目录或重解析点。')
    return [st.st_dev, st.st_ino]


def _path(value):
    _require(isinstance(value, (str, Path)))
    raw = str(value)
    _require(0 < len(raw) <= 2048 and not raw.replace('\\', '/').startswith('//')
             and not re.search(r'[\x00-\x1f\ud800-\udfff]', raw))
    p = Path(raw)
    _require(p.is_absolute() and p != p.parent and all(
        s not in ('.', '..') and not s.endswith((' ', '.')) and ':' not in s for s in p.parts[1:]),
        '请选择本机项目子目录，不能使用根目录或网络共享。')
    if os.name == 'nt':
        import ctypes
        _require(re.fullmatch(r'[a-zA-Z]:', p.drive)
                 and ctypes.windll.kernel32.GetDriveTypeW(p.anchor) in (2, 3, 6),
                 '项目和暂存目录必须位于本机磁盘。')
    return p


def _chain(path):
    for p in reversed([path, *path.parents][:-1]):
        _folder(p)
    _require(path.resolve(strict=True) == path, '目录存在别名或重定向。')


def _root(root):
    p = _path(root)
    for key in ('USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
                'PROGRAMDATA', 'SYSTEMROOT', 'PROGRAMFILES', 'PROGRAMFILES(X86)'):
        env = os.getenv(key)
        if not env:
            continue
        base = Path(env)
        _require(p != base and p not in base.parents, '请选择具体项目目录。')
        if key in ('USERPROFILE', 'HOME'):
            _require(p not in (base/'Desktop', base/'Documents', base/'Downloads'), '请选择具体项目目录。')
        if key in ('PROGRAMDATA', 'SYSTEMROOT', 'PROGRAMFILES', 'PROGRAMFILES(X86)'):
            _require(base not in p.parents, '不能使用系统目录。')
    _require(not any(s.startswith('.') for s in p.parts[1:]), '不能使用隐藏项目目录。')
    _require(p.name.casefold() not in _SKIP and not _SENSITIVE.search(p.name))
    _chain(p)
    _folder(p, True)
    return p


def _separate(path, other):
    _require(path != other and path not in other.parents and other not in path.parents,
             '项目、暂存和备份目录必须相互独立。')


def _storage(work, project, new=False):
    p = _path(work)
    _separate(p, project)
    _chain(p.parent)
    if new:
        try:
            p.mkdir(mode=0o700)
        except FileExistsError:
            pass
    _chain(p)
    if new:
        with os.scandir(p) as entries:
            _require(next(entries, None) is None, '请使用独立的空暂存或备份目录。')
    return p


def _file(base, rel, create=False):
    directory = base
    for piece in rel.split('/')[:-1]:
        directory /= piece
        if create:
            directory.mkdir(mode=0o700, exist_ok=True)
        _folder(directory, True)
    return base/rel


def _read(path, limit=_MAX_FILE):
    st = path.lstat()
    _regular(st)
    _require(st.st_size <= limit, '文件过大，无法安全预览。')
    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(path, flags), 'rb') as f:
        opened = os.fstat(f.fileno())
        _regular(opened)
        _require(_identity(st) == _identity(opened), '文件已变化，请重新选择。')
        data = f.read(limit + 1)
    after = path.lstat()
    _regular(after)
    _require(len(data) == st.st_size and _identity(st) == _identity(after), '文件已变化，请重新选择。')
    return data, _identity(st)


def _text(raw):
    try:
        text = raw.decode('utf-8-sig')
    except UnicodeError:
        raise ValueError('文件不是有效的 UTF-8 文本。') from None
    _require(not _UNSAFE.search(text) and '\r' not in text.replace('\r\n', ''),
             '文件包含不可安全展示的字符。')
    _require(not _SECRET.search(text), '文件疑似包含凭据，已拦截。')
    return text


@_api
def scan(root: str) -> dict:
    """Read bounded text candidates only. No file contents leave this function."""
    base = _root(root)
    result = dict(root=str(base), files=[], truncated=False)
    pending = [base]
    seen = 0
    while pending:
        directory = pending.pop()
        _chain(directory)
        with os.scandir(directory) as entries:
            for item in entries:
                seen += 1
                if seen > 4096:
                    result['truncated'] = True
                    break
                try:
                    _name(item.name)
                    path = Path(item.path)
                    rel = path.relative_to(base).as_posix()
                    st = path.lstat()
                    if stat.S_ISDIR(st.st_mode):
                        _folder(path, True)
                        if rel.count('/') < 9 and len(rel) < 384:
                            pending.append(path)
                        else:
                            result['truncated'] = True
                        continue
                    _relative(rel)
                    raw, _ = _read(path)
                    _text(raw)
                    if len(result['files']) >= _MAX_SCAN:
                        result['truncated'] = True
                        break
                    result['files'].append(dict(path=rel, size=len(raw), sha256=_sha(raw)))
                except (ValueError, OSError):
                    continue
        if seen > 4096 or len(result['files']) >= _MAX_SCAN and result['truncated']:
            break
    result['files'].sort(key=lambda entry:entry['path'].casefold())
    return result


def _unique(rows, limit):
    _require(isinstance(rows, list) and len(rows) <= limit, '文件列表过长或格式无效。')
    seen = set()
    for entry in rows:
        _require(isinstance(entry, dict))
        rel = _relative(entry.get('path'))
        key = unicodedata.normalize('NFKC', rel).casefold()
        _require(key not in seen, '多个修改指向同一文件，请只保留一项。')
        seen.add(key)
        yield rel, entry


def _snapshot(base, refs):
    result = {}
    total = 0
    for path, ref in _unique(refs, _MAX_ITEMS):
        raw, identity = _read(_file(base, path))
        _require(_sha(raw) == _hash(ref.get('sha256')), '所选文件已变化，请重新扫描并确认。')
        total += len(raw)
        _require(total <= _MAX_TOTAL, '选中文件总大小不能超过 96 KiB。')
        result[path] = raw, _text(raw), identity
    return result


@_api
def capture(root: str, refs: list) -> dict[str, str]:
    return {path:item[1] for path, item in _snapshot(_root(root), refs).items()}


def _absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        if os.name != 'nt':
            with os.scandir(path.parent) as items:
                _require(not any(f.name.casefold() == path.name.casefold() for f in items),
                         '目标已存在，不能覆盖未选文件。')
        return
    raise ValueError('目标已存在，不能覆盖未选文件。')


def _new_bytes(text, original, before):
    _require(isinstance(text, str) and len(text) <= _MAX_FILE and not _UNSAFE.search(text),
             '请提交完整、可预览的 UTF-8 文件内容。')
    if '\r\n' in before and '\n' not in before.replace('\r\n', ''):
        text = text.replace('\r\n', '\n').replace('\n', '\r\n')
    elif '\n' in before and '\r\n' not in before:
        text = text.replace('\r\n', '\n')
    body = (_BOM if original.startswith(_BOM) else b'') + text.encode('utf-8')
    _require(len(body) <= _MAX_FILE, '文件超过 32 KiB。')
    _require(text.strip(), '不能提交空文件或清空现有文件。')
    _text(body)
    return body, text


def _diff(rel, old, new, added):
    left, right = old.splitlines(True), new.splitlines(True)
    _require(len(left) + len(right) <= 5000, '修改行数过多，无法完整预览。')
    rows = difflib.unified_diff(left, right, fromfile='/dev/null' if added else 'a/'+rel, tofile='b/'+rel)
    diff = ''.join(row if row.endswith('\n') else row+'\n\\ No newline at end of file\n' for row in rows)
    _require(diff and len(diff.encode('utf-8')) <= _MAX_DIFF, '差异过长或为空，无法完整预览。')
    return diff


def _write(path, data):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0),
                          0o600), 'wb') as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())


def _json(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


@_api
def stage(root: str, work: Path, refs: list, changes: list) -> list[dict]:
    base = _root(root)
    selected = _snapshot(base, refs)
    entries, previews, writes = {}, [], []
    total = 0
    for rel, change in _unique(changes, _MAX_ITEMS):
        path = _file(base, rel)
        added = rel not in selected
        if added:
            _absent(path)
        original, old, identity = selected.get(rel, (b'', '', None))
        body, content = _new_bytes(change.get('content'), original, old)
        total += len(body)
        _require(total <= _MAX_TOTAL, '提议文件总大小不能超过 96 KiB。')
        if original == body:
            continue
        digest = _sha(body)
        previews.append(dict(path=rel, kind='new' if added else 'edit', sha256=digest,
                             diff=_diff(rel, old, content, added)))
        entries[rel] = dict(original=None if added else _sha(original), identity=identity, sha256=digest)
        if not added:
            writes.append(('original/'+rel, original))
        writes.append(('proposed/'+rel, body))
    manifest = _json(dict(root=str(base), directory=_folder(base), files=entries))
    directory = _storage(work, base, new=True)
    for rel, data in writes:
        _write(_file(directory, rel, create=True), data)
    _write(directory/'manifest.json', manifest)
    return [dict(row, manifest_sha256=_sha(manifest)) for row in previews]


def _review(base, work, rel, request):
    raw, _ = _read(work/'manifest.json', 64 * 1024)
    _require(_sha(raw) == _hash(request.get('manifest_sha256')), '暂存清单已变化，请重新评审。')
    try:
        manifest = json.loads(raw)
        _require(manifest['root'] == str(base) and manifest['directory'] == _folder(base),
                 '项目目录已变更，请重新评审。')
        row = manifest['files'][rel]
        sha = _hash(request.get('sha256'))
        _require(row['sha256'] == sha, '审批文件与预览不一致。')
        original, identity = row['original'], row['identity']
    except (KeyError, TypeError, json.JSONDecodeError):
        raise ValueError('暂存清单无效或文件未获评审。') from None
    data, _ = _read(_file(work, 'proposed/'+rel))
    _require(_sha(data) == sha and _text(data).strip(), '提议文件已变化，请重新评审。')
    before = None
    if original is not None:
        before, _ = _read(_file(work, 'original/'+rel))
        _require(_sha(before) == _hash(original), '暂存原件已变化，请重新评审。')
    return dict(rel=rel, path=_file(base, rel), before=before, identity=identity, data=data)


def _check(op):
    path = op['path']
    if op['before'] is None:
        _absent(path)
    else:
        _require(path.lstat().st_mode & stat.S_IWUSR, '选中的文件为只读，不能合并。')
        _require(_read(path) == (op['before'], op['identity']), '原文件已被修改或替换，合并已停止。')


def _fresh_move(src, dest):
    # No operation may silently replace an unknown file, including one created
    # between the final check and publication. Both names are on the same volume.
    if os.name == 'nt':
        os.rename(src, dest)
    else:
        os.link(src, dest, follow_symlinks=False)
        os.unlink(src)


def _scratch(path):
    return path.with_name('.warroom-'+secrets.token_hex(16)+'.tmp')


def _publish(op):
    _check(op)
    path = op['path']
    if op['before'] is not None:
        # Retain the exact old file on this volume until the entire batch is
        # committed. A late edit is restored untouched, never overwritten.
        held = _scratch(path)
        _fresh_move(path, held)
        op['held'] = held
        _require(_read(held) == (op['before'], op['identity']), '合并时原文件已变化。')
    _fresh_move(op['temp'], path)
    op['published'] = True
    _require(_read(path) == (op['data'], op['new_identity']), '写入期间文件发生了变化。')


def _rollback(ops):
    ok = True
    for op in reversed(ops):
        try:
            if op.get('published'):
                _require(_read(op['path']) == (op['data'], op['new_identity']))
                _fresh_move(op['path'], op['temp'])
            if 'held' in op:
                _fresh_move(op['held'], op['path'])
        except (ValueError, OSError):
            ok = False
    if not ok:
        raise ValueError('回滚时检测到外部改动，已保留原件和备份，请手动核对。')


def _discard(path, data, identity):
    # Only temporary copies still matching our exact bytes and identity.
    with contextlib.suppress(OSError, ValueError):
        if _read(path) == (data, identity):
            path.unlink()


@_api
def merge(root: str, requests: list, backup: Path) -> list[str]:
    base = _root(root)
    destination = _path(backup)
    _separate(destination, base)
    ops = []
    for rel, request in _unique(requests, 4 * _MAX_ITEMS):
        work = _storage(request.get('work'), base)
        _separate(work, destination)
        op = _review(base, work, rel, request)
        _check(op)
        ops.append(op)
    _require(ops, '请先选择要合并的文件。')

    # Check the whole batch before creating a backup or touching the project.
    directory = _storage(destination, base, new=True)
    audit = []
    for op in ops:
        before = op['before']
        if before is not None:
            saved = _file(directory, op['rel'], create=True)
            _write(saved, before)
            _require(_read(saved)[0] == before, '备份校验失败。')
        audit.append(dict(path=op['rel'], original=None if before is None else _sha(before),
                          sha256=_sha(op['data'])))
    _write(directory/'.warroom-merge.json', _json(dict(root=str(base), files=audit)))

    try:
        for op in ops:
            path = op['path']
            temp = _scratch(path)
            _write(temp, op['data'])
            if os.name != 'nt' and op['before'] is not None:
                os.chmod(temp, stat.S_IMODE(path.lstat().st_mode) & 0o777)
            raw, identity = _read(temp)
            _require(raw == op['data'], '暂存写入校验失败。')
            op.update(temp=temp, new_identity=identity)
        for op in ops:
            _publish(op)
        for op in ops:
            _require(_read(op['path']) == (op['data'], op['new_identity']), '合并期间项目文件已变化。')
            if 'held' in op:
                _require(_read(op['held']) == (op['before'], op['identity']), '合并期间原文件被其他程序修改。')
    except BaseException:
        _rollback(ops)
        raise
    finally:
        for op in ops:
            if 'temp' in op:
                _discard(op['temp'], op['data'], op['new_identity'])
    for op in ops:
        if 'held' in op:
            _discard(op['held'], op['before'], op['identity'])
    return [op['rel'] for op in ops]
