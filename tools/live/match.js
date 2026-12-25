// Referee: does the fast engine play exactly like the original one?
//
//   node tools/live/match.js                      all 155 example games, 20,000 random moves each
//   node tools/live/match.js --dev                only the games in dev-games.json
//   node tools/live/match.js --game microban.txt  one game
//   node tools/live/match.js --self-test          does the referee itself catch planted faults?
//
//   --moves N      moves a game on its real levels (20000)
//   --rearranged N extra moves a game on real levels with some cells swapped (a tenth of --moves):
//                  boards nobody designed, like a half-drawn level, and quicker to win
//   --jobs N       worker threads (2)        --shard i/n   do only the i-th of n parts
//   --seed N       another set of moves (1)  --engine FILE a different fast engine
//   --episode N    replay one episode of one --game and explain where it goes wrong
//   --backend X    set program.backend, for an engine that can run in more than one way
//   --names-all    name the held-back games too (without it they only appear in totals)
//   --json FILE    write the results         --list        one line for every game
//
// Both sides get the same level, the same inputs and their own copy of the same
// random stream. After every turn, every AGAIN turn included, the whole board, the
// flags and the count of random numbers drawn must be equal. The fast engine is
// compiled from its own separate compile of the game and is only ever told the
// level it starts from and the inputs. Its undo, restart and checkpoint are kept
// by FastSession below, from its own boards. The one thing taken from the original
// is whether a turn asked for NOSAVE, and only while FastEngine.F has no NOSAVE.
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const corpus = require('./corpus.js');
const { loadOriginal, F, DIRS } = require('./match_original.js');

const LEAVES = F.GOTO | F.LINK | F.QUIT;
const PUT_BACK = LEAVES | F.RESTART | F.UNDO;
// LOOPED is only a warning to the author, so it is counted but not judged.
const JUDGED = F.WIN | F.AGAIN | F.CANCEL | F.RESTART | F.CHECKPOINT | F.UNDO | LEAVES | F.MESSAGE | F.CRASH;
const LEFT_EARLY = 1 << 20;
const AGAIN_CAP = 60;		// an endless AGAIN is left after this many turns, by undo, restart or a new episode
const CHUNK = 5000;
const REARRANGED = 500;		// chunks from this number on use rearranged levels
const flagNames = f => Object.keys(F).filter(k => f & F[k]).join('+') || 'none';

// ---- random numbers: small, fast, seeded ----
function hash(text) {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
	return (h ^ (h >>> 16)) >>> 0;
}
class Stream {
	constructor(seed) { this.s = seed >>> 0; this.n = 0; this.uniform = this.uniform.bind(this); }
	uniform() {
		this.n++;
		this.s = (this.s + 0x6D2B79F5) >>> 0;
		let t = this.s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	below(n) { return Math.floor(this.uniform() * n); }
}

const same = (a, b) => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

class Mismatch extends Error {}

// ---- the fast side: one board, plus what a player's undo, restart and checkpoint need ----
class FastSession {
	constructor(program, bits, startRules) {
		this.program = program;
		this.bits = bits;
		this.startRules = startRules;
		this.knowsNosave = !!bits.NOSAVE;
	}
	start(level, stream) {
		const b = this.b = this.program.board(level.width, level.height);
		b.setRandom(stream.uniform);
		b.load(level.objects);
		this.stack = [];
		this.checkpoint = new Int32Array(level.objects);
		return this.note(this.startRules ? this.runStartRules() : 0);
	}
	note(f) { this.againing = !!(f & F.AGAIN); return f; }
	flags(raw) {	// their bit numbers to ours
		let f = 0;
		for (const k in F) if (raw & this.bits[k]) f |= F[k];
		return f;
	}
	copy() { return new Int32Array(this.b.objects); }
	// run_rules_on_level_start: a tick in which winning doesn't count.
	runStartRules() {
		const f = this.flags(this.b.start()) & ~(F.WIN | F.CHANGED);
		if (f & F.CHECKPOINT) this.checkpoint = this.copy();
		return this.dismiss(f);
	}
	// The original looks at the win conditions once more when a message is closed.
	dismiss(f) { return (f & F.MESSAGE) && this.b.won() ? (f | F.WIN) & ~F.AGAIN : f; }
	turn(dir, coord, id, nosave) {
		const b = this.b, before = this.copy(), raw = b.turn(dir, coord, id), changed = !same(before, b.objects);
		let f = this.flags(raw);
		this.raw = f;
		if ((f & (PUT_BACK | F.CANCEL)) && changed) throw new Mismatch(`fast engine reports ${flagNames(f)} but did not put the board back`);
		if (!(f & PUT_BACK) && !!(f & F.CHANGED) !== changed) throw new Mismatch(`fast engine's CHANGED flag is ${f & F.CHANGED ? 'on' : 'off'} but its board ${changed ? 'changed' : 'did not change'}`);
		if (!this.knowsNosave && nosave) f |= F.NOSAVE;
		f &= ~F.CHANGED;
		if (f & (LEAVES | F.CRASH)) return f;
		if (f & F.UNDO) {	// with AGAIN: it was the look-ahead for AGAIN that undid
			if (this.stack.length) b.load(this.stack.pop());
		} else if (f & F.RESTART) {
			this.stack.push(before);
			b.load(this.checkpoint);
			if (this.startRules) f |= this.runStartRules() & (F.AGAIN | F.MESSAGE | F.CHECKPOINT);
			if (dir !== -1 && !same(before, b.objects)) this.stack.push(before);
			if (b.won()) f = (f | F.WIN) & ~F.AGAIN;
		} else {
			if (dir !== -1 && !(f & F.NOSAVE) && changed) this.stack.push(before);
			if ((f & F.CHECKPOINT) && !(f & F.WIN)) this.checkpoint = this.copy();
		}
		return this.note(this.dismiss(f));
	}
	undo() {
		const b = this.b;
		while (this.stack.length && same(this.stack[this.stack.length - 1], b.objects)) this.stack.pop();
		if (this.stack.length) { b.load(this.stack.pop()); this.againing = false; }
		return this.againing ? F.AGAIN : 0;
	}
	restart(mayUndo) {
		if (this.againing && mayUndo) this.undo();
		this.stack.push(this.copy());
		this.b.load(this.checkpoint);
		return this.note(this.startRules ? this.runStartRules() : 0);
	}
}

// ---- one game, both engines ----
class Match {
	constructor(name, options) {
		this.name = name;
		this.options = options;
		const source = corpus.read(name);
		this.original = loadOriginal(source);
		if (!this.original) { this.broken = 'the original engine cannot load this game'; return; }
		if (!this.original.levels.length) this.broken = 'it has no levels to play';
		this.makeFast = () => {
			const own = loadOriginal(source);	// a separate compile, so nothing is shared
			let engine;
			if (options.sabotage !== undefined) engine = require('./match_sabotage.js').standInEngine(own, options.sabotage);
			else engine = require(path.resolve(options.engine));
			const program = engine.compile(own.state);
			if (program.unsupported) throw new Mismatch(`unsupported: ${program.unsupported}`);
			if (options.backend) program.backend = options.backend;
			return new FastSession(program, engine.F, own.runsRulesOnStart);
		};
		try { this.fast = this.makeFast(); }
		catch (e) { this.compileError = e instanceof Mismatch ? e.message : `compile failed: ${e.stack || e}`; }
		const m = this.original.state.metadata, s = this.original.state;
		this.mouse = {
			clicks: !!m.mouse_clicks,
			left: 'mouse_left' in m ? s.lmbID : undefined, right: 'mouse_right' in m ? s.rmbID : undefined,
			leftUp: 'mouse_up' in m ? s.lmbupID : undefined, rightUp: 'mouse_rup' in m ? s.rmbupID : undefined,
			drag: 'mouse_drag' in m ? s.dragID : undefined, rightDrag: 'mouse_rdrag' in m ? s.rdragID : undefined,
			stops: 'mouse_obstacle' in m,
		};
		this.usesMouse = this.mouse.clicks || Object.keys(this.mouse).some(k => k !== 'stops' && k !== 'clicks' && this.mouse[k] !== undefined);
		this.seen = new Set();
		// Which level comes when: every level once before any comes twice.
		const order = this.original.levels.map((l, i) => i), r = new Stream(hash(`${name}|levels|${options.seed}`));
		for (let i = order.length - 1; i > 0; i--) { const j = r.below(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
		this.order = order;
	}

	// Everything in an episode follows from game, seed and episode number.
	// Returns null, or the mismatch. `quota` is how many more moves are wanted.
	episode(number, quota, stats, pulse, explain) {
		const O = this.original, fast = this.fast, options = this.options;
		const chunk = Math.floor(number / 1e6), nth = number % 1e6;
		const r = new Stream(hash(`${this.name}|${options.seed}|${number}`));
		const list = O.levels, at = (nth + (chunk % REARRANGED) * 7919) % list.length;
		let level = list[this.order[at]];
		const cells = level.width * level.height, stride = O.stride;
		if (chunk >= REARRANGED) level = this.rearrange(level, r);
		// Fewer levels get longer episodes. One in ten is four times as long.
		let length = Math.max(25, Math.min(150, 6000 / list.length)) * (0.3 + 1.4 * r.uniform());
		if (r.below(10) === 0) length *= 4;
		const seed = r.below(4294967296), oStream = new Stream(seed), fStream = new Stream(seed);
		const inputs = [];
		let turns = 0, before = null, streamBefore = null, input = null, moves = 0;

		const describe = (what, extra) => ({
			game: this.name, seed: options.seed, episode: number, level: level.index, line: level.lineNumber, move: moves, turn: turns,
			input: input && input.text, what, inputs: inputs.slice(-12), before, streamBefore, dir: input && input.dir, coord: input && input.coord, id: input && input.id,
			width: level.width, height: level.height, ...extra,
		});
		const cellNames = (board, i) => {
			const names = [];
			for (let k = 0; k < O.state.objectCount; k++) if (board[i * stride + (k >> 5)] & (1 << (k & 31))) names.push(O.state.idDict[k]);
			return names.join(', ') || '(empty)';
		};
		const differ = (a, b) => {
			const out = [];
			for (let i = 0; i < cells; i++) {
				let d = false;
				for (let k = 0; k < stride; k++) if (a[i * stride + k] !== b[i * stride + k]) d = true;
				if (d) out.push({ x: Math.floor(i / level.height), y: i % level.height, original: cellNames(a, i), fast: cellNames(b, i) });
			}
			return out;
		};
		// Runs the same step on both sides, then compares everything.
		const step = (text, play, reply, isTurn, detail) => {
			input = { text, ...detail };
			inputs.push(text);
			before = isTurn ? new Int32Array(O.board()) : null;
			streamBefore = oStream.s;
			let fo, ff, oError = null;
			pulse(1, number, moves);
			if (explain) O.trace(true);
			try { fo = play(); } catch (e) { oError = e; }
			const trace = explain ? O.trace(false) : null;
			pulse(2, number, moves);
			if (oError) fo = F.CRASH;
			try { ff = reply(fo); } catch (e) {
				return describe(e instanceof Mismatch ? e.message : `fast engine threw: ${e.stack || e}`, { trace });
			}
			pulse(0, number, moves);
			turns++;
			stats.turns++;
			if (fo & LEFT_EARLY) stats.leftEarly++;
			if ((fo & F.LOOPED) !== (ff & F.LOOPED)) stats.loopedDiffers++;
			if (fo & F.LOOPED) stats.looped++;
			const board = O.board(), other = fast.b.objects;
			if (oError) {	// an error in the original must be announced by the fast engine
				if (!(ff & F.CRASH)) return describe(`the original engine throws here (${oError.message}), fast says ${flagNames(ff & JUDGED)}`, { trace });
				stats.originalCrashed++;
				return -1;
			}
			if (fo & LEAVES) {	// both must want to leave; where to is not the fast engine's business
				if ((fo & LEAVES) !== (ff & LEAVES)) return describe(`flags differ: original ${flagNames(fo & JUDGED)}, fast ${flagNames(ff & JUDGED)}`, { trace });
				stats.left++;
				return -1;
			}
			let bits = JUDGED;
			if (fo & LEFT_EARLY) bits &= ~F.UNDO;
			if ((fo & F.WIN) && (ff & F.WIN)) bits &= ~(F.AGAIN | F.CHECKPOINT);	// the level is over either way
			const boardsDiffer = !same(board, other), flagsDiffer = (fo & bits) !== (ff & bits), drawsDiffer = oStream.n !== fStream.n;
			if (boardsDiffer || flagsDiffer || drawsDiffer) {
				const what = [];
				if (boardsDiffer) what.push('boards differ');
				if (flagsDiffer) what.push(`flags differ: original ${flagNames(fo & bits)}, fast ${flagNames(ff & bits)}`);
				if (drawsDiffer) what.push(`random numbers drawn so far: original ${oStream.n}, fast ${fStream.n}`);
				return describe(what.join('; '), { cells: boardsDiffer ? differ(board, other) : [], trace, leftEarly: !!(fo & LEFT_EARLY) });
			}
			if (isTurn && !same(before, board)) {
				stats.changedTurns++;
				if (this.seen.size < 200000) this.seen.add(boardHash(board, level.index));
			}
			for (const k of ['WIN', 'CANCEL', 'RESTART', 'CHECKPOINT', 'UNDO', 'MESSAGE', 'NOSAVE']) if (fo & F[k]) stats.flags[k]++;
			if ((turns & 15) === 0 && !(fo & F.WIN)) {
				const w = O.won();
				let v; try { v = fast.b.won(); } catch (e) { return describe(`fast engine's won() threw: ${e.stack || e}`); }
				if (w !== !!v) return describe(`won() says ${!!v}, the original's win conditions say ${w}`);
			}
			return fo;
		};
		const bad = x => x !== null && typeof x === 'object';

		stats.episodes++;
		stats.levels.add(level.index);
		let f = step('start', () => O.load(level.index, level.objects, oStream), () => fast.start(level, fStream), false);
		if (bad(f)) return f;
		if (f === -1) return null;

		let last = r.below(4), idle = 0, drag = null;
		const visited = [new Int32Array(level.objects)];
		// AGAIN turns until they stop. Now and then the player undoes or restarts in the middle.
		const settle = () => {
			let n = 0;
			while (f !== -1 && !(f & F.WIN) && O.againing()) {
				const may = O.mayDo();
				const stop = ++n > AGAIN_CAP, cut = r.uniform() < 0.004;
				if (stop) stats.endlessAgain++;
				if ((stop || cut) && (may.undo || may.restart)) {
					const undo = may.undo && (!may.restart || r.below(2) === 0);
					f = undo ? playUndo() : playRestart();
					if (bad(f)) return f;
					if (n > AGAIN_CAP * 3) return (f = -1);
					continue;
				}
				if (stop) return (f = -1);
				f = step('again', () => O.turn(-1), fo => fast.turn(-1, undefined, undefined, !!(fo & F.NOSAVE)), true, { dir: -1 });
				if (bad(f)) return f;
				stats.againTurns++;
				rawAll |= fast.raw;
			}
			return f;
		};
		const playUndo = () => { stats.undos++; return step('undo', () => O.undo(), () => fast.undo(), false); };
		const playRestart = () => { stats.restarts++; const mayUndo = O.mayDo().undo; return step('restart', () => O.restart(), () => fast.restart(mayUndo), false); };
		let rawAll = 0;
		f = settle();
		if (bad(f)) return f;

		while (moves < length && moves < quota && f !== -1 && !(f & F.WIN)) {
			const may = O.mayDo(), roll = r.uniform();
			if (may.undo && roll < 0.03) { f = playUndo(); if (bad(f)) return f; f = settle(); if (bad(f)) return f; continue; }
			if (may.restart && (roll < 0.037 || idle > 40)) {
				idle = 0;
				f = playRestart(); if (bad(f)) return f; f = settle(); if (bad(f)) return f; continue;
			}
			if (idle > 40) break;

			// Choose what the player does. The choice may look at the original's board; the fast side never sees it.
			let dir, coord, id, text;
			if (may.tick && r.uniform() < 0.35) { dir = -1; text = 'tick'; }
			else if (this.usesMouse && (drag || r.uniform() < 0.6)) {
				const m = this.mouse;
				if (drag && drag.left > 0) {	// on to a neighbouring cell with the button held
					drag.left--;
					const way = r.below(4), x = Math.floor(drag.coord / level.height) + [0, -1, 0, 1][way], y = drag.coord % level.height + [-1, 0, 1, 0][way];
					if (x < 0 || y < 0 || x >= level.width || y >= level.height) continue;
					const c = y + x * level.height;
					if (m.stops && this.blocked(O.board(), c)) continue;
					drag.coord = coord = c; dir = 5; id = drag.id;
				} else if (drag) {	// let go
					coord = drag.coord; dir = 5; id = drag.up; drag = null;
					if (id === undefined) continue;
				} else {
					coord = this.pickCell(O.board(), cells, r);
					const buttons = [];
					if (m.left !== undefined || m.clicks) buttons.push(0);
					if (m.right !== undefined || m.clicks) buttons.push(1);
					if (!buttons.length) buttons.push(0);
					const right = buttons[r.below(buttons.length)];
					id = right ? m.right : m.left;
					const move = right ? m.rightDrag : m.drag, up = right ? m.rightUp : m.leftUp;
					if (move !== undefined || up !== undefined) drag = { left: move === undefined ? 0 : r.below(6), id: move, up, coord };
					if (id !== undefined) dir = 5;
					else if (m.clicks) dir = right ? 7 : 6;
					else continue;
				}
				const x = Math.floor(coord / level.height), y = coord % level.height;
				text = `${dir === 5 ? O.state.idDict[id] : DIRS[dir]} at ${x},${y}`;
			} else {
				const q = r.uniform();
				dir = q < 0.35 ? last : may.action && q < 0.47 ? 4 : r.below(4);
				if (dir < 4) last = dir;
				text = DIRS[dir];
			}

			// Sometimes send the fast engine off to another position first, as a search does. It must leave no trace.
			if (r.uniform() < 0.02) {
				const keep = fast.copy(), aside = new Stream(r.below(4294967296));
				try {
					fast.b.setRandom(aside.uniform);
					fast.b.load(visited[r.below(visited.length)]);
					fast.b.turn(r.below(4));
				} catch (e) { return describe(`fast engine threw from an earlier position: ${e.stack || e}`); }
				fast.b.load(keep);
				fast.b.setRandom(fStream.uniform);
				stats.jumps++;
			}
			const startBoard = fast.copy(), startStream = [fStream.s, fStream.n];
			moves++; stats.moves++;
			if (dir === 5 || dir >= 6) stats.mouseMoves++; else if (dir === -1) stats.ticks++;
			const turnsBefore = turns, undone = stats.undos + stats.restarts, endless = stats.endlessAgain, changedBefore = stats.changedTurns;
			f = step(text, () => O.turn(dir, coord, id), fo => fast.turn(dir, coord, id, !!(fo & F.NOSAVE)), true, { dir, coord, id });
			if (bad(f)) return f;
			rawAll = fast.raw;
			f = settle();
			if (bad(f)) return f;
			if (stats.changedTurns > changedBefore) { stats.changedMoves++; idle = 0; if (visited.length < 30) visited.push(startBoard); } else idle++;

			// move() must be the same as those turns one by one.
			if (f !== -1 && r.uniform() < (turns - turnsBefore > 1 ? 0.2 : 0.03) && !(rawAll & PUT_BACK) && undone === stats.undos + stats.restarts && endless === stats.endlessAgain) {
				const endBoard = fast.copy(), endStream = [fStream.s, fStream.n];
				[fStream.s, fStream.n] = startStream;
				let got;
				try { fast.b.load(startBoard); got = fast.flags(fast.b.move(dir, coord, id)); } catch (e) { return describe(`fast engine's move() threw: ${e.stack || e}`); }
				const want = rawAll & (JUDGED | F.CHANGED) & ~F.AGAIN;
				if (!same(endBoard, fast.b.objects) || (got & (JUDGED | F.CHANGED)) !== want || fStream.n !== endStream[1])
					return describe(`move() differs from the same turns one by one: flags ${flagNames(got)} instead of ${flagNames(want)}, ${differ(endBoard, fast.b.objects).length} cells differ, ${fStream.n - startStream[1]} random numbers instead of ${endStream[1] - startStream[1]}`);
				[fStream.s, fStream.n] = endStream;
				stats.moveChecks++;
			}
		}
		stats.draws += oStream.n;
		return null;
	}

	blocked(board, cell) {
		const mask = this.original.state.obstacleMask.data;
		for (let k = 0; k < this.original.stride; k++) if (board[cell * this.original.stride + k] & mask[k]) return true;
		return false;
	}
	// Half the clicks go anywhere, half to a cell that is not like most of the level.
	pickCell(board, cells, r) {
		if (r.below(2)) return r.below(cells);
		const stride = this.original.stride, key = i => { let k = ''; for (let j = 0; j < stride; j++) k += board[i * stride + j] + ','; return k; };
		const count = new Map();
		for (let i = 0; i < cells; i++) { const k = key(i); count.set(k, (count.get(k) || 0) + 1); }
		const common = [...count].sort((a, b) => b[1] - a[1])[0][0], rest = [];
		for (let i = 0; i < cells; i++) if (key(i) !== common) rest.push(i);
		return rest.length ? rest[r.below(rest.length)] : r.below(cells);
	}
	rearrange(level, r) {
		const stride = this.original.stride, cells = level.width * level.height, objects = new Int32Array(level.objects);
		for (let n = 1 + r.below(Math.max(1, cells >> 2)); n > 0; n--) {
			const a = r.below(cells), b = r.below(cells);
			for (let k = 0; k < stride; k++) [objects[a * stride + k], objects[b * stride + k]] = [objects[b * stride + k], objects[a * stride + k]];
		}
		return { ...level, objects };
	}

	// Does the turn that went wrong also go wrong on its own, from the board before it?
	alone(m) {
		if (!m.before || m.dir === undefined) return null;
		try {
			const fast = this.makeFast(), O = this.original;
			const a = new Stream(0), b = new Stream(0);
			O.load(m.level, m.before, a);
			O.board().set(m.before);
			a.s = b.s = m.streamBefore; a.n = 0;
			fast.start({ width: m.width, height: m.height, objects: m.before }, new Stream(0));
			fast.b.load(m.before); fast.b.setRandom(b.uniform);
			const fo = O.turn(m.dir, m.coord, m.id), ff = fast.turn(m.dir, m.coord, m.id, !!(fo & F.NOSAVE));
			return !same(O.board(), fast.b.objects) || (fo & JUDGED) !== (ff & JUDGED) || a.n !== b.n;
		} catch (e) { return true; }
	}
}
function boardHash(board, level) {
	let a = level + 1, b = 5381;
	for (let i = 0; i < board.length; i++) { a = Math.imul(a ^ board[i], 16777619); a ^= a >>> 13; b = Math.imul(b, 33) ^ board[i]; }
	return (a >>> 0) * 2097152 + ((b >>> 0) & 2097151);
}

const newStats = () => ({
	episodes: 0, moves: 0, turns: 0, againTurns: 0, changedMoves: 0, changedTurns: 0, mouseMoves: 0, ticks: 0, undos: 0, restarts: 0, draws: 0,
	left: 0, looped: 0, loopedDiffers: 0, leftEarly: 0, endlessAgain: 0, originalCrashed: 0, jumps: 0, moveChecks: 0,
	flags: { WIN: 0, CANCEL: 0, RESTART: 0, CHECKPOINT: 0, UNDO: 0, MESSAGE: 0, NOSAVE: 0 }, levels: new Set(),
});

// ---- worker: plays chunks of games ----
let held = null;	// the last game, kept because the next chunk is often of the same one
function playChunk(task, options, pulse) {
	const t0 = Date.now(), stats = newStats(), mismatches = [];
	if (!held || held.name !== task.game) held = new Match(task.game, options);
	const m = held;
	const done = extra => ({
		task, stats, mismatches, ms: Date.now() - t0, levelCount: m.original ? m.original.levels.length : 0,
		seen: m.seen ? m.seen.size : 0, ruleHits: m.original ? [...m.original.ruleHits] : [], ruleCount: m.original ? m.original.ruleLines.size : 0, ...extra,
	});
	if (m.compileError) return done({ compileError: m.compileError });
	if (m.broken) return done({ broken: m.broken });
	m.seen.clear();
	for (let n = 0; stats.moves < task.moves; n++) {
		if (n > task.moves * 4) break;	// a game whose levels end before a move can be made
		const number = task.chunk * 1e6 + n;
		const bad = m.episode(number, options.episode === undefined ? task.moves - stats.moves : Infinity, stats, pulse);
		if (bad) {
			bad.alone = m.alone(bad);
			delete bad.before;
			mismatches.push(bad);
			held = null;	// a fresh program, in case the old one is in a bad state
			if (mismatches.length >= 3 || stats.moves >= task.moves) break;
			m.fast = m.makeFast();
		}
	}
	return done({});
}

if (!isMainThread) {
	const pulseCells = new Int32Array(workerData.shared);
	const pulse = (who, episode, move) => {
		pulseCells[1] = who; pulseCells[2] = Math.floor(episode / 1e6); pulseCells[3] = episode % 1e6; pulseCells[4] = move;
		Atomics.add(pulseCells, 0, 1);
	};
	parentPort.on('message', task => {
		let result;
		pulse(0, task.chunk * 1e6, 0);
		try { result = playChunk(task, workerData.options, pulse); }
		catch (e) { result = { task, refereeError: String(e.stack || e) }; held = null; }
		parentPort.postMessage(result);
	});
}

// ---- main thread: hands out the work and adds it up ----
function runTasks(tasks, options, onResult) {
	return new Promise(resolve => {
		let next = 0, active = 0;
		const stopped = new Set();
		const start = () => {
			const shared = new SharedArrayBuffer(20), cells = new Int32Array(shared);
			const w = new Worker(__filename, { workerData: { shared, options }, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
			let task = null, seen = -1, since = Date.now();
			active++;
			const finish = () => { clearInterval(timer); w.terminate(); if (--active === 0) resolve(); };
			const give = () => {
				do task = tasks[next++]; while (task && stopped.has(task.game));
				if (!task) return finish();
				since = Date.now();
				w.postMessage(task);
			};
			const die = why => {
				const t = task;
				clearInterval(timer); w.removeAllListeners(); w.on('error', () => {}); w.terminate();
				stopped.add(t.game);
				onResult({ task: t, stats: newStats(), mismatches: [{ game: t.game, seed: options.seed, episode: cells[2] * 1e6 + cells[3], move: cells[4], what: why }], ms: 0, seen: 0, ruleHits: [], ruleCount: 0, levelCount: 0 });
				if (next < tasks.length) start();
				if (--active === 0) resolve();
			};
			const timer = setInterval(() => {
				if (cells[0] !== seen) { seen = cells[0]; since = Date.now(); return; }
				if (Date.now() - since > options.patience) die(cells[1] === 1 ? `the original engine took over ${options.patience / 1000} s for one turn` : `the fast engine took over ${options.patience / 1000} s for one turn`);
			}, 500);
			w.on('message', r => {
				if (r.compileError || (r.mismatches && r.mismatches.length)) stopped.add(r.task.game);
				onResult(r);
				give();
			});
			w.on('error', e => die(`the worker died: ${e.message}`));
			give();
		};
		for (let i = 0; i < Math.min(options.jobs, Math.max(1, tasks.length)); i++) start();
	});
}

function makeTasks(games, options) {
	const tasks = [];
	for (const game of games) {
		const add = (total, first) => { for (let c = 0; total > 0; c++, total -= CHUNK) tasks.push({ game, chunk: first + c, moves: Math.min(total, CHUNK) }); };
		add(options.moves, 0);
		add(options.rearranged, REARRANGED);
	}
	return options.shard ? tasks.filter((t, i) => i % options.shard[1] === options.shard[0] - 1) : tasks;
}

function addUp(games, results) {
	const by = new Map(games.map(g => [g, { game: g, real: newStats(), rearranged: newStats(), mismatches: [], ruleHits: new Set(), ruleCount: 0, levelCount: 0, seen: 0, ms: 0, ran: false }]));
	for (const r of results) {
		const g = by.get(r.task.game);
		g.ran = true;
		for (const k of ['compileError', 'broken', 'refereeError']) if (r[k]) g[k] = r[k];
		if (!r.stats) continue;
		const into = r.task.chunk >= REARRANGED ? g.rearranged : g.real;
		for (const k in r.stats) {
			if (k === 'levels') for (const l of r.stats.levels) into.levels.add(l);
			else if (k === 'flags') for (const f in r.stats.flags) into.flags[f] += r.stats.flags[f];
			else into[k] += r.stats[k];
		}
		g.mismatches.push(...r.mismatches);
		for (const h of r.ruleHits) g.ruleHits.add(h);
		g.ruleCount = Math.max(g.ruleCount, r.ruleCount);
		g.levelCount = Math.max(g.levelCount, r.levelCount);
		if (r.task.chunk < REARRANGED) g.seen += r.seen;	// positions counted once a chunk
		g.ms += r.ms;
	}
	const list = [...by.values()].filter(g => g.ran);
	for (const g of list) {
		g.verdict = g.refereeError ? 'referee error' : g.compileError || g.mismatches.length ? 'FAIL' : g.broken ? 'not played' : 'pass';
		const m = g.real;
		g.weak = g.verdict !== 'pass' ? '' : m.moves === 0 ? 'no moves could be made' : m.changedMoves < m.moves / 100 ? `only ${m.changedMoves} of ${m.moves} moves changed the board` : g.seen < 30 ? `only ${g.seen} different positions` : '';
	}
	return list;
}

const command = (m, options) => `node tools/live/match.js --game ${JSON.stringify(m.game)}${options.seed === 1 ? '' : ` --seed ${options.seed}`}${options.engineGiven ? ` --engine ${options.engine}` : ''} --episode ${m.episode}`;

function printMismatch(m, options) {
	console.log(`\n  ${m.game}  level ${m.level} (line ${m.line}), seed ${m.seed}, episode ${m.episode}, move ${m.move}${m.turn ? `, turn ${m.turn}` : ''}`);
	if (m.input) console.log(`    input: ${m.input}    (last ones: ${m.inputs.join(' ')})`);
	console.log(`    ${m.what}`);
	for (const c of (m.cells || []).slice(0, 8)) console.log(`      cell ${c.x},${c.y}: original [${c.original}]  fast [${c.fast}]`);
	if (m.cells && m.cells.length > 8) console.log(`      and ${m.cells.length - 8} more cells`);
	if (m.leftEarly) console.log(`    note: here the original's look-ahead for AGAIN itself undid a turn or left the level`);
	if (m.alone !== undefined && m.alone !== null) console.log(`    ${m.alone ? 'This one turn alone, from the same board, goes wrong too.' : 'This turn alone, from the same board, is fine: something earlier (undo, checkpoint, left-over state) matters.'}`);
	if (m.trace) console.log(`    rule lines that acted in the original in this turn: ${m.trace.length ? squeeze(m.trace) : 'none'}`);
	console.log(`    again: ${command(m, options)}`);
}
const squeeze = lines => {
	const out = [];
	for (const l of lines) { const e = out[out.length - 1]; if (e && e[0] === l) e[1]++; else out.push([l, 1]); }
	return out.slice(0, 40).map(([l, n]) => n > 1 ? `${l} x${n}` : l).join(' ') + (out.length > 40 ? ' ...' : '');
};

function printSummary(list, options, seconds) {
	const dev = new Set(corpus.devGames()), shown = g => options.namesAll || options.game || dev.has(g.game);
	const fmt = n => n.toLocaleString('en-US');
	for (const [title, group] of [['Development games', list.filter(g => dev.has(g.game))], ['Held-back games', list.filter(g => !dev.has(g.game))]]) {
		if (!group.length) continue;
		const count = v => group.filter(g => g.verdict === v).length;
		const sum = (k, which = 'real') => group.reduce((s, g) => s + g[which][k], 0), flag = k => group.reduce((s, g) => s + g.real.flags[k] + g.rearranged.flags[k], 0);
		console.log(`\n${title}: ${group.length} played, ${count('pass')} match, ${count('FAIL')} FAIL${count('not played') ? `, ${count('not played')} could not be played` : ''}${count('referee error') ? `, ${count('referee error')} referee errors` : ''}`);
		console.log(`  ${fmt(sum('moves'))} moves on real levels (${fmt(sum('changedMoves'))} changed the board), ${fmt(sum('turns'))} boards compared, ${fmt(sum('againTurns'))} of them AGAIN turns`);
		console.log(`  ${fmt(sum('moves', 'rearranged'))} more on rearranged levels (${fmt(sum('changedMoves', 'rearranged'))} changed the board), ${fmt(sum('turns', 'rearranged'))} boards compared`);
		console.log(`  mouse ${fmt(sum('mouseMoves'))}, ticks ${fmt(sum('ticks'))}, undo ${fmt(sum('undos'))}, restart ${fmt(sum('restarts'))}, random numbers ${fmt(sum('draws'))}, checks of move() ${fmt(sum('moveChecks'))}`);
		console.log(`  turns that ended in: win ${fmt(flag('WIN'))}, cancel ${fmt(flag('CANCEL'))}, restart ${fmt(flag('RESTART'))}, checkpoint ${fmt(flag('CHECKPOINT'))}, undo ${fmt(flag('UNDO'))}, message ${fmt(flag('MESSAGE'))}; left the level ${fmt(sum('left'))}`);
		const levels = group.reduce((s, g) => s + g.levelCount, 0), touched = group.reduce((s, g) => s + g.real.levels.size, 0);
		const rules = group.reduce((s, g) => s + g.ruleCount, 0), hit = group.reduce((s, g) => s + g.ruleHits.size, 0);
		console.log(`  levels played ${fmt(touched)} of ${fmt(levels)}; rule lines that did something ${fmt(hit)} of ${fmt(rules)}; games never won ${group.filter(g => g.verdict === 'pass' && !(g.real.flags.WIN + g.rearranged.flags.WIN)).length}`);
		const both = k => sum(k) + sum(k, 'rearranged');
		const odd = [['originalCrashed', 'episodes ended by an error in the original, announced by the fast engine'], ['endlessAgain', 'AGAIN chains cut off'], ['looped', 'turns where the original gave up on an endless loop'], ['loopedDiffers', 'of those flags differ in LOOPED (not judged)'], ['leftEarly', 'turns where the original\'s look-ahead itself undid or left']];
		for (const [k, text] of odd) if (both(k)) console.log(`  note: ${fmt(both(k))} ${text}`);
		const weak = group.filter(g => g.weak);
		if (weak.length) console.log(`  weak evidence in ${weak.length}`);
	}
	const visible = list.filter(shown);
	for (const g of visible) {
		if (g.weak) console.log(`  weak evidence: ${g.game}: ${g.weak}`);
		if (g.verdict === 'not played') console.log(`  not played: ${g.game}: ${g.broken}`);
		if (g.refereeError) console.log(`  referee error: ${g.game}: ${g.refereeError}`);
	}
	if (options.list) {
		console.log('\nverdict     moves changed positions  wins rules        levels    seconds game');
		for (const g of visible) console.log(`${g.verdict.padEnd(10)}${String(g.real.moves).padStart(7)}${String(g.real.changedMoves).padStart(8)}${String(g.seen).padStart(10)}${String(g.real.flags.WIN + g.rearranged.flags.WIN).padStart(6)} ${`${g.ruleHits.size}/${g.ruleCount}`.padEnd(12)} ${`${g.real.levels.size}/${g.levelCount}`.padEnd(9)}${(g.ms / 1000).toFixed(1).padStart(8)} ${g.game}`);
	}
	const failed = visible.filter(g => g.verdict === 'FAIL');
	if (failed.length) console.log(`\nFailures (${failed.length} games${options.namesAll ? '' : ', held-back ones not listed'}):`);
	for (const g of failed) {
		if (g.compileError) console.log(`\n  ${g.game}: ${String(g.compileError).split('\n').slice(0, 4).join('\n    ')}`);
		for (const m of g.mismatches.slice(0, options.each)) printMismatch(m, options);
		if (g.mismatches.length > options.each) console.log(`    (and ${g.mismatches.length - options.each} more in this game)`);
	}
	const ok = list.length > 0 && list.every(g => g.verdict === 'pass');
	const bad = list.filter(g => g.verdict === 'FAIL').length, unplayed = list.filter(g => g.verdict !== 'pass' && g.verdict !== 'FAIL').length;
	console.log(`\n${ok ? 'PASS' : bad ? 'FAIL' : 'NO MISMATCH, BUT INCOMPLETE'}: ${list.filter(g => g.verdict === 'pass').length} of ${list.length} games match${unplayed ? `, ${unplayed} not judged` : ''}. ${seconds.toFixed(0)} s with ${options.jobs} worker${options.jobs === 1 ? '' : 's'}.`);
	return ok;
}

function writeJson(list, options, seconds) {
	const dev = new Set(corpus.devGames());
	let n = 0;
	fs.writeFileSync(options.json, JSON.stringify({
		seconds, jobs: options.jobs, moves: options.moves, rearranged: options.rearranged, seed: options.seed, shard: options.shard || null,
		games: list.map(g => {
			const hide = !options.namesAll && !options.game && !dev.has(g.game), flat = s => ({ ...s, levels: s.levels.size });
			return { game: hide ? `held-back ${++n}` : g.game, verdict: g.verdict, weak: g.weak, compileError: hide ? !!g.compileError : g.compileError, broken: g.broken, mismatches: hide ? g.mismatches.length : g.mismatches, real: flat(g.real), rearranged: flat(g.rearranged), positions: g.seen, rules: [g.ruleHits.size, g.ruleCount], levels: g.levelCount, ms: g.ms };
		}),
	}, null, '\t'));
}

async function play(games, options) {
	const t0 = Date.now(), results = [], tasks = makeTasks(games, options);
	let tick = Date.now();
	await runTasks(tasks, options, r => {
		results.push(r);
		if (!options.quiet && Date.now() - tick > 15000) { tick = Date.now(); process.stderr.write(`  ${results.length} of ${tasks.length} parts, ${((Date.now() - t0) / 1000).toFixed(0)} s\n`); }
	});
	return { list: addUp(games, results), seconds: (Date.now() - t0) / 1000 };
}

// One episode again, in this thread, with everything there is to say about it.
function replay(options) {
	const match = new Match(options.game, options);
	if (match.compileError) { console.log(match.compileError); return false; }
	if (match.broken) { console.log(match.broken); return false; }
	const stats = newStats(), m = match.episode(options.episode, Infinity, stats, () => {}, true);
	if (!m) {
		console.log(`Episode ${options.episode} of ${options.game}: no mismatch in ${stats.moves} moves, ${stats.turns} turns (${stats.changedMoves} moves changed the board).`);
		return true;
	}
	m.alone = match.alone(m);
	printMismatch(m, options);
	if (m.before) {
		console.log('\n  The board before that turn, objects by cell:');
		const O = match.original, stride = O.stride, keys = new Map(), rows = [];
		for (let y = 0; y < m.height; y++) {
			let row = '';
			for (let x = 0; x < m.width; x++) {
				const names = [];
				for (let k = 0; k < O.state.objectCount; k++) if (m.before[(y + x * m.height) * stride + (k >> 5)] & (1 << (k & 31))) names.push(O.state.idDict[k]);
				const key = names.join(', ');
				if (!keys.has(key)) keys.set(key, '.#abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[keys.size] || '?');
				row += keys.get(key);
			}
			rows.push(row);
		}
		console.log(rows.map(r => `    ${r}`).join('\n'));
		for (const [names, ch] of keys) console.log(`    ${ch} = ${names || '(empty)'}`);
	}
	return false;
}

function readOptions(argv) {
	const o = { moves: 20000, jobs: 2, seed: 1, engine: path.join(__dirname, '..', '..', 'src', 'js', 'live', 'fast_engine.js'), patience: 60000, each: 1 };
	const take = { '--moves': 'moves', '--rearranged': 'rearranged', '--jobs': 'jobs', '--seed': 'seed', '--episode': 'episode', '--patience': 'patience', '--each': 'each' };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const value = () => { if (++i >= argv.length) throw new Error(`${a} needs a value`); return argv[i]; };
		if (a in take) { o[take[a]] = Number(value()); if (!Number.isInteger(o[take[a]]) || o[take[a]] < 0) throw new Error(`${a} needs a whole number`); }
		else if (a === '--game') o.game = value();
		else if (a === '--engine') { o.engine = path.resolve(value()); o.engineGiven = true; }
		else if (a === '--sabotage') o.sabotage = value();	// '' or 'none': the original on both sides
		else if (a === '--backend') o.backend = value();
		else if (a === '--json') o.json = value();
		else if (a === '--shard') { o.shard = value().split('/').map(Number); if (!(o.shard[0] >= 1 && o.shard[0] <= o.shard[1])) throw new Error('--shard needs i/n, for example 1/4'); }
		else if (a === '--dev') o.dev = true;
		else if (a === '--names-all') o.namesAll = true;
		else if (a === '--list') o.list = true;
		else if (a === '--quiet') o.quiet = true;
		else if (a === '--self-test') o.selfTest = true;
		else throw new Error(`I don't know ${a}. The options are at the top of tools/live/match.js.`);
	}
	if (o.rearranged === undefined) o.rearranged = Math.round(o.moves / 10);
	return o;
}

async function main() {
	const options = readOptions(process.argv.slice(2));
	if (options.selfTest) return require('./match_sabotage.js').selfTest(play, options);
	if (options.sabotage === undefined && !fs.existsSync(options.engine)) throw new Error(`there is no ${options.engine} yet`);
	let games = options.dev ? corpus.devGames() : corpus.allGames();
	if (options.game) {
		games = corpus.allGames().filter(g => g === options.game || g === `${options.game}.txt`);
		if (!games.length) throw new Error(`${options.game} is not one of the example games`);
		options.game = games[0];
	}
	if (options.episode !== undefined) {
		if (!options.game) throw new Error('--episode needs --game');
		return replay(options);
	}
	const { list, seconds } = await play(games, options);
	if (options.json) writeJson(list, options, seconds);
	return printSummary(list, options, seconds);
}

if (isMainThread && require.main === module) main().then(ok => { process.exitCode = ok ? 0 : 1; }, e => { console.error(e.message); process.exitCode = 2; });
