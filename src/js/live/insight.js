// Hints for a level that can be won, and warnings about ways of winning it that
// its maker may not have meant. See README.md in this folder.
'use strict';
var LiveInsight = (function () {
	const solver = () => (typeof LiveSolver !== 'undefined' ? LiveSolver : require('./solver.js'));
	const engine = () => (typeof FastEngine !== 'undefined' ? FastEngine : require('./fast_engine.js'));
	const has = (a, i) => (a[i >> 5] >>> (i & 31)) & 1;
	const NAMES = { '-1': 'wait', 0: 'up', 1: 'left', 2: 'down', 3: 'right', 4: 'action' };

	function names(state) {
		return id => '"' + state.idDict[id].replace(/_/g, ' ') + '"';
	}
	const place = (i, h) => ({ x: Math.floor(i / h), y: i % h });
	const words = (i, h) => 'row ' + (i % h + 1) + ', column ' + (Math.floor(i / h) + 1);
	const list = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

	// Things worth talking about: read by a rule or win condition that matters, and
	// not the player or the background.
	function pieces(state, g, info) {
		const out = [];
		for (let o = 0; o < g.count; o++) {
			if (!has(info.matter, o) || !has(info.possible, o) || has(g.player, o)) continue;
			if (g.layerOf[o] === state.backgroundlayer) continue;
			if (Object.values(g.mouse).includes(o)) continue;
			out.push(o);
		}
		return out;
	}

	// What each move did to the pieces: [{turn, gone: [[object, cell]], came: [[object, cell]]}]
	function events(boards, S, ids) {
		const out = [];
		for (let t = 1; t < boards.length; t++) {
			const a = boards[t - 1], b = boards[t], gone = [], came = [];
			for (let i = 0; i < a.length; i++) {
				const d = a[i] ^ b[i];
				if (!d) continue;
				for (const o of ids) if ((o >> 5) === i % S && (d >>> (o & 31)) & 1) ((a[i] >>> (o & 31)) & 1 ? gone : came).push([o, Math.floor(i / S)]);
			}
			if (gone.length || came.length) out.push({ turn: t, gone, came });
		}
		return out;
	}

	const say = m => (m.button ? (m.kind === 'drag' ? 'drag to ' : m.kind === 'release' ? 'let go at ' : (m.button === 'right' ? 'right-click ' : 'click ')) + 'row ' + (m.y + 1) + ', column ' + (m.x + 1) : NAMES[m.dir]);
	// "right 3 times, up"
	function route(moves) {
		const out = [];
		for (let i = 0; i < moves.length;) {
			let n = 1;
			while (i + n < moves.length && !moves[i].button && moves[i + n].dir === moves[i].dir && !moves[i + n].button) n++;
			out.push(say(moves[i]) + (n === 2 ? ' twice' : n > 2 ? ' ' + n + ' times' : ''));
			i += n;
		}
		return out.join(', ');
	}

	// From vague to exact: [{text, cells: [{x, y}]}]
	function hints(program, level, result, more) {
		if (!result || result.status !== 'won') return [];
		const state = (more && more.state) || program.state, moves = result.movesDetail || [];
		if (!moves.length) return [{ text: 'It is already won before the first move.', cells: [] }];
		const S = solver(), h = level.height, run = S.replay(program, level, moves, state);
		const g = S.readGame(state), info = S.readLevel(g, run.boards[0], program.inputs);
		const name = names(state), out = [];
		// Pieces that something is always happening to (animation) tell nobody anything.
		const all = events(run.boards, run.S, pieces(state, g, info));
		const busy = new Map();
		for (const e of all) for (const o of new Set(e.gone.concat(e.came).map(x => x[0]))) busy.set(o, (busy.get(o) || 0) + 1);
		const placed = new Set();
		for (let i = 0; i < level.objects.length; i++) for (let v = level.objects[i]; v; v &= v - 1) placed.add((i % run.S) * 32 + 31 - Math.clz32(v & -v));
		const usual = o => placed.has(o) && !(moves.length > 5 && busy.get(o) >= moves.length * 0.9);
		// Best to talk of what is pushed or what winning asks for, when there is any of it.
		const main = o => has(info.movers, o) || g.wins.some(w => has(w.a, o) || (has(w.b, o) && w.a.some((v, i) => v & ~w.b[i])));
		const some = all.some(e => e.gone.some(x => usual(x[0]) && main(x[0])));
		const steady = o => usual(o) && (!some || main(o));
		const first = all.find(e => e.gone.some(x => steady(x[0])));
		if (first) {
			const [o, from] = first.gone.find(x => steady(x[0]));
			out.push({ text: 'Look at the ' + name(o) + ' at ' + words(from, h) + ' first.', cells: [place(from, h)] });
			// Follow it until something else is touched.
			let at = from, end = first.turn, lost = -1, byPlayer = false;
			const where = b => { for (let i = 0; i < b.length; i++) if (b[i] & g.player[i % run.S]) return Math.floor(i / run.S); return -1; };
			for (const e of all) {
				if (e.turn < first.turn) continue;
				if (!e.gone.some(x => x[0] === o && x[1] === at)) { if (e.gone.some(x => steady(x[0]))) break; continue; }
				const to = e.came.filter(x => x[0] === o).sort((p, q) => Math.abs(p[1] - at) - Math.abs(q[1] - at))[0];
				end = e.turn;
				if (!to) {
					// Gone. Either the player walked onto it, or it was pushed or fell one step further.
					lost = at; byPlayer = where(run.boards[e.turn]) === at && where(run.boards[e.turn - 1]) !== at && !has(info.movers, o);
					if (!byPlayer && has(info.movers, o)) {
						const p = where(run.boards[e.turn]), q = where(run.boards[e.turn - 1]), step = p - q;
						if (p === at && p >= 0 && q >= 0 && [1, -1, h, -h].includes(step)) lost = at + step;
					}
					at = -1; break;
				}
				at = to[1];
			}
			if (at >= 0 && at !== from) out.push({ text: 'Get that ' + name(o) + ' to ' + words(at, h) + '.', cells: [place(from, h), place(at, h)] });
			else if (at < 0 && byPlayer) out[0] = { text: 'Walk to the ' + name(o) + ' at ' + words(from, h) + ' first.', cells: [place(from, h)] };
			else if (at < 0 && lost !== from) out.push({ text: 'Get that ' + name(o) + ' to ' + words(lost, h) + ', where it disappears.', cells: [place(from, h), place(lost, h)] });
			else if (at < 0) out.push({ text: 'That ' + name(o) + ' disappears from where it is.', cells: [place(from, h)] });
			const next = all.find(e => e.turn > end && e.gone.some(x => steady(x[0]) && (x[0] !== o || x[1] !== at)));
			if (next) { const [q, c] = next.gone.find(x => steady(x[0]) && (x[0] !== o || x[1] !== at)); out.push({ text: 'After that comes the ' + name(q) + ' at ' + words(c, h) + '.', cells: [place(c, h)] }); }
			out.push({ text: (first.turn > 1 ? 'To begin: ' : 'The first move is ') + route(moves.slice(0, first.turn)) + '.', cells: [] });
		} else {
			// Only walking. Show where the player should be half way.
			const where = b => { for (let i = 0; i < b.length; i++) if (b[i] & g.player[i % run.S]) return Math.floor(i / run.S); return -1; };
			const mid = where(run.boards[Math.floor((run.boards.length - 1) / 2)]);
			out.push({ text: 'Nothing needs moving here: it is about finding the way.', cells: [] });
			if (mid >= 0 && moves.length > 3) out.push({ text: 'The way goes through ' + words(mid, h) + '.', cells: [place(mid, h)] });
			out.push({ text: (moves.length > 1 ? 'It starts with ' : 'The only move is ') + route(moves.slice(0, moves.length <= 3 ? 1 : Math.min(4, Math.floor(moves.length / 2)))) + '.', cells: [] });
		}
		return out;
	}

	// ---- shortcuts -----------------------------------------------------------------

	const meets = (a, b) => a.some((v, i) => v & b[i]);
	const holds = (objects, S, o) => { const bit = 1 << (o & 31); for (let i = o >> 5; i < objects.length; i += S) if (objects[i] & bit) return true; return false; };

	// Ways of winning the maker may not have meant: [{kind, text, moves, cells}].
	// result: the answer found for this level, or nothing (then it is looked for).
	function shortcuts(source, compile, levelIndex, result, options) {
		const steps = shortcutSteps(source, compile, levelIndex, result, options);
		for (;;) { const s = steps.next(); if (s.done) return s.value; }
	}
	// The same in small pieces: a generator that yields between stretches of
	// searching of options.slice ms (25), and returns the list.
	function* shortcutSteps(source, compile, levelIndex, result, options) {
		const slice = (options && options.slice) || 25;
		const made = compile(source), state = made && (made.state || made);
		if (!state || !state.levels || (made.errors && made.errors.length)) return [];
		const level = state.levels[levelIndex];
		if (!level || !level.objects) return [];
		const S = solver(), program = engine().compile(state);
		if (program.unsupported) return [];
		const solve = function* (l, ms, more) { const j = S.start(program, l, Object.assign({ state, engine: engine(), maxMB: 96 }, more)); let spent = 0; yield; while (spent < ms) { const t = Date.now(), done = j.step(slice); spent += Math.max(1, Date.now() - t); if (done || (more && j.best)) break; yield; } return j.result(); };
		if (!result || result.status !== 'won' || !result.movesDetail) result = yield* solve(level, 1000);
		if (result.status !== 'won') return [];
		const moves = result.movesDetail, text = result.moves, cells = [];
		if (!moves.length) return [{ kind: 'won-at-start', text: 'This level is won before the player does anything. You may not have meant this.', moves: '', cells }];
		const g = S.readGame(state);
		{
			const b = program.board(level.width, level.height);
			b.load(S.replay(program, level, [], state).boards[0]);
			if (g.wins.length && b.won()) return [{ kind: 'won-at-start', text: 'This level starts already won: whatever the player does first ends it. You may not have meant this.', moves: text, cells }];
		}
		if (moves.length === 1) return [{ kind: 'first-move', text: 'One move wins this level (' + say(moves[0]) + '). You may not have meant this.', moves: text, cells }];

		const out = [], name = names(state);
		const real = state.levels.map((l, i) => i).filter(i => state.levels[i].objects && state.levels[i].width);
		const earlier = real.filter(i => i < levelIndex);
		const run = S.replay(program, level, moves, state);
		const info = S.readLevel(g, run.boards[0], program.inputs);
		// New here: no earlier level has it. Left alone: rules can move it or take it
		// away, yet the answer never does either to any of them. Things that only get
		// in the way or never change say nothing about what was meant.
		const goal = o => g.wins.some(w => has(w.a, o) || (has(w.b, o) && w.b.some((v, i) => info.possible[i] & ~v)));
		const touched = new Set();
		for (const e of events(run.boards, run.S, pieces(state, g, info))) for (const x of e.gone) touched.add(x[0]);
		const fresh = pieces(state, g, info).filter(o => !goal(o) && holds(level.objects, g.S, o)
			&& (has(info.movers, o) || has(info.gone, o)) && !earlier.some(i => holds(state.levels[i].objects, g.S, o))
			// by something the player or a moving thing has a part in
			&& (has(info.movers, o) || info.used.some(r => r.cells.some(c => c.writes && has(c.writes.gone, o)) && r.cells.some(c => [c.present, ...c.any].some(a => meets(a, g.player) || a.some((v, i) => v & info.movers[i] & ~(i === o >> 5 ? 1 << (o & 31) : 0)))))));
		let idle = fresh.filter(o => !touched.has(o)), how = moves, letters = text;
		// This answer uses them all. Is there another that doesn't?
		if (!idle.length) for (const o of fresh.slice(0, 4)) {
			const other = yield* solve(level, 400, { avoid: [o] });
			if (other.status === 'won' && other.moves) { idle = [o]; how = other.movesDetail; letters = other.moves; break; }
		}
		if (idle.length) {
			const h = level.height;
			for (let i = 0; i < level.objects.length; i++) if (idle.some(o => (o >> 5) === i % g.S && (level.objects[i] >>> (o & 31)) & 1)) cells.push(place(Math.floor(i / g.S), h));
			const what = list(idle.slice(0, 3).map(o => 'the ' + name(o)));
			out.push({ kind: 'piece-not-needed', text: (real.length > 1 ? 'This is the first level with ' : 'This level has ') + what + ', but it can be won in ' + how.length + ' moves without touching ' + (cells.length > 1 ? 'any of them' : 'it') + '. You may not have meant this.', moves: letters, cells });
		}
		if (!out.length && earlier.length && result.shortest && moves.length <= 6) {
			const before = yield* solve(state.levels[earlier[earlier.length - 1]], 600);
			if (before.status === 'won' && before.shortest && before.moves.length >= 12 && moves.length * 4 <= before.moves.length)
				out.push({ kind: 'much-shorter', text: 'This level can be won in ' + moves.length + ' moves, while the one before it takes ' + before.moves.length + '. You may not have meant this.', moves: text, cells: [] });
		}
		return out;
	}
	return { hints, shortcuts, shortcutSteps };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveInsight;
