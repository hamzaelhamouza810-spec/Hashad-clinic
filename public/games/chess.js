/* Hashad Clinic — Cafe Games: Chess (شطرنج)
 * Self-contained: full rules engine + Arabic mobile UI + CPU (minimax/alpha-beta).
 * No external dependencies, no network, no localStorage, no patient data.
 * Pure engine functions are exported for Node testing at the end of the file.
 * Board: array of 64, index = row*8 + file, row 0 = rank 8 (top), row 7 = rank 1.
 * Piece: two chars, colour 'w'|'b' + type 'P','N','B','R','Q','K', e.g. 'wP', 'bK'.
 */
(function () {
'use strict';

/* ============================== ENGINE ============================== */

var FILES = 'abcdefgh';
var KNIGHT_OFF = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
var KING_OFF = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
var DIAG_OFF = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
var ORTH_OFF = [[-1, 0], [1, 0], [0, -1], [0, 1]];
var PIECE_VALUE = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
var PROMO_TYPES = ['Q', 'R', 'B', 'N'];

function sq(r, f) { return r * 8 + f; }
function rowOf(s) { return (s / 8) | 0; }
function fileOf(s) { return s % 8; }
function onBoard(r, f) { return r >= 0 && r < 8 && f >= 0 && f < 8; }
function algebraic(s) { return FILES[fileOf(s)] + String(8 - rowOf(s)); }
function indexFromAlgebraic(a) {
  if (typeof a === 'number') return a;
  var f = FILES.indexOf(a.charAt(0));
  var r = 8 - parseInt(a.charAt(1), 10);
  return sq(r, f);
}
function opposite(c) { return c === 'w' ? 'b' : 'w'; }
function pieceColor(p) { return p ? p.charAt(0) : null; }
function pieceType(p) { return p ? p.charAt(1) : null; }

function initialPosition() {
  var b = new Array(64);
  var i;
  for (i = 0; i < 64; i++) b[i] = null;
  var back = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  for (i = 0; i < 8; i++) {
    b[sq(0, i)] = 'b' + back[i];
    b[sq(1, i)] = 'bP';
    b[sq(6, i)] = 'wP';
    b[sq(7, i)] = 'w' + back[i];
  }
  var st = {
    board: b, turn: 'w',
    castling: { K: true, Q: true, k: true, q: true },
    ep: null, halfmove: 0, fullmove: 1, history: []
  };
  st.history = [positionKey(st)];
  return st;
}

function positionKey(st) {
  var s = '';
  var i;
  for (i = 0; i < 64; i++) s += st.board[i] ? st.board[i] : '.';
  s += st.turn;
  s += st.castling.K ? 'K' : '';
  s += st.castling.Q ? 'Q' : '';
  s += st.castling.k ? 'k' : '';
  s += st.castling.q ? 'q' : '';
  s += st.ep === null || st.ep === undefined ? '-' : String(st.ep);
  return s;
}

function findKing(board, color) {
  var want = color + 'K';
  var i;
  for (i = 0; i < 64; i++) if (board[i] === want) return i;
  return -1;
}

function isSquareAttacked(board, target, by) {
  var r = rowOf(target), f = fileOf(target);
  var i, j, nr, nf, p;
  // Pawns: a pawn of colour `by` attacking target sits one row behind it.
  var pr = by === 'w' ? r + 1 : r - 1;
  var pc = by + 'P';
  if (pr >= 0 && pr < 8) {
    if (f - 1 >= 0 && board[sq(pr, f - 1)] === pc) return true;
    if (f + 1 < 8 && board[sq(pr, f + 1)] === pc) return true;
  }
  // Knights
  for (i = 0; i < KNIGHT_OFF.length; i++) {
    nr = r + KNIGHT_OFF[i][0]; nf = f + KNIGHT_OFF[i][1];
    if (onBoard(nr, nf) && board[sq(nr, nf)] === by + 'N') return true;
  }
  // King
  for (i = 0; i < KING_OFF.length; i++) {
    nr = r + KING_OFF[i][0]; nf = f + KING_OFF[i][1];
    if (onBoard(nr, nf) && board[sq(nr, nf)] === by + 'K') return true;
  }
  // Sliding: diagonals (bishop/queen)
  for (i = 0; i < DIAG_OFF.length; i++) {
    nr = r + DIAG_OFF[i][0]; nf = f + DIAG_OFF[i][1];
    while (onBoard(nr, nf)) {
      p = board[sq(nr, nf)];
      if (p) {
        if (pieceColor(p) === by && (pieceType(p) === 'B' || pieceType(p) === 'Q')) return true;
        break;
      }
      nr += DIAG_OFF[i][0]; nf += DIAG_OFF[i][1];
    }
  }
  // Sliding: orthogonal (rook/queen)
  for (i = 0; i < ORTH_OFF.length; i++) {
    nr = r + ORTH_OFF[i][0]; nf = f + ORTH_OFF[i][1];
    while (onBoard(nr, nf)) {
      p = board[sq(nr, nf)];
      if (p) {
        if (pieceColor(p) === by && (pieceType(p) === 'R' || pieceType(p) === 'Q')) return true;
        break;
      }
      nr += ORTH_OFF[i][0]; nf += ORTH_OFF[i][1];
    }
  }
  return false;
}

function isCheck(st, color) {
  var c = color || st.turn;
  var k = findKing(st.board, c);
  if (k < 0) return false;
  return isSquareAttacked(st.board, k, opposite(c));
}

/* Apply a move. trackHistory=true (real game) copies the repetition history;
   false (search) shares the history reference — the search never mutates it. */
function applyMove(st, mv, trackHistory) {
  var board = st.board.slice();
  var piece = board[mv.from];
  var color = pieceColor(piece);
  var captured = null;
  if (mv.isEnPassant) {
    var capSq = sq(rowOf(mv.from), fileOf(mv.to));
    captured = board[capSq];
    board[capSq] = null;
  } else {
    captured = board[mv.to];
  }
  board[mv.from] = null;
  board[mv.to] = mv.promotion ? color + mv.promotion : piece;
  if (mv.isCastle) {
    // King moved two squares; rook hops over it.
    if (fileOf(mv.to) === 6) { // kingside
      board[sq(rowOf(mv.from), 5)] = board[sq(rowOf(mv.from), 7)];
      board[sq(rowOf(mv.from), 7)] = null;
    } else { // queenside
      board[sq(rowOf(mv.from), 3)] = board[sq(rowOf(mv.from), 0)];
      board[sq(rowOf(mv.from), 0)] = null;
    }
  }
  var castling = { K: st.castling.K, Q: st.castling.Q, k: st.castling.k, q: st.castling.q };
  if (pieceType(piece) === 'K') {
    if (color === 'w') { castling.K = false; castling.Q = false; }
    else { castling.k = false; castling.q = false; }
  }
  if (mv.from === sq(7, 0) || mv.to === sq(7, 0)) castling.Q = false;
  if (mv.from === sq(7, 7) || mv.to === sq(7, 7)) castling.K = false;
  if (mv.from === sq(0, 0) || mv.to === sq(0, 0)) castling.q = false;
  if (mv.from === sq(0, 7) || mv.to === sq(0, 7)) castling.k = false;

  var halfmove = (pieceType(piece) === 'P' || captured) ? 0 : st.halfmove + 1;
  var ns = {
    board: board, turn: opposite(st.turn), castling: castling,
    ep: mv.isDouble ? sq(rowOf(mv.from) + (color === 'w' ? -1 : 1), fileOf(mv.from)) : null,
    halfmove: halfmove,
    fullmove: st.fullmove + (st.turn === 'b' ? 1 : 0),
    history: st.history
  };
  if (trackHistory) {
    ns.history = st.history.concat([positionKey(ns)]);
  }
  return ns;
}

function makeMove(st, mv) { return applyMove(st, mv, true); }

function pseudoMoves(st) {
  var moves = [];
  var board = st.board, turn = st.turn;
  var s, r, f, p, t, i, j, nr, nf, target;
  function push(from, to, extra) {
    var m = { from: from, to: to, piece: board[from], captured: board[to] || null };
    if (extra) for (var k in extra) m[k] = extra[k];
    moves.push(m);
  }
  for (s = 0; s < 64; s++) {
    p = board[s];
    if (!p || pieceColor(p) !== turn) continue;
    t = pieceType(p);
    r = rowOf(s); f = fileOf(s);
    if (t === 'P') {
      var dir = turn === 'w' ? -1 : 1;
      var startRow = turn === 'w' ? 6 : 1;
      var promoRow = turn === 'w' ? 0 : 7;
      var oneR = r + dir;
      if (onBoard(oneR, f) && !board[sq(oneR, f)]) {
        if (oneR === promoRow) {
          for (i = 0; i < PROMO_TYPES.length; i++) push(s, sq(oneR, f), { promotion: PROMO_TYPES[i] });
        } else {
          push(s, sq(oneR, f));
          var twoR = r + 2 * dir;
          if (r === startRow && !board[sq(twoR, f)]) push(s, sq(twoR, f), { isDouble: true });
        }
      }
      for (j = -1; j <= 1; j += 2) {
        var cf = f + j;
        if (!onBoard(oneR, cf)) continue;
        var cap = board[sq(oneR, cf)];
        if (cap && pieceColor(cap) !== turn) {
          if (oneR === promoRow) {
            for (i = 0; i < PROMO_TYPES.length; i++) push(s, sq(oneR, cf), { promotion: PROMO_TYPES[i] });
          } else push(s, sq(oneR, cf));
        } else if (st.ep !== null && st.ep !== undefined && sq(oneR, cf) === st.ep) {
          push(s, sq(oneR, cf), { isEnPassant: true, captured: turn === 'w' ? 'bP' : 'wP' });
        }
      }
    } else if (t === 'N' || t === 'K') {
      var offs = t === 'N' ? KNIGHT_OFF : KING_OFF;
      for (i = 0; i < offs.length; i++) {
        nr = r + offs[i][0]; nf = f + offs[i][1];
        if (!onBoard(nr, nf)) continue;
        target = board[sq(nr, nf)];
        if (!target || pieceColor(target) !== turn) push(s, sq(nr, nf));
      }
      if (t === 'K') {
        // Castling: king/rook unmoved (rights), squares empty, king not
        // in check and not passing through / landing in check.
        var kr = turn === 'w' ? 7 : 0;
        var rightsK = turn === 'w' ? st.castling.K : st.castling.k;
        var rightsQ = turn === 'w' ? st.castling.Q : st.castling.q;
        var kingSq = sq(kr, 4);
        if (s === kingSq && !isSquareAttacked(board, kingSq, opposite(turn))) {
          if (rightsK && board[sq(kr, 7)] === turn + 'R' &&
              !board[sq(kr, 5)] && !board[sq(kr, 6)] &&
              !isSquareAttacked(board, sq(kr, 5), opposite(turn)) &&
              !isSquareAttacked(board, sq(kr, 6), opposite(turn))) {
            push(s, sq(kr, 6), { isCastle: true });
          }
          if (rightsQ && board[sq(kr, 0)] === turn + 'R' &&
              !board[sq(kr, 3)] && !board[sq(kr, 2)] && !board[sq(kr, 1)] &&
              !isSquareAttacked(board, sq(kr, 3), opposite(turn)) &&
              !isSquareAttacked(board, sq(kr, 2), opposite(turn))) {
            push(s, sq(kr, 2), { isCastle: true });
          }
        }
      }
    } else {
      var dirs = t === 'B' ? DIAG_OFF : t === 'R' ? ORTH_OFF : DIAG_OFF.concat(ORTH_OFF);
      for (i = 0; i < dirs.length; i++) {
        nr = r + dirs[i][0]; nf = f + dirs[i][1];
        while (onBoard(nr, nf)) {
          target = board[sq(nr, nf)];
          if (!target) { push(s, sq(nr, nf)); }
          else {
            if (pieceColor(target) !== turn) push(s, sq(nr, nf));
            break;
          }
          nr += dirs[i][0]; nf += dirs[i][1];
        }
      }
    }
  }
  return moves;
}

function legalMoves(st) {
  var out = [];
  var pseudo = pseudoMoves(st);
  var i;
  for (i = 0; i < pseudo.length; i++) {
    var ns = applyMove(st, pseudo[i], false);
    // After the move it is the opponent's turn; the mover's king must not
    // be attacked by the side to move.
    if (!isCheck(ns, st.turn)) out.push(pseudo[i]);
  }
  return out;
}

function countPieces(st) {
  var n = 0, i;
  for (i = 0; i < 64; i++) if (st.board[i]) n++;
  return n;
}

function isInsufficientMaterial(st) {
  var pieces = [];
  var i;
  for (i = 0; i < 64; i++) if (st.board[i] && pieceType(st.board[i]) !== 'K') pieces.push({ sq: i, p: st.board[i] });
  if (pieces.length === 0) return true; // K vs K
  if (pieces.length === 1 && (pieces[0].p.charAt(1) === 'B' || pieces[0].p.charAt(1) === 'N')) return true; // K+B / K+N vs K
  if (pieces.length === 2 && pieces[0].p.charAt(1) === 'B' && pieces[1].p.charAt(1) === 'B' &&
      pieceColor(pieces[0].p) !== pieceColor(pieces[1].p)) {
    // K+B vs K+B on same-colour squares: no mate is possible.
    var c0 = (rowOf(pieces[0].sq) + fileOf(pieces[0].sq)) % 2;
    var c1 = (rowOf(pieces[1].sq) + fileOf(pieces[1].sq)) % 2;
    if (c0 === c1) return true;
  }
  return false;
}

function isThreefoldRepetition(st) {
  var key = positionKey(st);
  var n = 0, i;
  for (i = 0; i < st.history.length; i++) if (st.history[i] === key) n++;
  return n >= 3;
}

function isFiftyMove(st) { return st.halfmove >= 100; }
function isCheckmate(st) { return isCheck(st) && legalMoves(st).length === 0; }
function isStalemate(st) { return !isCheck(st) && legalMoves(st).length === 0; }
function isDraw(st) {
  return isStalemate(st) || isInsufficientMaterial(st) || isFiftyMove(st) || isThreefoldRepetition(st);
}
function gameStatus(st) {
  if (isCheckmate(st)) return { over: true, result: st.turn === 'w' ? 'black-wins' : 'white-wins', reason: 'checkmate' };
  if (isStalemate(st)) return { over: true, result: 'draw', reason: 'stalemate' };
  if (isInsufficientMaterial(st)) return { over: true, result: 'draw', reason: 'insufficient' };
  if (isFiftyMove(st)) return { over: true, result: 'draw', reason: 'fifty' };
  if (isThreefoldRepetition(st)) return { over: true, result: 'draw', reason: 'threefold' };
  return { over: false, result: null, reason: isCheck(st) ? 'check' : null };
}

/* Find a legal move by algebraic from/to (and optional promotion type). */
function findMove(st, from, to, promotion) {
  var f = indexFromAlgebraic(from), t = indexFromAlgebraic(to);
  var ms = legalMoves(st), i;
  for (i = 0; i < ms.length; i++) {
    if (ms[i].from === f && ms[i].to === t) {
      if (promotion) { if (ms[i].promotion === promotion) return ms[i]; }
      else if (!ms[i].promotion) return ms[i];
    }
  }
  return null;
}

function moveToString(mv) {
  if (!mv) return '';
  var s = algebraic(mv.from) + algebraic(mv.to);
  if (mv.promotion) s += mv.promotion.toLowerCase();
  return s;
}

/* ============================ EVALUATION ============================ */
/* Piece-square tables, written row 0 = rank 8 (top) to row 7 = rank 1,
   from White's point of view. Black mirrors them vertically. */
var PST = {
  P: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
  N: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
  B: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
  R: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
  Q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
  K: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20],
  KE: [-50,-40,-30,-20,-20,-30,-40,-50, -30,-20,-10,0,0,-10,-20,-30, -30,-10,20,30,30,20,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,20,30,30,20,-10,-30, -30,-30,0,0,0,0,-30,-30, -50,-30,-30,-30,-30,-30,-30,-50]
};

function evaluate(st) {
  var score = 0, i, p, t, c;
  var hasQueen = false;
  for (i = 0; i < 64; i++) if (st.board[i] && pieceType(st.board[i]) === 'Q') { hasQueen = true; break; }
  var endgame = !hasQueen;
  for (i = 0; i < 64; i++) {
    p = st.board[i];
    if (!p) continue;
    t = pieceType(p); c = pieceColor(p);
    var v = PIECE_VALUE[t];
    var table = t === 'K' ? (endgame ? PST.KE : PST.K) : PST[t];
    var pst = c === 'w' ? table[i] : table[(7 - rowOf(i)) * 8 + fileOf(i)];
    if (c === 'w') score += v + pst; else score -= v + pst;
  }
  return st.turn === 'w' ? score : -score;
}

/* ============================== SEARCH ============================== */
var MATE_SCORE = 100000;

function orderMoves(moves) {
  var i;
  for (i = 0; i < moves.length; i++) {
    var m = moves[i];
    var s = 0;
    if (m.captured) s += 10 * PIECE_VALUE[pieceType(m.captured)] - PIECE_VALUE[pieceType(m.piece)] / 10;
    if (m.promotion) s += 900 + PIECE_VALUE[m.promotion];
    m._ord = s;
  }
  moves.sort(function (a, b) { return b._ord - a._ord; });
  return moves;
}

function negamax(st, depth, alpha, beta, ply) {
  if (depth === 0) return evaluate(st);
  var moves = orderMoves(legalMoves(st));
  if (moves.length === 0) {
    if (isCheck(st)) return -MATE_SCORE + ply; // checkmated (sooner is worse)
    return 0; // stalemate
  }
  var best = -MATE_SCORE - 1000;
  var i, child, score;
  for (i = 0; i < moves.length; i++) {
    child = applyMove(st, moves[i], false);
    score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

function findBestMove(st, depthArg) {
  var moves = orderMoves(legalMoves(st));
  if (moves.length === 0) return null;
  var depth = depthArg || (countPieces(st) <= 10 ? 3 : 2);
  var best = null, bestScore = -MATE_SCORE - 10000, alpha = -MATE_SCORE - 10000;
  var i, child, score;
  for (i = 0; i < moves.length; i++) {
    child = applyMove(st, moves[i], false);
    score = -negamax(child, depth - 1, -MATE_SCORE - 10000, -alpha, 1);
    if (score > bestScore) { bestScore = score; best = moves[i]; }
    if (score > alpha) alpha = score;
  }
  return best;
}

/* ================================ UI ================================ */
/* Guarded: the engine above loads in Node without any DOM. */
/* Cburnett chess pieces (Wikimedia Commons, GFDL/BSD licensed) —
 * embedded inline so the game needs no network at runtime. */
var PIECE_SVG = {
  wK: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g fill=\"none\" fill-rule=\"evenodd\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.5\"><path stroke-linejoin=\"miter\" d=\"M22.5 11.63V6M20 8h5\"/><path fill=\"#fff\" stroke-linecap=\"butt\" stroke-linejoin=\"miter\" d=\"M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5\"/><path fill=\"#fff\" d=\"M12.5 37c5.5 3.5 14.5 3.5 20 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-2.5-7.5-12-10.5-16-4-3 6 6 10.5 6 10.5v7\"/><path d=\"M12.5 30c5.5-3 14.5-3 20 0m-20 3.5c5.5-3 14.5-3 20 0m-20 3.5c5.5-3 14.5-3 20 0\"/></g></svg>",
  wQ: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"fill:#ffffff;stroke:#000000;stroke-width:1.5;stroke-linejoin:round\"><path d=\"M 9,26 C 17.5,24.5 30,24.5 36,26 L 38.5,13.5 L 31,25 L 30.7,10.9 L 25.5,24.5 L 22.5,10 L 19.5,24.5 L 14.3,10.9 L 14,25 L 6.5,13.5 L 9,26 z\"/><path d=\"M 9,26 C 9,28 10.5,28 11.5,30 C 12.5,31.5 12.5,31 12,33.5 C 10.5,34.5 11,36 11,36 C 9.5,37.5 11,38.5 11,38.5 C 17.5,39.5 27.5,39.5 34,38.5 C 34,38.5 35.5,37.5 34,36 C 34,36 34.5,34.5 33,33.5 C 32.5,31 32.5,31.5 33.5,30 C 34.5,28 36,28 36,26 C 27.5,24.5 17.5,24.5 9,26 z\"/><path d=\"M 11.5,30 C 15,29 30,29 33.5,30\" style=\"fill:none\"/><path d=\"M 12,33.5 C 18,32.5 27,32.5 33,33.5\" style=\"fill:none\"/><circle cx=\"6\" cy=\"12\" r=\"2\" /><circle cx=\"14\" cy=\"9\" r=\"2\" /><circle cx=\"22.5\" cy=\"8\" r=\"2\" /><circle cx=\"31\" cy=\"9\" r=\"2\" /><circle cx=\"39\" cy=\"12\" r=\"2\" /></g></svg>",
  wR: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:#ffffff; fill-opacity:1; fill-rule:evenodd; stroke:#000000; stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round;stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.3)\"><path\n      d=\"M 9,39 L 36,39 L 36,36 L 9,36 L 9,39 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 12,36 L 12,32 L 33,32 L 33,36 L 12,36 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 11,14 L 11,9 L 15,9 L 15,11 L 20,11 L 20,9 L 25,9 L 25,11 L 30,11 L 30,9 L 34,9 L 34,14\"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 34,14 L 31,17 L 14,17 L 11,14\" /><path\n      d=\"M 31,17 L 31,29.5 L 14,29.5 L 14,17\"\n      style=\"stroke-linecap:butt; stroke-linejoin:miter;\" /><path\n      d=\"M 31,29.5 L 32.5,32 L 12.5,32 L 14,29.5\" /><path\n      d=\"M 11,14 L 34,14\"\n      style=\"fill:none; stroke:#000000; stroke-linejoin:miter;\" /></g></svg>",
  wB: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:none; fill-rule:evenodd; fill-opacity:1; stroke:#000000; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.6)\"><g style=\"fill:#ffffff; stroke:#000000; stroke-linecap:butt;\"><path d=\"M 9,36 C 12.39,35.03 19.11,36.43 22.5,34 C 25.89,36.43 32.61,35.03 36,36 C 36,36 37.65,36.54 39,38 C 38.32,38.97 37.35,38.99 36,38.5 C 32.61,37.53 25.89,38.96 22.5,37.5 C 19.11,38.96 12.39,37.53 9,38.5 C 7.65,38.99 6.68,38.97 6,38 C 7.35,36.54 9,36 9,36 z\"/><path d=\"M 15,32 C 17.5,34.5 27.5,34.5 30,32 C 30.5,30.5 30,30 30,30 C 30,27.5 27.5,26 27.5,26 C 33,24.5 33.5,14.5 22.5,10.5 C 11.5,14.5 12,24.5 17.5,26 C 17.5,26 15,27.5 15,30 C 15,30 14.5,30.5 15,32 z\"/><path d=\"M 25 8 A 2.5 2.5 0 1 1  20,8 A 2.5 2.5 0 1 1  25 8 z\"/></g><path d=\"M 17.5,26 L 27.5,26 M 15,30 L 30,30 M 22.5,15.5 L 22.5,20.5 M 20,18 L 25,18\" style=\"fill:none; stroke:#000000; stroke-linejoin:miter;\"/></g></svg>",
  wN: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:none; fill-opacity:1; fill-rule:evenodd; stroke:#000000; stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round;stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.3)\"><path\n      d=\"M 22,10 C 32.5,11 38.5,18 38,39 L 15,39 C 15,30 25,32.5 23,18\"\n      style=\"fill:#ffffff; stroke:#000000;\" /><path\n      d=\"M 24,18 C 24.38,20.91 18.45,25.37 16,27 C 13,29 13.18,31.34 11,31 C 9.958,30.06 12.41,27.96 11,28 C 10,28 11.19,29.23 10,30 C 9,30 5.997,31 6,26 C 6,24 12,14 12,14 C 12,14 13.89,12.1 14,10.5 C 13.27,9.506 13.5,8.5 13.5,7.5 C 14.5,6.5 16.5,10 16.5,10 L 18.5,10 C 18.5,10 19.28,8.008 21,7 C 22,7 22,10 22,10\"\n      style=\"fill:#ffffff; stroke:#000000;\" /><path\n      d=\"M 9.5 25.5 A 0.5 0.5 0 1 1 8.5,25.5 A 0.5 0.5 0 1 1 9.5 25.5 z\"\n      style=\"fill:#000000; stroke:#000000;\" /><path\n      d=\"M 15 15.5 A 0.5 1.5 0 1 1  14,15.5 A 0.5 1.5 0 1 1  15 15.5 z\"\n      transform=\"matrix(0.866,0.5,-0.5,0.866,9.693,-5.173)\"\n      style=\"fill:#000000; stroke:#000000;\" /></g></svg>",
  wP: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><path d=\"m 22.5,9 c -2.21,0 -4,1.79 -4,4 0,0.89 0.29,1.71 0.78,2.38 C 17.33,16.5 16,18.59 16,21 c 0,2.03 0.94,3.84 2.41,5.03 C 15.41,27.09 11,31.58 11,39.5 H 34 C 34,31.58 29.59,27.09 26.59,26.03 28.06,24.84 29,23.03 29,21 29,18.59 27.67,16.5 25.72,15.38 26.21,14.71 26.5,13.89 26.5,13 c 0,-2.21 -1.79,-4 -4,-4 z\" style=\"opacity:1; fill:#ffffff; fill-opacity:1; fill-rule:nonzero; stroke:#000000; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:miter; stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\"/></svg>",
  bK: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"fill:none; fill-opacity:1; fill-rule:evenodd; stroke:#000000; stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round;stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\"><path d=\"M 22.5,11.63 L 22.5,6\" style=\"fill:none; stroke:#000000; stroke-linejoin:miter;\" id=\"path6570\"/><path d=\"M 22.5,25 C 22.5,25 27,17.5 25.5,14.5 C 25.5,14.5 24.5,12 22.5,12 C 20.5,12 19.5,14.5 19.5,14.5 C 18,17.5 22.5,25 22.5,25\" style=\"fill:#000000;fill-opacity:1; stroke-linecap:butt; stroke-linejoin:miter;\"/><path d=\"M 12.5,37 C 18,40.5 27,40.5 32.5,37 L 32.5,30 C 32.5,30 41.5,25.5 38.5,19.5 C 34.5,13 25,16 22.5,23.5 L 22.5,27 L 22.5,23.5 C 20,16 10.5,13 6.5,19.5 C 3.5,25.5 12.5,30 12.5,30 L 12.5,37\" style=\"fill:#000000; stroke:#000000;\"/><path d=\"M 20,8 L 25,8\" style=\"fill:none; stroke:#000000; stroke-linejoin:miter;\"/><path d=\"M 32,29.5 C 32,29.5 40.5,25.5 38.03,19.85 C 34.15,14 25,18 22.5,24.5 L 22.5,26.6 L 22.5,24.5 C 20,18 10.85,14 6.97,19.85 C 4.5,25.5 13,29.5 13,29.5\" style=\"fill:none; stroke:#ffffff;\"/><path d=\"M 12.5,30 C 18,27 27,27 32.5,30 M 12.5,33.5 C 18,30.5 27,30.5 32.5,33.5 M 12.5,37 C 18,34 27,34 32.5,37\" style=\"fill:none; stroke:#ffffff;\"/></g></svg>",
  bQ: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"fill:#000000;stroke:#000000;stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round\"><path d=\"M 9,26 C 17.5,24.5 30,24.5 36,26 L 38.5,13.5 L 31,25 L 30.7,10.9 L 25.5,24.5 L 22.5,10 L 19.5,24.5 L 14.3,10.9 L 14,25 L 6.5,13.5 L 9,26 z\"\n    style=\"stroke-linecap:butt;fill:#000000\" /><path d=\"m 9,26 c 0,2 1.5,2 2.5,4 1,1.5 1,1 0.5,3.5 -1.5,1 -1,2.5 -1,2.5 -1.5,1.5 0,2.5 0,2.5 6.5,1 16.5,1 23,0 0,0 1.5,-1 0,-2.5 0,0 0.5,-1.5 -1,-2.5 -0.5,-2.5 -0.5,-2 0.5,-3.5 1,-2 2.5,-2 2.5,-4 -8.5,-1.5 -18.5,-1.5 -27,0 z\" /><path d=\"M 11.5,30 C 15,29 30,29 33.5,30\" /><path d=\"m 12,33.5 c 6,-1 15,-1 21,0\" /><circle cx=\"6\" cy=\"12\" r=\"2\" /><circle cx=\"14\" cy=\"9\" r=\"2\" /><circle cx=\"22.5\" cy=\"8\" r=\"2\" /><circle cx=\"31\" cy=\"9\" r=\"2\" /><circle cx=\"39\" cy=\"12\" r=\"2\" /><path d=\"M 11,38.5 A 35,35 1 0 0 34,38.5\"\n    style=\"fill:none; stroke:#000000;stroke-linecap:butt;\" /><g style=\"fill:none; stroke:#ffffff;\"><path d=\"M 11,29 A 35,35 1 0 1 34,29\" /><path d=\"M 12.5,31.5 L 32.5,31.5\" /><path d=\"M 11.5,34.5 A 35,35 1 0 0 33.5,34.5\" /><path d=\"M 10.5,37.5 A 35,35 1 0 0 34.5,37.5\" /></g></g></svg>",
  bR: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:#000000; fill-opacity:1; fill-rule:evenodd; stroke:#000000; stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round;stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.3)\"><path\n      d=\"M 9,39 L 36,39 L 36,36 L 9,36 L 9,39 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 12.5,32 L 14,29.5 L 31,29.5 L 32.5,32 L 12.5,32 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 12,36 L 12,32 L 33,32 L 33,36 L 12,36 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 14,29.5 L 14,16.5 L 31,16.5 L 31,29.5 L 14,29.5 z \"\n      style=\"stroke-linecap:butt;stroke-linejoin:miter;\" /><path\n      d=\"M 14,16.5 L 11,14 L 34,14 L 31,16.5 L 14,16.5 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 11,14 L 11,9 L 15,9 L 15,11 L 20,11 L 20,9 L 25,9 L 25,11 L 30,11 L 30,9 L 34,9 L 34,14 L 11,14 z \"\n      style=\"stroke-linecap:butt;\" /><path\n      d=\"M 12,35.5 L 33,35.5 L 33,35.5\"\n      style=\"fill:none; stroke:#ffffff; stroke-width:1; stroke-linejoin:miter;\" /><path\n      d=\"M 13,31.5 L 32,31.5\"\n      style=\"fill:none; stroke:#ffffff; stroke-width:1; stroke-linejoin:miter;\" /><path\n      d=\"M 14,29.5 L 31,29.5\"\n      style=\"fill:none; stroke:#ffffff; stroke-width:1; stroke-linejoin:miter;\" /><path\n      d=\"M 14,16.5 L 31,16.5\"\n      style=\"fill:none; stroke:#ffffff; stroke-width:1; stroke-linejoin:miter;\" /><path\n      d=\"M 11,14 L 34,14\"\n      style=\"fill:none; stroke:#ffffff; stroke-width:1; stroke-linejoin:miter;\" /></g></svg>",
  bB: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:none; fill-rule:evenodd; fill-opacity:1; stroke:#000000; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.6)\"><g style=\"fill:#000000; stroke:#000000; stroke-linecap:butt;\"><path d=\"M 9,36 C 12.39,35.03 19.11,36.43 22.5,34 C 25.89,36.43 32.61,35.03 36,36 C 36,36 37.65,36.54 39,38 C 38.32,38.97 37.35,38.99 36,38.5 C 32.61,37.53 25.89,38.96 22.5,37.5 C 19.11,38.96 12.39,37.53 9,38.5 C 7.65,38.99 6.68,38.97 6,38 C 7.35,36.54 9,36 9,36 z\"/><path d=\"M 15,32 C 17.5,34.5 27.5,34.5 30,32 C 30.5,30.5 30,30 30,30 C 30,27.5 27.5,26 27.5,26 C 33,24.5 33.5,14.5 22.5,10.5 C 11.5,14.5 12,24.5 17.5,26 C 17.5,26 15,27.5 15,30 C 15,30 14.5,30.5 15,32 z\"/><path d=\"M 25 8 A 2.5 2.5 0 1 1  20,8 A 2.5 2.5 0 1 1  25 8 z\"/></g><path d=\"M 17.5,26 L 27.5,26 M 15,30 L 30,30 M 22.5,15.5 L 22.5,20.5 M 20,18 L 25,18\" style=\"fill:none; stroke:#ffffff; stroke-linejoin:miter;\"/></g></svg>",
  bN: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><g style=\"opacity:1; fill:none; fill-opacity:1; fill-rule:evenodd; stroke:#000000; stroke-width:1.5; stroke-linecap:round;stroke-linejoin:round;stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\" transform=\"translate(0,0.3)\"><path\n      d=\"M 22,10 C 32.5,11 38.5,18 38,39 L 15,39 C 15,30 25,32.5 23,18\"\n      style=\"fill:#000000; stroke:#000000;\" /><path\n      d=\"M 24,18 C 24.38,20.91 18.45,25.37 16,27 C 13,29 13.18,31.34 11,31 C 9.958,30.06 12.41,27.96 11,28 C 10,28 11.19,29.23 10,30 C 9,30 5.997,31 6,26 C 6,24 12,14 12,14 C 12,14 13.89,12.1 14,10.5 C 13.27,9.506 13.5,8.5 13.5,7.5 C 14.5,6.5 16.5,10 16.5,10 L 18.5,10 C 18.5,10 19.28,8.008 21,7 C 22,7 22,10 22,10\"\n      style=\"fill:#000000; stroke:#000000;\" /><path\n      d=\"M 9.5 25.5 A 0.5 0.5 0 1 1 8.5,25.5 A 0.5 0.5 0 1 1 9.5 25.5 z\"\n      style=\"fill:#ffffff; stroke:#ffffff;\" /><path\n      d=\"M 15 15.5 A 0.5 1.5 0 1 1  14,15.5 A 0.5 1.5 0 1 1  15 15.5 z\"\n      transform=\"matrix(0.866,0.5,-0.5,0.866,9.693,-5.173)\"\n      style=\"fill:#ffffff; stroke:#ffffff;\" /><path\n      d=\"M 24.55,10.4 L 24.1,11.85 L 24.6,12 C 27.75,13 30.25,14.49 32.5,18.75 C 34.75,23.01 35.75,29.06 35.25,39 L 35.2,39.5 L 37.45,39.5 L 37.5,39 C 38,28.94 36.62,22.15 34.25,17.66 C 31.88,13.17 28.46,11.02 25.06,10.5 L 24.55,10.4 z \"\n      style=\"fill:#ffffff; stroke:none;\" /></g></svg>",
  bP: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 45 45\"><path d=\"m 22.5,9 c -2.21,0 -4,1.79 -4,4 0,0.89 0.29,1.71 0.78,2.38 C 17.33,16.5 16,18.59 16,21 c 0,2.03 0.94,3.84 2.41,5.03 C 15.41,27.09 11,31.58 11,39.5 H 34 C 34,31.58 29.59,27.09 26.59,26.03 28.06,24.84 29,23.03 29,21 29,18.59 27.67,16.5 25.72,15.38 26.21,14.71 26.5,13.89 26.5,13 c 0,-2.21 -1.79,-4 -4,-4 z\" style=\"opacity:1; fill:#000000; fill-opacity:1; fill-rule:nonzero; stroke:#000000; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:miter; stroke-miterlimit:4; stroke-dasharray:none; stroke-opacity:1;\"/></svg>"
};
var PIECE_NAME = { Q: 'وزير', R: 'رخ', B: 'فيل', N: 'حصان', K: 'ملك', P: 'بيدق' };
var CSS = [
'.ch-wrap{direction:rtl;max-width:360px;margin:0;margin-inline-start:auto;padding:12px;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#123;background:#fff}',
'.ch-wrap *{box-sizing:border-box}',
'.ch-title{margin:0 0 2px;font-size:22px;color:#0e7a6b}',
'.ch-sub{margin:0 0 10px;font-size:13px;color:#5a6b68}',
'.ch-card{background:#fff;border:1px solid #d9e8e4;border-radius:14px;padding:10px;margin-bottom:10px;box-shadow:0 1px 4px rgba(14,122,107,.08)}',
'.ch-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
'.ch-label{font-size:13px;font-weight:700;color:#0e7a6b}',
'.ch-btn{border:1px solid #0e7a6b;background:#fff;color:#0e7a6b;border-radius:14px;padding:8px 12px;font-size:14px;cursor:pointer;font-family:inherit}',
'.ch-btn:hover{background:#e6f4f1}',
'.ch-btn.ch-on{background:#0e7a6b;color:#fff}',
'.ch-btn.ch-primary{background:#0e7a6b;color:#fff}',
'.ch-btn.ch-ghost{border-color:#c4d6d1;color:#456}',
'.ch-status{font-size:15px;font-weight:700;text-align:center;padding:8px;border-radius:14px;background:#eef7f5;color:#0b5a4f;margin-bottom:10px;height:58px;overflow:hidden;display:flex;align-items:center;justify-content:center}',
'.ch-status.ch-over{background:#fff3e0;color:#8a4b00}',
'.ch-board{direction:ltr;width:100%;aspect-ratio:1/1;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);border:3px solid #0e7a6b;border-radius:14px;overflow:hidden;touch-action:manipulation}',
'.ch-sq{border:0;padding:0;display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer;font-family:inherit;line-height:1}',
'.ch-sq.ch-light{background:#f0d9b5}',
'.ch-sq.ch-dark{background:#b58863}',
'.ch-sq.ch-last{background:#cdd26a !important}',
'.ch-sq.ch-sel{background:#7fb069 !important}',
'.ch-sq.ch-legal::after{content:"";position:absolute;width:26%;height:26%;border-radius:50%;background:rgba(14,122,107,.55)}',
'.ch-sq.ch-legal-cap::after{content:"";position:absolute;inset:6%;border-radius:50%;border:4px solid rgba(178,34,34,.65);background:transparent;width:auto;height:auto}',
'.ch-pc{display:flex;align-items:center;justify-content:center;width:100%;height:100%;pointer-events:none;user-select:none}',
'.ch-pc svg{width:94%;height:94%;display:block}',
'.ch-cap-pc{display:inline-block;vertical-align:middle}',
'.ch-cap-pc svg{width:22px;height:22px;display:block}',
'.ch-promo-pc{display:block}',
'.ch-promo-pc svg{width:46px;height:46px;display:block;margin:0 auto}',
'.ch-coord{position:absolute;font-size:9px;font-weight:700;pointer-events:none;opacity:.75}',
'.ch-coord.ch-cr{top:2px;right:3px}',
'.ch-coord.ch-cf{bottom:2px;left:3px}',
'.ch-light .ch-coord{color:#b58863}',
'.ch-dark .ch-coord{color:#f0d9b5}',
'.ch-cap{font-size:20px;line-height:1.4;min-height:26px}',
'.ch-cap-w,.ch-cap-b{height:56px;overflow:hidden}',
'.ch-cap .ch-diff{font-size:13px;font-weight:700;color:#0e7a6b}',
'.ch-cap-lbl{font-size:12px;color:#5a6b68;font-weight:700}',
'.ch-rules{font-size:14px;line-height:1.9;color:#234}',
'.ch-rules h3{margin:6px 0 2px;color:#0e7a6b;font-size:15px}',
'.ch-rules ul{margin:4px 0;padding-right:18px}',
'.ch-promo{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}',
'.ch-promo-box{background:#fff;border-radius:14px;padding:16px;max-width:340px;width:100%;text-align:center}',
'.ch-promo-box h3{margin:0 0 10px;color:#0e7a6b}',
'.ch-promo-btns{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}',
'.ch-promo-btns .ch-btn{font-size:26px;padding:10px 14px;line-height:1}',
'.ch-promo-btns .ch-btn span{display:block;font-size:12px;margin-top:4px}',
'@media (max-width:380px){.ch-card{padding:8px}.ch-title{font-size:20px}.ch-status{font-size:14px;height:54px}}'
].join('\n');

var active = null;

function clearTimer() { if (active && active.cpuTimer) { clearTimeout(active.cpuTimer); active.cpuTimer = null; } }

function renderAll() {
  if (!active) return;
  var a = active;
  // Board
  var flipped = a.mode === 'cpu' ? a.humanColor === 'b' : false;
  var html = '';
  var r, f, dr, df, s, piece, cls, coord;
  for (dr = 0; dr < 8; dr++) {
    for (df = 0; df < 8; df++) {
      r = flipped ? 7 - dr : dr;
      f = flipped ? 7 - df : df;
      s = sq(r, f);
      piece = a.state.board[s];
      cls = 'ch-sq ' + (((r + f) % 2 === 0) ? 'ch-light' : 'ch-dark');
      if (a.lastMove && (s === a.lastMove.from || s === a.lastMove.to)) cls += ' ch-last';
      if (a.selected === s) cls += ' ch-sel';
      var dest = null;
      if (a.selectedMoves) {
        for (var i = 0; i < a.selectedMoves.length; i++) if (a.selectedMoves[i].to === s) dest = a.selectedMoves[i];
      }
      if (dest) cls += dest.captured ? ' ch-legal-cap' : ' ch-legal';
      html += '<button type="button" class="' + cls + '" data-sq="' + s + '" aria-label="' + algebraic(s) + '">';
      coord = '';
      if (df === 0) coord += '<span class="ch-coord ch-cr">' + (8 - r) + '</span>';
      if (dr === 7) coord += '<span class="ch-coord ch-cf">' + FILES[f] + '</span>';
      html += coord;
      if (piece) html += '<span class="ch-pc">' + PIECE_SVG[piece] + '</span>';
      html += '</button>';
    }
  }
  a.boardEl.innerHTML = html;
  // Captured pieces
  var init = { P: 8, N: 2, B: 2, R: 2, Q: 1 };
  var counts = { w: { P: 0, N: 0, B: 0, R: 0, Q: 0 }, b: { P: 0, N: 0, B: 0, R: 0, Q: 0 } };
  var i, p;
  for (i = 0; i < 64; i++) {
    p = a.state.board[i];
    if (p && pieceType(p) !== 'K') counts[pieceColor(p)][pieceType(p)]++;
  }
  function capturedHtml(byColor, victimColor) {
    var out = '', order = ['Q', 'R', 'B', 'N', 'P'], missingVal = 0, v;
    for (var k = 0; k < order.length; k++) {
      v = init[order[k]] - counts[victimColor][order[k]];
      for (var n = 0; n < v; n++) out += '<span class="ch-cap-pc">' + PIECE_SVG[victimColor + order[k]] + '</span>';
      missingVal += v * PIECE_VALUE[order[k]];
    }
    var myVal = 0;
    for (var k2 = 0; k2 < order.length; k2++) myVal += (init[order[k2]] - counts[byColor][order[k2]]) * PIECE_VALUE[order[k2]];
    var diff = missingVal - myVal;
    if (diff > 0) out += ' <span class="ch-diff">+' + Math.round(diff / 100) + '</span>';
    return out || '—';
  }
  a.capWEl.innerHTML = '<span class="ch-cap-lbl">قطع أكلها الأبيض: </span><span class="ch-cap">' + capturedHtml('w', 'b') + '</span>';
  a.capBEl.innerHTML = '<span class="ch-cap-lbl">قطع أكلها الأسود: </span><span class="ch-cap">' + capturedHtml('b', 'w') + '</span>';
  // Status
  var st = gameStatus(a.state);
  var statusEl = a.statusEl;
  var txt;
  if (st.over) {
    statusEl.classList.add('ch-over');
    if (st.reason === 'checkmate') txt = 'كش مات! فاز ' + (st.result === 'white-wins' ? 'الأبيض' : 'الأسود');
    else if (st.reason === 'stalemate') txt = 'تعادل — جماد (ستيل ميت)، لا توجد نقلات قانونية';
    else if (st.reason === 'insufficient') txt = 'تعادل — القطع المتبقية غير كافية لكش مات';
    else if (st.reason === 'fifty') txt = 'تعادل — قاعدة الخمسين نقلة';
    else txt = 'تعادل — تكرار نفس الوضع ثلاث مرات';
  } else {
    statusEl.classList.remove('ch-over');
    var side = a.state.turn === 'w' ? 'الأبيض' : 'الأسود';
    txt = 'دور ' + side;
    if (a.mode === 'cpu') {
      txt += a.state.turn === a.humanColor ? ' — دورك' : ' — الكمبيوتر يفكر…';
    }
    if (st.reason === 'check') txt += ' — كش!';
  }
  statusEl.textContent = txt;
  // Mode / side buttons
  var btns = a.el.querySelectorAll('[data-mode]');
  for (var b = 0; b < btns.length; b++) btns[b].classList.toggle('ch-on', btns[b].getAttribute('data-mode') === a.mode);
  var sbtns = a.el.querySelectorAll('[data-side]');
  for (var c = 0; c < sbtns.length; c++) sbtns[c].classList.toggle('ch-on', sbtns[c].getAttribute('data-side') === a.humanColor);
  a.sideRow.style.display = a.mode === 'cpu' ? '' : 'none';
  // Promotion overlay
  if (a.pendingPromo) {
    var col = a.pendingPromo.color;
    a.promoEl.style.display = 'flex';
    var pb = a.promoEl.querySelectorAll('[data-promo]');
    for (var d = 0; d < pb.length; d++) {
      var pt = pb[d].getAttribute('data-promo');
      pb[d].innerHTML = '<span class="ch-promo-pc">' + PIECE_SVG[col + pt] + '</span><span>' + PIECE_NAME[pt] + '</span>';
    }
  } else {
    a.promoEl.style.display = 'none';
  }
}

function resetGame() {
  if (!active) return;
  clearTimer();
  active.state = initialPosition();
  active.selected = null;
  active.selectedMoves = null;
  active.lastMove = null;
  active.pendingPromo = null;
  renderAll();
  maybeCpuMove();
}

function maybeCpuMove() {
  if (!active || active.mode !== 'cpu') return;
  if (gameStatus(active.state).over) return;
  if (active.state.turn === active.humanColor) return;
  renderAll();
  clearTimer();
  active.cpuTimer = setTimeout(function () {
    if (!active) return;
    active.cpuTimer = null;
    var mv = findBestMove(active.state);
    if (!mv) { renderAll(); return; }
    active.state = makeMove(active.state, mv);
    active.lastMove = mv;
    active.selected = null;
    active.selectedMoves = null;
    renderAll();
  }, 60);
}

function doMove(mv) {
  if (!active) return;
  active.state = makeMove(active.state, mv);
  active.lastMove = mv;
  active.selected = null;
  active.selectedMoves = null;
  active.pendingPromo = null;
  renderAll();
  maybeCpuMove();
}

function onSquare(s) {
  if (!active) return;
  if (gameStatus(active.state).over) return;
  if (active.pendingPromo) return;
  if (active.mode === 'cpu' && active.state.turn !== active.humanColor) return;
  var piece = active.state.board[s];
  // Tap a legal destination to move.
  if (active.selected !== null && active.selectedMoves) {
    for (var i = 0; i < active.selectedMoves.length; i++) {
      if (active.selectedMoves[i].to === s) {
        var mv = active.selectedMoves[i];
        if (mv.promotion) {
          active.pendingPromo = { from: mv.from, to: mv.to, color: active.state.turn, moves: active.selectedMoves };
          renderAll();
          return;
        }
        doMove(mv);
        return;
      }
    }
  }
  // Tap own piece to select it (or re-select); tap elsewhere to deselect.
  if (piece && pieceColor(piece) === active.state.turn) {
    if (active.selected === s) { active.selected = null; active.selectedMoves = null; }
    else {
      active.selected = s;
      var all = legalMoves(active.state);
      active.selectedMoves = [];
      for (var j = 0; j < all.length; j++) if (all[j].from === s) active.selectedMoves.push(all[j]);
    }
    renderAll();
  } else {
    active.selected = null; active.selectedMoves = null;
    renderAll();
  }
}

function onClick(ev) {
  if (!active) return;
  var t = ev.target;
  if (!t || !t.closest) return;
  var sqEl = t.closest('.ch-sq');
  if (sqEl) { onSquare(parseInt(sqEl.getAttribute('data-sq'), 10)); return; }
  var promoBtn = t.closest('[data-promo]');
  if (promoBtn && active.pendingPromo) {
    var pt = promoBtn.getAttribute('data-promo');
    var cand = null;
    for (var i = 0; i < active.pendingPromo.moves.length; i++) {
      var m = active.pendingPromo.moves[i];
      if (m.to === active.pendingPromo.to && m.promotion === pt) cand = m;
    }
    if (cand) doMove(cand);
    else { active.pendingPromo = null; renderAll(); }
    return;
  }
  var cancelBtn = t.closest('[data-action="promo-cancel"]');
  if (cancelBtn) { active.pendingPromo = null; active.selected = null; active.selectedMoves = null; renderAll(); return; }
  var actEl = t.closest('[data-action]');
  if (actEl) {
    var act = actEl.getAttribute('data-action');
    if (act === 'new') resetGame();
    else if (act === 'rules') {
      var r = active.rulesEl;
      r.style.display = r.style.display === 'none' ? '' : 'none';
    } else if (act === 'exit') {
      var cb = active.onExit;
      unmount();
      if (typeof cb === 'function') cb();
    }
    return;
  }
  var modeEl = t.closest('[data-mode]');
  if (modeEl) {
    var m = modeEl.getAttribute('data-mode');
    if (m !== active.mode) { active.mode = m; resetGame(); }
    return;
  }
  var sideEl = t.closest('[data-side]');
  if (sideEl) {
    var sd = sideEl.getAttribute('data-side');
    if (sd !== active.humanColor) { active.humanColor = sd; resetGame(); }
    return;
  }
}

function mount(el, opts) {
  if (typeof document === 'undefined' || !el) return;
  if (active) unmount();
  opts = opts || {};
  var mode = opts.mode === '2p' ? '2p' : 'cpu';
  active = {
    el: el,
    mode: mode,
    humanColor: opts.side === 'b' ? 'b' : 'w',
    onExit: typeof opts.onExit === 'function' ? opts.onExit : null,
    state: initialPosition(),
    selected: null, selectedMoves: null, lastMove: null,
    pendingPromo: null, cpuTimer: null
  };
  el.innerHTML =
    '<div class="ch-wrap">' +
    '<style>' + CSS + '</style>' +
    '<h2 class="ch-title">شطرنج</h2>' +
    '<p class="ch-sub">العب ضد الكمبيوتر أو مع صديق على نفس الموبايل. اضغط على قطعة لعرض نقلاتها، ثم اضغط على المربع المطلوب.</p>' +
    '<div class="ch-card"><div class="ch-row">' +
    '<span class="ch-label">نمط اللعب:</span>' +
    '<button type="button" class="ch-btn" data-mode="cpu">ضد الكمبيوتر</button>' +
    '<button type="button" class="ch-btn" data-mode="2p">لاعبان على نفس الموبايل</button>' +
    '</div><div class="ch-row" data-siderow style="margin-top:8px">' +
    '<span class="ch-label">العب بـ:</span>' +
    '<button type="button" class="ch-btn" data-side="w">العب بالأبيض</button>' +
    '<button type="button" class="ch-btn" data-side="b">العب بالأسود</button>' +
    '</div></div>' +
    '<div class="ch-status"></div>' +
    '<div class="ch-board" role="grid" aria-label="رقعة الشطرنج"></div>' +
    '<div class="ch-card" style="margin-top:10px"><div class="ch-cap-w"></div><div class="ch-cap-b"></div></div>' +
    '<div class="ch-row" style="margin-bottom:10px">' +
    '<button type="button" class="ch-btn ch-primary" data-action="new">لعبة جديدة</button>' +
    '<button type="button" class="ch-btn" data-action="rules">ازاي تلعب؟</button>' +
    '<button type="button" class="ch-btn ch-ghost" data-action="exit">رجوع</button>' +
    '</div>' +
    '<div class="ch-card ch-rules" style="display:none">' +
    '<h3>قواعد اللعب باختصار</h3>' +
    '<ul>' +
    '<li>الأبيض يبدأ دائماً. اضغط على قطعة من قطعك لعرض النقلات القانونية، ثم اضغط على مربع أخضر للتحرك.</li>' +
    '<li>البيدق يتحرك للأمام مربعاً واحداً، ويمكنه التحرك مربعين من مكانه الأول، ويأكل بشكل مائل. عند وصوله لآخر صف تختار قطعة للترقية: وزير أو رخ أو فيل أو حصان.</li>' +
    '<li>الأكل بالتجاوز (الأكل بالمرور): إذا تحرك بيدق الخصم مربعين بجانب بيدقك، يمكنك أكله كأنه تحرك مربعاً واحداً، في النقلة التالية فقط.</li>' +
    '<li>التبييت: الملك والرخ لم يتحركا من قبل، والمربعات بينهما فارغة، والملك ليس في كش ولا يمر عبر مربع مهدد. اضغط على الملك ثم على مربع التبييت.</li>' +
    '<li>الحصان يتحرك على شكل حرف L ويقفز فوق القطع. الفيل مائل، الرخ مستقيم، الوزير يجمعهما، والملك مربع واحد في أي اتجاه.</li>' +
    '<li>كش: الملك مهدد. كش مات: الملك في كش ولا توجد نقلة قانونية تنقذه — ويفوز الطرف الآخر.</li>' +
    '<li>التعادل يكون بالجماد (لا نقلات قانونية دون كش)، أو بقطع غير كافية لكش مات، أو بتكرار نفس الوضع ثلاث مرات، أو بعد 50 نقلة دون أكل بيدق أو تحريك بيدق.</li>' +
    '</ul></div>' +
    '<div class="ch-promo" style="display:none"><div class="ch-promo-box">' +
    '<h3>اختر قطعة الترقية</h3><div class="ch-promo-btns">' +
    '<button type="button" class="ch-btn" data-promo="Q"></button>' +
    '<button type="button" class="ch-btn" data-promo="R"></button>' +
    '<button type="button" class="ch-btn" data-promo="B"></button>' +
    '<button type="button" class="ch-btn" data-promo="N"></button>' +
    '</div><div style="margin-top:12px"><button type="button" class="ch-btn ch-ghost" data-action="promo-cancel">إلغاء</button></div>' +
    '</div></div>' +
    '</div>';
  active.statusEl = el.querySelector('.ch-status');
  active.boardEl = el.querySelector('.ch-board');
  active.capWEl = el.querySelector('.ch-cap-w');
  active.capBEl = el.querySelector('.ch-cap-b');
  active.rulesEl = el.querySelector('.ch-rules');
  active.promoEl = el.querySelector('.ch-promo');
  active.sideRow = el.querySelector('[data-siderow]');
  active.handler = onClick;
  el.addEventListener('click', active.handler);
  renderAll();
  maybeCpuMove();
}

function unmount() {
  if (!active) return;
  clearTimer();
  var el = active.el, handler = active.handler;
  active = null;
  if (el) {
    if (handler) el.removeEventListener('click', handler);
    el.innerHTML = '';
  }
}

if (typeof window !== 'undefined') {
  window.CafeGames = window.CafeGames || {};
  window.CafeGames.chess = {
    title: 'شطرنج',
    desc: 'العب الشطرنج ضد الكمبيوتر أو مع صديق على نفس الموبايل، بكل القواعد: التبييت والأكل بالتجاوز والترقية.',
    modes: ['cpu', '2p'],
    mount: mount,
    unmount: unmount
  };
}

/* Node export (pure engine, testable without a DOM). Lives inside the IIFE
   so it can reach the engine functions; guarded so browsers ignore it. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    initialPosition: initialPosition,
    legalMoves: legalMoves,
    pseudoMoves: pseudoMoves,
    makeMove: makeMove,
    applyMove: applyMove,
    findMove: findMove,
    isCheck: isCheck,
    isCheckmate: isCheckmate,
    isStalemate: isStalemate,
    isDraw: isDraw,
    isInsufficientMaterial: isInsufficientMaterial,
    isThreefoldRepetition: isThreefoldRepetition,
    isFiftyMove: isFiftyMove,
    gameStatus: gameStatus,
    evaluate: evaluate,
    findBestMove: findBestMove,
    positionKey: positionKey,
    algebraic: algebraic,
    indexFromAlgebraic: indexFromAlgebraic,
    moveToString: moveToString,
    countPieces: countPieces
  };
}

})();
