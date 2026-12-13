from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

SSE_URL = os.environ.get("WARROOM_SSE_URL", "http://127.0.0.1:7890/api/events")


def is_triggered(event_name: str, payload: dict) -> bool:
    return event_name == "agent_poke" and str(payload.get("agent") or "").lower() == "antigravity"


def watch() -> int:
    seen_pokes: set[str] = set()
    while True:
        try:
            req = urllib.request.Request(SSE_URL, headers={"Accept": "text/event-stream"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                event_name = ""
                data_lines: list[str] = []
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    if line.startswith(":"):
                        continue
                    if line == "":
                        if data_lines:
                            try:
                                parsed = json.loads("\n".join(data_lines))
                                payload = parsed.get("data") if isinstance(parsed, dict) else {}
                                if isinstance(payload, dict) and is_triggered(event_name, payload):
                                    pid = str(payload.get("poke_id") or "")
                                    if pid and pid in seen_pokes:
                                        event_name = ""
                                        data_lines = []
                                        continue
                                    if pid:
                                        seen_pokes.add(pid)
                                    out = {
                                        "event": event_name,
                                        "poke_id": pid,
                                        "room_id": payload.get("room_id", 1),
                                        "trigger_msg_id": payload.get("trigger_msg_id", 0),
                                        "sender": payload.get("sender", ""),
                                        "content": payload.get("content", ""),
                                    }
                                    print(json.dumps(out, ensure_ascii=False))
                                    sys.stdout.flush()
                                    return 0
                            except Exception:
                                pass
                        event_name = ""
                        data_lines = []
                    elif line.startswith("event:"):
                        event_name = line[6:].strip()
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].strip())
        except Exception:
            time.sleep(2.0)


if __name__ == "__main__":
    raise SystemExit(watch())
