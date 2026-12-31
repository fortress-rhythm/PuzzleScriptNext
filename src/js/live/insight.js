// Hints for a level that can be won, and warnings about ways of winning it that
// its maker may not have meant. See README.md in this folder.
'use strict';
var LiveInsight = (function () {
	const solver = () => (typeof LiveSolver !== 'undefined' ? LiveSolver : require('./solver.js'));
	const engine = () => (typeof FastEngine !== 'undefined' ? FastEngine : require('./fast_engine.js'));
	const has = (a, i) => (a[i >> 5] >>> (i & 31)) & 1;
	const NAMES = { '-1': 'wait', 0: 'up', 1: 'left', 2: 'down', 3: 'right', 4: 'action' };

	// As written in the game, capitals and all.
	const typed = (state, id) => typeof id === 'string' ? (state.original_case_names || {})[id] || id : (state.original_case_names || {})[state.idDict[id]] || state.idDict[id];
	function names(state) {
		return id => '"' + typed(state, id).replace(/_/g, ' ') + '"';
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
	// The question asked of every level is: what does it have that it can be won without?
	// A thing is taken off the level (or a rule out of the game), an answer is looked for,
	// and what is found is played on the real level. Only what wins there counts.

	const meets = (a, b) => a.some((v, i) => v & b[i]);
	const only = (S, o) => { const m = new Int32Array(S); m[o >> 5] |= 1 << (o & 31); return m; };
	const spots = (objects, S, mask) => { const out = []; for (let i = 0; i < objects.length; i += S) for (let k = 0; k < S; k++) if (objects[i + k] & mask[k]) { out.push(i / S); break; } return out; };
	const without = (level, S, mask, cells) => { const a = new Int32Array(level.objects); for (const c of cells) for (let k = 0; k < S; k++) a[c * S + k] &= ~mask[k]; return { width: level.width, height: level.height, objects: a }; };
	// Do two runs show the same boards, apart from the things in the mask?
	const same = (a, b, S, mask) => a.length === b.length && a.every((x, t) => { for (let i = 0; i < x.length; i++) if ((x[i] ^ b[t][i]) & ~mask[i % S]) return false; return true; });

	// What a thing is for, as far as the rules say:
	//   'tool'   it does something to something else (a key, a switch, a portal, a crate that fills holes)
	//   'moves'  it can be pushed or carried about, and that is all
	//   ''       it is in the way, dangerous, a bonus, decoration, or a wall: never worth a warning
	function purpose(g, info, o, objects, most, state, lines) {
		const me = only(g.S, o), mover = has(info.movers, o);
		// A group speaks for a thing that moves. For one that stays put it does so only when
		// all in it are of that sort (red key or blue key), not for "wall or gate or exit".
		const kin = a => has(a, o) && (mover || (!g.layerMask.some(l => meets(l, g.player) && meets(l, a)) && !meets(a, info.movers) && spots(objects, g.S, a).length <= most));
		// The compiler writes a rule out once for each member of a group, so look at what was typed.
		const named = r => {
			if (mover) return true;
			let told = false;
			for (const w of (lines[r.line - 1] || '').toLowerCase().split(/[\s\[\]|]+/)) {
				const n = (state.synonymsDict || {})[w] || w;
				if (n === state.idDict[o] || ((state.aggregatesDict || {})[n] || []).includes(state.idDict[o])) return true;
				const all = (state.propertiesDict || {})[n];
				if (!all || !all.includes(state.idDict[o])) continue;
				told = true;
				const m = new Int32Array(g.S);
				all.forEach(x => { const i = state.idDict.indexOf(x); if (i >= 0) m[i >> 5] |= 1 << (i & 31); });
				if (kin(m)) return true;
			}
			return !told;
		};
		const others = new Int32Array(g.S);
		for (let k = 0; k < g.S; k++) others[k] = (info.movers[k] | g.player[k]) & ~me[k];
		let tool = false;
		for (const r of info.used) {
			// Which cells ask for it by name, and does something that moves take part too?
			const mine = r.cells.filter(c => has(c.present, o) || c.any.some(kin));
			if (!mine.length || !named(r)) continue;
			// Next to it or on top of it: a gate that a lever opens from afar is not what is used.
			const partner = mover || r.cells.some(c => mine.some(m => m.row === c.row) && (meets(c.present, others) || c.any.some(a => !has(a, o) && meets(a, others))));
			if (!partner) continue;
			let acts = false, stops = r.commands.some(c => c === 'cancel' || c === 'restart' || c === 'undo');
			for (const c of r.cells) {
				const w = c.writes;
				if (!w) continue;
				const player = meets(c.present, g.player) || c.any.some(a => meets(a, g.player));
				for (const [l, m] of c.needs) if (w.layers.includes(l) && !w.moves.some(x => x[0] === l)) { if (!has(g.layerMask[l], o)) stops = true; }
				for (const [l, m] of w.moves) if (!c.needs.some(n => n[0] === l && n[1] === m) && !has(and(w.before, g.layerMask[l]), o)) acts = true;
				// Turning into something else on the spot (a gate that opens) is no use of it.
				const turns = !mover && has(w.gone, o) && !player && !meets(c.present, others);
				const own = !mover && has(w.gone, o) ? g.layerMask[g.layerOf[o]] : new Int32Array(g.S);
				for (let k = 0; k < g.S; k++) {
					if (!turns && w.made[k] & info.possible[k] & ~me[k] & ~own[k]) acts = true;
					// Only what the rule asks for: writing on a layer clears whatever may be there.
					if (!player && w.gone[k] & c.present[k] & ~me[k]) acts = true;
					if (!player && c.any.some(a => !has(a, o) && a[k] & w.gone[k])) acts = true;
				}
			}
			if (stops && !mover) return '';
			if (acts) tool = true;
		}
		return tool ? 'tool' : mover ? 'moves' : '';
	}
	const and = (a, b) => a.map((v, i) => v & b[i]);

	// ---- what the maker wrote about a level
	// It needn't be used, or not all of it. These are about leave to do as you like, in
	// whatever words: a negated need, a choice, a "may", a small number that is enough.
	const OPTIONAL = /\b(bonus\w*|option\w*|spares?|extras?|decoys?|fakes?|tricks?|decorat\w*|left ?-?over|red herrings?|if you (like|want|can|wish|dare)|(as|how|what|which|where|when)ever you|(not|never|no|n['’]?t|nobody|nothing|without)( \w+){0,2} (need|use|matter|require|necessary|important)\w*|need(n['’]?t| not)|unneeded|unnecessary|useless|no (need|matter|use)|(don|doesn|won)['’]?t (have to|matter|need)|just for \w+|for (fun|show)|ignore\w*|skip\w*)\b/i;
	const CHOICE = /\b(choos\w+|choices?|chose|decid\w+|prefer\w*|which\w*|either|any (one|of|way|order)|or|(two|your|own|different|more than one|many|several) (own )?ways?|up to you|you (may|might|could)|as you (like|please|wish)|pick one|instead|enough|will do|at least|only (need\w*|use|one|two|some)|need only|(just )?one is|not all|some of|the rest)\b/i;
	const EVERY = /\b(both|each|every|all (of )?(the|them|your|its|\d+|two|three|four|five|six)|them all)\b/i, SEVERAL = /\b(two|three|four|five|six|[2-9])\b/i;
	// A number only asks for something next to a word that does: "there are two crates" doesn't.
	const ASKS = /\b(need|needs|must|has to|have to|had to|use|find|fetch|get|bring|collect|gather|cover|fill|push|pull|put|place|move|carry|take|it takes)\b/i;
	const TAKE = /\b(collect|gather|grab|take|eat|pick up|sweep up|clear|find|get (the|all|every|both))\b/i;
	const VERBS = [['pull', 'tug', 'drag', 'tow'], ['push', 'shove'], ['jump', 'hop', 'leap'], ['slide', 'slip', 'skate'], ['teleport', 'warp'], ['swap', 'switch place', 'trade place'], ['climb'], ['dig'], ['throw', 'toss'], ['shoot'], ['kick'], ['fill'], ['open', 'unlock'], ['burn', 'melt'], ['freeze'], ['smash', 'break'], ['swim', 'float'], ['fly'], ['roll'], ['bounce'], ['rotate'], ['attract'], ['cut', 'chop'], ['explode', 'blow up']];
	const ODD = { slide: 'slid', dig: 'dug', throw: 'threw|thrown', shoot: 'shot', burn: 'burnt', freeze: 'froze|frozen', break: 'broke|broken', swim: 'swam|swum', fly: 'flew|flown|flies', leap: 'leapt', teleport: 'teleporting' };
	// The word itself with the endings it can have, and used for something one does: not
	// "digger", nor "a jump" or "the open door".
	const verbForm = w => {
		const [first, ...more] = w.split(' '), after = more.length ? ' ' + more.join(' ') + 's?' : '';
		const last = first[first.length - 1], ends = last === 'e' ? first.slice(0, -1) + '(e|es|ed|ing)' : first + '(' + last + '?(s|es|ed|ing))?';
		return new RegExp('(?<!\\b(a|an|the|this|that|your|its|no|is|are|was|were|on|of)\\s)(?<![\\w-])(' + ends + (ODD[first] ? '|' + ODD[first] : '') + ')' + after + '(?![\\w-])', 'i');
	};
	const FORMS = new Map(VERBS.map(v => [v, v.map(verbForm)]));
	const verbs = t => VERBS.filter(v => FORMS.get(v).some(f => f.test(t)));
	const sentences = t => (t.match(/[^.!?]+[.!?]*/g) || []).map(s => s.trim()).filter(Boolean);
	const NUMBER = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
	const count = n => NUMBER[n] || String(n);

	// What the comment on each line says: // to the end of the line, or ( ) over one or more.
	function remarksOf(lines) {
		let depth = 0;
		return lines.map(l => {
			const m = !depth && l.match(/^\s*\/\/(.*)/);
			if (m) return m[1];
			if (!depth && !/^\s*\(/.test(l)) return null;
			for (const c of l) depth = Math.max(0, depth + (c === '(' ? 1 : c === ')' ? -1 : 0));
			return l.replace(/[()]/g, ' ');
		});
	}

	function writing(source, state, levelIndex) {
		const said = [];
		for (let i = levelIndex - 1; i >= 0 && state.levels[i] && state.levels[i].message !== undefined; i--) said.unshift(...sentences(String(state.levels[i].message)));
		const notes = [], lines = source.split('\n');
		const title = lines.find(l => /^\s*title\s/i.test(l));
		if (title) notes.push(title.replace(/^\s*title\s+/i, ''));
		for (const c of remarksOf(lines)) if (c) notes.push(...sentences(c));
		// "BluePortal" is meant by "portal" or "portals", "Gem" by "gems"
		const names = o => typed(state, o).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_\d]+/).filter(w => w.length > 2).map(w => w.toLowerCase());
		const about = (t, o) => names(o).some(w => new RegExp('\\b' + w.replace(/[^a-z]/g, '.') + '(s|es)?\\b', 'i').test(t));
		return {
			said, notes, about,
			mentions: o => said.some(t => about(t, o)),
			// Told that it needn't be used, or that there is a choice
			optional: o => said.some(t => OPTIONAL.test(t)) || said.some(t => CHOICE.test(t)) || notes.some(t => OPTIONAL.test(t) && about(t, o)),
			wanted: o => said.some(t => !/\?$/.test(t) && !OPTIONAL.test(t) && about(t, o) && (EVERY.test(t) || TAKE.test(t))),
			// Told that all of them are for using. A question asks for nothing.
			every: some => said.some(t => !/\?$/.test(t) && (EVERY.test(t) || (SEVERAL.test(t) && ASKS.test(t) && some.some(o => about(t, o)))) && !OPTIONAL.test(t)) && !said.some(t => CHOICE.test(t) || OPTIONAL.test(t)),
		};
	}

	// What can't be done according to the notes and messages, as explain.js reads them.
	function promises(source) {
		try {
			const E = typeof LiveExplain !== 'undefined' ? LiveExplain : require('./explain.js');
			if (E.clock) E.clock.end = Infinity;     // the last explanation's time limit is not ours
			const m = E.readGame(source);
			E.nameThings(m);
			if (m.advanced) return [];
			E.studyGame(m);
			return E.readPromises(m).filter(q => (q.act === 'block' && q.who || q.act === 'confine' && q.by) && !q.soft).slice(0, 4);
		} catch (e) { return []; }
	}

	// The rules under one comment belong together: [{lines, verbs}]
	function mechanics(source, g, info) {
		const lines = source.split('\n'), said = remarksOf(lines), at = [...new Set(info.live.map(r => r.line))].sort((a, b) => a - b), out = [];
		let now = null, note = '';
		const all = new Set(g.rules.map(r => r.line));
		for (let n = 1; n <= lines.length; n++) {
			const l = lines[n - 1].trim();
			if (said[n - 1] !== null) { if (now) note = ''; now = null; note += ' ' + said[n - 1]; continue; }
			if (!all.has(n)) { if (!l) { now = null; note = ''; } continue; }
			if (!now) out.push(now = { lines: [], note, verbs: [] });
			now.lines.push(n);
		}
		for (const m of out) {
			const text = m.lines.map(n => lines[n - 1]).join('\n').toLowerCase();
			if (/\b(no|not|never|can'?t|cannot|don'?t|without)\b|n't\b/i.test(m.note)) continue;
			m.verbs = verbs(m.note);
			if (/\[\s*<\s*\w+\s*\|\s*\w+\s*\]\s*->\s*\[\s*<\s*\w+\s*\|\s*<\s*\w+\s*\]/.test(text)) m.verbs.push(VERBS[0]);
			if (/\[\s*>\s*(\w+)\s*\|\s*\w+\s*\]\s*->\s*\[\s*>\s*\w+\s*\|\s*>\s*\w+\s*\]/.test(text)) m.verbs.push(VERBS[1]);
			m.live = m.lines.some(n => at.includes(n));
		}
		return out.filter(m => m.live && m.verbs.length && m.lines.every(n => !/^\s*(\+|startloop|endloop)/i.test(lines[n - 1]) && !/^\s*\+/.test(lines[n] || '')));
	}

	// Ways of winning the maker may not have meant: [{kind, text, moves, cells, mild, title}].
	// title: what to call the level instead of "Winnable in 1 move".
	// mild: probably fine, worth no more than a remark.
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
		const Solver = solver(), program = engine().compile(state);
		if (program.unsupported) return [];
		let left = (options && options.budget) || 2500;
		const solve = function* (l, ms, more, p, st) {
			const j = Solver.start(p || program, l, Object.assign({ state: st || state, engine: engine(), maxMB: 96 }, more));
			let spent = 0;
			yield;
			while (spent < ms) { const t = Date.now(), done = j.step(slice); spent += Math.max(1, Date.now() - t); if (done || (more && j.best)) break; yield; }
			left -= spent;
			return j.result();
		};
		if (!result || result.status !== 'won' || !result.movesDetail) result = yield* solve(level, 1000);
		if (result.status !== 'won') return [];
		const moves = result.movesDetail, text = result.moves, h = level.height;
		const plays = t => /^[uldrx.]+$/.test(t || '');
		const press = t => (plays(t) ? ' Press Show the shortcut to watch it.' : '');
		const START = 'Already won at the start';
		const LOOK = ' Look at where the pieces start and at what the win condition asks for.';
		if (!moves.length) return [{ kind: 'won-at-start', title: START, text: 'Nothing has to be moved to win it.' + LOOK, moves: '', cells: [] }];
		const g = Solver.readGame(state), S = g.S;
		const run = Solver.replay(program, level, moves, state);
		{
			const b = program.board(level.width, level.height);
			b.load(run.boards[0]);
			if (g.wins.length && b.won()) return [{ kind: 'won-at-start', title: START, text: 'Whatever the player does first ends the level.' + LOOK, moves: text, cells: [] }];
		}
		if (moves.length === 1) return [{ kind: 'first-move', text: 'It is over as soon as the player ' + (moves[0].button ? 'does this: ' + say(moves[0]) : moves[0].dir < 0 ? 'waits' : moves[0].dir === 4 ? 'presses action' : 'goes ' + say(moves[0])) + '.' + press(text), moves: text, cells: [] }];
		if (!run.won) return [];

		const name = names(state), wrote = writing(source, state, levelIndex);
		const info = Solver.readLevel(g, run.boards[0], program.inputs);
		const real = state.levels.map((l, i) => i).filter(i => state.levels[i].objects && state.levels[i].width);
		const earlier = real.filter(i => i < levelIndex), play = (l, m) => Solver.replay(program, l, m, state);
		const place1 = c => place(c, h);
		const notes = [];

		// "Some Crate on Target" with several of each: one is enough.
		for (const w of state.winconditions || []) {
			if (w[0] !== 0 || !w[2]) continue;
			const line = (source.split('\n')[w[3] - 1] || '').match(/^\s*(some|any)\s+(\S+)\s+on\s+(\S+)/i);
			if (!line) continue;
			const a = Int32Array.from(w[1].data || w[1]), b = Int32Array.from(w[2].data || w[2]);
			const last = run.boards[run.boards.length - 1], as = spots(level.objects, S, a), bs = spots(level.objects, S, b);
			const on = spots(last, S, a).filter(c => spots(last, S, b).includes(c)).length;
			if (as.length < 2 || bs.length < 2 || on >= Math.min(as.length, bs.length)) continue;
			if (as.length !== bs.length && !wrote.every([])) continue;
			if (wrote.optional(-1)) continue;
			return [{ kind: 'some-not-all', text: 'This level is won as soon as one "' + line[2] + '" is on a "' + line[3] + '", though there are ' + count(as.length) + ' of them here. That is because the win condition says Some. If every one should count, write All instead.', moves: text, cells: as.map(place1) }];
		}

		// Everything on the level that is there to be used.
		const must = o => g.wins.some(w => has(w.a, o) || (has(w.b, o) && (!has(info.movers, o) || w.kind === 0)));
		const goal = o => must(o) || g.wins.some(w => has(w.b, o) && w.b.some((v, i) => info.possible[i] & ~v));
		const pieces0 = [], lines = source.split('\n');
		for (let o = 0; o < g.count; o++) if (!has(g.player, o) && g.layerOf[o] !== state.backgroundlayer && spots(level.objects, S, only(S, o)).length) pieces0.push(o);
		const most = Math.max(6, level.width * h / 8);
		const things = pieces(state, g, info).map(o => ({ o, mask: only(S, o) })).map(t => Object.assign(t, { cells: spots(level.objects, S, t.mask), purpose: purpose(g, info, t.o, level.objects, most, state, lines) }))
			.filter(t => t.cells.length && t.purpose && t.cells.length <= most);
		const moved = (boards, mask) => boards.some((b, t) => t && b.some((v, i) => (v ^ boards[t - 1][i]) & mask[i % S]));
		const lost = o => !!run.boards.find((b, t) => t && spots(b, S, only(S, o)).length < spots(run.boards[t - 1], S, only(S, o)).length);

		if (options && options.log) options.log(things.map(t => state.idDict[t.o] + ':' + t.purpose + (goal(t.o) ? ':goal' : '')).join(' '));
		const kinds = [];
		for (let o = 0; o < g.count; o++) if (has(info.possible, o) && !has(g.player, o) && g.layerOf[o] !== state.backgroundlayer) kinds.push(o);
		const amount = (b, o) => spots(b, S, only(S, o)).length;
		// The things on the level that something is for: the door of a key, the hole of a
		// crate, also by way of what it turns into (the key you hold).
		const jobs = o => {
			const by = new Int32Array(S), out = new Set();
			by[o >> 5] |= 1 << (o & 31);
			for (let round = 0; round < 2; round++) for (const r of info.used) {
				const mine = r.cells.filter(c => meets(c.present, by) || c.missing && meets(c.missing, by) || c.any.some(a => meets(a, by)));
				if (!mine.length) continue;
				for (const c of r.cells) {
					const w = c.writes, stops = w && c.needs.some(([l]) => w.layers.includes(l) && !w.moves.some(x => x[0] === l));
					for (const q of kinds) {
						if (q === o || has(by, q)) continue;
						if (w && has(c.present, q) && has(w.gone, q) && amount(level.objects, q) && !has(info.movers, q)) out.add(q);
						if (stops) for (const d of r.cells) if (d !== c && has(d.present, q) && amount(level.objects, q) && !has(info.movers, q)) out.add(q);
						if (w && has(w.made, q) && !amount(level.objects, q) && mine.includes(c) && (!has(info.movers, q) || meets(w.gone, by))) by[q >> 5] |= 1 << (q & 31);
					}
				}
			}
			return [...out].filter(q => !scenery(q));
		};
		// The rows a player's way goes through that a wall would shut: the gap in the plan.
		const gapIn = function* (bare, boards) {
			const wall = kinds.find(o => scenery(o)), at = b => spots(b, S, g.player)[0];
			if (wall === undefined) return -1;
			const lm = g.layerMask[g.layerOf[wall]], tried = new Set(), good = [];
			const full = c => c >= 0 && has(level.objects.subarray(c * S, c * S + S), wall);
			for (const b of boards.slice(1, -1)) {
				const c = at(b);
				if (c === undefined || tried.has(c)) continue;
				tried.add(c);
				if (!(full(c - 1) && full(c + 1)) && !(full(c - h) && full(c + h))) continue;
				if (level.objects.subarray(c * S, c * S + S).some((v, k) => v & lm[k] || v & info.varying[k])) continue;
				good.push(c);
			}
			for (const c of good.slice(0, 6)) {
				if (left < 100) return -1;
				const shut = without(bare, S, lm, [c]);
				shut.objects[c * S + (wall >> 5)] |= 1 << (wall & 31);
				const r = yield* solve(shut, 120);
				if (r.status === 'impossible') return c;
			}
			return -1;
		};
		// Plain walls: in the player's way, on most of the edge of the level, never moving.
		const scenery = o => {
			if (has(info.movers, o) || !meets(g.layerMask[g.layerOf[o]], g.player)) return false;
			let edge = 0, n = 0;
			for (let x = 0; x < level.width; x++) for (let y = 0; y < h; y++) if (!x || !y || x === level.width - 1 || y === h - 1) { n++; if (has(level.objects.subarray((x * h + y) * S, (x * h + y) * S + S), o)) edge++; }
			return edge > n / 2;
		};
		// Why the thing isn't needed, as a sentence, or ''.
		const reason = function* (o, ms) {
			const boards = play(level, ms).boards, last = boards[boards.length - 1], done = [];
			let left0 = [];
			for (const q of jobs(o)) (amount(last, q) < amount(level.objects, q) ? done : left0).push(q);
			if (options && options.log) options.log('jobs', jobs(o).map(x => name(x)).join(), done.map(x => name(x)).join());
			if (done.length) {
				const q = done[0], t = boards.findIndex((b, i) => i && amount(b, q) < amount(boards[i - 1], q));
				// Who did it instead? What stood next to it, on it, or on the thing that works it.
				const names1 = new Set();
				for (const r of info.used) {
					if (!r.cells.some(c => c.writes && has(c.present, q) && has(c.writes.gone, q))) continue;
					for (const c of r.cells) for (const a of [c.present, ...c.any]) for (let x = 0; x < g.count; x++) {
						if (x === o || x === q || !has(a, x) || !amount(boards[t - 1], x) || g.layerOf[x] === state.backgroundlayer) continue;
						if (has(info.movers, x) && (has(g.player, x) ? c.any.includes(a) || !has(info.movers, o) || r.cells.length > 1 : boards[t].some((v, i) => i % S === x >> 5 && (v ^ boards[0][i]) >>> (x & 31) & 1))) names1.add(x);
					}
				}
				const by = [...names1].filter(x => !has(g.player, x))[0] ?? [...names1][0];
				if (by !== undefined) return ' The ' + name(by) + ' gets rid of the ' + name(q) + ' instead.';
			}
			left0 = left0.filter(q => g.layerOf[q] === g.layerOf[kinds.find(scenery)] || meets(g.layerMask[g.layerOf[q]], g.player));
			if (left0.length) {
				const c = yield* gapIn(without(level, S, only(S, o), spots(level.objects, S, only(S, o))), boards);
				gap = c;
				return ' The ' + name(left0[0]) + (amount(level.objects, left0[0]) > 1 ? ' pieces are' : ' is') + ' still there at the end: the way goes round ' + (amount(level.objects, left0[0]) > 1 ? 'them' : 'it') + (c >= 0 ? ', through ' + words(c, h) : '') + '.';
			}
			const c = yield* gapIn(without(level, S, only(S, o), spots(level.objects, S, only(S, o))), boards);
			gap = c;
			return c >= 0 ? ' The way without it goes through ' + words(c, h) + '.' : '';
		};
		let gap = -1;

		// 1. A whole kind of thing that is never needed.
		const skipped = [];
		const strong = s => !wrote.optional(s.t.o) && (s.t.purpose === 'tool' || wrote.mentions(s.t.o));
		for (const t of things) {
			if (goal(t.o)) continue;
			yield;
			const bare = without(level, S, t.mask, t.cells), r = Solver.replay(program, bare, moves, state);
			t.idle = r.won && !(has(info.movers, t.o) && moved(run.boards, t.mask)) && (same(r.boards, run.boards, S, t.mask) || (!has(info.movers, t.o) && has(info.gone, t.o) && lost(t.o)));
			t.hazard = r.won && !t.idle;
			if (t.idle) skipped.push({ t, moves, text, longer: false });
		}
		// The answer uses the rest. Is there another that doesn't, longer perhaps?
		if (!skipped.some(strong)) for (const t of things.filter(t => strong({ t }))) {
			if (goal(t.o) || t.idle || (t.hazard && !has(info.movers, t.o)) || left < 300) continue;
			const bare = without(level, S, t.mask, t.cells);
			let other = { status: 'won', movesDetail: moves };
			if (!t.hazard) other = yield* solve(bare, 500, { avoid: [] });
			if (other.status !== 'won') continue;
			const inert = m => { const p = play(level, m); return p.won && !(has(info.movers, t.o) && moved(p.boards, t.mask)) && same(p.boards, play(bare, m).boards, S, t.mask); };
			if (!inert(other.movesDetail)) {
				if (left < 300 || !has(info.varying, t.o)) continue;
				other = yield* solve(level, 400, { avoid: [t.o] });
				if (other.status !== 'won' || !inert(other.movesDetail)) continue;
			}
			skipped.unshift({ t, moves: other.movesDetail, text: other.moves, longer: other.moves.length > moves.length });
			break;
		}
		if (skipped.length) {
			const loud = skipped.filter(strong);
			const show = (loud.length ? loud : skipped).slice(0, 3), first = show[0];
			const cells = [].concat(...show.map(s => s.t.cells)).map(place1);
			const what = list(show.map(s => 'the ' + name(s.t.o)));
			if (loud.length) {
				const why = yield* reason(first.t.o, first.moves);
				if (gap >= 0) cells.push(place1(gap));
				return [{ kind: 'piece-not-needed', text: (first.longer ? 'There is a way to win this level in ' : 'This level can be won in ') + first.moves.length + ' moves without using ' + what + '.' + why + press(first.text), moves: first.text, cells }];
			}
			notes.push({ kind: 'piece-not-needed', mild: true, text: 'The answer never uses ' + what + '. That is fine if it is meant as an extra.', moves: first.text, cells });
		}

		// Things the maker says to collect, which no win condition asks for.
		for (const o of pieces0) {
			if (g.wins.some(w => has(w.a, o) || has(w.b, o)) || wrote.optional(o) || !wrote.wanted(o) || purpose(g, info, o, level.objects, most, state, lines)) continue;
			const at = spots(run.boards[run.boards.length - 1], S, only(S, o));
			if (!at.length || !info.live.some(r => r.cells.some(c => c.writes && has(c.writes.gone, o) && has(c.present, o)) && r.cells.some(c => meets(c.present, g.player)))) continue;
			return [{ kind: 'not-asked-for', text: 'This level can be won with ' + (at.length > 1 ? count(at.length) + ' ' + name(o) + ' pieces' : 'a ' + name(o)) + ' still there: no win condition asks for them. If they all have to go, add No ' + typed(state, o) + ' to the win conditions.', moves: text, cells: at.map(place1) }];
		}

		// 2. More of a kind than are needed.
		const every = wrote.every(things.filter(t => t.cells.length > 1).map(t => t.o));
		const spare = [];
		for (const t of things) {
			if (must(t.o) || t.idle || t.hazard || t.cells.length < 2 || t.cells.length > 6) continue;
			let need = t.cells.slice();
			const extra = [];
			for (const c of t.cells) {
				yield;
				const rest = need.filter(x => x !== c), gone = t.cells.filter(x => !rest.includes(x));
				const r = Solver.replay(program, without(level, S, t.mask, gone), moves, state);
				if (!r.won || (has(info.movers, t.o) && !same(r.boards, run.boards, S, t.mask))) continue;
				need = rest; extra.push(c);
			}
			if (extra.length) { spare.push({ t, need: need.length, extra, moves, text }); continue; }
			// It uses them all. Worth looking further only where the maker says all are needed.
			if (every) for (const c of t.cells.slice(0, 4)) {
				if (left < 300) break;
				const other = yield* solve(without(level, S, t.mask, [c]), 400, { avoid: [] });
				if (other.status !== 'won' || !play(level, other.movesDetail).won) continue;
				spare.push({ t, need: t.cells.length - 1, extra: [c], moves: other.movesDetail, text: other.moves });
				break;
			}
		}
		if (spare.length) {
			const loud = every && !spare.some(s => wrote.optional(s.t.o));
			const what = list(spare.slice(0, 2).map(s => count(s.need) + ' of the ' + count(s.t.cells.length) + ' ' + name(s.t.o) + ' pieces'));
			const cells = [].concat(...spare.slice(0, 2).map(s => s.extra)).map(place1);
			const enough = () => {
				const s = spare[0], q = jobs(s.t.o)[0];
				if (q === undefined) return '';
				const all = amount(level.objects, q), boards = play(level, s.moves).boards, gone = all - amount(boards[boards.length - 1], q);
				if (!gone) return '';
				return gone < all ? ' Only ' + count(gone) + ' of the ' + count(all) + ' ' + name(q) + ' pieces ' + (gone > 1 ? 'have' : 'has') + ' to go.'
					: ' ' + (s.need === 1 ? 'One is' : count(s.need)[0].toUpperCase() + count(s.need).slice(1) + ' are') + ' enough to get rid of ' + (all > 1 ? (all > 2 ? 'all ' + count(all) : 'both') + ' ' + name(q) + ' pieces' : 'the ' + name(q)) + '.';
			};
			if (loud) return [{ kind: 'spare', text: 'This level can be won with only ' + what + '.' + enough() + press(spare[0].text), moves: spare[0].text, cells }];
			if (!notes.length && spare.every(s => s.t.cells.length < 4)) notes.push({ kind: 'spare', mild: true, text: 'The answer uses only ' + what + '. That is fine if the rest are meant as spares.', moves: spare[0].text, cells });
		}

		// 3. A rule the maker talks about that is never needed.
		const told = verbs(wrote.said.filter(t => !OPTIONAL.test(t)).join(' '));
		if (told.length && !wrote.said.some(t => CHOICE.test(t))) for (const m of mechanics(source, g, info)) {
			const verb = m.verbs.find(v => told.includes(v));
			if (!verb || left < 300) continue;
			yield;
			const cut = compile(lines.map((l, n) => (m.lines.includes(n + 1) ? '' : l)).join('\n')), st = cut && (cut.state || cut);
			if (!st || !st.levels || (cut.errors && cut.errors.length) || !st.levels[levelIndex] || st.objectCount !== state.objectCount) continue;
			const p = engine().compile(st), l = st.levels[levelIndex], none = new Int32Array(S);
			if (p.unsupported) continue;
			const inert = ms => { const a = Solver.replay(p, l, ms, st), b = play(level, ms); return a.won && b.won && same(a.boards, b.boards, S, none); };
			let how = { movesDetail: moves, moves: text };
			if (!inert(moves)) {
				how = yield* solve(l, 500, { avoid: [] }, p, st);
				if (how.status !== 'won' || !inert(how.movesDetail)) continue;
			}
			const word = verb.find((w, i) => FORMS.get(verb)[i].test(wrote.said.join(' ')));
			return [{ kind: 'rule-not-needed', text: 'The message talks about "' + word + '", but this level can be won in ' + how.movesDetail.length + ' moves without the rule for it on line ' + m.lines[0] + '.' + press(how.moves), moves: how.moves, cells: [] }];
		}

		// 4. Rules that allow more than was meant. The game is made a little stricter. When
		// the level can still be won then, but not in this way, the maker meant the other way;
		// when it can't, this way is the level, and there is nothing to say.
		const variant = text2 => {
			const t0 = Date.now(), c = compile(text2);
			left -= Date.now() - t0;
			const st = c && (c.state || c);
			if (!st || !st.levels || (c.errors && c.errors.length) || !st.levels[levelIndex] || !st.levels[levelIndex].objects || st.objectCount !== state.objectCount) return null;
			const p = engine().compile(st);
			return p.unsupported ? null : { p, st, l: st.levels[levelIndex] };
		};
		const winsIn = (v, ms) => Solver.replay(v.p, v.l, ms, v.st).won;
		const other = function* (v, ms) { return left < 200 ? null : yield* solve(v.l, ms, null, v.p, v.st); };
		// Is this way of winning gone in the stricter game, and is there still one?
		const meant = function* (v, ms) {
			if (!v || winsIn(v, ms)) return false;
			const r = yield* other(v, 700);
			return !!r && r.status === 'won';
		};
		const swap = edits => lines.map((l, n) => (edits.has(n + 1) ? edits.get(n + 1) : l)).join('\n');
		const token = (l, w, by) => l.replace(new RegExp('(?<![\\w:])' + w.replace(/[^\w]/g, '\\$&') + '(?![\\w:])', 'gi'), by);
		const groupsIn = l => [...new Set((l.replace(/\/\/.*|\(.*?\)/g, '').toLowerCase().match(/[^\s\[\]|]+/g) || []))].filter(w => (state.propertiesDict || {})[w] && state.propertiesDict[w].length > 1);
		const here = o => o >= 0 && has(info.possible, o);
		const ids = w => state.propertiesDict[w].map(x => state.idDict.indexOf(x));
		// RedKey and BlueKey go with RedDoor and BlueDoor: [[red key, red door], ...], or null.
		const pairs = (a, b) => {
			const A = state.propertiesDict[a], B = state.propertiesDict[b];
			if (A.length !== B.length || A.length > 8 || A.some(x => B.includes(x)) || A.concat(B).some(x => /:/.test(x))) return null;
			const own = L => {
				let i = 0, j = 0;
				while (L.every(x => x[i] && x[i] === L[0][i])) i++;
				while (L.every(x => x.length - j > i && x[x.length - 1 - j] === L[0][L[0].length - 1 - j])) j++;
				return L.map(x => x.slice(i, x.length - j));
			};
			const qa = own(A), qb = own(B), out = A.map((x, i) => [x, B[qb.indexOf(qa[i])]]);
			return qa.every(Boolean) && !qa.some(x => /^[_-]?(up|down|left|right|u|d|l|r|n|s|e|w|north|south|east|west|horizontal|vertical|\d+)$/.test(x)) && out.every(x => x[1]) && new Set(out.map(x => x[1])).size === A.length ? out : null;
		};
		const say2 = w => '"' + typed(state, w).replace(/_/g, ' ') + '"';
		const say1 = n => '"' + typed(state, state.idDict.indexOf(n)).replace(/_/g, ' ') + '"';
		const anyPair = wrote.said.concat(wrote.notes).some(t => /\b(any|either|whatever|whichever|every) (colou?r|kind|sort|shape|size|one)|doesn['’]?t matter|same thing\b/i.test(t));
		const ruleLines = [...new Set(info.used.map(r => r.line))].filter(n => n && !/^\s*\+/.test(lines[n - 1]) && !/^\s*\+/.test(lines[n] || ''));
		const winLines = (state.winconditions || []).map(w => w[3]).filter(n => n && lines[n - 1]);
		if (!anyPair) for (const n of [...winLines, ...ruleLines]) {
			const l = lines[n - 1], gs = groupsIn(l), isWin = winLines.includes(n);
			for (let i = 0; i < gs.length; i++) for (let j = i + 1; j < gs.length; j++) {
				const two = pairs(gs[i], gs[j]);
				if (!two || [0, 1].some(k => !two.some(x => here(state.idDict.indexOf(x[k])))) || [].concat(...two).filter(y => here(state.idDict.indexOf(y))).length < 3 || left < 300) continue;
				yield;
				const line = (x, y) => token(token(l, gs[i], x), gs[j], y);
				const strict = variant(swap(new Map([[n, two.map(x => line(x[0], x[1])).join('\n')]])));
				if (!strict) continue;
				let ms = moves, mt = text;
				if (winsIn(strict, ms)) {     // this answer keeps to the pairs: is there one that doesn't?
					const wrong = variant(swap(new Map([[n, two.map((x, k) => line(x[0], two[(k + 1) % two.length][1])).join('\n')]])));
					const r = wrong && (yield* other(wrong, 500));
					if (!r || r.status !== 'won' || !play(level, r.movesDetail).won || winsIn(strict, r.movesDetail)) continue;
					ms = r.movesDetail; mt = r.moves;
				} else if (!(yield* meant(strict, ms))) continue;
				const [x, y] = [two[0][0], two[1][1]];
				return [{ kind: 'mixed-pair', text: 'This level can be won with things that don\'t match: ' + (isWin ? 'the win condition' : 'the rule') + ' on line ' + n + ' takes any ' + say2(gs[i]) + ' with any ' + say2(gs[j]) + ', so ' + say1(x) + ' goes with ' + say1(y) + ' too. Write one line for each pair if they have to match.' + press(mt), moves: mt, cells: [] }];
			}
		}
		// A wall that goes, by a rule that never says wall: a group it is in, or something written over it.
		const walls = kinds.filter(scenery), wallNames = walls.map(o => state.idDict[o]);
		const saysWall = lines.some((l, i) => info.live.some(r => r.line === i + 1) && l.toLowerCase().split('->')[0].split(/[\s\[\]|]+/).some((w, k, all) => (wallNames.includes(w) || wallNames.includes((state.synonymsDict || {})[w])) && all[k - 1] !== 'no'));
		if (walls.length && !saysWall) for (const o of walls) {
			const m = only(S, o), hit = boards => boards.findIndex((b, t) => t && spots(boards[t - 1], S, m).some(c => !has(b.subarray(c * S, c * S + S), o)));
			let ms = moves, mt = text, t = hit(run.boards), by = 0;
			if (t < 0) {
				// Only through walls: the rule kept to them.
				for (const n of ruleLines) for (const w of groupsIn(lines[n - 1])) {
					if (t >= 0 || left < 300 || !ids(w).includes(o) || !info.used.some(r => r.line === n && r.cells.some(c => c.writes && has(c.writes.gone, o)))) continue;
					yield;
					const v = variant(swap(new Map([[n, token(lines[n - 1], w, state.idDict[o])]]))), r = v && (yield* other(v, 500));
					if (!r || r.status !== 'won') continue;
					const real2 = play(level, r.movesDetail);
					if (!real2.won || hit(real2.boards) < 0) continue;
					ms = r.movesDetail; mt = r.moves; t = hit(real2.boards); by = n;
				}
			} else if (left > 200) {
				const r = yield* solve(level, 600, { avoid: [o] });
				if (r.status !== 'won') t = -1;
			}
			if (t < 0) continue;
			const boards = play(level, ms).boards, c = spots(boards[t - 1], S, m).find(x => !has(boards[t].subarray(x * S, x * S + S), o));
			by = by || ruleLines.find(n => info.used.some(r => r.line === n && r.cells.some(q => q.writes && has(q.writes.gone, o)))) || 0;
			return [{ kind: 'goes-through-walls', text: 'This level can be won by getting rid of a plain ' + name(o) + ', at ' + words(c, h) + '.' + (by ? ' The rule on line ' + by + ' works on it too, though it doesn\'t name it.' : '') + press(mt), moves: mt, cells: [place1(c)] }];
		}
		// All of them have to be somewhere, and some were got rid of on the way.
		for (const w of g.wins) {
			if (w.kind !== 1 || left < 300) continue;
			for (const side of [w.a, w.b]) for (const o of kinds) {
				if (!has(side, o) || amount(level.objects, o) < 2 && side === w.b || side === w.b && !has(info.movers, o)) continue;
				const last = run.boards[run.boards.length - 1], was = spots(level.objects, S, side).length, now = spots(last, S, side).length;
				if (now >= was || amount(last, o) >= amount(level.objects, o) || side === w.b) continue;
				const eats = ruleLines.filter(n => info.used.some(r => r.line === n && r.cells.some(c => c.writes && (has(c.present, o) || c.any.some(a => has(a, o))) && has(c.writes.gone, o))));
				if (!eats.length) continue;
				const v = variant(swap(new Map(eats.map(n => [n, '']))));
				if (!(yield* meant(v, moves))) continue;
				return [{ kind: 'fewer-pieces', text: 'This level can be won with fewer ' + name(o) + ' pieces than it starts with: ' + (now ? count(was - now) + ' of the ' + count(was) + ' can be got rid of' : 'they can all be got rid of') + ' by the rule on line ' + eats[0] + ', and then ' + (now ? 'the win condition only counts the rest' : 'the win condition has none left to count') + '.' + press(text), moves: text, cells: spots(level.objects, S, only(S, o)).map(place1) }];
			}
		}
		// Something that only lets you through one way, entered from the side.
		const ONEWAY = /arrow|one ?-?way|valve|turnstile|ratchet/i;
		for (const o of kinds) {
			if (!amount(level.objects, o) || left < 300) continue;
			const shut = new Map();        // direction (as the engine counts) -> line
			for (const r of info.used) {
				const c = r.cells.find(q => has(q.present, o)), who = r.cells.find(q => q !== c && (meets(q.present, g.player) || q.any.some(a => meets(a, g.player))));
				if (!c || !who || r.cells.length !== 2 || c.row !== who.row || c.writes && has(c.writes.gone, o)) continue;
				for (const [l, d] of who.needs) if (who.writes && who.writes.layers.includes(l) && !who.writes.moves.some(x => x[0] === l) || r.commands.includes('cancel')) for (const bit of [1, 2, 4, 8]) if (d & bit) shut.set(bit, r.line);
			}
			if (shut.size !== 1) continue;
			const [[dir, n]] = shut, word = { 1: 'up', 2: 'down', 4: 'left', 8: 'right' }[dir], side = dir < 4 ? ['left', 'right'] : ['up', 'down'];
			if (!new RegExp('\\b' + word + '\\b', 'i').test(lines[n - 1])) continue;
			if (!ONEWAY.test(typed(state, o)) && !wrote.said.concat(wrote.notes).some(t => ONEWAY.test(t) && wrote.about(t, o))) continue;
			yield;
			const v = variant(swap(new Map([[n, [word, ...side].map(d => token(lines[n - 1], word, d)).join('\n')]])));
			if (!(yield* meant(v, moves))) continue;
			const step = { up: -1, down: 1, left: -h, right: h };
			let c = -1, from = '';
			run.boards.forEach((b, t) => { if (t && c < 0) for (const x of spots(b, S, g.player)) for (const d of side) if (has(b.subarray(x * S, x * S + S), o) && spots(run.boards[t - 1], S, g.player).includes(x - step[d])) { c = x; from = d; } });
			return [{ kind: 'from-the-side', text: 'This level can be won by stepping onto the ' + name(o) + (c >= 0 ? ' at ' + words(c, h) : '') + ' from the side. The rule on line ' + n + ' only stops the player going ' + word + '. Add the same rule for ' + side.join(' and for ') + ' to close it.' + press(text), moves: text, cells: c >= 0 ? [place1(c)] : [] }];
		}
		// Something the maker says can't be done, that this answer does.
		for (const q of promises(source)) {
			if (left < 300) break;
			const idOf = x => state.idDict.indexOf(x.key || String(x.name).toLowerCase()), mask = L => { const m = new Int32Array(S); for (const x of L) { const i = idOf(x); if (i >= 0) m[i >> 5] |= 1 << (i & 31); } return m; };
			// "against an arrow", "without the key": only sometimes forbidden. Not judged.
			if (/\b(against|from|unless|without|until|till|while|when|if|before|after|except|once|alone|twice|both|together|sideways|back(wards)?|up|down|left|right|yet|first|still|again|only)\b/i.test(q.said) || String(q.said).length > 90) continue;
			const keep = q.act === 'confine', who = mask(keep ? q.what : q.who), what = mask(keep ? q.by : q.what);
			// A rule that already stops the one at the other, in some way: the maker thought of it.
			const about1 = (x, m) => meets(x.present, m) || x.any.some(a => meets(a, m));
			if (!keep && info.used.some(r => r.cells.some(x => about1(x, who) && x.writes && x.needs.some(([l]) => x.writes.layers.includes(l) && !x.writes.moves.some(z => z[0] === l))) && r.cells.some(x => about1(x, what)))) continue;
			let c = -1;
			run.boards.forEach((b, t) => {
				if (!t || c >= 0) return;
				const was = spots(run.boards[t - 1], S, who), on = spots(run.boards[t - 1], S, what);
				for (const x of spots(b, S, who)) if (!was.includes(x) && (keep ? !on.includes(x) && was.some(y => on.includes(y)) : on.includes(x))) c = x;
			});
			if (c < 0) continue;
			const after = Math.max(0, ...g.rules.filter(r => !r.late).map(r => r.line)) || Math.min(...g.rules.map(r => r.line)) - 1;
			if (!(after > 0) || !isFinite(after)) continue;
			const more = [];
			for (const a of keep ? q.what : q.who) if (keep) more.push('[ > ' + a.name + ' | ' + q.by.map(x => 'no ' + x.name).join(' ') + ' ] -> [ ' + a.name + ' | ]');
				else for (const x of q.what) more.push('[ > ' + a.name + ' | ' + x.name + ' ] -> [ ' + a.name + ' | ' + x.name + ' ]');
			yield;
			if (!(yield* meant(variant(swap(new Map([[after, [lines[after - 1], ...more].join('\n')]]))), moves))) continue;
			const A = (keep ? q.what : q.who).map(x => x.name)[0], B = (keep ? q.by : q.what).map(x => x.name)[0];
			return [{ kind: 'said-not-done', text: 'You wrote: "' + String(q.said).trim() + '". But this level can be won with the "' + A + '" going ' + (keep ? 'off' : 'onto') + ' the "' + B + '", at ' + words(c, h) + ': no rule stops it.' + press(text), moves: text, cells: [place1(c)] }];
		}

		// 5. Something in the way that is dealt with, and that a longer way goes round.
		for (const o of kinds) {
			if (left < 500 || notes.length || !amount(level.objects, o) || amount(level.objects, o) > most || walls.includes(o) || goal(o)) continue;
			if (!meets(g.layerMask[g.layerOf[o]], g.player) || !run.boards.some((b, t) => t && spots(run.boards[t - 1], S, only(S, o)).some(c => !has(b.subarray(c * S, c * S + S), o)))) continue;
			if (!wrote.mentions(o) || wrote.optional(o)) continue;
			const r = yield* solve(level, 500, { avoid: [o] });
			if (r.status !== 'won') continue;
			const at = spots(level.objects, S, only(S, o)), shut = without(level, S, g.layerMask[g.layerOf[o]], at);
			if (walls.length) for (const x of at) shut.objects[x * S + (walls[0] >> 5)] |= 1 << (walls[0] & 31);
			const c = yield* gapIn(shut, play(level, r.movesDetail).boards);
			return [{ kind: 'way-round', text: 'There is a way to win this level in ' + r.moves.length + ' moves that goes round the ' + name(o) + ' and leaves it as it is' + (c >= 0 ? ', through ' + words(c, h) : '') + '.' + press(r.moves), moves: r.moves, cells: c >= 0 ? [place1(c)] : [] }];
		}

		// 6. Over much sooner than the level before it.
		if (earlier.length && result.shortest && moves.length <= 6 && left >= 300) {
			const before = yield* solve(state.levels[earlier[earlier.length - 1]], 600);
			if (before.status === 'won' && before.shortest && before.moves.length >= 12 && moves.length * 4 <= before.moves.length)
				return [{ kind: 'much-shorter', text: 'This level can be won in ' + moves.length + ' moves, while the one before it takes ' + before.moves.length + '.' + press(text), moves: text, cells: [] }];
		}
		return plays(text) ? notes : [];
	}
	return { hints, shortcuts, shortcutSteps };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveInsight;
