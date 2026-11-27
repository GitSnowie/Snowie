// Tiny WebSocket server: text chat + WebRTC signaling. All state is in memory.
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const server = http.createServer((req, res) => { res.writeHead(200); res.end('dc-clone server ok'); });
const wss = new WebSocketServer({ server });
const spaces = new Map(); // code -> space

const clean = (s, n = 24) => String(s || '').replace(/[^\w \-.]/g, '').trim().slice(0, n);
const id8 = () => crypto.randomUUID().slice(0, 8);

function getSpace(code) {
  if (!spaces.has(code)) {
    spaces.set(code, { text: { general: [] }, voice: ['Lobby'], members: new Map(), clients: new Map() });
  }
  return spaces.get(code);
}
const tx = (c, o) => c.ws.readyState === 1 && c.ws.send(JSON.stringify(o));
const bc = (sp, o) => sp.clients.forEach(c => tx(c, o));

function snapshot(sp) {
  const voiceMembers = {};
  for (const r of sp.voice) {
    voiceMembers[r] = [...(sp.members.get(r) || [])].map(id => ({ id, name: sp.clients.get(id)?.name })).filter(x => x.name);
  }
  return {
    t: 'state',
    text: Object.keys(sp.text),
    voice: sp.voice,
    users: [...sp.clients.values()].map(c => ({ id: c.id, name: c.name })),
    voiceMembers
  };
}

function leaveVoice(sp, c) {
  if (!c.room) return;
  const set = sp.members.get(c.room);
  if (set) {
    set.delete(c.id);
    set.forEach(id => { const o = sp.clients.get(id); if (o) tx(o, { t: 'vleft', id: c.id }); });
    if (!set.size && c.room.startsWith('call-')) sp.members.delete(c.room);
  }
  c.room = null;
}

wss.on('connection', ws => {
  let sp = null, me = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    if (m.t === 'join' && !me) {
      const code = clean(m.code, 32).toLowerCase() || 'main';
      sp = getSpace(code);
      me = { id: id8(), name: clean(m.name) || 'Guest', ws, room: null, code };
      sp.clients.set(me.id, me);
      tx(me, { t: 'hello', id: me.id, name: me.name, code });
      bc(sp, snapshot(sp));
      return;
    }
    if (!me) return;

    switch (m.t) {
      case 'msg': {
        const list = sp.text[m.channel]; const text = String(m.text || '').slice(0, 2000);
        if (!list || !text.trim()) return;
        const msg = { t: 'msg', channel: m.channel, from: me.name, fromId: me.id, text, ts: Date.now() };
        list.push(msg); if (list.length > 200) list.shift();
        bc(sp, msg); break;
      }
      case 'history':
        if (sp.text[m.channel]) tx(me, { t: 'history', channel: m.channel, msgs: sp.text[m.channel] });
        break;
      case 'create': {
        const n = clean(m.name, 20).toLowerCase().replace(/ /g, '-');
        if (!n) return;
        if (m.kind === 'text' && !sp.text[n]) sp.text[n] = [];
        if (m.kind === 'voice' && !sp.voice.includes(n)) sp.voice.push(n);
        bc(sp, snapshot(sp)); break;
      }
      case 'vjoin': {
        const room = String(m.room || '');
        if (!sp.voice.includes(room) && !room.startsWith('call-')) return;
        leaveVoice(sp, me);
        if (!sp.members.has(room)) sp.members.set(room, new Set());
        const existing = [...sp.members.get(room)].map(id => ({ id, name: sp.clients.get(id)?.name })).filter(x => x.name);
        sp.members.get(room).add(me.id); me.room = room;
        tx(me, { t: 'vpeers', room, peers: existing });
        bc(sp, snapshot(sp)); break;
      }
      case 'vleave': leaveVoice(sp, me); bc(sp, snapshot(sp)); break;
      case 'sig': {
        const o = sp.clients.get(m.to);
        if (o) tx(o, { t: 'sig', from: me.id, data: m.data });
        break;
      }
      case 'call': {
        const o = sp.clients.get(m.to);
        if (o && o.id !== me.id) tx(o, { t: 'incoming', from: me.id, name: me.name });
        break;
      }
      case 'call_accept': {
        const o = sp.clients.get(m.to); if (!o) return;
        const room = 'call-' + id8();
        tx(o, { t: 'call_start', room }); tx(me, { t: 'call_start', room }); break;
      }
      case 'call_decline': {
        const o = sp.clients.get(m.to); if (o) tx(o, { t: 'call_declined', name: me.name });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (!me || !sp) return;
    leaveVoice(sp, me);
    sp.clients.delete(me.id);
    if (!sp.clients.size) spaces.delete(me.code); else bc(sp, snapshot(sp));
  });
});

server.listen(process.env.PORT || 3000, () => console.log('listening'));
