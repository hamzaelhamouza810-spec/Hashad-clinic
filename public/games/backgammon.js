/* Backgammon (طاولة) — Hashad Clinic café games.
 * Single self-contained file: pure game logic (no DOM) + Arabic RTL UI.
 * Classic rules, no doubling cube, single game (no gammon/backgammon bonus).
 * Loads in Node (logic exports at the end) and in the browser
 * (window.CafeGames.backgammon). No network, no storage, no patient data.
 */
(function () {
'use strict';

/* ================= Pure logic (no DOM) ================= */

function createGame() {
  var points = [];
  for (var i = 0; i < 24; i++) points.push({ color: null, count: 0 });
  function put(idx, color, count) { points[idx] = { color: color, count: count }; }
  // Standard setup. Point numbers are 1..24; points[i] is point i+1.
  // White moves 24 -> 1 (index decreasing); black moves 1 -> 24.
  put(23, 'w', 2); // point 24
  put(12, 'w', 5); // point 13
  put(7,  'w', 3); // point 8
  put(5,  'w', 5); // point 6
  put(0,  'b', 2); // point 1
  put(11, 'b', 5); // point 12
  put(16, 'b', 3); // point 17
  put(18, 'b', 5); // point 19
  return {
    points: points,
    bar: { w: 0, b: 0 },
    off: { w: 0, b: 0 },
    turn: 'w',
    dice: [],        // dice still to play this turn
    rolledDice: [],  // dice rolled this turn (for display)
    phase: 'roll',   // 'roll' | 'move' | 'over'
    winner: null
  };
}

function cloneState(s) {
  return {
    points: s.points.map(function (p) { return { color: p.color, count: p.count }; }),
    bar: { w: s.bar.w, b: s.bar.b },
    off: { w: s.off.w, b: s.off.b },
    turn: s.turn,
    dice: s.dice.slice(),
    rolledDice: (s.rolledDice || []).slice(),
    phase: s.phase,
    winner: s.winner
  };
}

function other(color) { return color === 'w' ? 'b' : 'w'; }
function dirOf(color) { return color === 'w' ? -1 : 1; }

// True when all 15 of color's checkers are inside its home board.
function allInHome(state, color) {
  if (state.bar[color] > 0) return false;
  var lo, hi;
  if (color === 'w') { lo = 6; hi = 23; } else { lo = 0; hi = 17; }
  for (var i = lo; i <= hi; i++) {
    if (state.points[i].color === color) return false;
  }
  return true;
}

function pointBlocked(state, idx, color) {
  var p = state.points[idx];
  return p.color === other(color) && p.count >= 2;
}

// All single moves playable with one die value. Move:
// { from: index | 'bar', to: index | 'off', die: number, hit: boolean }
function singleMoves(state, color, die) {
  var moves = [];
  var opp = other(color);
  var dir = dirOf(color);
  var seen = {};
  function add(from, to, hit) {
    var key = from + '|' + to + '|' + die;
    if (seen[key]) return;
    seen[key] = true;
    moves.push({ from: from, to: to, die: die, hit: !!hit });
  }
  if (state.bar[color] > 0) {
    // Must enter first, into the opponent's home board.
    var entry = color === 'w' ? 24 - die : die - 1;
    if (!pointBlocked(state, entry, color)) {
      add('bar', entry, state.points[entry].color === opp);
    }
    return moves;
  }
  var home = allInHome(state, color);
  for (var i = 0; i < 24; i++) {
    var p = state.points[i];
    if (p.color !== color || p.count === 0) continue;
    var target = i + dir * die;
    if (target < 0 || target > 23) {
      // Bearing off.
      if (!home) continue;
      var dist = color === 'w' ? i + 1 : 24 - i;
      if (die === dist) {
        add(i, 'off', false);
      } else if (die > dist) {
        // Higher roll bears off the highest occupied home point only.
        var higherOccupied = false;
        if (color === 'w') {
          for (var j = i + 1; j <= 5; j++) {
            if (state.points[j].color === 'w') { higherOccupied = true; break; }
          }
        } else {
          for (var k = i - 1; k >= 18; k--) {
            if (state.points[k].color === 'b') { higherOccupied = true; break; }
          }
        }
        if (!higherOccupied) add(i, 'off', false);
      }
      continue;
    }
    if (pointBlocked(state, target, color)) continue;
    add(i, target, state.points[target].color === opp);
  }
  return moves;
}

function applyMove(state, move) {
  var s = cloneState(state);
  var c = s.turn;
  var opp = other(c);
  if (move.from === 'bar') {
    s.bar[c]--;
  } else {
    var from = s.points[move.from];
    from.count--;
    if (from.count === 0) from.color = null;
  }
  if (move.to === 'off') {
    s.off[c]++;
  } else {
    var to = s.points[move.to];
    if (to.color === opp) {
      to.color = c;
      to.count = 1;
      s.bar[opp]++;
    } else {
      to.color = c;
      to.count++;
    }
  }
  var di = s.dice.indexOf(move.die);
  if (di >= 0) s.dice.splice(di, 1);
  if (s.off[c] === 15) { s.winner = c; s.phase = 'over'; }
  return s;
}

// Every maximal move sequence for the remaining dice (each sequence is an
// array of moves; a sequence ends when dice run out or no move is possible).
function legalSequences(state, color, dice) {
  if (!dice || dice.length === 0) return [[]];
  var results = [];
  for (var d = 0; d < dice.length; d++) {
    var die = dice[d];
    var moves = singleMoves(state, color, die);
    for (var m = 0; m < moves.length; m++) {
      var rest = dice.slice();
      rest.splice(d, 1);
      var next = applyMove(state, moves[m]);
      var subs = legalSequences(next, color, rest);
      for (var s = 0; s < subs.length; s++) {
        results.push([moves[m]].concat(subs[s]));
      }
    }
  }
  if (results.length === 0) return [[]];
  return results;
}

// Sequences obeying the "use both dice if possible; if only one can be
// played, use the higher die" rule.
function bestSequences(state, color, dice) {
  var seqs = legalSequences(state, color, dice);
  var maxLen = 0;
  seqs.forEach(function (s) { if (s.length > maxLen) maxLen = s.length; });
  var best = seqs.filter(function (s) { return s.length === maxLen; });
  if (maxLen === 1 && dice.length === 2 && dice[0] !== dice[1]) {
    var hi = Math.max(dice[0], dice[1]);
    var withHi = best.filter(function (s) { return s[0].die === hi; });
    if (withHi.length > 0) best = withHi;
  }
  return best;
}

// Distinct legal first moves for the current position and remaining dice.
function legalMoves(state, color, dice) {
  var seqs = bestSequences(state, color, dice);
  var map = {};
  var out = [];
  seqs.forEach(function (s) {
    if (!s.length) return;
    var mv = s[0];
    var key = mv.from + '|' + mv.to + '|' + mv.die;
    if (!map[key]) { map[key] = true; out.push(mv); }
  });
  return out;
}

function pipCount(state, color) {
  var total = state.bar[color] * 25;
  for (var i = 0; i < 24; i++) {
    var p = state.points[i];
    if (p.color !== color) continue;
    total += p.count * (color === 'w' ? i + 1 : 24 - i);
  }
  return total;
}

function scoreState(state, color) {
  var opp = other(color);
  var score = 0;
  score += state.off[color] * 100;
  score -= state.off[opp] * 100;
  score += state.bar[opp] * 25;   // hitting a blot
  score -= state.bar[color] * 25;
  var made = 0, blots = 0;
  state.points.forEach(function (p) {
    if (p.color === color && p.count >= 2) made++;
    if (p.color === color && p.count === 1) blots++;
  });
  score += made * 6;              // making a point
  score -= blots * 3;             // exposed blots
  score -= pipCount(state, color);
  score += pipCount(state, opp) * 0.3;
  return score;
}

// Best full sequence for the CPU: all legal sequences, best final position.
function chooseCpuSequence(state, color, dice) {
  var seqs = bestSequences(state, color, dice);
  var bestSeq = [];
  var bestScore = -Infinity;
  seqs.forEach(function (seq) {
    var s = state;
    seq.forEach(function (mv) { s = applyMove(s, mv); });
    var sc = scoreState(s, color);
    if (sc > bestScore) { bestScore = sc; bestSeq = seq; }
  });
  return bestSeq;
}

function rollDice() {
  var d1 = 1 + Math.floor(Math.random() * 6);
  var d2 = 1 + Math.floor(Math.random() * 6);
  if (d1 === d2) return [d1, d1, d1, d1]; // doubles = four moves
  return [d1, d2];
}

function isGameOver(state) { return state.winner !== null; }

/* ================= UI (browser only) ================= */

var CSS = [
'.bgm-root{direction:rtl;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;max-width:360px;margin:0;margin-inline-start:auto;color:#12312c}',
'.bgm-root *{box-sizing:border-box}',
'.bgm-card{background:#fff;border:1px solid #d8e8e4;border-radius:14px;padding:12px;margin-bottom:10px;box-shadow:0 1px 4px rgba(14,122,107,.08)}',
'.bgm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
'.bgm-title{font-size:20px;font-weight:800;color:#0e7a6b}',
'.bgm-modes{display:flex;gap:6px}',
'.bgm-btn{border:1px solid #0e7a6b;background:#fff;color:#0e7a6b;border-radius:10px;padding:8px 12px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit}',
'.bgm-btn:hover{background:#e6f4f1}',
'.bgm-btn.bgm-on{background:#0e7a6b;color:#fff}',
'.bgm-btn.bgm-primary{background:#0e7a6b;color:#fff;min-width:120px}',
'.bgm-btn.bgm-primary:disabled{opacity:.45;cursor:default}',
'.bgm-btn.bgm-ghost{border-color:#c8d8d4;color:#45635d}',
'.bgm-status{font-size:15px;font-weight:700;text-align:center;padding:8px 4px;height:58px;display:flex;align-items:center;justify-content:center;overflow:hidden}',
'.bgm-dirline{font-size:12px;color:#45635d;text-align:center;margin-top:6px}',
'.bgm-board{background:#0b5f53;border-radius:14px;padding:8px 4px;direction:ltr}',
'.bgm-boardcard{padding:6px}',
'.bgm-nums{display:flex;gap:1px;margin:2px 0}',
'.bgm-nums span{flex:1;text-align:center;font-size:11px;color:#bfe3db;font-weight:700}',
'.bgm-nums span.bgm-barsp{flex:0 0 22px}',
'.bgm-half{display:flex;gap:1px}',
'.bgm-point{flex:1 1 0;min-width:0;position:relative;height:160px;min-height:160px;border-radius:6px;cursor:pointer;display:flex;flex-direction:column;align-items:center}',
'.bgm-half.bgm-top .bgm-point{justify-content:flex-start}',
'.bgm-half.bgm-bot .bgm-point{justify-content:flex-end}',
'.bgm-tri{position:absolute;inset:0;border-radius:6px;background:#7fbdb2;opacity:.9}',
'.bgm-half.bgm-top .bgm-tri{clip-path:polygon(0 0,100% 0,50% 92%)}',
'.bgm-half.bgm-bot .bgm-tri{clip-path:polygon(0 100%,100% 100%,50% 8%)}',
'.bgm-point.bgm-alt .bgm-tri{background:#e9f5f1}',
'.bgm-point.bgm-sel{box-shadow:inset 0 0 0 3px #ffb703}',
'.bgm-point.bgm-can{box-shadow:inset 0 0 0 3px #ffb703;cursor:pointer}',
'.bgm-point.bgm-can .bgm-tri{opacity:1}',
'.bgm-chk{position:relative;z-index:1;width:21px;height:21px;border-radius:50%;margin:1px 0;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;flex:0 0 auto}',
'.bgm-chk.bgm-w{background:#fff;border:2px solid #0e7a6b;color:#0e7a6b}',
'.bgm-chk.bgm-b{background:#22312e;border:2px solid #000;color:#fff}',
'.bgm-chk.bgm-mine{box-shadow:0 0 0 2px #ffb703}',
'.bgm-barcol{flex:0 0 22px;display:flex;flex-direction:column}',
'.bgm-barzone{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border-radius:6px;min-height:74px}',
'.bgm-barzone.bgm-sel{box-shadow:inset 0 0 0 3px #ffb703}',
'.bgm-barzone .bgm-chk{width:20px;height:20px;font-size:10px}',
'.bgm-barlbl{font-size:10px;color:#bfe3db;text-align:center}',
'.bgm-mid{display:flex;gap:2px;margin:4px 0}',
'.bgm-midline{flex:1;height:2px;background:#0e7a6b;opacity:.5;align-self:center}',
'.bgm-trays{display:flex;gap:8px;margin-top:8px}',
'.bgm-tray{flex:1;background:#eef7f4;border:1px solid #cfe8e2;border-radius:10px;padding:6px 8px;font-size:13px;text-align:center}',
'.bgm-tray.bgm-can{box-shadow:inset 0 0 0 3px #ffb703;cursor:pointer}',
'.bgm-tray b{font-size:15px}',
'.bgm-dicerow{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}',
'.bgm-die{width:44px;height:44px;background:#fff;border:2px solid #0e7a6b;border-radius:10px;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);padding:5px}',
'.bgm-die.bgm-used{opacity:.3}',
'.bgm-pip{width:8px;height:8px;border-radius:50%;background:#12312c;place-self:center}',
'.bgm-log{font-size:13px;line-height:1.8;height:120px;overflow-y:auto}',
'.bgm-log div{border-bottom:1px dashed #e0ebe8;padding:2px 0}',
'.bgm-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}',
'.bgm-rules{font-size:14px;line-height:1.9}',
'.bgm-rules ul{margin:4px 0;padding-inline-start:20px}',
'.bgm-win{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}',
'.bgm-winbox{background:#fff;border-radius:16px;padding:24px 20px;text-align:center;max-width:340px;width:100%}',
'.bgm-winbox h2{color:#0e7a6b;margin:0 0 8px;font-size:24px}',
'.bgm-winbox p{margin:0 0 16px;font-size:15px}',
'@media (max-width:380px){.bgm-chk{width:19px;height:19px;font-size:10px}.bgm-barzone .bgm-chk{width:18px;height:18px;font-size:10px}.bgm-barcol{flex-basis:20px}.bgm-nums span.bgm-barsp{flex-basis:20px}.bgm-point{height:140px;min-height:140px}.bgm-die{width:40px;height:40px}.bgm-board{padding:6px 4px}}'
].join('\n');

var RULES_HTML = '<ul>'
  + '<li>كل لاعب عنده 15 حجر. الأبيض يتحرك من النقطة 24 إلى النقطة 1، والأسود من 1 إلى 24.</li>'
  + '<li>ارمِ النرد وتحرك حسب الرقمين. لو طلع دوبل (رقمين زي بعض) تلعب 4 حركات بنفس الرقم.</li>'
  + '<li>لازم تستعمل النردتين لو تقدر، ولو تقدر تلعب واحدة بس العب الأعلى.</li>'
  + '<li>ممنوع تنزل على نقطة فيها حجرين أو أكتر من الخصم. لو نزلت على حجر واحد من الخصم تضربه ويروح على العمود (البار).</li>'
  + '<li>لو عندك حجر على البار لازم تدخله الأول قبل ما تحرك أي حجر تاني، ولو مفيش نقطة مفتوحة يضيع عليك الدور.</li>'
  + '<li>لما كل أحجارك تبقى في بيتك (آخر 6 نقط) تقدر تخرجها برّه: الرقم بالظبط يخرج من نفس النقطة، أو رقم أكبر يخرج من أعلى نقطة فيها حجر.</li>'
  + '<li>أول لاعب يخرج الـ 15 حجر يكسب اللعبة.</li>'
  + '<li>مفيش مكعب مضاعفة في اللعبة دي، ومفيش نقاط إضافية للجامون أو الباكجامون — الفوز بلعبة واحدة بس.</li>'
  + '</ul>';

var PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
function colorName(c) { return c === 'w' ? 'الأبيض' : 'الأسود'; }
function pointLabel(idx) { return String(idx + 1); }

function describeMove(mv, color) {
  var who = colorName(color);
  var from = mv.from === 'bar' ? 'البار' : 'النقطة ' + pointLabel(mv.from);
  var to = mv.to === 'off' ? 'خارج اللوحة' : 'النقطة ' + pointLabel(mv.to);
  var s = who + ': من ' + from + ' إلى ' + to + ' (' + mv.die + ')';
  if (mv.hit) s += ' — ضربة!';
  return s;
}

/* ---- UI controller ---- */

var current = null; // active mounted instance (for unmount)

function makeInstance(el, opts) {
  opts = opts || {};
  var inst = {
    el: el,
    opts: opts,
    mode: opts.mode === '2p' ? '2p' : 'cpu',
    game: createGame(),
    selected: null,       // index | 'bar' | null
    moves: [],            // legal first moves for current position
    log: [],
    timers: [],
    styleEl: null,
    onClick: null
  };
  return inst;
}

function later(inst, fn, ms) {
  var t = setTimeout(function () {
    var i = inst.timers.indexOf(t);
    if (i >= 0) inst.timers.splice(i, 1);
    fn();
  }, ms);
  inst.timers.push(t);
  return t;
}

function clearTimers(inst) {
  inst.timers.forEach(function (t) { clearTimeout(t); });
  inst.timers = [];
}

function playerLabel(inst, color) {
  if (inst.mode === 'cpu') return color === 'w' ? 'أنت (الأبيض)' : 'الكمبيوتر (الأسود)';
  return color === 'w' ? 'اللاعب الأبيض' : 'اللاعب الأسود';
}

function isHumanTurn(inst) {
  if (inst.mode === '2p') return true;
  return inst.game.turn === 'w';
}

function refreshMoves(inst) {
  var g = inst.game;
  if (g.phase === 'move' && g.dice.length > 0) {
    inst.moves = legalMoves(g, g.turn, g.dice);
  } else {
    inst.moves = [];
  }
}

function statusText(inst) {
  var g = inst.game;
  if (g.phase === 'over') return 'انتهت اللعبة — فاز ' + colorName(g.winner) + '!';
  if (g.phase === 'roll') {
    if (!isHumanTurn(inst)) return 'دور الكمبيوتر…';
    return 'دور ' + playerLabel(inst, g.turn) + ' — ارمِ النرد';
  }
  if (!isHumanTurn(inst)) return 'الكمبيوتر يلعب…';
  if (inst.moves.length === 0) return 'لا توجد حركات متاحة';
  return 'دور ' + playerLabel(inst, g.turn) + ' — اختر حجرًا ثم نقطة الوصول (بقي ' + g.dice.length + ' من النرد)';
}

function diceHTML(inst) {
  var g = inst.game;
  if (!g.rolledDice || g.rolledDice.length === 0) {
    return '<div class="bgm-die"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>'
      + '<div class="bgm-die"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>';
  }
  var remaining = g.dice.slice();
  return g.rolledDice.map(function (v) {
    var ri = remaining.indexOf(v);
    var used = ri < 0;
    if (!used) remaining.splice(ri, 1);
    var cells = '';
    for (var i = 0; i < 9; i++) {
      cells += PIPS[v].indexOf(i) >= 0 ? '<span class="bgm-pip"></span>' : '<span></span>';
    }
    return '<div class="bgm-die' + (used ? ' bgm-used' : '') + '">' + cells + '</div>';
  }).join('');
}

function checkerHTML(color, count) {
  var shown = Math.min(count, 5);
  var out = '';
  for (var i = 0; i < shown; i++) {
    var label = (count > 5 && i === shown - 1) ? '+' + (count - 5) : '';
    out += '<div class="bgm-chk bgm-' + color + '">' + label + '</div>';
  }
  return out;
}

function pointHTML(inst, idx, isTop) {
  var g = inst.game;
  var p = g.points[idx];
  var cls = 'bgm-point' + ((idx % 2 === 0) ? ' bgm-alt' : '');
  if (inst.selected === idx) cls += ' bgm-sel';
  var dest = false;
  if (inst.selected !== null) {
    inst.moves.forEach(function (mv) {
      if (mv.from === inst.selected && mv.to === idx) dest = true;
    });
  }
  if (dest) cls += ' bgm-can';
  var chk = '';
  if (p.color) {
    var mine = g.phase === 'move' && p.color === g.turn && isHumanTurn(inst);
    chk = checkerHTML(p.color, p.count).replace('bgm-chk', 'bgm-chk' + (mine ? ' bgm-mine' : ''));
  }
  var selectable = g.phase === 'move' && p.color === g.turn && isHumanTurn(inst)
    && inst.moves.some(function (mv) { return mv.from === idx; });
  return '<div class="' + cls + '" data-point="' + idx + '" data-sel="' + (selectable ? '1' : '0') + '">'
    + '<div class="bgm-tri"></div>' + chk + '</div>';
}

function barZoneHTML(inst, color) {
  var g = inst.game;
  var n = g.bar[color];
  var cls = 'bgm-barzone';
  if (inst.selected === 'bar' && g.turn === color) cls += ' bgm-sel';
  var inner = '';
  if (n > 0) {
    inner = checkerHTML(color, n);
    if (n > 5) inner = '<div class="bgm-chk bgm-' + color + '">' + n + '</div>';
  }
  return '<div class="' + cls + '" data-bar="' + color + '">' + inner + '</div>';
}

function boardHTML(inst) {
  var g = inst.game;
  function nums(list) {
    return '<div class="bgm-nums">' + list.map(function (n) {
      return n === null ? '<span class="bgm-barsp"></span>' : '<span>' + n + '</span>';
    }).join('') + '</div>';
  }
  function half(list, isTop) {
    var cells = '';
    list.forEach(function (idx, k) {
      if (k === 6) {
        cells += '<div class="bgm-barcol">'
          + barZoneHTML(inst, isTop ? 'b' : 'w')
          + '</div>';
      }
      cells += pointHTML(inst, idx, isTop);
    });
    return '<div class="bgm-half ' + (isTop ? 'bgm-top' : 'bgm-bot') + '">' + cells + '</div>';
  }
  // Top row left->right: points 13..24. Bottom row left->right: 12..1.
  var topIdx = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
  var botIdx = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
  var topNums = [13, 14, 15, 16, 17, 18, null, 19, 20, 21, 22, 23, 24];
  var botNums = [12, 11, 10, 9, 8, 7, null, 6, 5, 4, 3, 2, 1];
  var canOff = inst.selected !== null && inst.moves.some(function (mv) {
    return mv.from === inst.selected && mv.to === 'off';
  });
  var wOff = '<div class="bgm-tray' + (canOff && g.turn === 'w' ? ' bgm-can' : '') + '" data-off="w">الأبيض خارج اللوحة: <b>' + g.off.w + ' / 15</b></div>';
  var bOff = '<div class="bgm-tray' + (canOff && g.turn === 'b' ? ' bgm-can' : '') + '" data-off="b">الأسود خارج اللوحة: <b>' + g.off.b + ' / 15</b></div>';
  return '<div class="bgm-board">'
    + nums(topNums)
    + half(topIdx, true)
    + '<div class="bgm-mid"><div class="bgm-midline"></div><div class="bgm-barlbl">البار</div><div class="bgm-midline"></div></div>'
    + half(botIdx, false)
    + nums(botNums)
    + '</div>'
    + '<div class="bgm-dirline">اتجاه اللعب: الأبيض ◀ من 24 إلى 1 &nbsp;•&nbsp; الأسود ▶ من 1 إلى 24</div>'
    + '<div class="bgm-trays">' + wOff + bOff + '</div>';
}

function render(inst) {
  var g = inst.game;
  var el = inst.el;
  var root = el.querySelector('.bgm-root');
  if (!root) return;
  var st = root.querySelector('.bgm-status');
  if (st) st.textContent = statusText(inst);
  var board = root.querySelector('.bgm-boardwrap');
  if (board) board.innerHTML = boardHTML(inst);
  var dice = root.querySelector('.bgm-dicebox');
  if (dice) dice.innerHTML = diceHTML(inst);
  var rollBtn = root.querySelector('[data-act="roll"]');
  if (rollBtn) rollBtn.disabled = !(g.phase === 'roll' && isHumanTurn(inst));
  var logEl = root.querySelector('.bgm-log');
  if (logEl) {
    logEl.innerHTML = inst.log.length
      ? inst.log.slice(-8).map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('')
      : '<div>لسه مفيش حركات — ارمِ النرد وابدأ اللعب.</div>';
  }
  var win = root.querySelector('.bgm-win');
  if (win) {
    if (g.phase === 'over') {
      win.style.display = 'flex';
      var h = win.querySelector('h2');
      if (h) h.textContent = 'فاز ' + colorName(g.winner) + '! 🎉';
    } else {
      win.style.display = 'none';
    }
  }
  var modeBtns = root.querySelectorAll('[data-mode]');
  modeBtns.forEach(function (b) {
    if (b.getAttribute('data-mode') === inst.mode) b.classList.add('bgm-on');
    else b.classList.remove('bgm-on');
  });
}

function newGame(inst, mode) {
  clearTimers(inst);
  if (mode) inst.mode = mode;
  inst.game = createGame();
  inst.selected = null;
  inst.log = [];
  refreshMoves(inst);
  render(inst);
}

function endTurn(inst) {
  var g = inst.game;
  if (g.phase === 'over') { render(inst); return; }
  g.turn = other(g.turn);
  g.phase = 'roll';
  g.dice = [];
  g.rolledDice = [];
  inst.selected = null;
  refreshMoves(inst);
  render(inst);
  if (inst.mode === 'cpu' && g.turn === 'b') {
    later(inst, function () { cpuTurn(inst); }, 800);
  }
}

function doRoll(inst) {
  var g = inst.game;
  if (g.phase !== 'roll' || !isHumanTurn(inst)) return;
  var dice = rollDice();
  g.dice = dice.slice();
  g.rolledDice = dice.slice();
  g.phase = 'move';
  inst.selected = null;
  refreshMoves(inst);
  if (inst.moves.length === 0) {
    inst.log.push(playerLabel(inst, g.turn) + ' رمى ' + dice.slice(0, 2).join(' و ') + ' — لا توجد حركات متاحة، يضيع الدور.');
    render(inst);
    later(inst, function () { endTurn(inst); }, 1500);
    return;
  }
  render(inst);
}

function doMove(inst, mv) {
  var g = inst.game;
  inst.log.push(describeMove(mv, g.turn));
  inst.game = applyMove(g, mv);
  inst.selected = null;
  refreshMoves(inst);
  render(inst);
  if (inst.game.phase === 'over') return;
  if (inst.game.dice.length === 0 || inst.moves.length === 0) {
    if (inst.moves.length === 0 && inst.game.dice.length > 0) {
      inst.log.push('لا توجد حركات متاحة بالنرد المتبقي.');
      render(inst);
    }
    later(inst, function () { endTurn(inst); }, 900);
  }
}

function cpuTurn(inst) {
  var g = inst.game;
  if (!inst.el.isConnected || g.phase === 'over') return;
  if (g.phase === 'roll') {
    var dice = rollDice();
    g.dice = dice.slice();
    g.rolledDice = dice.slice();
    g.phase = 'move';
    inst.selected = null;
    refreshMoves(inst);
    if (inst.moves.length === 0) {
      inst.log.push('الكمبيوتر رمى ' + dice.slice(0, 2).join(' و ') + ' — لا توجد حركات متاحة، يضيع الدور.');
      render(inst);
      later(inst, function () { endTurn(inst); }, 1500);
      return;
    }
    render(inst);
    later(inst, function () { cpuTurn(inst); }, 700);
    return;
  }
  if (g.phase !== 'move') return;
  var seq = chooseCpuSequence(g, g.turn, g.dice);
  if (!seq || seq.length === 0) { endTurn(inst); return; }
  var i = 0;
  (function step() {
    if (!inst.el.isConnected) return;
    if (inst.game.phase === 'over') { render(inst); return; }
    if (i >= seq.length) { endTurn(inst); return; }
    var mv = seq[i++];
    // Re-validate against current legal moves (safety: never illegal).
    var legal = legalMoves(inst.game, inst.game.turn, inst.game.dice);
    var ok = legal.some(function (m) {
      return m.from === mv.from && m.to === mv.to && m.die === mv.die;
    });
    if (!ok) { endTurn(inst); return; }
    doMove(inst, mv);
    if (inst.game.phase === 'over') return;
    if (inst.game.dice.length === 0 || inst.moves.length === 0) return; // doMove already ends turn
    later(inst, step, 650);
  })();
}

/* ---- mount / unmount ---- */

function skeletonHTML(inst) {
  return '<div class="bgm-root">'
    + '<div class="bgm-card"><div class="bgm-head">'
    + '<div class="bgm-title">طاولة</div>'
    + '<div class="bgm-modes">'
    + '<button type="button" class="bgm-btn" data-mode="cpu">ضد الكمبيوتر</button>'
    + '<button type="button" class="bgm-btn" data-mode="2p">لاعبين على نفس الموبايل</button>'
    + '</div></div></div>'
    + '<div class="bgm-card bgm-boardcard"><div class="bgm-status"></div>'
    + '<div class="bgm-boardwrap"></div></div>'
    + '<div class="bgm-card"><div class="bgm-dicerow">'
    + '<div class="bgm-dicebox" style="display:flex;gap:10px"></div>'
    + '<button type="button" class="bgm-btn bgm-primary" data-act="roll">ارمِ النرد</button>'
    + '</div></div>'
    + '<div class="bgm-card"><div class="bgm-log"></div></div>'
    + '<div class="bgm-actions">'
    + '<button type="button" class="bgm-btn" data-act="new">لعبة جديدة</button>'
    + '<button type="button" class="bgm-btn" data-act="rules">ازاي تلعب؟</button>'
    + '<button type="button" class="bgm-btn bgm-ghost" data-act="exit">رجوع</button>'
    + '</div>'
    + '<div class="bgm-card bgm-rules" data-rules hidden><b>ازاي تلعب؟</b>' + RULES_HTML + '</div>'
    + '<div class="bgm-win" style="display:none"><div class="bgm-winbox">'
    + '<h2></h2><p>مبروك! خلصت كل أحجارك قبل الخصم.</p>'
    + '<button type="button" class="bgm-btn bgm-primary" data-act="again">العب تاني</button>'
    + '</div></div>'
    + '</div>';
}

function handleClick(inst, ev) {
  var t = ev.target;
  if (!t || !t.closest) return;
  var g = inst.game;

  var modeBtn = t.closest('[data-mode]');
  if (modeBtn) { newGame(inst, modeBtn.getAttribute('data-mode')); return; }

  var actEl = t.closest('[data-act]');
  if (actEl) {
    var act = actEl.getAttribute('data-act');
    if (act === 'roll') { doRoll(inst); return; }
    if (act === 'new' || act === 'again') { newGame(inst); return; }
    if (act === 'exit') {
      if (inst.opts.onExit) inst.opts.onExit();
      return;
    }
    if (act === 'rules') {
      var r = inst.el.querySelector('[data-rules]');
      if (r) r.hidden = !r.hidden;
      return;
    }
    return;
  }

  // Board interaction: only on a human turn in the move phase.
  if (g.phase !== 'move' || !isHumanTurn(inst)) return;

  var offEl = t.closest('[data-off]');
  var barEl = t.closest('[data-bar]');
  var ptEl = t.closest('[data-point]');
  var dest = null;   // index | 'off'
  var source = null; // index | 'bar'

  if (offEl) {
    dest = 'off';
  } else if (ptEl) {
    dest = parseInt(ptEl.getAttribute('data-point'), 10);
  } else if (barEl) {
    source = 'bar';
  }
  if (dest === null && source === null) return;

  // If a source is selected and this is a legal destination, move.
  if (inst.selected !== null && dest !== null) {
    var mv = null;
    inst.moves.forEach(function (m) {
      if (m.from === inst.selected && m.to === dest) mv = m;
    });
    if (mv) { doMove(inst, mv); return; }
  }

  // Otherwise (re)select a source the current player can move from.
  var cand = null;
  if (source === 'bar') {
    if (g.bar[g.turn] > 0) cand = 'bar';
  } else if (dest !== null) {
    var p = g.points[dest];
    if (p.color === g.turn) cand = dest;
  }
  if (cand !== null && inst.moves.some(function (m) { return m.from === cand; })) {
    inst.selected = cand;
    render(inst);
  } else if (inst.selected !== null) {
    inst.selected = null;
    render(inst);
  }
}

function mount(el, opts) {
  if (!el) return;
  if (current) unmount();
  var inst = makeInstance(el, opts);
  current = inst;
  var styleEl = null;
  if (typeof document !== 'undefined') {
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-bgm', '1');
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
    inst.styleEl = styleEl;
  }
  el.innerHTML = skeletonHTML(inst);
  inst.onClick = function (ev) { handleClick(inst, ev); };
  el.addEventListener('click', inst.onClick);
  refreshMoves(inst);
  render(inst);
}

function unmount() {
  if (!current) return;
  var inst = current;
  current = null;
  clearTimers(inst);
  if (inst.onClick && inst.el) {
    inst.el.removeEventListener('click', inst.onClick);
  }
  if (inst.styleEl && inst.styleEl.parentNode) {
    inst.styleEl.parentNode.removeChild(inst.styleEl);
  }
  if (inst.el) inst.el.innerHTML = '';
}

/* ---- registration (browser only) ---- */
if (typeof window !== 'undefined') {
  window.CafeGames = window.CafeGames || {};
  window.CafeGames.backgammon = {
    title: 'طاولة',
    desc: 'لعبة الطاولة الكلاسيكية: اضرب، ادخل من البار، واخرج أحجارك قبل الخصم.',
    modes: ['cpu', '2p'],
    mount: mount,
    unmount: unmount
  };
}

/* ---- Node exports (pure logic, testable without a DOM) ---- */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createGame: createGame,
    cloneState: cloneState,
    legalMoves: legalMoves,
    legalSequences: legalSequences,
    bestSequences: bestSequences,
    singleMoves: singleMoves,
    applyMove: applyMove,
    allInHome: allInHome,
    pipCount: pipCount,
    scoreState: scoreState,
    chooseCpuSequence: chooseCpuSequence,
    rollDice: rollDice,
    isGameOver: isGameOver,
    other: other
  };
}

})();
