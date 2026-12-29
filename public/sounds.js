// أصوات الورق والرنات مسجلة (public/sfx)، والتبسيرة والإيموجي مولدة بالكود
const SAMPLES = ['card1', 'card2', 'card3', 'take', 'deal', 'turn', 'end'];
// تنزل بهدوء بعد ما تفتح الصفحة، عشان تكون جاهزة قبل أول ورقة
const sampleFiles = Object.fromEntries(SAMPLES.map((n) => [n, fetch(`sfx/${n}.wav`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)]));

function makeSounds(ctx) {
  const ready = {};
  for (const n of SAMPLES) {
    sampleFiles[n].then((file) => file && ctx.decodeAudioData(file)).then((buffer) => { ready[n] = buffer; }).catch(() => {});
  }
  function sample(name) {
    if (!ready[name]) return;
    const src = ctx.createBufferSource();
    src.buffer = ready[name];
    src.connect(ctx.destination);
    src.start();
  }

  const out = ctx.createGain(), soft = ctx.createBiquadFilter();
  out.gain.value = 0.55;
  soft.type = 'lowpass';
  soft.frequency.value = 3200;
  out.connect(soft).connect(ctx.destination);
  // يطلع بالتدريج وينزل بالتدريج، عشان ما فيه طقة بالبداية
  function tone(freq, at, len, level, to = freq, rise = 0.008) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + rise);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + len);
  }
  function wood(freq, at, len, level) {
    tone(freq, at, len, level);
    tone(freq * 3.9, at, len * 0.18, level * 0.14);
  }

  return {
    card() { sample('card' + (1 + Math.floor(Math.random() * 3))); },
    take() { sample('take'); },
    deal() { sample('deal'); },
    turn() { sample('turn'); },
    end() { sample('end'); },
    basra() { [392, 523.25, 659.25, 783.99].forEach((f, i) => wood(f, i * 0.1, 0.9, 0.16)); },
    react() { tone(300, 0, 0.11, 0.16, 520, 0.015); },
  };
}
