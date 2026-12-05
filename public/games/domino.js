/* Domino — Egyptian double-6 domino for the Hashad Clinic cafe games.
 *
 * Self-contained: no external dependencies, no network calls, no
 * localStorage, no server calls, no patient data. All visible text Arabic.
 *
 * Pure game logic (no DOM) is defined first and exported for Node so a
 * scripted game can be played and tested without a browser. The UI part
 * only runs when document/window exist.
 */
(function () {
'use strict';

/* ============================ pure logic ============================ */

function makeTile(a, b) { return a <= b ? [a, b] : [b, a]; }
function pips(t) { return t[0] + t[1]; }
function isDouble(t) { return t[0] === t[1]; }
function sameTile(x, y) { return x[0] === y[0] && x[1] === y[1]; }

function buildDeck() {
  var d = [];
  for (var a = 0; a <= 6; a++) {
    for (var b = a; b <= 6; b++) d.push([a, b]);
  }
  return d;
}

/* Small seeded RNG (mulberry32) so tests are reproducible. */
function mulberry32(seed) {
  var s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    var t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(deck, rng) {
  var r = rng || Math.random;
  for (var i = deck.length - 1; i > 0; i--) {
    var j = Math.floor(r() * (i + 1));
    var tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}

function handPips(hand) {
  var s = 0;
  for (var i = 0; i < hand.length; i++) s += pips(hand[i]);
  return s;
}

/* Highest double in either hand starts; if nobody has a double, the
 * player with the highest-pip tile starts. Doubles always outrank
 * non-doubles (double 0-0 outranks 6-5). */
function starterTile(hands) {
  var best = null, bestOwner = -1, bestRank = -1;
  for (var p = 0; p < 2; p++) {
    for (var i = 0; i < hands[p].length; i++) {
      var t = hands[p][i];
      var rank = isDouble(t) ? 100 + t[0] : pips(t);
      if (rank > bestRank) { bestRank = rank; best = t; bestOwner = p; }
    }
  }
  return { tile: best, player: bestOwner };
}

function createGame(opts) {
  opts = opts || {};
  var rng = (typeof opts.seed === 'number') ? mulberry32(opts.seed) : Math.random;
  var deck = shuffle(buildDeck(), rng);
  var hands = [deck.slice(0, 7), deck.slice(7, 14)];
  var boneyard = deck.slice(14);
  var st = starterTile(hands);
  return {
    mode: opts.mode || 'cpu',
    hands: hands,
    boneyard: boneyard,
    board: [], /* entries {l, r}: l = value on the left side, r = right side */
    turn: st.player,
    firstMove: true,
    firstTile: st.tile,
    scores: [0, 0], /* match scores */
    round: 1,
    roundOver: false,
    roundWinner: null, /* 0 | 1 | 'draw' */
    roundReason: null, /* 'domino' | 'blocked' */
    roundPoints: 0,
    matchWinner: null, /* 0 | 1 */
    consecutivePasses: 0
  };
}

function openEnds(state) {
  if (!state.board.length) return null;
  return { left: state.board[0].l, right: state.board[state.board.length - 1].r };
}

/* Legal moves for `player` (only when it is their turn).
 * Each move: { tileIndex, end: 'left' | 'right' }.
 * On the very first move only the starter tile is legal. */
function legalMoves(state, player) {
  if (state.roundOver || state.matchWinner !== null) return [];
  if (player !== state.turn) return [];
  var hand = state.hands[player];
  var moves = [];
  var i, t;
  if (state.firstMove) {
    for (i = 0; i < hand.length; i++) {
      if (sameTile(hand[i], state.firstTile)) {
        moves.push({ tileIndex: i, end: 'right' });
        break;
      }
    }
    return moves;
  }
  var ends = openEnds(state);
  for (i = 0; i < hand.length; i++) {
    t = hand[i];
    var fitsLeft = (t[0] === ends.left || t[1] === ends.left);
    var fitsRight = (t[0] === ends.right || t[1] === ends.right);
    if (fitsLeft) moves.push({ tileIndex: i, end: 'left' });
    /* If both ends show the same number the two placements are identical. */
    if (fitsRight && ends.right !== ends.left) moves.push({ tileIndex: i, end: 'right' });
  }
  return moves;
}

function canPlay(state, player) { return legalMoves(state, player).length > 0; }

function endRound(state, winner, reason, points) {
  state.roundOver = true;
  state.roundWinner = winner;
  state.roundReason = reason;
  state.roundPoints = points;
  if (winner === 0 || winner === 1) {
    state.scores[winner] += points;
    if (state.scores[winner] >= 100) state.matchWinner = winner;
  }
}

/* Actions:
 *   { type: 'play', player, tileIndex, end }
 *   { type: 'draw', player }  — only when no legal move and boneyard non-empty
 *   { type: 'pass', player }  — only when no legal move and boneyard empty
 * Mutates and returns the state. Throws on any illegal action. */
function applyMove(state, action) {
  if (state.roundOver) throw new Error('round is over');
  var player = action.player;
  if (player !== state.turn) throw new Error('not player ' + player + ' turn');

  if (action.type === 'play') {
    var moves = legalMoves(state, player);
    var ok = false;
    for (var m = 0; m < moves.length; m++) {
      if (moves[m].tileIndex === action.tileIndex && moves[m].end === action.end) { ok = true; break; }
    }
    if (!ok) throw new Error('illegal move');
    var tile = state.hands[player][action.tileIndex];
    state.hands[player].splice(action.tileIndex, 1);
    if (state.firstMove) {
      state.board.push({ l: tile[0], r: tile[1] });
      state.firstMove = false;
    } else {
      var ends = openEnds(state);
      if (action.end === 'right') {
        if (tile[0] === ends.right) state.board.push({ l: tile[0], r: tile[1] });
        else state.board.push({ l: tile[1], r: tile[0] });
      } else {
        if (tile[0] === ends.left) state.board.unshift({ l: tile[1], r: tile[0] });
        else state.board.unshift({ l: tile[0], r: tile[1] });
      }
    }
    state.consecutivePasses = 0;
    if (state.hands[player].length === 0) {
      endRound(state, player, 'domino', handPips(state.hands[1 - player]));
      return state;
    }
    state.turn = 1 - player;
    return state;
  }

  if (action.type === 'draw') {
    if (canPlay(state, player)) throw new Error('cannot draw while a move exists');
    if (!state.boneyard.length) throw new Error('boneyard is empty');
    state.hands[player].push(state.boneyard.pop());
    state.consecutivePasses = 0;
    return state; /* same player keeps the turn after drawing */
  }

  if (action.type === 'pass') {
    if (canPlay(state, player)) throw new Error('cannot pass while a move exists');
    if (state.boneyard.length) throw new Error('cannot pass while boneyard is not empty');
    state.consecutivePasses += 1;
    if (state.consecutivePasses >= 2) {
      var p0 = handPips(state.hands[0]);
      var p1 = handPips(state.hands[1]);
      if (p0 === p1) endRound(state, 'draw', 'blocked', 0);
      else if (p0 < p1) endRound(state, 0, 'blocked', p1 - p0);
      else endRound(state, 1, 'blocked', p0 - p1);
      return state;
    }
    state.turn = 1 - player;
    return state;
  }

  throw new Error('unknown action type: ' + action.type);
}

/* Greedy CPU: play the highest-pip tile, preferring doubles on ties;
 * draw one tile at a time until a playable tile appears, then play it;
 * pass only when the boneyard is empty. Never returns an illegal move. */
function cpuAction(state) {
  var player = state.turn;
  var moves = legalMoves(state, player);
  if (moves.length) {
    var best = moves[0];
    var bestScore = -1;
    for (var i = 0; i < moves.length; i++) {
      var t = state.hands[player][moves[i].tileIndex];
      var score = pips(t) * 10 + (isDouble(t) ? 5 : 0);
      if (score > bestScore) { bestScore = score; best = moves[i]; }
    }
    return { type: 'play', player: player, tileIndex: best.tileIndex, end: best.end };
  }
  if (state.boneyard.length) return { type: 'draw', player: player };
  return { type: 'pass', player: player };
}

function nextRound(state) {
  var deck = shuffle(buildDeck(), Math.random);
  state.hands = [deck.slice(0, 7), deck.slice(7, 14)];
  state.boneyard = deck.slice(14);
  state.board = [];
  var st = starterTile(state.hands);
  state.turn = st.player;
  state.firstMove = true;
  state.firstTile = st.tile;
  state.round += 1;
  state.roundOver = false;
  state.roundWinner = null;
  state.roundReason = null;
  state.roundPoints = 0;
  state.consecutivePasses = 0;
  return state;
}

function newMatch(state) {
  state.scores = [0, 0];
  state.round = 0;
  state.matchWinner = null;
  return nextRound(state);
}

/* ============================ UI (browser only) ============================ */

var CSS = [
'.dm-wrap{direction:rtl;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;max-width:360px;margin:0;margin-inline-start:auto;padding:12px;color:#12312c;box-sizing:border-box}',
'.dm-wrap *{box-sizing:border-box}',
'.dm-card{background:#fff;border:1px solid #d9e8e4;border-radius:14px;padding:12px;margin-bottom:10px;box-shadow:0 1px 3px rgba(14,122,107,.08)}',
'.dm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
'.dm-title{margin:0;font-size:22px;color:#0e7a6b}',
'.dm-modes{display:flex;gap:6px}',
'.dm-mode{border:2px solid #0e7a6b;background:#fff;color:#0e7a6b;border-radius:14px;padding:8px 12px;min-height:44px;font-size:14px;cursor:pointer}',
'.dm-mode.dm-on{background:#0e7a6b;color:#fff;font-weight:700}',
'.dm-scores{display:flex;justify-content:space-between;gap:8px;font-size:15px;font-weight:700;flex-wrap:wrap}',
'.dm-scores .dm-turn{color:#0e7a6b;text-decoration:underline}',
'.dm-status{font-size:15px;line-height:1.6;height:48px;overflow:hidden;display:flex;align-items:center}',
'.dm-flash{color:#b3261e;font-weight:700}',
'.dm-board{direction:ltr;height:86px;overflow-x:auto;overflow-y:hidden;display:flex;flex-wrap:nowrap;gap:6px;align-items:center;justify-content:flex-start;background:#eef7f4;border-radius:14px;padding:10px;scrollbar-width:thin}',
'.dm-board-empty{color:#5a7a74;font-size:14px;margin:auto}',
'.dm-scrollhint{font-size:12px;color:#5a7a74;text-align:center;padding-top:4px}',
'.dm-btile{display:inline-flex;flex-direction:row;background:#fff;border:2px solid #0e7a6b;border-radius:8px;overflow:hidden;flex:0 0 auto}',
'.dm-half{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);width:26px;height:26px;padding:3px}',
'.dm-tile .dm-half{width:46px;height:46px;padding:5px}',
'.dm-dot{display:block}',
'.dm-dot.dm-on::after{content:"";display:block;width:72%;height:72%;margin:14%;background:#12312c;border-radius:50%}',
'.dm-mid-v{width:2px;background:#0e7a6b}',
'.dm-mid{height:2px;background:#0e7a6b;width:100%}',
'.dm-hand{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;height:216px;overflow-y:auto}',
'.dm-tile{display:flex;flex-direction:column;background:#fff;border:2px solid #9dbdb6;border-radius:10px;padding:2px;cursor:pointer;min-width:52px;min-height:104px;align-items:center;justify-content:center}',
'.dm-tile.dm-playable{border-color:#0e7a6b;box-shadow:0 0 0 2px rgba(14,122,107,.25)}',
'.dm-tile.dm-selected{border-color:#e8a100;box-shadow:0 0 0 3px rgba(232,161,0,.4)}',
'.dm-tile:active{transform:scale(.96)}',
'.dm-slot{height:54px;margin-top:10px;display:flex;gap:8px;flex-wrap:wrap}',
'.dm-slot .dm-btn{flex:1}',
'.dm-cover{text-align:center;padding:24px 12px;min-height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center}',
'.dm-cover p{font-size:16px;margin:0 0 12px;line-height:1.6}',
'.dm-btn{background:#0e7a6b;color:#fff;border:none;border-radius:14px;padding:10px 16px;min-height:44px;font-size:15px;cursor:pointer}',
'.dm-btn.dm-ghost{background:#fff;color:#0e7a6b;border:2px solid #0e7a6b}',
'.dm-btn:disabled{opacity:.45;cursor:default}',
'.dm-actions{display:flex;gap:8px;flex-wrap:wrap}',
'.dm-actions .dm-btn{flex:1}',
'.dm-ends{display:flex;justify-content:space-between;font-size:14px;color:#5a7a74;gap:8px;flex-wrap:wrap}',
'.dm-rules{font-size:14px;line-height:1.8}',
'.dm-rules h3{margin:0 0 6px;color:#0e7a6b;font-size:16px}',
'.dm-rules ul{margin:0;padding-right:18px}',
'.dm-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}',
'.dm-overlay-card{background:#fff;border-radius:14px;padding:24px 18px;max-width:420px;width:100%;text-align:center}',
'.dm-overlay-card h2{color:#0e7a6b;margin:0 0 8px}',
'.dm-overlay-card p{font-size:15px;line-height:1.7}',
'.dm-overlay-card .dm-btn{margin-top:12px;width:100%}',
'@media (max-width:380px){.dm-tile{min-width:44px;min-height:88px}.dm-tile .dm-half{width:38px;height:38px}.dm-half{width:22px;height:22px}.dm-board{padding:8px;gap:4px;height:74px}.dm-hand{gap:6px;height:184px}.dm-card{padding:10px}}'
].join('\n');

var RULES_HTML =
  '<h3>ازاي تلعب؟</h3><ul>' +
  '<li>كل لاعب بياخد ٧ قطع من ٢٨ قطعة (من ٠-٠ لحد ٦-٦)، والـ ١٤ قطعة الباقيين في البنك.</li>' +
  '<li>اللي معاه أعلى دوبل (زي ٦-٦) بيبدأ بيه، ولو مفيش دوبل عند حد، اللي معاه أعلى قطعة (أكتر نقط) بيبدأ.</li>' +
  '<li>العب قطعة على أي طرف مفتوح لو رقم من أرقامها بيساوي رقم الطرف.</li>' +
  '<li>مفيش قاعدة «السبينر» — أي قطعة تتلعب على أي طرف عادي.</li>' +
  '<li>لو ممعكش قطعة تنفع، اسحب من البنك قطعة قطعة لحد ما تلاقي قطعة تنفع؛ ولو البنك خلص ولسه مفيش قطعة تنفع، بتعدّي دورك.</li>' +
  '<li>الجولة بتخلص لما لاعب يخلّص ورقه، أو لما الاتنين يتعطلوا والبنك فاضي. الفايز بياخد نقط القطع اللي فاضلة في إيد خصمه، ولو الاتنين متعطلين الفايز هو اللي ورقه أقل وبياخد الفرق بس.</li>' +
  '<li>أول لاعب يوصل ١٠٠ نقطة يكسب الماتش.</li>' +
  '</ul>';

var current = null; /* the mounted instance, if any */

function playerName(inst, p) {
  if (inst.mode === 'cpu') return p === 0 ? 'أنت' : 'الكمبيوتر';
  return p === 0 ? 'اللاعب 1' : 'اللاعب 2';
}

function pipCells(n) {
  var map = { 0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  var cells = map[n] || [];
  var html = '';
  for (var i = 0; i < 9; i++) {
    html += '<span class="dm-dot' + (cells.indexOf(i) >= 0 ? ' dm-on' : '') + '"></span>';
  }
  return html;
}

function handTileHTML(t, idx, playable, selected) {
  return '<button type="button" class="dm-tile' +
    (playable ? ' dm-playable' : '') + (selected ? ' dm-selected' : '') +
    '" data-action="tile" data-idx="' + idx + '" aria-label="قطعة ' + t[0] + ' - ' + t[1] + '">' +
    '<span class="dm-half">' + pipCells(t[0]) + '</span>' +
    '<span class="dm-mid"></span>' +
    '<span class="dm-half">' + pipCells(t[1]) + '</span></button>';
}

function boardTileHTML(e) {
  return '<span class="dm-btile"><span class="dm-half">' + pipCells(e.l) + '</span>' +
    '<span class="dm-mid-v"></span><span class="dm-half">' + pipCells(e.r) + '</span></span>';
}

function statusText(inst) {
  var s = inst.state;
  if (s.matchWinner !== null) return 'انتهى الماتش — ' + playerName(inst, s.matchWinner) + ' كسب!';
  if (s.roundOver) {
    if (s.roundWinner === 'draw') return 'الجولة خلصت تعادل — مفيش نقط لحد.';
    var w = playerName(inst, s.roundWinner);
    var how = s.roundReason === 'domino' ? 'خلّص ورقه' : 'ورقه أقل بعد ما الاتنين اتعطلوا';
    return 'الجولة خلصت — ' + w + ' كسب ' + s.roundPoints + ' نقطة (' + how + ').';
  }
  var me = playerName(inst, s.turn);
  if (inst.mode === 'cpu' && s.turn === 1) return 'دور الكمبيوتر…';
  if (s.firstMove) {
    var st = s.firstTile;
    return 'دور ' + me + ' — ابدأ بالقطعة الافتتاحية (' + st[0] + '-' + st[1] + '، أعلى دوبل أو أعلى قطعة).';
  }
  if (canPlay(s, s.turn)) return 'دور ' + me + ' — اختار قطعة من إيدك (القطع اللي تنفع متحددة بالأخضر).';
  if (s.boneyard.length) return 'دور ' + me + ' — مفيش قطعة تنفع، اسحب من البنك.';
  return 'دور ' + me + ' — مفيش قطعة تنفع والبنك خلص، عدّي دورك.';
}

function render(inst) {
  if (!inst.wrap) return;
  var s = inst.state;
  var ends = openEnds(s);
  var moves = s.roundOver ? [] : legalMoves(s, s.turn);
  var playableIdx = {};
  for (var i = 0; i < moves.length; i++) playableIdx[moves[i].tileIndex] = true;

  var isHumanTurn = !s.roundOver && (inst.mode === '2p' || s.turn === 0);
  var revealed = inst.mode === 'cpu' || inst.revealed;

  /* board */
  var boardHtml = '';
  if (!s.board.length) {
    boardHtml = '<span class="dm-board-empty">لسه مفيش قطع على الطاولة — اللي معاه أعلى دوبل يبدأ.</span>';
  } else {
    for (var b = 0; b < s.board.length; b++) boardHtml += boardTileHTML(s.board[b]);
  }

  /* hand / cover */
  var handHtml = '';
  if (!revealed) {
    handHtml = '<div class="dm-cover"><p>دور ' + playerName(inst, s.turn) +
      ' — دوس عشان تشوف ورقك</p>' +
      '<button type="button" class="dm-btn" data-action="reveal">شوف ورقك</button></div>';
  } else {
    var tilesHtml = '';
    var hand = s.hands[s.turn];
    for (var h = 0; h < hand.length; h++) {
      tilesHtml += handTileHTML(hand[h], h, !!playableIdx[h] && isHumanTurn, inst.selected === h);
    }
    handHtml = '<div class="dm-hand">' + tilesHtml + '</div>';

    /* One fixed-height slot below the hand: either the end picker (the
     * selected tile fits both ends) or the draw / pass / hide buttons —
     * never both at once, and the slot is always rendered (empty when
     * neither applies) so the buttons below never move while playing. */
    var slotInner = '';
    if (inst.selected !== null && isHumanTurn) {
      var selMoves = [];
      for (var m = 0; m < moves.length; m++) {
        if (moves[m].tileIndex === inst.selected) selMoves.push(moves[m]);
      }
      if (selMoves.length > 1) {
        slotInner =
          '<button type="button" class="dm-btn" data-action="play-end" data-end="left">العب على الطرف الأيسر (' + ends.left + ')</button>' +
          '<button type="button" class="dm-btn" data-action="play-end" data-end="right">العب على الطرف الأيمن (' + ends.right + ')</button>';
      }
    }
    if (!slotInner) {
      if (isHumanTurn && !moves.length && !s.roundOver) {
        if (s.boneyard.length) {
          slotInner += '<button type="button" class="dm-btn" data-action="draw">اسحب قطعة من البنك</button>';
        } else {
          slotInner += '<button type="button" class="dm-btn" data-action="pass">مفيش قطعة تنفع — عدّي دورك</button>';
        }
      }
      if (inst.mode === '2p') {
        slotInner += '<button type="button" class="dm-btn dm-ghost" data-action="hide">إخفاء الورق</button>';
      }
    }
    handHtml += '<div class="dm-slot">' + slotInner + '</div>';
  }

  var oppCount = inst.mode === 'cpu'
    ? 'قطع الكمبيوتر: ' + s.hands[1].length
    : 'قطع اللاعب 2: ' + s.hands[1].length;
  var myCount = inst.mode === 'cpu'
    ? 'قطعك: ' + s.hands[0].length
    : 'قطع اللاعب 1: ' + s.hands[0].length;

  var html =
    '<div class="dm-head dm-card">' +
      '<h2 class="dm-title">دومينو</h2>' +
      '<div class="dm-modes">' +
        '<button type="button" class="dm-mode' + (inst.mode === 'cpu' ? ' dm-on' : '') + '" data-action="mode" data-mode="cpu">ضد الكمبيوتر</button>' +
        '<button type="button" class="dm-mode' + (inst.mode === '2p' ? ' dm-on' : '') + '" data-action="mode" data-mode="2p">لاعبين على نفس الموبايل</button>' +
      '</div>' +
    '</div>' +
    '<div class="dm-card dm-scores">' +
      '<span class="' + (s.turn === 0 && !s.roundOver ? 'dm-turn' : '') + '">' + (inst.mode === 'cpu' ? 'أنت' : 'اللاعب 1') + ': ' + s.scores[0] + '</span>' +
      '<span>الجولة ' + s.round + ' — الهدف ١٠٠</span>' +
      '<span class="' + (s.turn === 1 && !s.roundOver ? 'dm-turn' : '') + '">' + (inst.mode === 'cpu' ? 'الكمبيوتر' : 'اللاعب 2') + ': ' + s.scores[1] + '</span>' +
    '</div>' +
    '<div class="dm-card"><div class="dm-status' + (inst.flash ? ' dm-flash' : '') + '">' + (inst.flash || statusText(inst)) + '</div></div>' +
    '<div class="dm-card"><div class="dm-board">' + boardHtml + '</div>' +
      '<div class="dm-scrollhint">↔ اسحب يمين وشمال عشان تشوف باقي القطع</div>' +
      '<div class="dm-ends" style="margin-top:8px"><span>' +
        (ends ? ('الطرف الأيسر: ' + ends.left + ' &nbsp;•&nbsp; الطرف الأيمن: ' + ends.right) : 'الطاولة فاضية') +
      '</span><span>قطع البنك: ' + s.boneyard.length + '</span></div>' +
    '</div>' +
    '<div class="dm-card">' +
      '<div class="dm-ends" style="margin-bottom:8px"><span>' + myCount + '</span><span>' + oppCount + '</span></div>' +
      handHtml +
    '</div>' +
    '<div class="dm-actions">' +
      '<button type="button" class="dm-btn" data-action="new">لعبة جديدة</button>' +
      '<button type="button" class="dm-btn dm-ghost" data-action="rules">ازاي تلعب؟</button>' +
      (inst.opts.onExit ? '<button type="button" class="dm-btn dm-ghost" data-action="exit">رجوع</button>' : '') +
    '</div>' +
    (inst.rulesOpen ? '<div class="dm-card dm-rules" style="margin-top:10px">' + RULES_HTML + '</div>' : '');

  /* overlays: match win, or round over */
  if (s.matchWinner !== null) {
    html += '<div class="dm-overlay"><div class="dm-overlay-card">' +
      '<h2>مبروك يا ' + playerName(inst, s.matchWinner) + '!</h2>' +
      '<p>كسبت الماتش ' + s.scores[s.matchWinner] + ' — ' + s.scores[1 - s.matchWinner] + '.</p>' +
      '<button type="button" class="dm-btn" data-action="again">العب تاني</button>' +
      '</div></div>';
  } else if (s.roundOver) {
    var rp = s.roundWinner === 'draw'
      ? 'الجولة خلصت تعادل — مفيش نقط لحد.'
      : playerName(inst, s.roundWinner) + ' كسب الجولة بـ ' + s.roundPoints + ' نقطة.';
    html += '<div class="dm-overlay"><div class="dm-overlay-card">' +
      '<h2>انتهت الجولة ' + s.round + '</h2><p>' + rp + '</p>' +
      '<p>النتيجة: ' + s.scores[0] + ' — ' + s.scores[1] + ' (الهدف ١٠٠)</p>' +
      '<button type="button" class="dm-btn" data-action="next-round">الجولة اللي بعدها</button>' +
      '</div></div>';
  }

  inst.wrap.innerHTML = html;

  /* The board is one straight LTR chain: board[0] is the left end and the
   * chain reads left-to-right, so neighbouring tiles always touch with the
   * matching number. Keep the end that was just played on in view, and
   * show the scroll hint only when the chain is longer than the row. */
  var boardEl = inst.wrap.querySelector('.dm-board');
  if (boardEl) {
    if (inst.lastEnd === 'right') boardEl.scrollLeft = boardEl.scrollWidth;
    else boardEl.scrollLeft = 0;
    var hint = inst.wrap.querySelector('.dm-scrollhint');
    if (hint) hint.style.display = (boardEl.scrollWidth > boardEl.clientWidth + 4) ? '' : 'none';
  }
}

function later(inst, fn, ms) {
  var id = setTimeout(function () {
    if (current !== inst) return;
    fn();
  }, ms);
  inst.timers.push(id);
}

function flash(inst, msg) {
  inst.flash = msg;
  render(inst);
  later(inst, function () { inst.flash = ''; render(inst); }, 2500);
}

function afterHumanAction(inst) {
  inst.selected = null;
  inst.revealed = false; /* next player must tap to reveal (2p); no-op in cpu mode */
  render(inst);
  if (inst.mode === 'cpu' && !inst.state.roundOver && inst.state.turn === 1) {
    later(inst, function () { cpuStep(inst); }, 700);
  }
}

function cpuStep(inst) {
  var s = inst.state;
  if (current !== inst || s.roundOver || s.turn !== 1) return;
  var a = cpuAction(s);
  applyMove(s, a);
  if (a.type === 'play') inst.lastEnd = a.end;
  render(inst);
  if (!s.roundOver && s.turn === 1) {
    later(inst, function () { cpuStep(inst); }, a.type === 'draw' ? 500 : 750);
  }
}

function mount(el, opts) {
  if (typeof document === 'undefined' || !el) return null;
  opts = opts || {};
  if (current) unmount();

  var mode = opts.mode === '2p' ? '2p' : 'cpu';
  var inst = {
    el: el,
    opts: opts,
    state: createGame({ mode: mode }),
    mode: mode,
    revealed: true,
    selected: null,
    lastEnd: null, /* 'left' | 'right' | null — which end was just played on (auto-scroll) */
    rulesOpen: false,
    flash: '',
    timers: [],
    wrap: null,
    onClick: null
  };

  el.innerHTML = '<style>' + CSS + '</style><div class="dm-wrap"></div>';
  inst.wrap = el.querySelector('.dm-wrap');

  inst.onClick = function (ev) {
    var t = ev.target;
    while (t && t !== el && !t.getAttribute('data-action')) t = t.parentNode;
    if (!t || t === el) return;
    var action = t.getAttribute('data-action');
    var s = inst.state;

    if (action === 'mode') {
      var m = t.getAttribute('data-mode');
      if (m !== inst.mode) {
        inst.mode = m;
        s.mode = m;
        newMatch(s);
        inst.selected = null;
        inst.lastEnd = null;
        inst.revealed = false;
        render(inst);
        if (m === 'cpu' && !s.roundOver && s.turn === 1) later(inst, function () { cpuStep(inst); }, 700);
      }
      return;
    }
    if (action === 'new' || action === 'again') {
      newMatch(s);
      inst.selected = null;
      inst.lastEnd = null;
      inst.revealed = false;
      render(inst);
      if (inst.mode === 'cpu' && !s.roundOver && s.turn === 1) later(inst, function () { cpuStep(inst); }, 700);
      return;
    }
    if (action === 'next-round') {
      nextRound(s);
      inst.selected = null;
      inst.lastEnd = null;
      inst.revealed = false;
      render(inst);
      if (inst.mode === 'cpu' && !s.roundOver && s.turn === 1) later(inst, function () { cpuStep(inst); }, 700);
      return;
    }
    if (action === 'rules') {
      inst.rulesOpen = !inst.rulesOpen;
      render(inst);
      return;
    }
    if (action === 'exit') {
      if (typeof inst.opts.onExit === 'function') inst.opts.onExit();
      return;
    }
    if (action === 'reveal') {
      inst.revealed = true;
      render(inst);
      return;
    }
    if (action === 'hide') {
      inst.revealed = false;
      render(inst);
      return;
    }

    /* --- in-game actions: only on the human's turn --- */
    if (s.roundOver) return;
    if (inst.mode === 'cpu' && s.turn === 1) return;
    if (inst.mode === '2p' && !inst.revealed) return;

    if (action === 'tile') {
      var idx = parseInt(t.getAttribute('data-idx'), 10);
      var moves = legalMoves(s, s.turn).filter(function (mv) { return mv.tileIndex === idx; });
      if (!moves.length) {
        flash(inst, 'القطعة دي مش بتنفع على أي طرف دلوقتي.');
        return;
      }
      if (moves.length === 1) {
        inst.lastEnd = moves[0].end;
        applyMove(s, { type: 'play', player: s.turn, tileIndex: idx, end: moves[0].end });
        afterHumanAction(inst);
      } else {
        inst.selected = idx;
        render(inst);
      }
      return;
    }
    if (action === 'play-end') {
      if (inst.selected === null) return;
      inst.lastEnd = t.getAttribute('data-end');
      applyMove(s, { type: 'play', player: s.turn, tileIndex: inst.selected, end: t.getAttribute('data-end') });
      afterHumanAction(inst);
      return;
    }
    if (action === 'draw') {
      try {
        applyMove(s, { type: 'draw', player: s.turn });
      } catch (e) {
        flash(inst, 'مش هينفع تسحب دلوقتي.');
        return;
      }
      render(inst);
      return;
    }
    if (action === 'pass') {
      try {
        applyMove(s, { type: 'pass', player: s.turn });
      } catch (e) {
        flash(inst, 'مش هينفع تعدّي دلوقتي.');
        return;
      }
      afterHumanAction(inst);
      return;
    }
  };

  el.addEventListener('click', inst.onClick);
  render(inst);
  if (mode === 'cpu' && !inst.state.roundOver && inst.state.turn === 1) {
    later(inst, function () { cpuStep(inst); }, 700);
  }
  current = inst;
  return inst;
}

function unmount() {
  if (!current) return;
  var inst = current;
  current = null;
  for (var i = 0; i < inst.timers.length; i++) clearTimeout(inst.timers[i]);
  inst.timers = [];
  if (inst.el) {
    if (inst.onClick) inst.el.removeEventListener('click', inst.onClick);
    inst.el.innerHTML = '';
  }
  inst.wrap = null;
}

/* ============================ registration ============================ */

if (typeof window !== 'undefined') {
  window.CafeGames = window.CafeGames || {};
  window.CafeGames.domino = {
    title: 'دومينو',
    desc: 'دومينو مصري — ٧ قطع لكل لاعب، اسحب من البنك لو مفيش قطعة تنفع، واللي يوصل ١٠٠ نقطة الأول يكسب.',
    modes: ['cpu', '2p'],
    mount: mount,
    unmount: unmount
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createGame: createGame,
    legalMoves: legalMoves,
    applyMove: applyMove,
    cpuAction: cpuAction,
    canPlay: canPlay,
    openEnds: openEnds,
    handPips: handPips,
    starterTile: starterTile,
    buildDeck: buildDeck,
    nextRound: nextRound,
    newMatch: newMatch,
    makeTile: makeTile,
    pips: pips,
    isDouble: isDouble
  };
}

})();
