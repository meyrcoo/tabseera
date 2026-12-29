// وجه الورقة: رسم Chris Aguilar (Vectorized Playing Cards، رخصة LGPL، الملفات بمجلد cards)
// ظهر الورقة: نقشة سدو، رسمها هنا
const INK = '#1d1414';
const cardFile = (id) => `cards/${id.slice(0, -1)}${id.slice(-1).toUpperCase()}.svg`;

const LABEL = { A: 'إكة', J: 'ولد', Q: 'بنت', K: 'شايب' };
const SUIT_NAME = { s: 'سبيت', h: 'هاص', d: 'ديمن', c: 'شيريا' };
const cardName = (id) => `${LABEL[id.slice(0, -1)] || id.slice(0, -1)} ${SUIT_NAME[id.slice(-1)]}`;

function cardSVG(id) {
  return `<svg viewBox="0 0 100 140" aria-hidden="true"><image href="${cardFile(id)}" width="100" height="140" preserveAspectRatio="none"/></svg>`;
}

// نحمّل الورق كله من البداية عشان ما تطلع ورقة فاضية وقت اللعب
addEventListener('load', () => {
  for (const s of 'shdc') for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) new Image().src = cardFile(r + s);
});

// ظهر الورقة نقشة سدو
const BACK_SVG = (() => {
  const row = (y, fill, up) => Array.from({ length: 6 }, (_, i) => `<path d="M${8 + i * 14} ${y}l7 ${up ? -10 : 10} 7 ${up ? 10 : -10}Z" fill="${fill}"/>`).join('');
  const half = `<rect x="8" y="10" width="84" height="5" fill="#fff"/>${row(28, '#fff', true)}${row(28, '#e8622c', false)}<rect x="8" y="41" width="84" height="3" fill="#fff"/>${row(58, INK, true)}`;
  return `<svg viewBox="0 0 100 140" aria-hidden="true"><rect x=".5" y=".5" width="99" height="139" rx="5" fill="#fffdf8" stroke="#00000030"/><rect x="6" y="6" width="88" height="128" rx="3" fill="#a3132a"/>${half}<g transform="rotate(180 50 70)">${half}</g><path d="M50 56 64 70 50 84 36 70Z" fill="#fff"/><path d="M50 62 58 70 50 78 42 70Z" fill="#e8622c"/></svg>`;
})();
