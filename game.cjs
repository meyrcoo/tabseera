// قوانين اللعبة فقط: بدون شبكة وبدون واجهة.
const { randomInt } = require('crypto');

const RULES = {
  target: 252,      // القيم للي يوصلها أول
  hidden: 7,        // المقلوب بالأرض، والثامنة ظاهرة
  hand: 4,
  decks: 2,         // 104 ورقة، كل ورقة منها ثنتين
  // اللي ما له نقاط هنا ما ينحسب
  jack: 1,
  ace: 1,
  tenDiamonds: 3,
  twoClubs: 2,
  lastTake: 3,      // آخر شيلة لما يخلص دور الموزع، مرة بكل راوند
  basra: 10,        // كل تبسيرة عادية
  basraTenDiamonds: 30, // عشرة ديمن على عشرة ديمن
  basraSpecial: 20,     // ولد على ولد، إكة على إكة، اثنين شيريا على اثنين شيريا
};

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['s', 'h', 'd', 'c'];
const rankOf = (card) => card.slice(0, -1);
const pointsOf = (card) => (rankOf(card) === 'J' ? RULES.jack : rankOf(card) === 'A' ? RULES.ace : card === '10d' ? RULES.tenDiamonds : card === '2c' ? RULES.twoClubs : 0);
const basraPoints = (under, card) => {
  if (under === card && card === '10d') return RULES.basraTenDiamonds;
  if ((under === card && card === '2c') || ['J', 'A'].includes(rankOf(card))) return RULES.basraSpecial;
  return RULES.basra;
};
const newDeck = () => Array.from({ length: RULES.decks }, () => SUITS.flatMap((s) => RANKS.map((r) => r + s))).flat();

function shuffle(cards, rnd = randomInt) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const zeros = (n) => Array(n).fill(0);
const lists = (n) => Array.from({ length: n }, () => []);

class Game {
  constructor({ players = 4, dealer = randomInt(players), rnd = randomInt, teams = false } = {}) {
    this.players = players; // 2 أو 4
    this.teams = teams; // الشريك يجلس مقابلك: 0 مع 2، و1 مع 3
    this.rnd = rnd;
    this.round = 0;
    this.totals = zeros(players); // نقاط القيم كله
    this.startRound(dealer);
  }

  // ترجع قيم محفوظ
  static from(saved) { return Object.assign(Object.create(Game.prototype), saved, { rnd: randomInt }); }

  // الراوند: موزع واحد يوزع الـ104 كلها
  startRound(dealer) {
    this.round++;
    this.dealer = dealer;
    this.deck = this.noJacksFirst(shuffle(newDeck(), this.rnd));
    this.allDeals = Math.ceil((this.deck.length - RULES.hidden - 1) / (RULES.hand * this.players));
    this.deals = 0;
    this.floor = this.deck.splice(0, RULES.hidden + 1);
    this.hiddenLeft = RULES.hidden;
    this.hands = lists(this.players);
    this.taken = lists(this.players);
    this.basra = lists(this.players); // ورقة كل تبسيرة، وتنعرض جنب اسم صاحبها
    this.basraSum = zeros(this.players);
    this.scores = null; // نقاط الراوند، تنحسب لما يخلص الورق
    this.lastTaker = null;
    this.seen = [this.floor[this.floor.length - 1]];
    this.turn = this.after(dealer);
    this.phase = 'playing';
    this.deal();
  }

  // الميدان ما يبدأ وفيه ولد: أي ولد طلع بأول 8 يتبدل بورقة عشوائية من الباقي
  noJacksFirst(deck) {
    const floor = RULES.hidden + 1;
    for (let i = 0; i < floor; i++) {
      while (rankOf(deck[i]) === 'J') {
        const j = floor + this.rnd(deck.length - floor);
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
    }
    return deck;
  }

  after(seat) { return (seat + 1) % this.players; }

  // من يمين الموزع. 96 ورقة: 6 توزيعات لأربعة، أو 12 لاثنين، وما يبقى شي
  deal() {
    this.deals++;
    for (let n = 0; n < RULES.hand; n++) {
      let seat = this.after(this.dealer);
      for (let p = 0; p < this.players; p++) {
        if (this.deck.length) this.hands[seat].push(this.deck.shift());
        seat = this.after(seat);
      }
    }
  }

  captures(card) {
    if (!this.floor.length) return false;
    return rankOf(card) === 'J' || rankOf(card) === rankOf(this.floor[this.floor.length - 1]);
  }

  play(seat, card) {
    if (this.phase !== 'playing') throw new Error('اللعب موقف الحين');
    if (seat !== this.turn) throw new Error('مو دورك');
    const at = this.hands[seat].indexOf(card);
    if (at < 0) throw new Error('هالورقة مو عندك');

    const takes = this.captures(card);
    const basra = takes && this.floor.length === 1 && rankOf(card) === rankOf(this.floor[0]) ? basraPoints(this.floor[0], card) : 0;
    const ev = { type: 'play', seat, card, takes, basra, count: 0, revealed: [], dealt: false, leftovers: null };

    this.hands[seat].splice(at, 1);
    this.seen.push(card);
    this.floor.push(card);
    if (takes) {
      ev.count = this.floor.length;
      ev.revealed = this.floor.slice(0, this.hiddenLeft); // يشوفها اللي أخذها بس
      this.taken[seat].push(...this.floor);
      this.floor = [];
      this.hiddenLeft = 0;
      this.lastTaker = seat;
      if (basra) { this.basra[seat].push(card); this.basraSum[seat] += basra; }
    }

    this.turn = this.after(seat);
    if (this.hands.every((h) => !h.length)) {
      if (this.deck.length) { this.deal(); ev.dealt = true; } else this.finish(ev);
    }
    return ev;
  }

  finish(ev) {
    if (this.floor.length && this.lastTaker !== null) {
      ev.leftovers = { seat: this.lastTaker, count: this.floor.length };
      this.taken[this.lastTaker].push(...this.floor);
      this.floor = [];
      this.hiddenLeft = 0;
    }
    // كل خانة نقاط، ومجموعها score
    this.scores = this.taken.map((cards, i) => {
      const sum = (is) => cards.filter(is).reduce((n, c) => n + pointsOf(c), 0);
      const row = {
        jacks: sum((c) => rankOf(c) === 'J'),
        aces: sum((c) => rankOf(c) === 'A'),
        ten: sum((c) => c === '10d'),
        two: sum((c) => c === '2c'),
        last: this.lastTaker === i ? RULES.lastTake : 0,
        basra: this.basraSum[i],
      };
      return { ...row, score: Object.values(row).reduce((a, b) => a + b) };
    });
    this.scores.forEach((r, i) => { this.totals[i] += r.score; });
    this.phase = this.winners().length ? 'gameEnd' : 'roundEnd';
  }

  nextRound() {
    if (this.phase !== 'roundEnd') throw new Error('الراوند ما خلص');
    this.startRound(this.after(this.dealer));
  }

  // بالفرق نقاطك هي نقاطك مع شريكك
  standing(seat) { return this.totals[seat] + (this.teams ? this.totals[(seat + 2) % 4] : 0); }

  // فاضية لين أحد يوصل 252. ولو وصلوا مع بعض يفوز الأعلى، والتعادل يبيله راوند زيادة
  winners() {
    const all = this.totals.map((_, i) => this.standing(i)), top = Math.max(...all);
    const best = all.flatMap((t, i) => (t === top ? [i] : []));
    return top >= RULES.target && best.length === (this.teams ? 2 : 1) ? best : [];
  }

  // الكمبيوتر يلعب من اللي مكشوف للكل ومن يده بس
  botCard(seat) {
    const hand = this.hands[seat];
    const same = hand.filter((c) => rankOf(c) !== 'J' && this.captures(c));
    if (same.length) return same.reduce((best, c) => (pointsOf(c) > pointsOf(best) ? c : best));
    const jack = hand.find((c) => rankOf(c) === 'J');
    const worth = this.floor.slice(this.hiddenLeft).some(pointsOf);
    if (jack && this.floor.length && (worth || this.floor.length >= 3)) return jack;
    const others = hand.filter((c) => rankOf(c) !== 'J');
    if (!others.length) return hand[0];
    const known = (c) => [...this.seen, ...hand].filter((x) => rankOf(x) === rankOf(c)).length;
    const safe = (c) => known(c) - 2 * pointsOf(c); // ما يرمي ورق النقاط إلا مضطر
    return others.reduce((best, c) => (safe(c) > safe(best) ? c : best));
  }
}

module.exports = { Game, RULES, RANKS, SUITS, rankOf, pointsOf, basraPoints, newDeck, shuffle };
