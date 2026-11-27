const $ = s => document.querySelector(s);
const SERVER = window.SERVER_URL || 'ws://localhost:3000';
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

let ws, me = {}, state = { text: [], voice: [], users: [], voiceMembers: {} };
let cur = 'general', msgs = {};
let local = null, room = null, peers = {}, muted = false, caller = null;

const send = o => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));

/* ---------- connect ---------- */
$('#joinBtn').onclick = () => {
  const name = $('#name').value.trim() || 'Guest';
  const code = $('#code').value.trim() || 'main';
  $('#status').textContent = 'Connecting… (free hosts can take ~50 s to wake up)';
  ws = new WebSocket(SERVER);
  ws.onopen = () => send({ t: 'join', name, code });
  ws.onmessage = e => handle(JSON.parse(e.data));
  ws.onclose = () => { $('#status').textContent = 'Disconnected. Reload to reconnect.'; if (!$('#app').classList.contains('hidden')) alert('Disconnected. Reload the page.'); };
  ws.onerror = () => { $('#status').textContent = 'Could not reach the server. Check docs/config.js.'; };
};

function handle(m) {
  switch (m.t) {
    case 'hello':
      me = m;
      $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
      $('#serverName').textContent = '# ' + m.code;
      $('#meBar').textContent = m.name;
      openChannel('general'); break;
    case 'state': state = m; renderLists(); break;
    case 'msg': (msgs[m.channel] ||= []).push(m); if (m.channel === cur) addMsg(m); break;
    case 'history': msgs[m.channel] = m.msgs; if (m.channel === cur) renderMsgs(); break;
    case 'vpeers': m.peers.forEach(p => makePeer(p.id, true)); break;
    case 'vleft': closePeer(m.id); break;
    case 'sig': onSignal(m.from, m.data); break;
    case 'incoming':
      caller = m.from; $('#incomingName').textContent = m.name; $('#incoming').classList.remove('hidden'); break;
    case 'call_start': $('#incoming').classList.add('hidden'); joinVoice(m.room, 'Call'); break;
    case 'call_declined': alert(m.name + ' declined the call.'); break;
  }
}

/* ---------- text ---------- */
function openChannel(c) {
  cur = c; $('#chanName').textContent = '# ' + c;
  renderLists(); renderMsgs(); send({ t: 'history', channel: c });
}
function addMsg(m) {
  const d = document.createElement('div'); d.className = 'msg';
  const t = document.createElement('small'); t.textContent = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const b = document.createElement('b'); b.textContent = m.from;
  const s = document.createElement('span'); s.textContent = m.text;
  d.append(b, t, s);
  const box = $('#messages'); box.appendChild(d); box.scrollTop = box.scrollHeight;
}
function renderMsgs() { $('#messages').innerHTML = ''; (msgs[cur] || []).forEach(addMsg); }
$('#form').onsubmit = e => {
  e.preventDefault();
  const v = $('#input').value.trim(); if (!v) return;
  send({ t: 'msg', channel: cur, text: v }); $('#input').value = '';
};
document.querySelectorAll('.plus').forEach(b => b.onclick = () => {
  const n = prompt('New ' + b.dataset.kind + ' channel name:');
  if (n) send({ t: 'create', kind: b.dataset.kind, name: n });
});

/* ---------- sidebar ---------- */
function renderLists() {
  const tl = $('#textList'); tl.innerHTML = '';
  state.text.forEach(c => {
    const d = document.createElement('div'); d.className = 'item' + (c === cur ? ' active' : '');
    d.textContent = '# ' + c; d.onclick = () => openChannel(c); tl.appendChild(d);
  });
  const vl = $('#voiceList'); vl.innerHTML = '';
  state.voice.forEach(r => {
    const d = document.createElement('div'); d.className = 'item' + (r === room ? ' active' : '');
    d.textContent = '🔊 ' + r; d.onclick = () => joinVoice(r, r); vl.appendChild(d);
    (state.voiceMembers[r] || []).forEach(u => {
      const x = document.createElement('div'); x.className = 'vmember'; x.textContent = u.name; vl.appendChild(x);
    });
  });
  const ul = $('#userList'); ul.innerHTML = '';
  state.users.forEach(u => {
    const d = document.createElement('div'); d.className = 'user';
    const n = document.createElement('span'); n.textContent = u.name + (u.id === me.id ? ' (you)' : ''); d.appendChild(n);
    if (u.id !== me.id) {
      const b = document.createElement('button'); b.textContent = '📞'; b.title = 'Call';
      b.onclick = () => { send({ t: 'call', to: u.id }); alert('Calling ' + u.name + '…'); };
      d.appendChild(b);
    }
    ul.appendChild(d);
  });
}
$('#acceptBtn').onclick = () => { send({ t: 'call_accept', to: caller }); $('#incoming').classList.add('hidden'); };
$('#declineBtn').onclick = () => { send({ t: 'call_decline', to: caller }); $('#incoming').classList.add('hidden'); };

/* ---------- voice (WebRTC mesh, audio only) ---------- */
async function joinVoice(r, label) {
  if (room === r) return;
  if (room) leaveVoice();
  try {
    local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch { alert('Microphone permission is needed for voice.'); return; }
  room = r; muted = false;
  $('#voiceBar').classList.remove('hidden'); $('#voiceRoom').textContent = label || r; $('#muteBtn').textContent = '🎤';
  send({ t: 'vjoin', room: r }); renderLists();
}
function leaveVoice() {
  send({ t: 'vleave' });
  Object.keys(peers).forEach(closePeer);
  if (local) local.getTracks().forEach(t => t.stop());
  local = null; room = null;
  $('#voiceBar').classList.add('hidden'); renderLists();
}
$('#leaveBtn').onclick = leaveVoice;
$('#muteBtn').onclick = () => {
  muted = !muted; local && local.getAudioTracks().forEach(t => t.enabled = !muted);
  $('#muteBtn').textContent = muted ? '🔇' : '🎤';
};

function makePeer(id, initiator) {
  if (peers[id]) return peers[id];
  const pc = new RTCPeerConnection(ICE);
  const p = peers[id] = { pc, chain: Promise.resolve(), audio: null };
  local && local.getTracks().forEach(t => pc.addTrack(t, local));
  pc.onicecandidate = e => e.candidate && send({ t: 'sig', to: id, data: { c: e.candidate } });
  pc.ontrack = e => {
    if (!p.audio) { p.audio = document.createElement('audio'); p.audio.autoplay = true; $('#audios').appendChild(p.audio); }
    p.audio.srcObject = e.streams[0]; p.audio.play().catch(() => {});
  };
  if (initiator) {
    p.chain = p.chain.then(async () => {
      const o = await pc.createOffer(); await pc.setLocalDescription(o);
      send({ t: 'sig', to: id, data: { sdp: pc.localDescription } });
    });
  }
  return p;
}
function onSignal(from, d) {
  if (!room) return;
  const p = makePeer(from, false);
  p.chain = p.chain.then(async () => {
    if (d.sdp) {
      await p.pc.setRemoteDescription(d.sdp);
      if (d.sdp.type === 'offer') {
        const a = await p.pc.createAnswer(); await p.pc.setLocalDescription(a);
        send({ t: 'sig', to: from, data: { sdp: p.pc.localDescription } });
      }
    } else if (d.c) {
      try { await p.pc.addIceCandidate(d.c); } catch {}
    }
  });
}
function closePeer(id) {
  const p = peers[id]; if (!p) return;
  p.pc.close(); p.audio && p.audio.remove(); delete peers[id];
}
