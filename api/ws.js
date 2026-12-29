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
    code, host: 0, hostToken: null, mode: '2v2', teams: true, phase: 'lobby', round: 0, deals: 0, allDeals: 6,
    dealer: 0, turn: 0, target: 252, deck: [], floor: [], visibleAt: 0, lastTaker: 0,
    watchers: [], chat: [], events: [], eventSeq: 0, localSeen: 0, basraCount: 0, lastBasraPhrase: '', winners: [], seats: Array(4).fill(null), clients: new Map(), scores: Array(4).fill(null).map(emptyScore), roundScores: Array(4).fill(null).map(emptyScore),
  };
  const t = token(); room.hostToken = t; room.seats[0] = { name: cleanName(name), token: t, online: true, total: 0, hand: [], basra: [], bot: false };
  room.clients.set(ws, { seat: 0, watch: false, token: t }); rooms.set(code, room);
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
const cleanName = (s) => String(s || 'لاعب').trim().slice(0, 14) || 'لاعب';
function roomOf(ws) { for (const room of rooms.values()) if (room.clients.has(ws)) return room; return null; }
function watchers(room) { return room.watchers || []; }
function sendState(room, ev = null, revealedSeat = -1) {
  for (const [ws, client] of room.clients) {
    const you = client.watch ? -1 : client.seat;
    const state = {
      t: 'state', code: room.code, phase: room.phase, mode: room.mode, teams: room.teams,
      host: room.host, you, round: room.round, deals: room.deals, allDeals: room.allDeals,
      dealer: room.dealer, turn: room.turn, target: room.target,
      seats: room.seats.map((s) => s && ({ name: s.name, online: !!s.online, covered: !!s.coverToken, total: s.total, cards: s.hand.length, basra: [...s.basra], bot: !!s.bot })),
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
  if (m.token) seat = room.seats.findIndex((s) => s?.token === m.token || s?.coverToken === m.token);
  let watch = !!m.watch;
  if (!watch && seat < 0) {
    const returning = room.seats.map((s, i) => ({ s, i })).filter(({ s }) => s && (!s.online || s.coverToken) && !s.bot && s.name === name);
    seat = returning.length === 1 ? returning[0].i : room.seats.findIndex((s) => !s);
  }
  if (!watch && seat < 0) return send(ws, { t: 'error', msg: 'الغرفة مليانة. ادخل كمتابع.' });
  const oldSeat = !watch && seat >= 0 ? room.seats[seat] : null;
  const coverResume = !!oldSeat?.coverToken && oldSeat.coverToken === m.token;
  if (oldSeat && (oldSeat.token === m.token || (oldSeat.coverToken && oldSeat.name === name))) name = oldSeat.name;
  if (oldSeat?.coverToken && !coverResume) {
    for (const [peer, pc] of room.clients) {
      if (!pc.cover || pc.seat !== seat || pc.token !== oldSeat.coverToken) continue;
      pc.watch = true; pc.cover = false; pc.seat = -1;
      room.watchers.push({ token: pc.token, name: pc.name || 'متابع' });
      seatMessage(peer, room, pc);
    }
  }
  const t = watch ? token() : coverResume ? m.token : (oldSeat?.token || token());
  if (!watch) room.seats[seat] = { ...oldSeat, name, token: oldSeat?.token || t, online: true, total: oldSeat?.total || 0, hand: oldSeat?.hand || [], basra: oldSeat?.basra || [], bot: false, coverToken: coverResume ? m.token : null, coverName: coverResume ? (oldSeat.coverName || cleanName(m.name)) : null };
  const client = { seat, watch, token: t, name: coverResume ? (oldSeat.coverName || cleanName(m.name)) : name, cover: coverResume };
  room.clients.set(ws, client);
  if (watch) room.watchers.push({ token: t, name });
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
function takeFloor(room, seat, played) {
  const before = [...room.floor];
  const basra = before.length === 1 && before[0].slice(0, -1) === played.slice(0, -1);
  let bonus = 0;
  if (basra) {
    bonus = 10;
    if (played === '10d' && before[0] === '10d') bonus = 30;
    if ((played.startsWith('J') && before[0].startsWith('J')) || (played.startsWith('A') && before[0].startsWith('A')) || (played === '2c' && before[0] === '2c')) bonus = 20;
    room.scores[seat].basra += bonus; room.scores[seat].score += bonus; room.seats[seat].basra.push(played);
    ensureRoundScores(room); room.roundScores[seat].basra += bonus;
  }
  room.floor = []; room.visibleAt = 0; room.lastTaker = seat;
  return { type: 'play', seat, card: played, takes: true, count: before.length + 1, basra: bonus, revealed: before.slice(0, room.visibleAt) };
}
function beginRound(room, evType = 'start') {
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
function finishRound(room, leftovers = null) {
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
  const totals = room.teams ? [room.seats[0].total, room.seats[1].total] : room.seats.map((s) => s.total);
  const high = Math.max(...totals); room.winners = totals.map((n, i) => n === high && n >= room.target ? i : -1).filter((i) => i >= 0);
  room.phase = room.winners.length ? 'gameEnd' : 'roundEnd';
  if (room.phase === 'gameEnd') {
    for (let i = 0; i < room.seats.length; i++) {
      const s = room.seats[i];
      if (!s?.coverToken) continue;
      for (const [peer, pc] of room.clients) {
        if (!pc.cover || pc.seat !== i || pc.token !== s.coverToken) continue;
        pc.watch = true; pc.cover = false; pc.seat = -1;
        room.watchers.push({ token: pc.token, name: pc.name || 'متابع' });
        seatMessage(peer, room, pc);
      }
      s.online = false; s.coverToken = null; s.coverName = null;
    }
  }
  sendState(room, { type: 'end', leftovers });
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
    else { finishRound(room); return; }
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
  if (m.t === 'lobby' && seat === room.host) { room.phase = 'lobby'; room.round = 0; room.seats.forEach((s) => { s.hand=[];s.basra=[]; }); sendLobby(room); return; }
  if (m.t === 'leave') {
    // Tell the departing browser to clear its room state before removing the socket.
    // Without this acknowledgement the client stays on the table waiting for `left`.
    send(ws, { t: 'left' });
    room.clients.delete(ws);
    if (c.watch) room.watchers = room.watchers.filter((w) => w.token !== c.token);
    if (!c.watch && room.seats[seat]) {
      room.seats[seat].online = false;
      if (c.cover && room.seats[seat].coverToken === c.token) { room.seats[seat].coverToken = null; room.seats[seat].coverName = null; }
    }
    if (!room.clients.size) rooms.delete(room.code); else sendState(room);
    return;
  }
  if (m.t === 'sit' && c.watch) {
    const i = room.seats.findIndex((s) => !s || s.bot);
    if (i >= 0) { const t = token(); room.watchers = room.watchers.filter((w) => w.token !== c.token); room.seats[i] = { name: c.name || 'لاعب', token: t, online: true, total: 0, hand: [], basra: [], bot: false }; c.watch = false; c.seat = i; c.token = t; seatMessage(ws, room, c); sendState(room); }
    return;
  }
  if (m.t === 'cover' && c.watch && room.phase !== 'gameEnd') {
    const i = room.seats.findIndex((s) => s && !s.online && !s.bot);
    if (i >= 0) {
      const seatData = room.seats[i];
      seatData.coverToken = c.token; seatData.coverName = c.name || 'متابع'; seatData.online = true;
      c.watch = false; c.cover = true; c.seat = i;
      room.watchers = room.watchers.filter((w) => w.token !== c.token);
      seatMessage(ws, room, c); sendState(room);
    }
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
      } catch (error) {
  console.error('WebSocket Error:', error);
  send(ws, {
    t: 'error',
    msg: 'صار خطأ بالاتصال، جربي مرة ثانية.'
  });
}
    })();
  });
  ws.on('close', () => {
    const room = roomOf(ws), c = room && room.clients.get(ws);
    if (!room || !c) return;
    room.clients.delete(ws);
    if (c.watch) room.watchers = room.watchers.filter((w) => w.token !== c.token);
    void withRoomLock(room.code, (fresh) => {
      if (!c.watch && fresh.seats[c.seat]) {
        const resumed = [...fresh.clients.values()].some((x) => !x.watch && x.token === c.token);
        if (!resumed) {
          fresh.seats[c.seat].online = false;
          if (c.cover && fresh.seats[c.seat].coverToken === c.token) { fresh.seats[c.seat].coverToken = null; fresh.seats[c.seat].coverName = null; }
        }
      }
      sendState(fresh);
    }).catch(() => {});
    setTimeout(() => { if (!room.clients.size) rooms.delete(room.code); }, 5 * 60 * 1000);
  });
});

setInterval(() => {
  void (async () => {
    for (const room of rooms.values()) {
      try {
        const shared = await redis.get(roomKey(room.code));
        if (shared && Number(shared.revision || 0) > Number(room.revision || 0)) {
          const seen = Number(room.localSeen || 0);
          applyRoom(room, shared);
          const returned = [];
          for (const [peer, client] of room.clients) {
            if (!client.cover || (room.phase !== 'gameEnd' && room.seats[client.seat]?.coverToken === client.token)) continue;
            client.watch = true; client.cover = false; client.seat = -1;
            const watcher = { token: client.token, name: client.name || 'متابع' };
            if (!room.watchers.some((w) => w.token === watcher.token)) room.watchers.push(watcher);
            seatMessage(peer, room, client);
            returned.push(watcher);
          }
          if (returned.length) {
            await withRoomLock(room.code, (fresh) => {
              for (const watcher of returned) if (!fresh.watchers.some((w) => w.token === watcher.token)) fresh.watchers.push(watcher);
              sendState(fresh);
            });
          }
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
