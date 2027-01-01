#!/usr/bin/env node
/*
 * verify-puzzles.js — standalone verifier for puzzles38.json (no dependencies).
 *
 * Usage:  node verify-puzzles.js [path-to-puzzles.json]
 * Exit code 0 iff every puzzle passes. Also usable as a module:
 *   const { parseFEN, legalMoves, applyUCI, isCheckmate } = require('./verify-puzzles.js');
 *
 * Checks per puzzle:
 *  - structure: id p1..p38 unique, title/hint present, rating 600..1800,
 *    type in {'Mate in 1','Mate in 2','Tactics'}, solution odd length
 *    (starts and ends with the player to move), sol alias matches solution.
 *  - position legality basics: exactly one king per side, kings not adjacent,
 *    no pawns on rank 1/8, side NOT to move is not in check, castling rights
 *    match king/rook placement, en-passant square is consistent.
 *  - every solution move is legal (full move generation: castling through
 *    check, en passant incl. pins, promotions).
 *  - Mate in 1 / Mate in 2: solution length 1 / 3, final position is
 *    checkmate, no earlier mate, the key is UNIQUE (no other first move
 *    mates in the same number of moves), and for Mate in 2 every legal
 *    opponent reply to the key allows a mating move (forced mate).
 *  - Tactics: final position is checkmate OR the player has gained at
 *    least 100 centipawns of material versus the start position.
 */
'use strict';
const fs = require('fs');
const path = require('path');

/* ---------------- board representation ----------------
 * board: Array(64), index = rank*8 + file, rank 0 = rank 1, file 0 = a.
 * pieces: single chars, uppercase = White ('PNBRQK'), lowercase = Black.
 */
const FILES = 'abcdefgh';
const sqName = (i) => FILES[i & 7] + ((i >> 3) + 1);
const sqIndex = (s) => FILES.indexOf(s[0]) + (Number(s[1]) - 1) * 8;
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const opp = (c) => (c === 'w' ? 'b' : 'w');
const VALUES = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };

function parseFEN(fen) {
  const parts = String(fen).trim().split(/\s+/);
  if (parts.length < 2) throw new Error('FEN needs at least board and turn: ' + fen);
  const [rows, turn, castling = '-', ep = '-'] = parts;
  const ranks = rows.split('/');
  if (ranks.length !== 8) throw new Error('FEN board must have 8 ranks: ' + fen);
  const board = new Array(64).fill(null);
  ranks.forEach((row, ri) => {
    const rank = 7 - ri;
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) file += Number(ch);
      else {
        if (!'pnbrqkPNBRQK'.includes(ch)) throw new Error('Bad FEN piece "' + ch + '"');
        if (file > 7) throw new Error('FEN rank overflow: ' + row);
        board[rank * 8 + file++] = ch;
      }
    }
    if (file !== 8) throw new Error('FEN rank does not sum to 8: ' + row);
  });
  if (turn !== 'w' && turn !== 'b') throw new Error('Bad FEN turn: ' + turn);
  return {
    board,
    turn,
    castling: castling === '-' ? '' : castling,
    ep: ep === '-' ? -1 : sqIndex(ep),
  };
}

function cloneState(s) {
  return { board: s.board.slice(), turn: s.turn, castling: s.castling, ep: s.ep };
}

function kingSquare(board, color) {
  const k = color === 'w' ? 'K' : 'k';
  return board.indexOf(k);
}

/* Is square `i` attacked by any piece of `byColor`? */
function isAttacked(board, i, byColor) {
  const f = i & 7, r = i >> 3;
  // pawns: a white pawn attacks from one rank below, black from one above
  const pr = byColor === 'w' ? r - 1 : r + 1;
  if (pr >= 0 && pr < 8) {
    for (const df of [-1, 1]) {
      const pf = f + df;
      if (pf >= 0 && pf < 8) {
        const p = board[pr * 8 + pf];
        if (p && p.toLowerCase() === 'p' && colorOf(p) === byColor) return true;
      }
    }
  }
  for (const [df, dr] of [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]]) {
    const nf = f + df, nr = r + dr;
    if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
    const p = board[nr * 8 + nf];
    if (p && p.toLowerCase() === 'n' && colorOf(p) === byColor) return true;
  }
  for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
    if (!df && !dr) continue;
    const nf = f + df, nr = r + dr;
    if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
    const p = board[nr * 8 + nf];
    if (p && p.toLowerCase() === 'k' && colorOf(p) === byColor) return true;
  }
  const rays = [
    [1,0,'rq'],[-1,0,'rq'],[0,1,'rq'],[0,-1,'rq'],
    [1,1,'bq'],[1,-1,'bq'],[-1,1,'bq'],[-1,-1,'bq'],
  ];
  for (const [df, dr, kinds] of rays) {
    let nf = f + df, nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const p = board[nr * 8 + nf];
      if (p) {
        if (colorOf(p) === byColor && kinds.includes(p.toLowerCase())) return true;
        break;
      }
      nf += df; nr += dr;
    }
  }
  return false;
}

const inCheck = (state, color) =>
  isAttacked(state.board, kingSquare(state.board, color), opp(color));

/* Pseudo-legal moves for state.turn. Move: {from,to,promo,castle,ep,double} */
function pseudoMoves(state) {
  const { board, turn } = state;
  const moves = [];
  const push = (from, to, extra) => moves.push(Object.assign({ from, to }, extra));
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || colorOf(p) !== turn) continue;
    const f = i & 7, r = i >> 3, t = p.toLowerCase();
    if (t === 'p') {
      const dir = turn === 'w' ? 1 : -1;
      const startRank = turn === 'w' ? 1 : 6;
      const promoRank = turn === 'w' ? 7 : 0;
      const one = i + dir * 8;
      if (one >= 0 && one < 64 && !board[one]) {
        if ((one >> 3) === promoRank) for (const pr of 'qrbn') push(i, one, { promo: pr });
        else {
          push(i, one);
          const two = i + dir * 16;
          if (r === startRank && !board[two]) push(i, two, { double: true });
        }
      }
      for (const df of [-1, 1]) {
        const nf = f + df, nr = r + dir;
        if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
        const to = nr * 8 + nf;
        const target = board[to];
        if (target && colorOf(target) !== turn && target.toLowerCase() !== 'k') {
          if (nr === promoRank) for (const pr of 'qrbn') push(i, to, { promo: pr });
          else push(i, to);
        } else if (to === state.ep) {
          const capSq = r * 8 + nf;
          const cap = board[capSq];
          if (cap && cap.toLowerCase() === 'p' && colorOf(cap) !== turn) {
            push(i, to, { ep: true });
          }
        }
      }
    } else if (t === 'n' || t === 'k') {
      const offs = t === 'n'
        ? [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]]
        : [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
      for (const [df, dr] of offs) {
        const nf = f + df, nr = r + dr;
        if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
        const to = nr * 8 + nf;
        const target = board[to];
        if (!target || (colorOf(target) !== turn && target.toLowerCase() !== 'k')) push(i, to);
      }
      if (t === 'k') {
        // castling
        const home = turn === 'w' ? 0 : 7;
        const enemy = opp(turn);
        if (r === home && f === 4 && !isAttacked(board, i, enemy)) {
          const K = turn === 'w' ? 'K' : 'k', Q = turn === 'w' ? 'Q' : 'q';
          const rook = turn === 'w' ? 'R' : 'r';
          if (state.castling.includes(K) && board[home * 8 + 7] === rook &&
              !board[home * 8 + 5] && !board[home * 8 + 6] &&
              !isAttacked(board, home * 8 + 5, enemy) &&
              !isAttacked(board, home * 8 + 6, enemy)) {
            push(i, home * 8 + 6, { castle: 'k' });
          }
          if (state.castling.includes(Q) && board[home * 8 + 0] === rook &&
              !board[home * 8 + 3] && !board[home * 8 + 2] && !board[home * 8 + 1] &&
              !isAttacked(board, home * 8 + 3, enemy) &&
              !isAttacked(board, home * 8 + 2, enemy)) {
            push(i, home * 8 + 2, { castle: 'q' });
          }
        }
      }
    } else {
      const dirs = [];
      if (t === 'r' || t === 'q') dirs.push([1,0],[-1,0],[0,1],[0,-1]);
      if (t === 'b' || t === 'q') dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
      for (const [df, dr] of dirs) {
        let nf = f + df, nr = r + dr;
        while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
          const to = nr * 8 + nf;
          const target = board[to];
          if (!target) push(i, to);
          else {
            if (colorOf(target) !== turn && target.toLowerCase() !== 'k') push(i, to);
            break;
          }
          nf += df; nr += dr;
        }
      }
    }
  }
  return moves;
}

function applyMove(state, m) {
  const s = cloneState(state);
  const p = s.board[m.from];
  const color = colorOf(p);
  s.board[m.from] = null;
  if (m.ep) s.board[(m.from & ~7) + (m.to & 7)] = null;
  s.board[m.to] = m.promo
    ? (color === 'w' ? m.promo.toUpperCase() : m.promo)
    : p;
  if (m.castle) {
    const home = color === 'w' ? 0 : 7;
    if (m.castle === 'k') { s.board[home * 8 + 5] = s.board[home * 8 + 7]; s.board[home * 8 + 7] = null; }
    else { s.board[home * 8 + 3] = s.board[home * 8 + 0]; s.board[home * 8 + 0] = null; }
  }
  // update castling rights
  let cast = s.castling;
  const strip = (chars) => { for (const c of chars) cast = cast.split(c).join(''); };
  if (p === 'K') strip('KQ');
  if (p === 'k') strip('kq');
  const rookHomes = { 0: 'Q', 7: 'K', 56: 'q', 63: 'k' };
  if (rookHomes[m.from]) strip(rookHomes[m.from]);
  if (rookHomes[m.to]) strip(rookHomes[m.to]);
  s.castling = cast;
  s.ep = m.double ? (m.from + m.to) / 2 : -1;
  s.turn = opp(state.turn);
  return s;
}

function legalMoves(state) {
  return pseudoMoves(state).filter((m) => !inCheck(applyMove(state, m), state.turn));
}

const moveUCI = (m) => sqName(m.from) + sqName(m.to) + (m.promo || '');

function applyUCI(state, uci) {
  const m = legalMoves(state).find((x) => moveUCI(x) === uci);
  if (!m) return null;
  return applyMove(state, m);
}

const isCheckmate = (state) => inCheck(state, state.turn) && legalMoves(state).length === 0;
const isStalemate = (state) => !inCheck(state, state.turn) && legalMoves(state).length === 0;

function material(state, color) {
  let sum = 0;
  for (const p of state.board) {
    if (p && colorOf(p) === color) sum += VALUES[p.toLowerCase()];
  }
  return sum;
}

/* First moves (UCI) after which `player` mates within `depth` of their own
 * moves (depth 1 = immediate mate; depth 2 = every opponent reply can be
 * mated on the next move, and the opponent has at least one reply). */
function matingKeys(state, depth) {
  const keys = [];
  for (const m of legalMoves(state)) {
    const after = applyMove(state, m);
    if (isCheckmate(after)) { keys.push(moveUCI(m)); continue; }
    if (depth < 2) continue;
    const replies = legalMoves(after);
    if (replies.length === 0) continue; // stalemate, not mate
    const forced = replies.every((r) => {
      const s2 = applyMove(after, r);
      return legalMoves(s2).some((m2) => isCheckmate(applyMove(s2, m2)));
    });
    if (forced) keys.push(moveUCI(m));
  }
  return keys;
}

/* ---------------- puzzle verification ---------------- */

function checkPositionLegality(state, errors) {
  const { board, turn } = state;
  const wk = board.filter((p) => p === 'K').length;
  const bk = board.filter((p) => p === 'k').length;
  if (wk !== 1 || bk !== 1) errors.push(`expected exactly one king per side (K=${wk}, k=${bk})`);
  if (wk === 1 && bk === 1) {
    const a = kingSquare(board, 'w'), b = kingSquare(board, 'b');
    if (Math.abs((a & 7) - (b & 7)) <= 1 && Math.abs((a >> 3) - (b >> 3)) <= 1) {
      errors.push('kings are adjacent');
    }
    if (inCheck(state, opp(turn))) errors.push('side not to move is in check (illegal position)');
  }
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p.toLowerCase() === 'p' && ((i >> 3) === 0 || (i >> 3) === 7)) {
      errors.push('pawn on first/last rank at ' + sqName(i));
    }
  }
  const castleHomes = { K: ['K', 4, 'R', 7], Q: ['K', 4, 'R', 0], k: ['k', 60, 'r', 63], q: ['k', 60, 'r', 56] };
  for (const c of state.castling) {
    const home = castleHomes[c];
    if (!home) { errors.push('bad castling right "' + c + '"'); continue; }
    if (board[home[1]] !== home[0] || board[home[3]] !== home[2]) {
      errors.push('castling right ' + c + ' but king/rook not on home squares');
    }
  }
  if (state.ep >= 0) {
    const r = state.ep >> 3;
    const expectRank = turn === 'w' ? 5 : 2;
    if (r !== expectRank) errors.push('en-passant square on wrong rank');
    if (board[state.ep]) errors.push('en-passant square is occupied');
    const pawnSq = turn === 'w' ? state.ep - 8 : state.ep + 8;
    const pawn = board[pawnSq];
    if (!pawn || pawn.toLowerCase() !== 'p' || colorOf(pawn) === turn) {
      errors.push('en-passant square without an enemy pawn behind it');
    }
  }
}

function verifyPuzzle(pz) {
  const errors = [];
  const notes = [];
  if (!pz || typeof pz !== 'object') return { errors: ['not an object'], notes };
  if (!/^p\d+$/.test(pz.id || '')) errors.push('id must look like p1..p38');
  if (!pz.title) errors.push('missing title');
  if (!pz.hint) errors.push('missing hint');
  if (!['Mate in 1', 'Mate in 2', 'Tactics'].includes(pz.type)) {
    errors.push('type must be Mate in 1 | Mate in 2 | Tactics, got ' + pz.type);
  }
  if (!Number.isInteger(pz.rating) || pz.rating < 600 || pz.rating > 1800) {
    errors.push('rating must be an integer in 600..1800, got ' + pz.rating);
  }
  const sol = pz.solution;
  if (!Array.isArray(sol) || sol.length === 0 || sol.length % 2 === 0) {
    errors.push('solution must be a non-empty odd-length UCI list (ends with player move)');
    return { errors, notes };
  }
  if (pz.sol !== undefined && JSON.stringify(pz.sol) !== JSON.stringify(sol)) {
    errors.push('sol alias does not match solution');
  }
  for (const u of sol) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) errors.push('bad UCI move: ' + u);
  }
  if (errors.length) return { errors, notes };

  let state;
  try { state = parseFEN(pz.fen); } catch (e) { errors.push(e.message); return { errors, notes }; }
  checkPositionLegality(state, errors);
  if (errors.length) return { errors, notes };

  const player = state.turn;
  const startMaterial = material(state, player) - material(state, opp(player));

  // apply the solution, checking legality ply by ply
  let cur = state;
  for (let i = 0; i < sol.length; i++) {
    const next = applyUCI(cur, sol[i]);
    if (!next) {
      errors.push(`solution move ${i + 1} (${sol[i]}) is not legal for ${cur.turn === 'w' ? 'White' : 'Black'}`);
      return { errors, notes };
    }
    cur = next;
    if (i < sol.length - 1 && isCheckmate(cur)) {
      errors.push('checkmate reached before the end of the solution (ply ' + (i + 1) + ')');
    }
  }
  const finalMate = isCheckmate(cur);
  const endMaterial = material(cur, player) - material(cur, opp(player));
  const gain = endMaterial - startMaterial;

  if (pz.type === 'Mate in 1' || pz.type === 'Mate in 2') {
    const depth = pz.type === 'Mate in 1' ? 1 : 2;
    if (sol.length !== depth * 2 - 1) {
      errors.push(`${pz.type} solution must have ${depth * 2 - 1} plies, has ${sol.length}`);
    }
    if (!finalMate) errors.push('final position is not checkmate');
    const keys = matingKeys(state, depth);
    if (!keys.includes(sol[0])) {
      errors.push(`key ${sol[0]} does not force mate in ${depth} against every reply`);
    } else if (keys.length > 1) {
      errors.push(`key is not unique: also mates in ${depth}: ` +
        keys.filter((k) => k !== sol[0]).join(', '));
    } else {
      notes.push('unique key');
    }
    if (depth === 2) {
      const afterKey = applyUCI(state, sol[0]);
      const replies = legalMoves(afterKey).map(moveUCI);
      notes.push('opponent replies to key: ' + (replies.join(', ') || 'none'));
    }
  } else if (pz.type === 'Tactics') {
    if (!finalMate && gain < 100) {
      errors.push(`tactics solution gains only ${gain}cp of material (need >= 100 or mate)`);
    }
    notes.push(finalMate ? 'ends in checkmate' : `material gain ${gain}cp`);
  }
  return { errors, notes };
}

function main() {
  const file = process.argv[2] || path.join(__dirname, 'puzzles38.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const puzzles = Array.isArray(data) ? data : data.puzzles;
  if (!Array.isArray(puzzles)) {
    console.error('FAIL: JSON must be an array of puzzles (or {puzzles:[...]})');
    process.exit(1);
  }
  let failures = 0;
  const counts = {};
  const ids = new Set();
  const fens = new Set();
  if (puzzles.length !== 38) {
    console.error(`FAIL: expected 38 puzzles, found ${puzzles.length}`);
    failures++;
  }
  puzzles.forEach((pz, i) => {
    counts[pz.type] = (counts[pz.type] || 0) + 1;
    if (ids.has(pz.id)) { console.error(`FAIL ${pz.id}: duplicate id`); failures++; }
    ids.add(pz.id);
    if (pz.id !== 'p' + (i + 1)) {
      console.error(`FAIL: puzzle #${i + 1} has id ${pz.id}, expected p${i + 1}`);
      failures++;
    }
    if (fens.has(pz.fen)) { console.error(`FAIL ${pz.id}: duplicate FEN`); failures++; }
    fens.add(pz.fen);
    const { errors, notes } = verifyPuzzle(pz);
    if (errors.length) {
      failures++;
      console.error(`FAIL ${pz.id} (${pz.type}, ${pz.title}): ${errors.join('; ')}`);
    } else {
      console.log(`OK   ${pz.id} [${pz.type}] rating ${pz.rating} ${pz.title} — ` +
        `${pz.solution.join(' ')}${notes.length ? ' (' + notes.join('; ') + ')' : ''}`);
    }
  });
  console.log('---');
  console.log('Counts by type: ' +
    Object.entries(counts).map(([t, n]) => `${t}: ${n}`).join(', ') +
    ` (total ${puzzles.length})`);
  const ratings = puzzles.map((p) => p.rating);
  console.log(`Rating range: ${Math.min(...ratings)}-${Math.max(...ratings)}`);
  if (failures) {
    console.error(`RESULT: FAIL (${failures} problem${failures === 1 ? '' : 's'})`);
    process.exit(1);
  }
  console.log('RESULT: PASS — all 38 puzzles verified');
}

if (require.main === module) main();

module.exports = {
  parseFEN, legalMoves, pseudoMoves, applyMove, applyUCI, moveUCI,
  inCheck, isCheckmate, isStalemate, isAttacked, material, matingKeys,
  verifyPuzzle, sqName, sqIndex,
};
