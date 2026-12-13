"""UTF-8 stdio connector. Only the live AI-WarRoom service can authorize and run tools."""
from __future__ import annotations

import argparse
import http.client
import ipaddress
import json
import os
import re
import secrets
import stat
import sys
import threading
import time
from urllib.parse import urlsplit

import db
import secret_store

MCP_HTTP_URL = os.environ.get("WARROOM_MCP_URL", "http://127.0.0.1:7890/mcp")
HEARTBEAT = 12
MAX_WAITS = 8
EXPIRED = "会话已失效，请手动重新连接 AI-WarRoom。"
REVOKED = "此连接已被拒绝或撤销，请在客户端手动重新连接。"


class ProxyError(Exception):
    pass


class StatusError(ProxyError):
    def __init__(self, status):
        self.status = status
        super().__init__(f"AI-WarRoom 返回 HTTP {status}，请检查连接状态。")


def endpoint(url):
    p = urlsplit(url)
    if (p.scheme != "http" or p.path != "/mcp" or p.query or p.fragment
            or p.username is not None or not p.hostname or "%" in p.hostname or p.port == 0):
        raise ValueError("invalid endpoint")
    addr = ipaddress.ip_address("127.0.0.1" if p.hostname == "localhost" else p.hostname)
    if not addr.is_loopback:
        raise ValueError("loopback only")
    return str(addr), p.port or 80


def client_label(req):
    info = (req.get("params") or {}).get("clientInfo") or {}
    name = re.sub("[^a-z0-9]", "", str(info.get("name") or "").lower())
    for known in ("codex", "claude", "cursor", "antigravity", "qwen", "vscode", "deepseek", "copilot"):
        if known in name:
            return known
    return "vscode" if "visualstudiocode" in name else name[:30] or "mcp"


def instance_key(label):
    if not re.fullmatch("[a-z0-9_-]{1,30}", label):
        raise ProxyError("客户端标识无效。")
    folder = db.get_db_path().parent / "connector-keys"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = folder / f"client-{label}.key"
    if folder.is_symlink() or getattr(folder,"is_junction",lambda:False)() or path.is_symlink():
        raise ProxyError("凭据目录或文件不能是链接。")
    purpose="mcp-client:"+label
    # Publish complete ciphertext atomically. Two clients starting together
    # must use the same identity, even when upgrading a legacy key.
    try:
        for _ in range(8):
            old=None
            try:
                old=path.lstat()
            except FileNotFoundError:
                key=secrets.token_hex(32)
            if old is not None:
                if not stat.S_ISREG(old.st_mode) or old.st_nlink!=1 or old.st_size>8192:
                    raise ValueError
                with path.open("r",encoding="ascii") as src:
                    if not os.path.samestat(old,os.fstat(src.fileno())):
                        continue
                    value=src.read(8193)
                if value.startswith("dpapi1."):
                    key=secret_store.unprotect(value[7:],purpose)
                    if not re.fullmatch("[0-9a-f]{64}",key):raise ValueError
                    return key
                if not re.fullmatch("[0-9a-f]{64}",value):
                    raise ValueError
                key=value
            encrypted="dpapi1."+secret_store.protect(key,purpose)
            if not secrets.compare_digest(secret_store.unprotect(encrypted[7:],purpose),key):
                raise ValueError
            temp=path.with_name(path.name+"."+secrets.token_hex(12)+".tmp")
            try:
                with temp.open("x",encoding="ascii") as dst:
                    dst.write(encrypted)
                    dst.flush()
                    os.fsync(dst.fileno())
                if old is None:
                    try:
                        if os.name=="nt":os.rename(temp,path)
                        else:os.link(temp,path)
                    except FileExistsError:
                        continue
                else:
                    now=path.lstat()
                    if not os.path.samestat(old,now) or old.st_mtime_ns!=now.st_mtime_ns:continue
                    os.replace(temp,path)
                return key
            finally:
                temp.unlink(missing_ok=True)
    except (ValueError,OSError):
        pass
    raise ProxyError("无法读取或保护本机连接凭据，请检查 Windows 用户和数据目录。")


def protect_existing_keys():
    folder = db.get_db_path().parent/"connector-keys"
    if not folder.exists():return
    if folder.parent.is_symlink() or folder.parent.is_junction() or folder.is_symlink() or folder.is_junction():
        raise ProxyError("密钥目录不能是链接。")
    for file in folder.iterdir():
        match=re.fullmatch(r"client-([a-z0-9_-]{1,30})\.key",file.name)
        if match:instance_key(match[1])


def _wait_limit(req):
    params = req.get("params")
    if req.get("method") != "tools/call" or not isinstance(params, dict):
        return 0
    args = params.get("arguments", {})
    if not isinstance(args, dict):
        return 0
    if params.get("name") == "warroom_wait_mention":
        return 120
    if params.get("name") == "warroom_team" and args.get("action") == "wait":
        return 90
    return 0


def timeout_for(req):
    limit = _wait_limit(req)
    if not limit:
        return 6
    seconds = req["params"].get("arguments", {}).get("timeout_seconds", 45)
    return max(5, min(limit, seconds)) + 15 if type(seconds) is int else 6


class Proxy:
    def __init__(self, address, client=""):
        self.address = address
        self.client = client
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.sid = self.version = ""
        self.initial = None
        self.ready = self.revoked = False
        self.last_recovery = float("-inf")

    def http(self, method, path, request=None, headers=None):
        # HTTPConnection uses the validated literal address, no proxies or redirects.
        data = json.dumps(request, ensure_ascii=False).encode("utf-8") if request else None
        opts = {"Accept": "application/json, text/event-stream", "Connection": "close", **(headers or {})}
        if data:
            opts["Content-Type"] = "application/json"
        timeout = 1.5 if method == "DELETE" else timeout_for(request or {})
        conn = http.client.HTTPConnection(*self.address, timeout=timeout)
        try:
            conn.request(method, path, body=data, headers=opts)
            response = conn.getresponse()
            if not 200 <= response.status < 300:
                # Drain a short HTTP error before closing the socket on Windows.
                # A truncated body must not change a revocation into a retry.
                if response.length is not None and 0 < response.length <= 65536:
                    try:
                        response.read(response.length)
                    except (OSError, http.client.HTTPException):
                        pass
                raise StatusError(response.status)
            limit = 32 * 1024 * 1024
            raw = response.read(limit + 1)
            if len(raw) > limit:
                raise ProxyError("服务响应过大，请减少读取的消息条数。")
            body = json.loads(raw.decode("utf-8")) if raw.strip() else None
            return body, response.getheader("Mcp-Session-Id", "")
        finally:
            conn.close()

    def initialize(self, req):
        health, _ = self.http("GET", "/api/health")
        if not isinstance(health, dict) or health.get("service") != "ai-warroom":
            raise ProxyError("此端口未运行 AI-WarRoom，已取消连接。")
        label = self.client or client_label(req)
        res, sid = self.http("POST", "/mcp", req, {"X-WarRoom-Client": label, "X-WarRoom-Instance": instance_key(label)})
        if not isinstance(res, dict) or res.get("id") != req.get("id"):
            raise ProxyError("无法验证初始化响应。")
        if "error" in res:
            return res
        version = (res.get("result") or {}).get("protocolVersion", "")
        if not re.fullmatch(r"[!-~]{1,256}", sid) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", version):
            raise ProxyError("AI-WarRoom 没有返回有效的会话标识或协议版本，请升级应用。")
        self.sid, self.version, self.initial = sid, version, req
        return res

    def headers(self):
        return {"Mcp-Session-Id": self.sid, "MCP-Protocol-Version": self.version}

    def recover(self, old):
        with self.lock:
            if self.revoked or self.stop.is_set():
                raise ProxyError(REVOKED)
            if self.sid == old:
                self.sid = ""
                now = time.monotonic()
                if now - self.last_recovery < 60 or not self.initial:
                    raise ProxyError(EXPIRED)
                self.last_recovery = now
                if "error" in self.initialize(self.initial):
                    raise ProxyError(EXPIRED)
                if self.ready:
                    note = {"jsonrpc":"2.0", "method":"notifications/initialized"}
                    self.http("POST", "/mcp", note, self.headers())
            if not self.sid:
                raise ProxyError(EXPIRED)
            return self.headers()

    def forward(self, req):
        method = req["method"]
        with self.lock:
            if self.revoked:
                raise ProxyError(REVOKED)
            if self.stop.is_set():
                raise ProxyError(EXPIRED)
            if method == "initialize":
                if self.initial:
                    raise ProxyError("请勿重复初始化，请重新启动此连接。")
                return self.initialize(req)
            if not self.sid:
                raise ProxyError(EXPIRED if self.initial else "请先初始化 MCP 连接。")
            headers = self.headers()
        # Do not block heartbeats while a long-polling tool is in progress.
        try:
            response, _ = self.http("POST", "/mcp", req, headers)
        except StatusError as exc:
            if exc.status != 404:
                raise
            headers = self.recover(headers["Mcp-Session-Id"])
            if method not in ("ping", "tools/list", "notifications/initialized"):
                raise ProxyError("已重新连接，请核对结果。原请求未重发。")
            response, _ = self.http("POST", "/mcp", req, headers)
        if method == "notifications/initialized":
            with self.lock:
                self.ready = True
        return response

    def dispatch(self, req):
        try:
            return self.forward(req)
        except StatusError as exc:
            if exc.status == 403:
                with self.lock:
                    self.revoked, self.sid = True, ""
                raise ProxyError(REVOKED) from None
            raise
        except (OSError, http.client.HTTPException, ValueError, TypeError, AttributeError, OverflowError, RecursionError):
            raise ProxyError("AI-WarRoom 连接异常。请核对结果，原请求未重发。") from None

    def heartbeat(self):
        while not self.stop.wait(HEARTBEAT):
            with self.lock:
                if self.revoked:
                    return
                if not self.sid:
                    continue
            try:
                self.dispatch({"jsonrpc":"2.0", "id":"wr-ping", "method":"ping"})
            except ProxyError:
                pass

    def close(self):
        self.stop.set()
        with self.lock:
            if self.sid:
                try:
                    self.http("DELETE", "/mcp", headers=self.headers())
                except (ProxyError, OSError, http.client.HTTPException, ValueError):
                    pass
                self.sid = ""


def error(rid, code, message):
    return {"jsonrpc":"2.0", "id":rid, "error":{"code":code, "message":message}}


def serve(proxy, source, sink):
    """Run ordinary requests in order. Only long polls may finish out of order."""
    output_lock = threading.Lock()
    workers_lock = threading.Lock()
    workers = set()

    def emit(response):
        # One complete JSON-RPC line per write, even for large simultaneous replies.
        line = json.dumps(response, ensure_ascii=False) + "\n"
        with output_lock:
            if not proxy.stop.is_set():
                try:
                    sink.write(line)
                    sink.flush()
                except (BrokenPipeError, OSError, ValueError):
                    proxy.stop.set()

    def dispatch(req):
        try:
            response = proxy.dispatch(req)
            if response is None and "id" in req:
                response = error(req["id"], -32001, "服务没有返回结果。")
        except ProxyError as exc:
            response = error(req.get("id"), -32001, str(exc))
        if "id" in req:
            emit(response)

    def poll(req):
        try:
            dispatch(req)
        finally:
            with workers_lock:
                workers.discard(threading.current_thread())

    try:
        for line in source:
            if proxy.stop.is_set():
                break
            if not line.strip():
                continue
            try:
                req = json.loads(line)
            except (ValueError, RecursionError):
                emit(error(None, -32700, "JSON 解析失败。"))
                continue
            if not isinstance(req, dict) or not isinstance(req.get("method"), str):
                emit(error(None, -32600, "无效的 JSON-RPC 请求。"))
                continue
            if not _wait_limit(req):
                dispatch(req)
                continue
            if "id" not in req:
                continue
            # Never queue unbounded waits or let them delay a post or heartbeat.
            with workers_lock:
                if len(workers) < MAX_WAITS:
                    worker = threading.Thread(target=poll, args=(req,), daemon=True)
                    workers.add(worker)
                    try:
                        worker.start()
                    except RuntimeError:
                        workers.discard(worker)
                    else:
                        continue
            emit(error(req["id"], -32001, "当前连接的守候请求已满，请稍后重试。"))
    finally:
        # DELETE wakes both mention and team waiters. Do not wait out a stalled
        # backend's entire long-poll timeout when the caller has closed stdin.
        proxy.close()
        deadline = time.monotonic() + 0.5
        with workers_lock:
            remaining = tuple(workers)
        for worker in remaining:
            worker.join(max(0, deadline - time.monotonic()))


def main():
    parser = argparse.ArgumentParser(description="AI-WarRoom local MCP connector")
    parser.add_argument("--client", default="")
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    try:
        url = MCP_HTTP_URL if args.port is None else f"http://127.0.0.1:{args.port}/mcp"
        proxy = Proxy(endpoint(url), args.client)
    except ValueError:
        sys.exit("WARROOM_MCP_URL 必须指向本机 HTTP /mcp 地址。")
    threading.Thread(target=proxy.heartbeat, daemon=True).start()
    serve(proxy, sys.stdin, sys.stdout)


if __name__ == "__main__":
    main()
