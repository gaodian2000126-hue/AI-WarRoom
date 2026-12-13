"""Local MCP pairing. Never use clientInfo (a self-reported name) as an access key."""
import hashlib
import json
import logging
import os
import re
import secrets
import stat
import threading
import time
from datetime import datetime

import db

VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
WRITE = {'warroom_post', 'warroom_task_create', 'warroom_task_update', 'warroom_team'}
ALLOWED = WRITE | {'warroom_read', 'warroom_list_rooms', 'warroom_wait_mention'}
_TEAM_ACTIONS = ('join','status','wait','claim','progress','submit','release')
_MAX_ID = (1 << 63) - 1
_EVENT_SIZE = 64 * 1024
_EVENT_FIELDS = {'ts','action','room','agent','write','remembered','cause'}
_CAUSES = {'manual','tool','member_removed','room_removed','scope_changed','team_only'}
_INPUTS = {
    'warroom_list_rooms': set(),
    'warroom_read': {'room_id','limit','since_id'},
    'warroom_post': {'room_id','content','sender','mentions','reasoning','attachments'},
    'warroom_task_create': {'room_id','title','description','assignee','locked_files','created_by'},
    'warroom_task_update': {'room_id','task_id','assignee','status','locked_files','result_summary'},
    'warroom_wait_mention': {'room_id','agent','after_seq','context_limit','timeout_seconds'},
    'warroom_team': {'room_id','action','label','task_id','expected_version','files','result','timeout_seconds','auto_join'},
}


def _integer(value, lo=1, hi=_MAX_ID):
    # Python treats True, 1.0 and 1 as equal. They are distinct JSON types.
    if type(value) is not int or not lo <= value <= hi:
        raise ValueError('参数必须是指定范围内的整数。')
    return value


def _member(agent):
    return (isinstance(agent, str) and bool(re.fullmatch(r'[\w-]{1,32}', agent))
            and agent.casefold() not in ('system','user'))


def _text(value, size=None):
    if not isinstance(value,str) or (size is not None and len(value)>size) or '\x00' in value or re.search('[\ud800-\udfff]',value):
        raise ValueError('文本参数格式或长度无效。')
    return value


def _validate(name, args):
    if (not isinstance(name,str) or name not in _INPUTS or not isinstance(args,dict)
            or not args.keys() <= _INPUTS[name]):
        raise ValueError('未知工具或参数无效。')
    for field,lo,hi in (('room_id',1,_MAX_ID),('task_id',1,_MAX_ID),('since_id',0,_MAX_ID),
                        ('expected_version',1,_MAX_ID),('after_seq',0,_MAX_ID),('limit',1,200),
                        ('context_limit',1,100),('timeout_seconds',5,90 if name=='warroom_team' else 120)):
        if field in args:
            _integer(args[field],lo,hi)
    for field,size in (('sender',64),('agent',32),('assignee',32),('created_by',64),('title',512),
                       ('description',65536),('reasoning',131072),('locked_files',16384),
                       ('content',131072),('result_summary',65536),('label',None),('result',32000)):
        if field in args:
            _text(args[field],size)
    if name=='warroom_team':
        if args.get('action') not in _TEAM_ACTIONS:
            raise ValueError('协作操作无效。')
        if 'auto_join' in args and (type(args['auto_join']) is not bool or args['action']!='join'):
            raise ValueError('auto_join 仅允许在 join 时指定布尔值。')
        if args.get('auto_join') and 'room_id' not in args:
            raise ValueError('自动加入需要明确指定目标群 room_id。')
        files = args.get('files',[])
        if not isinstance(files,list):
            raise ValueError('文件列表格式无效。')
        for path in files:
            _text(path)
    if name=='warroom_task_create' and not args.get('title','').strip():
        raise ValueError('任务标题不能为空。')
    if name=='warroom_task_update':
        if 'task_id' not in args or not args.keys()-{'task_id','room_id'}:
            raise ValueError('需要指定任务和待更新字段。')
        if 'status' in args and args['status'] not in db.VALID_TASK_STATUSES:
            raise ValueError('任务状态无效。')
    if name=='warroom_post':
        if 'content' not in args or (not args['content'].strip() and not args.get('attachments')):
            raise ValueError('消息内容不能为空。')
        for field,count in (('mentions',128),('attachments',16)):
            items = args.get(field,[])
            if not isinstance(items,list) or len(items)>count:
                raise ValueError('提及或附件列表格式无效。')


def _validate_references(room, args):
    mentions = args.get('mentions',[])
    assignee = args.get('assignee','')
    if mentions or assignee:
        members = set(db.list_room_members(room))
        if any(not isinstance(m,str) or m not in members for m in mentions) or (assignee and assignee not in members):
            raise ValueError('只能指定当前群聊中的成员。')
    if not args.get('attachments'):
        return
    allowed = {a['url']:a for m in db.list_messages(room,limit=100)
               for a in (m.get('attachments') or []) if isinstance(a,dict) and isinstance(a.get('url'),str)}
    verified=[]
    for item in args['attachments']:
        if isinstance(item,dict) and item.keys() <= {'name','url'}:
            _text(item.get('name',''),256)
            item=item.get('url')
        if (not isinstance(item,str) or not re.fullmatch(r'/api/uploads/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*',item)
                or item not in allowed):
            raise ValueError('只能引用当前群聊中已有的附件。')
        # The original metadata decides the name and extension, never the requesting client.
        verified.append({'url':item,'name':allowed[item].get('name','')})
    args['attachments']=verified


def checked_room(room, member):
    _integer(room)
    if not _member(member):
        raise ValueError('请在群成员中加入对应的 AI 后再授权。')
    db.init_db()
    with db.connect() as conn:
        row=conn.execute('''SELECT rm.joined_at FROM room_members rm
            JOIN rooms r ON r.id=rm.room_id JOIN members m ON m.id=rm.member_id
            WHERE rm.room_id=? AND rm.member_id=?''',(room,member)).fetchone()
    if not row:
        raise ValueError('请在群成员中加入对应的 AI 后再授权。')
    return row['joined_at']


def atomic_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + '.' + secrets.token_hex(6) + '.tmp')
    try:
        with temp.open('x', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def read_settings(path):
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


def _event_valid(row):
    if (not isinstance(row,dict) or row.keys()!=_EVENT_FIELDS
            or not isinstance(row['action'],str) or row['action'] not in WRITE | {'approve','revoke'}
            or not isinstance(row['cause'],str) or row['cause'] not in _CAUSES
            or type(row['write']) is not bool or type(row['remembered']) is not bool
            or not isinstance(row['ts'],str) or len(row['ts'])!=25):
        return False
    try:
        if datetime.fromisoformat(row['ts']).isoformat(timespec='seconds')!=row['ts']:
            return False
    except ValueError:
        return False
    if row['room'] is None:
        return row['agent'] is None and row['action']=='revoke'
    return type(row['room']) is int and 0<row['room']<=_MAX_ID and _member(row['agent'])


def _regular_size(path):
    try:
        info=path.lstat()
    except FileNotFoundError:
        return 0
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or
            getattr(info,'st_file_attributes',0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise OSError('Unsafe audit target')
    return info.st_size


class Pairings:
    def __init__(self, publish):
        self.lock = threading.RLock()
        self.publish = publish
        self.peers = {}
        self.file = db.get_db_path().with_suffix('.grants.json')
        self.saved = read_settings(self.file)
        try:
            self._saved_at = self.file.stat().st_mtime
        except OSError:
            self._saved_at = 0
        self._dirty = False
        self._audit_paths = [db.get_db_path().with_suffix(s) for s in ('.security.jsonl','.security.1.jsonl')]
        self.audit_warning = False
        self.waiters = {}
        self.revoked = {}
        self.team = None
        self.team_scope = None
        self.team_closed = None

    def changed(self):
        self.publish('connections_changed', {})

    def _record(self, action, grant, remembered, cause):
        # Never serialize a peer, request, tool arguments, key digest or session ID.
        rule=grant if isinstance(grant,dict) else {}
        row=dict(ts=db.now_iso(),action=action,room=rule.get('room'),agent=rule.get('agent'),
                 write=rule.get('write') is True,remembered=bool(remembered),cause=cause)
        if not _event_valid(row):
            return
        current,previous=self._audit_paths
        raw=(json.dumps(row,ensure_ascii=True,separators=(',',':'))+'\n').encode('ascii')
        try:
            current.parent.mkdir(exist_ok=True,parents=True)
            if _regular_size(current)+len(raw)>_EVENT_SIZE:
                _regular_size(previous)
                os.replace(current,previous)
            fd=os.open(current,os.O_WRONLY|os.O_CREAT|os.O_APPEND|getattr(os,'O_BINARY',0)|getattr(os,'O_NOFOLLOW',0),0o600)
            with os.fdopen(fd,'ab') as handle:
                handle.write(raw)
        except OSError:
            # A completed task or post must not be retried because the audit disk is full.
            self.audit_warning=True

    def security_events(self, limit=50):
        _integer(limit,1,100)
        rows=[]
        with self.lock:
            for path in self._audit_paths:
                try:
                    if not _regular_size(path):
                        continue
                    with path.open('rb') as f:
                        lines=f.read(_EVENT_SIZE).splitlines()
                    for line in reversed(lines):
                        if len(line)>1024:
                            continue
                        try:
                            row=json.loads(line)
                        except (ValueError,RecursionError):
                            continue
                        if _event_valid(row):
                            rows.append(row)
                            if len(rows)>=limit:
                                return rows
                except OSError:
                    self.audit_warning=True
        return rows

    def _flush(self):
        if self._dirty:
            try:
                atomic_json(self.file,self.saved)
            except OSError:
                return False
            self._dirty=False
        return True

    def _finish_session(self, sid):
        # Called with the pairing lock held, after removing the peer.
        for key, item in list(self.waiters.items()):
            if item['sid'] == sid:
                self.waiters.pop(key)
                item['event'].set()
        if self.team_closed is not None:
            try:
                self.team_closed(sid)
            except Exception:
                # Cleanup failures must not prevent persisting a revocation.
                logging.getLogger(__name__).warning('协作会话清理失败，请检查任务状态。')

    def _discard(self, sids, identities, reason):
        # The caller holds the same lock as tool dispatch and membership updates.
        records={}
        for ident in identities:
            rule=self.saved.pop(ident)
            if isinstance(rule,dict):
                records[id(rule)]=(rule,True)
            self._dirty=True
        for sid in sids:
            peer=self.peers.pop(sid)
            rule=peer['grant']
            records.setdefault(id(rule),(rule,False))
            self.revoked[sid]=time.monotonic()
            self._finish_session(sid)
        persisted=self._flush()
        for rule,remembered in records.values():
            self._record('revoke',rule,remembered,reason)
        if sids or identities:
            self.changed()
        if not persisted and reason!='scope_changed':
            raise ValueError('已断开本次授权，但无法保存撤销状态。请检查数据目录并重试。')
        return len(records)

    def _revoke_scope(self, match, reason):
        with self.lock:
            sids=[sid for sid,p in self.peers.items() if p['grant'] and match(p['grant'])]
            ids=[i for i,g in self.saved.items() if isinstance(g,dict) and match(g)]
            return self._discard(sids,ids,reason)

    def revoke_for_room(self, room, agent=None):
        _integer(room)
        if agent is not None and not _member(agent):
            raise ValueError('成员标识无效。')
        return self._revoke_scope(
            lambda g:g.get('room')==room and (agent is None or g.get('agent')==agent),
            'room_removed' if agent is None else 'member_removed')

    def revoke_for_agent(self, agent):
        if not _member(agent):
            raise ValueError('成员标识无效。')
        return self._revoke_scope(
            lambda g:isinstance(g.get('agent'),str) and g['agent'].casefold()==agent.casefold(),
            'member_removed')

    def _check_scopes(self):
        # Compare the grant to the current membership, including removals made
        # while the application was offline. Unchanged members retain joined_at.
        if not self.saved and not any(p['grant'] for p in self.peers.values()):
            self._flush()
            return
        db.init_db()
        with db.connect() as conn:
            members={(r[0],r[1]):r[2] for r in conn.execute('''SELECT rm.room_id,rm.member_id,rm.joined_at
                    FROM room_members rm JOIN rooms r ON r.id=rm.room_id JOIN members m ON m.id=rm.member_id''')}

        def valid(rule, legacy=False):
            if not isinstance(rule,dict) or type(rule.get('write')) is not bool:
                return False
            room,agent=rule.get('room'),rule.get('agent')
            if type(room) is not int or not _member(agent):
                return False
            joined=members.get((room,agent))
            if not joined:
                return False
            if 'joined_at' not in rule and legacy:
                try:
                    stamp=datetime.fromisoformat(joined)
                    if stamp.tzinfo is None or stamp.timestamp()>self._saved_at:
                        return False
                except (ValueError,TypeError,OverflowError,OSError):
                    return False
                rule['joined_at']=joined
                self._dirty=True
            return rule.get('joined_at')==joined

        ids=[i for i,g in self.saved.items() if not re.fullmatch('[a-f0-9]{64}',i) or not valid(g,True)
             or not isinstance(g.get('name'),str) or not isinstance(g.get('client'),str)]
        sids=[sid for sid,p in self.peers.items() if p['grant'] and not valid(p['grant'])]
        self._discard(sids,ids,'scope_changed')

    def prune(self):
        with self.lock:
            now = time.monotonic()
            self.revoked = {sid:t for sid,t in self.revoked.items() if now-t < 3600}
            self._check_scopes()
            for sid, peer in list(self.peers.items()):
                lifetime = 42 if peer['identity'] else 1800
                if now - peer['seen'] > lifetime and not peer.get('waiting'):
                    self.close(sid)

    def start(self, body, headers):
        params=body.get('params',{}) if isinstance(body,dict) else None
        if not isinstance(params,dict) or not isinstance(params.get('clientInfo',{}),dict):
            raise ValueError('客户端信息无效。')
        name = _text(params.get('clientInfo',{}).get('name','MCP Client'),256)
        name = re.sub(r'[\x00-\x1f\x7f]', '', name).strip()[:64] or 'MCP Client'
        label = headers.get('X-WarRoom-Client', '')
        key = headers.get('X-WarRoom-Instance', '')
        ident = ''
        if label or key:
            if (not isinstance(label,str) or not re.fullmatch('[a-z0-9_-]{1,30}',label)
                    or not isinstance(key,str) or not re.fullmatch('[a-f0-9]{64}', key)):
                raise ValueError('客户端连接凭据格式无效。')
            ident = hashlib.sha256((key + ':' + label + ':' + name).encode()).hexdigest()
        sid = secrets.token_urlsafe(32)
        with self.lock:
            self.prune()
            if len(self.peers) >= 80:
                raise ValueError('连接数达到上限，请关闭空闲客户端。')
            self.peers[sid] = {
                'id':secrets.token_hex(10), 'name':name, 'client':label, 'identity':ident,
                'seen':time.monotonic(), 'ready':False, 'waiting':False, 'sequence':0,
                'grant':self.saved.get(ident) if ident else None,
                'version':params.get('protocolVersion') if params.get('protocolVersion') in VERSIONS else VERSIONS[0]
            }
        self.changed()
        return sid

    def active(self, sid, touch=True):
        with self.lock:
            if not isinstance(sid,str) or sid not in self.peers:
                return None
            self.prune()
            peer = self.peers.get(sid)
            if peer and touch:
                peer['seen'] = time.monotonic()
            return peer

    def ready(self, sid):
        with self.lock:
            if isinstance(sid,str) and sid in self.peers:
                self.peers[sid]['ready'] = True
                self.changed()

    def close(self, sid):
        with self.lock:
            if not isinstance(sid,str) or not self.peers.pop(sid, None):
                return False
            self._finish_session(sid)
            self.changed()
            return True

    def snapshot(self):
        with self.lock:
            self.prune()
            rows, live = [], set()
            for p in self.peers.values():
                grant = p['grant'] or {}
                remembered=bool(grant) and self.saved.get(p['identity']) is grant
                if remembered:
                    live.add(p['identity'])
                rows.append(dict(id=p['id'], name=p['name'], client=p['client'],
                    transport='stdio' if p['identity'] else 'HTTP',
                    status='pending' if not grant else 'initializing' if not p['ready'] else 'listening' if p['waiting'] else 'connected',
                    seconds=int(time.monotonic()-p['seen']), remembered=remembered,
                    room=grant.get('room'), agent=grant.get('agent'), write=bool(grant.get('write'))))
            for ident, rule in self.saved.items():
                if ident not in live and isinstance(rule, dict):
                    rows.append(dict(id='saved-'+ident[:20], name=rule.get('name','MCP'), client=rule.get('client',''),
                        transport='stdio', status='offline', remembered=True, room=rule.get('room'),
                        agent=rule.get('agent'), write=bool(rule.get('write'))))
            return rows

    def approve(self, uid, room, agent, write, remember):
        if not isinstance(uid,str) or not re.fullmatch('[0-9a-f]{20}',uid):
            raise ValueError('连接申请标识无效。')
        if type(write) is not bool or type(remember) is not bool:
            raise ValueError('写入权限与记忆选项必须是布尔值。')
        with self.lock:
            self.prune()
            joined=checked_room(room,agent)
            p = next((p for p in self.peers.values() if p['id']==uid), None)
            if not p or p['grant']:
                raise ValueError('申请已失效或已处理，请刷新。')
            grant = dict(room=room,agent=agent,write=write,name=p['name'],client=p['client'],joined_at=joined)
            if remember:
                if not p['identity']:
                    raise ValueError('此连接不支持记住授权。')
                if p['identity'] in self.saved:
                    raise ValueError('同一客户端已有记忆授权，请先撤销旧授权。')
                saved = dict(self.saved)
                saved[p['identity']] = grant
                atomic_json(self.file, saved)
                self.saved = saved
                self._dirty=False
            p['grant'] = grant
            self._record('approve',grant,remember,'manual')
            self.changed()

    def revoke(self, uid):
        if not isinstance(uid,str) or not re.fullmatch('(?:saved-)?[0-9a-f]{20}',uid):
            raise ValueError('授权标识无效。')
        with self.lock:
            ident = next((k for k in self.saved if 'saved-'+k[:20]==uid), '')
            for p in self.peers.values():
                if p['id']==uid:
                    # Denying one pending application must not revoke a different,
                    # separately approved session belonging to the same client.
                    if p['grant'] and self.saved.get(p['identity']) is p['grant']:
                        ident = p['identity']
                    break
            sids=[sid for sid,p in self.peers.items() if p['id']==uid or
                  (ident and p['identity']==ident and p['grant'] is self.saved[ident])]
            if not sids and not ident:
                raise ValueError('此授权已失效，请刷新。')
            return self._discard(sids,[ident] if ident else [],'manual')

    def _grant(self, sid):
        if not isinstance(sid,str):
            raise ValueError('会话标识无效。')
        self.prune()
        p = self.peers.get(sid)
        if not p or not p['grant']:
            raise ValueError('尚未授权。请在 AI-WarRoom 的「连接中心」选择群聊和成员并批准申请。')
        if not p['ready']:
            raise ValueError('请先完成 MCP 初始化。')
        return p['grant']

    def tool(self, sid, name, args, run, meta=None):
        _validate(name,args)
        started = time.monotonic()
        with self.lock:
            grant = self._grant(sid)
            # An optional desktop-approved secondary scope is for warroom_team only.
            # It never mutates the connection's primary grant or the remembered rule.
            if name == 'warroom_team' and self.team_scope is not None:
                args = dict(args)
                if args['action']=='wait':
                    # A single timeout covers approval and waiting for a task.
                    args['_deadline'] = started + args.get('timeout_seconds',45)
                grant = self.team_scope(sid,grant,args,meta)
                if grant.get('pending') is True:
                    # A pairing receipt carries no access and must never reach a tool.
                    return grant
            room, agent = grant['room'], grant['agent']
            if name in WRITE and not grant['write']:
                raise ValueError('此连接只读，无法发言或修改任务。')
            if name == 'warroom_list_rooms':
                return {'rooms':[db.get_room(room)],'access':{'room':room,'agent':agent,'write':grant['write']}}
            if args.get('room_id',room) != room:
                raise ValueError('不在已授权的群聊范围内。')
            args = dict(args,room_id=room)
            _validate_references(room,args)
            if name == 'warroom_task_update':
                if not any(t['id']==args.get('task_id') for t in db.list_tasks(room)):
                    raise ValueError('此任务不属于已授权群聊。')
            if name=='warroom_task_create':
                args['created_by'] = agent
            if name=='warroom_post':
                args['sender'] = agent
            if name == 'warroom_team':
                callback = self.team
                if callback is None:
                    raise ValueError('协作服务暂不可用。')
                peer = self.peers[sid]
                remembered = self.saved.get(peer['identity']) is grant
                audit = args['action'] not in ('status','wait')
            elif name != 'warroom_wait_mention':
                result=run(name,args)
                if name in WRITE:
                    self._record(name,grant,self.saved.get(self.peers[sid]['identity']) is grant,'tool')
                return result
            else:
                if not grant['write']:
                    raise ValueError('只读连接无法参与接话。')
                if args.get('agent',agent) != agent:
                    raise ValueError('只能监听已授权的成员。')
                seconds = args.get('timeout_seconds',45)
                count = args.get('context_limit',20)
                key = room,agent
                if key in self.waiters:
                    raise ValueError('该群已有客户端正在为此成员守候。')
                item = {'sid':sid, 'event':threading.Event()}
                self.waiters[key] = item
                self.peers[sid]['waiting'] = True
                self.changed()
        if name == 'warroom_team':
            # Never hold the pairing lock across a long poll. The service must
            # recheck this exact peer and grant under the lock before acting.
            result = callback(sid,peer,grant,args,meta)
            if audit:
                with self.lock:
                    self._record(name,grant,remembered,'tool')
            return result
        item['event'].wait(seconds)
        with self.lock:
            if self.waiters.get(key) is item:
                self.waiters.pop(key)
            if sid in self.peers:
                self.peers[sid].update(waiting=False, seen=time.monotonic())
            self.changed()
            if self._grant(sid) is not grant:
                raise ValueError('授权已变更，请重新发起接话。')
            poke = item.get('poke')
            if not poke:
                return dict(triggered=False,timed_out=True,last_seq=self.peers[sid]['sequence'],agent=agent)
            context = run('warroom_read',dict(room_id=room,limit=count))
            return dict(context,triggered=True,timed_out=False,last_seq=poke['seq'],agent=agent,room_id=room,poke=poke)

    def notify(self, room, agent, trigger, sender, content):
        with self.lock:
            if type(room) is not int or not _member(agent):
                return False
            slot = self.waiters.get((room,agent))
            if not slot or slot['event'].is_set():
                return False
            self.prune()
            if slot is not self.waiters.get((room,agent)):
                return False
            peer=self.peers[slot['sid']]
            peer['sequence'] += 1
            slot['poke'] = dict(poke_id=secrets.token_hex(8), room_id=room, agent=agent,
                trigger_msg_id=trigger, sender=sender, content=content[:200], ts=time.time(), seq=peer['sequence'])
            slot['event'].set()
            return True

