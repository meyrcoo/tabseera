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
let watching = !!code && store.get('tabseera:watching', 'sessionStorage') === code;
let inRoom = false, stay = false, again = false;

/* ---------- الاتصال ---------- */
const tokenKey = () => 'tabseera:' + code;
// كل تبويب لاعب مستقل، ولو انقفل التبويب يرجع من التخزين الدائم
const myToken = () => store.get(tokenKey(), 'sessionStorage') || (watching ? null : store.get(tokenKey()));
const saveToken = (t) => {
  store.set(tokenKey(), t, 'sessionStorage');
  if (!watching) store.set(tokenKey(), t); // المتابع ما يمسح مكان لاعب بنفس الجهاز
  store.set('tabseera:watching', watching ? code : null, 'sessionStorage');
};

// next: اتصال جديد يجهز وراء الكواليس ويمسك مكان القديم، لأن الاستضافة تقفل كل اتصال بعد كم دقيقة
let next = null, pending = null, outbox = [], idle = false, acted = Date.now();
const joinMe = () => ({ t: 'join', code, token: myToken(), resume: store.get(tokenKey(), 'sessionStorage') ? 'hard' : 'soft', ...(watching && { watch: true, name: store.get('tabseera:name') || 'متابع' }) });
const isOpen = () => !!ws && ws.readyState === 1;
function connect(swap) {
  clearTimeout(connect.timer);
  if (!swap && ws && ws.readyState < 2) return;
  if (!swap) acted = Date.now();
  idle = false;
  const sock = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/ws');
  if (swap) next = sock; else ws = sock;
  sock.onopen = () => {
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
document.addEventListener('visibilitychange', wake);
addEventListener('pointerdown', () => { if (idle) wake(); });

function forget(keepCode = '') {
  store.set(tokenKey(), null, 'sessionStorage');
  if (!keepCode && !watching) store.set(tokenKey(), null);
  store.set('tabseera:watching', null, 'sessionStorage');
  watching = false;
  if (!keepCode) askWatch = false; // رابط متابعة يبقى متابعة
  inRoom = stay = sent = idle = false;
  voiceReset();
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
    if (m.voice) voiceSeat(m.voice, swapped);
  } else if (m.t === 'state') {
    if (m.closeIn != null) m.closeAt = Date.now() + m.closeIn;
    if (inRoom) { queue.push(m); drain(); }
  } else if (m.t === 'chatlog') setChat(m.list, again);
  else if (m.t === 'renew') { if (!next) connect(true); }
  else if (m.t === 'idle') { idle = true; if (inRoom) toast(`وقفنا الاتصال لأن ما فيه لعب. اضغط الشاشة ${watching ? 'وتكمل متابعة' : 'وترجع لمكانك'}`, true); }
  else if (m.t === 'chat') onChat(m);
  else if (m.t === 'rtc') onRtc(m);
  else if (m.t === 'react') { if (shown) popReaction(m.seat, m.id); }
  else if (m.t === 'error') {
    sent = false;
    toast(m.msg);
    if (shown && shown.phase === 'playing' && !busy) renderHand(shown);
  } else if (m.t === 'gone' || m.t === 'left') {
    forget();
    if (m.why === 'ended') toast('انقفلت الغرفة لأن ما بدأ قيم جديد خلال 10 دقايق', true);
  }
  else if (m.t === 'fresh') forget(code);
  else if (m.t === 'kicked') { forget(); toast('صاحب الغرفة شالك من المكان'); }
  else if (m.t === 'moved') { stopped = true; voiceReset(); toast('فتحت اللعبة بمكان ثاني، كمّل هناك', true); }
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

/* ---------- المايك ---------- */
// الصوت يمشي من جهاز لجهاز، والسيرفر يوصل بس رسايل التعارف. اللي يتكلم يفتح خط لكل واحد بالغرفة
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const voice = { me: null, mic: null, meterMe: null, asking: false, offTimer: 0, out: new Map(), in: new Map(), who: new Map(), tries: new Map(), hush: new Set(), hushWatch: false, spokeAt: 0, blocked: false };
const micTrack = () => voice.mic && voice.mic.getAudioTracks()[0];
const micOn = () => !!(micTrack() && micTrack().enabled);
const rtcSend = (m) => { const x = { t: 'rtc', ...m }; if (next) outbox.push(x); else if (isOpen()) ws.send(JSON.stringify(x)); };
const gathered = (pc) => new Promise((r) => {
  if (pc.iceGatheringState === 'complete') { r(); return; }
  const t = setTimeout(r, 2500);
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
});
function meter(stream) {
  if (!audio) return null;
  try { const an = audio.createAnalyser(); an.fftSize = 256; audio.createMediaStreamSource(stream).connect(an); return an; } catch { return null; }
}
function loud(an) {
  if (!an) return false;
  const d = new Uint8Array(an.fftSize);
  an.getByteTimeDomainData(d);
  let s = 0;
  for (const b of d) s += (b - 128) ** 2;
  return Math.sqrt(s / d.length) > 5;
}
function hear(el) {
  el.play().catch(() => { voice.blocked = true; toast('اضغط الشاشة عشان تسمع الصوت', true); });
}
function applyHush(id) {
  const x = voice.in.get(id), w = voice.who.get(id);
  if (x) x.el.muted = voice.hush.has(id) || !!(w && w.watch && voice.hushWatch);
}
function dropOut(id) { const pc = voice.out.get(id); if (pc) { voice.out.delete(id); pc.close(); } }
function dropIn(id) { const x = voice.in.get(id); if (x) { voice.in.delete(id); x.pc.close(); x.el.remove(); } }
async function offerTo(id) {
  dropOut(id);
  const pc = new RTCPeerConnection({ iceServers: ICE });
  voice.out.set(id, pc);
  for (const t of voice.mic.getTracks()) pc.addTrack(t, voice.mic);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' && voice.out.get(id) === pc) dropOut(id); };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    if (voice.out.get(id) === pc) rtcSend({ k: 'offer', to: id, sdp: pc.localDescription.sdp });
  } catch { if (voice.out.get(id) === pc) dropOut(id); }
}
async function answerFrom(id, sdp) {
  dropIn(id);
  const pc = new RTCPeerConnection({ iceServers: ICE }), el = document.createElement('audio'), x = { pc, el, meter: null };
  el.autoplay = true;
  el.setAttribute('playsinline', '');
  $('voices').append(el);
  voice.in.set(id, x);
  applyHush(id);
  pc.ontrack = (e) => { el.srcObject = e.streams[0] || new MediaStream([e.track]); x.meter = meter(el.srcObject); hear(el); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') voice.tries.delete(id);
    if (pc.connectionState !== 'failed' || voice.in.get(id) !== x) return;
    dropIn(id);
    const n = (voice.tries.get(id) || 0) + 1;
    voice.tries.set(id, n);
    if (n <= 2) setTimeout(() => rtcSend({ k: 'hello', to: id }), 1500);
    else toast(`ما قدرنا نوصل صوت ${voice.who.get(id)?.name || 'واحد منكم'}، الشبكة تمنعه`);
  };
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    if (voice.in.get(id) === x) rtcSend({ k: 'answer', to: id, sdp: pc.localDescription.sdp });
  } catch { if (voice.in.get(id) === x) dropIn(id); }
}
function onRtc(m) {
  if (!m.from || m.from === voice.me) return;
  voice.who.set(m.from, { seat: m.seat, name: m.name, watch: m.watch });
  if (m.k === 'on') rtcSend({ k: 'hello', to: m.from });
  else if (m.k === 'hello') { if (voice.mic) offerTo(m.from); }
  else if (m.k === 'offer' && typeof m.sdp === 'string') answerFrom(m.from, m.sdp);
  else if (m.k === 'answer') {
    const pc = voice.out.get(m.from);
    if (pc && pc.signalingState === 'have-local-offer') pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => dropOut(m.from));
  } else if (m.k === 'off') dropIn(m.from);
}
// دخلت الغرفة أو رجع الاتصال: نعلم اللي يتكلمون يفتحون لنا خط. التبديل التلقائي ما يحتاج
function voiceSeat(id, swapped) {
  if (id !== voice.me) {
    for (const k of [...voice.out.keys()]) dropOut(k);
    for (const k of [...voice.in.keys()]) dropIn(k);
    voice.me = id;
  } else if (swapped) return;
  rtcSend({ k: 'hello' });
  if (voice.mic) rtcSend({ k: 'on' });
}
function micEnd(tell = true) {
  clearTimeout(voice.offTimer);
  if (!voice.mic) return;
  for (const t of voice.mic.getTracks()) t.stop();
  voice.mic = voice.meterMe = null;
  for (const id of [...voice.out.keys()]) dropOut(id);
  if (tell) rtcSend({ k: 'off' });
  showMic();
}
function voiceReset() {
  micEnd(false);
  for (const id of [...voice.in.keys()]) dropIn(id);
  voice.who.clear();
  voice.tries.clear();
  voice.me = null;
}
function showMic() {
  const on = micOn();
  for (const b of document.querySelectorAll('[data-mic]')) {
    b.setAttribute('aria-pressed', on);
    b.classList.toggle('busy', voice.asking);
    b.setAttribute('aria-label', on ? 'اقفل المايك' : 'افتح المايك');
    const s = b.querySelector('span');
    if (s) s.textContent = on ? 'المايك مفتوح، اضغط تقفله' : 'افتح المايك';
  }
}
async function toggleMic() {
  const t = micTrack();
  // نقفله على طول، ونفك المايك كله إذا ظل مقفول 30 ثانية
  if (t && t.enabled) { t.enabled = false; voice.offTimer = setTimeout(micEnd, 30000); showMic(); return; }
  if (t) { clearTimeout(voice.offTimer); t.enabled = true; voice.spokeAt = Date.now(); showMic(); return; }
  if (voice.asking) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) { toast('المتصفح هذا ما يدعم المايك، افتح الرابط بسفاري أو كروم'); return; }
  voice.asking = true;
  showMic();
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    toast(e && e.name === 'NotAllowedError' ? 'المايك مو مسموح. اسمح له من إعدادات المتصفح وجرب' : 'ما قدرنا نفتح المايك');
  }
  voice.asking = false;
  if (stream && !inRoom) for (const x of stream.getTracks()) x.stop();
  else if (stream) {
    voice.mic = stream;
    voice.meterMe = meter(stream);
    voice.spokeAt = Date.now();
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (voice.mic === stream) micEnd(); });
    rtcSend({ k: 'on' });
  }
  showMic();
}
// صورة اللي يتكلم تنور، والمكتوم عليه علامة
const voiceFace = (seat) => (!shown ? null : !$('lobby').hidden ? (seat < 0 ? null : $('chairs').querySelector(`[data-pick="${seat}"] .face`))
  : $('table').hidden || $('score').open ? null : seat < 0 ? $('eye') : spot(seat, shown).querySelector('.face'));
setInterval(() => {
  for (const el of document.querySelectorAll('.talk,.hush')) el.classList.remove('talk', 'hush');
  if (!shown || (!voice.mic && !voice.in.size)) return;
  const mark = (seat, cls) => { const f = voiceFace(seat); if (f) f.classList.add(cls); };
  if (micOn() && loud(voice.meterMe)) { voice.spokeAt = Date.now(); mark(shown.you, 'talk'); }
  for (const [id, x] of voice.in) {
    const w = voice.who.get(id);
    if (!w) continue;
    if (x.el.muted) { if (!w.watch) mark(w.seat, 'hush'); } else if (loud(x.meter)) mark(w.watch ? -1 : w.seat, 'talk');
  }
}, 200);
// اللي يتكلم موجود حتى لو ما لعب، فما نقفل عليه الاتصال
setInterval(() => { if (micOn() && Date.now() - voice.spokeAt < 5 * 60000) { acted = Date.now(); rtcSend({ k: 'live' }); } }, 60000);
addEventListener('pointerdown', () => { if (voice.blocked) { voice.blocked = false; toast(''); for (const x of voice.in.values()) hear(x.el); } });

/* ---------- الحركات: كل رسالة بدورها ---------- */
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const next = queue.shift(), ev = next.ev;
    const firstSnapshot = !shown;
    current = next;
    const moves = ev && ev.type === 'play' && shown && shown.phase === 'playing' && queue.length < 3 && !document.hidden;
    if (moves) {
      try { await animate(next); } catch (e) { console.error(e); }
      for (const el of document.querySelectorAll('.fly')) el.remove();
    }
    if (current !== next) continue; // طلع من الغرفة وقت الحركة
    // اللاعبين يدرون إن فيه أحد يشوف ورقهم
    const came = next.you >= 0 && shown ? next.watchers.filter((n) => !shown.watchers.includes(n)) : [];
    if (came.length) toast(`${came.join(' و')} ${came.length > 1 ? 'يتابعون ويشوفون' : 'يتابع ويشوف'} ورق الكل 👁`);
    const wasMine = shown && shown.phase === 'playing' && shown.turn === shown.you;
    sent = false;
    shown = next;
    // أول حالة بعد فتح الصفحة أو تحديثها لقطة مزامنة، وليست توزيعًا جديدًا.
    // لا نشغّل حركة توزيع الأوراق على يد موجودة مسبقًا.
    const dealt = !firstSnapshot && ev && (ev.dealt || ev.type === 'start');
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
      ? `<div class="basra">تبسيرة!<small>${me ? 'لك' : name} ${ev.basra} ${ev.basra > 10 ? 'نقطة' : 'نقاط'} زيادة</small></div>`
      : `<div>${me ? 'أخذت' : name + ' أخذ'} ${papers(ev.count)}${under}</div>`);
    await sleep(ev.basra ? 1800 : under ? 5000 : 1200);
    const out = [{ opacity: 1 }, { transform: `${offset(spot(ev.seat, v).getBoundingClientRect())} scale(.25)`, opacity: 0.3 }];
    sfx('take');
    await Promise.all([fly, ...$('pile').children].map((el) => glide(el, out, ms, 'ease-in')));
    shout('');
  }
  if (v.phase !== 'playing') {
    if (ev.leftovers) {
      shout(`<div>باقي الأرض (${papers(ev.leftovers.count)}) لآخر واحد أخذ: ${esc(v.seats[ev.leftovers.seat].name)}</div>`);
      await sleep(1900);
    } else await sleep(500);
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
  $('homeText').textContent = code ? `صاحبك عازمك ${askWatch ? 'تتابع القيم في' : 'على'} الغرفة ${code}` : 'لعبة ورق أونلاين، 1v1 أو 2v2.';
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
      !s.online && 'فاصل',
      i === v.dealer && 'الموزع',
      v.round > 1 && (!v.teams ? `نقاط: ${s.total}` : watch ? `نقاط فريقه: ${teamTotal(v, i)}` : k === 0 ? `نقاط فريقك: ${teamTotal(v, i)}` : k !== 2 && `فريقهم: ${teamTotal(v, i)}`),
    ].filter(Boolean);
    const backs = k && watch && v.hands ? `<div class="open" role="img" aria-label="بيده: ${v.hands[i].map(cardName).join('، ') || 'ولا ورقة'}">${v.hands[i].map((c) => `<div class="card" aria-hidden="true">${cardSVG(c)}</div>`).join('')}</div>` : k ? `<div class="backs">${`<div class="card">${BACK_SVG}</div>`.repeat(s.cards)}</div>` : '';
    el.innerHTML = `${backs}<span class="face f${v.teams ? i % 2 : i}" aria-hidden="true">${esc([...s.name][0])}</span><div class="tag"><div class="name"><b>${k || watch ? esc(s.name) : turn ? 'دورك، اختر ورقة' : 'أنت'}</b>${wonCards(s.basra)}</div>${bits.map((b) => `<small>${b}</small>`).join('')}</div>`;
  }
  const f = v.floor, first = f.count - f.up.length;
  const backs = Math.min(f.hidden, 4 - f.up.length);
  $('pile').className = f.count ? '' : 'bare';
  $('pile').innerHTML = Array.from({ length: backs }, (_, n) => `<div class="card" style="${tilt(n)}">${BACK_SVG}</div>`).join('')
    + f.up.map((c, n) => `<div class="card" data-up="${c}" style="${tilt(first + n)}">${cardSVG(c)}</div>`).join('');
  $('pile').setAttribute('role', 'img');
  $('pile').setAttribute('aria-label', f.up.length ? 'آخر ورقة: ' + cardName(f.up[f.up.length - 1]) : 'الأرض فاضية');
  $('pileInfo').textContent = f.count ? papers(f.count) + (f.hidden ? `، ${f.hidden} مقلوبة` : '') : 'الأرض فاضية';
  renderHand(v, dealt);
  renderScore(v);
}
function renderWatch(v) {
  $('watchNames').textContent = v.watchers.length ? `يتابعون الحين: ${v.watchers.join('، ')}` : 'ما فيه أحد يتابع الحين.';
  $('watchCode').textContent = v.code;
}
function renderHand(v, dealt) {
  const can = v.phase === 'playing' && v.turn === v.you && !sent;
  $('hand').classList.toggle('dealt', !!dealt);
  $('hand').classList.toggle('watch', v.you < 0);
  if (v.you < 0) { // ورق اللي تحت
    const cards = v.hands ? v.hands[0] : [];
    $('hand').innerHTML = cards.map((c, i) => `<button class="card" data-card="${c}" style="--i:${i};--n:${cards.length}" disabled aria-label="${cardName(c)}">${cardSVG(c)}</button>`).join('');
    return;
  }
  $('hand').innerHTML = v.hand.map((c, i) => `<button class="card" data-card="${c}" style="--i:${i};--n:${v.hand.length}" ${can ? '' : 'disabled'} aria-label="${cardName(c)}">${cardSVG(c)}</button>`).join('');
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
  const cellsOf = (i) => [...SCORE_COLS.map(([k]) => v.scores[i][k]), v.scores[i].score];
  const tds = (cells) => cells.map((c) => `<td${c ? '' : ' class="zero"'}>${c}</td>`).join('');
  const byScore = v.seats.map((_, i) => i).sort((a, b) => v.seats[b].total - v.seats[a].total);
  const row = (i) => {
    return `<tr data-seat="${i}" class="${v.teams ? 'member' : ''}"><td>${esc(v.seats[i].name)}${i === v.you ? ' (أنت)' : ''}</td>${tds(cellsOf(i))}</tr>`;
  };
  const team = (t) => {
    const other = cellsOf(t + 2);
    return `<tr class="team"><td>${esc(teamName(t))}</td>${tds(cellsOf(t).map((c, n) => c + other[n]))}</tr>${byScore.filter((i) => i % 2 === t).map(row).join('')}`;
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
  send(roomCode ? { t: 'join', code: roomCode, name, watch } : { t: 'create', name });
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
$('eye').addEventListener('click', () => $('watch').showModal());
$('hushWatch').addEventListener('click', () => {
  voice.hushWatch = !voice.hushWatch;
  $('hushWatch').setAttribute('aria-pressed', voice.hushWatch);
  $('hushWatch').textContent = voice.hushWatch ? 'رجّع صوت المتابعين' : 'اكتم صوت المتابعين';
  for (const id of voice.in.keys()) applyHush(id);
});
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
$('quitYes').addEventListener('click', () => { micEnd(); if (isOpen()) send({ t: 'leave' }); else forget(); });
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
  if (e.target.closest('[data-mic]')) toggleMic();
  const face = shown && e.target.closest('#rug .seat .face');
  if (face) { // كتم لاعب عندك
    const seat = shown.seats.findIndex((_, i) => spot(i, shown) === face.parentNode);
    const id = [...voice.in.keys()].find((k) => voice.who.get(k) && !voice.who.get(k).watch && voice.who.get(k).seat === seat);
    if (id) {
      if (voice.hush.has(id)) voice.hush.delete(id); else voice.hush.add(id);
      applyHush(id);
      toast(`${voice.hush.has(id) ? 'كتمت صوت' : 'رجع صوت'} ${voice.who.get(id).name}`);
    } else if (shown.seats[seat] && !shown.seats[seat].bot) toast(`${shown.seats[seat].name} ما فتح المايك`);
  }
  if (e.target.closest('[data-rules]')) $('rules').showModal();
  if (e.target.closest('[data-leave]')) { $('quitNote').hidden = watching; $('quit').showModal(); }
  if (e.target.closest('[data-theme-btn]')) {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    store.set('tabseera:theme', root.dataset.theme);
    showTheme();
  }
  const pick = e.target.closest('[data-react]');
  if (pick) send({ t: 'react', id: pick.dataset.react });
  if (!e.target.closest('#tray,#trayBtn')) closeTray();
});

$('fan').innerHTML = ['7d', 'Qs', 'Jh', 'Kc', '7s'].map((c, i) => `<div class="card" style="--i:${i}">${cardSVG(c)}</div>`).join('');
showSound();
showTheme();
stay = !!(code && myToken());
render();
if (stay) connect();
}

