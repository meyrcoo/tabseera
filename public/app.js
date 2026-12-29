{
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const papers = (n) => (n === 1 ? 'ورقة وحدة' : n === 2 ? 'ورقتين' : `${n} ${n < 11 ? 'ورقات' : 'ورقة'}`);
const store = {
  get(k, s = 'localStorage') { try { return window[s].getItem(k); } catch { return null; } },
  set(k, v, s = 'localStorage') { try { if (v === null) window[s].removeItem(k); else window[s].setItem(k, v); } catch { /* التصفح الخاص */ } },
};

let ws, current = null, shown = null, queue = [], busy = false, sent = false, retry = 0, stopped = false;
let code = (new URLSearchParams(location.search).get('r') || '').toUpperCase().slice(0, 4);
let askWatch = !!code && new URLSearchParams(location.search).has('w'); // رابط متابعة
let watching = !!code && (store.get('tabseera:watching', 'sessionStorage') === code || store.get('tabseera:watching:' + code) === '1');
let inRoom = false, stay = false, again = false;
// عند استعادة جلسة بعد تحديث الصفحة: أخفِ الواجهة حتى تصل لقطة الغرفة، ولا تعِد تشغيل حركات قديمة.
let booting = document.documentElement.hasAttribute('data-resuming'), hydrated = false;
function beginBoot() {
  booting = true;
  document.documentElement.setAttribute('data-resuming', '');
}
function endBoot() {
  booting = false;
  document.documentElement.removeAttribute('data-resuming');
}

/* ---------- الاتصال ---------- */
const tokenKey = () => 'tabseera:' + code;
const watcherTokenKey = () => 'tabseera:watch:' + code;
// هوية المتابع مستقلة عن هوية اللاعب وتبقى محفوظة بعد إغلاق Safari.
const myToken = () => (watching || askWatch)
  ? (store.get(watcherTokenKey(), 'sessionStorage') || store.get(watcherTokenKey()))
  : (store.get(tokenKey(), 'sessionStorage') || store.get(tokenKey()));
const saveToken = (t) => {
  if (watching) {
    store.set(watcherTokenKey(), t, 'sessionStorage');
    store.set(watcherTokenKey(), t);
  } else {
    store.set(tokenKey(), t, 'sessionStorage');
    store.set(tokenKey(), t); // المتابع لا يمسح مكان لاعب على الجهاز نفسه
  }
  store.set('tabseera:watching', watching ? code : null, 'sessionStorage');
  store.set('tabseera:watching:' + code, watching ? '1' : null);
};

// next: اتصال جديد يجهز وراء الكواليس ويمسك مكان القديم، لأن الاستضافة تقفل كل اتصال بعد كم دقيقة
let next = null, pending = null, outbox = [], idle = false, acted = Date.now();
const joinMe = () => ({ t: 'join', code, token: myToken(), name: store.get('tabseera:name') || 'لاعب', resume: store.get(tokenKey(), 'sessionStorage') ? 'hard' : 'soft', ...((watching || askWatch) && { watch: true }) });
const isOpen = () => !!ws && ws.readyState === 1;
function connect(swap) {
  clearTimeout(connect.timer);
  if (!swap && ws && ws.readyState < 2) return;
  if (!swap) acted = Date.now();
  idle = false;
  const sock = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/ws');
  if (swap) next = sock; else ws = sock;
  sock.onopen = () => {
    if ((watching || askWatch) && document.hidden) {
      idle = true;
      try { sock.close(1000, 'Watcher page hidden'); } catch {}
      return;
    }
    if (sock === ws) { retry = 0; toast(''); }
    const first = pending || (stay && code && myToken() ? { ...joinMe(), swap: swap ? Date.now() - acted : 0 } : null);
    pending = null;
    if (first) sock.send(JSON.stringify(first));
  };
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data), swapped = sock === next;
    if (sock === next) {
      if (m.t !== 'seat') { sock.close(); return; }
      const old = ws;
      ws = next;
      next = null;
      old.close();
      for (const x of outbox.splice(0)) send(x);
    }
    if (sock !== ws || (next && m.t === 'moved')) return;
    onMessage(m, swapped);
  };
  sock.onclose = () => {
    if (sock === next) {
      next = null;
      if (isOpen()) { for (const x of outbox.splice(0)) send(x); return; }
      outbox = [];
    } else if (sock !== ws || next) return;
    if (stopped || idle || !(stay || pending)) return;
    sent = false;
    if (inRoom) toast('انقطع الاتصال، نحاول نرجعك…', true);
    connect.timer = setTimeout(connect, Math.min(500 * 2 ** retry++, 5000));
  };
}
function send(m) {
  acted = Date.now();
  if (next) outbox.push(m);
  else if (isOpen()) ws.send(JSON.stringify(m));
  else if (m.t === 'create' || m.t === 'join') { pending = m; connect(); } // ما نفتح اتصال لين يحتاجه
  else toast('ما فيه اتصال، لحظة وجرب مرة ثانية');
}
document.addEventListener('close', (e) => { if (e.target.contains($('toast'))) document.body.append($('toast')); }, true);
const wake = () => { if (!document.hidden && !stopped && stay && (!ws || ws.readyState > 1)) connect(); };
// المتابع يُزال من العدد فور انتقال الصفحة للخلفية، ويعود تلقائيًا عند الرجوع.
function suspendWatcher() {
  if (!(watching || askWatch)) return;
  idle = true; // امنع إعادة الاتصال أثناء وجود الصفحة بالخلفية
  pending = null;
  if (next && next.readyState < 2) {
    try { next.close(1000, 'Watcher inactive'); } catch {}
    next = null;
  }
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify({ t: 'leave', silent: true })); } catch {}
    try { ws.close(1000, 'Watcher inactive'); } catch {}
  } else if (ws && ws.readyState < 2) {
    try { ws.close(1000, 'Watcher inactive'); } catch {}
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendWatcher();
  else wake();
});
addEventListener('pointerdown', () => { if (idle && !document.hidden) wake(); });
addEventListener('pagehide', suspendWatcher);
addEventListener('pageshow', () => {
  if (!document.hidden && !stopped && stay) {
    idle = false;
    if (!ws || ws.readyState > 1) connect();
  }
});

function forget(keepCode = '') {
  store.set(tokenKey(), null, 'sessionStorage');
  if (!keepCode && !watching) store.set(tokenKey(), null);
  store.set('tabseera:watching', null, 'sessionStorage');
  watching = false;
  if (!keepCode) askWatch = false; // رابط متابعة يبقى متابعة
  inRoom = stay = sent = idle = false;
  outbox = [];
  current = shown = null;
  queue = [];
  code = keepCode;
  history.replaceState(null, '', code ? '?r=' + code : location.pathname);
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  shout('');
  setChat([]);
  render();
}
function onMessage(m, swapped) {
  if (m.t === 'seat') {
    code = m.code;
    again = inRoom;
    inRoom = stay = true;
    watching = !!m.watch;
    saveToken(m.token);
    history.replaceState(null, '', '?r=' + code);
  } else if (m.t === 'state') {
    if (m.closeIn != null) m.closeAt = Date.now() + m.closeIn;
    if (inRoom) {
      if (booting && !hydrated) {
        // أول حالة بعد إعادة التحميل هي لقطة حالية، وليست حركة جديدة؛ اعرضها مباشرة.
        hydrated = true;
        queue.length = 0;
        current = shown = m;
        endBoot();
        render(false);
        return;
      }
      queue.push(m);
      drain();
    }
  } else if (m.t === 'chatlog') setChat(m.list, again);
  else if (m.t === 'renew') { if (!next) connect(true); }
  else if (m.t === 'idle') { idle = true; if (inRoom) toast(`وقفنا الاتصال لأن ما فيه لعب. اضغط الشاشة ${watching ? 'وتكمل متابعة' : 'وترجع لمكانك'}`, true); }
  else if (m.t === 'chat') onChat(m);
  else if (m.t === 'react') { if (shown) popReaction(m.seat, m.id); }
  else if (m.t === 'error') {
    sent = false;
    if (booting) { endBoot(); render(); }
    toast(m.msg);
    if (shown && shown.phase === 'playing' && !busy) renderHand(shown);
  } else if (m.t === 'gone' || m.t === 'left') {
    forget(m.t === 'left' ? code : '');
    if (m.why === 'ended') toast('انقفلت الغرفة لأن ما بدأ قيم جديد خلال 10 دقايق', true);
  }
  else if (m.t === 'fresh') forget(code);
  else if (m.t === 'kicked') { forget(); toast('صاحب الغرفة شالك من المكان'); }
  else if (m.t === 'moved') { stopped = true; toast('فتحت اللعبة بمكان ثاني، كمّل هناك', true); }
}
function toast(msg, keep) {
  // فوق أي نافذة مفتوحة، وإلا ما تنشاف
  if (msg) ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append($('toast'));
  $('toast').textContent = msg;
  // فوق ورق اللاعب وزر العين، ما يغطيهم
  const bar = $('toast').parentNode === document.body && $('bar').getBoundingClientRect();
  $('toast').style.bottom = bar && bar.height ? `${innerHeight - bar.top + 60}px` : '';
  clearTimeout(toast.timer);
  if (msg && !keep) toast.timer = setTimeout(() => { $('toast').textContent = ''; }, 3500);
}

/* ---------- الصوت ---------- */
let audio, sounds, soundOn = store.get('tabseera:sound') !== 'off';
const sfx = (name) => { if (soundOn && sounds && audio.state === 'running') sounds[name](); };
addEventListener('pointerdown', () => {
  if (!audio && window.AudioContext) { audio = new AudioContext(); sounds = makeSounds(audio); }
  if (audio && audio.state === 'suspended') audio.resume();
});

/* ---------- الحركات: كل رسالة بدورها ---------- */
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const next = queue.shift(), ev = next.ev;
    current = next;
    const moves = ev && ev.type === 'play' && shown && shown.phase === 'playing' && !document.hidden;
    if (moves) {
      try { await animate(next); } catch (e) { console.error(e); }
      for (const el of document.querySelectorAll('.fly')) el.remove();
    }
    if (current !== next) continue; // طلع من الغرفة وقت الحركة
    // لا تعرض ملخص الجولة مباشرة بعد آخر نقلة؛ اترك وقتًا لظهور نهاية اللعب بهدوء.
    if (shown && shown.phase === 'playing' && (next.phase === 'roundEnd' || next.phase === 'gameEnd')) {
      await sleep(1800);
      if (current !== next) continue;
    }
    // نبّه اللاعبين عن كل متابع مرة واحدة لكل غرفة، حتى لو فصل ورجع.
    const came = next.you >= 0 && shown ? next.watchers.filter((n) => !shown.watchers.includes(n)) : [];
    if (came.length) {
      const noticeKey = `tabseera:watch-notice:${code}`;
      let notified = [];
      try {
        const saved = JSON.parse(store.get(noticeKey) || '[]');
        if (Array.isArray(saved)) notified = saved;
      } catch { /* تخزين قديم أو غير صالح */ }
      const fresh = [...new Set(came)].filter((name) => !notified.includes(name));
      if (fresh.length) toast(`${fresh.join(' و')} ${fresh.length > 1 ? 'يتابعون ويشوفون' : 'يتابع ويشوف'} ورق الكل 👁`);
      store.set(noticeKey, JSON.stringify([...new Set([...notified, ...came])]));
    }
    const wasMine = shown && shown.phase === 'playing' && shown.turn === shown.you;
    sent = false;
    shown = next;
    const dealt = ev && (ev.dealt || ev.type === 'start');
    render(dealt);
    if (dealt) sfx('deal');
    if (ev && next.phase !== 'playing' && next.phase !== 'lobby') sfx('end');
    if (next.phase === 'playing' && next.turn === next.you && !wasMine) sfx('turn');
  }
  busy = false;
}
// مكان اللاعب حول الطاولة من جهتك: 0 أنت، 1 يمينك، 2 قبالك، 3 يسارك
// المتابع (you = -1) يشوفها من جهة أول مكان
const placeOf = (seat, v) => { const n = v.seats.length, k = (seat - Math.max(v.you, 0) + n) % n; return n === 2 && k ? 2 : k; };
const spot = (seat, v) => $('seat' + placeOf(seat, v));
const shout = (html) => { $('shout').innerHTML = html; };

// المتصفح يجمد الحركة بالخلفية، فما ننتظرها أكثر من مدتها
const glide = (el, frames, ms, easing) => {
  el.animate(frames, { duration: ms, easing, fill: 'forwards' });
  return sleep(ms + 20);
};

async function animate(v) {
  const { ev } = v, me = ev.seat === v.you, near = ev.seat === Math.max(v.you, 0), ms = calm ? 1 : 650;
  // ممكن بيده ورقتين نفس الشي، فنحرك اللي ضغط عليها
  const mine = near && ($('hand').querySelector(`.played[data-card="${ev.card}"]`) || $('hand').querySelector(`[data-card="${ev.card}"]`));
  const from = (mine || spot(ev.seat, v)).getBoundingClientRect();
  const to = $('pile').getBoundingClientRect();
  const offset = (r) => `translate(${r.left + r.width / 2 - to.left - to.width / 2}px,${r.top + r.height / 2 - to.top - to.height / 2}px)`;

  const fly = document.createElement('div');
  fly.className = 'card fly';
  fly.innerHTML = cardSVG(ev.card);
  fly.style.cssText = `left:${to.left}px;top:${to.top}px;width:${to.width}px`;
  document.body.append(fly);
  if (mine) mine.style.visibility = 'hidden';
  await glide(fly, [{ transform: `${offset(from)} scale(${near ? 1 : 0.4})` }, { transform: 'translate(6px,-4px) rotate(5deg)' }], ms, 'ease-out');
  sfx('card');

  if (ev.takes) {
    const name = esc(v.seats[ev.seat].name);
    const under = ev.revealed.length ? `<br>المقلوب، تشوفه أنت بس:<span class="peek" role="img" aria-label="${ev.revealed.map(cardName).join('، ')}">${ev.revealed.map((c) => `<span class="card">${cardSVG(c)}</span>`).join('')}</span>` : '';
    await sleep(500);
    if (ev.basra) sfx('basra');
    shout(ev.basra
      ? `<div class="basra">تبسيرة<strong class="phrase${ev.phraseSpecial && !ev.firstBasra ? ' special' : ''}">${esc(ev.phrase || '')}</strong></div>`
      : `<div>${me ? 'أخذت' : name + ' أخذ'} ${papers(ev.count)}${under}</div>`);
    await sleep(ev.basra ? 2600 : under ? 5000 : 1800);
    const out = [{ opacity: 1 }, { transform: `${offset(spot(ev.seat, v).getBoundingClientRect())} scale(.25)`, opacity: 0.3 }];
    sfx('take');
    await Promise.all([fly, ...$('pile').children].map((el) => glide(el, out, ms, 'ease-in')));
    shout('');
  }
  if (v.phase !== 'playing') {
    if (ev.final && Number.isInteger(ev.lastTaker) && v.seats[ev.lastTaker]) {
      shout(`<div>آخر شيلة: <strong>3 نقاط</strong> لـ ${esc(v.seats[ev.lastTaker].name)} 🏆</div>`);
      await sleep(3000);
    } else {
      await sleep(500);
    }
    shout('');
  }
}

/* ---------- التعبيرات ---------- */
const REACTIONS = { laugh: ['😂', 'يضحك'], angry: ['😡', 'معصب'], finger: ['🖕', 'الإصبع الوسطى'], clap: ['👏', 'تصفيق'], cry: ['😭', 'يبكي'], cool: ['😎', 'واثق'], yawn: ['🥱', 'طفشان'], clown: ['🤡', 'مهرج'] };
// نافذة الحسبة فوق كل شي، فالتعبير والكلام يطلعون داخلها جنب اسم اللاعب
const faceOf = (seat) => (seat < 0 ? ($('table').hidden || $('score').open ? null : $('eye')) : $('table').hidden ? null : $('score').open ? $('scoreBody').querySelector(`[data-seat="${seat}"]`) : spot(seat, shown).querySelector('.face'));
const topLayer = () => ($('score').open ? $('score') : document.body);
function popReaction(seat, id) {
  const anchor = Object.hasOwn(REACTIONS, id) && faceOf(seat);
  if (!anchor) return;
  document.querySelectorAll(`.pop[data-from="${seat}"]`).forEach((el) => el.remove());
  const r = anchor.getBoundingClientRect(), el = document.createElement('div');
  el.className = 'pop';
  el.dataset.from = seat;
  el.textContent = REACTIONS[id][0];
  const half = 38, x = r.left + r.width / 2;
  el.style.left = `${Math.min(Math.max(x, half), innerWidth - half)}px`;
  el.style.top = `${Math.max(r.top + r.height / 2, half)}px`;
  topLayer().append(el);
  setTimeout(() => el.remove(), 2400);
  sfx('react');
}
const closeTray = () => { $('tray').hidden = true; $('trayBtn').setAttribute('aria-expanded', 'false'); };

/* ---------- الشات ---------- */
let unread = 0;
function showUnread() {
  for (const b of document.querySelectorAll('[data-chat]')) { b.dataset.unread = unread ? Math.min(unread, 9) : ''; b.setAttribute('aria-label', unread ? `الشات، ${unread} جديدة` : 'الشات'); }
}
function chatLine({ name, text, mine, watch }) {
  const li = document.createElement('li'), who = document.createElement('b'), say = document.createElement('p');
  li.className = mine ? 'mine' : '';
  who.textContent = mine ? 'أنت' : watch ? `${name} (متابع)` : name;
  say.textContent = text;
  say.dir = 'auto';
  li.append(who, say);
  return li;
}
const chatBottom = () => { $('chatList').scrollTop = $('chatList').scrollHeight; };
function setChat(list, keep) {
  $('chatList').replaceChildren(...list.map(chatLine));
  if (!keep) unread = 0;
  showUnread();
  chatBottom();
}
function onChat(m) {
  $('chatList').append(chatLine(m));
  while ($('chatList').children.length > 60) $('chatList').firstChild.remove();
  chatBottom();
  if (m.mine) return;
  sfx('react');
  if ($('chat').open) return;
  unread++;
  showUnread();
  const anchor = shown && faceOf(m.seat);
  if (!anchor) return;
  document.querySelectorAll(`.say[data-from="${m.seat}"]`).forEach((el) => el.remove());
  const el = document.createElement('div');
  const r = (anchor.closest('.seat')?.querySelector('.tag') || anchor).getBoundingClientRect(); // تحت الاسم
  el.className = 'say';
  el.dataset.from = m.seat;
  el.dir = 'auto';
  el.textContent = m.seat < 0 ? `${m.name}: ${m.text}` : m.text;
  topLayer().append(el);
  const w = el.offsetWidth / 2, x = r.left + r.width / 2;
  el.style.left = `${Math.min(Math.max(x, w + 8), innerWidth - w - 8)}px`;
  el.style.top = `${m.seat < 0 ? r.top - el.offsetHeight - 6 : Math.min(r.bottom + 6, innerHeight - el.offsetHeight - 8)}px`;
  setTimeout(() => el.remove(), 3000 + m.text.length * 45);
}
function openChat() {
  unread = 0;
  showUnread();
  closeTray();
  document.querySelectorAll('.say').forEach((el) => el.remove());
  $('chat').showModal();
  chatBottom();
  $('chatText').focus();
}

/* ---------- الرسم ---------- */
function render(dealt) {
  const v = shown, phase = v ? v.phase : 'home';
  $('home').hidden = phase !== 'home';
  $('lobby').hidden = phase !== 'lobby';
  $('table').hidden = phase === 'home' || phase === 'lobby';
  document.title = phase === 'playing' && v.turn === v.you ? 'دورك! تبسيرة' : 'تبسيرة';
  $('chatTurn').hidden = !(phase === 'playing' && v.turn === v.you);
  if (phase === 'home') renderHome();
  else if (phase === 'lobby') { if ($('score').open) $('score').close(); if ($('chat').open) $('chat').close(); closeTray(); renderLobby(v); }
  else renderTable(v, dealt);
}
function renderHome() {
  $('homeText').textContent = code ? `صاحبك عازمك ${askWatch ? 'تتابع القيم في' : 'على'} الغرفة ${code}` : '';
  $('go').textContent = !code ? 'سو غرفة جديدة' : askWatch ? 'تابع القيم' : 'ادخل والعب';
  $('goOther').hidden = !code;
  $('goOther').textContent = askWatch ? 'ادخل والعب' : 'تابع القيم بس';
  $('byCode').hidden = !!code;
  if (!$('name').value) $('name').value = store.get('tabseera:name') || '';
}
const hostName = (v) => (v.seats[v.host] ? v.seats[v.host].name : 'صاحب الغرفة');

function renderLobby(v) {
  const host = v.host === v.you, empty = v.seats.filter((s) => !s).length, watch = v.you < 0;
  $('lobbyCode').textContent = v.code;
  $('link').value = `${location.origin}/?r=${v.code}`;
  $('localNote').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  for (const b of document.querySelectorAll('[data-mode]')) {
    b.setAttribute('aria-pressed', b.dataset.mode === v.mode);
    b.disabled = !host;
  }
  if (picked && (!host || !v.teams || v.seats[picked.i]?.name !== picked.name)) picked = null;
  const chair = (i) => {
    const s = v.seats[i];
    const can = !watch && v.teams && (host ? s || picked : !s);
    const attrs = `class="pick" data-pick="${i}" aria-pressed="${picked?.i === i}" ${can ? '' : 'disabled'}`;
    if (!s) return `<li class="empty"><button ${attrs}>مكان فاضي</button></li>`;
    const bits = [i === v.you && '(أنت)', i === v.host && 'صاحب الغرفة', !s.online && 'فصل'].filter(Boolean).join(' ');
    return `<li><button ${attrs}><span class="face f${v.teams ? i % 2 : i}" aria-hidden="true">${esc([...s.name][0])}</span><span class="who">${esc(s.name)} <small>${bits}</small></span></button>${host && i !== v.you ? `<button data-kick="${i}">شيله</button>` : ''}</li>`;
  };
  const mine = Math.max(v.you, 0) % 2;
  $('chairs').innerHTML = v.teams
    ? `<section><h3>${watch ? 'الفريق الأول' : 'فريقك'}</h3><ul>${chair(mine)}${chair(mine + 2)}</ul></section><section><h3>${watch ? 'الفريق الثاني' : 'ضدك'}</h3><ul>${chair(1 - mine)}${chair(3 - mine)}</ul></section>`
    : `<ul>${v.seats.map((_, i) => chair(i)).join('')}</ul>`;
  $('pickHint').hidden = watch || !v.teams || (!host && !empty);
  $('pickHint').textContent = !host ? 'اضغط على مكان فاضي عشان تنتقل له. وصاحب الغرفة يقدر يبدلكم.'
    : picked ? `الحين اضغط على اللي تبيه يتبدل مع ${picked.name}`
    : 'عشان تغير الفرق: اضغط على لاعب، وبعدها على اللي يتبدل معه.';
  $('start').hidden = !host;
  $('waitHost').hidden = host;
  $('start').textContent = empty && v.mode === '1v1' ? 'ابدأ ضد الكمبيوتر' : empty ? `ابدأ، والكمبيوتر يكمل ${['', 'مكان واحد', 'مكانين', '3 أماكن'][empty]}` : 'ابدأ اللعب';
  $('waitHost').textContent = `${watch ? 'أنت متابع. ' : ''}ننتظر ${hostName(v)} يبدأ اللعب`;
  $('sitBtn').hidden = !watch || !empty;
  $('watchList').hidden = !v.watchers.length;
  $('watchList').textContent = `يتابعون: ${v.watchers.join('، ')}`;
}

let picked = null;
function pick(i) {
  const v = shown;
  if (v.host !== v.you) send({ t: 'swap', a: v.you, b: i });
  else if (!picked) { picked = { i, name: v.seats[i].name }; renderLobby(v); }
  else {
    const from = picked.i;
    picked = null;
    if (from === i) renderLobby(v); else send({ t: 'swap', a: from, b: i });
  }
}
const teamTotal = (v, i) => v.seats[i].total + v.seats[(i + 2) % 4].total;

const TILT = [[-7, 3, -9], [6, 5, 7], [-3, -4, -3], [0, 0, 2]];
const tilt = (n) => { const [x, y, r] = TILT[n % 4]; return `--x:${x}px;--y:${y}px;--r:${r}deg`; };

// ورق التبسيرات جنب الاسم: ورقة صغيرة برقم واضح
const SUIT_SIGN = { s: '♠', h: '♥', d: '♦', c: '♣' };
const minis = (cards, cls, label) => (cards.length ? `<span class="${cls}" role="img" aria-label="${label}: ${cards.map(cardName).join('، ')}">${cards.map((c) => `<span class="mini${/[hd]$/.test(c) ? ' red' : ''}" aria-hidden="true"><b>${c.slice(0, -1)}</b>${SUIT_SIGN[c.slice(-1)]}</span>`).join('')}</span>` : '');
const wonCards = (cards) => minis(cards, 'won', 'تبسيرات');

function renderTable(v, dealt) {
  $('dealInfo').textContent = `راوند ${v.round}، توزيعة ${v.deals} من ${v.allDeals}`;
  $('seat1').hidden = $('seat3').hidden = v.seats.length === 2;
  const watch = v.you < 0;
  $('rug').classList.toggle('watching', watch);
  $('trayBtn').hidden = $('scoreTray').hidden = watch;
  $('eye').lastChild.textContent = v.watchers.length || '';
  $('eye').setAttribute('aria-label', `المتابعين: ${v.watchers.length}`);
  renderWatch(v);
  for (let i = 0; i < v.seats.length; i++) {
    const k = placeOf(i, v), s = v.seats[i], el = $('seat' + k);
    const turn = v.phase === 'playing' && v.turn === i;
    el.classList.toggle('turn', turn);
    el.classList.toggle('off', !s.online);
    const bits = [
      v.teams && k === 2 && !watch && 'شريكك',
      s.covered && 'بديل مؤقت',
      !s.online && 'فاصل',
      i === v.dealer && 'الموزع',
      v.round > 1 && (!v.teams ? `نقاط: ${s.total}` : watch ? `نقاط فريقه: ${teamTotal(v, i)}` : k === 0 ? `نقاط فريقك: ${teamTotal(v, i)}` : k !== 2 && `فريقهم: ${teamTotal(v, i)}`),
    ].filter(Boolean);
    const backs = k && watch && v.hands ? `<div class="open" role="img" aria-label="بيده: ${v.hands[i].map(cardName).join('، ') || 'ولا ورقة'}">${v.hands[i].map((c) => `<div class="card" aria-hidden="true">${cardSVG(c)}</div>`).join('')}</div>` : k ? `<div class="backs">${`<div class="card">${BACK_SVG}</div>`.repeat(s.cards)}</div>` : '';
    const seatHTML = `${backs}<span class="face f${v.teams ? i % 2 : i}" aria-hidden="true">${esc([...s.name][0])}</span><div class="tag"><div class="name"><b>${k || watch ? esc(s.name) : turn ? 'دورك، اختر ورقة' : 'أنت'}</b>${wonCards(s.basra)}</div>${bits.map((b) => `<small>${b}</small>`).join('')}</div>`;
    // لا تستبدل عناصر المقعد إذا لم يتغير محتواها؛ الاستبدال المتكرر يسبب وميضًا وإعادة تموضع للورق في Safari.
    if (el.dataset.renderSignature !== seatHTML) {
      el.innerHTML = seatHTML;
      el.dataset.renderSignature = seatHTML;
    }
  }
  const absent = v.seats.find((s) => s && !s.online && !s.bot);
  $('coverBtn').hidden = !watch || v.phase === 'gameEnd' || !absent;
  if (absent) $('coverBtn').textContent = `كمل مكان ${absent.name}`;
  const f = v.floor, first = f.count - f.up.length;
  const backs = Math.min(f.hidden, 4 - f.up.length);
  $('pile').className = f.count ? '' : 'bare';
  // حدّث كومة الورق بعناصر ثابتة keyed بدل مسحها وإعادة بنائها مع كل نقلة.
  // هذا يمنع Safari من وميض الكومة وإعادة حساب مواضع كل البطاقات في كل تحديث.
  const pile = $('pile');
  const pileItems = [
    ...Array.from({ length: backs }, (_, n) => ({ key: `back-${n}`, html: BACK_SVG, style: tilt(n), up: null })),
    ...f.up.map((c, n) => ({ key: `up-${c}`, html: cardSVG(c), style: tilt(first + n), up: c })),
  ];
  const existing = new Map([...pile.children].map((el) => [el.dataset.key, el]));
  for (let index = 0; index < pileItems.length; index++) {
    const item = pileItems[index];
    let el = existing.get(item.key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'card';
      el.dataset.key = item.key;
      el.innerHTML = item.html;
    }
    if (el.style.cssText !== item.style) el.style.cssText = item.style;
    if (item.up) el.dataset.up = item.up; else delete el.dataset.up;
    // لا تنقل العنصر إذا كان في موضعه الصحيح؛ append() كان يعيد تحريك كل ورقة
    // في كل تحديث حتى لو لم تتغير، وهذا يسبب الوميض والقفز في Safari.
    const atIndex = pile.children[index] || null;
    if (el.parentNode !== pile || el !== atIndex) pile.insertBefore(el, atIndex);
    existing.delete(item.key);
  }
  for (const el of existing.values()) el.remove();
  $('pile').setAttribute('role', 'img');
  $('pile').setAttribute('aria-label', f.up.length ? 'آخر ورقة: ' + cardName(f.up[f.up.length - 1]) : 'الأرض فاضية');
  $('pileInfo').textContent = '';
  renderHand(v, dealt);
  renderScore(v);
}
function renderWatch(v) {
  $('watchNames').textContent = v.watchers.length ? `يتابعون الحين: ${v.watchers.join('، ')}` : 'ما فيه أحد يتابع الحين.';
  $('watchCode').textContent = v.code;
}
function renderHand(v, dealt) {
  const hand = $('hand');
  const can = v.phase === 'playing' && v.turn === v.you && !sent;
  hand.classList.toggle('dealt', !!dealt);
  hand.classList.toggle('watch', v.you < 0);
  const cards = v.you < 0 ? (v.hands ? v.hands[0] : []) : v.hand;
  const existing = new Map([...hand.children].map((el) => [el.dataset.card, el]));
  for (let index = 0; index < cards.length; index++) {
    const card = cards[index];
    let el = existing.get(card);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'card';
      el.dataset.card = card;
      el.innerHTML = cardSVG(card);
    }
    el.style.setProperty('--i', index);
    el.style.setProperty('--n', cards.length);
    el.disabled = v.you < 0 || !can;
    el.setAttribute('aria-label', cardName(card));
    const atIndex = hand.children[index] || null;
    if (el.parentNode !== hand || el !== atIndex) hand.insertBefore(el, atIndex);
    existing.delete(card);
  }
  for (const el of existing.values()) el.remove();
}
const SCORE_COLS = [['jacks', 'أولاد'], ['aces', 'أكك'], ['ten', '<bdi dir="ltr">10♦</bdi>'], ['two', '<bdi dir="ltr">2♣</bdi>'], ['last', 'آخر شيلة'], ['basra', 'تبسيرة']];
// عداد قفل الغرفة بعد ما يخلص القيم
function showClosing() {
  const v = shown, left = v && v.phase === 'gameEnd' && v.closeAt ? Math.ceil((v.closeAt - Date.now()) / 1000) : null;
  $('closing').hidden = left === null;
  if (left === null) return;
  const t = `${Math.floor(Math.max(left, 0) / 60)}:${String(Math.max(left, 0) % 60).padStart(2, '0')}`;
  $('closing').textContent = left > 0 ? `الغرفة تنقفل بعد ${t} إذا ما بدأ قيم جديد` : 'الغرفة بتنقفل الحين';
}
setInterval(() => { if ($('score').open) showClosing(); }, 1000);
function renderScore(v) {
  const d = $('score'), host = v.host === v.you, end = v.phase === 'gameEnd';
  if (v.phase === 'playing') { if (d.open) d.close(); return; }
  const names = v.winners.map((i) => (i === v.you ? 'أنت' : v.seats[i].name)), won = v.winners.includes(v.you);
  $('scoreTitle').textContent = !end ? `خلص الراوند ${v.round}`
    : v.teams ? (won ? `مبروك، فزت مع ${v.seats[(v.you + 2) % 4].name}!` : `الفايزين ${names.join(' و')}`)
    : won ? 'مبروك، فزت!' : `الفايز ${names[0]}`;
  const teamName = (t) => (v.you < 0 ? `${v.seats[t].name} و${v.seats[t + 2].name}` : t === v.you % 2 ? 'فريقك' : 'ضدك');
  const sides = (v.teams ? [0, 1] : v.seats.map((_, i) => i)).map((i) => ({
    name: v.teams ? teamName(i) : i === v.you ? 'أنت' : v.seats[i].name,
    total: v.teams ? teamTotal(v, i) : v.seats[i].total, win: v.winners.includes(i),
  })).sort((a, b) => b.total - a.total);
  $('scoreNote').textContent = end ? `عدد الراوندات: ${v.round}`
    : `${sides[0].total >= v.target ? `تعادل فوق ${v.target}، نلعب راوند زيادة.` : `القيم للي يوصل ${v.target} أول.`} الموزع الجاي: ${v.seats[(v.dealer + 1) % v.seats.length].name}`;
  $('race').innerHTML = sides.map((s) => `<li class="${s.win ? 'win' : ''}"><b>${esc(s.name)}</b><span class="track"><i style="width:${Math.min(100, s.total / v.target * 100)}%"></i></span><b>${s.total}</b></li>`).join('');
  $('scoreHead').innerHTML = `<tr>${['اللاعب', ...SCORE_COLS.map((c) => c[1]), 'المجموع'].map((h) => `<th>${h}</th>`).join('')}</tr>`;
  const cellsOf = (i) => [...SCORE_COLS.map(([k]) => (v.roundScores?.[i] || v.scores[i])[k]), v.scores[i].score];
  const scoreLabels = [...SCORE_COLS.map((c) => c[1].replace(/<[^>]*>/g, '')), 'المجموع'];
  const tds = (cells) => cells.map((c, n) => `<td data-label="${scoreLabels[n]}"${c ? '' : ' class="zero"'}>${c}</td>`).join('');
  const byScore = v.seats.map((_, i) => i).sort((a, b) => v.seats[b].total - v.seats[a].total);
  const row = (i) => {
    return `<tr data-seat="${i}" class="${v.teams ? 'member' : ''}"><td>${esc(v.seats[i].name)}${i === v.you ? ' (أنت)' : ''}</td>${tds(cellsOf(i))}</tr>`;
  };
  const team = (t) => {
    const other = cellsOf(t + 2);
    return `<tr class="team"><td>${esc(teamName(t))}</td>${tds(cellsOf(t).map((c, n) => c + other[n]))}</tr>`;
  };
  $('scoreBody').innerHTML = v.teams ? [0, 1].sort((a, b) => teamTotal(v, b) - teamTotal(v, a)).map(team).join('') : byScore.map(row).join('');
  $('toLobby').hidden = !(end && host);
  $('scoreBtn').hidden = !host;
  $('scoreWait').hidden = host;
  $('scoreBtn').textContent = end ? 'قيم جديد' : `ابدأ الراوند ${v.round + 1}`;
  showClosing();
  $('scoreWait').textContent = `ننتظر ${hostName(v)} يبدأ ${end ? 'قيم جديد' : `الراوند ${v.round + 1}`}`;
  if (!d.open) {
    d.showModal();
    // اللي يكتب بالشات وقت ما خلص الراوند يبقى الشات قدامه
    if ($('chat').open) { $('chat').close(); $('chat').showModal(); $('chatText').focus(); }
  }
}

/* ---------- الأزرار ---------- */
function enter(roomCode, watch) {
  const name = $('name').value.trim();
  if (!name) { $('name').focus(); toast('اكتب اسمك أول'); return; }
  store.set('tabseera:name', name);
  const savedToken = roomCode
    ? (watch ? (store.get('tabseera:watch:' + roomCode, 'sessionStorage') || store.get('tabseera:watch:' + roomCode))
             : (store.get('tabseera:' + roomCode, 'sessionStorage') || store.get('tabseera:' + roomCode)))
    : null;
  send(roomCode ? { t: 'join', code: roomCode, name, watch, token: savedToken } : { t: 'create', name });
}
$('entry').addEventListener('submit', (e) => { e.preventDefault(); enter(code, askWatch); });
$('goOther').addEventListener('click', () => enter(code, !askWatch));
const byCode = (watch) => {
  const c = $('code').value.trim().toUpperCase();
  if (c.length !== 4) { $('code').focus(); toast('الرمز 4 خانات'); return; }
  enter(c, watch);
};
$('joinBtn').addEventListener('click', () => byCode(false));
$('watchBtn').addEventListener('click', () => byCode(true));
$('sitBtn').addEventListener('click', () => send({ t: 'sit' }));
$('coverBtn').addEventListener('click', () => send({ t: 'cover' }));
$('eye').addEventListener('click', () => $('watch').showModal());
$('watchCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(`${location.origin}/?r=${shown.code}&w`); $('watchCopy').textContent = 'انتسخ'; } catch { toast('ما انتسخ، عطهم الرمز'); }
  setTimeout(() => { $('watchCopy').textContent = 'انسخ رابط المتابعة'; }, 1800);
});
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('joinBtn').click(); } });
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('link').value); } catch { $('link').select(); document.execCommand('copy'); }
  $('copy').textContent = 'انتسخ';
  setTimeout(() => { $('copy').textContent = 'انسخ الرابط'; }, 1800);
});
$('start').addEventListener('click', () => send({ t: 'start' }));
$('scoreBtn').addEventListener('click', () => send({ t: shown.phase === 'gameEnd' ? 'start' : 'next' }));
$('toLobby').addEventListener('click', () => send({ t: 'lobby' }));
$('mode').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (b) send({ t: 'mode', mode: b.dataset.mode });
});
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatText').value.trim(), btn = $('chatForm').querySelector('button');
  if (!text || btn.disabled || !isOpen()) return;
  send({ t: 'chat', text });
  $('chatText').value = '';
  btn.disabled = true; // السيرفر ما يقبل أسرع من نص ثانية
  setTimeout(() => { btn.disabled = false; }, 600);
});
$('chatClose').addEventListener('click', () => $('chat').close());
$('chat').addEventListener('click', (e) => { if (e.target === $('chat')) $('chat').close(); });
$('score').addEventListener('cancel', (e) => e.preventDefault());
$('chairs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kick]');
  if (b) { send({ t: 'kick', seat: Number(b.dataset.kick) }); return; }
  const p = e.target.closest('[data-pick]');
  if (p) pick(Number(p.dataset.pick));
});
$('hand').addEventListener('click', (e) => {
  const b = e.target.closest('[data-card]');
  if (!b || b.disabled || sent || busy) return;
  if (!isOpen()) { toast('ما فيه اتصال، لحظة'); return; }
  sent = true;
  b.classList.add('played');
  for (const x of $('hand').children) x.disabled = true;
  send({ t: 'play', card: b.dataset.card });
});
$('quitYes').addEventListener('click', () => { if (isOpen()) send({ t: 'leave' }); else forget(); });
$('quitNo').addEventListener('click', () => $('quit').close());
const showSound = () => {
  $('sound').setAttribute('aria-pressed', soundOn);
  $('sound').title = soundOn ? 'الصوت شغال' : 'الصوت مقفل';
};
const root = document.documentElement;
const showTheme = () => {
  const dark = root.dataset.theme === 'dark';
  for (const b of document.querySelectorAll('[data-theme-btn]')) { b.setAttribute('aria-pressed', dark); b.title = dark ? 'الوضع الفاتح' : 'الوضع الداكن'; }
};
const trayButtons = Object.entries(REACTIONS).map(([id, [face, name]]) => `<button type="button" data-react="${id}" aria-label="${name}">${face}</button>`).join('');
$('tray').innerHTML = $('scoreTray').innerHTML = trayButtons;
$('trayBtn').addEventListener('click', () => {
  const open = $('tray').hidden;
  $('tray').hidden = !open;
  $('trayBtn').setAttribute('aria-expanded', open);
});
$('sound').addEventListener('click', () => { soundOn = !soundOn; store.set('tabseera:sound', soundOn ? 'on' : 'off'); showSound(); });
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-chat]')) openChat();
  if (e.target.closest('[data-rules]')) $('rules').showModal();
  if (e.target.closest('[data-leave]')) { $('quitNote').hidden = watching; $('quit').showModal(); }
  if (e.target.closest('[data-theme-btn]')) {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    store.set('tabseera:theme', root.dataset.theme);
    showTheme();
  }
  const pick = e.target.closest('[data-react]');
  if (pick) { send({ t: 'react', id: pick.dataset.react }); closeTray(); }
  if (!e.target.closest('#tray,#trayBtn')) closeTray();
});

$('fan').innerHTML = ['7d', 'Qs', 'Jh', 'Kc', '7s'].map((c, i) => `<div class="card" style="--i:${i}">${cardSVG(c)}</div>`).join('');
showSound();
showTheme();
stay = !!(code && myToken());
if (stay) {
  beginBoot();
  connect();
} else {
  render();
}
}
