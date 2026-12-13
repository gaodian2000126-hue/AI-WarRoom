"""AI-WarRoom CLI. Every command uses the same scoped approval as other MCP clients."""
from __future__ import annotations

import argparse
import itertools
import json
import os
import sys
import time

import mcp_stdio

NAME = "AI-WarRoom CLI"
LABEL = "warroom-cli"
WRITE = {"post", "task-create", "task-update"}
INVALID = "AI-WarRoom 返回的授权信息或结果无效。请更新客户端后重试。"


class CliError(Exception):
    """Only fixed, credential-free messages are displayed."""


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's default error text echoes unrecognized arguments.
        self.exit(2, "命令参数无效，请使用 --help 查看用法。\n")


def parse_args(argv):
    parser = Parser(description="AI-WarRoom CLI · 首次使用请在连接中心批准 AI-WarRoom CLI。")
    sub = parser.add_subparsers(dest="cmd", required=True)
    rooms = sub.add_parser("rooms", help="列出本连接获准访问的群聊")
    read = sub.add_parser("read", help="读取群聊消息与任务")
    read.add_argument("--limit", type=int, default=25)
    read.add_argument("--since-id", type=int, default=0)
    post = sub.add_parser("post", help="以获授权的成员身份发言")
    post.add_argument("--sender", help="若指定，必须与授权成员一致")
    post.add_argument("--content", required=True)
    post.add_argument("--mentions", nargs="*", default=[])
    create = sub.add_parser("task-create", help="创建任务")
    create.add_argument("--title", required=True)
    create.add_argument("--desc", default="")
    create.add_argument("--assignee", default="")
    create.add_argument("--files", default="")
    create.add_argument("--by", help="若指定，必须与授权成员一致")
    update = sub.add_parser("task-update", help="更新任务状态")
    update.add_argument("--task", type=int, required=True)
    update.add_argument("--status", choices=["todo", "doing", "review", "done"])
    update.add_argument("--assignee")
    update.add_argument("--files")
    update.add_argument("--summary")
    for child in (parser, rooms, read, post, create, update):
        child.add_argument("--timeout", "--wait", type=float, default=argparse.SUPPRESS,
                           help="等待授权的秒数，默认 60，设为 0 立即检查")
        child.add_argument("--port", type=int, default=argparse.SUPPRESS, help="AI-WarRoom 本机服务端口")
        if child not in (parser, rooms):
            child.add_argument("--room", type=int, help="只操作该群，默认使用获授权的群")
    args = parser.parse_args(argv)
    args.timeout = getattr(args, "timeout", 60)
    if not 0 <= args.timeout <= 300 or not 1 <= getattr(args, "port", 7890) <= 65535:
        parser.error("range")
    if args.cmd == "task-update" and all(x is None for x in (args.status, args.assignee, args.files, args.summary)):
        parser.error("missing task fields")
    return args


def _endpoint(args):
    if hasattr(args, "port"):
        url = f"http://127.0.0.1:{args.port}/mcp"
    elif os.environ.get("WARROOM_MCP_URL"):
        url = os.environ["WARROOM_MCP_URL"]
    elif os.environ.get("WARROOM_URL"):
        url = os.environ["WARROOM_URL"].rstrip("/") + "/mcp"
    else:
        url = mcp_stdio.MCP_HTTP_URL
    return mcp_stdio.endpoint(url)


def _call(proxy, rid, name, arguments):
    reply = proxy.dispatch({"jsonrpc": "2.0", "method": "tools/call", "id": rid,
                            "params": {"name": name, "arguments": arguments}})
    if not isinstance(reply, dict) or reply.get("id") != rid or reply.get("jsonrpc") != "2.0":
        raise CliError(INVALID)
    if "error" in reply:
        error = reply["error"]
        if (name == "warroom_list_rooms" and isinstance(error, dict) and error.get("code") == -32002
                and str(error.get("message", "")).startswith("尚未授权")):
            return None
        raise CliError("请求已被拒绝，请核对群聊、成员权限与任务参数。")
    result = reply.get("result") or {}
    items = result.get("content")
    if (result.get("isError") or not isinstance(items, list) or len(items) != 1
            or items[0].get("type") != "text"):
        raise CliError(INVALID)
    data = json.loads(items[0]["text"])
    if not isinstance(data, dict):
        raise CliError(INVALID)
    return data


def _authorize(proxy, ids, args):
    rid = next(ids)
    hello = proxy.dispatch({"jsonrpc": "2.0", "method": "initialize", "id": rid,
                            "params": {"protocolVersion": "2025-11-25", "capabilities": {},
                                       "clientInfo": {"name": NAME, "version": "1.0"}}})
    if (not isinstance(hello, dict) or hello.get("id") != rid or hello.get("error")
            or hello.get("result", {}).get("serverInfo", {}).get("name") != "ai-warroom"):
        raise CliError("无法初始化 AI-WarRoom MCP 连接。")
    proxy.dispatch({"jsonrpc": "2.0", "method": "notifications/initialized"})
    deadline = time.monotonic() + args.timeout
    prompted = False
    while True:
        # This is the only request repeated while waiting. Never send a draft,
        # task, sender name or even the requested room before checking scope.
        data = _call(proxy, next(ids), "warroom_list_rooms", {})
        if data is not None:
            break
        if not prompted:
            hint = "如需发言或修改任务，请启用写入权限。" if args.cmd in WRITE else ""
            print("请在 AI-WarRoom「连接中心」找到 AI-WarRoom CLI，选择群聊和成员，确认后批准。"
                  + hint + "可勾选「记住授权」供下次命令使用。", file=sys.stderr, flush=True)
            prompted = True
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise CliError("等待授权超时，未发送业务请求。请重新运行命令并在连接中心批准。")
        time.sleep(min(0.6, remaining))
    rooms = data.get("rooms")
    if not isinstance(rooms, list) or len(rooms) != 1 or not isinstance(rooms[0], dict):
        raise CliError(INVALID)
    room = rooms[0].get("id")
    if type(room) is not int or room <= 0:
        raise CliError(INVALID)
    if getattr(args, "room", None) not in (None, room):
        raise CliError("指定的群聊与授权范围不符。请在连接中心核对或撤销旧授权后重新连接。")
    if args.cmd in WRITE:
        access = data.get("access")
        if (not isinstance(access, dict) or type(access.get("room")) is not int
                or access["room"] != room or access.get("write") is not True):
            raise CliError("未确认本群写入权限。请在连接中心申请写入权限，或升级 AI-WarRoom。")
        agent = access.get("agent")
        if not isinstance(agent, str) or not agent or agent in ("User", "System"):
            raise CliError(INVALID)
        if (getattr(args, "sender", None) or getattr(args, "by", None)) not in (None, agent):
            raise CliError("指定的发言人或任务创建人与授权成员不一致。")
    return rooms[0]


def _run(proxy, args):
    ids = itertools.count(1)
    room = _authorize(proxy, ids, args)
    rid = room["id"]
    if args.cmd == "rooms":
        return {"rooms": [room]}
    if args.cmd == "read":
        name, fields = "warroom_read", {"limit": args.limit, "since_id": args.since_id}
    elif args.cmd == "post":
        name, fields = "warroom_post", {"content": args.content, "mentions": args.mentions}
    elif args.cmd == "task-create":
        name = "warroom_task_create"
        fields = {"title": args.title, "description": args.desc, "assignee": args.assignee, "locked_files": args.files}
    else:
        name = "warroom_task_update"
        fields = {"task_id": args.task, "status": args.status, "assignee": args.assignee,
                  "locked_files": args.files, "result_summary": args.summary}
    fields["room_id"] = rid
    # Exactly one attempt. The service also re-checks membership, room and write
    # permission and supplies the real sender/creator from its authorization.
    data = _call(proxy, next(ids), name, {k: v for k, v in fields.items() if v is not None})
    if args.cmd == "read":
        if (data.get("room", {}).get("id") != rid or not isinstance(data.get("messages"), list)
                or not isinstance(data.get("tasks"), list)
                or any(item.get("room_id") != rid for item in data["messages"] + data["tasks"])):
            raise CliError(INVALID)
        return {k: data[k] for k in ("room", "messages", "tasks")}
    field = "message" if args.cmd == "post" else "task"
    if data.get(field, {}).get("room_id") != rid:
        raise CliError(INVALID)
    return {field: data[field]}


def main(argv=None) -> int:
    args = parse_args(argv)
    proxy = None
    try:
        proxy = mcp_stdio.Proxy(_endpoint(args), LABEL)
        out = _run(proxy, args)
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0
    except CliError as exc:
        error = str(exc)
    except KeyboardInterrupt:
        error = "命令已取消。请核对操作结果。"
    except Exception:
        error = "AI-WarRoom 连接失败或授权已撤销，请检查本机服务与连接中心。"
    finally:
        if proxy is not None:
            try:
                proxy.close()
            except Exception:
                pass
    if args.cmd in WRITE:
        error += "写入请求不会自动重发，请先核对结果。"
    print(json.dumps({"error": error}, ensure_ascii=False), file=sys.stderr)
    return 1


if __name__ == "__main__":
    for output in (sys.stdout, sys.stderr):
        output.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
