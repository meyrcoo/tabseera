import http from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { Redis } from '@upstash/redis';

const redis = new Redis({
  url: process.env.TABSEERA_REDIS_KV_REST_API_URL,
  token: process.env.TABSEERA_REDIS_KV_REST_API_TOKEN,
  enableTelemetry: false,
});
const rooms = globalThis.__tabseeraRooms ??= new Map();
const roomKey = (code) => `tabseera:room:${code}`;
// مهلة اتصال المتابع محفوظة في Redis، مستقلة عن وصول حدث close.
const WATCHER_TTL_SECONDS = 50;
const WATCHER_BEAT_MS = 10000;
const watcherAliveKey = (connId) => `tabseera:watcher:on:${connId}`;
const server = http.createServer((_req, res) => { res.writeHead(426).end('WebSocket endpoint'); });
const wss = new WebSocketServer({ server });
const suits = ['s', 'h', 'd', 'c'];
const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const basraLines = ['من صبر ظفر', 'لا ويييين', 'ماتأكدتي', 'جنونك', 'ياسلااااااام', 'الي بعدوو', 'هااااااات', 'عبدالله بيع', 'احككككككم'];
const reactionIds = new Set(['laugh', 'angry', 'finger', 'clap', 'cry', 'cool', 'yawn', 'clown']);
const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const code4 = () => Math.random().toString(36).slice(2, 6).toUpperCase();
const token = () => randomUUID();
const shuffledDeck = () => {
  const deck = [];
  for (let pack = 0; pack < 2; pack++) for (const suit of suits) for (const rank of ranks) deck.push(rank + suit);
  for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck;
};
function checkCardCounts(room) {
  const allCards = [
    ...room.deck,
    ...room.floor,
    ...room.seats.flatMap(s => s?.hand || []),
    ...(room.captured || []).flat()
  ];

  if (allCards.length !== 104) {
    throw new Error(`خطأ: عدد الأوراق ${allCards.length} وليس 104`);
  }

  for (const rank of ranks) {
    for (const suit of suits) {
      const id = rank + suit;
      const count = allCards.filter(c => c === id).length;

      if (count !== 2) {
        throw new Error(
          `خطأ في الورقة ${id}: العدد ${count} بدلاً من 2`
        );
      }
    }
  }

  return true;
}

function emptyScore() { return { jacks: 0, aces: 0, ten: 0, two: 0, last: 0, basra: 0, score: 0 }; }
function ensureRoundScores(room) {
  if (Array.isArray(room.roundScores) && room.roundScores.length === room.scores.length && room.roundScores.every(Boolean)) return;
  room.roundScores = room.scores.map((_, i) => {
    const s = emptyScore();
    s.basra = (room.seats[i]?.basra || []).reduce((sum, id) => sum + (id === '10d' ? 30 : id.startsWith('J') || id.startsWith('A') || id === '2c' ? 20 : 10), 0);
    return s;
  });
}
function makeRoom(name, ws) {
  let code; do { code = code4(); } while (rooms.has(code));
  const room = {
    code, host: 0, hostToken: null, mode: '2v2', teams: true, phase: 'lobby', closeAt: null, round: 0, deals: 0, allDeals: 6,
    dealer: 0, turn: 0, target: 252, deck: [], floor: [], visibleAt: 0, lastTaker: 0,
    watchers: [], chat: [], events: [], eventSeq: 0, localSeen: 0, basraCount: 0, lastBasraPhrase: '', winners: [], seats: Array(4).fill(null), clients: new Map(), scores: Array(4).fill(null).map(emptyScore), roundScores: Array(4).fill(null).map(emptyScore),
  };
  const t = token(); room.hostToken = t; room.seats[0] = { name: cleanName(name), token: t, connId: ws.watcherConnId, online: true, total: 0, hand: [], basra: [], bot: false };
  room.clients.set(ws, { seat: 0, watch: false, token: t, connId: ws.watcherConnId }); rooms.set(code, room);
  return { room, t };
}
function serialRoom(room) {
  const data = { ...room };
  delete data.clients; delete data.botTimer; delete data.localSeen;
  return data;
}
function applyRoom(room, data) {
  const clients = room.clients, botTimer = room.botTimer, localSeen = room.localSeen;
  Object.assign(room, data, { clients, botTimer, localSeen: localSeen ?? data.eventSeq ?? 0 });
  return room;
}
async function loadRoom(code) {
  const data = await redis.get(roomKey(code));
  if (!data) return null;
  let room = rooms.get(code);
  if (!room) { room = { ...data, clients: new Map(), localSeen: data.eventSeq || 0 }; rooms.set(code, room); }
  else applyRoom(room, data);
  return room;
}
async function saveRoom(room) {
  room.revision = (room.revision || 0) + 1;
  await redis.set(roomKey(room.code), serialRoom(room), { ex: 3600 });
}
async function withRoomLock(code, work) {
  const key = `tabseera:lock:${code}`, owner = token();
  let locked = false;
  for (let n = 0; n < 40; n++) {
    if (await redis.set(key, owner, { nx: true, px: 5000 })) { locked = true; break; }
    await pause(20);
  }
  if (!locked) throw new Error('room busy');
  try {
    const room = await loadRoom(code);
    if (!room) return false;
    await work(room);
    await saveRoom(room);
    return true;
  } finally {
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [key], [owner]);
  }
}
async function expireRoom(code) {
  const key = roomKey(code), lockKey = `tabseera:lock:${code}`, owner = token();
  if (!await redis.set(lockKey, owner, { nx: true, px: 5000 })) return false;
  try {
    const data = await redis.get(key);
    if (!data || !data.closeAt || Date.now() < Number(data.closeAt)) return false;
    await redis.del(key);
    const room = rooms.get(code);
    if (room) {
      for (const [peer] of room.clients) {
        send(peer, { t: 'gone', why: 'ended' });
        peer.close();
      }
      rooms.delete(code);
    }
    return true;
  } finally {
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [lockKey], [owner]);
  }
}
const cleanName = (s) => String(s || 'لاعب').trim().slice(0, 14) || 'لاعب';
function roomOf(ws) { for (const room of rooms.values()) if (room.clients.has(ws)) return room; return null; }
function watchers(room) { return room.watchers || []; }
function sendState(room, ev = null, revealedSeat = -1) {
  for (const [ws, client] of room.clients) {
    const you = client.watch ? -1 : client.seat;
    const state = {
      t: 'state', code: room.code, phase: room.phase, mode: room.mode, teams: room.teams,
      closeIn: room.closeAt ? Math.max(0, room.closeAt - Date.now()) : null,
      host: room.host, you, round: room.round, deals: room.deals, allDeals: room.allDeals,
      dealer: room.dealer, turn: room.turn, target: room.target,
      seats: room.seats.map((s) => s && ({ name: s.name, online: !!s.online, total: s.total, cards: s.hand.length, basra: [...s.basra], bot: !!s.bot })),
      watchers: watchers(room).map((w) => w.name || 'متابع'),
      floor: { count: room.floor.length, hidden: room.visibleAt, up: room.floor.slice(room.visibleAt) },
      hand: !client.watch && room.seats[client.seat] ? [...room.seats[client.seat].hand] : [],
      hands: client.watch ? room.seats.map((s) => s ? [...s.hand] : []) : undefined,
      scores: room.scores.map((s) => ({ ...s })), roundScores: (room.roundScores || room.scores).map((s) => ({ ...s })), winners: [...room.winners],
      ev: ev ? { ...ev, revealed: client.seat === revealedSeat ? [...(ev.revealed || [])] : [] } : null,
    };
    send(ws, state);
  }
}
function sendLobby(room) { room.phase = 'lobby'; sendState(room); }
function seatMessage(ws, room, client) { send(ws, { t: 'seat', code: room.code, token: client.token, watch: client.watch }); }
function join(ws, m, room) {
  let name = cleanName(m.name || (m.watch ? 'متابع' : 'لاعب'));
  let seat = Number.isInteger(m.seat) ? m.seat : -1;
  if (m.token) seat = room.seats.findIndex((s) => s?.token === m.token);
  let watch = !!m.watch;
  if (!watch && seat < 0) {
    const returning = room.seats.map((s, i) => ({ s, i })).filter(({ s }) => s && !s.online && !s.bot && s.name === name);
    seat = returning.length === 1 ? returning[0].i : room.seats.findIndex((s) => !s);
  }
  if (!watch && seat < 0) return send(ws, { t: 'error', msg: 'الغرفة مليانة. ادخل كمتابع.' });
  const oldSeat = !watch && seat >= 0 ? room.seats[seat] : null;
  if (oldSeat && oldSeat.token === m.token) name = oldSeat.name;
  const existingWatcher = watch && m.token ? room.watchers.find((w) => w.token === m.token) : null;
  const t = watch ? (existingWatcher?.token || m.token || token()) : (oldSeat?.token || token());
  const connId = ws.watcherConnId;
  if (!watch) room.seats[seat] = {
    ...oldSeat, name, token: oldSeat?.token || t, connId, online: true,
    total: oldSeat?.total || 0, hand: oldSeat?.hand || [],
    basra: oldSeat?.basra || [], bot: false,
  };
  const client = { seat, watch, token: t, name, connId };
  // اربط الهوية نفسها بالاتصال الجديد قبل إغلاق الاتصال السابق، سواء كان لاعبًا أو متابعًا.
  const replaced = [...room.clients.entries()].filter(([peer, pc]) => peer !== ws && pc.watch === watch && pc.token === t);
  room.clients.set(ws, client);
  for (const [peer] of replaced) {
    try { peer.close(4001, 'Session resumed on another connection'); } catch {}
  }
  if (watch) {
    const wi = room.watchers.findIndex((w) => w.token === t);
    if (wi >= 0) room.watchers[wi] = { ...room.watchers[wi], name, token: t, connId: ws.watcherConnId };
    else room.watchers.push({ token: t, name, connId: ws.watcherConnId });
  }
  seatMessage(ws, room, client);
  send(ws, { t: 'chatlog', list: room.chat.map((x) => ({ ...x, mine: x.token === t })) });
  sendState(room);
}
function scoreCard(id) {
  const rank = id.slice(0, -1), suit = id.slice(-1);
  if (rank === 'J') return ['jacks', 1];
  if (rank === 'A') return ['aces', 1];
  if (rank === '10' && suit === 'd') return ['ten', 3];
  if (rank === '2' && suit === 'c') return ['two', 2];
  return ['', 0];
}
function beginRound(room, evType = 'start') {
  room.closeAt = null;
  room.round += 1;
  room.roundScores = room.seats.map(emptyScore);
  room.phase = 'playing'; room.deals = 1; room.allDeals = room.mode === '1v1' ? 12 : 6;
  room.deck = shuffledDeck(); room.floor = [];
  for (let i = 0; i < 8; i++) { const j = room.deck.findIndex((c) => !c.startsWith('J')); room.floor.push(room.deck.splice(j, 1)[0]); }
  room.visibleAt = 7;
  for (const s of room.seats) { s.hand = []; s.basra = []; }
  room.dealer = room.round === 1 ? room.host : (room.dealer + 1) % room.seats.length;
  room.lastTaker = room.dealer;
  deal(room);
  checkCardCounts(room);
  room.turn = (room.dealer + 1) % room.seats.length;
  room.winners = [];
  sendState(room, { type: evType, dealt: true });
  runBots(room);
}
function deal(room) {
  for (let n = 0; n < 4; n++) for (const seat of room.seats) if (room.deck.length) seat.hand.push(room.deck.pop());
}
function finishRound(room, leftovers = null, finalPlay = null, revealedSeat = -1) {
  ensureRoundScores(room);
  if (room.floor.length) {
    const seat = room.lastTaker;
    (room.captured ??= Array.from({ length: room.seats.length }, () => []))[seat].push(...room.floor);
    leftovers = { seat, count: room.floor.length };
    room.floor = []; room.visibleAt = 0;
  }
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.scores[i];
    const captured = room.captured?.[i] || [];
    for (const c of captured) { const [k, n] = scoreCard(c); if (k) { s[k] += n; s.score += n; room.roundScores[i][k] += n; } }
  }
  if (room.seats[room.lastTaker]) { room.scores[room.lastTaker].last += 3; room.scores[room.lastTaker].score += 3; room.roundScores[room.lastTaker].last += 3; }
  room.seats.forEach((s, i) => { s.total = room.scores[i].score; });
  const totals = room.teams
    ? [room.seats[0].total + room.seats[2].total, room.seats[1].total + room.seats[3].total]
    : room.seats.map((s) => s.total);
  const high = Math.max(...totals); room.winners = totals.map((n, i) => n === high && n >= room.target ? i : -1).filter((i) => i >= 0);
  room.phase = room.winners.length ? 'gameEnd' : 'roundEnd';
  room.closeAt = room.phase === 'gameEnd' ? Date.now() + 10 * 60 * 1000 : null;
  // Keep the final card-play event attached to the round-end state so every client
  // can animate the last card before showing the score summary.
  sendState(room, finalPlay ? { ...finalPlay, final: true, leftovers, lastTaker: room.lastTaker } : { type: 'end', leftovers });
}
function play(room, seat, id) {
  if (room.phase !== 'playing' || room.turn !== seat) return;
  const player = room.seats[seat], at = player.hand.indexOf(id);
  if (at < 0) return;
  player.hand.splice(at, 1);
  const top = room.floor.at(-1);
  let ev;
  if (room.floor.length && (id.startsWith('J') || (top && top.slice(0, -1) === id.slice(0, -1)))) {
    const revealed = room.floor.slice(0, room.visibleAt);
    const before = [...room.floor];
    const basra = before.length === 1 && before[0].slice(0, -1) === id.slice(0, -1);
    let bonus = 0;
    if (basra) { const special = (id.startsWith('J') && before[0].startsWith('J')) || (id.startsWith('A') && before[0].startsWith('A')) || (id === '2c' && before[0] === '2c'); bonus = id === '10d' && before[0] === '10d' ? 30 : special ? 20 : 10; room.scores[seat].basra += bonus; room.scores[seat].score += bonus; ensureRoundScores(room); room.roundScores[seat].basra += bonus; player.basra.push(id); }
    room.floor = []; room.visibleAt = 0; room.lastTaker = seat;
    const firstBasra = basra && (room.basraCount || 0) === 0;
    const phraseSpecial = basra && ((id === '10d' && before[0] === '10d') || (id.startsWith('A') && before[0].startsWith('A')) || (id.startsWith('J') && before[0].startsWith('J')));
    let phrase = '';
    if (basra) {
      room.basraCount = (room.basraCount || 0) + 1;
      if (firstBasra) phrase = 'بداية الغيث قطره';
      else if (phraseSpecial) phrase = 'مبااالغه';
      else {
        const choices = basraLines.filter((line) => line !== room.lastBasraPhrase);
        phrase = choices[randomInt(choices.length)];
      }
      room.lastBasraPhrase = phrase;
    }
    ev = { type: 'play', seat, card: id, takes: true, count: before.length + 1, basra: bonus, firstBasra, phraseSpecial, phrase, revealed };
    (room.captured ??= Array.from({ length: room.seats.length }, () => []) )[seat].push(...before, id);
  } else { room.floor.push(id); ev = { type: 'play', seat, card: id, takes: false, count: 0, basra: 0, revealed: [] }; }
  checkCardCounts(room);room.turn = (room.turn + 1) % room.seats.length;
  if (room.seats.every((s) => !s.hand.length)) {
    if (room.deck.length) { room.deals++; deal(room); ev.dealt = true; }
    else { finishRound(room, null, ev, seat); return; }
  }
  sendState(room, ev, seat);
  runBots(room);
}
function runBots(room) {
  if (room.botTimer) clearTimeout(room.botTimer);
  if (room.phase !== 'playing' || !room.seats[room.turn]?.bot) return;
  room.botTimer = setTimeout(() => {
    void withRoomLock(room.code, (fresh) => {
      if (fresh.phase !== 'playing' || !fresh.seats[fresh.turn]?.bot) return;
      const s = fresh.seats[fresh.turn], card = s.hand[0];
      play(fresh, fresh.turn, card);
    }).catch(() => {});
  }, 650);
}
function roomSnapshot(room, ws) { const c = room.clients.get(ws); if (!c) return null; return c; }
function handle(ws, m, room) {
  const c = room && roomSnapshot(room, ws);
  if (!room || !c) return send(ws, { t: 'error', msg: 'ادخل غرفة أول.' });
  const seat = c.seat;
  if (m.t === 'rtc') {
    const event = { ...m, from: c.token, name: c.watch ? c.name : room.seats[seat]?.name, watch: c.watch, seat, token: c.token, seq: ++room.eventSeq };
    room.events.push(event); room.events = room.events.slice(-100); room.localSeen = event.seq;
    for (const [peer, pc] of room.clients) if (peer !== ws && (!event.to || event.to === pc.token)) send(peer, event);
    return;
  }
  if (m.t === 'chat') {
    const msg = { t: 'chat', name: c.name || room.seats[seat]?.name || 'متابع', text: String(m.text || '').slice(0, 200), mine: false, watch: c.watch, seat: c.watch ? -1 : seat, token: c.token };
    room.chat.push(msg); room.chat = room.chat.slice(-60);
    const event = { ...msg, seq: ++room.eventSeq };
    room.events.push(event); room.events = room.events.slice(-100); room.localSeen = event.seq;
    for (const [peer, pc] of room.clients) send(peer, { ...msg, mine: pc.token === c.token });
    return;
  }
  if (m.t === 'react') {
    const id = String(m.id || '');
    if (!reactionIds.has(id)) return;
    const event = { t: 'react', seat: c.watch ? -1 : seat, id, seq: ++room.eventSeq, token: c.token };
    room.events.push(event); room.events = room.events.slice(-100); room.localSeen = event.seq;
    for (const [peer] of room.clients) send(peer, event);
    return;
  }
  if (m.t === 'play' && !c.watch) {
    const card = String(m.card || '');
    const player = room.seats[seat];
    if (room.phase !== 'playing' || room.turn !== seat || !player?.hand.includes(card)) {
      send(ws, { t: 'error', msg: 'تأخر تحديث الدور، حدّثنا اللعب. جرّب مرة ثانية.' });
      sendState(room);
      return;
    }
    return play(room, seat, card);
  }
  if (m.t === 'mode' && seat === room.host && room.phase === 'lobby') {
    room.mode = m.mode === '1v1' ? '1v1' : '2v2'; room.teams = room.mode === '2v2'; room.seats = room.mode === '1v1' ? room.seats.slice(0, 2) : [...room.seats, ...Array(Math.max(0, 4-room.seats.length)).fill(null)].slice(0,4); sendState(room); return;
  }
  if (m.t === 'start' && seat === room.host) {
    if (room.phase === 'lobby' || room.phase === 'gameEnd') { room.basraCount = 0; room.lastBasraPhrase = ''; }
    if (room.phase === 'gameEnd') {
      room.round = 0; room.scores = Array.from({ length: room.mode === '1v1' ? 2 : 4 }, emptyScore);
      room.seats.forEach((s) => { if (s) s.total = 0; });
    }
    room.teams = room.mode === '2v2'; room.seats = room.seats.slice(0, room.teams ? 4 : 2);
    room.seats.forEach((s, i) => { if (!s) room.seats[i] = { name: ['الكمبيوتر 1','الكمبيوتر 2','الكمبيوتر 3'][i] || 'الكمبيوتر', token: token(), online: true, total: 0, hand: [], basra: [], bot: true }; });
    room.captured = Array.from({ length: room.seats.length }, () => []); beginRound(room); return;
  }
  if (m.t === 'next' && seat === room.host && room.phase === 'roundEnd') {
    room.captured = Array.from({ length: room.seats.length }, () => []); beginRound(room, 'start'); return;
  }
  if (m.t === 'lobby' && seat === room.host) { room.phase = 'lobby'; room.closeAt = null; room.round = 0; room.seats.forEach((s) => { s.hand=[];s.basra=[]; }); sendLobby(room); return; }
  if (m.t === 'leave') {
    // A pagehide cleanup is silent: the page is leaving, but its saved watcher
    // token must remain in browser storage for a later return.
    if (!m.silent) send(ws, { t: 'left' });
    room.clients.delete(ws);
    if (c.watch) {
      const stillConnected = [...room.clients.values()].some((x) => x.watch && x.token === c.token);
      if (!stillConnected) room.watchers = room.watchers.filter((w) => w.token !== c.token);
    }
    if (!c.watch && room.seats[seat]?.connId === c.connId) {
      const resumed = [...room.clients.values()].some((x) => !x.watch && x.token === c.token && x.connId === c.connId);
      if (!resumed) room.seats[seat].online = false;
    }
    if (!room.clients.size) rooms.delete(room.code); else sendState(room);
    return;
  }
  if (m.t === 'sit' && c.watch) {
    const i = room.seats.findIndex((s) => !s || s.bot);
    if (i >= 0) { const t = token(); room.watchers = room.watchers.filter((w) => w.token !== c.token); room.seats[i] = { name: c.name || 'لاعب', token: t, connId: c.connId, online: true, total: 0, hand: [], basra: [], bot: false }; c.watch = false; c.seat = i; c.token = t; seatMessage(ws, room, c); sendState(room); }
    return;
  }
  if (m.t === 'kick' && seat === room.host && room.seats[m.seat] && m.seat !== seat) {
    for (const [peer, pc] of room.clients) if (pc.seat === Number(m.seat)) { send(peer, { t: 'kicked' }); room.clients.delete(peer); }
    room.seats[m.seat] = null; sendState(room); return;
  }
  if (m.t === 'swap' && room.phase === 'lobby') {
    const a = Number(m.a), b = Number(m.b);
    if (a >= 0 && b >= 0 && a < room.seats.length && b < room.seats.length) [room.seats[a], room.seats[b]] = [room.seats[b], room.seats[a]];
    for (const [peer, pc] of room.clients) if (!pc.watch) pc.seat = room.seats.findIndex((s) => s?.token === pc.token);
    room.host = Math.max(0, room.seats.findIndex((s) => s?.token === room.hostToken));
    sendState(room); return;
  }
}
wss.on('connection', (ws) => {
  ws.watcherConnId = token();
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    void (async () => {
      let m;
      try { m = JSON.parse(String(raw)); } catch { return send(ws, { t: 'error', msg: 'الرسالة ما انقرت.' }); }
      try {
        if (m.t === 'create') {
          const { room } = makeRoom(m.name, ws);
          await saveRoom(room);
          const c = room.clients.get(ws);
          seatMessage(ws, room, c); send(ws, { t: 'chatlog', list: [] }); sendState(room);
          return;
        }
        if (m.t === 'join') {
          const code = String(m.code || '').toUpperCase();
          const joined = await withRoomLock(code, (room) => join(ws, m, room));
          if (!joined) send(ws, { t: 'error', msg: 'ما لقينا الغرفة. تأكد من الرمز.' });
          return;
        }
        const room = roomOf(ws);
        if (!room) return send(ws, { t: 'error', msg: 'ادخل غرفة أول.' });
        await withRoomLock(room.code, (fresh) => handle(ws, m, fresh));
      }  catch (error) {
  console.error('WebSocket Error:', error);
  send(ws, {
    t: 'error',
    msg: String(error?.message || error)
});
}
    })();
  });
  ws.on('close', () => {
    const room = roomOf(ws), c = room && room.clients.get(ws);
    if (!room || !c) return;
    room.clients.delete(ws);
    void withRoomLock(room.code, (fresh) => {
      if (c.watch) {
        // احذف سجل هذا الاتصال فقط، ولا تحذف جلسة أحدث للرمز نفسه.
        const newerConnection = [...fresh.clients.values()].some((x) => x.watch && x.token === c.token && x.connId !== c.connId);
        if (!newerConnection) {
          fresh.watchers = (fresh.watchers || []).filter((w) => w.token !== c.token || (w.connId && w.connId !== c.connId));
        }
      }
      if (!c.watch && fresh.seats[c.seat]?.connId === c.connId) {
        const resumed = [...fresh.clients.values()].some((x) => !x.watch && x.token === c.token && x.connId === c.connId);
        if (!resumed) {
          fresh.seats[c.seat].online = false;
        }
      }
      sendState(fresh);
    }).catch(() => {});
    setTimeout(() => { if (!room.clients.size) rooms.delete(room.code); }, 5 * 60 * 1000);
  });
});

// كل متابع حي يجدّد مفتاحه في Redis، والمنقطع يُحذف داخل قفل الغرفة.
async function beatWatchers() {
  for (const room of rooms.values()) {
    try {
      const localWatchers = [...room.clients.entries()]
        .filter(([peer, c]) => peer.readyState === 1 && peer.isAlive !== false && c.watch && c.connId)
        .map(([, c]) => c);
      await Promise.all(localWatchers.map((c) =>
        redis.set(watcherAliveKey(c.connId), '1', { ex: WATCHER_TTL_SECONDS })
      ));
      await withRoomLock(room.code, async (fresh) => {
        const list = fresh.watchers || [];
        if (!list.length) return;
        const alive = await Promise.all(list.map((w) =>
          w.connId ? redis.exists(watcherAliveKey(w.connId)) : 0
        ));
        const kept = list.filter((w, i) => Number(alive[i]) > 0);
        if (kept.length !== list.length) {
          fresh.watchers = kept;
          sendState(fresh);
        }
      });
    } catch (error) {
      console.error('Watcher heartbeat:', error?.message || error);
    }
  }
}
const watcherHeartbeat = setInterval(() => { void beatWatchers(); }, WATCHER_BEAT_MS);
watcherHeartbeat.unref?.();

// اكتشاف اتصالات Safari المجمّدة أو التي لم ترسل close بشكل سليم.
const heartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) { client.terminate(); continue; }
    client.isAlive = false;
    try { client.ping(); } catch { client.terminate(); }
  }
}, 30000);
heartbeat.unref?.();

setInterval(() => {
  void (async () => {
    for (const room of rooms.values()) {
      try {
        const shared = await redis.get(roomKey(room.code));
        if (!shared) {
          if (room.closeAt && Date.now() >= Number(room.closeAt)) {
            for (const [peer] of room.clients) {
              send(peer, { t: 'gone', why: 'ended' });
              peer.close();
            }
            rooms.delete(room.code);
          }
          continue;
        }
        if (shared.closeAt && Date.now() >= Number(shared.closeAt)) {
          await expireRoom(room.code);
          continue;
        }
        if (Number(shared.revision || 0) > Number(room.revision || 0)) {
          const seen = Number(room.localSeen || 0);
          applyRoom(room, shared);
          for (const event of (room.events || []).filter((x) => Number(x.seq || 0) > seen)) {
            for (const [peer, client] of room.clients) {
              if (client.token === event.token) continue;
              if (event.to && event.to !== client.token) continue;
              if (event.t === 'chat') send(peer, { ...event, mine: false });
              else send(peer, event);
            }
          }
          room.localSeen = Number(room.eventSeq || 0);
          sendState(room);
          runBots(room);
        }
      } catch { /* a single failed poll must not terminate the socket function */ }
    }
  })();
}, Math.max(250, Number(process.env.TABSEERA_SYNC_MS) || 350));
export default server;
