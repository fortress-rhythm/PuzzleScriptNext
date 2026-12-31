// Live level checking, off the main thread. Holds its own copy of the engine's
// compiler (the files in LIVE_FILES, unchanged) and runs the live files on what
// it produces. ui.js starts it in one of three ways:
//   - as an ordinary Worker, which loads the other files itself
//   - as a Worker made from a blob, with LIVE_BASE or LIVE_PRELOADED set first
//   - in a hidden frame on the main thread, in short slices, where Workers are
//     refused. The frame loads the files with script tags and sets LIVE_PRELOADED.
// The messages are listed in README.md.

var LIVE_FILES = [
	'storagewrapper.js', 'globalVariables.js', 'debug.js', 'font.js', 'rng.js', 'riffwave.js', 'sfxr.js',
	'codemirror/stringstream.js', 'colors.js', 'engine.js', 'parser.js', 'compiler.js', 'soundbar.js',
];
var LIVE_OPTIONAL = ['live/fast_engine.js', 'live/solver.js', 'live/insight.js', 'live/explain.js', 'live/exercises.js', 'live/coach.js', 'live/history.js'];

// What the engine files expect to find and the checker has no use for.
var lastDownTarget = null, canvas = null, forceRegenImages = false;
function canvasResize() {}
function redraw() {}
function regenText() {}
function regenSpriteImages() {}
function consolePrint() {}
function consolePrintFromRule() {}
function consoleError() {}
function consoleCacheDump() {}
function addToDebugTimeline() {}
function editorClearSelectionState() {}

var LiveWorker = (function () {
	'use strict';
	var inWorker = typeof document === 'undefined';
	var noop = function () {};

	(function stubs() {
		var quiet = { log: noop, warn: noop, error: noop, info: noop, debug: noop, trace: noop, profile: noop, profileEnd: noop };
		var storage = { getItem: function () { return null; }, setItem: noop, removeItem: noop };
		function put(name, value) {
			try { Object.defineProperty(self, name, { value: value, configurable: true, writable: true }); } catch (e) { /* keep the real one */ }
		}
		put('console', quiet);
		put('localStorage', storage);
		if (!inWorker) return;
		// An element that accepts anything and gives back more of itself.
		var element = function () {
			return new Proxy(function () {}, {
				get: function (t, k) { return k === Symbol.toPrimitive ? function () { return ''; } : element(); },
				apply: function () { return element(); },
				set: function () { return true; },
			});
		};
		put('window', self);
		put('document', element());
	})();

	var SLICE = inWorker ? 40 : 8;
	// How much memory (MB) one search may take. Old laptops have little to spare.
	var ROOM = (navigator.deviceMemory || 4) >= 8 ? 200 : (navigator.deviceMemory || 4) >= 4 ? 120 : 60;
	var games = new Map();      // id -> { compiled, program, levels }, newest last
	var sessions = new Map();   // key -> a search that can go on, newest last
	var big = null;             // the key of the one that was given extra room
	var job = null;             // the search being run
	var checking = null;        // the look for shortcuts being run
	var missing = [];

	function send(message) {
		if (inWorker) self.postMessage(message);
		else parent.postMessage({ live: message }, '*');
	}
	function keep(map, key, value, limit) {
		map.delete(key);
		map.set(key, value);
		while (map.size > limit) map.delete(map.keys().next().value);
	}
	var plain = function (html) {
		return String(html).replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
	};

	// ---- compiling -----------------------------------------------------------

	// The same steps as compile() in compiler.js, without starting the game.
	function compileSource(source) {
		matchCache = {};
		errorCount = 0;
		errorStrings = [];
		errorStringsOnly = [];
		compiling = true;
		var made = null, thrown = null;
		try {
			made = loadFile(source) || null;
		} catch (e) {
			thrown = e;
		} finally {
			compiling = false;
		}
		if (made && made.invalid) made = null;
		if (made && made.levels && made.levels.length === 0) logError('No levels found. Add some levels!', undefined, true);
		var read = function (s) {
			var text = plain(s), m = /^line (\d+)\s*:\s*/.exec(text);
			return { line: m ? +m[1] : null, text: m ? text.slice(m[0].length) : text };
		};
		var onlyErrors = errorStringsOnly.slice();
		var result = {
			errors: onlyErrors.map(read),
			warnings: errorStrings.filter(function (s) { return onlyErrors.indexOf(s) < 0; }).map(read),
			state: made,
		};
		if (thrown && !result.errors.length) result.errors.push({ line: null, text: plain(thrown.message || thrown) });
		if (!made && !result.errors.length) result.errors.push({ line: null, text: 'The game could not be read.' });
		return result;
	}

	// Same as levelKey in ui.js.
	function levelKey(rules, level) {
		var a = 0x811c9dc5, b = level.width * 1000 + level.height, o = level.objects;
		for (var i = 0; i < o.length; i++) {
			a = Math.imul(a ^ o[i], 0x01000193);
			b = Math.imul(b ^ (o[i] >>> 13) ^ o[i], 0x5bd1e995) + i | 0;
		}
		return rules + ':' + level.width + 'x' + level.height + ':' + (a >>> 0).toString(36) + (b >>> 0).toString(36);
	}

	function openGame(m) {
		var compiled = compileSource(m.source), state = compiled.state;
		var game = { source: m.source, compiled: compiled, program: null, levels: [], problem: null };
		var ok = !!state && compiled.errors.length === 0;
		if (ok) {
			state.levels.forEach(function (level, index) {
				var isLevel = level.message === undefined && level.target === undefined;
				game.levels.push({
					index: index, lineNumber: level.lineNumber, width: level.width, height: level.height,
					message: !isLevel, title: level.title, section: level.section,
					key: isLevel ? levelKey(m.rules, level) : null,
				});
			});
			if (typeof FastEngine === 'undefined' || typeof LiveSolver === 'undefined') game.problem = 'missing';
			else {
				try {
					game.program = FastEngine.compile(state);
					if (game.program.unsupported) game.problem = 'unsupported';
				} catch (e) {
					game.problem = 'failed';
					game.detail = String(e && e.message || e);
				}
			}
		}
		keep(games, m.id, game, 3);
		var p = game.program || {};
		var drill = typeof LiveExercises !== 'undefined' ? LiveExercises.find(m.source) : null;
		send({
			type: 'compiled', id: m.id, ok: ok, exercise: drill && drill.id, noWin: !!drill && !/^w/m.test(drill.start), levels: game.levels,
			errors: compiled.errors.slice(0, 20), warnings: compiled.warnings.slice(0, 20),
			problem: game.problem, unsupported: p.unsupported || null, detail: game.detail || null,
			usesRandom: !!p.usesRandom, usesMouse: !!p.usesMouse, isRealtime: !!p.isRealtime,
		});
	}

	// ---- solving -------------------------------------------------------------

	var channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
	if (channel) channel.port1.onmessage = next;
	function again() {
		if (inWorker && channel) channel.port2.postMessage(0);
		else setTimeout(next, 4);
	}
	function next() { if (job) turn(); else look(); }

	function levelOf(game, m) {
		return m.level || game.compiled.state.levels[m.levelIndex];
	}

	// Several workers may be on one level, each with its own part of the search.
	function nameOf(m) { return m.key + (m.part ? '#' + m.part.index : ''); }

	function solve(m) {
		var game = games.get(m.id), name = nameOf(m);
		if (!game || !game.program || game.problem) {
			send({ type: 'result', id: m.id, key: m.key, part: m.part, result: { status: 'unknown', reason: game && game.problem || 'gone' } });
			return;
		}
		try {
			var search = sessions.get(name);
			if (m.room > 1 && big !== name) {       // a big one starts afresh, with the room to itself
				sessions.clear();
				search = null;
				big = name;
			}
			search = search || LiveSolver.start(game.program, levelOf(game, m), { state: game.compiled.state, maxMB: ROOM * (m.room || 1), part: m.part });
			keep(sessions, name, search, 2);
		} catch (e) {
			send({ type: 'result', id: m.id, key: m.key, part: m.part, result: { status: 'unknown', reason: 'failed', detail: String(e && e.message || e) } });
			return;
		}
		job = { m: m, search: search, spent: 0, told: 0 };
		turn();
	}

	function turn() {
		var j = job;
		if (!j) return;
		var before = performance.now(), done = false, failed = null;
		try { done = j.search.step(Math.min(SLICE, Math.max(1, j.m.ms - j.spent))); } catch (e) { failed = String(e && e.message || e); }
		var now = performance.now();
		j.spent += now - before;
		if (failed !== null || done || j.spent >= j.m.ms) return finish(done, failed);
		// An answer is told at once. What is left is to prove that it is the shortest.
		if (!j.won && (j.won = j.search.result().status === 'won')) {
			send({ type: 'found', id: j.m.id, key: j.m.key, part: j.m.part, result: j.search.result() });
			if (j.m.first) j.m.ms = Math.min(j.m.ms, j.spent + SLICE);   // other levels are waiting for theirs
		}
		if (now - j.told > 250) {
			j.told = now;
			var r = j.search.result();
			send({ type: 'progress', id: j.m.id, key: j.m.key, part: j.m.part, positions: r.positions, ms: j.spent });
		}
		again();
	}

	function finish(done, failed, stopped) {
		var j = job;
		job = null;
		var r = failed ? { status: 'unknown', reason: 'failed', detail: failed } : j.search.result();
		if (done || failed) sessions.delete(nameOf(j.m));
		send({ type: 'result', id: j.m.id, key: j.m.key, part: j.m.part, result: r, finished: !!done, stopped: !!stopped, spent: j.spent });
	}

	// ---- hints and shortcuts ---------------------------------------------------

	// For a level that the solver says can't be won: goes through every position again,
	// this time with every rule and every key and nothing left out, noting what never
	// moves and what is never reached, and says so in words. Only speaks when it has
	// seen them all. Returns { list, proved, won }. proved: every position was seen and
	// none wins, so nothing rests on the solver's reasoning. won: the solver was wrong,
	// and here is an answer.
	function whyNot(game, level, reason) {
		var state = game.compiled.state, program = game.program, h = level.height, none = { list: [], proved: false };
		if (program.usesMouse || program.isRealtime) return none;
		var S = level.objects.length / (level.width * h), n = level.width * h;
		var board = program.board(level.width, h), x = 12345;
		board.setRandom(function () { x = Math.imul(x, 48271) >>> 0; return x / 4294967296; });
		board.load(level.objects);
		var W = FastEngine.F, flags = 0, startWon = false;
		if ('run_rules_on_level_start' in state.metadata) {
			flags = board.turn(-1);            // the game ignores a win in this very turn, but not in the ones that `again` adds
			for (var tick = flags, times = 0; tick & W.AGAIN && !startWon; flags |= tick) {
				if (times++ >= 500) { flags |= W.LOOPED; break; }
				tick = board.turn(-1);
				startWon = !!(tick & W.WIN);
			}
		}
		if (startWon) return { list: [], proved: false, won: { status: 'won', moves: '', movesDetail: [], shortest: true, positions: 1 } };
		var first = new Int32Array(board.objects), lines = game.source.split('\n');
		var test = function (vec, all) {
			var d = vec.data;
			return all ? function (o, i) { for (var w = 0; w < S; w++) if ((o[i * S + w] & d[w]) !== d[w]) return false; return true; }
				: function (o, i) { for (var w = 0; w < S; w++) if (o[i * S + w] & d[w]) return true; return false; };
		};
		// What the rules can move at all: "all crate on target" and "all target on crate"
		// ask for the same thing, and it is always the crate that has to get somewhere.
		var info = LiveSolver.readLevel(LiveSolver.readGame(state), first, program.inputs), can = info.movers;
		var moves = function (vec) { return !!vec && Array.prototype.some.call(vec.data, function (v, i) { return v & can[i]; }); };
		var goals = state.winconditions.map(function (c) {
			var words = (lines[c[3] - 1] || '').replace(/\(.*?\)|\/\/.*$/g, '').trim().toLowerCase().split(/\s+/);
			var g = { kind: c[0], a: test(c[1], c[4]), b: test(c[2], c[5]), movesA: moves(c[1]), movesB: moves(c[2]), nameA: words[1] || 'thing', nameB: words[2] === 'on' ? words[3] : null,
				leftA: new Uint8Array(n), leftB: new Uint8Array(n), met: new Uint8Array(n), best: 0, total: 0 };
			for (var i = 0; i < n; i++) if (g.a(first, i)) g.total++;
			return g;
		});
		// More places to fill than things to fill them with: the numbers say why.
		var told = null;
		if (reason === 'too-few-targets') {
			var many = function (count, name) { return count + ' ' + name + (count === 1 || /s$/.test(name) ? '' : 's'); };
			for (var t = 0; t < goals.length; t++) {
				var g = goals[t], has = 0;
				for (var i = 0; i < n; i++) if (g.b(first, i)) has++;
				if (g.kind === 1 && g.nameB && g.total > has && !told)
					told = [{ text: 'There ' + (g.total === 1 ? 'is ' : 'are ') + many(g.total, g.nameA) + ' but ' + (has ? 'only ' : '') + (has ? many(has, g.nameB) : 'no ' + g.nameB) + ' to go with ' + (g.total === 1 ? 'it.' : 'them.'), cells: [] }];
			}
			told = told || [];
		} else if (reason !== 'all-positions-tried') told = [];     // the reason is in words already
		var seen = new Set(), queue = [first], from = [-1], by = [0], end = performance.now() + (inWorker || !told ? 700 : 150);
		seen.add(first.join());
		for (var q = 0; q < queue.length; q++) {
			if (performance.now() > end || queue.length > 60000) return { list: told || [], proved: false };
			var now = queue[q];
			queue[q] = null;
			goals.forEach(function (g) {
				var good = 0;
				for (var i = 0; i < n; i++) {
					var a = g.a(now, i), b = g.b(now, i);
					if (!a) g.leftA[i] = 1;
					if (!b) g.leftB[i] = 1;
					if (a && b) { g.met[i] = 1; good++; }
				}
				g.best = Math.max(g.best, good);
			});
			for (var k = 0; k < program.inputs.length; k++) {
				board.load(now);
				var f = board.move(program.inputs[k]);
				flags |= f;
				if (f & W.WIN) {
					if (program.usesRandom) return none;
					var path = [program.inputs[k]];
					for (var p = q; from[p] >= 0; p = from[p]) path.unshift(by[p]);
					return { list: [], proved: false, won: { status: 'won', moves: path.map(function (d) { return 'uldrx'[d]; }).join(''), movesDetail: path.map(function (d) { return { dir: d, seed: 1 }; }), shortest: true, positions: queue.length } };
				}
				if (f & (W.RESTART | W.UNDO | W.QUIT)) continue;       // goes back, or away
				var key = board.objects.join();
				if (!seen.has(key)) { seen.add(key); queue.push(new Int32Array(board.objects)); from.push(q); by.push(program.inputs[k]); }
			}
		}
		// Luck, a clock, a checkpoint, another level or a loop that was cut off: then this was not all there is.
		var proved = !program.usesRandom && !('runtime_metadata_twiddling' in state.metadata) && !(flags & (W.LOOPED | W.GOTO | W.LINK | W.QUIT | W.CHECKPOINT));
		if (told) return { list: told, proved: proved };
		var place = function (i) { return 'row ' + (i % h + 1) + ', column ' + (Math.floor(i / h) + 1); };
		var cell = function (i) { return { x: Math.floor(i / h), y: i % h }; };
		var out = [];
		goals.forEach(function (g) {
			var stuckA = [], stuckB = [], never = [], startB = 0;
			for (var i = 0; i < n; i++) {
				var a = g.a(first, i), b = g.b(first, i);
				if (g.nameB && b) startB++;
				if (a && !g.leftA[i]) {
					if (g.kind === 1 && !g.met[i]) never.push(i);
					if (g.kind === -1 && !g.nameB) stuckA.push(i);
				}
				if (g.nameB && b && !a && !g.leftB[i]) stuckB.push(i);
			}
			if (g.kind === -1) {
				if (stuckA.length) out.push({ text: 'The ' + g.nameA + ' at ' + place(stuckA[0]) + ' can never be cleared away.', cells: stuckA.map(cell) });
				return;
			}
			if (!g.nameB) return;
			var one = function (name) { return name === 'player' ? 'The player' : 'No ' + name; };
			var reached = g.met.some(Boolean), placesB = [];
			for (var k = 0; k < n; k++) if (g.b(first, k)) placesB.push(k);
			if (g.kind === 1 && never.length && g.movesA)
				out.push({ text: 'The ' + g.nameA + ' at ' + place(never[0]) + ' can never be moved from there.', cells: never.map(cell) });
			else if (g.kind === 1 && never.length && g.movesB)
				out.push({ text: one(g.nameB) + ' can ' + (g.nameB === 'player' ? 'never' : 'ever') + ' get to the ' + g.nameA + ' at ' + place(never[0]) + '.', cells: never.map(cell) });
			// Free to move, but never to where it is wanted.
			else if (!reached && g.movesA && !g.movesB && placesB.length)
				out.push({ text: one(g.nameA) + ' can ' + (g.nameA === 'player' ? 'never' : 'ever') + ' get to ' + (placesB.length > 1 ? 'any ' + g.nameB : 'the ' + g.nameB + ' at ' + place(placesB[0])) + '.', cells: placesB.map(cell) });
			// The things to be moved there, where some are stuck.
			if (g.kind === 1 && g.movesB && !g.movesA && startB <= g.total && stuckB.length && stuckB.length < 4)
				out.unshift({ text: 'The ' + g.nameB + ' at ' + place(stuckB[0]) + ' can never be moved from there.', cells: stuckB.map(cell) });
			if (g.kind !== 1) return;
			if (!never.length && g.total > 1 && g.best < g.total)
				out.push({ text: 'At best, ' + g.best + ' of the ' + g.total + ' can be done at the same time ("all ' + g.nameA + ' on ' + g.nameB + '").', cells: [] });
		});
		return { list: out.slice(0, 2), proved: proved };
	}

	function insight(m) {
		var game = games.get(m.id), out = { type: 'insight', id: m.id, key: m.key, what: m.what, list: [] };
		if (m.what === 'exercise') {
			if (game && typeof LiveExercises !== 'undefined' && LiveExercises.find(game.source)) {
				checking = { out: out, steps: tryExercise(game.source) };
				again();
				return;
			}
		} else if (m.what === 'coach') {
			if (game && typeof LiveCoach !== 'undefined' && typeof LiveExercises !== 'undefined') {
				checking = { out: out, steps: LiveCoach.steps(game.source, { compile: compileSource, FastEngine: FastEngine, exercises: LiveExercises }) };
				again();
				return;
			}
		} else if (m.what === 'explain') {
			// On the page's own thread it may only take a moment.
			if (game && typeof LiveExplain !== 'undefined') {
				try { out.list = (LiveExplain.explain(game.source, game.compiled, { compile: compileSource, budget: inWorker ? m.budget || 1500 : 120 }) || []).slice(0, 10); }
				catch (e) { out.failed = String(e && e.message || e); }
			}
		} else if (m.what === 'undo') {
			if (game && typeof LiveHistory !== 'undefined') {
				checking = { out: out, steps: LiveHistory.steps(Object.assign({ after: game.source, compile: compileSource, engine: FastEngine, solver: LiveSolver,
					errors: game.compiled.errors.map(function (e) { return e.line; }) }, m.about)) };
				again();
				return;
			}
		} else if (game && game.program && m.what === 'why') {
			try { Object.assign(out, whyNot(game, levelOf(game, m), m.result && m.result.reason)); } catch (e) { out.failed = String(e && e.message || e); }
		} else if (game && game.program && typeof LiveInsight !== 'undefined') {
			try {
				if (m.what === 'hints') out.list = LiveInsight.hints(game.program, levelOf(game, m), m.result) || [];
				else if (LiveInsight.shortcutSteps) {
					checking = { out: out, steps: LiveInsight.shortcutSteps(game.source, compileSource, m.levelIndex, m.result, { slice: SLICE }) };
					again();
					return;
				}
				else if (LiveInsight.shortcuts) out.list = LiveInsight.shortcuts(game.source, compileSource, m.levelIndex, m.result) || [];
			} catch (e) {
				out.failed = String(e && e.message || e);
			}
		}
		send(out);
	}
	// Tries a course drill's cases on the engine itself, as drills/check.js does.
	var inEngine = null;
	function tryExercise(source) {
		if (!inEngine) {
			inEngine = eval;                   // called by another name, it runs where the engine's own names are
			inEngine(LiveExercises.HOOKS);
		}
		var steps = LiveExercises.steps(source, LiveExercises.find(source), inEngine);
		return { next: function () {
			var was = unitTesting;
			try { return steps.next(); } finally { unitTesting = was; compiling = false; }
		} };
	}
	// Looking for shortcuts or for what broke it, and trying an exercise, take a while, so they go in steps and can be stopped.
	function look() {
		var c = checking;
		if (!c) return;
		var end = performance.now() + SLICE, step = null;
		try {
			do step = c.steps.next(); while (!step.done && performance.now() < end);
		} catch (e) {
			c.out.failed = String(e && e.message || e);
			step = { done: true };
		}
		if (!step.done) { again(); return; }
		checking = null;
		c.out.list = step.value || [];
		send(c.out);
	}
	function stopLooking() {
		if (!checking) return;
		checking.out.stopped = true;
		send(checking.out);
		checking = null;
	}

	function receive(m) {
		if (!m || !m.type) return;
		stopLooking();
		if (m.type === 'stop') { if (job) finish(false, null, true); return; }
		if (job) finish(false, null, true);
		if (m.type === 'game') {
			try { openGame(m); }
			catch (e) { send({ type: 'compiled', id: m.id, ok: false, levels: [], errors: [{ line: null, text: plain(e && e.message || e) }], warnings: [] }); }
		}
		else if (m.type === 'solve') solve(m);
		else if (m.type === 'insight') insight(m);
	}

	function start() {
		if (typeof FastEngine === 'undefined') missing.push('fast_engine.js');
		if (typeof LiveSolver === 'undefined') missing.push('solver.js');
		if (typeof LiveInsight === 'undefined') missing.push('insight.js');
		if (typeof LiveExplain === 'undefined') missing.push('explain.js');
		var canBuild = true;
		try { canBuild = new Function('return 7')() === 7; } catch (e) { canBuild = false; }
		if (inWorker) self.onmessage = function (e) { receive(e.data); };
		else self.addEventListener('message', function (e) { if (e.source === parent && e.data && e.data.live) receive(e.data.live); });
		send({ type: 'ready', missing: missing, canBuild: canBuild, engine: typeof loadFile === 'function' });
	}
	return { start: start };
})();

if (!self.LIVE_PRELOADED && typeof importScripts === 'function') {
	var liveBase = self.LIVE_BASE || self.location.href.replace(/live\/worker\.js.*$/, '');
	importScripts.apply(self, LIVE_FILES.map(function (f) { return liveBase + f; }));
	LIVE_OPTIONAL.forEach(function (f) {
		try { importScripts(liveBase + f); } catch (e) { /* the page works without it, and says so */ }
	});
	LiveWorker.start();
}
