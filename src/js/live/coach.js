// Helps with the course's exercises. The panel knows what an exercise should do (the checks
// in exercises.js), so when a check fails this tries small changes to the student's own rules
// until more checks pass, and then says where to look and why, not what the answer is.
//
//   LiveCoach.look(source, { compile, FastEngine, exercises }) -> null or
//   { id, kind: 'line' | 'missing' | 'trace', line, about, say, hints: [first] or [first, stronger], before, after, afterKind, all, why, sure, begun, work }
//
// kind 'line': hints[0] says where and why, hints[1] is stronger, before and after are the line
//   as it is and as it could be. Show each only when asked for. all: with that change every check passes.
//   after is null unless all. afterKind 'line': after is what the line could be. 'advice': it is a few words
//   that go after "What to try:". why: the kind of change, or 'where' when it only knows where to look.
//   why 'given': a line that came with the exercise is gone or changed, and having it back helps. When it is gone, line is
//   where it belongs (the line it goes above, or the heading it goes under), and after is advice.
//   When it is gone and having it back isn't enough, hints[1] of any kind starts with that rule.
// kind 'missing': the rule isn't there yet. line, before and after are null.
// kind 'trace': no line is clearly to blame, so it says what the student's rules really do in the check: which of them
//   work and what they change, or that none does and what the nearest one is waiting for. These are facts, not guesses.
//   line: the rule it talks about, or null. before and after are null.
// say: { lead, steps: [..], marks: [{ board: 'start' | 'expect' | 'got', row, col, what }] }: the first hint in parts.
//   lead: the one sentence that matters. steps: at most four short lines, one for each key press or rule.
//   marks: the one or two things or squares the lead speaks of, on each board where they are. None when there is no such square.
//   row and col count from 1 in the check's map. what: a thing's name, or what is in that square.
//   'got' is the board as the student's rules leave it. hints[0] says the same in one piece of plain text.
// why 'picture': the board looks right, and still the rule took the Background out of a square. why 'twice': it writes things in
//   their new squares and leaves a sign in front of them as well.
// hints has only one when there is nothing useful to add.
// about: { name, map, keys, expect }: the check it talks about, always the first one that fails (own checks, then extra).
// null: nothing to say (not an exercise, all done, or doesn't compile).
// LiveCoach.steps(source, options) is the same as a generator that stops for breath after every few tries.
//
// Work is counted in versions tried, never timed. The new rules it tries out are plain shapes that fit
// any game. They only show that a rule is missing, and are never given away. No answers are in here.
'use strict';
var LiveCoach = (function () {
	const SECTIONS = /^(tags|objects|legend|sounds|collisionlayers|mappings|rules|winconditions|levels)$/i;
	const MODS = new Set(['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'stationary', 'parallel', 'perpendicular', 'no', 'random', 'randomdir', 'action', 'horizontal', 'vertical', 'orthogonal']);
	const COMMANDS = /^(cancel|checkpoint|restart|win|again|undo|nosave|quit|sfx\d+)$/i;
	const WAYS = ['up', 'down', 'left', 'right', 'horizontal', 'vertical'];
	const GOES = new Set(['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'parallel', 'perpendicular', 'horizontal', 'vertical', 'orthogonal', 'randomdir']);
	const KEYS = { U: 0, L: 1, D: 2, R: 3, X: 4, T: -1 };
	// Exercises that hand out broken rules to mend. In the others the rules that come with it are fine.
	const TO_MEND = new Set(['08', '11']);
	const GIVEN = 2.2;                   // how unlikely it is that a line that came with the exercise is wrong
	const MOST = 620;                    // versions tried, about three milliseconds each; games with many rules count double or more
	// The COLLISIONLAYERS each exercise comes with (tools/live/coach/check.js --layers says when these are out of date).
	const LAYERS = {
		'01': ['background', 'target', 'player,wall,crate'],
		'02': ['background', 'target', 'player,wall,crate'],
		'03': ['background', 'target', 'player,wall,crate,barrel'],
		'04': ['background', 'eastonly,northonly,goal', 'player,wall'],
		'05': ['background', 'target,hole', 'player,wall,crate'],
		'06': ['background', 'pedestal,coin', 'player,wall,gem'],
		'07': ['background', 'key,goal', 'player,wall,door', 'haskey'],
		'08': ['background', 'gateopen', 'player,wall,gateshut'],
		'09': ['background', 'target', 'player,wall,crate,magnet'],
		'10': ['background', 'player,wall,boulder'],
		'11': ['background', 'portala,portalb', 'player,wall'],
		'12': ['background', 'water,bridge,coin,exit', 'player,wall,crate']
	};
	const low = s => String(s).toLowerCase();

	// ---- reading ----
	// Every line as lead + code + tail, where lead and tail are blanks and notes.
	function readLines(source) {
		const raw = source.replace(/\r\n?/g, '\n').split('\n'), out = [];
		let depth = 0, section = '';
		for (const text of raw) {
			let a = -1, b = -1, broken = false, inNote = false;
			for (let i = 0; i < text.length; i++) {
				const c = text[i];
				if (c === '(') { depth++; inNote = true; } else if (c === ')' && depth) { depth--; } else if (!depth && c === '/' && text[i + 1] === '/') break;
				else if (!depth && !/\s/.test(c)) { if (a < 0) a = i; else if (inNote && b >= 0) broken = true; b = i; inNote = false; }
			}
			const code = a < 0 ? '' : text.slice(a, b + 1), l = { text, code, lead: a < 0 ? '' : text.slice(0, a), tail: a < 0 ? '' : text.slice(b + 1), section, broken };
			if (SECTIONS.test(code)) { section = low(code); l.section = ''; l.head = section; } else if (/^=+$/.test(code)) l.code = '';
			out.push(l);
		}
		return out;
	}
	function readRule(code) {
		const at = code.indexOf('->');
		if (at < 0) return null;
		const side = (s, left) => {
			const o = { pre: [], cells: [], post: [] }, first = s.indexOf('['), last = s.lastIndexOf(']');
			if (first < 0) { if (left || s.includes(']')) return null; o.post = s.trim().split(/\s+/).filter(Boolean); return o; }
			if (last < first) return null;
			o.pre = s.slice(0, first).trim().split(/\s+/).filter(Boolean); o.post = s.slice(last + 1).trim().split(/\s+/).filter(Boolean);
			for (const part of s.slice(first + 1, last).split(/\]\s*\[/)) {
				if (/[[\]]/.test(part)) return null;
				o.cells.push(part.split('|').map(c => {
					const w = c.trim().split(/\s+/).filter(Boolean), atoms = [];
					if (w.length === 1 && w[0] === '...') return null;
					for (let i = 0; i < w.length; i++) { if (MODS.has(low(w[i])) && i + 1 < w.length) { atoms.push({ m: low(w[i]), n: w[i + 1] }); i++; } else atoms.push({ m: '', n: w[i] }); }
					return atoms;
				}));
			}
			return o;
		};
		const L = side(code.slice(0, at), true), R = side(code.slice(at + 2), false);
		if (!L || !R || L.post.length || R.pre.length || R.post.some(c => !COMMANDS.test(c))) return null;
		return { prefix: L.pre.map(low), L: L.cells, R: R.cells, cmds: R.post };
	}
	const writeCell = c => c === null ? ' ... ' : ' ' + c.map(a => (a.m ? a.m + ' ' : '') + a.n + ' ').join('');
	const writeSide = s => s.map(p => '[' + p.map(writeCell).join('|') + ']').join(' ');
	const writeRule = r => [r.prefix.join(' '), writeSide(r.L), '->', writeSide(r.R), r.cmds.join(' ')].filter(Boolean).join(' ');
	const copy = r => ({ prefix: r.prefix.slice(), L: r.L.map(p => p.map(c => c && c.map(a => ({ m: a.m, n: a.n })))), R: r.R.map(p => p.map(c => c && c.map(a => ({ m: a.m, n: a.n })))), cmds: r.cmds.slice() });

	// ---- trying a version ----
	const REST = {};          // thrown when a stretch that can't stop half-way has done enough for one step: after a pause it is begun again
	function bench(drill, o) {
		const maps = [], at = [], seen = new Map(), F = o.FastEngine.F;
		// Every board counts at its own size. Making a version ready for each size is slow, so the versions that are tried for an exercise are
		// first played in one size for all, and those that make a check pass there again at the real sizes (settle).
		for (const c of drill.cases) { const e = Array.isArray(c.expect); at.push([maps.length, e ? maps.length + 1 : -1]); maps.push(c.map); if (e) maps.push(c.expect); }
		const wide = Math.max(...maps.map(m => m[0].length)), high = Math.max(...maps.map(m => m.length));
		// Only one tiny level is compiled with the game. The boards are filled in here, which is much quicker.
		const levels = '\nLEVELS\n\n.\n', glyphs = [...new Set(['.'].concat(maps.flatMap(m => m.flatMap(r => [...r]))))], filled_ = new Map();
		const cellOf = (state, g) => {
			const ids = state.glyphDict[g] || state.glyphDict[low(g)], d = new Int32Array(state.STRIDE_OBJ), ground = state.layerMasks[state.backgroundlayer].data;
			if (!ids) return d;
			for (const id of ids) if (id >= 0) d[id >> 5] |= 1 << (id & 31);
			if (!d.some((v, i) => v & ground[i])) d[state.backgroundid >> 5] |= 1 << (state.backgroundid & 31);
			return d;
		};
		const fill = (state, one) => {
			const S = state.STRIDE_OBJ, cells = {}, key = one + ' ' + glyphs.map(g => (cells[g] = cellOf(state, g)).join()).join('|');
			return filled_.get(key) || filled_.set(key, maps.map(m => { const W = one ? wide : m[0].length, H = one ? high : m.length, out = new Int32Array(W * H * S); for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
				const c = cells[m[y] && m[y][x] || '.'];
				for (let k = 0; k < S; k++) out[(x * H + y) * S + k] = c[k];
			} return out; })).get(key);
		};

		const b = { tried: 0, state: null, load: 0, rest: Infinity };
		// enough done for one step?
		b.tired = () => b.load >= 6 && !(b.load = 0);
		b.run = (lines, round) => {
			let text = round ? ' ' : '', at_ = [0], n_ = 1;
			for (const [i, l] of lines.entries()) { if (l.head === 'levels') break; if (l.head || l.code) text += l.code + '\n'; else if (l.section === 'objects' || l.section === '') text += '\n'; else continue; at_[n_++] = i; }
			if (seen.has(text)) return seen.get(text);
			if (b.rest-- <= 0) throw REST;
			b.tried++; b.load++;
			const first = b.tried === 1 || !!round;
			let r = null;
			const c = o.compile(text + levels);
			if (!c.errors.length && c.state && glyphs.every(g => g === '.' || c.state.glyphDict[g] || c.state.glyphDict[low(g)])) {
				let program = null;
				try { program = o.FastEngine.compile(c.state); } catch (e) { program = null; }
				if (program && !program.unsupported) { program.backend = 'js'; if (!b.state) { b.state = c.state; b.at = at_; b.program = program; } if (!first) b.tried += Math.floor(c.state.rules.reduce((a, g) => a + g.length, 0) / 40); const one = !!drill.id && !!b.base; r = play(c.state, program, first, one); if (one && r) r = settle(c.state, program, first, r); if (!b.base) b.base = r; }
			}
			seen.set(text, r);
			return r;
		};
		// one check again with the first version, with other keys if need be: the board at the end
		b.replay = (i, keys) => {
			const state = b.state, filled = b.filled = b.filled || fill(state), map = maps[at[i][0]], board = b.program.board(map[0].length, map.length), l = filled[at[i][0]];
			let won = false; board.load(l);
			for (const k of keys) if (k in KEYS) { const fl = board.move(KEYS[k]); if (fl & (F.CRASH | F.RESTART)) return null; if (fl & F.WIN) won = true; }
			return { cells: l, want: at[i][1] < 0 ? null : filled[at[i][1]], wide: map[0].length, high: map.length, won, objects: board.objects.slice() };
		};
		const shownIn = state => { const shown = new Int32Array(state.STRIDE_OBJ); for (const k in state.glyphDict) if (k.length === 1) for (const id of state.glyphDict[k]) if (id >= 0) shown[id >> 5] |= 1 << (id & 31); return shown; };
		b.like = (now, want, state) => { const shown = shownIn(state || b.state), S = shown.length; return !now.some((x, k) => (x ^ want[k]) & shown[k % S]); };
		// Does it make that check pass at the real size too? Following the rules is quicker than making it ready for each size.
		const settle = (state, program, first, r) => {
			const was = b.base.pass, gained = r.pass.map((p, i) => p && !was[i] ? i : -1).filter(i => i >= 0), real = fill(state, false); if (!gained.length) return r;
			const pass = r.pass.slice(); let stuck = false; b.load++;
			const look = i => {
				const c = drill.cases[i], m = maps[at[i][0]], t = follow(state, real[at[i][0]], m[0].length, m.length, c.keys || '', true);
				if (t && !t.turns.some(u => u.round)) pass[i] = c.expect === 'win' ? t.won : c.expect === 'no win' ? !t.won : b.like(t.end, real[at[i][1]], state);
				else { const v = play(state, program, first, false, i); if (v) pass[i] = v.pass[0]; else stuck = true; }
				return pass[i];
			};
			// what it breaks only matters then
			if (gained.map(look).some(p => p)) was.forEach((p, i) => { if (p && !stuck) look(i); });
			return stuck ? null : Object.assign(r, { pass, miss: r.miss.map((m, i) => pass[i] ? 0 : m || 1), passed: pass.filter(Boolean).length });
		};
		function play(state, program, first, one, only) {
			const S = state.STRIDE_OBJ, filled = fill(state, one), shown = shownIn(state), pass = [], miss = [], ends = [];
			let stuck = false;
			drill.cases.forEach((c, i) => {
				if (stuck || only !== undefined && only !== i) return;
				const l = filled[at[i][0]], map = maps[at[i][0]], H = one ? high : map.length, board = program.board(one ? wide : map[0].length, H);
				let won = false, crash = false;
				if (board.setRandom) { let s = 7; board.setRandom(() => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (s >>> 0) / 4294967296; }); }
				board.load(l);
				for (const k of c.keys || '') if (k in KEYS) { const fl = board.move(KEYS[k]); if (fl & F.WIN) won = true; if (fl & F.CRASH) crash = true; if (fl & F.LOOPED && !first) { stuck = true; b.tried += 4; return; } if (fl & F.RESTART) board.load(l); }
				const now = board.objects, cells = f => { for (let x = 0; x < map[0].length; x++) for (let k = x * H * S; k < (x * H + map.length) * S; k++) f(k); };
				let bad = 0, hash = won ? 1 : 2;
				cells(k => { hash = Math.imul(hash ^ (now[k] & shown[k % S]), 0x01000193) + (hash >>> 13) | 0; });
				if (c.expect === 'win') bad = won ? 0 : 1; else if (c.expect === 'no win') bad = won ? 1 : 0;
				else { const want = filled[at[i][1]]; cells(k => { if ((now[k] ^ want[k]) & shown[k % S]) bad++; }); }
				pass.push(!bad && !crash); miss.push(crash ? 9 : bad); ends.push(hash);
			});
			if (stuck) return null;          // rules that go round and round are no help, and slow
			return { pass, miss, ends, passed: pass.filter(Boolean).length };
		}
		return b;
	}

	// ---- the small changes ----
	// Each: { line, cost, what: how to talk about it, set: [[line, code or null]], add: [line, code] }
	function changes(lines, w, only) {
		const out = [], rules = [], R = w.names;
		lines.forEach((l, i) => { if (l.section === 'rules' && l.code && !l.broken) { const r = readRule(l.code); if (r) rules.push([i, r]); } });
		const mentioned = new Set(); for (const [, r] of rules) for (const c of r.L.concat(r.R).flat()) if (c) for (const a of c) mentioned.add(low(a.n));
		for (const [i, r] of rules) {
			if (only !== undefined && only !== i) continue;
			const idle = !r.cmds.length && writeSide(r.L) === writeSide(r.R);
			const put = (cost, what, f) => { const q = copy(r); if (f(q) === false) return; const code = writeRule(q), off = !idle && !q.cmds.length && writeSide(q.L) === writeSide(q.R); if (code !== writeRule(r)) out.push({ line: i, cost: cost + (off ? 0.9 : 0) + (w.given.has(i) ? GIVEN : 0), off, what: Object.assign({ rule: r }, what), set: [[i, code]] }); };
			// late, directions, commands
			const late = r.prefix.includes('late'), way = r.prefix.find(p => WAYS.includes(p));
			const anyMove = r.L.concat(r.R).flat().some(c => c && c.some(a => GOES.has(a.m) || a.m === 'action'));
			if (late) put(anyMove ? 0.9 : 1.6, { t: 'late-' }, q => { q.prefix = q.prefix.filter(p => p !== 'late'); });
			else if (!anyMove) put(0.8, { t: 'late+' }, q => { q.prefix.unshift('late'); });
			else put(1.7, { t: 'late+', still: true }, q => { q.prefix.unshift('late'); for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) if (GOES.has(a.m)) a.m = ''; });
			for (const d of [''].concat(WAYS)) if (d !== (way || '')) put(way ? 1 : 1.3, { t: 'way', from: way || '', to: d }, q => { q.prefix = q.prefix.filter(p => !WAYS.includes(p)); if (d) q.prefix.push(d); });
			for (const c of ['again', 'cancel', 'win']) if (r.cmds.some(x => low(x) === c)) put(1.2, { t: 'cmd-', cmd: c }, q => { q.cmds = q.cmds.filter(x => low(x) !== c); }); else put(c === 'again' ? 1.2 : 2.2, { t: 'cmd+', cmd: c }, q => { q.cmds.push(c); });
			const signs = r.L.concat(r.R).flat().filter(Boolean).flat().filter(a => a.m === '>' || a.m === '<');
			if (signs.length > 1) put(1, { t: 'turn', name: signs[0].n }, q => { for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) a.m = a.m === '>' ? '<' : a.m === '<' ? '>' : a.m; });
			// the atoms
			const each = (side, f) => r[side].forEach((p, pi) => p.forEach((c, ci) => { if (c) c.forEach((a, ai) => f(a, pi, ci, ai, c)); }));
			for (const side of ['L', 'R']) each(side, (a, pi, ci, ai, cell) => {
				const spot = q => q[side][pi][ci], base = { side, name: a.n, from: a.m, pi, ci };
				const twin = side === 'L' ? r.R[pi] && r.R[pi][ci] && r.R[pi][ci].find(b => low(b.n) === low(a.n)) : r.L[pi] && r.L[pi][ci] && r.L[pi][ci].find(b => low(b.n) === low(a.n));
				const set = side === 'L' ? [['', 1.1], ['>', 1], ['<', 1], ['stationary', 1.3], ['no', 1.5], ['^', 1.9], ['v', 1.9], ['moving', 1.7], ['action', 1.4], ['up', 1.8], ['down', 1.8], ['left', 1.8], ['right', 1.8]] : [['', 0.9], ['>', 0.9], ['<', 1], ['^', 1.8], ['v', 1.8], ['up', 1.6], ['down', 1.5], ['left', 1.7], ['right', 1.7], ['stationary', 1.7]];
				for (const [m, cost] of set) if (m !== a.m) {
					put(cost, Object.assign({ t: 'move', to: m }, base), q => { spot(q)[ai].m = m; });
					// the same on both sides
					if (side === 'L' && twin && twin.m === a.m && m !== 'no') put(cost + 0.3, Object.assign({ t: 'move', to: m, both: true }, base), q => { spot(q)[ai].m = m; q.R[pi][ci].find(b => low(b.n) === low(a.n)).m = m; });
				}
				for (const n of R) if (low(n) !== low(a.n) && !cell.some(b => low(b.n) === low(n))) {
					const group = w.props.has(low(n)) || w.props.has(low(a.n)), cost = (group ? 1.2 : 1.6) + (mentioned.has(low(n)) ? 0 : 0.4);
					put(cost, Object.assign({ t: 'name', to: n }, base), q => { spot(q)[ai].n = n; });
					if (side === 'L' && twin) put(cost + 0.1, Object.assign({ t: 'name', to: n, both: true }, base), q => { spot(q)[ai].n = n; q.R[pi][ci].find(b => low(b.n) === low(a.n)).n = n; });
				}
				put(side === 'R' ? 1.2 : 1.6, Object.assign({ t: 'atom-' }, base), q => { spot(q).splice(ai, 1); });
				if (side === 'L' && twin) put(1.8, Object.assign({ t: 'atom-', both: true }, base), q => { spot(q).splice(ai, 1); const c = q.R[pi][ci]; c.splice(c.findIndex(b => low(b.n) === low(a.n)), 1); });
			});
			for (const side of ['L', 'R']) r[side].forEach((p, pi) => p.forEach((c, ci) => {
				if (!c) return;
				for (const n of R) if (!c.some(a => low(a.n) === low(n))) {
					const back = side === 'R' && r.L.flat().some(x => x && x.some(a => low(a.n) === low(n) && a.m !== 'no')), own = side === 'R' && r.L[pi] && r.L[pi][ci] && r.L[pi][ci].some(a => low(a.n) === low(n) && a.m !== 'no');
					const cost = side === 'R' ? own ? 0.8 : back ? 1.1 : 1.7 : 1.8;
					put(cost, { t: 'atom+', side, name: n, m: '', pi, ci, own }, q => { q[side][pi][ci].push({ m: '', n }); });
					if (side === 'R') put(cost + 0.3, { t: 'atom+', side, name: n, m: '>', pi, ci, own }, q => { q.R[pi][ci].push({ m: '>', n }); });
					else {
						put(1.4, { t: 'atom+', side, name: n, m: 'no', pi, ci }, q => { q.L[pi][ci].push({ m: 'no', n }); });
						if (r.R[pi] && r.R[pi][ci]) { put(1.9, { t: 'atom+', side, name: n, m: '', pi, ci, both: true }, q => { q.L[pi][ci].push({ m: '', n }); q.R[pi][ci].push({ m: '', n }); }); put(2.1, { t: 'atom+', side, name: n, m: '>', pi, ci, both: true }, q => { q.L[pi][ci].push({ m: '>', n }); q.R[pi][ci].push({ m: '>', n }); }); }
					}
				}
			}));
			// a thing in the wrong square on the right side
			each('R', (a, pi, ci, ai) => r.R.forEach((p, pj) => p.forEach((c, cj) => { if (c && (pj !== pi || cj !== ci) && !c.some(b => low(b.n) === low(a.n))) put(1.2, { t: 'place', name: a.n, side: 'R' }, q => { const [x] = q.R[pi][ci].splice(ai, 1); q.R[pj][cj].push(x); }); })));
			if (late && !anyMove) each('R', (a, pi, ci, ai) => { for (const m of ['>', '<']) put(1.5, { t: 'late-', name: a.n }, q => { q.prefix = q.prefix.filter(p => p !== 'late'); q.R[pi][ci][ai].m = m; }); });
			// the cells
			const same = r.L.length === r.R.length && r.L.every((p, k) => p.length === r.R[k].length);
			if (same) r.L.forEach((p, pi) => {
				if (p.length > 1 && !p.includes(null)) for (let k = 1; k < p.length; k++) put(p.some(c => c.some(a => GOES.has(a.m))) ? 4 : 1.2, { t: 'dots+' }, q => { q.L[pi].splice(k, 0, null); q.R[pi].splice(k, 0, null); });
				if (p.includes(null)) put(1.3, { t: 'dots-' }, q => { const k = p.indexOf(null); q.L[pi].splice(k, 1); q.R[pi].splice(k, 1); });
				if (p.length === 2 && !p.includes(null)) { put(1.3, { t: 'flip', side: 'R' }, q => { q.R[pi].reverse(); }); put(late ? 1.1 : 1.4, { t: 'join' }, q => { q.L[pi] = [q.L[pi].flat()]; q.R[pi] = [q.R[pi].flat()]; }); }
				if (p.length === 1 && p[0] && p[0].length > 1 && r.R[pi][0]) for (let k = 1; k < p[0].length; k++) put(1.6, { t: 'split' }, q => { const names = new Set(p[0].slice(0, k).map(a => low(a.n))), c = q.R[pi][0]; q.L[pi] = [q.L[pi][0].slice(0, k), q.L[pi][0].slice(k)]; q.R[pi] = [c.filter(a => names.has(low(a.n))), c.filter(a => !names.has(low(a.n)))]; });
				for (const n of w.things) { put(2, { t: 'cell+', name: n, m: 'no' }, q => { q.L[pi].push([{ m: 'no', n }]); q.R[pi].push([]); }); }
				put(1.9, { t: 'cell+', name: '', m: '' }, q => { q.L[pi].push([]); q.R[pi].push([]); });
				if (p.length > 2) for (const k of [0, p.length - 1]) put(1.9, { t: 'cell-' }, q => { q.L[pi].splice(k, 1); q.R[pi].splice(k, 1); });
			});
			if (same && r.L.length === 2) { put(1.2, { t: 'beside' }, q => { q.L = [q.L.flat()]; q.R = [q.R.flat()]; }); for (const f of [0, 1]) put(1.4, { t: 'beside' }, q => { q.L = [q.L[f].concat([null], q.L[1 - f])]; q.R = [q.R[f].concat([null], q.R[1 - f])]; }); put(1.4, { t: 'beside' }, q => { q.L = [q.L[1].concat(q.L[0])]; q.R = [q.R[1].concat(q.R[0])]; }); }
			if (same && r.L.length === 1 && r.L[0].length === 2 && !r.L[0].includes(null)) put(r.L[0].some(c => c.some(a => GOES.has(a.m))) ? 4 : 1.5, { t: 'apart' }, q => { q.L = q.L[0].map(c => [c]); q.R = q.R[0].map(c => [c]); });
			if (r.R.length) put(1.5, { t: 'sides' }, q => { const l = q.L; q.L = q.R; q.R = l; });
			// other places among the rules
			for (const [j] of rules) if (j !== i) { if (j > i && j === (rules.find(x => x[0] > i) || [])[0]) out.push({ line: i, cost: 1.1, what: { t: 'order', rule: r, other: j }, swap: [i, j] }); else if (Math.abs(rules.findIndex(x => x[0] === i) - rules.findIndex(x => x[0] === j)) > 1 && i < j) out.push({ line: i, cost: 1.5, what: { t: 'order', rule: r, other: j }, swap: [i, j] }); }
			if (rules.length > 1) out.push({ line: i, cost: 1.7 + (w.given.has(i) ? GIVEN : 0), what: { t: 'drop', rule: r }, set: [[i, null]] });
			if (rules.some(([j, x]) => j < i && !/^\+/.test(lines[j].code) && x)) put(1.9, { t: 'plus' }, q => { q.prefix.unshift('+'); });
		}
		if (only !== undefined && lines[only].section === 'rules') return out;
		// win conditions
		lines.forEach((l, i) => {
			if (only !== undefined && only !== i || l.broken || !l.code) return;
			const g = w.given.has(i) ? GIVEN : 0, words = l.code.split(/\s+/);
			if (l.section === 'winconditions') {
				const [q, a, , b] = words, put = (cost, t, more, code) => { if (low(code) !== low(l.code)) out.push({ line: i, cost: cost + g, what: Object.assign({ t, win: l.code }, more), set: [[i, code]] }); };
				for (const x of ['All', 'Some', 'No']) if (low(q) !== low(x)) put(0.9, 'win-word', { to: x }, [x].concat(words.slice(1)).join(' '));
				if (b) { put(1, 'win-swap', {}, [q, b, 'on', a].join(' ')); put(1.4, 'win-on-', {}, [q, a].join(' ')); for (const x of ['All', 'Some', 'No']) if (low(q) !== low(x)) put(1.5, 'win-swap', {}, [x, b, 'on', a].join(' ')); }
				for (const n of R) { if (low(n) !== low(a || '')) put(1.4, 'win-name', { name: a }, [q, n].concat(words.slice(2)).join(' ')); if (b && low(n) !== low(b)) put(1.4, 'win-name', { name: b }, [q, a, 'on', n].join(' ')); if (!b && a && low(n) !== low(a)) { put(1.3, 'win-on+', {}, [q, a, 'on', n].join(' ')); put(1.6, 'win-on+', {}, ['All', a, 'on', n].join(' ')); } }
				if (lines.filter(x => x.section === 'winconditions' && x.code).length > 1) out.push({ line: i, cost: 1.6 + g, what: { t: 'win-', win: l.code }, set: [[i, null]] });
			} else if (l.section === 'collisionlayers') {
				const names = l.code.split(/[\s,]+/).filter(Boolean);
				if (names.length > 1) for (const n of names) for (const up of [true, false]) out.push({ line: i, cost: 1.3 + g, what: { t: 'layer', name: n, names }, set: [[i, names.filter(x => x !== n).join(', ')]], add: [up ? i : i + 1, n, 'collisionlayers'] });
				for (const [j, m] of lines.entries()) if (j !== i && m.section === 'collisionlayers' && m.code && names.length > 1 && !/^background$/i.test(m.code) && !m.broken) for (const n of names) out.push({ line: i, cost: 1.6 + g, what: { t: 'layer', name: n, names }, set: [[i, names.filter(x => x !== n).join(', ')], [j, m.code + ', ' + n]] });
				if (names.length === 1 && !/^background$/i.test(l.code)) for (const [j, m] of lines.entries()) if (j !== i && m.section === 'collisionlayers' && m.code && !/^background$/i.test(m.code) && !m.broken) out.push({ line: i, cost: 1.4 + g, what: { t: 'layer-in', name: l.code }, set: [[i, null], [j, m.code + ', ' + l.code]] });
			} else if (l.section === 'legend') {
				const m = /^(\S{2,})\s*=\s*(.+)$/.exec(l.code);
				if (!m) return;
				// a list used as "no Solid" is of things in the way: the player and walls can be in it. In a list of things to push they'd be odd
				const blocks = rules.some(([, r]) => r.L.flat().some(c => c && c.some(a => a.m === 'no' && low(a.n) === low(m[1]))));
				const names = m[2].split(/\s+(?:and|or)\s+/i), word = / and /i.test(m[2]) ? ' and ' : ' or ';
				const put = (cost, t, more, list, by) => out.push({ line: i, cost: cost + g, what: Object.assign({ t, group: m[1] }, more), set: [[i, m[1] + ' = ' + list.join(by || word)]] });
				for (const n of w.things) if (!names.some(x => low(x) === low(n))) put(/^(wall|target|goal|exit|player)$/i.test(n) && !blocks ? 2.2 : 1.2, 'group+', { name: n }, names.concat(n));
				if (names.length > 1) { for (const n of names) put(2, 'group-', { name: n }, names.filter(x => x !== n)); put(1.2, 'group-word', { by: word.trim() }, names, word === ' or ' ? ' and ' : ' or '); }
			}
		});
		return out;
	}
	function apply(lines, e) {
		const l = lines.slice(), line = (old, code) => Object.assign({}, old, { code, text: old.lead + code + old.tail });
		if (e.swap) { const [i, j] = e.swap, a = l[i], b = l[j]; l[i] = b; l[j] = a; return l; }
		for (const [i, code] of e.set || []) l[i] = code === null ? { text: '', code: '', lead: '', tail: '', section: l[i].section } : line(l[i], code);
		if (e.add) l.splice(e.add[0], 0, { text: e.add[1], code: e.add[1], lead: '', tail: '', section: e.add[2] });
		return l;
	}
	// Plain rules that would suit any game: does having one more help?
	function newRules(w) {
		const out = [], P = w.player, T = w.things.filter(n => low(n) !== low(P));
		const add = (n, code) => out.push({ names: n, code });
		for (const x of T) {
			add([x], `[ > ${P} | ${x} ] -> [ ${P} | ${x} ]`); add([x], `[ > ${P} | ${x} ] -> [ > ${P} | > ${x} ]`); add([x], `[ < ${P} | ${x} ] -> [ < ${P} | < ${x} ]`);
			add([x], `late [ ${P} ${x} ] -> [ ${P} ]`); add([x], `[ > ${P} ${x} ] -> [ > ${P} > ${x} ]`); add([x], `[ > ${P} | ${x} | ${x} ] -> [ ${P} | ${x} | ${x} ]`);
			for (const y of T.concat(w.groups)) add([x], `[ > ${x} | ${y} ] -> [ > ${x} | > ${y} ]`);
			for (const y of T) if (y !== x) {
				if (x < y) add([x, y], `late [ ${x} ${y} ] -> [ ]`);
				add([x, y], `[ > ${P} | ${x} ] -> [ > ${P} ${y} | ]`); add([x, y], `[ > ${P} ${y} | ${x} ] -> [ > ${P} | ]`); add([x, y], `[ > ${x} | ${y} ] -> [ ${x} | ${y} ]`); add([x, y], `[ ${x} | ... | ${y} ] -> [ ${x} | ... | < ${y} ]`);
				add([x, y], `late [ ${P} ${x} ] -> [ ${P} ${y} ]`);
				for (const z of T) if (z !== x && z !== y && x < y) add([x, y, z], `late [ ${x} ${y} ] -> [ ${z} ]`);
			}
			add([x], `down [ stationary ${x} | no ${w.wall || P} no ${P} no ${x} ] -> [ > ${x} | ] again`);
		}
		return out.slice(0, 220);
	}

	// ---- saying it ----
	const list = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
	const MORE = 'Write one more rule. Left of the ->, draw the squares just before it happens. Right of it, draw the same squares as they should be afterwards.';
	const the = n => 'the ' + n;
	// the square a word goes into: "with the GateOpen"
	const besides = k => { const c = k.rule && k.rule.L[k.pi] && k.rule.L[k.pi][k.ci], x = c && c.filter(a => a.m !== 'no' && low(a.n) !== 'background').map(a => a.n); return x && x.length ? 'with ' + the(x[0]) : k.ci ? 'that comes ' + (['', 'second', 'third', 'fourth'][k.ci] || 'last') : 'where it matters'; };
	const RULE_WAYS = { up: 'upwards', down: 'downwards', left: 'to the left', right: 'to the right', horizontal: 'left and right', vertical: 'up and down' };
	const ARROWS = '> means "the way this part of the rule points", so towards the next square. < means the other way, back from it.';
	function words(e, at) {
		const k = e.what, r = k.rule, n = 'Look at line ' + at + ': ';
		// is there a thing in the square next to it, in every row of squares of this rule that has it?
		const beside = !!r && !!k.name && r.L.every(p => !p.some(c => c && c.some(a => low(a.n) === low(k.name))) || p.length > 1 && p.every(c => c && c.some(a => a.m !== 'no' && low(a.n) !== 'background')));
		const moved = r ? [...new Set(r.R.flat().filter(Boolean).flat().filter(a => GOES.has(a.m)).map(a => a.n))] : [];
		const others = moved.filter(x => low(x) !== low(k.name || '')).map(the);
		if (e.off || e.idle) return [n + 'what would happen without this rule?', 'This rule makes something happen that shouldn\'t. Follow the key presses of the check that fails through your rules, from the top.'];
		switch (k.t) {
			case 'given': return [n + 'this line came with the exercise, and now it is different.', 'Compare it with the exercise as it was at the start. It was right as it was.'];
			case 'left': return [n + 'this rule makes a ' + k.name + ', but no rule says what happens to ' + the(k.name) + ' after that.', 'Something you make to remember a thing for a moment has to turn into something else again. Which rule does that, and where should it stand?'];
			case 'undo': return [n + 'this rule undoes what the rule on line ' + (k.other + 1) + ' has just done.', 'Both rules run in the same turn, from top to bottom, so the second one starts from what the first one left. The second rule needs a way to tell what was already there from what has only just changed.'];
			case 'late+': return [n + 'this rule looks at the board before anything has moved.', 'Rules normally run before the move happens, when things only plan to go somewhere. If this rule is about where things have ended up, the word "late" in front of the rule makes it wait until after the move.'];
			case 'late-': return [n + 'this rule runs after everything has moved.', 'By the time a late rule runs, the moves are over: it can\'t see who is moving, or stop or start a move. Does this rule need to come before the move instead?'];
			case 'way': return k.from ? [n + 'this rule only works ' + RULE_WAYS[k.from] + '. Is that what this exercise asks for?', k.to ? 'The word at the start picks the directions the rule works in. "' + k.from + '" is not the right one here.' : 'The word "' + k.from + '" at the start keeps the rule from working in the other directions.'] : [n + 'this rule works in all four directions. Should it?', 'A rule is tried in every direction unless a word at the start (up, down, left, right, horizontal, vertical) says otherwise. Which directions should this one be for?'];
			case 'cmd+': return k.cmd === 'again' ? [n + 'this rule happens once for each key press, and then it stops.', 'Something here has to go on by itself after the key press. The word "again" at the end of a rule asks for another turn straight away.'] : k.cmd === 'cancel' ? [n + 'when this rule applies, the move still goes ahead.', 'This looks like a move that should not happen at all. The word "cancel" after the -> calls off the whole turn.'] : [n + 'nothing here ends the level.', 'Check what should happen when this rule applies.'];
			case 'cmd-': return [n + 'think about the word "' + k.cmd + '" at the end.', k.cmd === 'again' ? '"again" asks for another turn straight away, without a key press. That makes this happen more often than it should.' : k.cmd === 'cancel' ? '"cancel" calls off the whole turn, so everything else that should happen is lost too.' : 'Should "' + k.cmd + '" really happen every time this rule applies?'];
			case 'move':
				if (k.side === 'R') {
					if (!k.to || k.to === 'stationary') return [n + 'this rule makes ' + the(k.name) + ' move. Should it?', 'On the right side, a sign in front of ' + k.name + ' gives it a movement. Without one, ' + k.name + ' stands still after this rule. Which of the two does the check that fails need?'];
					if (!k.from || k.from === 'stationary') return [n + (others.length ? 'this rule moves ' + list(others) + ', but not ' + the(k.name) + '.' : 'after this rule, ' + the(k.name) + ' doesn\'t move.'), 'On the right side, only things with a sign or a direction in front of them move. ' + k.name + ' has none.'];
					return [n + the(k.name).replace(/^t/, 'T') + ' goes the wrong way.', ARROWS + ' Look at the sign in front of ' + k.name + ' on the right side.'];
				}
				if (k.from === 'no' || k.to === 'no') return [n + 'check which things have to be there for this rule, and which must not be.', 'On the left side, look at ' + k.name + '. "no" in front of a thing means the rule only works where that thing is not.'];
				if (!k.to) return [n + 'this rule only works when ' + the(k.name) + (k.from === 'stationary' ? ' stands still.' : k.from === 'action' ? ' presses the action key.' : ' moves a certain way.'), 'On the left side, the word or sign in front of ' + k.name + ' narrows down when this rule works. In the check that fails, is ' + the(k.name) + ' doing that?'];
				if (!k.from) return [n + (k.to === 'stationary' ? 'this rule also works when ' + the(k.name) + ' is already moving.' : k.to === 'action' ? 'this rule works on every turn, whichever key is pressed.' : 'this rule works whatever ' + the(k.name) + ' is doing.'), 'On the left side, ' + k.name + ' has nothing in front of it, so the rule doesn\'t ask ' + (k.to === 'stationary' ? 'for it to be standing still.' : k.to === 'action' ? 'for a certain key.' : 'whether, or which way, it is moving.')];
				return [n + 'on the left side, check which way ' + the(k.name) + ' has to be going for this rule.', GOES.has(k.to) && GOES.has(k.from) ? ARROWS + (beside ? ' In the check that fails, which way does ' + the(k.name) + ' go, seen from the thing next to it?' : ' Which of the two does the check that fails need?') : 'The word in front of ' + k.name + ' says when the rule works. Compare it with what ' + the(k.name) + ' does in the check that fails.'];
			case 'name': return [n + 'is ' + k.name + ' the right thing on the ' + (k.side === 'L' ? 'left' : 'right') + ' side?', 'Say the rule aloud, reading ' + k.name + ' where it stands. ' + 'Which thing does the exercise talk about there?'];
			case 'atom-': return k.side === 'R' ? [n + 'after this rule there is still a ' + k.name + '. Should there be?', 'What stands on the right side is what is left afterwards. ' + k.name + ' is in a square there where it shouldn\'t be.'] : [n + 'this rule only works where there is ' + (k.from === 'no' ? 'no ' : 'a ') + k.name + '.', 'The left side asks for more than it should. Look at "' + (k.from ? k.from + ' ' : '') + k.name + '".'];
			case 'atom+': return k.side === 'R' ? k.own ? [n + 'what happens to ' + the(k.name) + ' in this rule?', k.name + ' is on the left side but not in the same square on the right, so the rule removes it.'] : [n + 'something is missing from the right side of this rule.', 'The right side has to show everything that should be there afterwards. Check ' + the(k.name) + '.'] : [n + 'this rule works in places where it shouldn\'t.', k.m === 'no' ? 'The left side doesn\'t say what must not be there. Write "no ' + k.name + '" in the square ' + besides(k) + ': then the rule only works where there is no ' + k.name + '.' : 'The left side doesn\'t ask for everything that has to be there. This rule should only work when ' + the(k.name) + ' is there too: which square is it in, seen from the others?'];
			case 'turn': return [n + 'check which way things are going in this rule.', ARROWS + (beside ? ' In the check that fails, does ' + the(k.name) + ' go towards the thing next to it, or away from it?' : ' Which of the two does the check that fails need?')];
			case 'place': return [n + 'is ' + the(k.name) + ' in the right place after this rule?', 'The squares on the right side are the same squares as on the left. Check in which one of them ' + the(k.name) + ' ends up.'];
			case 'dots+': return [n + 'this rule only works when the things are right next to each other.', '| means "in the next square". Three dots between two | mean "any number of squares further along": [ A | ... | B ].'];
			case 'dots-': return [n + 'this rule works at any distance.', 'The three dots stand for any number of squares. Should this also work from far away?'];
			case 'flip': return [n + 'compare the squares on the left side with those on the right.', 'The first square on the left becomes the first square on the right, the second becomes the second. Here things change places.'];
			case 'join': return [n + 'this rule is about things in two squares, side by side.', 'The | puts things in squares next to each other. Are they next to each other here, or in the same square?'];
			case 'split': return [n + 'this rule is about things that are in the same square.', 'Without a | between them, things are in one square together. Are they here, or are they next to each other?'];
			case 'cell+': return [n + 'this rule doesn\'t look far enough.', 'The rule sees only the squares it names. The square after the last one matters too' + (k.name ? ': think about ' + the(k.name) + '.' : '.')];
			case 'cell-': return [n + 'this rule asks for more squares than it should.', 'Each | adds a square that has to be there. Count the squares the rule really needs.'];
			case 'beside': return [n + 'the two parts of this rule can be anywhere on the board.', 'Things in pairs of [ ] of their own can be near or far. For things that are next to each other, use one pair of [ ] with a | between them.'];
			case 'apart': return [n + 'this rule only works when the things are next to each other.', 'Things in one pair of [ ] with a | between them have to be neighbours. For things that can be anywhere on the board, give each its own pair of [ ].'];
			case 'sides': return [n + 'this rule seems to be back to front.', 'Before the -> is what the rule looks for, after it is what that turns into.'];
			case 'order': return [n + 'think about the order of this rule and the one on line ' + (k.other + 1) + '.', 'Rules run from top to bottom, and each one sees what the ones above it have done. Here the first of the two changes what the second one sees.'];
			case 'drop': return [n + 'what would happen without this rule?', 'This rule works against the others. Follow one key press through all your rules, from the top.'];
			case 'plus': return [n + 'this rule undoes, or does over again, what the rule above it did.', 'Rules run from top to bottom, and each one sees what the ones above it have done. A + in front of a rule makes it run as one group with the rule above it, so that they are tried together.'];
			case 'win-word': return [n + 'read this win condition aloud. When is it true?', 'Some means at least one, All means every one, No means none are left. Which one does the exercise ask for?'];
			case 'win-swap': return [n + 'check the order of the two things in this win condition.', '"All A on B" asks that every A has a B. It doesn\'t mind a B without an A.'];
			case 'win-name': return [n + 'is ' + k.name + ' the right thing in this win condition?', 'Compare it with what the exercise says has to be done to win.'];
			case 'win-on+': return [n + 'this win condition doesn\'t say where things have to be.', 'A win condition can also ask for one thing to be on another.'];
			case 'win-on-': return [n + 'this win condition asks for more than it should.', 'Does it matter here where the thing is?'];
			case 'win-': return [n + 'is this win condition needed?', 'All the win conditions have to be true at the same moment. This one gets in the way.'];
			case 'layer': return [n + 'think about which of these things can be in the same square.', 'Things on one line of COLLISIONLAYERS can never share a square. ' + k.name + ' has to share one with another thing on this line.'];
			case 'layer-in': return [n + 'should ' + the(k.name) + ' be able to share a square with everything else?', 'On a line of its own, ' + k.name + ' never bumps into anything. Things that should block each other go on the same line.'];
			case 'group+': return [n + 'is anything missing from ' + k.group + '?', 'Rules that say ' + k.group + ' only work for the things in this list. Check it against the exercise.'];
			case 'group-': return [n + 'does everything in this list belong to ' + k.group + '?', 'Rules that say ' + k.group + ' work for everything in this list. One of them shouldn\'t be there.'];
			case 'group-word': return [n + 'think about the word "' + k.by + '" here.', '"A or B" is a name for either of them. "A and B" is both of them together in one square.'];
		}
		return [n + 'something in this line isn\'t right yet.', 'Follow one key press through this line, step by step.'];
	}

	// ---- what the rules do in one check ----
	// Plays one check with the compiled rules, writing down which line did what. Slow and plain, for one check at a time.
	// null when it meets something it doesn't know. The caller also makes sure that it ends like the engine does.
	const DIRS = { 1: 'up', 2: 'down', 4: 'left', 8: 'right' }, KEYDIR = { U: 1, L: 4, D: 2, R: 8, X: 16, T: 0 };
	function follow(state, cells, wide, high, keys, brief) {
		if (state.rigidGroups && state.rigidGroups.some(x => x) || state.subroutines && state.subroutines.length || state.loopPoint && Object.keys(state.loopPoint).length || state.rules.concat(state.lateRules).some(g => g[0].isRandom)) return null;
		const S = state.STRIDE_OBJ, M = state.STRIDE_MOV, N = wide * high, count = state.collisionLayers.length, step = { 1: -1, 2: 1, 4: -high, 8: high }, turns = [];
		let O = Int32Array.from(cells), V = new Int32Array(N * M), cmds = new Set();
		const move = (c, l) => { let v = 0; for (let k = 0; k < 5; k++) { const at = l * 8 + k; v |= ((V[c * M + (at >> 5)] >>> (at & 31)) & 1) << k; } return v; };
		const setMove = (c, l, v) => { for (let k = 0; k < 5; k++) { const at = l * 8 + k, i = c * M + (at >> 5), bit = 1 << (at & 31); if (v >> k & 1) V[i] |= bit; else V[i] &= ~bit; } };
		const inside = (c, d) => { const x = Math.floor(c / high), y = c % high; return d === 1 ? y > 0 : d === 2 ? y < high - 1 : d === 4 ? x > 0 : x < wide - 1; };
		const dots = p => !p || !p.objectsPresent || !p.objectsPresent.data;
		const fits = (p, c) => {
			for (let k = 0; k < S; k++) { const o = O[c * S + k]; if ((o & p.objectsPresent.data[k]) !== p.objectsPresent.data[k] || o & p.objectsMissing.data[k]) return false; }
			for (let k = 0; k < M; k++) { const v = V[c * M + k]; if ((v & p.movementsPresent.data[k]) !== p.movementsPresent.data[k] || v & p.movementsMissing.data[k]) return false; }
			return p.anyObjectsPresent.every(a => { for (let k = 0; k < S; k++) if (O[c * S + k] & a.data[k]) return true; return false; });
		};
		// all places where one row of squares fits: lists of cells, -1 for the dots
		const rows = (row, d) => {
			const out = [], go = (k, c, on, got) => {
				if (k === row.length) { out.push(got); return; }
				if (dots(row[k])) { for (let q = c, ok = on; ok; q += step[d]) { go(k + 1, q, true, got.concat(-1)); ok = inside(q, d); } return; }
				if (!on || !fits(row[k], c)) return;
				go(k + 1, c + step[d], inside(c, d), got.concat(c));
			};
			for (let c = 0; c < N; c++) if (dots(row[0]) || fits(row[0], c)) go(0, c, true, []);
			return out;
		};
		const change = (rule, places) => {
			const was = [];
			rule.patterns.forEach((row, r) => row.forEach((p, k) => {
				const c = places[r][k]; if (c < 0 || !p.replacement) return;
				const q = p.replacement, o = O.slice(c * S, c * S + S), v = V.slice(c * M, c * M + M);
				for (let i = 0; i < S; i++) O[c * S + i] = o[i] & ~q.objectsClear.data[i] | q.objectsSet.data[i];
				for (let i = 0; i < M; i++) V[c * M + i] = v[i] & ~(q.movementsClear.data[i] | q.movementsLayerMask.data[i]) | q.movementsSet.data[i];
				if ((o.some((x, i) => x !== O[c * S + i]) || v.some((x, i) => x !== V[c * M + i])) && !was.some(w => w.c === c)) was.push({ c, o, v });
			}));
			return was.map(w => Object.assign(w, { o2: O.slice(w.c * S, w.c * S + S), v2: V.slice(w.c * M, w.c * M + M) }));
		};
		const run = (groups, turn, late) => {
			for (const g of groups) {
				const seen = { lines: [...new Set(g.map(r => r.lineNumber))], late, O: brief || O.slice(), V: brief || V.slice(), hits: [] };
				turn.groups.push(seen);
				for (let n = 0, again = true; again; n++) {
					if (n >= 200) { turn.round = seen; break; }
					again = false;
					for (const rule of g) {
						const found = []; if (!rule.patterns.every(row => found[found.push(rows(row, rule.direction)) - 1].length)) continue;
						const said = (rule.commands || []).map(c => c[0]);
						let sets = [[]]; for (const f of found) { if (sets.length * f.length > 3000) return false; sets = [].concat(...sets.map(s => f.map(x => s.concat([x])))); }
						const hit = (places, was) => n < 12 && seen.hits.push({ line: rule.lineNumber, dir: rule.direction, places, was, cmds: said });
						for (const c of said) cmds.add(c);
						if (!rule.patterns.some(row => row.some(p => p && p.replacement))) { if (!n) hit(sets[0], []); continue; }
						sets.forEach((s, i) => {
							if (i && !rule.patterns.every((row, r) => row.every((p, k) => s[r][k] < 0 || fits(p, s[r][k])))) return;
							const was = change(rule, s);
							if (was.length) again = true;
							if (was.length || !n) hit(s, was);
						});
					}
				}
			}
			return true;
		};
		const holds = (c, m, all) => { for (let k = 0; k < S; k++) { const v = O[c * S + k] & m.data[k]; if (all ? v !== m.data[k] : v) return !all; } return !!all; };
		const met = () => state.winconditions.length > 0 && state.winconditions.every(([n, p, q, , x, y]) => { for (let c = 0; c < N; c++) if (holds(c, p, x) && holds(c, q, y) !== (n > 0)) return n === 0; return n !== 0; });
		let won = false; const player = state.playerMask.data, layers = state.layerMasks.map(m => m.data), any = (c, l) => { for (let k = 0; k < S; k++) if (O[c * S + k] & layers[l][k]) return true; return false; };
		for (const key of keys) {
			let dir = KEYDIR[key];
			for (let n = 0; n < 60; n++) {
				const start = O.slice(), turn = { key: n ? '' : key, groups: [], start, stuck: [], moved: [] };
				V.fill(0); cmds = new Set();
				if (dir) for (let c = 0; c < N; c++) for (let l = 0; l < count; l++) { let p = false; for (let k = 0; k < S; k++) if (O[c * S + k] & layers[l][k] & player[k]) p = true; if (p) setMove(c, l, dir); }
				if (!run(state.rules, turn, false)) return null;
				for (let more = true; more; ) {
					more = false;
					for (let c = 0; c < N; c++) for (let l = 0; l < count; l++) {
						const d = move(c, l); if (!d || d === 16 || !any(c, l)) continue;
						if (!DIRS[d]) return null;
						if (!inside(c, d) || any(c + step[d], l)) continue;
						const t = c + step[d]; for (let k = 0; k < S; k++) { const x = O[c * S + k] & layers[l][k]; if (x) turn.moved.push({ c, t, d, k, x }); O[t * S + k] |= x; O[c * S + k] &= ~x; }
						setMove(c, l, 0); more = true;
					}
				}
				for (let c = 0; c < N; c++) for (let l = 0; l < count; l++) { const d = move(c, l); if (d && DIRS[d] && any(c, l)) turn.stuck.push({ c, d, l }); }
				V.fill(0); turn.after = O.slice();
				if (!run(state.lateRules, turn, true)) return null;
				if (cmds.has('restart') || cmds.has('undo') || cmds.has('checkpoint')) return null;
				if (cmds.has('cancel')) { O = start.slice(); turn.cancelled = true; }
				turn.end = O.slice(); turns.push(turn);
				if (!turn.cancelled && (cmds.has('win') || met())) won = true;
				if (turn.cancelled || !cmds.has('again') || n && O.every((x, i) => x === start[i])) break;
				dir = 0;
				if (n === 59) return null;
			}
		}
		return { turns, end: O, won };
	}
	// Says in words what happened in check i, from the rules as they ran. Only things that are so: nothing here is a guess.
	// { hints, line } or null
	const FACES = { up: 1, down: 2, left: 4, right: 8 }, BACK = { 1: 2, 2: 1, 4: 8, 8: 4 }, TURN = { 1: 4, 4: 2, 2: 8, 8: 1 };      // TURN: a quarter to the left
	const BESIDE = { 1: 'above', 2: 'below', 4: 'to the left of', 8: 'to the right of' };
	const PRESS = { U: 'up', D: 'down', L: 'left', R: 'right', X: 'X' };
	// fix: which lines a change can make this check pass on, as far as that was tried. ask: lines it would like to know that of.
	function recount(i, c, b, lines, w, given, name, fix) {
		const acts = [], ask = new Set(), r = retell(i, c, b, lines, w, given, name, acts, fix || new Map(), ask); return r && Object.assign(r, { acts, ask: [...ask], point: acts.point, news: acts.news });
	}
	function retell(i, c, b, lines, w, given, name, acts, fix, ask) {
		const can = k => { if (given.has(k)) return null; if (!fix.has(k)) ask.add(k); return fix.get(k) || null; };
		const state = b.state, now = b.replay(i, c.keys || ''); if (!now) return null;
		const { cells, want, wide, high, won } = now, t = follow(state, cells, wide, high, c.keys || '');
		if (!t || t.end.some((x, k) => x !== now.objects[k])) return null;
		const objOf = n => state.objects[low(n)], L = k => 'Line ' + (k + 1), layerOf = id => state.objects[state.idDict[id]].layer, bit = (O, id) => (O[id >> 5] >>> (id & 31)) & 1;
		const S = state.STRIDE_OBJ, N = wide * high, has = (O, q, id) => (O[q * S + (id >> 5)] >>> (id & 31)) & 1, label = id => name(state.idDict[id]), ids = []; for (let k = 0; k < state.objectCount; k++) ids.push(k);
		const ground = id => low(state.idDict[id]) === 'background' || layerOf(id) === state.backgroundlayer, spot = q => 'row ' + (q % high + 1) + ', column ' + (Math.floor(q / high) + 1), cap = x => x[0].toUpperCase() + x.slice(1);
		const inSquare = (O, q) => ids.filter(id => has(O, q, id) && !ground(id)), a = n => (low(n) === low(w.player) ? 'the ' : /^[aeiou]/i.test(n) ? 'an ' : 'a ') + n, things = l => l.length ? list(l.map(id => a(label(id)))) : 'nothing';
		const drawn = new Set(); for (const k in state.glyphDict) if (k.length === 1) for (const id of state.glyphDict[k]) if (id >= 0) drawn.add(id);
		const srcOf = n => b.at[n], codeOf = n => 'line ' + (srcOf(n) + 1), press = k => PRESS[k] ? 'you press ' + PRESS[k] : 'a turn goes by', about = 'In the check "' + c.name + '"';
		const mover = (V, q, id) => { const l = layerOf(id), at = l * 8, m = V.length / N; return (V[q * m + (at >> 5)] >>> (at & 31)) & 31; };
		const going = m => m === 16 ? 'pressing X' : m ? 'moving ' + (DIRS[m] || 'about') : 'standing still';

		// ---- what one firing did ----
		const deed = h => {
			const out = [], gone = [], made = [], shifts = [];
			for (const x of h.was) for (const id of ids) {
				const p = bit(x.o, id), q = bit(x.o2, id); if (ground(id)) continue;
				if (p && !q) gone.push([id, x.c]); else if (!p && q) made.push([id, x.c]);
				else if (p) { const one = V => { const at = layerOf(id) * 8; return (V[at >> 5] >>> (at & 31)) & 31; }, m = one(x.v), n = one(x.v2); if (m !== n && n !== 16) out.push(!n ? m === 16 ? 'uses up the X that was pressed' : 'stops the ' + label(id) : (m && m !== 16 ? 'turns the ' + label(id) + ' ' : 'makes the ' + label(id) + ' move ') + (DIRS[n] || 'on')); }
			}
			for (const [id, q] of made.slice()) {
				const g = gone.find(y => y[0] === id); if (!g) continue;
				gone.splice(gone.indexOf(g), 1); made.splice(made.findIndex(y => y[0] === id && y[1] === q), 1);
				const over = gone.filter(y => y[1] === q && layerOf(y[0]) === layerOf(id) && !made.some(m => m[0] === y[0])); over.forEach(y => gone.splice(gone.indexOf(y), 1));
				const d = q - g[1], way = d === -1 ? 'one square up' : d === 1 ? 'one square down' : d === high ? 'one square to the right' : d === -high ? 'one square to the left' : 'to another place';
				{ const v = (/^to/.test(way) ? 'takes ' : 'moves ') , had = over.length ? null : shifts.find(y => y.way === way); if (had) had.l.push(the(label(id))); else shifts.push({ v, way, l: [the(label(id))], over: over.length ? ', in place of ' + things(over.map(y => y[0])) : '' }); }
			}
			for (const y of shifts.sort((x, z) => x.over.length - z.over.length)) out.push(y.v + list(y.l) + ' ' + y.way + y.over);
			for (const [id, q] of made.slice()) { const g = gone.find(y => y[1] === q); if (!g) continue; gone.splice(gone.indexOf(g), 1); made.splice(made.findIndex(y => y[0] === id && y[1] === q), 1); out.push('turns the ' + label(g[0]) + ' into ' + a(label(id))); }
			for (const [id, q] of gone) out.push('takes away the ' + label(id));
			for (const [id, q] of made) out.push('makes ' + a(label(id)));
			for (const k of h.cmds) out.push(k === 'cancel' ? 'calls off the whole turn' : k === 'win' ? 'wins the level' : k === 'again' ? 'asks for another turn' : null);
			return [...new Set(out.filter(Boolean))];
		};
		// ---- how it ends, and how it should ----
		const STEP = { 1: -1, 2: 1, 4: -high, 8: high }, extra = [], lack = [], wrong = [];
		if (want) for (let q = 0; q < N; q++) for (const id of ids) if (drawn.has(id) && !ground(id)) { const p = has(t.end, q, id), r = has(want, q, id); if (p && !r) extra.push([id, q]); if (!p && r) lack.push([id, q]); }
		const off2 = extra.concat(lack);
		const pairs = lack.map(([id, q]) => { const e = extra.filter(y => y[0] === id); return lack.filter(y => y[0] === id).length === 1 && e.length === 1 ? [id, e[0][1], q] : null; }).filter(Boolean);
		const ended = new Set(off2.map(y => y[0]));
		// the firing that did the harm: it took something away that is missing at the end, or put something where it shouldn't be
		const harm = h => h.was.some(x => extra.some(([id, q]) => q === x.c && !bit(x.o, id) && bit(x.o2, id)) || lack.some(([id, q]) => q === x.c && bit(x.o, id) && !bit(x.o2, id)));
		const goes = (V, id) => { const at = layerOf(id) * 8; return (V[at >> 5] >>> (at & 31)) & 31; };
		const lookFor = n => { const k = low(n); if (state.objects[k]) return [state.objects[k].id]; const l = w.props.get(k); return l && l.every(x => state.objects[x]) ? l.map(x => state.objects[x].id) : null; };
		const meant = (m, d) => { if (m === '>') return [d]; if (m === '<') return [BACK[d]]; if (m === '^') return [TURN[d]]; if (m === 'v') return [BACK[TURN[d]]]; if (FACES[m]) return [FACES[m]]; if (m === 'moving' || m === 'orthogonal') return [1, 2, 4, 8]; if (m === 'horizontal') return [4, 8]; if (m === 'vertical') return [1, 2]; if (m === 'parallel') return [d, BACK[d]]; if (m === 'perpendicular') return [TURN[d], BACK[TURN[d]]]; if (m === 'action') return [16]; if (m === 'stationary') return [0]; return null; };
		// The compiler turns rules going up or left round, to go down or right. Here they are put back as they were written.
		for (const turn of t.turns) for (const g of turn.groups) for (const h of g.hits) {
			const k = srcOf(h.line), r = k !== undefined && readRule(lines[k].code); if (!r || r.L.flat().includes(null) || h.dir !== 2 && h.dir !== 8 || r.L.some((p, x) => !h.places[x] || p.length !== h.places[x].length)) continue;
			const p = r.prefix.find(x => WAYS.includes(x)), fits = (P, d) => r.L.every((row, x) => row.every((cell, y) => cell.every(at => {
				const q = P[x][y], u = h.was.find(z => z.c === q), O = u ? u.o : g.O.slice(q * S, q * S + S), V = u ? u.v : g.V.slice(q * (g.V.length / N), (q + 1) * (g.V.length / N)), l = (lookFor(at.n) || []).filter(id => bit(O, id)), m = meant(at.m, d);
				return at.m === 'no' ? !l.length : l.length && (!m || l.some(id => m.includes(goes(V, id)) || !m[0] && !goes(V, id)));
			}))), back = h.places.map(x => x.slice().reverse());
			if (p === 'up' || p === 'left' || p !== 'down' && p !== 'right' && !fits(h.places, h.dir) && fits(back, BACK[h.dir])) { h.dir = BACK[h.dir]; h.places = back; }
		}
		// everything that happened, a short line for each turn. events: what the rules did to things that were going to move
		const story = [], fired = new Map(), events = [];
		t.turns.forEach((turn, n) => {
			let said = [], key_ = false; const told = new Set(), add = g => { for (const h of g.hits) { key_ = harm(h);
				const d = deed(h), real = h.was.length || h.cmds.some(k => k !== 'again');
				for (const x of h.was) for (const id of ids) if (bit(x.o, id) && bit(x.o2, id)) { const from = goes(x.v, id), to = goes(x.v2, id); if (from !== to) { events.push({ n, line: srcOf(h.line), c: x.c, id, from, to }); if (to) { told.add(id); if (ended.has(id)) key_ = true; } } }
				if (!real) continue;
				if (!fired.has(h.line)) fired.set(h.line, []); fired.get(h.line).push({ h, d, turn, n, late: g.late });
				if (d.length) { const z = codeOf(h.line) + ' ' + list(d.slice(0, 3)), had = said.find(y => y.s === z); if (had) had.n++; else said.push({ s: z, n: 1, line: h.line, bad: harm(h), key: key_ }); }
			} };
			turn.groups.filter(g => !g.late).forEach(add);
			// moves that a rule spoke of are not said twice
			const walks = []; let mine_ = 0; for (const m of turn.moved) for (let k = 0; k < 32; k++) if ((m.x >>> k) & 1 && !told.has(m.k * 32 + k)) { const z = 'the ' + label(m.k * 32 + k) + ' moves ' + DIRS[m.d]; if (!walks.includes(z)) { if (ended.has(m.k * 32 + k)) { walks.unshift(z); mine_++; } else walks.push(z); } }
			const stay = []; for (const m of turn.stuck) for (const id of ids) if (has(turn.after, m.c, id) && layerOf(id) === m.l && !stay.includes(label(id))) stay.push(label(id));
			if (walks.length && (off2.length || !said.length || turn.groups.some(g => g.late && g.hits.some(h => h.was.length)))) said.push({ s: (said.length ? 'then ' : '') + list(walks.slice(0, 2)), n: 1, key: mine_ > 0 });
			if (stay.length) said.push({ s: list(stay.slice(0, 3).map(the)) + ' can\'t move', n: 1 });
			turn.groups.filter(g => g.late).forEach(add);
			// a rule that worked several times: only the first time that did harm
			for (const l of new Set(said.filter(y => y.bad).map(y => y.line))) { const one = said.find(y => y.bad && y.line === l); if (said.find(y => y.line === l) !== one) one.s = one.s.replace(/^(line \d+) /, '$1 works again and '); if (/in place of/.test(one.s) || said.some(y => y.line === l && y.s !== one.s)) one.n = 1; said = said.filter(y => y.line !== l || y === one); }
			let room = 3 - said.filter(y => y.key || y.bad).slice(0, 3).length; const shown = said.filter(y => y.key || y.bad || room-- > 0).slice(0, 3);
			const parts = shown.map(y => y.s + (y.n > 1 ? ' (' + y.n + ' times)' : ''));
			story.push((turn.key ? cap(press(turn.key)) : 'Another turn') + ': ' + (parts.length ? parts.join('; ') + (said.length > 3 ? '; and more' : '') : 'nothing happens') + '.');
		});
		for (const n of fired.keys()) acts.push(srcOf(n));
		const stepsOf = () => {
			const l = []; for (const z of story) { const y = l[l.length - 1]; if (y && y.z === z) y.n++; else l.push({ z, n: 1 }); }
			const out = l.map(y => y.n > 1 ? y.z.replace(': ', ', ' + y.n + ' times: ') : y.z);
			return out.length <= 4 ? out : ['First ' + (story.length - l.slice(-3).reduce((x, y) => x + y.n, 0)) + ' other turns.'].concat(out.slice(-3));
		};

		// Squares to point at: rows and columns from 1, only those the check's own map has.
		// They follow what the first sentence speaks of, the same thing on each board.
		let marks = [];
		const mark = (board, q) => { const row = q % high + 1, col = Math.floor(q / high) + 1; if (q >= 0 && (board !== 'expect' || want) && row <= c.map.length && col <= c.map[0].length && !marks.some(m => m.board === board && m.row === row && m.col === col)) { const O = board === 'start' ? cells : board === 'got' ? t.end : want, l = ids.filter(id => has(O, q, id) && low(state.idDict[id]) !== 'background'); marks.push({ board, row, col, what: l.map(label).join(' and ') || 'nothing' }); } };
		const where = (O, id) => { const l = []; if (O) for (let q = 0; q < N; q++) if (has(O, q, id)) l.push(q); return l; }, only = l => l.length === 1 ? l[0] : -1;
		// a thing: where it is at the end (at), where it was at the start, and where it should be
		const point = (id, at, to) => {
			if (at === undefined) at = only(where(t.end, id));
			let q = at; if (at >= 0) for (const turn of t.turns.slice().reverse()) for (const m of turn.moved.slice().reverse()) if (m.t === q && m.k === id >> 5 && (m.x >>> (id & 31)) & 1) q = m.c;
			mark('start', at >= 0 && has(cells, q, id) ? q : only(where(cells, id)));
			mark('got', at);
			mark('expect', to !== undefined ? to : only(where(want, id)) >= 0 ? only(where(want, id)) : want && at >= 0 && has(want, at, id) ? at : -1);
		};
		// a square: what is in it on each board
		const pointAt = q => { const all = [t.end, want].filter(Boolean).flatMap(O => inSquare(O, q)); for (const [k, O] of [['start', cells], ['got', t.end], ['expect', want]]) if (O && (k !== 'start' || inSquare(O, q).some(id => all.includes(id)))) mark(k, q); };
		let off_ = -1;
		for (const [id, p, q] of pairs.slice(0, 2)) { if (!wrong.length) wrong.push('the ' + label(id) + ' is at ' + spot(p) + ', and should be at ' + spot(q)); }
		if (!pairs.length && want) {
			const touched = new Set(t.turns.flatMap(turn => turn.groups.flatMap(g => g.hits.flatMap(h => h.was.map(x => x.c))))), all = [...new Set(lack.concat(extra).map(y => y[1]))].sort((x, y) => touched.has(y) - touched.has(x));
			if (all.length) { off_ = all[0]; wrong.push(spot(off_) + ' has ' + things(inSquare(t.end, off_)) + ', and should have ' + things(inSquare(want, off_))); }
		}
		const ending = wrong.length ? 'At the end ' + list(wrong) + '.' : '';
		// a ? in the picture: something that has no letter, or things that have none together. Say what it is.
		const letters = new Set(); for (const g in state.glyphDict) if (g.length === 1) letters.add(ids.filter(id => state.glyphDict[g].includes(id) && low(state.idDict[id]) !== 'background').join());
		const odd = [...new Set(off2.map(e => e[1]))].find(q => !letters.has(ids.filter(id => has(t.end, q, id) && low(state.idDict[id]) !== 'background').join())), query = odd === undefined ? '' : 'The ? at ' + spot(odd) + ' is ' + things(inSquare(t.end, odd)) + (inSquare(t.end, odd).length > 1 ? ' in one square.' : '.');
		// the first hint, in one piece and in parts
		const tellIt = (lead, more) => { const steps = stepsOf().slice(more ? -3 : 0).concat(more || []); if (query && steps.length < 4) steps.push(query); return { say: { lead, steps, marks }, first: about + ': ' + lead + ' ' + steps.join(' ') + (ending ? ' ' + ending : '') }; };
		// too much or too little? -1: something should have moved and didn't, 1: something moved and shouldn't have
		const much = pairs.some(([id, p, q]) => has(cells, q, id)) ? 1 : pairs.some(([id, p]) => has(cells, p, id)) ? -1 : 0;
		// it went the right way, but too far: [how far it went, how far it should go]
		const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six'], count_ = n => (NUM[n] || n) + (n === 1 ? ' square' : ' squares');
		const over = (id, p, q) => {
			const s0 = only(where(cells, id)), at = z => [Math.floor(z / high), z % high]; if (s0 < 0) return null;
			const [x, y] = at(s0), [px, py] = at(p), [qx, qy] = at(q), n = Math.abs(px - x + py - y), m = Math.abs(qx - x + qy - y);
			return m > 0 && n > m && (px === x && qx === x && (py > y) === (qy > y) || py === y && qy === y && (px > x) === (qx > x)) ? [n, m] : null;
		};
		// what went wrong, in one sentence
		const outcome = () => {
			for (const [id, p, q] of pairs) {
				point(id, p, q);
				const l = events.filter(e => e.id === id), stop = l.filter(e => !e.to && e.c === p).pop(), push = l.filter(e => e.to).pop();
				if (has(cells, q, id)) return push ? L(push.line) + ' makes the ' + label(id) + ' move, and here it should stay where it is.' : 'The ' + label(id) + ' moves, and here it should stay where it is.';
				if (has(cells, p, id)) return stop ? L(stop.line) + ' stops the ' + label(id) + ', and here it should move.' : 'The ' + label(id) + ' should move here, and it doesn\'t.';
				const m_ = over(id, p, q); if (m_) return 'The ' + label(id) + ' goes ' + count_(m_[0]) + '; it should go ' + (NUM[m_[1]] || m_[1]) + '.';
				const dx = Math.floor(q / high) - Math.floor(p / high), dy = q % high - p % high, far_ = Math.abs(dx + dy);
				return dx && dy ? 'The ' + label(id) + ' ends up in the wrong square.' : 'The ' + label(id) + ' should end up ' + (far_ > 1 ? far_ + ' squares ' : 'one square ') + (dx > 0 ? 'further right.' : dx < 0 ? 'further left.' : dy > 0 ? 'lower.' : 'higher.');
			}
			const did = (id, q, made) => { let k; for (const [n, l] of fired) for (const f of l) for (const x of f.h.was) if (x.c === q) { const p = bit(x.o, id), r = bit(x.o2, id); if (made ? !p && r : p && !r) k = srcOf(n); } return k; };
			for (const [id, q] of extra) { const k = did(id, q, true); if (k !== undefined) { pointAt(q); return L(k) + ' puts ' + a(label(id)) + ' in a square where it shouldn\'t be at the end.'; } }
			for (const [id, q] of lack) { const k = did(id, q, false); if (k !== undefined) { pointAt(q); return L(k) + ' takes away ' + a(label(id)) + ' that should still be there.'; } }
			if (off_ >= 0) pointAt(off_);
			const here = off_ >= 0 && lack.filter(e => e[1] === off_), left = off_ >= 0 && extra.filter(e => e[1] === off_);
			if (left && left.length) return cap(list(left.map(e => the(label(e[0]))))) + ' should be gone at the end, but ' + (left.length > 1 ? 'they are' : 'it is') + ' still there.';
			if (here && here.length) return 'At the end ' + list(here.map(e => a(label(e[0])))) + ' should be there, but ' + (here.length > 1 ? 'they aren\'t.' : 'it isn\'t.');
			return 'This check doesn\'t come out right yet.';
		};

		const play = l => { const r = b.run(l); return r && r.pass[i]; }, off = k => apply(lines, { set: [[k, null]] }), ruleOf = k => readRule(lines[k].code);
		// a rule that found Background in a square with something else in it, or that pushed something out of its square
		let floor = null, crowd = null, erased = null, waits = null, swap = null, stuck = null;
		for (const [n, l] of fired) for (const f of l) {
			const k = srcOf(n), r = k !== undefined && ruleOf(k); if (!r) continue;
			r.L.forEach((p, x) => p.forEach((cell, y) => {
				const q = f.h.places[x] && f.h.places[x][y]; if (!cell || q === undefined || q < 0) return;
				const w0 = f.h.was.find(u => u.c === q), said = cell.flatMap(at => lookFor(at.n) || []); if (!w0) return;
				const there = ids.filter(id => bit(w0.o, id) && !ground(id) && !said.includes(id));
				if (cell.some(at => low(at.n) === 'background') && there.length && !floor && off2.some(e => e[1] === q)) floor = [k, there[0], q];
				const out_ = there.find(id => !(bit(w0.o2, id))), by = ids.find(id => out_ !== undefined && bit(w0.o2, id) && layerOf(id) === layerOf(out_));
				// it is on the left side, and the right side doesn't have it in that square any more
				const lost = ids.find(id => bit(w0.o, id) && !bit(w0.o2, id) && !ground(id) && said.includes(id) && lack.some(e => e[0] === id && e[1] === q) && !f.h.was.some(u => bit(u.o2, id) && !bit(u.o, id)));
				if (lost !== undefined && !erased) erased = [k, lost, ids.find(id => bit(w0.o2, id) && !bit(w0.o, id) && layerOf(id) === layerOf(lost)), q];
				if (out_ !== undefined && by !== undefined && !crowd && (off2.some(e => e[1] === q))) { crowd = [k, out_, by]; crowd.at = q; }
			}));
		}
		const crowded = () => {
			const [k, a0, b0] = crowd, x = label(a0), y = label(b0), g = ruleOf(k).L.flat().filter(Boolean).flat().find(z => z.m === 'no' && w.props.has(low(z.n)) && !w.props.get(low(z.n)).includes(low(x)));
			return L(k) + ' doesn\'t ask whether ' + a(x) + ' is in that square. ' + (y === x ? '' : cap(y) + ' and ' + x + ' are on the same line of COLLISIONLAYERS, so when one comes, the other goes. ') + (g ? 'It says "no ' + g.n + '", but ' + x + ' isn\'t in the list ' + g.n + '.' : 'With "no ' + x + '" in that square on the left, the rule leaves it alone.');
		};
		const player = lookFor(w.player) || [];
		// A rule without the word Background. Where it stood on the left, "no" and a thing may be needed: as few as will do.
		const without = (x, id) => {
			const out = [], y = copy(x), bg = z => low(z.n) === 'background', spots = x.L.flatMap((p, m) => p.map((cell, n) => cell && cell.some(bg) ? [m, n] : null)).filter(Boolean);
			for (const side of [y.L, y.R]) for (const p of side) p.forEach((cell, n) => { if (cell) p[n] = cell.filter(z => !bg(z)); });
			const solid = w.things.filter(n => objOf(n) && layerOf(objOf(n).id) === layerOf(id === undefined ? player[0] : id)), sets = [[]].concat(solid.map(n => [n]), solid.flatMap((n, m) => solid.slice(m + 1).map(o => [n, o])), solid.length > 2 ? [solid] : []);
			for (const l of sets) { const z = copy(y); for (const [m, n] of spots) for (const o of l) if (!z.L[m][n].some(u => low(u.n) === low(o))) z.L[m][n].push({ m: 'no', n: o }); const code = writeRule(z); if (!out.includes(code)) out.push(code); }
			return out;
		};
		// The two pictures are the same, and still something differs: the Background is gone from a square.
		const base_ = ids.find(id => low(state.idDict[id]) === 'background');
		if (want && !off2.length && base_ !== undefined) {
			const bare_ = [...Array(N).keys()].filter(q => has(want, q, base_) && !has(t.end, q, base_));
			let k, at = bare_[0]; for (const [n, l] of fired) for (const f of l) for (const x of f.h.was) if (k === undefined && bare_.includes(x.c) && bit(x.o, base_) && !bit(x.o2, base_)) { k = srcOf(n); at = x.c; }
			if (at !== undefined) {
				const in_ = inSquare(t.end, at), r = k === undefined ? null : ruleOf(k), ways = r ? without(r, in_[0]) : [];
				const u = tellIt('The two pictures look the same, but ' + (k === undefined ? 'the Background is gone from ' : 'line ' + (k + 1) + ' takes the Background away from ') + (in_.length ? 'the square with ' + list(in_.map(id => the(label(id)))) + '.' : 'the empty square at ' + spot(at) + '.'));
				mark('got', at); mark('expect', at); for (const m of u.say.marks) if (m.board === 'got') m.what += ', without Background';
				return Object.assign(u, { line: k === undefined ? null : k + 1, fact: 'picture', ways, second: 'Background has to stay in every square, or the game shows a hole there. You never have to write it: leave the word out on both sides' + (k === undefined ? ' of your rules' : ' of line ' + (k + 1)) + '. A square with nothing else in it stays blank between the |.' });
			}
		}
		// A rule that writes things one square on and leaves a sign in front of them too: they go twice, or the rule fits again on what it made.
		let twice = null;
		for (const [n, l] of fired) for (const f of l) {
			const k = srcOf(n), r = k !== undefined && !twice && !f.late && ruleOf(k); if (!r || r.R.length !== r.L.length) continue;
			const on = [], back_ = copy(r), bare_ = copy(r);
			r.R.forEach((p, x) => p.forEach((cell, y) => { for (const [z, at] of (cell || []).entries()) {
				if (!GOES.has(at.m) || r.L[x].length !== p.length) continue;
				const has_ = c => !!c && c.some(u => u.m !== 'no' && low(u.n) === low(at.n)), y0 = r.L[x].findIndex((c, y1) => has_(c) && !has_(p[y1])), q = f.h.places[x][y], q0 = f.h.places[x][y0];
				if (y0 < 0 || has_(r.L[x][y])) continue;
				const id = (lookFor(at.n) || []).find(id => f.h.was.some(u => u.c === q && !bit(u.o, id) && bit(u.o2, id)) && f.h.was.some(u => u.c === q0 && bit(u.o, id) && !bit(u.o2, id))); if (id === undefined) continue;
				on.push({ id, at }); bare_.R[x][y][z].m = '';
				back_.R[x][y][z] = null; back_.R[x][y0].push({ m: at.m, n: at.n });
			} }));
			if (!on.length || !on.some(o => pairs.some(([id, p, q]) => id === o.id && over(id, p, q)))) continue;
			for (const p of back_.R) p.forEach((c, y) => { if (c) p[y] = c.filter(at => at && low(at.n) !== 'background'); });
			twice = { k, on, ways: [writeRule(bare_), writeRule(back_)].concat(/\bbackground\b/i.test(lines[k].code) ? without(bare_, on[0].id) : []) };
		}
		// ---- a rule that spoils it ----
		const named = (n, q, O) => { const id = objOf(n) || !w.props.has(low(n)) || !(q >= 0) ? undefined : (lookFor(n) || []).find(z => has(O, q, z)); return id === undefined || player.includes(id) && low(label(id)) === low(n) ? 'the ' + n : 'the ' + label(id) + ' (' + a(n) + ')'; };
		const near = (h, r, f0) => {          // why the rule fits there: what it found
			const bits = []; r.L.forEach((p, x) => p.forEach((cell, y) => { if (!cell) return; const q = h.places[x] && h.places[x][y]; if (q === undefined || q < 0) return; for (const at of cell) if (at.m !== 'no') { const z = named(at.n, q, f0 ? f0.O : cells); if (!bits.includes(z)) bits.push(z); } }));
			return bits;
		};
		// > ^ v < turn with the direction a rule is tried in: what does such a sign mean here?
		const PIC = { '^': 1, v: 2, '<': 4, '>': 8 }, turned_ = (r, d) => { if (!DIRS[d]) return ''; const l = r.L.flat().filter(Boolean).flat().map(at => at.m).filter(m => PIC[m] && meant(m, d)[0] !== PIC[m]), m = l.find(m => m !== '>') || l[0]; return m ? m + ' means ' + DIRS[meant(m, d)[0]] + ', not ' + DIRS[PIC[m]] + ': these signs turn with the rule.' : ''; };
		const facing = (r, h) => {
			const p = r.prefix.find(x => WAYS.includes(x)), long = r.L.some(x => x.length > 1); if (!long) return '';
			if (!p) return h.dir === 8 ? '' : ' Without a direction word in front it also fits going ' + DIRS[h.dir] + (turned_(r, h.dir) ? ', and then ' + turned_(r, h.dir).replace(/: these.*/, '.') : '.');
			const n = turned_(r, h.dir); if (n) return ' With "' + p + '" in front, ' + n;
			return p === 'left' || p === 'up' ? ' With "' + p + '" in front, the squares are laid out going ' + p + ': the second one is ' + BESIDE[FACES[p]] + ' the first.' : '';
		};
		const mine = [...fired.keys()].map(k => srcOf(k)).filter(k => k !== undefined && lines[k].section === 'rules');
		const costs = k => { const r = b.run(off(k)), was = b.run(lines); return r.pass.filter((p, x) => !p && was.pass[x]).length + (given.has(k) ? 50 : 0); };
		const spoil = !want && won ? [] : mine.filter(k => play(off(k))).map(k => [k, costs(k)]).sort((x, y) => x[1] - y[1] || y[0] - x[0]).map(x => x[0]);
		if (spoil.length) {
			const k = spoil[0], f = fired.get(b.at.indexOf(k)).find(x => x.d.length) || fired.get(b.at.indexOf(k))[0], r = ruleOf(k);
			if (r && f.d.length) {
				{ const x = f.h.was.find(x => ids.some(id => !ground(id) && ((x.o[id >> 5] ^ x.o2[id >> 5]) >>> (id & 31)) & 1 || goes(x.v, id) !== goes(x.v2, id))), id = x && ids.find(id => !ground(id) && (bit(x.o, id)) && (!(bit(x.o2, id)) || goes(x.v, id) !== goes(x.v2, id))), y = id !== undefined && pairs.find(y => y[0] === id); if (y) point(id, y[1], y[2]); else if (id !== undefined && where(t.end, id).length === 1) point(id); else if (x) pointAt(x.c); }
				const turn_ = facing(r, f.h), got = near(f.h, r, f.turn.groups.find(g => g.hits.includes(f.h))), u = tellIt(L(k) + ' ' + list(f.d.slice(0, 2)) + ', and here it shouldn\'t.');
				return Object.assign(u, { line: k + 1, spoils: true, second: crowd && crowd[0] === k ? crowded() : (turn_ ? '' : 'Without line ' + (k + 1) + ' this check would come out right. ') + (got.length ? 'It works here because it finds ' + list(got.slice(0, 2)) + '.' : '') + turn_ + ' If it shouldn\'t' + (turn_ ? ' work here' : '') + ', ' + (r.prefix.some(x => WAYS.includes(x)) ? turn_ ? 'change the direction word, or the signs on its left side.' : 'it has to ask for more: a sign in front of a thing, or a "no".' : 'it has to ask for more: a direction word, a sign ' + (turn_ ? '' : 'in front of a thing, ') + 'or a "no".') });
			}
		}

		// A line that a change can make this check pass on, and nothing more is known than that.
		const byChange = () => {
			const l = [...fix].filter(([k, v]) => v && !v.pair && !v.loss && !given.has(k) && lines[k].section === 'rules').sort((x, y) => x[1].cost - y[1].cost);
			if (!l.length) {
				// the changes that were tried break something else: then only say which rule it is
				const l2 = [...fix].filter(([k, v]) => v && !v.pair && !given.has(k) && lines[k].section === 'rules' && acts.includes(k)), hits = l2.filter(([k]) => (fired.get(b.at.indexOf(k)) || []).some(f => harm(f.h) || f.h.was.some(x => off2.some(e => e[1] === x.c)))), m = hits.length ? hits : l2;
				if (m.length !== 1) return '';
				byLine = m[0][0];
				return L(byLine) + ' works in this check. Left of the -> is what it looks for, right of it is what it makes of that. Compare both sides with the boards, square by square.';
			}
			const hit = l.find(([k]) => (fired.get(b.at.indexOf(k)) || []).some(f => f.h.was.some(x => off2.some(e => e[1] === x.c)))), k = (hit || l[0])[0]; byLine = k; sureLine = !!hit;
			return 'A change to line ' + (k + 1) + ' can make this check come out right. ' + (acts.includes(k) ? 'Left of the -> is what it looks for, right of it is what it makes of that. Which of the two doesn\'t fit here?' : 'It does nothing here now. What does its left side ask for that isn\'t so in this check?');
		};
		let byLine = -1, sureLine = false;

		// ---- win conditions ----
		if (!want) {
			const conds = lines.map((l, k) => ({ l, k })).filter(x => x.l.section === 'winconditions' && x.l.code && !x.l.head).map(({ l, k }) => {
				const p = l.code.split(/\s+/), of = n => { const o = objOf(n); if (o) return [o.id]; return (w.props.get(low(n)) || []).map(y => state.objects[y] && state.objects[y].id); }, A = of(p[1] || ''), B = p[3] ? of(p[3]) : null, q0 = low(p[0]), at = [];
				if (!A.length || A.includes(undefined) || B && (!B.length || B.includes(undefined))) return null;
				let any = false, bad = -1; for (let q = 0; q < N; q++) if (A.some(id => has(t.end, q, id))) { const on = !B || B.some(id => has(t.end, q, id)); if (on) any = true; if (q0 === 'all' ? !on : q0 === 'no' ? on : false) if (bad < 0) bad = q; }
				return { k, code: l.code, ok: q0 === 'some' || q0 === 'any' ? any : bad < 0, q0, bad, A: p[1], B: p[3] };
			});
			if (!conds.length || conds.includes(null) || conds.every(x => x.ok) !== won) return null;
			if (won) return Object.assign(tellIt('The level is won here, and it shouldn\'t be yet.', ['At the end this is true: ' + conds.map(x => x.code).join(', ') + '.']), { line: null, second: 'Which thing in the exercise isn\'t done yet at that moment? One more line under WINCONDITIONS can ask for it: all lines have to be true together.' });
			const f = conds.find(x => !x.ok);
			if (f.bad >= 0) mark('got', f.bad);
			return Object.assign(tellIt(L(f.k) + ', "' + f.code + '", isn\'t true at the end.', f.bad < 0 ? [] : ['There is ' + a(name(f.A)) + (f.q0 === 'all' ? ' that isn\'t on ' + a(name(f.B || '')) : ' left') + '.']), { line: f.k + 1, second: byChange() });
		}

		// ---- facts worth knowing ----
		// left waiting: a few more turns without a key would do it
		let wait = 0; if (!/T$/.test(c.keys || '')) for (let k = 1; k <= 6 && !wait; k++) { const r = b.replay(i, (c.keys || '') + 'T'.repeat(k)); if (r && b.like(r.objects, want)) wait = k; }
		// something that was in the same square as a thing that moved on, and stayed behind
		let behind = null; for (const [id, q] of lack) for (const e of extra) if (e[0] === id && !behind) for (const turn of t.turns) for (const m of turn.moved) if (m.c === e[1] && !((m.x >>> (id & 31)) & 1 && m.k === id >> 5)) { const who = ids.find(z => (z >> 5) === m.k && (m.x >>> (z & 31)) & 1); if (who !== undefined && who !== id && has(t.end, q, who)) behind = [id, who, e[1]]; }

		// would one of the rules do it after the move, or two of them the other way round? Tried, and it breaks nothing.
		const circle = t.turns.map(u => u.round).find(Boolean), same = b.run(lines), better = l => { const r = b.run(l, !!circle); return !!r && r.pass[i] && same.pass.every((p, k) => !p || r.pass[k]); }, own = lines.map((l, k) => l.section === 'rules' && l.code && !given.has(k) && !l.broken && readRule(l.code) ? k : -1).filter(k => k >= 0);
		for (const k of own) if (waits === null && !/^\+|\blate\b/i.test(lines[k].code) && !ruleOf(k).L.concat(ruleOf(k).R).flat().some(cell => cell && cell.some(at => GOES.has(at.m) || at.m === 'action' || at.m === 'stationary')) && better(apply(lines, { set: [[k, 'late ' + lines[k].code]] }))) waits = k;
		for (let far_ = 1; far_ < own.length && own.length < 8; far_++) for (const [x, k] of own.entries()) { const m = own[x + far_]; if (m !== undefined && !swap && better(apply(lines, { swap: [k, m] }))) swap = [k, m]; }

		for (const turn of t.turns) for (const m of turn.stuck) {
			const q = m.c + STEP[m.d], at = c => ids.find(id => has(turn.after, c, id) && layerOf(id) === m.l), x = at(m.c), y = at(q);
			if (!stuck && x !== undefined && y !== undefined && extra.some(e => e[0] === y && e[1] === q) && !turn.stuck.some(z => z.c === q && z.l === m.l)) stuck = [x, y, m.d, t.turns.indexOf(turn), q];
		}

		// A rule made it move (or the key did), and then another rule stopped it.
		let halted = null;
		for (const [id, c0, n] of (stuck ? [[stuck[1], stuck[4], stuck[3]]] : []).concat(pairs.filter(([id, p]) => has(cells, p, id)).map(([id, p]) => [id, p, -1]))) {
			const stop = events.filter(e => e.id === id && e.c === c0 && !e.to && e.from !== 16 && (n < 0 || e.n === n)).pop(); if (!stop || halted) continue;
			const by = events.slice(0, events.indexOf(stop)).filter(e => e.id === id && e.c === c0 && e.to && e.n === stop.n).pop();
			halted = { id, stop: stop.line, by: by ? by.line : -1 };
		}
		const pushed = stuck && events.some(e => e.id === stuck[1] && e.n === stuck[3] && e.c === stuck[4] && e.to);

		acts.point = lead => {
			const l = []; let text = lead;
			for (const g of w.props.keys()) { const m = new RegExp('\\bthe (' + g.replace(/[^\w]/g, '\\$&') + ')\\b(?! \\()', 'i').exec(text), of = m && !state.objects[g] ? [...new Set((pairs.length ? pairs : []).map(y => y[0]).filter(id => lookFor(g).includes(id)))] : []; if (of.length === 1 && !player.includes(of[0])) text = text.replace(m[0], 'the ' + label(of[0]) + ' (' + a(m[1]) + ')'); }
			marks = [];
			const said = id => new RegExp('\\b' + label(id).replace(/[^\w]/g, '\\$&') + '\\b', 'i').test(text);
			for (const y of pairs) if (said(y[0]) && l.length < 2) { l.push(y[0]); point(...y); }
			if (!l.length && off_ >= 0 && inSquare(t.end, off_).concat(inSquare(want, off_)).some(said)) pointAt(off_);
			if (!l.length && !marks.length) for (const id of ids) if (!ground(id) && said(id) && l.length < 2 && where(cells, id).length === 1) { l.push(id); point(id); }
			return { lead: text, marks };
		};
		// what isn't there yet, without the check's name
		acts.news = unsaid => { marks = []; if (unsaid.length) return acts.point('No rule says anything about ' + list(unsaid.map(the)) + ' yet.'); const lead = outcome(); return { lead, marks }; };

		// ---- the rule that comes closest without firing ----
		const care = new Set(off2.map(x => x[0])), other = [...care].filter(id => !player.includes(id)), cast = new Set(); for (let q = 0; q < N; q++) for (const id of ids) if ((has(cells, q, id) || has(want, q, id)) && !ground(id)) cast.add(id);
		const wall = w.wall && objOf(w.wall).id, topic = other.length ? other : [...cast].filter(id => !player.includes(id) && id !== wall);
		const closest = [];
		const step = STEP, inside = (q, d) => { const x = Math.floor(q / high), y = q % high; return d === 1 ? y > 0 : d === 2 ? y < high - 1 : d === 4 ? x > 0 : x < wide - 1; };
		const scan = (r, O, V, quiet, any) => {
			const p = r.prefix.find(x => WAYS.includes(x)), ds = !p || any ? [8, 1, 2, 4] : p === 'horizontal' ? [8, 4] : p === 'vertical' ? [1, 2] : [FACES[p]]; let best = null;
			for (const d of ds) {
				let sum = 0, miss = [];
				for (const row of r.L) {
					let top = null;
					const go = (y, q, on, bad, ok, got) => {
						if (y === row.length) { const s = bad.length - ok * 0.01 - (got.some(z => player.some(id => z >= 0 && has(O, z, id))) ? 0.3 : 0); if (!top || s < top.s) top = { s, bad, ok, got }; return; }
						if (!row[y]) { for (let z = q, in_ = on; in_; z += step[d]) { go(y + 1, z, true, bad, ok, got.concat(-1)); in_ = inside(z, d); } return; }
						if (!on) return;
						const b2 = bad.slice(); let o2 = ok;
						for (const at of row[y]) {
							const l = lookFor(at.n), here = l.filter(id => has(O, q, id));
							if (at.m === 'no') { if (here.length) b2.push({ why: 'no', at, q, y, here }); else o2 += 0.2; continue; }
							if (!here.length) { b2.push({ why: 'none', at, q, y }); b2.push(0); continue; }
							const need = quiet ? null : meant(at.m, d), m = mover(V, q, here[0]);
							if (need && !(need[0] === 0 ? !m : need.includes(m))) b2.push({ why: 'way', at, q, y, m, need, id: here[0] }); else o2++;
						}
						go(y + 1, q + step[d], inside(q, d), b2, o2, got.concat(q));
					};
					for (let q = 0; q < N; q++) go(0, q, true, [], 0, []);
					if (!top) return best;
					sum += top.s; if (top.bad.length) miss.push({ row, top });
				}
				if (!best || sum < best.sum) best = { sum, miss, d };
			}
			return best;
		};
		for (const turn of t.turns) for (const g of turn.groups) for (const n of g.lines) {
			const k = srcOf(n); if (k === undefined || fired.has(n) || lines[k].section !== 'rules') continue;
			const r = ruleOf(k); if (!r || g.lines.length > 1 && g.hits.length) continue;
			const names = r.L.concat(r.R).flat().filter(Boolean).flat(); if (names.some(x => !lookFor(x.n))) continue;
			if (!names.some(x => lookFor(x.n).some(id => topic.includes(id)))) continue;
			const s = scan(r, g.O, g.V, false); if (!s) continue;
			const word = r.prefix.find(x => WAYS.includes(x)), free = word && s.miss.length && s.miss[0].top.bad.some(y => y && y.why === 'none') && scan(r, g.O, g.V, false, true);
			closest.push({ k, r, s: free && !free.miss.length ? { sum: 1.5, miss: s.miss, d: s.d, word, other: free.d } : s, g, turn, same: g.hits.some(h => h.line === n) });
		}
		closest.sort((x, y) => x.s.sum + (given.has(x.k) ? 1 : 0) - y.s.sum - (given.has(y.k) ? 1 : 0));
		const why = x => {
			// all of it in one square, or side by side, where the rule wants it otherwise
			for (const row of x.r.L) {
				const need = row.map(cell => (cell || []).filter(at => at.m !== 'no' && low(at.n) !== 'background')).filter(l => l.length), flat = need.flat(); if (flat.length < 2 || row.includes(null)) continue;
				
				for (let q = 0; q < N; q++) {
					if (need.length > 1 && flat.every(at => lookFor(at.n).some(id => has(x.g.O, q, id))) && new Set(flat.map(at => low(at.n))).size === flat.length) return { shape: true, at: q, text: 'wants ' + list(flat.map(at => named(at.n, q, x.g.O))) + ' side by side, but they are in the same square' };
				}
			}
			if (x.s.word) return { word: true, text: 'would fit going ' + DIRS[x.s.other] + ', but "' + x.s.word + '" in front only lets it work ' + RULE_WAYS[x.s.word] };
			if (!x.s.miss.length) return x.same ? { same: true, text: 'fits, but its right side changes nothing' } : null;
			const { row, top } = x.s.miss[0], bad = top.bad.filter(Boolean), m = bad.find(y => y.why === 'none') || bad[0], n = m.at.n, l = lookFor(n);
			const seat = row.map((cell, y) => cell && cell.some(at => at.m !== 'no' && !bad.some(z => z.y === y && z.at === at)) ? y : -1).filter(y => y >= 0), y0 = seat.includes(m.y) ? m.y : seat.sort((p, q) => Math.abs(p - m.y) - Math.abs(q - m.y))[0], by = y0 === undefined ? null : row[y0].find(at => at.m !== 'no' && !bad.some(z => z.y === y0 && z.at === at)).n, seatAt = y0 === undefined ? -1 : top.got[y0], byName = by === null ? '' : named(by, seatAt, x.g.O);
			const place = by === null ? '' : y0 === m.y ? 'in the same square as ' + byName : row.slice(Math.min(y0, m.y), Math.max(y0, m.y)).includes(null) ? 'in one line with ' + byName : Math.abs(y0 - m.y) === 1 ? BESIDE[y0 < m.y ? x.s.d : BACK[x.s.d]] + ' ' + byName : 'near ' + byName;
			if (m.why === 'none') {
				if (![...Array(N).keys()].some(q => l.some(id => has(x.g.O, q, id)))) return { m, gone: true, text: 'needs ' + a(n) + ', and there is none on the board' + (x.g.late ? ' at that moment' : ' then') };
				const quiet = !x.g.late && !x.r.L.flat().filter(Boolean).flat().some(at => GOES.has(at.m)) && scan(x.r, x.turn.after, x.g.V, true);
				const at_ = [...Array(N).keys()].filter(q => !top.got.includes(q) && l.some(id => has(x.g.O, q, id))), twice = low(n) === low(by || '');
				const there = inSquare(x.g.O, m.q).filter(id => y0 !== m.y || by === null || !(lookFor(by) || []).includes(id));
				return { m, seatAt, at: m.q, late: quiet && !quiet.miss.length, text: 'needs ' + (twice ? 'another ' + n : a(n)) + (place ? ' ' + place : '') + ', but ' + (place && !/^(in one line|near)/.test(place) ? (!there.length && at_.length === 1 && x.r.L.length === 1 ? 'it is further away' : there.length ? 'there is ' + things(there) + ' there' : y0 === m.y ? 'it isn\'t there' : 'there is nothing there') : 'there is none') };
			}
			if (m.why === 'no') return { m, seatAt, at: m.q, text: 'wants no ' + n + ' ' + (place || 'there') + ', and there is ' + things(m.here) };
			return { m, id: m.id, text: 'wants ' + named(n, m.q, x.g.O) + ' to be ' + (m.need[0] === 0 ? 'standing still' : m.need[0] === 16 ? 'pressing X' : 'moving ' + (m.need.length > 1 ? '' : DIRS[m.need[0]])).trim() + ', but it is ' + going(m.m) };
		};
		const makes = x => t.turns.flatMap(turn => turn === x.turn ? turn.groups.slice(turn.groups.indexOf(x.g)).flatMap(g => g.hits) : []).find(h => lookFor(x.m.at.n).some(id => h.was.some(u => bit(u.o2, id) && !(bit(u.o, id)))));
		let pick = null, later = null, spare = null, tries = 0;
		const seen = new Set();
		for (const x of closest) {
			if (seen.has(x.k)) continue; seen.add(x.k);
			const y = why(x); if (!y) continue;
			const z = Object.assign({}, x, y, { can: tries++ < 3 ? can(x.k) : null });
			if (z.gone) { const l = makes(z); if (l && !later && (z.can || lookFor(z.m.at.n).some(id => off_ >= 0 && has(t.end, off_, id)))) later = [z, l]; if (!spare) spare = z; continue; }
			// one that a change can make do it, before one that only looks alike
			if (!pick || !pick.can && z.can) pick = z;
		}
		// it waits for a movement that another rule has already taken away
		let taken = null;
		for (const x of closest) if (!taken && x.s.miss.length === 1) { const m = x.s.miss[0].top.bad.filter(Boolean); if (m.length !== 1 || m[0].why !== 'way') continue; const e = events.find(e => e.n === t.turns.indexOf(x.turn) && e.id === m[0].id && e.c === m[0].q && m[0].need.includes(e.from) && !m[0].need.includes(e.to) && e.line !== x.k); if (e && mover(x.g.V, m[0].q, m[0].id) === e.to) taken = [x.k, e.line, e.id, e.from]; }
		const use = pick && (pick.can || pick.late) ? pick : null;
		const timing = pick && pick.late ? 'Rules look at the board before the move, and then nothing has moved yet. After the move line ' + (pick.k + 1) + ' would fit. The word "late" in front of a rule makes it wait until then.' : '';
		const ruled = [...fired].filter(([k, l]) => l.some(x => x.d.length)), wrongAt = new Set(off2.map(e => e[1]));
		const loop = circle && circle.hits.some(h => h.was.some(x => wrongAt.has(x.c))) && can(srcOf(circle.lines[0]));
		const blocked = stuck && !halted && !(pick && pick.same);
		const fact = twice ? 'twice' : swap ? 'swap' : waits !== null ? 'late' : floor ? 'floor' : crowd ? 'crowd' : erased ? 'erased' : halted ? 'halted' : blocked ? 'stuck' : later ? 'later' : taken ? 'taken' : timing && !ruled.length ? 'late' : wait && !behind ? 'again' : behind ? 'behind' : loop ? 'loop' : '';
		const stopIt = () => {
			const r = pick.r, y = pairs.find(([id, p, q]) => has(cells, q, id)), of = side => side.flat().filter(Boolean).flat().filter(at => at.m !== 'no' && (lookFor(at.n) || []).includes(y[0])), l = of(r.L), q = of(r.R), sign = z => z.some(at => GOES.has(at.m)), n = (l[0] || {}).n;
			return !l.length ? 'Its left side has to ask for the ' + label(y[0]) + ' too.' : !sign(l) ? 'To stop the ' + n + ', the left side has to say that it is moving, with a sign in front of it like >. The right side then has the ' + n + ' without a sign.' : sign(q) ? 'To stop the ' + n + ', leave out the sign in front of it on the right side.' : '';
		};
		const same_ = () => L(pick.k) + ' fits, but it changes nothing. Its right side has to show what is different afterwards.' + (much > 0 ? ' ' + stopIt() : much < 0 ? ' To make a thing move, put a sign in front of it on the right side: > means onwards, away from the first square.' : '');
		const second = {
			twice: () => { const l = twice.on, m = l[0].at.m, one = l.length < 2; return L(twice.k) + ' already writes ' + list(l.map(o => the(o.at.n))) + ' one square on, and the ' + m + ' still asks for a move too. ' + 'Keep the squares in place and let ' + m + ' move ' + (one ? 'it' : 'them') + ', or write ' + (one ? 'it' : 'them') + ' there without ' + m + '.'; },
			swap: () => 'Rules run from top to bottom, and each one sees what the ones above it have done. If the rules on lines ' + (swap[0] + 1) + ' and ' + (swap[1] + 1) + ' changed places, this check would come out right.',
			late: () => waits !== null ? L(waits) + ' looks at the board before anything has moved. With the word "late" in front it looks after the move, and then this check would come out right.' : timing,
			floor: () => 'Background is in every square, also under ' + a(label((crowd || floor)[1])) + '. So line ' + (floor[0] + 1) + ' works there too. To ask for a free square, write "no" and the thing that mustn\'t be there, like [ no ' + label((crowd || floor)[1]) + ' ].',
			crowd: crowded,
			erased: () => 'On its left side there is ' + a(label(erased[1])) + ' in that square, and on its right side there is none, so it goes away. ' + (erased[2] === undefined ? 'Write it there too, to keep it.' : 'To keep it, write ' + the(label(erased[1])) + ' there and not ' + the(label(erased[2])) + ': only one of them fits in a square.'),
			halted: () => 'On the right side of a rule, a thing without a sign in front of it stands still if it had one on the left. To let it go on, keep the sign.' + (can(halted.stop) ? ' Should line ' + (halted.stop + 1) + ' do that here?' : ''),
			stuck: () => (pushed ? '' : 'No rule makes that ' + label(stuck[1]) + ' move here. ') + (pick && pick.word && pick.can ? L(pick.k) + ' ' + pick.text + '.' : player.includes(stuck[0]) ? 'Which rule should move it when the ' + w.player + ' pushes?' : 'Which rule passes the push on to the next one?'),
			later: () => L(later[0].k) + ' does nothing here: it needs ' + a(later[0].m.at.n) + ', and line ' + (srcOf(later[1].line) + 1) + ' makes one only after that. Rules run from top to bottom.',
			taken: () => L(taken[0]) + ' does nothing here, because line ' + (taken[1] + 1) + (taken[3] === 16 ? ' has used up the X that was pressed. To keep it for the next rule, write "action" on the right side too.' : ' has already changed how the ' + label(taken[2]) + ' moves. Rules run from top to bottom, and each one sees what the ones above it have done.'),
			again: () => 'It would come out right after ' + (wait > 1 ? wait + ' more turns' : 'one more turn') + ' without a key. ' + (ruled.length ? 'The word "again" at the end of a rule asks for another turn straight away.' : 'The word "again" at the end of a rule asks for one, but only when that rule works. Here none does: this needs a rule for when the ' + w.player + ' just walks.'),
			behind: () => 'Things only go along when a rule moves them too, or when a rule that runs after the move (with the word "late") puts them together again.',
			loop: () => L(srcOf(circle.lines[0])) + ' goes round and round: when it has worked, its left side fits again. After it has worked, something that its left side asks for should be gone.'
		};
		// the nearest rule doesn't work here: what to do about that
		const kindOf = k => {
			const side = ' on the ' + (k.side === 'R' ? 'right' : 'left') + ' side';
			return k.t === 'way' ? (k.from ? k.to ? 'look at the word "' + k.from + '" in front.' : 'take out the word "' + k.from + '" in front: without it, a rule is tried in all four directions.' : 'think about a direction word in front.') : k.t === 'turn' ? 'look at the signs: do they point the right way?' : k.t === 'move' ? 'look at what stands in front of ' + the(k.name) + side + '.' : k.t === 'name' ? 'look at ' + the(k.name) + side + ': is that the right thing?' :
				k.t === 'atom-' ? 'does ' + the(k.name) + ' belong' + side + '?' : k.t === 'atom+' ? 'something is missing' + side + '.' : /^late/.test(k.t) ? 'think about the word "late" in front.' : /^cmd/.test(k.t) ? 'think about the word "' + k.cmd + '" at the end.' : /^(dots|cell)/.test(k.t) ? 'count the squares it looks at.' : 'compare the squares on both sides of the ->.';
		};
		const asks = x => {
			const m = x.m, n = 'line ' + (x.k + 1), loss = !!x.can && !x.can.pair && x.can.loss > 0, more = x.can && x.can.mates ? 'Lines ' + list(x.can.mates.map(l => l + 1)) + ' need the same change. In line ' + (x.can.line + 1) + ', ' + kindOf(x.can.what) + ' ' : '';
			if (x.shape) return 'A | in a rule means "in the next square". Things that share a square are written together, without a | between them.';
			if (x.word) {
				if (x.can && x.can.mates && x.can.what.t === 'way' && !x.can.what.to) return more.trim();
				const free = k => [k, lines[k].code.replace(new RegExp('^((?:[+\\w]+ +)*?)' + x.s.word + '\\s+', 'i'), '$1')], both = x.can && x.can.mates || [], alone = better(apply(lines, { set: [free(x.k)] }));
				return 'The word "' + x.s.word + '" in front only lets ' + n + ' work ' + RULE_WAYS[x.s.word] + '. ' + (alone || both.length && better(apply(lines, { set: both.map(free) })) ? (alone ? 'Take that word out:' : 'Take it out of lines ' + list(both.map(l => l + 1)) + ':') + ' without it, a rule is tried in all four directions.' : 'The same rule is needed for ' + DIRS[x.s.other] + ' too, with the word for that way in front.');
			}
			if (m.why === 'way') {
				const z = PIC[m.at.m] && turned_(x.r, x.s.d); if (z) return cap(n) + ' comes closest going ' + DIRS[x.s.d] + ', and then ' + z + ' > always means towards the next square of the rule. For one fixed direction, write up, down, left or right.';
				if (PIC[m.at.m]) return more + (m.at.m === '>' ? '> means towards the next square of the rule' : m.at.m === '<' ? '< means back, away from the next square of the rule' : m.at.m + ' means sideways, across the row of squares in the rule') + '. Here the ' + label(m.id) + ' is ' + going(m.m) + '.';
				if (FACES[m.at.m] && DIRS[m.m]) return more ? more.trim() : cap(n) + ' only asks for "' + m.at.m + '". ' + (loss ? 'Which rule takes care of ' + DIRS[m.m] + '?' : 'The sign > stands for "towards the next square", whichever way that is.');
				return more.trim();
			}
			if (m.why === 'no') return more.trim() || 'The "no ' + m.at.n + '" is what holds ' + n + ' back here. Which thing must really not be there?';
			if (/further away/.test(x.text) && x.r.L.length === 1) return 'With a | between them, two things have to be right next to each other. In brackets of their own, like [ A ] [ B ], they can be anywhere on the board.';
			return more ? more.trim() : 'A rule only works when everything on its left side is there. ' + (x.gone || /there is none|in one line|near /.test(x.text) ? 'Here ' + a(m.at.n) + ' is missing' : 'In that square there is no ' + m.at.n) + (loss ? '.' : ', so write one more rule for what is there.');
		};
		const need = 'Which rule should do that? Say it as "when this is there ... it becomes this", and draw both sides, square by square.';
		if (!ruled.length) {
			const next = fact && !(use && fact === 'stuck') ? second[fact]() : '';
			if (!use) {
				// where the player ends up and shouldn't: on what?
				const went = extra.find(e => player.includes(e[0])), on = went && ids.find(id => id !== went[0] && !ground(id) && has(cells, went[1], id));
				const says = on !== undefined && lines.some(l => { const r = l.section === 'rules' && l.code && readRule(l.code); return r && [[on], player].every(y => r.L.flat().some(cell => cell && cell.some(at => (lookFor(at.n) || []).some(id => y.includes(id))))); }), meets = on !== undefined && !says;
				if (meets) pointAt(went[1]); else if (pairs.length) point(...pairs[0]);
				const u = tellIt(meets ? 'The ' + label(went[0]) + ' moves onto the ' + label(on) + ', and no rule says what happens then.' : 'None of your rules does anything here.', meets ? [] : pick && !pick.gone && pick.s.sum < 2 ? [L(pick.k) + ' comes closest: it ' + pick.text + '.'] : []);
				return Object.assign(u, { meets, line: null, none: true, fact, second: (meets ? u.say.lead + ' ' : '') + (next || need), bare: next || need });
			}
			const board = use.g.late ? use.turn === t.turns[t.turns.length - 1] ? 'got' : '' : use.turn === t.turns[0] ? 'start' : '';
			if (use.id !== undefined) point(use.id); else if (use.at !== undefined && board) { for (const q of [use.at, use.seatAt]) if (q >= 0) mark(board, q); } else if (pairs.length) point(...pairs[0]);
			return Object.assign(tellIt(L(use.k) + ' comes closest: it ' + use.text + '.'), { line: use.k + 1, near: true, fact: fact === 'stuck' ? '' : fact, second: next || (use.same ? same_().replace(/^[^.]*\. /, '') : asks(use)) });
		}
		if (twice) marks = []; else if (crowd) pointAt(crowd.at); else if (erased && !floor) pointAt(erased[3]); else if (floor) pointAt(floor[2]); else if (halted) { const y = pairs.find(y => y[0] === halted.id); point(halted.id, ...(y ? y.slice(1) : stuck ? [stuck[4]] : [])); }
		else if (blocked) { const d = STEP[stuck[2]], q = stuck[4], to = (id, p) => { const y = pairs.find(y => y[0] === id && y[1] === p); return y ? y[2] : want && has(want, p + d, id) ? p + d : undefined; }; point(stuck[0], q - d, to(stuck[0], q - d)); point(stuck[1], q, to(stuck[1], q)); }
		else if (behind) { const y = pairs.find(y => y[0] === behind[0]); point(behind[0], behind[2], y ? y[2] : undefined); }
		const pushes = blocked && events.filter(e => e.id === stuck[0] && e.n === stuck[3] && e.to === stuck[2]).pop();
		const lead = twice ? outcome() : crowd ? L(crowd[0]) + ' puts ' + a(label(crowd[2])) + ' where ' + a(label(crowd[1])) + ' is, and the ' + label(crowd[1]) + ' is gone.' : floor ? L(floor[0]) + ' also works on a square with ' + a(label(floor[1])) + ' in it.'
			: erased ? L(erased[0]) + (erased[2] === undefined ? ' takes away ' + the(label(erased[1])) + ', and it should still be there.' : ' puts ' + a(label(erased[2])) + ' where ' + a(label(erased[1])) + ' is, and the ' + label(erased[1]) + ' is gone.')
			: halted ? L(halted.stop) + ' stops the ' + label(halted.id) + (halted.by >= 0 && halted.by !== halted.stop ? ' that line ' + (halted.by + 1) + ' has made move.' : ', and here it should move.')
			: pushes ? L(pushes.line) + ' pushes the ' + label(stuck[0]) + ', but the ' + label(stuck[1]) + ' in front of it stays.' : blocked ? 'The ' + label(stuck[0]) + ' can\'t move ' + DIRS[stuck[2]] + ': there is ' + a(label(stuck[1])) + ' in the way.' : behind ? 'The ' + label(behind[1]) + ' moves on, and the ' + label(behind[0]) + ' stays behind.' : outcome();
		const own2 = fact ? second[fact]() : use ? use.same ? same_() : L(use.k) + ' does nothing here: it ' + use.text + '.' + (use.m && use.m.why === 'way' && PIC[use.m.at.m] && turned_(use.r, use.s.d) ? ' It is tried going ' + DIRS[use.s.d] + ', and then ' + turned_(use.r, use.s.d) : '') : byChange();
		const at_ = { twice: () => twice.k, swap: () => swap[0], late: () => waits, floor: () => floor[0], crowd: () => crowd[0], erased: () => erased[0], halted: () => halted.stop, later: () => later[0].k, taken: () => taken[1], loop: () => srcOf(circle.lines[0]) };
		const m = /^Line (\d+)/.exec(lead), k = at_[fact] ? at_[fact]() : !fact && use ? use.k : !fact && byLine >= 0 ? byLine : m ? +m[1] - 1 : null;
		return Object.assign(tellIt(lead), { stays: blocked, word: !!pick && !!pick.word && !!pick.can, line: k === null ? null : k + 1, loose: !fact && !use && !sureLine, fact, second: own2, ways: twice && twice.ways });
	}
	// ---- looking ----
	// the words the game has, and which lines came with the exercise
	function known(lines, drill, state) {
		const spelled = new Map(), given = new Set(), start = new Set(drill.start.split('\n'));
		for (const l of lines) for (const x of l.code.split(/[\s,=|[\]]+/)) if (x && !spelled.has(low(x))) spelled.set(low(x), x);
		const name = x => spelled.get(low(x)) || x, things = Object.keys(state.objects).filter(x => low(x) !== 'background').map(name), props = new Map();
		for (const k in state.propertiesDict || {}) if (k.length > 1 && !state.objects[k]) props.set(low(k), state.propertiesDict[k].map(low));
		const squash = s => low(s).replace(/\s+/g, '');
		let begun = false;
		lines.forEach((l, i) => { if (!l.code || l.head) return; if (l.section === 'rules' || l.section === 'winconditions') { const s = start.has((l.section === 'rules' ? 'r' : 'w') + squash(l.code)); if (!s) begun = true; if (s && !TO_MEND.has(drill.id)) given.add(i); } });
		const asGiven = LAYERS[drill.id] || [];
		lines.forEach((l, i) => { if (l.section === 'collisionlayers' && l.code && asGiven.includes(squash(l.code))) given.add(i); });
		if (lines.filter(l => l.code && (l.section === 'rules' || l.section === 'winconditions')).length < drill.start.split('\n').filter(Boolean).length) begun = true;
		const w = { groups: [...props.keys()].filter(k => k !== 'player').map(name).slice(0, 3), names: things.concat([...props.keys()].filter(k => !(k === 'player' && things.some(t => low(t) === k))).map(name)), things, props, given, player: name('player'), wall: things.find(t => low(t) === 'wall') };
		return { w, name, start, asGiven, squash, begun };
	}
	const FAMILY = { move: 'arrow', turn: 'arrow', name: 'name', 'atom+': 'name', 'atom-': 'name', way: 'way', 'late+': 'late', 'late-': 'late', order: 'order', drop: 'drop', given: 'given', layer: 'list', 'layer-in': 'list' };
	const family = e => e.off || e.idle ? 'drop' : FAMILY[e.what.t] || (/^win/.test(e.what.t) ? 'win' : /^group/.test(e.what.t) ? 'list' : /^cmd/.test(e.what.t) ? 'cmd' : 'shape');
	// asks for less than before: that makes checks pass for the wrong reason more often than the other changes do
	const looser = e => { const k = e.what; return k.side === 'L' && (k.t === 'atom-' || k.t === 'move' && (!k.to || k.to === 'moving') && !!k.from) || k.t === 'cell-' || k.t === 'apart' || k.t === 'win-' || k.t === 'win-on-'; };
	// Is what words() says of the line true whatever the right change turns out to be?
	const plain = e => { const k = e.what; return !e.off && !e.idle && (['way', 'late+', 'late-', 'dots+', 'dots-', 'join', 'split', 'beside', 'apart'].includes(k.t) || k.t === 'move' && (k.side === 'R' ? !k.from || k.from === 'stationary' || !k.to : k.from !== 'no' && k.to !== 'no' && (!k.to || !k.from)) || k.t === 'atom-' || k.t === 'atom+' && k.side === 'R' && !!k.own); };
	// Rules for one direction each: the same rule turned a quarter at a time.
	const ROUND = [['up', 'right', 'down', 'left'], ['>', 'v', '<', '^']], turnWord = (m, by) => { for (const c of ROUND) if (c.includes(m)) return c[(c.indexOf(m) + by) % 4]; return m; };
	const turnRule = (r, by) => { const q = copy(r), abs = q.prefix.concat(q.L.concat(q.R).flat().filter(Boolean).flat().map(a => a.m)).some(m => ROUND[0].includes(m)), f = m => abs && !ROUND[0].includes(m) ? m : turnWord(m, by); q.prefix = q.prefix.map(f); for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) a.m = f(a.m); return q; };
	// Boards that no check has, made of the same things
	function anyBoards(drill) {
		let seed = 5; const rnd = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) % n; };
		const signs = [...new Set(drill.cases.map(c => c.map.join('')).join(''))].filter(g => !/[#.PQ]/.test(g)), keys = [...new Set(drill.cases.map(c => c.keys || '').join(''))].filter(k => /[ULDRX]/.test(k)), out = [];
		for (let n = 0; n < 40; n++) {
			const rows = [0, 1, 2, 3].map(() => [0, 1, 2, 3, 4].map(() => { const x = rnd(20); return x < 11 ? '.' : x < 13 ? '#' : signs[rnd(signs.length)]; }));
			rows[rnd(4)][rnd(5)] = 'P';
			out.push({ name: '', map: ['#######'].concat(rows.map(r => '#' + r.join('') + '#'), '#######'), keys: [0, 1, 2].map(() => keys[rnd(keys.length)]).join(''), expect: 'win' });
		}
		return out;
	}
	function* guess(source, options, seen) {
		const o = options || {}, X = o.exercises || (typeof LiveExercises !== 'undefined' ? LiveExercises : null), it = X && X.find(source), drill = it && Object.assign({}, it, { cases: it.cases.concat(it.extra || []) });
		if (!drill || drill.cases.some(c => /[^ULDRXT ]/i.test(c.keys || ''))) return null;
		const lines = readLines(source), b = bench(drill, o), base = b.run(lines), most = o.most || MOST, total = drill.cases.length;
		if (!base || base.passed === total) return null;
		seen.all = { drill, lines, b, base, k: known(lines, drill, b.state) };
		const state = b.state, { w, name, start, asGiven, squash, begun } = seen.all.k, { things, props, given } = w;
		// lines that came with the exercise and were changed: how about putting them back?
		const far = (x, y) => { const p = low(x).split(/\s+/), q = low(y).split(/\s+/); let row = q.map((_, k) => k + 1); row.unshift(0); p.forEach((c, i) => { const next = [i + 1]; q.forEach((d, k) => next.push(Math.min(next[k] + 1, row[k + 1] + 1, row[k] + (c === d ? 0 : 1)))); row = next; }); return row[q.length]; };
		const back = [], lost = [];
		if (!TO_MEND.has(drill.id)) {
			const spaced = t => { let x = t.slice(1); if (t[0] === 'w') { const m = /^(all|some|no|any)(.+)$/.exec(x); if (!m) return null; for (const a of things) { const g = low(a); if (m[2] === g) return cap(m[1]) + ' ' + a; for (const c of things) if (m[2] === g + 'on' + low(c)) return cap(m[1]) + ' ' + a + ' on ' + c; } return null; } const r = readRule(x.replace(/([<>])(?=[a-z])/g, '$1 ')); if (!r) return null; for (const c of r.L.concat(r.R).flat()) if (c) for (const a of c) a.n = name(a.n); return writeRule(r); };
			const cap = x => x[0].toUpperCase() + x.slice(1), has = new Set(lines.map(l => (l.section === 'rules' ? 'r' : l.section === 'winconditions' ? 'w' : '-') + squash(l.code)));
			for (const t of start) { if (!t || has.has(t)) continue; const code = spaced(t), sec = t[0] === 'r' ? 'rules' : 'winconditions'; if (code) lost.push({ code, sec }); if (code) lines.forEach((l, i) => { if (l.section === sec && l.code && !given.has(i) && !l.broken && far(l.code, code) <= 3) back.push({ line: i, cost: 0.2 + (sec === 'rules' ? 0.6 : 0), what: { t: 'given' }, set: [[i, code]] }); }); }
			for (const t of asGiven) if (!lines.some(l => l.section === 'collisionlayers' && squash(l.code) === t)) lines.forEach((l, i) => { if (l.section === 'collisionlayers' && l.code && !given.has(i) && !l.broken) back.push({ line: i, cost: 0.6, what: { t: 'given' }, set: [[i, t.split(',').map(name).join(', ')]] }); });
		}
		const failing = base.pass.map((p, i) => p ? -1 : i).filter(i => i >= 0);
		// First of all: is a line that came with the exercise gone or changed, and does it help to have it back?
		if (lost.length) {
			const test = (z, e, l) => { const r = b.run(apply(lines, e)); return r && r.pass.every((p, k) => p || !base.pass[k]) && r.passed > base.passed ? Object.assign({ r, e, at: l }, z) : null; };
			const ways = lost.flatMap(z => {
				const head = lines.findIndex(l => l.head === z.sec), first = lines.findIndex(l => l.section === z.sec && l.code && !l.head), at = first >= 0 ? first : head; if (at < 0) return [];
				const e = { add: [first >= 0 ? first : head + 1, z.code, z.sec] }; z.add = e;
				return lines.map((l, i) => l.section === z.sec && l.code && !l.head && !given.has(i) && !l.broken && far(l.code, z.code) <= 3 ? test(z, { set: [[i, z.code]] }, i) : null).concat(test(z, e, at)).filter(Boolean);
			}).sort((x, y) => y.r.passed - x.r.passed || (x.e.add ? 1 : 0) - (y.e.add ? 1 : 0));
			let hit = ways[0];
			if (!hit && lost.length > 1 && lost.every(z => z.add)) { const l = lost.slice().sort((x, y) => y.add.add[0] - x.add.add[0]).reduce((l, z) => apply(l, z.add), lines), r = b.run(l), z = lost[0]; if (r && r.passed > base.passed && r.pass.every((p, k) => p || !base.pass[k])) hit = Object.assign({ r, e: z.add, at: Math.max(0, z.add.add[0] - (lines[z.add.add[0]] && lines[z.add.add[0]].code ? 0 : 1)), both: true }, z); }
			if (hit) {
				const { r, e, code, sec } = hit, was = sec === 'rules' ? 'rule' : 'win condition', all = r.passed === total && !hit.both, good = failing.find(i => r.pass[i]), c = drill.cases[failing[0]], own = lines[hit.at];
				const lead = e.add ? 'The exercise came with a ' + was + ' that is gone now: ' + code : 'The exercise came with a different ' + was + ' on line ' + (hit.at + 1) + ': ' + code;
				return { id: drill.id, kind: 'line', line: hit.at + 1, about: { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect }, say: { lead, steps: [], marks: [] },
					hints: [lead, hit.both ? 'Put it back, and the ' + (lost[1].sec === 'rules' ? 'rule ' : 'win condition ') + lost[1].code + ' too.' : 'It was right as it was. With it back ' + (e.add ? 'on a line of its own' : 'on that line') + ', the check "' + drill.cases[good].name + '" comes out right.'],
					before: own.text.trim(), after: !all ? null : e.add ? 'put "' + code + '" back on a line of its own, ' + (own.head ? 'under this one.' : 'above this one.') : code, afterKind: !all ? null : e.add ? 'advice' : 'line', all, why: 'given', sure: 1, begun, work: b.tried, back: true };
			}
			// It doesn't help by itself, as more is wrong. Say so all the same, unless the other rules do its work.
			const wild = bench({ cases: anyBoards(drill) }, o), was = wild.run(lines), z = lost.find(z => {
				if (!z.add) return false;
				const l = apply(lines, z.add), r = b.run(l), q = wild.run(l), mine = l => l.section === z.sec && !!l.code && !l.head, none = keep => lines.map((l, i) => mine(l) && i !== keep ? Object.assign({}, l, { code: '', text: '' }) : l);
				// on boards of all kinds where it does something by itself: does one of the student's lines do the same there?
				const p0 = wild.run(none(-1)), p1 = wild.run(apply(none(-1), z.add)), on = p0 && p1 ? p1.ends.map((h, k) => h !== p0.ends[k] ? k : -1).filter(k => k >= 0) : [];
				const each = lines.map((l, i) => mine(l) ? wild.run(none(i)) : null).filter(Boolean); b.tried += 4 + each.length;
				if (!on.length) return !!r && r.pass.every((p, k) => p || !base.pass[k]) && r.ends.some((h, k) => h !== base.ends[k]);
				if (on.filter(k => each.some(x => x.ends[k] === p1.ends[k])).length >= on.length / 2) return false;
				return !r || !q || !was || r.ends.some((h, k) => h !== base.ends[k]) || on.some(k => q.ends[k] !== was.ends[k]) || on.filter(k => was.ends[k] === p0.ends[k]).length >= on.length / 2;
			});
			if (z) seen.gone = 'The exercise came with a ' + (z.sec === 'rules' ? 'rule' : 'win condition') + ' that is gone now: ' + z.code + '. Put it back first.';
		}

		// which things no rule (or win condition) speaks of yet
		const spoken = new Set(), wins = new Set();
		for (const l of lines) if (l.section === 'rules' || l.section === 'winconditions') for (const x of l.code.split(/[\s|[\]]+/)) { const k = low(x); for (const y of [k].concat(props.get(k) || [])) (l.section === 'rules' ? spoken : wins).add(y); }
		const cast = i => { const c = drill.cases[i], s = new Set(); for (const row of c.map.concat(Array.isArray(c.expect) ? c.expect : [])) for (const g of row) for (const id of state.glyphDict[g] || state.glyphDict[low(g)] || []) if (id >= 0) s.add(low(state.idDict[id])); return s; };
		const unsaid = i => { const win = !Array.isArray(drill.cases[i].expect); return [...cast(i)].filter(x => !['background', 'wall', 'player'].includes(x) && !spoken.has(x) && !(win && wins.has(x)) && !(!win && ['target', 'goal', 'exit'].includes(x))); };

		let n = 0;
		const tryOut = (from, e) => { const l = apply(from, e), r = b.run(l); if (!r) return null; const gain = [], loss = []; r.pass.forEach((p, i) => { if (p && !base.pass[i]) gain.push(i); else if (!p && base.pass[i]) loss.push(i); }); return { e, l, r, gain, loss, all: r.passed === total, cost: e.cost, off: r.miss.reduce((a, x) => a + Math.min(x, 6), 0) }; };
		const first = back.concat(changes(lines, w)).sort((x, y) => x.cost - y.cost), one = [];
		let cap = Infinity;
		for (const e of first) {
			if (b.tried >= most * 0.7 || e.cost > cap) break;
			const t = tryOut(lines, e);
			if (b.tired()) yield;
			if (!t) continue;
			one.push(t);
			if (t.all && cap === Infinity) cap = e.cost + 0.9;
		}
		seen.one = one;
		// what each line is good for: the same game without it
		const without = new Map(), gone = i => { if (!without.has(i)) without.set(i, lines[i].section === 'rules' ? b.run(apply(lines, { set: [[i, null]] })) : null); return without.get(i); };
		const needed = i => { const g = i >= 0 && gone(i); return !!g && g.pass.some((p, k) => !p && base.pass[k]); };
		const mask = code => low(code).replace(/[a-z_]\w*/g, x => MODS.has(x) || x === 'late' || COMMANDS.test(x) ? x : '?').replace(/\s+/g, ' ').trim(), own = lines.map((l, i) => l.section === 'rules' && l.code && !l.head ? { i, code: squash(l.code), like: mask(l.code) } : null).filter(Boolean);
		for (const t of one) {
			if (!t.gain.length || t.loss.length || t.e.swap || lines[t.e.line].section !== 'rules' || t.e.what.t === 'drop' || t.e.what.t === 'given') continue;
			const code = t.e.set && t.e.set[0][1], i = t.e.line, was = own.find(x => x.i === i), g = gone(i);
			// a rule that now never does anything is no rule: the same as leaving it out
			if (g && !t.e.off && g.ends.every((h, k) => h === t.r.ends[k])) { t.e.idle = true; t.cost += 0.9; }
			if (!code || !was) continue;
			const others = own.filter(x => x.i !== i), like = mask(code);
			if (others.some(x => x.code === squash(code))) t.cost += 2;                    // it only says again what another rule says
			else if (like !== was.like && others.some(x => x.like === like)) t.cost -= 0.35;      // now it's built like another rule
			if (like !== was.like && others.some(x => x.like === was.like)) t.cost += 0.35;     // it was, and isn't any more
		}
		// what the board does with no rules at all: where that is no different, none of the rules does anything
		const bare = b.run(lines.map(l => l.section === 'rules' ? Object.assign({}, l, { code: '', text: '' }) : l)), idle = failing.filter(i => bare && bare.ends[i] === base.ends[i] && Array.isArray(drill.cases[i].expect));
		const offBase = base.miss.reduce((a, x) => a + Math.min(x, 6), 0);
		let found = one.filter(t => t.all).map(t => ({ line: t.e.line, e: t.e, cost: t.cost, t }));
		const fresh = [];
		const ends = failing.every(i => drill.cases[i].expect === 'no win');
		if (!found.some(f => f.cost < 2.2 && f.e.what.t !== 'way' && !(ends && !/^(win|given)/.test(f.e.what.t)))) {
			// one more rule?
			const rows = lines.map((l, i) => l.section === 'rules' ? i : -1).filter(i => i >= 0), end = lines.findIndex(l => l.head === 'winconditions' || l.head === 'levels'), top = rows.length ? (lines.findIndex(l => l.section === 'rules' && l.code) + 1 || end + 1) - 1 : end;
			for (const q of newRules(w)) {
				if (b.tried >= most * 0.85) break;
				for (const at of new Set([end, top])) { const t = tryOut(lines, { add: [at, q.code, 'rules'], cost: 2, line: -1 }); if (b.tired()) yield; if (t && t.gain.length && !t.loss.length) fresh.push(Object.assign(t, { names: q.names })); }
			}
			if (failing.some(i => !Array.isArray(drill.cases[i].expect))) for (const a of things) for (const code of ['No ' + a].concat(things.filter(x => x !== a).map(x => 'All ' + a + ' on ' + x))) { const at = lines.findIndex(l => l.head === 'levels'), t = tryOut(lines, { add: [at, code, 'winconditions'], cost: 2, line: -1 }); if (b.tired()) yield; if (t && t.gain.length && !t.loss.length) fresh.push(Object.assign(t, { names: [a], win: true })); }
			// two changes
			const starts = one.filter(t => t.gain.length && !t.loss.length || t.off < offBase && t.gain.length >= t.loss.length || !t.loss.length && t.off <= offBase && t.cost <= 1.2 && (idle.length === failing.filter(i => Array.isArray(drill.cases[i].expect)).length || t.r.ends.some((h, i) => h !== base.ends[i]))).sort((x, y) => (y.gain.length - y.loss.length) - (x.gain.length - x.loss.length) || x.off - y.off || x.cost - y.cost).slice(0, 14);
			let capTwo = Infinity;
			for (const s of starts) {
				const room = Math.max(40, Math.floor((most - b.tried) / 4)), stop = Math.min(most, b.tried + room), more = changes(s.l, w).sort((x, y) => (x.cost + (x.line === s.e.line ? 0 : 0.35)) - (y.cost + (y.line === s.e.line ? 0 : 0.35)));
				for (const e of more) {
					if (b.tried >= stop || s.cost + e.cost > capTwo) break;
					const t = tryOut(s.l, e);
					if (b.tired()) yield;
					if (t && t.all) { const cost = s.cost + e.cost + 0.8; capTwo = Math.min(capTwo, s.cost + e.cost + 0.5); const lead = e.line === s.e.line || s.gain.length ? s.e : s.cost <= e.cost ? s.e : e; found.push({ line: lead.line, e: lead, cost, t, two: true, other: lead === s.e ? e : s.e }); }
				}
				if (b.tried >= most) break;
			}
		}
		// one rule for each direction, and a direction left out?
		const sided = [], single = lines.map((l, i) => l.section === 'rules' && l.code && !l.broken ? [i, readRule(l.code)] : null).filter(x => x && x[1]), norm = r => low(writeRule(r)).replace(/\s+/g, ' ');
		const there = new Set(); for (const [, r] of single) { const d = r.prefix.find(p => p === 'horizontal' || p === 'vertical'); for (const x of d === 'horizontal' ? ['left', 'right'] : d === 'vertical' ? ['up', 'down'] : [null]) there.add(norm(x ? Object.assign(copy(r), { prefix: r.prefix.map(p => p === d ? x : p) }) : r)); }
		const done = new Set();
		for (const [i, r] of single) {
			if (given.has(i)) continue;
			const half = r.prefix.find(p => p === 'horizontal' || p === 'vertical'), r1 = half ? Object.assign(copy(r), { prefix: r.prefix.map(p => p === half ? half === 'horizontal' ? 'left' : 'up' : p) }) : r, round = [0, 1, 2, 3].map(k => turnRule(r1, k)), names = round.map(norm);
			if (new Set(names).size < 4 || done.has(names.slice().sort()[0])) continue;
			done.add(names.slice().sort()[0]);
			const with_ = single.filter(([, y]) => { const d = y.prefix.find(p => p === 'horizontal' || p === 'vertical'); return (d === 'horizontal' ? ['left', 'right'] : d === 'vertical' ? ['up', 'down'] : [null]).some(x => names.includes(norm(x ? Object.assign(copy(y), { prefix: y.prefix.map(p => p === d ? x : p) }) : y))); });
			if (with_.length < 2) continue;
			const at = with_[with_.length - 1][0] + 1;
			round.forEach((q, k) => { if (there.has(names[k])) return; const t = tryOut(lines, { add: [at, writeRule(q), 'rules'], cost: 1, line: -1 }); if (t && t.gain.length && !t.loss.length) sided.push(Object.assign(t, { rules: with_.map(x => x[0] + 1), way: q.prefix.concat(q.L.concat(q.R).flat().filter(Boolean).flat().map(a => a.m)).find(m => ROUND[0].includes(m)) || '' })); });
		}
		sided.sort((x, y) => y.gain.length - x.gain.length);
		// (not when a rule for that direction is there but has a slip in it)
		const absent = sided[0] && !found.some(f => !f.two && !f.e.idle && f.e.what.t !== 'drop' && !sided[0].rules.includes(f.line + 1) && f.line >= 0) && (sided[0].all && !found.some(f => f.e.what.t === 'given') || !found.some(f => !f.two)) ? sided[0] : null;
		seen.found = found;
		// ---- choosing ----
		const weigh = c => Math.exp(-1.6 * c), score = new Map(), put = (key, x, v, kind) => {
			let q = score.get(key); if (!q) score.set(key, q = { sum: 0, best: null, v: 0, kinds: new Map() });
			// many versions of one idea ("the crate goes up", "the crate goes left") count once
			const k = kind || JSON.stringify(x && x.e && !x.two ? [x.e.what.t, x.e.what.side, x.e.what.name, x.e.what.pi, x.e.what.ci] : x && x.two ? 'two' : 0), had = q.kinds.get(k) || 0;
			if (v > had) { q.sum += v - had; q.kinds.set(k, v); }
			if (v > q.v) { q.v = v; q.best = x; }
		}, isMap = i => Array.isArray(drill.cases[i].expect), maps = failing.some(isMap), part = g => Math.pow(g.length / failing.length, 1.5) * (maps && !g.some(isMap) ? 0.2 : 1);
		// lines that make no difference to any check: which way they work can't be what's wrong
		const dead = new Set();
		for (const i of new Set(found.filter(f => f.e.what.t === 'way').map(f => f.line))) { const v = b.run(apply(lines, { set: [[i, null]] })); if (v && v.ends.every((h, k) => h === base.ends[k])) dead.add(i); }
		for (const f of found) put(f.line, f, weigh(f.cost) * (f.e.what.t === 'way' && dead.has(f.line) ? 0.05 : 1) * (!maps && !/^(win|given)/.test(f.e.what.t) && lines[f.line].section !== 'winconditions' && failing.every(i => drill.cases[i].expect === 'no win') ? 0.1 : 1) * (f.two ? f.other.line === f.line ? 4 : 1.5 : 2) * (f.t.r && f.t.gain.some(i => unsaid(i).length) ? needed(f.line) ? 0.12 : f.two ? 1 : f.e.what.t === 'name' ? 1.3 : 0.5 : !f.two && f.e.what.t === 'name' && needed(f.line) ? 0.4 : 1));
		for (const t of one) if (!t.all && t.gain.length && !t.loss.length) {
			const odd = t.gain.some(i => unsaid(i).length);
			put(t.e.line, { line: t.e.line, e: t.e, cost: t.cost, t, part: true }, weigh(t.cost + 0.3) * (t.cost <= 1 ? 2 : 1) * part(t.gain) * (odd ? 0.15 : 1));
		}
		const shape = s => s.map(p => p.map(c => c === null ? '...' : c.map(a => a.m + ' ' + low(a.n)).sort().join()).join('|')).sort().join('][');
		const all2 = lines.map((l, i) => l.section === 'rules' && l.code && !l.broken ? [i, readRule(l.code)] : null).filter(x => x && x[1]);
		if (!found.some(f => !f.two)) for (const [j, y] of all2) for (const [i, x] of all2) if (i < j && shape(x.L) !== shape(x.R) && shape(x.L) === shape(y.R) && shape(x.R) === shape(y.L)) put(j, { line: j, e: { line: j, cost: 0, what: { t: 'undo', rule: y, other: i } }, t: { gain: [failing[0]], all: false } }, 1.5);
		// a rule that makes something no other rule speaks of, and that the exercise doesn't know
		const drawn = new Set(); for (const k in state.glyphDict) if (k.length === 1) for (const id of state.glyphDict[k]) if (id >= 0) drawn.add(low(state.idDict[id]));
		const wanted = new Set(); for (const [, x] of all2) for (const c of x.L.flat()) if (c) for (const a of c) { wanted.add(low(a.n)); for (const y of props.get(low(a.n)) || []) wanted.add(y); }
		if (!found.some(f => !f.two)) for (const [j, x] of all2) for (const a of x.R.flat().filter(Boolean).flat()) if (state.objects[low(a.n)] && !drawn.has(low(a.n)) && !wanted.has(low(a.n))) put(j, { line: j, e: { line: j, cost: 0, what: { t: 'left', rule: x, name: a.n } }, t: { gain: [failing[0]], all: false } }, 0.4);
		const silent = failing.filter(i => unsaid(i).length);
		if (ends || !found.some(f => !f.two && f.cost < 2.2 && !(f.e.what.t === 'way' && dead.has(f.line)))) {
			for (const t of fresh) put('new', t, weigh(t.cost - 0.4 + (t.names.some(x => !(t.win ? wins : spoken).has(low(x))) ? 0 : 0.9)) * (t.all ? 3 : 1.5) * part(t.gain), t.names.join());
			if (idle.length) put('new', null, 0.03 * idle.length / failing.length, 'idle');
			if (![...props.get('player') || [], 'player', low(w.player)].some(x => spoken.has(x)) && idle.length) put('new', null, 0.4, 'player');
			if (silent.length) put('new', null, 0.25 * silent.length / failing.length, 'silent');
			if (!lines.some(l => l.section === 'rules' && l.code && !given.has(lines.indexOf(l)))) put('new', null, 1, 'none');
		}
		// the one that mends the most counts for more
		const mostGain = Math.max(0, ...one.filter(t => !t.loss.length).map(t => t.gain.length));
		if (mostGain > 1 && !found.length) for (const t of one) if (t.gain.length === mostGain && !t.loss.length) put(t.e.line, { line: t.e.line, e: t.e, cost: t.cost, t, part: true }, weigh(t.cost + 0.3) * 1.5 * part(t.gain) * (t.gain.some(i => unsaid(i).length) ? 0.15 : 1), 'most');
		let all = 0, best = null, key = null;
		for (const [k, q] of score) { all += q.sum; if (!best || q.sum > best.sum) { best = q; key = k; } }
		if (o.debug) o.debug({ base, one, found, fresh, score, silent, w });
		if (!best && !absent) return null;
		if (absent) {
			const c = drill.cases[absent.gain.find(i => Array.isArray(drill.cases[i].expect)) || absent.gain[0]], ls = list(absent.rules.map(String));
			return { id: drill.id, kind: 'missing', why: 'direction', line: null, about: { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect }, before: null, after: null, afterKind: null, all: false, sure: absent.all ? 1 : 0.6, begun, work: b.tried,
				hints: ['The rules on lines ' + ls + ' are the same rule for different directions. ' + (absent.way ? 'There is none for "' + absent.way + '" yet.' : 'One direction is still missing.'), 'Write that rule once more for the missing direction. Every direction word or sign in it has to turn with it. The check that shows it: ' + c.name + '.'] };
		}
		const sure = best.sum / all * Math.min(1, best.sum / 0.03), out = { id: drill.id, kind: '', line: null, about: null, hints: [], before: null, after: null, afterKind: null, all: false, sure: Math.round(sure * 100) / 100, begun, work: b.tried };
		if (sure < (o.least === undefined ? 0.45 : o.least)) return null;
		const tell = i => { const c = drill.cases[i]; return { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect }; };
		if (key === 'new') {
			const gains = fresh.filter(t => !t.names.every(x => spoken.has(low(x)))).concat(fresh).sort((x, y) => y.gain.length - x.gain.length)[0];
			const pick = l => l.find(isMap) === undefined ? l[0] : l.find(isMap), i = silent.length ? pick(silent) : gains && (gains.gain.some(isMap) || !idle.length) ? pick(gains.gain) : idle.length ? idle[0] : failing[0], c = drill.cases[i], win = !Array.isArray(c.expect), u = unsaid(i).map(name);
			const some = lines.some(l => l.section === 'winconditions' && l.code), noWins = c.expect === 'no win' || win && (!some || !!gains && !!gains.win);
			out.kind = 'missing'; out.about = tell(i);
			// or is there a rule for it that never gets to do anything?
			if (!u.length && !win && idle.includes(i)) {
				const need = [...cast(i)].filter(x => !['background', 'wall', 'player', 'target', 'goal', 'exit'].includes(x)), of = x => { const s = new Set(); for (const c of x.L.concat(x.R).flat()) if (c) for (const a of c) { s.add(low(a.n)); for (const y of props.get(low(a.n)) || []) s.add(y); } return s; };
				// it waits for something to move, or to be there, and no other rule does that: then that rule is the missing one
				const waits = ([j, x]) => x.L.flat().some(c => c && c.some(a => {
					const all = [low(a.n)].concat(props.get(low(a.n)) || []), by = f => all2.some(([m, y]) => m !== j && y.R.flat().some(d => d && d.some(z => f(z) && [low(z.n)].concat(props.get(low(z.n)) || []).some(q => all.includes(q)))));
					return a.m !== 'no' && !all.includes('player') && !all.includes(low(w.player)) && (GOES.has(a.m) && !by(z => GOES.has(z.m)) || !all.some(q => drawn.has(q)) && !by(() => true));
				}));
				const dead = all2.filter(([j, x]) => { if (given.has(j) || waits([j, x]) || x.prefix.some(p => WAYS.includes(p)) || !need.every(y => of(x).has(y))) return false; const v = b.run(apply(lines, { set: [[j, null]] })); return v && v.ends.every((h, m) => h === base.ends[m]); });
				if (dead.length === 1) {
					const at = dead[0][0];
					return Object.assign(out, { kind: 'line', line: at + 1, before: lines[at].text.trim(), hints: ['Look at line ' + (at + 1) + ': in all the checks, this rule never changes anything.', 'Compare its left side with the board of the check, square by square: is everything there, in the right place, and moving that way? Then see whether the right side is any different.'], work: b.tried });
				}
			}
			// Without any rules this check would pass, so it isn't that something doesn't happen yet: a rule does too much.
			const spoilt = !win && !!bare && bare.pass[i];
			if (spoilt) { out.why = 'spoilt'; out.hints = ['', 'Which rule does something here? Its left side has to ask for more, or another rule has to stop it in this place.']; return out; }
			out.hints = ['', noWins ? 'Under WINCONDITIONS, write down what has to be true to win. Each line is one thing, and all of them have to be true at the same moment.' : (u.length ? 'No rule says anything about ' + list(u.map(the)) + '. ' : '') + MORE];
			return out;
		}
		const x = best.best, e = x.e, at = e.line, said = words(e, at + 1), code = l => l.text.trim();
		seen.odds = { change: e.what.t, two: !!x.two, gain: x.t.gain, rivals: found.filter(f => !f.two && f !== x && f.cost <= x.cost + 0.3 && (f.line !== at || family(f.e) !== family(e))).length };
		out.kind = 'line'; out.line = at + 1; out.hints = said; out.all = x.t.all; out.about = tell(x.t.gain[0]); out.why = e.what.t;
		out.before = code(lines[at]);
		const where = lead => { out.why = 'where'; out.hints = [lead + ': something here doesn\'t fit yet.', 'Play that check one key at a time. After each key, ask of this line: should it do something now, and does it?']; return out; };
		// which way things go is only a question when the other way was tried by itself and helps
		if (/> means/.test(said[1])) {
			const v = x.two ? b.run(apply(lines, e)) : null, fine = (v ? v.pass.map((p, i) => i).filter(i => v.pass[i] && !base.pass[i]) : x.two ? [] : x.t.gain).includes(failing[0]) && (v ? v.pass.every((p, i) => p || !base.pass[i]) : !x.t.loss.length);
			if (!fine) { where('Look at line ' + (at + 1)); if (!x.two) return out; said.splice(0, 2, ...out.hints); out.hints = said; out.why = e.what.t; }
		}
		// only when that change by itself puts everything right
		if (e.what.t === 'cell+' && (x.two || !x.t.all)) said[1] = '';
		if (e.what.t === 'undo' || e.what.t === 'left') return out;
		if (x.two && x.other.line !== at && !said[1]) said[1] = 'There is something on line ' + (x.other.line + 1) + ' to look at too.';
		// Different ideas that do equally well: say why only when that is true whichever of them is right. Else only where.
		const rivals = found.filter(f => !f.two && f.line === at && f.cost <= x.cost + 0.3 && family(f.e) !== family(e)), about = out.about;
		const unclear = !x.two && x.t.all && e.what.t !== 'given' && (rivals.length > 0 || e.idle);
		if (unclear && !plain(e) || !x.two && x.t.all && looser(e) && !plain(e)) return where('Look at line ' + (at + 1));
		if (e.swap && !x.two) {
			const i = e.swap[0], j = e.swap[1], c = x.t.gain[0], both = 'Look at lines ' + (i + 1) + ' and ' + (j + 1);
			// Another order can pass every check and be wrong. Does it play like the other changes that pass, on all kinds of boards?
			if (x.t.all) {
				const others = found.filter(f => !f.two && f !== x && !f.e.add && !f.e.idle && !/^(layer|given)/.test(f.e.what.t)).sort((p, q) => p.cost - q.cost).slice(0, 5);
				if (others.length) {
					const more = bench({ cases: anyBoards(drill) }, o), mine = more.run(x.t.l);
					b.tried += 1 + others.length;
					if (mine && others.some(f => { const r = more.run(f.t.l); return r && r.ends.some((h, k) => h !== mine.ends[k]); })) return where(both);
				}
			}
			// what the order really does in this check
			const blank = (l, k) => apply(l, { set: [[k, null]] }), end = l => { const r = b.run(l); return r && r.ends[c]; }, acts = (l, k) => { const p = end(l), q = end(blank(l, k)); return p !== null && q !== null && p !== q; };
			const up = acts(lines, i), low_ = acts(lines, j), up2 = acts(x.t.l, j), low2 = acts(x.t.l, i), rule = k => 'the rule on line ' + (k + 1);
			out.hints = [both + ': think about the order of these two rules.', 'Rules run from top to bottom. ' + (!low_ && low2 ? 'In the check "' + about.name + '", ' + rule(j) + ' makes no difference where it stands now. Above the other one it would.' : !up && up2 ? 'In the check "' + about.name + '", ' + rule(i) + ' makes no difference where it stands now. Below the other one it would.' : 'With these two the other way round, the check "' + about.name + '" comes out differently.')];
		}
		const COVERS = { '': WAYS, horizontal: ['left', 'right'], vertical: ['up', 'down'] };
		if (x.t.all && e.what.t === 'way' && !e.off && !e.idle && (COVERS[e.what.to] || []).includes(e.what.from) && needed(at)) {
			out.why = 'wider';
			out.hints = ['Look at line ' + (at + 1) + ': this rule only works ' + RULE_WAYS[e.what.from] + '. Which rule takes care of the other directions?', 'The word "' + e.what.from + '" at the start only lets this rule work ' + RULE_WAYS[e.what.from] + '. ' + (e.what.to ? 'Another word there can let in more directions' : 'Take it out, and the rule is tried in all four directions') + '. If the other directions need something else, write a rule of their own for them.'];
		}
		if (!out.all || unclear) return out;
		const now = x.t.l, turned = x.two ? [x.other, e] : [e], moved = turned.some(k => k.swap || k.add);
		if (!moved) {
			const other = lines.map((l, i) => i !== at && code(l) !== code(now[i]) ? i : -1).filter(i => i >= 0), to = i => code(now[i]) ? '"' + code(now[i]) + '"' : '';
			out.afterKind = other.length || !code(now[at]) ? 'advice' : 'line';
			out.after = out.afterKind === 'line' ? code(now[at]) : [at].concat(other).map((i, n) => to(i) ? 'make ' + (n ? 'line ' + (i + 1) : 'this line') + ' ' + to(i) : 'take ' + (n ? 'line ' + (i + 1) : 'this line') + ' out').join(', and ') + '.';
		} else if (!x.two) {
			out.afterKind = 'advice';
			out.after = e.swap ? 'put this rule and the one on line ' + (e.what.other + 1) + ' the other way round.' : 'make this line "' + code(now[e.add[0] <= at ? at + 1 : at]) + '", and put "' + e.add[1] + '" on a line of its own.';
		} else out.all = false;      // too much to say in one line
		return out;
	}
	// What to say, always about the first check that fails: that is the one the panel shows.
	// A line is only blamed when changing it clearly does better than anything else. Otherwise: what the rules really do there.
	function* steps(source, options) {
		const seen = {}, r = yield* judge(source, options, seen);
		// what was worked out for the student's own lines may only be so because that one is gone
		const gone = r && seen.gone && !/^(given|twice|picture)$/.test(r.why); if (gone) r.hints = [r.hints[0], seen.gone];
		// Background on its own in a square on the left side: meant as an empty square, and it isn't. Not when the lead has a point of its own
		if (r && r.line && (r.why === 'where' || gone && /^(floor|crowd)$/.test(r.why)) && !(r.all && r.after)) {
			const l = seen.all.lines[r.line - 1], x = readRule(l.code), y = seen.all.k.w.wall || seen.all.k.w.player;
			if (l.section === 'rules' && x && x.L.flat().some(c => c && c.length === 1 && c[0].m !== 'no' && low(c[0].n) === 'background')) r.hints[1] = 'Background is in every square, also under a ' + y + ', so it doesn\'t ask for an empty one. For that, write "no" and what mustn\'t be there, like [ no ' + y + ' ].';
		}
		// the lead asks about a sign, and what comes first is something else
		if (gone && /check which way/.test(r.say.lead) && r.hints[1] === seen.gone) { const lead = 'A ' + seen.gone.match(/rule|win condition/)[0] + ' that came with the exercise is gone now.'; r.hints[0] = r.hints[0].replace(r.say.lead, lead); r.say = { lead, steps: [], marks: [] }; }
		return r;
	}
	function* judge(source, options, seen) {
		const r = yield* guess(source, options, seen), s = seen.all;
		if (!s) return null;
		if (r && r.back) { delete r.back; return r; }
		const { drill, lines, b, base, k } = s, at = base.pass.findIndex(p => !p), c = drill.cases[at], about = { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect };
		yield;
		let t = null; const retold = function* () {
			for (;;) {
				b.rest = 8;
				try { t = recount(at, c, b, lines, k.w, k.w.given, k.name, seen.fix); break; } catch (e) { if (e !== REST) { if (options && options.debug) throw e; t = null; break; } } finally { b.rest = Infinity; b.load = 0; }
				yield;
			}
			yield;
		};
		seen.fix = new Map();
		// a line that breaks something when it is changed: does it work when its partners (the same rule for other directions or things) are changed too?
		const names = r => r.L.concat(r.R).flat().filter(Boolean).flat(), like = (r, z) => {          // which things of r are others in z, when all else is the same
			const x = names(r), y = names(z), m = new Map(), bare = q => { const c = copy(q); names(c).forEach(a => { a.n = ''; }); return low(writeRule(c)); };
			if (x.length !== y.length || bare(r) !== bare(z)) return null;
			for (const [i, a] of x.entries()) { const p = low(a.n), q = low(y[i].n); if (m.has(p) && low(m.get(p)) !== q) return null; m.set(p, y[i].n); }
			return new Set([...m.values()].map(low)).size === m.size && [...m].every(([p, q]) => p === low(q) || !m.has(low(q)) || low(m.get(low(q))) === p) ? m : null;
		};
		const mates = e => {
			const l = e.line, was = lines[l].section === 'rules' && e.set && e.set.length === 1 && e.set[0][0] === l && e.set[0][1] && readRule(lines[l].code), now = was && readRule(e.set[0][1]), set = []; if (!now) return null;
			lines.forEach((y, j) => {
				const z = j !== l && y.section === 'rules' && y.code && !y.broken && !k.w.given.has(j) && readRule(y.code);
				for (let n = 0; z && n < 4; n++) { const m = like(turnRule(was, n), z); if (m) { const q = turnRule(now, n); names(q).forEach(a => { a.n = m.get(low(a.n)) || a.n; }); set.push([j, writeRule(q)]); break; } }
			});
			const v = set.length ? b.run(apply(lines, { set: e.set.concat(set) })) : null;
			return v && v.pass[at] && v.pass.every((p, i) => p || !base.pass[i]) ? { cost: e.cost, loss: 0, pair: true, what: e.what, line: l, mates: [l].concat(set.map(x => x[0])).sort((x, y) => x - y) } : null;
		};
		for (const x of seen.one || []) if (x.gain.includes(at)) { const l = x.e.line, had = seen.fix.get(l); if (!had || x.loss.length < had.loss || x.loss.length === had.loss && x.cost < had.cost) seen.fix.set(l, { cost: x.cost, loss: x.loss.length, e: x.e }); }
		for (const [l, v] of seen.fix) if (v.loss && v.e) { const m = mates(v.e); if (m) seen.fix.set(l, m); if (b.tired()) yield; }
		for (const x of seen.found || []) if (x.two && x.other) for (const l of [x.e.line, x.other.line]) if (!seen.fix.has(l)) seen.fix.set(l, { cost: x.cost, loss: 0, pair: true });
		yield* retold();
		// it would like to talk about these lines: is there a change to them that makes the check pass?
		for (let round = 0; t && t.ask.length && round < 3; round++) {
			for (const l of t.ask) {
				const stop = b.tried + 45; let hit = null, n = 0;
				for (const e of changes(lines, k.w, l).filter(e => e.line === l).sort((x, y) => x.cost - y.cost)) {
					if (b.tried > stop) break;
					const v = b.run(apply(lines, e)); if (b.tired()) yield;
					if (v && v.pass[at]) { const loss = v.pass.filter((p, x) => !p && base.pass[x]).length; if (loss && (!hit || !hit.mates)) hit = mates(e) || hit; if (!hit || loss < hit.loss || !loss && hit.mates) hit = { cost: e.cost, loss }; if (!loss) break; }
				}
				seen.fix.set(l, hit);
			}
			yield* retold();
		}
		// what is known for sure beats a guess of another kind
		const KIN = { twice: /^$/, picture: /^$/, late: /^late/, swap: /^(order|swap|plus)/, again: /^cmd/, crowd: /^(atom\+|group)/, floor: /^(atom\+|group)/, erased: /^(atom|name|move|place|group|flip)/, stuck: /^(name|group|cell)/, halted: /^(move|name|atom|group|way)/, later: /^(order|swap|name|drop)/, taken: /^(move|atom|order|swap|drop)/, behind: /^(late|move|atom|place|name)/, loop: /./ };
		const odds = seen.odds, clash = !!t && !!t.fact && !!odds && !KIN[t.fact].test(odds.change) || !!t && !!odds && odds.change === 'atom+' && /have to be there|has to be there/.test(r ? r.hints[1] : ''), acts = l => !!t && t.acts.includes(l - 1);
		// the first hint in parts, for the kinds that aren't a trace
		const dress = r => {
			const cut = r.why === 'direction' ? r.hints[0].match(/[^.]+\./g).map(x => x.trim()) : [r.hints[0]], p = t && t.point && t.point(cut[cut.length - 1]);
			r.say = { lead: p ? p.lead : cut[cut.length - 1], steps: cut.slice(0, -1), marks: p ? p.marks : [] };
			if (r.why !== 'direction') r.hints[0] = r.say.lead;
			if (r.kind === 'missing' && r.why !== 'direction') missing(r);
			// what it does there says more than that it works where it shouldn't
			if (r.why === 'atom+' && /works in places/.test(r.hints[0]) && t && t.say && t.say.lead.startsWith('Line ' + r.line + ' ') && !/comes closest/.test(t.say.lead)) { r.say = { lead: t.say.lead, steps: [], marks: t.say.marks }; r.hints[0] = t.say.lead; }
			r.hints = r.hints.filter(Boolean);
			return r;
		};
		// The panel has the name of the check right above, so say what is missing instead.
		const missing = r => {
			const m = /^No rule says anything about ([^.]+)\. /.exec(r.hints[1] || ''), wins = lines.some(l => l.section === 'winconditions' && l.code), u = m ? m[1].split(/, | and /).map(x => x.replace(/^the /, '')) : [];
			if (!Array.isArray(c.expect) && /WINCONDITIONS/.test(r.hints[1] || '')) r.say = { lead: wins ? 'Your win conditions don\'t ask for enough yet.' : 'There are no win conditions yet.', steps: [], marks: [] };
			else if (t && t.meets) { r.say = t.say; r.hints[1] = (r.hints[1] || '').replace(t.say.lead + ' ', ''); }
			else if (u.length && u.length < 3 && t && t.news) { r.say = Object.assign(t.news(u), { steps: [] }); r.hints[1] = r.hints[1].replace(m[0], ''); }
			else if (t && (t.stays || !t.news)) r.say = t.say;
			else if (t) r.say = Object.assign(t.news([]), { steps: t.say.steps });
			else r.say = { lead: 'A rule is still missing for this.', steps: [], marks: [] };
			r.hints[0] = 'In the check "' + c.name + '": ' + [r.say.lead].concat(r.say.steps).join(' ');
		};
		const firm = !!t && (t.fact === 'twice' || t.fact === 'picture');
		if (firm && t.line) {
			const i = t.line - 1, runs = t.ways.map(x => { b.tried++; return [x, b.run(apply(lines, { set: [[i, x]] }))]; }).filter(x => x[1]), good = runs.find(([, v]) => v.passed === drill.cases.length), some = runs.find(([, v]) => v.pass[at] && v.pass.every((p, n) => p || !base.pass[n]));
			if (good) return { id: drill.id, kind: 'line', line: t.line, about, say: t.say, hints: [t.first, t.second], before: lines[i].text.trim(), after: good[0], afterKind: 'line', all: true, why: t.fact, sure: 1, begun: k.begun, work: b.tried };
			if (some) t.second += ' Line ' + t.line + ' could be: ' + some[0];
		}
		if (r && !firm) {
			let keep;
			if (r.kind === 'missing') keep = r.why === 'direction' ? r.sure === 1 : !t || t.none || r.why !== 'spoilt' && !t.acts.length && r.about.name === c.name && !t.fact && !t.near;
			else if (r.why === 'undo') { const m = /line (\d+)/.exec(r.hints[0].split(':')[1]); keep = !t || acts(r.line) && acts(+m[1]); }
			else if (r.why === 'left') keep = !t || acts(r.line);
			else if (r.why === 'where') keep = !t;
			else if (!r.all || !odds || odds.two) keep = !t || !!odds && !odds.two && odds.gain.includes(at) && r.sure >= 0.8 && !odds.rivals && !clash;
			else keep = !t || r.why === 'given' || r.sure >= 0.6 && !odds.rivals && !clash;
			if (keep) { if (r.kind === 'missing' && r.about.name !== c.name && r.why !== 'direction') { r.hints[0] = r.hints[0].replace(r.about.name, c.name); if (t && t.none && t.second) r.hints = [r.hints[0], t.second]; } r.about = about; r.work = b.tried; return dress(r); }
		}
		// the rules do a part of it, and the rest isn't there yet
		if (t && r && r.kind === 'missing' && r.why !== 'spoilt' && r.sure >= 0.5 && (t.loose || t.fact === 'stuck' && !t.word)) {
			Object.assign(r, { about, work: b.tried, hints: [r.hints[0], (t.loose ? '' : (t.bare || t.second) + ' ') + (/^No rule says anything/.test(r.hints[1] || '') && t.loose ? r.hints[1] : MORE)] });
			return dress(r);
		}
		const none = 'This check doesn\'t come out right yet: ' + c.name + '.';
		return { id: drill.id, kind: 'trace', line: t ? t.line : null, about, say: t ? t.say : { lead: 'This check doesn\'t come out right yet.', steps: [], marks: [] }, hints: t ? [t.first, t.second].filter(Boolean) : [none], before: null, after: null, afterKind: null, all: false, why: t && t.fact || 'trace', sure: r ? r.sure : 0, begun: k.begun, work: b.tried };
	}
	function look(source, options) { const s = steps(source, options); let r; do r = s.next(); while (!r.done); return r.value; }
	return { look, steps, bench, changes, apply, known, recount, readLines, readRule, writeRule };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveCoach;
