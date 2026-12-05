/* Basra (بصرة) — Egyptian card game.
 * Single self-contained file for the Hashad Clinic app (cafe-games).
 * No external dependencies, no network calls, no localStorage, no server calls.
 * Pure game logic (no DOM) is exported for Node testing at the bottom.
 * UI: window.CafeGames.basra = { title, desc, modes, mount, unmount }.
 */
'use strict';

var SUITS = ['\u2660', '\u2665', '\u2666', '\u2663']; // ♠ ♥ ♦ ♣
var RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
var RED_SUITS = { '\u2665': true, '\u2666': true };

function makeCard(rank, suit) { return { rank: rank, suit: suit }; }
function cardId(card) { return card.rank + card.suit; }
function isFace(card) { return card.rank === 'J' || card.rank === 'Q' || card.rank === 'K'; }
/* Number value used for sums. A = 1, 2..10 as printed, face cards = null (never part of a sum). */
function cardValue(card) {
  if (card.rank === 'A') return 1;
  if (isFace(card)) return null;
  return parseInt(card.rank, 10);
}
function isSevenOfDiamonds(card) { return card.rank === '7' && card.suit === '\u2666'; }

function newDeck() {
  var deck = [];
  var i, j;
  for (i = 0; i < SUITS.length; i++) {
    for (j = 0; j < RANKS.length; j++) deck.push(makeCard(RANKS[j], SUITS[i]));
  }
  return deck;
}

/* Small deterministic RNG (mulberry32) so scripted games can use a fixed seed. */
function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDeck(deck, rng) {
  var d = deck.slice();
  var rand = rng || Math.random;
  var i, j, tmp;
  for (i = d.length - 1; i > 0; i--) {
    j = Math.floor(rand() * (i + 1));
    tmp = d[i]; d[i] = d[j]; d[j] = tmp;
  }
  return d;
}

/* ------------------------------------------------------------------ */
/* Game state                                                          */
/* ------------------------------------------------------------------ */
/* state = {
 *   mode: 'cpu' | '2p', round, turn (0|1), phase: 'playing'|'roundEnd'|'matchEnd',
 *   deck: [...cards not yet dealt] (top of deck = last element, drawn with pop()),
 *   table: [...face-up cards], hands: [[...],[...]], captured: [[...],[...]],
 *   basra: [n0, n1], matchScores: [s0, s1],
 *   lastCapturer: 0|1|null, lastPlayer: 0|1|null,
 *   tally: null | { cards:[c0,c1], mostWinner, mostBonus, sevenWinner, sevenBonus },
 *   winner: 0|1|-1(draw)|null
 * }
 * matchScores hold the running match total: Basra +10 is added the moment it
 * happens; the +30 (most cards) and +10 (7 of diamonds) are added at round end.
 */

function dealInitial(state) {
  var i;
  for (i = 0; i < 4; i++) state.table.push(state.deck.pop());
  for (i = 0; i < 4; i++) {
    state.hands[0].push(state.deck.pop());
    state.hands[1].push(state.deck.pop());
  }
}

function dealHands(state) {
  var i;
  for (i = 0; i < 4; i++) {
    state.hands[0].push(state.deck.pop());
    state.hands[1].push(state.deck.pop());
  }
}

function createGame(opts) {
  opts = opts || {};
  var rng = opts.rng || (opts.seed != null ? mulberry32(opts.seed) : null);
  var deck;
  if (opts.deck) {
    deck = opts.deck.slice();
  } else {
    deck = shuffleDeck(newDeck(), rng);
  }
  var state = {
    mode: opts.mode === '2p' ? '2p' : 'cpu',
    round: opts.round || 1,
    turn: 0,
    phase: 'playing',
    deck: deck,
    table: [],
    hands: [[], []],
    captured: [[], []],
    basra: [0, 0],
    matchScores: opts.matchScores ? opts.matchScores.slice() : [0, 0],
    lastCapturer: null,
    lastPlayer: null,
    tally: null,
    winner: null
  };
  dealInitial(state);
  return state;
}

/* ------------------------------------------------------------------ */
/* Capture options                                                     */
/* ------------------------------------------------------------------ */

/* All subsets (size >= 2) of number-cards whose values sum exactly to target.
 * Face cards are excluded by the caller. Backtracking with sum pruning:
 * target is at most 10, so the search stays tiny even on a full table. */
function sumCombos(numberCards, target) {
  var out = [];
  var sorted = numberCards.slice().sort(function (a, b) { return cardValue(a) - cardValue(b); });
  function dfs(idx, sum, combo) {
    if (sum === target) {
      if (combo.length >= 2) out.push(combo.slice());
      return;
    }
    if (sum > target || idx >= sorted.length) return;
    // Remaining cards are all >= 1, so if even adding the smallest overshoots, prune.
    combo.push(sorted[idx]);
    dfs(idx + 1, sum + cardValue(sorted[idx]), combo);
    combo.pop();
    dfs(idx + 1, sum, combo);
  }
  dfs(0, 0, []);
  return out;
}

/* All legal captures for playing `card` from `player`'s hand on the current table.
 * Each option: { type: 'single'|'sum'|'jack', cards: [...table cards], isBasra: bool }
 * Basra = capturing ALL table cards with ONE matching card (Jack taking all is NOT a Basra,
 * and a sum taking all the table is NOT a Basra either — only a single matching card). */
function captureOptions(state, player, card) {
  var table = state.table;
  if (!table || table.length === 0) return [];
  var options = [];
  var i;
  if (card.rank === 'J') {
    return [{ type: 'jack', cards: table.slice(), isBasra: false }];
  }
  var matching = [];
  for (i = 0; i < table.length; i++) {
    if (table[i].rank === card.rank) matching.push(table[i]);
  }
  if (matching.length) {
    // One matching card takes ALL table cards of that rank (Egyptian Basra),
    // as a single option — not one option per card.
    options.push({ type: 'single', cards: matching, isBasra: matching.length === table.length });
  }
  var value = cardValue(card);
  if (value !== null) {
    var numbers = table.filter(function (tc) { return cardValue(tc) !== null; });
    var combos = sumCombos(numbers, value);
    for (i = 0; i < combos.length; i++) {
      options.push({ type: 'sum', cards: combos[i], isBasra: false });
    }
  }
  return options;
}

function legalPlays(state, player) {
  return state.hands[player].map(function (card) {
    return { card: card, options: captureOptions(state, player, card) };
  });
}

function findOption(options, option) {
  if (option == null) return null;
  if (typeof option === 'number') return options[option] || null;
  var ids = (option.cards || []).map(cardId).sort().join(',');
  var i;
  for (i = 0; i < options.length; i++) {
    var oIds = options[i].cards.map(cardId).sort().join(',');
    if (oIds === ids && (!option.type || options[i].type === option.type)) return options[i];
  }
  return null;
}

function cloneState(state) { return JSON.parse(JSON.stringify(state)); }

function endRound(state) {
  // Leftover table cards go to the player who made the last capture
  // (or, if nobody ever captured, to the player who played last).
  if (state.table.length > 0) {
    var recv = state.lastCapturer != null ? state.lastCapturer : state.lastPlayer;
    if (recv == null) recv = 0;
    state.captured[recv] = state.captured[recv].concat(state.table);
    state.table = [];
  }
  var c0 = state.captured[0].length;
  var c1 = state.captured[1].length;
  var tally = { cards: [c0, c1], mostWinner: null, mostBonus: 0, sevenWinner: null, sevenBonus: 0 };
  if (c0 > c1) { tally.mostWinner = 0; tally.mostBonus = 30; state.matchScores[0] += 30; }
  else if (c1 > c0) { tally.mostWinner = 1; tally.mostBonus = 30; state.matchScores[1] += 30; }
  var sevenWinner = -1;
  var p, k;
  for (p = 0; p < 2; p++) {
    for (k = 0; k < state.captured[p].length; k++) {
      if (isSevenOfDiamonds(state.captured[p][k])) { sevenWinner = p; break; }
    }
    if (sevenWinner >= 0) break;
  }
  if (sevenWinner >= 0) {
    tally.sevenWinner = sevenWinner;
    tally.sevenBonus = 10;
    state.matchScores[sevenWinner] += 10;
  }
  state.tally = tally;
  if (state.matchScores[0] >= 100 || state.matchScores[1] >= 100) {
    state.phase = 'matchEnd';
    if (state.matchScores[0] === state.matchScores[1]) state.winner = -1;
    else state.winner = state.matchScores[0] > state.matchScores[1] ? 0 : 1;
  } else {
    state.phase = 'roundEnd';
  }
}

/* Play one card. Pure: never mutates the input state; returns
 * { state: newState, result: { played, type, captured, isBasra }, options }.
 * `option` may be an index into captureOptions, or an option object.
 * Throws on an illegal play (wrong turn, card not in hand, unknown option,
 * or several options available and none chosen). */
function applyPlay(state, player, card, option) {
  if (!state || state.phase !== 'playing') throw new Error('game is not in play');
  if (player !== state.turn) throw new Error('not this player turn');
  var hand = state.hands[player];
  var handIdx = -1;
  var i;
  for (i = 0; i < hand.length; i++) {
    if (cardId(hand[i]) === cardId(card)) { handIdx = i; break; }
  }
  if (handIdx < 0) throw new Error('card is not in player hand');
  var options = captureOptions(state, player, card);
  var chosen = null;
  if (options.length === 0) {
    chosen = null;
  } else if (option === undefined || option === null) {
    if (options.length === 1) chosen = options[0];
    else throw new Error('multiple capture options: choose one');
  } else {
    chosen = findOption(options, option);
    if (!chosen) throw new Error('invalid capture option');
  }

  var next = cloneState(state);
  var played = next.hands[player].splice(handIdx, 1)[0];
  var result = { played: played, type: chosen ? chosen.type : 'none', captured: [], isBasra: false };

  if (chosen) {
    var capIds = {};
    chosen.cards.forEach(function (c) { capIds[cardId(c)] = true; });
    next.table = next.table.filter(function (tc) { return !capIds[cardId(tc)]; });
    next.captured[player].push(played);
    chosen.cards.forEach(function (c) { next.captured[player].push(c); });
    result.captured = chosen.cards.slice();
    result.isBasra = !!chosen.isBasra;
    if (chosen.isBasra) {
      next.basra[player] += 1;
      next.matchScores[player] += 10;
    }
    next.lastCapturer = player;
  } else {
    next.table.push(played);
  }
  next.lastPlayer = player;

  if (next.hands[0].length === 0 && next.hands[1].length === 0) {
    if (next.deck.length > 0) {
      dealHands(next);
    } else {
      endRound(next);
    }
  }
  if (next.phase === 'playing') next.turn = 1 - player;
  return { state: next, result: result, options: options };
}

/* ------------------------------------------------------------------ */
/* CPU opponent: greedy, always legal                                  */
/* ------------------------------------------------------------------ */

/* Score for discarding (no capture possible). Prefer to leave a card that is
 * hard for the opponent to take next: face cards first (only the same face
 * rank captures them), then high number cards (harder to match exactly or
 * reach by a sum), low cards last. */
function discardScore(card) {
  if (card.rank === 'Q' || card.rank === 'K') return 60;
  if (card.rank === 'J') return 50; // only when the table is empty; J captures otherwise
  var v = cardValue(card);
  return v == null ? 0 : v; // 10 best, A worst
}

function cpuChoosePlay(state, player) {
  var plays = legalPlays(state, player);
  var best = null;
  var bestScore = -Infinity;
  plays.forEach(function (play) {
    if (play.options.length === 0) {
      var s = discardScore(play.card);
      if (s > bestScore) { bestScore = s; best = { card: play.card, option: null }; }
    } else {
      play.options.forEach(function (opt, idx) {
        var score = 0;
        if (opt.isBasra) score += 1000; // Basra first, always
        score += opt.cards.length * 10; // then the capture taking the most cards
        if (opt.cards.some(isSevenOfDiamonds)) score += 5; // grab the 7 of diamonds
        if (opt.type === 'jack') score += 2;
        if (score > bestScore) { bestScore = score; best = { card: play.card, option: idx }; }
      });
    }
  });
  if (!best) throw new Error('cpu has no legal play');
  return best;
}

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

var CSS = [
  '.bs-wrap{direction:rtl;text-align:right;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;max-width:360px;margin:0;margin-inline-start:auto;padding:12px;color:#12312c}',
'.bs-wrap *{box-sizing:border-box}',
  '.bs-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
  '.bs-title{font-size:22px;font-weight:800;color:#0e7a6b;margin:0}',
  '.bs-sub{font-size:12px;color:#5b7a74}',
  '.bs-modes{display:flex;gap:6px;margin:8px 0}',
  '.bs-mode-btn{flex:1;min-height:44px;border:2px solid #0e7a6b;background:#fff;color:#0e7a6b;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;padding:6px}',
  '.bs-mode-btn.bs-on{background:#0e7a6b;color:#fff}',
  '.bs-score{display:flex;gap:8px;margin:8px 0}',
  '.bs-pbox{flex:1;background:#e6f4f0;border:1px solid #bfe0d8;border-radius:14px;padding:8px;text-align:center}',
  '.bs-pbox.bs-turn{outline:3px solid #0e7a6b}',
  '.bs-pname{font-weight:800;font-size:14px}',
  '.bs-pscore{font-size:22px;font-weight:800;color:#0e7a6b}',
  '.bs-pmeta{font-size:12px;color:#4c6a63}',
  '.bs-status{background:#fff;border:1px solid #cfe6df;border-radius:12px;padding:8px 10px;font-size:14px;min-height:20px;margin:8px 0}',
  '.bs-banner{background:#0e7a6b;color:#fff;border-radius:12px;padding:10px;text-align:center;font-size:18px;font-weight:800;margin:8px 0}',
  '.bs-label{font-size:13px;font-weight:700;color:#0e7a6b;margin:10px 0 6px}',
  '.bs-table{background:#0b5f52;border-radius:14px;padding:10px;min-height:96px;display:flex;flex-wrap:wrap;gap:6px;align-content:flex-start}',
  '.bs-table-empty{color:#cfe6df;font-size:14px;width:100%;text-align:center;padding:28px 0}',
  '.bs-hand{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;background:#eef7f4;border:1px dashed #9ccfc4;border-radius:14px;padding:10px;min-height:96px}',
  '.bs-card{width:54px;height:78px;min-width:54px;min-height:78px;background:#fff;border:1px solid #c9d8d3;border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:5px 2px;font-size:18px;font-weight:800;color:#1c2b28;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,.15);touch-action:manipulation}',
  '.bs-card.bs-red{color:#c0392b}',
  '.bs-card .bs-rank{font-size:17px;line-height:1}',
  '.bs-card .bs-suit{font-size:24px;line-height:1}',
  '.bs-card.bs-sel{outline:3px solid #0e7a6b;transform:translateY(-6px)}',
  '.bs-card.bs-pick{outline:3px solid #e67e22;background:#fff7e8}',
  '.bs-card.bs-static{cursor:default}',
  '.bs-cardback{width:54px;height:78px;border-radius:10px;background:repeating-linear-gradient(45deg,#0e7a6b,#0e7a6b 8px,#0b5f52 8px,#0b5f52 16px);border:2px solid #fff;box-shadow:0 2px 4px rgba(0,0,0,.2);display:inline-block}',
  '.bs-mini{display:inline-block;background:#fff;border:1px solid #c9d8d3;border-radius:6px;padding:1px 6px;font-weight:800;margin:0 2px}',
  '.bs-mini.bs-red{color:#c0392b}',
  '.bs-opts{background:#fff8e6;border:1px solid #f0c36d;border-radius:14px;padding:10px;margin:10px 0}',
  '.bs-opt{display:block;width:100%;min-height:44px;text-align:right;background:#fff;border:2px solid #d8c08a;border-radius:10px;padding:8px;margin:6px 0;font-size:14px;cursor:pointer}',
  '.bs-opt.bs-on{border-color:#0e7a6b;background:#e6f4f0}',
  '.bs-btn{min-height:44px;border-radius:12px;border:1px solid #0e7a6b;background:#fff;color:#0e7a6b;font-size:14px;font-weight:700;padding:8px 14px;cursor:pointer}',
  '.bs-btn.bs-primary{background:#0e7a6b;color:#fff}',
  '.bs-btn.bs-big{width:100%;font-size:16px;margin:6px 0}',
  '.bs-row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}',
  '.bs-row .bs-btn{flex:1}',
  '.bs-rules{background:#fff;border:1px solid #cfe6df;border-radius:14px;padding:12px;font-size:14px;line-height:1.9;margin:10px 0}',
  '.bs-rules h3{margin:0 0 6px;color:#0e7a6b;font-size:16px}',
  '.bs-end{background:#e6f4f0;border:2px solid #0e7a6b;border-radius:14px;padding:14px;margin:10px 0;text-align:center}',
  '.bs-end h2{margin:0 0 8px;color:#0e7a6b;font-size:20px}',
  '.bs-end p{margin:4px 0;font-size:14px}',
  '.bs-reveal{width:100%;min-height:88px;border-radius:14px;border:2px dashed #0e7a6b;background:#eef7f4;color:#0e7a6b;font-size:17px;font-weight:800;cursor:pointer}',
  '@media (max-width:380px){.bs-card,.bs-cardback{width:48px;height:70px;min-width:48px;min-height:70px}.bs-card .bs-suit{font-size:20px}.bs-hand{gap:6px;padding:8px}.bs-table{gap:4px;padding:8px}}'
].join('\n');

var RULES_HTML = '<h3>ازاي تلعب البصرة؟</h3>'
  + '<p>• تتوزع <b>4 ورقات</b> لكل لاعب و<b>4 ورقات</b> مكشوفة على الطاولة. لما الورق يخلص من إيديكم تتوزع 4 تاني لحد ما الكوتشينة تخلص.</p>'
  + '<p>• في دورك العب ورقة واحدة: لو فيه ورق على الطاولة <b>زي ورقتك</b> تاخد <b>كل الورق اللي زيها</b>، أو <b>مجموعة ورق أرقام مجموعها يساوي ورقتك</b> تاخدهم كلهم.</p>'
  + '<p>• الصور (<b>J Q K</b>) لا تدخل في المجاميع أبداً، كل صورة تاخد بس اللي زيها.</p>'
  + '<p>• الولد (<b>J</b>) بياخد <b>كل ورق الطاولة</b>، بس دي مش بصرة.</p>'
  + '<p>• <b>البصرة:</b> لو خدت كل ورق الطاولة بورقة مطابقة واحدة تاخد <b>+10 نقاط</b>.</p>'
  + '<p>• آخر الجولة: اللي لمّ ورق أكتر ياخد <b>+30</b>، واللي معاه الـ <b>7♦</b> ياخد <b>+10</b>، وورق الطاولة اللي فاضل يروح لصاحب آخر لمّة.</p>'
  + '<p>• أول لاعب يوصل <b>100 نقطة</b> يكسب المباراة.</p>';

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function miniCardHtml(card) {
  var red = RED_SUITS[card.suit] ? ' bs-red' : '';
  return '<span class="bs-mini' + red + '">' + escHtml(card.rank) + escHtml(card.suit) + '</span>';
}

function tableCardHtml(card, extraClass) {
  var red = RED_SUITS[card.suit] ? ' bs-red' : '';
  return '<div class="bs-card bs-static' + red + (extraClass || '') + '" data-card="' + escHtml(cardId(card)) + '">'
    + '<span class="bs-rank">' + escHtml(card.rank) + '</span>'
    + '<span class="bs-suit">' + escHtml(card.suit) + '</span>'
    + '<span class="bs-rank">' + escHtml(card.rank) + '</span></div>';
}

function handCardHtml(card, selected) {
  var red = RED_SUITS[card.suit] ? ' bs-red' : '';
  return '<button type="button" class="bs-card' + red + (selected ? ' bs-sel' : '') + '" data-act="card" data-id="' + escHtml(cardId(card)) + '">'
    + '<span class="bs-rank">' + escHtml(card.rank) + '</span>'
    + '<span class="bs-suit">' + escHtml(card.suit) + '</span>'
    + '<span class="bs-rank">' + escHtml(card.rank) + '</span></button>';
}

/* UI state lives in this module-level slot so mount() is re-entrant and
 * unmount() can clean everything up. Only one Basra instance mounts at a time. */
var mounted = null;

function playerName(ui, p) {
  if (ui.state.mode === 'cpu') return p === 0 ? 'أنت' : 'الكمبيوتر';
  return p === 0 ? 'اللاعب 1' : 'اللاعب 2';
}

function statusText(ui) {
  var st = ui.state;
  if (st.phase === 'matchEnd') {
    if (st.winner === -1) return 'تعادل! المباراة خلصت بالتعادل.';
    return '🏆 ' + playerName(ui, st.winner) + ' كسب المباراة!';
  }
  if (st.phase === 'roundEnd') return 'الجولة ' + st.round + ' خلصت — شوف النتيجة تحت.';
  if (st.mode === 'cpu') return st.turn === 0 ? 'دورك — العب ورقة من إيدك.' : 'دور الكمبيوتر… استنى شوية.';
  return 'دور ' + playerName(ui, st.turn) + ' — العب ورقة من إيدك.';
}

function render(ui) {
  var st = ui.state;
  var html = '<style>' + CSS + '</style>';
  html += '<div class="bs-wrap">';
  html += '<div class="bs-head"><div><h1 class="bs-title">بصرة</h1>'
    + '<div class="bs-sub">الجولة ' + st.round + ' • أول من يوصل 100 نقطة يكسب المباراة</div></div>'
    + '<button type="button" class="bs-btn" data-act="exit">رجوع</button></div>';

  html += '<div class="bs-modes">'
    + '<button type="button" class="bs-mode-btn' + (st.mode === 'cpu' ? ' bs-on' : '') + '" data-act="mode" data-mode="cpu">ضد الكمبيوتر</button>'
    + '<button type="button" class="bs-mode-btn' + (st.mode === '2p' ? ' bs-on' : '') + '" data-act="mode" data-mode="2p">لاعبين على نفس الموبايل</button>'
    + '</div>';

  var p;
  html += '<div class="bs-score">';
  for (p = 0; p < 2; p++) {
    html += '<div class="bs-pbox' + (st.phase === 'playing' && st.turn === p ? ' bs-turn' : '') + '">'
      + '<div class="bs-pname">' + playerName(ui, p) + '</div>'
      + '<div class="bs-pscore">' + st.matchScores[p] + '</div>'
      + '<div class="bs-pmeta">بصرة: ' + st.basra[p] + ' • ورق ملموم: ' + st.captured[p].length + '</div>'
      + '</div>';
  }
  html += '</div>';

  if (ui.banner) html += '<div class="bs-banner">' + escHtml(ui.banner) + '</div>';
  html += '<div class="bs-status">' + escHtml(statusText(ui)) + '</div>';

  // Opponent's hand: count only, never the cards.
  var opp = st.mode === 'cpu' ? 1 : 1 - st.turn;
  html += '<div class="bs-label">ورق ' + playerName(ui, opp) + ': ' + st.hands[opp].length + ' ورقة</div>';
  html += '<div>';
  var i;
  for (i = 0; i < st.hands[opp].length; i++) html += '<span class="bs-cardback"></span> ';
  html += '</div>';

  // Table
  var pickedIds = {};
  if (ui.pending && ui.pending.chosenIdx != null) {
    ui.pending.options[ui.pending.chosenIdx].cards.forEach(function (c) { pickedIds[cardId(c)] = true; });
  }
  html += '<div class="bs-label">الطاولة (' + st.table.length + ' ورقة)</div>';
  html += '<div class="bs-table">';
  if (st.table.length === 0) {
    html += '<div class="bs-table-empty">الطاولة فاضية</div>';
  } else {
    for (i = 0; i < st.table.length; i++) {
      html += tableCardHtml(st.table[i], pickedIds[cardId(st.table[i])] ? ' bs-pick' : '');
    }
  }
  html += '</div>';

  // Capture-choice panel
  if (ui.pending) {
    html += '<div class="bs-opts"><b>ورقتك ' + miniCardHtml(ui.pending.card) + ' ممكن تاخد أكتر من حاجة — اختار:</b>';
    ui.pending.options.forEach(function (opt, idx) {
      var label = opt.type === 'jack' ? 'الولد ياخد كل الطاولة'
        : opt.type === 'single' ? (opt.cards.length === 1 ? 'خد ورقة واحدة: ' : 'خد كل الورق اللي زي ورقتك: ')
        : 'خد المجموعة دي: ';
      var cardsHtml = opt.cards.map(miniCardHtml).join(' + ');
      html += '<button type="button" class="bs-opt' + (ui.pending.chosenIdx === idx ? ' bs-on' : '') + '" data-act="opt" data-idx="' + idx + '">'
        + label + cardsHtml + (opt.isBasra ? ' — دي بصرة! +10' : '') + '</button>';
    });
    if (ui.pending.chosenIdx != null) {
      html += '<button type="button" class="bs-btn bs-primary bs-big" data-act="confirm">خد دول ✓</button>';
    }
    html += '<button type="button" class="bs-btn bs-big" data-act="cancel">إلغاء</button></div>';
  }

  // Current player's hand (2p: hidden behind a reveal tap)
  var me = st.turn;
  html += '<div class="bs-label">إيد ' + playerName(ui, me) + ' (' + st.hands[me].length + ' ورقة)</div>';
  if (st.mode === '2p' && !ui.revealed && st.phase === 'playing') {
    html += '<button type="button" class="bs-reveal" data-act="reveal">دور ' + playerName(ui, me) + ' — دوس عشان تشوف ورقك 👀</button>';
  } else {
    html += '<div class="bs-hand">';
    if (st.hands[me].length === 0) {
      html += '<span style="color:#5b7a74">مفيش ورق</span>';
    } else {
      var canPlay = st.phase === 'playing' && (st.mode === '2p' || me === 0);
      for (i = 0; i < st.hands[me].length; i++) {
        var c = st.hands[me][i];
        if (canPlay) html += handCardHtml(c, ui.pending && cardId(ui.pending.card) === cardId(c));
        else html += tableCardHtml(c, '');
      }
    }
    html += '</div>';
  }

  // Round / match end panels
  if (st.phase === 'roundEnd' && st.tally) {
    var t = st.tally;
    html += '<div class="bs-end"><h2>نتيجة الجولة ' + st.round + '</h2>'
      + '<p>ورق ملموم: ' + playerName(ui, 0) + ' ' + t.cards[0] + ' — ' + playerName(ui, 1) + ' ' + t.cards[1] + '</p>'
      + (t.mostWinner != null ? '<p>أكتر ورق (+30): ' + playerName(ui, t.mostWinner) + '</p>' : '<p>تساوي في الورق الملموم — محدش خد الـ +30</p>')
      + (t.sevenWinner != null ? '<p>الـ 7♦ (+10): ' + playerName(ui, t.sevenWinner) + '</p>' : '')
      + '<p>النتيجة: ' + playerName(ui, 0) + ' ' + st.matchScores[0] + ' — ' + playerName(ui, 1) + ' ' + st.matchScores[1] + '</p>'
      + '<button type="button" class="bs-btn bs-primary bs-big" data-act="next-round">الجولة الجاية</button></div>';
  }
  if (st.phase === 'matchEnd') {
    html += '<div class="bs-end"><h2>' + (st.winner === -1 ? 'تعادل!' : '🏆 ' + playerName(ui, st.winner) + ' كسب المباراة!') + '</h2>'
      + '<p>النتيجة النهائية: ' + playerName(ui, 0) + ' ' + st.matchScores[0] + ' — ' + playerName(ui, 1) + ' ' + st.matchScores[1] + '</p>'
      + '<button type="button" class="bs-btn bs-primary bs-big" data-act="rematch">العب تاني</button></div>';
  }

  html += '<div class="bs-row">'
    + '<button type="button" class="bs-btn" data-act="new">لعبة جديدة</button>'
    + '<button type="button" class="bs-btn" data-act="rules">ازاي تلعب؟</button>'
    + '<button type="button" class="bs-btn" data-act="exit">رجوع</button>'
    + '</div>';
  if (ui.showRules) html += '<div class="bs-rules">' + RULES_HTML + '</div>';
  html += '</div>';

  ui.el.innerHTML = html;
}

function scheduleCpu(ui) {
  if (ui.cpuTimer) { clearTimeout(ui.cpuTimer); ui.cpuTimer = null; }
  var st = ui.state;
  if (st.mode !== 'cpu' || st.phase !== 'playing' || st.turn !== 1) return;
  ui.cpuTimer = setTimeout(function () {
    ui.cpuTimer = null;
    if (!mounted || mounted !== ui) return;
    if (ui.state.phase !== 'playing' || ui.state.turn !== 1) return;
    var mv = cpuChoosePlay(ui.state, 1);
    doApply(ui, mv.card, mv.option);
  }, 750);
}

function doApply(ui, card, optionIdx) {
  var out;
  try {
    out = applyPlay(ui.state, ui.state.turn, card, optionIdx);
  } catch (e) {
    ui.banner = 'مش ممكن: ' + e.message;
    render(ui);
    return;
  }
  ui.state = out.state;
  ui.pending = null;
  ui.revealed = false;
  if (out.result.isBasra) {
    ui.banner = 'بصرة! +10 نقاط 🎉';
  } else if (out.result.captured.length > 0) {
    ui.banner = 'لمّة حلوة! خدت ' + out.result.captured.length + ' ورقة من الطاولة.';
  } else {
    ui.banner = '';
  }
  render(ui);
  scheduleCpu(ui);
}

function onClick(ui, ev) {
  var target = ev.target;
  if (!target || typeof target.closest !== 'function') return;
  var btn = target.closest('[data-act]');
  if (!btn || !ui.el.contains(btn)) return;
  var act = btn.getAttribute('data-act');
  var st = ui.state;

  if (act === 'exit') {
    if (ui.opts && typeof ui.opts.onExit === 'function') ui.opts.onExit();
    return;
  }
  if (act === 'rules') { ui.showRules = !ui.showRules; render(ui); return; }
  if (act === 'new' || act === 'rematch') {
    ui.state = createGame({ mode: st.mode });
    ui.pending = null; ui.revealed = false; ui.banner = ''; ui.showRules = false;
    render(ui);
    return;
  }
  if (act === 'next-round') {
    ui.state = createGame({ mode: st.mode, matchScores: st.matchScores, round: st.round + 1 });
    ui.pending = null; ui.revealed = false; ui.banner = '';
    render(ui);
    return;
  }
  if (act === 'mode') {
    var mode = btn.getAttribute('data-mode') === '2p' ? '2p' : 'cpu';
    if (mode !== st.mode) {
      ui.state = createGame({ mode: mode });
      ui.pending = null; ui.revealed = false; ui.banner = '';
      render(ui);
    }
    return;
  }
  if (act === 'reveal') { ui.revealed = true; render(ui); return; }
  if (act === 'cancel') { ui.pending = null; render(ui); return; }
  if (act === 'opt') {
    if (!ui.pending) return;
    ui.pending.chosenIdx = parseInt(btn.getAttribute('data-idx'), 10);
    render(ui);
    return;
  }
  if (act === 'confirm') {
    if (!ui.pending || ui.pending.chosenIdx == null) return;
    doApply(ui, ui.pending.card, ui.pending.chosenIdx);
    return;
  }
  if (act === 'card') {
    if (st.phase !== 'playing') return;
    if (st.mode === 'cpu' && st.turn !== 0) return;
    var id = btn.getAttribute('data-id');
    var card = null;
    var i;
    for (i = 0; i < st.hands[st.turn].length; i++) {
      if (cardId(st.hands[st.turn][i]) === id) { card = st.hands[st.turn][i]; break; }
    }
    if (!card) return;
    var options = captureOptions(st, st.turn, card);
    if (options.length <= 1) {
      doApply(ui, card, options.length === 1 ? 0 : null);
    } else {
      ui.pending = { card: card, options: options, chosenIdx: null };
      ui.banner = '';
      render(ui);
    }
    return;
  }
}

function mount(el, opts) {
  if (mounted) unmount();
  opts = opts || {};
  var ui = {
    el: el,
    opts: opts,
    state: createGame({ mode: opts.mode === '2p' ? '2p' : 'cpu' }),
    pending: null,
    revealed: false,
    showRules: false,
    banner: '',
    cpuTimer: null,
    handler: null
  };
  ui.handler = function (ev) { onClick(ui, ev); };
  el.addEventListener('click', ui.handler);
  mounted = ui;
  render(ui);
}

function unmount() {
  if (!mounted) return;
  var ui = mounted;
  mounted = null;
  if (ui.cpuTimer) { clearTimeout(ui.cpuTimer); ui.cpuTimer = null; }
  if (ui.el && ui.handler) {
    try { ui.el.removeEventListener('click', ui.handler); } catch (e) { /* already gone */ }
  }
  if (ui.el) ui.el.innerHTML = '';
}

var basraApi = {
  title: 'بصرة',
  desc: 'لعبة ورق مصرية: اجمع ورق الطاولة بالتساوي أو بالمجموع، والبصرة بـ 10 نقاط. العب ضد الكمبيوتر أو مع صاحبك على نفس الموبايل.',
  modes: ['cpu', '2p'],
  mount: mount,
  unmount: unmount
};

if (typeof window !== 'undefined') {
  window.CafeGames = window.CafeGames || {};
  window.CafeGames.basra = basraApi;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createGame: createGame,
    captureOptions: captureOptions,
    applyPlay: applyPlay,
    cpuChoosePlay: cpuChoosePlay,
    legalPlays: legalPlays,
    newDeck: newDeck,
    shuffleDeck: shuffleDeck,
    makeCard: makeCard,
    cardId: cardId,
    cardValue: cardValue,
    isFace: isFace,
    sumCombos: sumCombos,
    mulberry32: mulberry32,
    mount: mount,
    unmount: unmount,
    api: basraApi
  };
}
