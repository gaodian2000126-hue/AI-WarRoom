"""Explicit per-room CLI subscriptions. No subprocess starts during discovery."""
import hashlib
import os
import re
import shutil
import threading
from pathlib import Path
import db
from connections import checked_room, read_settings, atomic_json
import codex_bridge
import deepseek_bridge
import qwen_bridge


class Bridges:
    def __init__(self,publish,port):
        self.publish = publish
        self.root = 'http://127.0.0.1:' + str(port)
        self.lock = threading.RLock()
        self.file = db.get_db_path().with_suffix('.bridges.json')
        self.rules = read_settings(self.file)
        self.active = set()
        self.requests = threading.local()
        self.handler = None
        self.epochs = {}
        self.workers = {'Codex':codex_bridge, 'DeepSeek':deepseek_bridge, 'Qwen':qwen_bridge}
        for name,module in self.workers.items():
            module.BASE_URL = self.root
            # The desktop's workers call a narrow in-process API. They never
            # need a desktop key or the ability to call the management API.
            module.http_json = self.channel(name)
        deepseek_bridge.SESSIONS_FILE = db.get_db_path().parent/'deepseek_bridge_sessions.json'
        self.paths = {}

    def refresh(self):
        results = {}
        if os.environ.get('WARROOM_SELFTEST') != '1':
            for name in self.workers:
                try:
                    if name == 'Codex':
                        binary = codex_bridge.registered_codex_exe() or shutil.which('codex.exe')
                        if not binary:
                            apps = Path(os.environ.get('ProgramFiles','C:/Program Files'))/'WindowsApps'
                            binary = next((str(p) for p in sorted(apps.glob('OpenAI.Codex_*/app/resources/codex.exe'),reverse=True) if p.is_file()),'')
                        paths = (binary,)
                    elif name == 'DeepSeek':
                        paths = deepseek_bridge.find_dsh_baton()
                    else:
                        paths = (qwen_bridge.find_qwen_cmd(),)
                    if not all(p and Path(p).is_absolute() and not str(p).startswith(('//','\\')) and Path(p).is_file() for p in paths):
                        continue
                    if name=='DeepSeek' and (Path(paths[0]).name.lower() not in ('node.exe','node','deepseek harness.exe') or Path(paths[1]).name!='server.mjs'):
                        continue
                    if name=='Qwen' and Path(paths[0]).name.lower() not in ('qwen','qwen.exe','qwen.cmd'):
                        continue
                    results[name] = tuple(str(Path(p).resolve()) for p in paths)
                except (OSError,ValueError):
                    pass
        with self.lock:
            self.paths = results

    def pin(self,agent):
        vals = self.paths.get(agent,())
        if not vals: return ''
        try:
            files=[]
            for item in vals:
                path=Path(item)
                if not path.is_file() or path.resolve()!=path:
                    return ''
                st=path.stat()
                files.append((item,st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns))
            return hashlib.sha256(repr(files).encode()).hexdigest()
        except OSError:
            return ''

    def channel(self,agent):
        def request(method,path,body=None):
            with self.lock:
                scope=getattr(self.requests,'scope',None)
                if not scope or scope[1]!=agent or not self.handler:
                    raise ValueError('无有效接话请求。')
                room,_,epoch=scope
                if epoch!=self.epochs.get((room,agent),0) or not self.enabled(room,agent):
                    raise ValueError('接话授权已失效。')
                checked_room(room,agent)
                if method=="POST" and path==f"/api/rooms/{room}/messages" and body:
                    body={**body,"reply_to":getattr(self.requests,"reply_to",0)}
                return self.handler(room,agent,method,path,body or {})
        return request

    def revoke_member(self,agent,room=None):
        with self.lock:
            rules=dict(self.rules)
            for name in self.workers:
                if name.casefold()!=agent.casefold():continue
                for key in tuple(rules):
                    num,_,member=key.partition(':')
                    if member==name and num.isdecimal() and (room is None or num==str(room)):
                        rules.pop(key)
                        marker=(int(num),name)
                        self.epochs[marker]=self.epochs.get(marker,0)+1
            if rules!=self.rules:
                self.rules=rules
                atomic_json(self.file,rules)
                self.publish('connections_changed',{})

    def snapshot(self,room):
        with self.lock:
            return [dict(agent=a, available=bool(self.paths.get(a)), enabled=self.enabled(room,a),
                busy=(room,a) in self.active, program=' · '.join(self.paths.get(a,())))
                for a in self.workers]

    def enabled(self,room,agent):
        with self.lock:
            return bool(self.pin(agent)) and self.rules.get(str(room)+':'+agent)==self.pin(agent)

    def change(self,room,agent,enable):
        checked_room(room,agent)
        with self.lock:
            if agent not in self.workers:
                raise ValueError('无法识别的桌面适配器。')
            rules = dict(self.rules)
            key = str(room)+':'+agent
            if enable:
                if not self.pin(agent):
                    raise ValueError('未找到受支持的客户端程序。')
                rules[key]=self.pin(agent)
            else:
                rules.pop(key,None)
            atomic_json(self.file,rules)
            self.rules = rules
            self.epochs[room,agent]=self.epochs.get((room,agent),0)+1
        self.publish('connections_changed',{})

    def launch(self,room,agent,cfg,reply_to=0):
        key = (room,agent)
        checked_room(room, agent)
        with self.lock:
            if not self.enabled(room,agent):
                return False
            if key in self.active:
                raise ValueError(agent+' 已在处理此群的请求。')
            paths = self.paths[agent]
            if not all(Path(p).is_file() for p in paths):
                raise ValueError('客户端位置已变更，请重新检测。')
            if not re.fullmatch(r'[\w.:/-]{0,120}',str(cfg.get('model',''))):
                raise ValueError('请检查模型标识。')
            self.active.add(key)
            epoch=self.epochs.get(key,0)
        def reply():
            self.requests.scope=(room,agent,epoch)
            self.requests.reply_to=reply_to
            self.publish('agent_typing',{'room_id':room,'agent':agent,'state':'thinking'})
            try:
                self.workers[agent].handle_reply(room,*paths)
            finally:
                del self.requests.scope
                del self.requests.reply_to
                with self.lock:
                    self.active.discard(key)
                self.publish('agent_typing',{'room_id':room,'agent':agent,'state':'idle'})
                self.publish('connections_changed',{})
        threading.Thread(target=reply,daemon=True).start()
        return True

