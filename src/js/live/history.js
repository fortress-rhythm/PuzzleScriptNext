// What broke it? Given a text that worked and the text there is now, finds the
// fewest changed lines that have to go back for it to work again, by trying.
// See README.md in this folder.
'use strict';
var LiveHistory = (function () {
	const MOST = 120;            // more changed lines than this and there is no telling

	// How alike two lines are, 0 to 1.
	function alike(a, b) {
		a = a.trim(); b = b.trim();
		if (!a || !b) return 0;
		const short = Math.min(a.length, b.length);
		let i = 0, j = 0;
		while (i < short && a[i] === b[i]) i++;
		while (j < short - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
		return (i + j) / Math.max(a.length, b.length);
	}

	// The two texts side by side: [{same: line}] and [{before, after, at}], where
	// before is null for an added line and after is null for one taken out. at is the
	// place in the new text, from 0. null when too much is different.
	function align(before, after) {
		const a = before.split('\n'), b = after.split('\n');
		let top = 0, end = 0;
		while (top < a.length && top < b.length && a[top] === b[top]) top++;
		while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
		const m = a.length - top - end, n = b.length - top - end;
		if ((m + 1) * (n + 1) > 400000) return null;
		const cost = new Float64Array((m + 1) * (n + 1)), step = new Uint8Array((m + 1) * (n + 1)), w = n + 1;
		for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) {
			if (!i && !j) continue;
			let best = Infinity, how = 0;
			if (i && cost[(i - 1) * w + j] + 1 < best) { best = cost[(i - 1) * w + j] + 1; how = 1; }
			if (j && cost[i * w + j - 1] + 1 < best) { best = cost[i * w + j - 1] + 1; how = 2; }
			if (i && j) {
				const x = a[top + i - 1], y = b[top + j - 1], s = x === y ? 1 : alike(x, y);
				const c = cost[(i - 1) * w + j - 1] + (s === 1 && x === y ? 0 : s >= 0.3 ? 0.1 + 2 * (1 - s) : Infinity);
				if (c <= best) { best = c; how = 3; }
			}
			cost[i * w + j] = best; step[i * w + j] = how;
		}
		const middle = [];
		for (let i = m, j = n; i || j;) {
			const how = step[i * w + j];
			if (how === 3) { i--; j--; middle.push(a[top + i] === b[top + j] ? { same: a[top + i] } : { before: a[top + i], after: b[top + j] }); }
			else if (how === 1) middle.push({ before: a[top + --i], after: null });
			else middle.push({ before: null, after: b[top + --j] });
		}
		// A line written anew in the place of another counts as changed.
		const out = [];
		let run = [];
		const flush = () => {
			const gone = run.filter(x => x.after === null), come = run.filter(x => x.before === null);
			const k = Math.min(gone.length, come.length);
			for (let i = 0; i < k; i++) out.push({ before: gone[i].before, after: come[i].after });
			out.push(...gone.slice(k), ...come.slice(k));
			run = [];
		};
		for (const x of middle.reverse()) {
			if (x.same === undefined && (x.before === null || x.after === null)) run.push(x);
			else { flush(); out.push(x); }
		}
		flush();
		const all = [...a.slice(0, top).map(same => ({ same })), ...out, ...a.slice(a.length - end).map(same => ({ same }))];
		let at = 0;
		for (const x of all) { x.at = at; if (x.same !== undefined || x.after !== null) at++; }
		return all;
	}
	// The new text with the changes in the set taken back.
	function without(all, set) {
		const out = [];
		for (const x of all) {
			const line = x.same !== undefined ? x.same : set.has(x) ? x.before : x.after;
			if (line !== null) out.push(line);
		}
		return out.join('\n');
	}

	// options: { before, after, goal, others, compile, engine, solver, budget, slice }
	//   goal     null: the game has to compile. Or a level that has to be winnable:
	//            { from: its number among the levels then, to: its number now, line, height, moves: the answer then }
	//   others   more such levels: which of them does the same change put right?
	//   errors   line numbers the compiler complains about, tried first
	// A generator that yields between tries. Returns { changes: [{line, before, after}], tested, others: [to] } or null.
	function* steps(options) {
		const { before, after, goal, compile, engine, solver } = options;
		const all = align(before, after), units = all ? all.filter(x => x.same === undefined) : [];
		if (!units.length || units.length > MOST) return null;
		let left = options.budget || 4000, clock = performance.now();
		const now = goal && options.levelsNow, then = goal && options.levelsThen;

		// Can the level be won in this state of the game?
		function wins(made, level, look) {
			const real = made.state.levels.filter(l => l.objects && l.width);
			const l = real[real.length === now ? level.to : real.length === then ? level.from : -1];
			if (!l) return false;
			if (solver.replay(made.program, l, level.moves, made.state).won) return true;
			if (!look) return false;
			const j = solver.start(made.program, l, { state: made.state, engine, maxMB: 60 });
			for (const end = performance.now() + look; performance.now() < end && !j.step(20) && !(j.result().status === 'won'););
			return j.result().status === 'won';
		}
		function build(set) {
			const c = compile(without(all, set));
			if (!c || !c.state || c.errors && c.errors.length) return null;
			if (!goal) return { state: c.state };
			const program = engine.compile(c.state);
			return program.unsupported ? null : { state: c.state, program };
		}
		const cures = (set, look) => { const made = build(set); return !!made && (!goal || wins(made, goal, look)); };
		// Time spent waiting for others doesn't count.
		const pause = function* () { left -= performance.now() - clock; yield; clock = performance.now(); };

		// One line by itself, the likeliest first.
		const near = u => (options.errors || []).includes(u.at + 1) || goal && u.at + 1 >= goal.line && u.at + 1 < goal.line + goal.height;
		const order = [...units.filter(near), ...units.filter(u => !near(u))];
		let found = null;
		for (const look of goal && units.length <= 12 ? [0, 250] : [0]) {
			for (const u of order) {
				if (found || left < 0) break;
				yield* pause();
				if (cures(new Set([u]), look)) found = new Set([u]);
			}
		}
		// Or several: start with all of them and leave out what isn't needed.
		let tested = true;
		if (!found) {
			found = new Set(units);
			for (let size = Math.ceil(units.length / 2); ; size = Math.ceil(size / 2)) {
				for (let i = 0; i < units.length && found.size > 1; i += size) {
					const less = new Set(found);
					units.slice(i, i + size).forEach(u => less.delete(u));
					if (less.size === found.size || !less.size) continue;
					if (left < 0) { tested = false; break; }
					yield* pause();
					if (cures(less, 0)) found = less;
				}
				if (size === 1 || !tested) break;
			}
		}
		const others = [];
		if (goal && (options.others || []).length) {
			yield* pause();
			const made = build(found);
			if (made) for (const l of options.others) if (wins(made, l, 0)) others.push(l.to);
		}
		return { changes: units.filter(u => found.has(u)).map(u => ({ line: u.at + 1, before: u.before, after: u.after })), tested, others };
	}

	return { align, without, steps };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveHistory;
