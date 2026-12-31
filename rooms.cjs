// السيرفر هو الحكم: يعرف كل الورق، ويرسل لكل لاعب ورقه هو بس.
// الغرفة نفسها محفوظة بالمخزن (store.js)، وهنا بس اللاعبين المتصلين بهذا السيرفر.
const { randomInt, randomUUID, createHash } = require('crypto');
const { Game, RULES } = require('./game.cjs');

const MODES = { '1v1': 2, '2v2': 4 }; // الطور وعدد لاعبينه
const MAX_WATCHERS = 10;
const CHAT_MAX = 200, CHAT_GAP = 500;
const REACTIONS = ['laugh', 'angry', 'finger', 'clap', 'cry', 'cool', 'yawn', 'clown'];
const REACT_GAP = 600;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['بو سالم', 'أم خالد', 'بو ناصر', 'أم فهد'];

const cleanName = (v) => [...String(v ?? '').replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, 14).join('').trim();
const cleanText = (v) => [...String(v ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, CHAT_MAX).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// رقم الصوت: ثابت لنفس الشخص، وما يكشف هويته الحقيقية
const vidOf = (pid) => createHash('sha256').update('voice:' + pid).digest('hex').slice(0, 16);
const RTC = ['on', 'off', 'hello', 'offer', 'answer'];

/* ---------- الغرفة ---------- */
// مكان اللاعب: pid هويته، conn اتصاله الحالي (null يعني فاصل)
const online = (s) => !!(s && s.conn);
// متابع يلعب مكان لاعب فاصل: cover هو pid المتابع
const coverOf = (room, pid) => (pid ? room.seats.findIndex((s) => s && s.cover === pid) : -1);
// يرجع المكان لصاحبه أول ما يرجع، أو يخلص القيم، أو يطلع المتابع
function tidyCovers(room) {
  for (const s of room.seats) {
    if (s && s.cover && (s.bot || online(s) || !room.game || room.game.phase === 'gameEnd' || !room.watchers.some((w) => w.pid === s.cover))) delete s.cover;
  }
}
const seatOf = (room, conn) => room.seats.findIndex((s) => s && s.conn === conn);
// صاحب الغرفة يبقى هو نفسه لو تبدلت الأماكن. إذا فصل ينوب عنه أول متصل، وإذا طلع تنتقل له
function hostSeat(room) {
  const at = room.seats.findIndex((s) => s && s.pid === room.host);
  if (at >= 0 && online(room.seats[at])) return at;
  const first = room.seats.findIndex(online);
  if (at < 0 && first >= 0) room.host = room.seats[first].pid;
  return first;
}
function parse(json) {
  const room = JSON.parse(json);
  if (room.game) room.game = Game.from(room.game);
  room.watchers ||= []; // غرفة محفوظة من قبل المتابعة
  return room;
}
const newRoom = (code) => ({ code, v: 0, seats: Array(MODES['2v2']).fill(null), host: null, mode: '2v2', game: null, watchers: [], touched: Date.now() });
function botFor(room) {
  const used = room.seats.map((s) => s && s.name);
  return { name: BOT_NAMES.find((n) => !used.includes(n)) || 'كمبيوتر', bot: true, conn: null, token: null, pid: randomUUID() };
}

class OverLimit extends Error {}
class Reply extends Error { constructor(t) { super(t); this.t = t; } } // رد مو خطأ

function sit(room, conn, { name, token, resume }) {
  let at = token ? room.seats.findIndex((s) => s && !s.bot && s.token === token) : -1;
  // راجع لمكانه: لو المكان راح أو مفتوح بتبويب ثاني، يدخل كلاعب جديد
  if (resume && (at < 0 || (resume === 'soft' && online(room.seats[at])))) throw new Reply('fresh');
  if (at < 0) {
    if (!name) throw new Error('اكتب اسمك أول');
    // فصل ورجع من رابط ثاني أو جهاز ثاني: نفس الاسم ياخذ مكانه
    at = room.seats.findIndex((s) => s && !s.bot && !online(s) && s.name === name);
    if (at < 0) at = room.seats.findIndex((s) => !s);
    if (at < 0) at = room.seats.findIndex((s) => s.bot); // واحد متأخر ياخذ مكان الكمبيوتر
    if (at < 0) throw new Error(`الغرفة كاملة، فيها ${room.seats.length === 2 ? 'لاعبين' : '4 لاعبين'}. تقدر تتابع القيم`);
    const back = room.seats[at];
    if (back && !back.bot) back.token = randomUUID();
    else room.seats[at] = { name, token: randomUUID(), pid: randomUUID(), bot: false, conn: null };
  }
  room.seats[at].conn = conn;
}

// المتابع ما له مكان، ويشوف ورق كل اللاعبين، والمقلوب لا (اللاعبين ينتبهون له من زر العين). إذا انقطع ينشال، ولو رجع ينضاف من جديد
function watch(room, conn, { name, token }) {
  const old = token && room.watchers.find((w) => w.token === token);
  if (old) { old.conn = conn; return; }
  if (!name) throw new Error('اكتب اسمك أول');
  if (room.watchers.length >= MAX_WATCHERS) throw new Error(`المتابعين كثير، الحد ${MAX_WATCHERS}`);
  room.watchers.push({ pid: randomUUID(), token: randomUUID(), name, conn });
}

// me = -1 للمتابع
function viewFor(room, me, ev, closeAfter, watcher) {
  const g = room.game, cover = watcher ? coverOf(room, watcher.pid) : -1;
  const v = {
    t: 'state', code: room.code, you: me, watchers: room.watchers.map((w) => w.name), host: hostSeat(room), mode: room.mode, teams: room.mode === '2v2', phase: g ? g.phase : 'lobby',
    seats: room.seats.map((s, i) => s && {
      name: s.name, bot: s.bot, online: s.bot || online(s), cover: (s.cover && room.watchers.find((w) => w.pid === s.cover)?.name) || null,
      cards: g ? g.hands[i].length : 0, basra: g ? g.basra[i] : [], total: g ? g.totals[i] : 0,
    }),
  };
  if (!g) return v;
  Object.assign(v, {
    round: g.round, target: RULES.target, deals: g.deals, allDeals: g.allDeals, dealer: g.dealer, turn: g.turn, hand: g.hands[me] || [], deck: g.deck.length,
    floor: { count: g.floor.length, hidden: g.hiddenLeft, up: g.floor.slice(g.hiddenLeft).slice(-4) },
  });
  if (g.phase !== 'playing') Object.assign(v, { scores: g.scores, winners: g.winners() });
  // بعد ما يخلص القيم: كم باقي وتنقفل الغرفة إذا ما صار شي
  if (g.phase === 'gameEnd' && closeAfter && room.touched) v.closeIn = Math.max(0, room.touched + closeAfter - Date.now());
  if (me < 0) { v.hands = g.hands; v.cover = cover < 0 ? null : cover; }
  if (ev) v.ev = ev.type === 'play' && ev.seat !== me ? { ...ev, revealed: [] } : ev;
  return v;
}

const needHost = (room, me) => { if (hostSeat(room) !== me) throw new Error('صاحب الغرفة بس يقدر'); };
const needLobby = (room) => { if (room.game) throw new Error('اللعبة بادية'); };

// كل حركة تغير الغرفة، وترجع الحدث اللي يشوفه الكل إذا فيه
const moves = {
  start(room, me) {
    needHost(room, me);
    if (room.game && room.game.phase !== 'gameEnd') throw new Error('اللعبة بادية');
    room.seats.forEach((s, i) => { if (!s) room.seats[i] = botFor(room); });
    // كل قيم جديد يوزع اللي على يمين الموزع الأول
    room.game = new Game({ players: room.seats.length, teams: room.mode === '2v2', dealer: room.game ? room.game.after(room.game.dealer) : undefined });
    return { type: 'start' };
  },
  next(room, me) {
    needHost(room, me);
    if (!room.game) throw new Error('اللعبة ما بدت');
    room.game.nextRound();
    return { type: 'start' };
  },
  play(room, me, m) {
    if (!room.game) throw new Error('اللعبة ما بدت');
    return room.game.play(me, String(m.card));
  },
  mode(room, me, m) {
    needHost(room, me);
    needLobby(room);
    if (!Object.hasOwn(MODES, m.mode)) throw new Error('طور غلط');
    const size = MODES[m.mode], people = room.seats.filter(Boolean);
    if (people.length > size) throw new Error('طور 1v1 للاعبين اثنين بس، شيل اللي زايد أول');
    if (size !== room.seats.length) {
      const kept = size < room.seats.length ? people : room.seats;
      room.seats = [...kept, ...Array(size - kept.length).fill(null)];
    }
    room.mode = m.mode;
  },
  // صاحب الغرفة يبدل أي مكانين، وغيره ينتقل لمكان فاضي بس
  swap(room, me, { a, b }) {
    needLobby(room);
    if (![a, b].every((x) => Number.isInteger(x) && x >= 0 && x < room.seats.length) || a === b) throw new Error('مكان غلط');
    if (hostSeat(room) !== me && (a !== me || room.seats[b])) throw new Error('صاحب الغرفة بس يقدر');
    [room.seats[a], room.seats[b]] = [room.seats[b], room.seats[a]];
  },
  lobby(room, me) {
    needHost(room, me);
    if (!room.game || room.game.phase !== 'gameEnd') throw new Error('اللعبة ما خلصت');
    room.game = null;
    room.seats = room.seats.map((s) => (s && s.bot ? null : s));
  },
  kick(room, me, m) {
    needHost(room, me);
    if (room.game || !Number.isInteger(m.seat) || !room.seats[m.seat] || m.seat === me) throw new Error('ما يصير تشيله الحين');
    room.seats[m.seat] = null;
  },
};

/* ---------- المتصلين ---------- */
// renewAfter: بعدها نطلب من اللاعب يفتح اتصال جديد قبل ما تقفله الاستضافة
// idleAfter: نسكر اتصال اللي ما يلعب، عشان ما ينحسب علينا وقت
// maxHours: حد الأمان. إذا وصلها وقت السيرفر بآخر 30 يوم ما تبدأ غرف ولا قيم جديدة، واللي يلعب يكمل قيمه
// closeAfter: الغرفة تنقفل إذا خلص القيم وما بدأ قيم جديد
function createHub({ store, fast = false, renewAfter = 0, idleAfter = 0, maxHours = 0, closeAfter = 10 * 60000 }) {
  const OFFLINE_WAIT = fast ? 150 : 20000; // ننتظر اللي فصل قبل ما يلعب عنه الكمبيوتر
  const local = new Map(); // الغرف اللي لها لاعبين هنا
  const sockets = new Set();

  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  async function hold(code) {
    let l = local.get(code);
    if (!l) {
      l = { code, refs: 0, clients: new Set(), base: null, room: null, timer: null };
      local.set(code, l);
      l.ready = store.subscribe(code, (msg) => receive(l, msg));
    }
    l.refs++;
    try { l.off = await l.ready; } catch (e) { drop(l); throw e; }
    return l;
  }
  function drop(l) {
    if (--l.refs) return;
    clearTimeout(l.timer);
    local.delete(l.code);
    if (l.off) l.off().catch(() => {});
  }
  const known = (l, v, json) => { if (!l.base || v > l.base.v) l.base = { v, json }; };

  // يغير الغرفة على آخر نسخة. fn ترجع false إذا ما فيه شي يتغير
  async function update(l, fn, quiet) {
    let fresh = !l.base;
    for (let tries = 0; tries < 12; tries++) {
      if (fresh) { const b = await store.load(l.code); if (!b) throw new Reply('gone'); l.base = b; }
      const base = l.base, room = parse(base.json);
      let ev;
      try { ev = fn(room); } catch (e) {
        if (fresh) throw e;
        fresh = true; // يمكن نسختنا قديمة
        continue;
      }
      if (ev === false) return;
      hostSeat(room);
      tidyCovers(room);
      room.v = base.v + 1;
      if (!quiet) room.touched = Date.now();
      const json = JSON.stringify(room);
      if (await store.commit(l.code, base.v, json, { k: 'state', v: room.v, json, ev })) { known(l, room.v, json); return; }
      fresh = true;
      await sleep(Math.random() * 15 * tries);
    }
    throw new Error('ما ضبطت، جرب مرة ثانية');
  }

  function receive(l, msg) {
    if (msg.k === 'closed') {
      for (const ws of [...l.clients]) if (ws.pid) { detach(ws); send(ws, { t: 'gone', why: 'ended' }); }
      return;
    }
    if (msg.k === 'rtc') {
      const room = l.room;
      if (!room) return;
      const seat = room.seats.findIndex((s) => s && s.pid === msg.pid), w = room.watchers.find((x) => x.pid === msg.pid);
      if (seat < 0 && !w) return;
      const out = { t: 'rtc', k: msg.kind, from: vidOf(msg.pid), seat, name: w ? w.name : room.seats[seat].name, watch: !!w, sdp: msg.sdp };
      for (const ws of l.clients) if (ws.pid && ws.pid !== msg.pid && (!msg.to || vidOf(ws.pid) === msg.to)) send(ws, out);
      return;
    }
    if (msg.k === 'state') {
      if (l.room && msg.v <= l.room.v) return;
      known(l, msg.v, msg.json);
      show(l, parse(msg.json), msg.ev);
      return;
    }
    const seat = l.room ? l.room.seats.findIndex((s) => s && s.pid === msg.pid) : -1;
    if (seat < 0 && !msg.watch) return;
    for (const ws of l.clients) {
      if (!ws.pid) continue;
      if (msg.k === 'react') send(ws, { t: 'react', seat, id: msg.id });
      else send(ws, { t: 'chat', seat, name: msg.name, text: msg.text, watch: msg.watch, mine: ws.pid === msg.pid });
    }
  }

  function show(l, room, ev) {
    l.room = room;
    for (const ws of [...l.clients]) {
      const at = seatOf(room, ws.conn), watcher = room.watchers.find((w) => w.conn === ws.conn);
      if (at < 0 && !watcher) {
        if (!ws.pid) continue; // للحين يدخل
        const s = [...room.seats, ...room.watchers].find((x) => x && x.pid === ws.pid);
        if (s ? !s.conn : ws.watcher) { reclaim(l, ws); continue; }
        detach(ws);
        send(ws, { t: s ? 'moved' : 'kicked' });
        if (s) ws.close();
        continue;
      }
      const s = watcher || room.seats[at];
      ws.watcher = watcher;
      if (ws.pid !== s.pid) {
        ws.pid = s.pid;
        send(ws, { t: 'seat', code: room.code, token: s.token, watch: !!watcher, voice: vidOf(s.pid) });
        if (ws.log) send(ws, { t: 'chatlog', list: ws.log.map((c) => ({ name: c.name, text: c.text, watch: c.watch, mine: c.pid === s.pid })) });
        ws.log = null;
      }
      send(ws, viewFor(room, at, ev, closeAfter, watcher));
    }
    schedule(l, ev);
  }
  // انحسب فاصل وهو موجود
  const reclaim = (l, ws) => update(l, (room) => {
    if (ws.readyState !== 1) return false;
    if (ws.watcher) {
      if (room.watchers.some((w) => w.pid === ws.pid)) return false;
      room.watchers.push({ ...ws.watcher, conn: ws.conn });
      return undefined;
    }
    const s = room.seats.find((x) => x && x.pid === ws.pid);
    if (!s || s.conn) return false;
    s.conn = ws.conn;
    return undefined;
  }, true).catch(() => {});

  /* لعب الكمبيوتر وعن اللي فصل. لو سيرفرين حسبوا نفس الدور، واحد بس ينحفظ */
  function schedule(l, ev) {
    clearTimeout(l.timer);
    const { room } = l, g = room.game;
    if (!g || g.phase !== 'playing' || hostSeat(room) < 0) return;
    const s = room.seats[g.turn];
    if (online(s) || s.cover) return;
    let wait = fast ? 1 : 1600 + randomInt(800);
    if (!fast && ev) wait += (ev.takes ? 1700 : 0) + (ev.revealed && ev.revealed.length ? 4000 : 0) + (ev.dealt || ev.type === 'start' ? 900 : 0);
    if (!s.bot) wait = Math.max(wait, OFFLINE_WAIT - (Date.now() - s.leftAt));
    l.timer = setTimeout(() => {
      update(l, (now) => {
        if (now.v !== room.v) return false;
        const played = now.game.play(now.game.turn, now.game.botCard(now.game.turn));
        if (now.game.phase === 'gameEnd') now.touched = Date.now(); // عداد القفل يبدأ من نهاية القيم
        return played;
      }, true).catch((e) => {
        console.error('bot:', e.message);
        if (local.get(l.code) === l && l.room === room) l.timer = setTimeout(() => schedule(l), 2000);
      });
    }, wait);
  }

  /* ---------- الدخول والطلوع ---------- */
  async function enter(l, ws, fn) {
    ws.l = l;
    ws.pid = ws.watcher = null;
    l.clients.add(ws);
    try {
      ws.log = await store.chat(l.code);
      await store.beat(l.code, [ws.conn], []);
      await fn();
    } catch (e) { detach(ws); throw e; }
  }
  function detach(ws) {
    const { l } = ws;
    if (!l) return;
    ws.l = ws.pid = ws.watcher = null;
    l.clients.delete(ws);
    drop(l);
  }
  async function leave(ws, forGood) {
    const { l } = ws;
    if (!l) return;
    l.refs++; // الغرفة تبقى لين نخلص
    detach(ws);
    try {
      await update(l, (room) => {
        const at = seatOf(room, ws.conn), w = room.watchers.findIndex((x) => x.conn === ws.conn);
        if (w >= 0) { room.watchers.splice(w, 1); return undefined; }
        if (at < 0) return false;
        room.seats[at].conn = null;
        room.seats[at].leftAt = Date.now();
        if (forGood) room.seats[at] = room.game ? botFor(room) : null;
        return undefined;
      }, !forGood);
    } catch (e) { if (!(e instanceof Reply)) console.error('leave:', e.message); } finally { drop(l); }
  }

  async function create(ws, m) {
    const name = cleanName(m.name);
    if (!name) throw new Error('اكتب اسمك أول');
    await needHours();
    await leave(ws, true);
    for (let i = 0; i < 20; i++) {
      const code = Array.from({ length: 4 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
      const l = await hold(code);
      let made = false;
      await enter(l, ws, async () => {
        const room = newRoom(code);
        sit(room, ws.conn, { name });
        hostSeat(room);
        room.v = 1;
        const json = JSON.stringify(room);
        made = await store.commit(code, 0, json, { k: 'state', v: 1, json });
      });
      if (made) return;
      detach(ws);
    }
    throw new Error('ما ضبطت، جرب مرة ثانية');
  }
  async function join(ws, m) {
    const code = String(m.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) { send(ws, { t: 'gone' }); throw new Error('ما لقينا غرفة بهالرمز'); }
    if (ws.l && ws.l.code === code) return;
    const who = { name: cleanName(m.name), token: typeof m.token === 'string' ? m.token : '', resume: m.resume };
    const place = m.watch === true ? watch : sit, quiet = !!m.resume || m.watch === true;
    const l = await hold(code);
    let kept = false;
    try {
      const b = await store.load(code);
      if (!b) throw new Reply('gone');
      known(l, b.v, b.json);
      if (quiet) place(parse(b.json), ws.conn, who); // نتأكد قبل ما يطلع من غرفته
      await leave(ws, true);
      kept = true;
      await enter(l, ws, () => update(l, (room) => { place(room, ws.conn, who); }, quiet));
    } catch (e) {
      if (!kept) drop(l);
      if (e.t !== 'gone') throw e;
      send(ws, e);
      throw new Error('ما لقينا غرفة بهالرمز');
    }
  }

  /* ---------- الرسائل ---------- */
  async function act(ws, m) {
    if (m.t === 'create') return create(ws, m);
    if (m.t === 'join') {
      ws.active = Date.now() - Math.max(0, Number(m.swap) || 0); // swap: تبديل تلقائي، وكم له من آخر حركة
      return join(ws, m);
    }
    if (m.t === 'leave') { await leave(ws, true); return send(ws, { t: 'left' }); }
    const { l, pid } = ws;
    if (m.t === 'rtc') { // المايك: الصوت نفسه يمشي بين الأجهزة وما يمر علينا
      if (!l || !pid) return undefined;
      if (m.k === 'live') { ws.active = Date.now(); return undefined; } // قاعد يتكلم، فهو موجود
      const to = typeof m.to === 'string' && /^[0-9a-f]{16}$/.test(m.to) ? m.to : null;
      const sdp = m.k === 'offer' || m.k === 'answer' ? m.sdp : undefined;
      if (!RTC.includes(m.k) || (sdp !== undefined && (!to || typeof sdp !== 'string' || sdp.length > 20000))) return undefined;
      return store.publish(l.code, { k: 'rtc', pid, kind: m.k, to, sdp });
    }
    if (!Object.hasOwn(moves, m.t) && m.t !== 'react' && m.t !== 'chat' && m.t !== 'sit' && m.t !== 'cover') return undefined;
    if (!l) throw new Error('مو داخل غرفة');
    ws.active = Date.now();
    if (m.t === 'react') {
      if (!pid || ws.watcher || !REACTIONS.includes(m.id) || Date.now() - (ws.reactedAt || 0) < REACT_GAP) return undefined;
      ws.reactedAt = Date.now();
      return store.publish(l.code, { k: 'react', pid, id: m.id });
    }
    if (m.t === 'chat') {
      const text = cleanText(m.text), me = l.room && [...l.room.seats, ...l.room.watchers].find((s) => s && s.pid === pid);
      if (!text || !me) return undefined;
      if (Date.now() - (ws.saidAt || 0) < CHAT_GAP) throw new Error('شوي شوي على الشات');
      ws.saidAt = Date.now();
      const line = { pid, name: me.name, text, watch: !!ws.watcher };
      return store.say(l.code, line, { k: 'chat', ...line });
    }
    if (m.t === 'sit') { // متابع يبي يلعب قبل ما يبدأ القيم
      return update(l, (room) => {
        const w = room.watchers.findIndex((x) => x.conn === ws.conn);
        if (w < 0) return false;
        needLobby(room);
        const [{ name }] = room.watchers.splice(w, 1);
        sit(room, ws.conn, { name });
        return undefined;
      });
    }
    if (m.t === 'cover') { // متابع يكمل مكان لاعب فصل
      return update(l, (room) => {
        const w = room.watchers.find((x) => x.conn === ws.conn), s = Number.isInteger(m.seat) && room.seats[m.seat];
        if (!w || !s || !room.game || room.game.phase === 'gameEnd' || s.bot || online(s) || s.cover) throw new Error('المكان ما هو فاضي الحين');
        for (const x of room.seats) if (x && x.cover === w.pid) delete x.cover;
        s.cover = w.pid;
        return undefined;
      });
    }
    if (ws.watcher && m.t === 'play') {
      return update(l, (room) => {
        const at = coverOf(room, pid);
        if (at < 0) throw new Error('أنت متابع، ما تقدر تلعب');
        return moves.play(room, at, m);
      });
    }
    if (ws.watcher) throw new Error('أنت متابع، ما تقدر تلعب');
    if (m.t === 'start') await needHours();
    return update(l, (room) => {
      const me = seatOf(room, ws.conn);
      if (me < 0) throw new Error('مو داخل غرفة');
      return moves[m.t](room, me, m);
    });
  }

  function attach(ws) {
    sockets.add(ws);
    startPulse();
    if (!from) from = Date.now();
    Object.assign(ws, { conn: randomUUID(), l: null, pid: null, log: null, alive: true, budget: 40, born: Date.now(), active: 0, work: Promise.resolve() });
    const then = (fn) => { ws.work = ws.work.then(fn); };
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => { sockets.delete(ws); if (!sockets.size) { stopPulse(); count(); } then(() => leave(ws, false)); });
    ws.on('message', (raw) => {
      if (--ws.budget < 0) { ws.close(); return; }
      let m;
      try { m = JSON.parse(raw); } catch { send(ws, { t: 'error', msg: 'رسالة غلط' }); return; }
      if (!m || typeof m !== 'object') return;
      then(() => act(ws, m).catch((e) => {
        if (e instanceof Reply) { send(ws, { t: e.t }); return; }
        if (e instanceof OverLimit && !ws.l) setTimeout(() => ws.close(), 200); // ما نخلي اتصال مفتوح على الفاضي
        send(ws, { t: 'error', msg: /[؀-ۿ]/.test(e.message) ? e.message : /plan limits|limit exceeded/i.test(e.message) ? 'خلصت حصة قاعدة البيانات، لازم صاحب اللعبة يجددها' : 'صار خلل، جرب مرة ثانية' });
        if (!/[؀-ۿ]/.test(e.message)) console.error(m.t, e);
      }));
    });
  }

  /* ---------- حد الأمان ---------- */
  // الاستضافة تحسب الوقت من أول اتصال مفتوح لين آخر واحد ينقفل، مهما كان عددهم
  let from = 0;
  async function spend() {
    const passed = from ? (Date.now() - from) / 1000 : 0, seconds = sockets.size ? Math.floor(passed) : Math.ceil(passed);
    from = sockets.size && from ? from + seconds * 1000 : 0; // كسور الثانية تبقى للمرة الجاية
    try { return await store.spend(seconds); } catch (e) { if (from) from -= seconds * 1000; throw e; }
  }
  async function needHours() {
    if (!maxHours) return;
    const spent = await spend();
    if (!fast) console.log(`وقت السيرفر: ${spent} ثانية من ${maxHours * 3600}`);
    if (spent >= maxHours * 3600) throw new OverLimit('خلص وقت اللعب المجاني، جربوا بعد يوم أو يومين');
  }
  const count = () => { if (maxHours) spend().catch((e) => console.error('spend:', e.message)); };

  /* ---------- النبض ---------- */
  async function beat(l) {
    const mine = [...l.clients].map((ws) => ws.conn);
    if (!mine.length) return;
    const others = l.room ? [...l.room.seats, ...l.room.watchers].filter((s) => online(s) && !mine.includes(s.conn)).map((s) => s.conn) : [];
    const { v, dead } = await store.beat(l.code, mine, others);
    if (!v) { for (const ws of [...l.clients]) if (ws.pid) { detach(ws); send(ws, { t: 'gone' }); } return; }
    if (l.room && v > l.room.v) { // فاتتنا رسالة
      const b = await store.load(l.code);
      if (b) receive(l, { k: 'state', ...b });
    }
    const room = l.room, g = room && room.game;
    if (closeAfter && g && g.phase === 'gameEnd' && room.touched && Date.now() - room.touched > closeAfter && room.v === v) {
      if (await store.close(l.code, v, { k: 'closed' }) && !fast) console.log(`انقفلت الغرفة ${l.code}: خلص القيم وما بدأ قيم جديد`);
      return;
    }
    if (dead.length) {
      await update(l, (room) => {
        const gone = room.seats.filter((s) => s && dead.includes(s.conn));
        const stay = room.watchers.filter((w) => !dead.includes(w.conn));
        if (!gone.length && stay.length === room.watchers.length) return false;
        room.watchers = stay;
        for (const s of gone) { s.conn = null; s.leftAt = Date.now(); }
        return undefined;
      }, true);
    }
  }
  let n = 0;
  const pulse = () => {
    const now = Date.now();
    for (const ws of sockets) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.budget = 40;
      ws.ping();
      const last = Math.max(ws.active, ws.l && ws.l.room ? ws.l.room.touched : ws.born);
      if (idleAfter && now - last > (ws.l ? idleAfter : Math.min(idleAfter, 60000))) { send(ws, { t: 'idle' }); ws.close(); continue; }
      if (renewAfter && ws.pid && now - ws.born > renewAfter && !ws.renewed) { ws.renewed = true; send(ws, { t: 'renew' }); }
    }
    n++;
    if (n % 2 === 0 && sockets.size) count();
    if (fast || n % 2 === 0) for (const l of local.values()) beat(l).catch((e) => console.error('beat:', e.message));
  };
  // النبض يشتغل بس وفيه أحد متصل، عشان السيرفر يرتاح إذا فضي
  let beating = null;
  const startPulse = () => { beating ??= setInterval(pulse, fast ? 200 : 10000); };
  const stopPulse = () => { clearInterval(beating); beating = null; };

  return { attach, stop: stopPulse, storeForTest: store };
}

module.exports = { createHub };
