// The level checker's face in the editor: a note above each level in the code,
// and a small panel over the console. The work happens in worker.js.
// Nothing here touches the game being played, except Show me, which plays an
// answer in the game view because someone pressed a button.

var LiveUI = (function () {
	'use strict';

	var BASE = (function () {        // the js/ folder
		var src = document.currentScript && document.currentScript.src || '';
		return src.replace(/live\/ui\.js.*$/, '');
	})();
	var OFF_KEY = 'live_check_off';
	var TYPING_PAUSE = 300;          // ms after the last keystroke before reading the game
	var CALM_PAUSE = 1200;           // before saying something is wrong
	var CALM_PAUSE_HERE = 2500;      // the same, when the cursor is still on that line
	var FIRST_LOOK = 1500;           // ms of searching each level gets to begin with
	var SECOND_LOOK = 6000;          // then, for those not answered yet
	var CURRENT_LOOK = 12000;        // and the one being worked on
	var PROOF_LOOK = 5000;           // for finding out whether an answer is the shortest
	var PROOF_LOOK_OTHERS = 2500;    // the same, for levels nobody is looking at
	var REST = 2500;                 // no typing for this long before looking for shortcuts in other levels
	var SPLIT = true;                // may several workers search the level being worked on?
	var PROVER = 1;                  // the part of a split search that goes through every position
	var LONG_LOOK = 60000;           // each press of Keep looking
	var MOST_ROOM = 3;               // Keep looking may use this many times the usual memory
	var DOUBT = 0.5;                 // a remark on a game that runs is left unsaid when less sure than this
	var COACH = true;                // false takes "Where should I look?" out of the course exercises (coach.js)
	var EXPLAIN_LIMIT = 3000;        // an explanation still not ready after this is given up
	var SILENCE = { solve: 6000, game: 12000, insight: 20000 };   // a worker this quiet is stuck

	var on = false;
	var ed = null;                   // the CodeMirror editor
	var panel, bodyEl, stripEl, sumEl, switchEl, tellEl;
	var game = null;                 // the text as last read: { id, source, rules, status, levels, ... }
	var good = null;                 // the last one that had no problems
	var painted = null;              // the board in the level editor: { key, id, level, index }
	var paintGame = null;            // the game that board belongs to, when it isn't `game`
	var answers = new Map();         // level key -> { result, spent, final, hints, shortcuts, ... }
	var shortcuts = new Map();       // level key and the levels before it -> { list, of }
	var chips = new Map();           // place in the list of levels -> { mark, el }
	var selected = 0;                // which level the panel is about (counting playable ones)
	var nextId = 1, lastKey = 0, typeTimer = null, calmTimer = null, tickTimer = null, paintTimer = null, restTimer = null;
	var problemShown = null, problemStep = 0;
	var unfolded = '';               // the remark being read in full
	var hidden = {};                 // remarks on a working game that were waved away
	var note = '';                   // one passing line, such as what a fix did
	var hintCells = [];
	var show = null;                 // Show me, while it runs

	// ---- small helpers ---------------------------------------------------------

	function remember(key, value) {
		try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
	}
	function recall(key) {
		try { return localStorage.getItem(key); } catch (e) { return null; }
	}
	function make(tag, className, text) {
		var el = document.createElement(tag);
		if (className) el.className = className;
		if (text !== undefined) el.textContent = text;
		return el;
	}
	function count(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }

	function hash(text) {
		var h = 0x811c9dc5, g = 5381;
		for (var i = 0; i < text.length; i++) {
			var c = text.charCodeAt(i);
			h = Math.imul(h ^ c, 0x01000193);
			g = Math.imul(g, 33) + c | 0;
		}
		return (h >>> 0).toString(36) + (g >>> 0).toString(36);
	}
	// Everything a level's answer depends on besides the level: the text above
	// LEVELS, and any links between levels.
	function rulesKey(source) {
		var at = source.search(/^[ \t]*levels[ \t]*$/im);
		if (at < 0) return hash(source);
		var links = source.slice(at).match(/^[ \t]*link\b.*$/gim);
		return hash(source.slice(0, at) + (links ? links.join('\n') : ''));
	}
	// Same as levelKey in worker.js.
	function levelKey(rules, level) {
		var a = 0x811c9dc5, b = level.width * 1000 + level.height, o = level.objects;
		for (var i = 0; i < o.length; i++) {
			a = Math.imul(a ^ o[i], 0x01000193);
			b = Math.imul(b ^ (o[i] >>> 13) ^ o[i], 0x5bd1e995) + i | 0;
		}
		return rules + ':' + level.width + 'x' + level.height + ':' + (a >>> 0).toString(36) + (b >>> 0).toString(36);
	}
	function looksLikeAGame(source) {
		return /^[ \t]*(objects|rules|levels|legend)[ \t]*$/im.test(source);
	}
	function source() { return ed.getValue() + '\n'; }   // as compile() reads it

	// ---- workers ---------------------------------------------------------------

	var pool = [];                   // { port, gameId, sent, job, heard }
	var kind = null;                 // how workers are made here
	var blocked = null;              // a sentence, when they can't be
	var starting = false, startRun = 0;

	var KINDS = {
		// The ordinary way.
		url: function () { return fromWorker(new Worker(BASE + 'live/worker.js')); },
		// From a file:// page a Worker can't be opened by address, but one made
		// from text may still load the files.
		blob: function () {
			return fromText('self.LIVE_BASE=' + JSON.stringify(BASE) + ';importScripts(self.LIVE_BASE+"live/worker.js");');
		},
		// A packed page carries the files as text.
		packed: function () {
			return fromText('self.LIVE_PRELOADED=true;\n' + window.LIVE_SOURCES + '\n;LiveWorker.start();');
		},
		// No Workers at all: a hidden frame with its own copy of everything,
		// taking short turns with the page.
		frame: function () {
			var frame = make('iframe');
			frame.hidden = true;
			frame.title = 'Level checker';
			frame.setAttribute('aria-hidden', 'true');
			var files = ['live/worker.js'].concat([
				'storagewrapper.js', 'globalVariables.js', 'debug.js', 'font.js', 'rng.js', 'riffwave.js', 'sfxr.js',
				'codemirror/stringstream.js', 'colors.js', 'engine.js', 'parser.js', 'compiler.js', 'soundbar.js',
				'live/fast_engine.js', 'live/solver.js', 'live/insight.js', 'live/explain.js', 'live/exercises.js', 'live/coach.js', 'live/history.js']);
			frame.srcdoc = '<!doctype html><body><script>self.LIVE_PRELOADED=true<\/script>' +
				files.map(function (f) { return '<script src="' + BASE.replace(/"/g, '%22') + f + '"><\/script>'; }).join('') +
				'<script>LiveWorker.start()<\/script></body>';
			var port = { onmessage: null, onerror: null };
			var listen = function (e) {
				if (e.source === frame.contentWindow && e.data && e.data.live && port.onmessage) port.onmessage(e.data.live);
			};
			window.addEventListener('message', listen);
			port.post = function (m) { if (frame.contentWindow) frame.contentWindow.postMessage({ live: m }, '*'); };
			port.kill = function () { window.removeEventListener('message', listen); frame.remove(); };
			document.body.appendChild(frame);
			return port;
		},
	};
	function fromText(text) {
		var url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
		var port = fromWorker(new Worker(url));
		var kill = port.kill;
		port.kill = function () { kill(); URL.revokeObjectURL(url); };
		return port;
	}
	function fromWorker(worker) {
		var port = { onmessage: null, onerror: null };
		worker.onmessage = function (e) { if (port.onmessage) port.onmessage(e.data); };
		worker.onerror = function (e) { if (e.preventDefault) e.preventDefault(); if (port.onerror) port.onerror(e); };
		port.post = function (m) { worker.postMessage(m); };
		port.kill = function () { worker.onmessage = worker.onerror = null; worker.terminate(); };
		return port;
	}

	// Starts one worker of the given kind; calls back with it, or with null.
	function open(which, done) {
		var port, over = false, timer;
		var end = function (value) {
			if (over) return;
			over = true;
			clearTimeout(timer);
			if (!value && port) port.kill();
			done(value);
		};
		try { port = KINDS[which](); } catch (e) { end(null); return; }
		timer = setTimeout(function () { end(null); }, 15000);
		port.onerror = function () { end(null); };
		port.onmessage = function (m) { if (m.type === 'ready') end(m.engine ? { port: port, ready: m } : null); };
	}

	function startWorkers() {
		if (starting || pool.length || blocked) return;
		starting = true;
		var run = ++startRun;
		var kinds = window.LIVE_SOURCES ? ['packed', 'frame'] : location.protocol === 'file:' ? ['blob', 'frame'] : ['url', 'blob', 'frame'];
		if (typeof Worker === 'undefined') kinds = ['frame'];
		(function next() {
			var which = kinds.shift();
			if (!which) {
				starting = false;
				blocked = 'This browser is blocking the level checker, so it can\'t say which levels can be won. Everything else works as usual.';
				render();
				return;
			}
			open(which, function (made) {
				if (run !== startRun) { if (made) made.port.kill(); return; }
				if (!made) { next(); return; }
				kind = which;
				starting = false;
				if (!made.ready.canBuild) {
					made.port.kill();
					blocked = 'This page isn\'t allowed to build code as it runs, and the level checker needs that. Everything else works as usual.';
					render();
					return;
				}
				addWorker(made.port);
				var cores = navigator.hardwareConcurrency || 2;
				var more = which === 'frame' ? 0 : cores >= 6 ? 2 : cores >= 3 ? 1 : 0;
				while (more-- > 0) growPool();
				schedule();
			});
		})();
	}
	var growing = 0;                 // how many are on their way
	function growPool() {
		var run = startRun;
		growing++;
		open(kind, function (made) {
			if (run === startRun) growing--;
			if (!made) return;
			if (run !== startRun || !on) { made.port.kill(); return; }
			addWorker(made.port);
			schedule();
		});
	}
	function addWorker(port) {
		var w = { port: port, games: [], job: null, heard: Date.now() };
		port.onmessage = function (m) { w.heard = Date.now(); hear(w, m); };
		port.onerror = function () { replace(w); };
		pool.push(w);
	}
	function stopWorkers() {
		startRun++;
		growing = 0;
		starting = false;
		pool.forEach(function (w) { w.port.kill(); });
		pool = [];
	}
	// A worker that died or stopped answering: put its job down as not known, so
	// it isn't tried for ever, and start a new one.
	function replace(w) {
		var i = pool.indexOf(w);
		if (i < 0) return;
		pool.splice(i, 1);
		w.port.kill();
		var j = w.job;
		if (j && j.type === 'solve') {
			var a = answerFor(j.key);
			if (j.part) partOf(a, j.part.index).done = true;
			if (!a.result || a.result.status === 'unknown') a.result = { status: 'unknown', reason: 'stuck' };
			if (!j.part || allDone(a)) a.final = true;
		} else if (j && j.type === 'insight') {
			if (j.what === 'explain') { if (game && game.id === j.id) slowExplain = true; explained(j.id, null); }
			else if (j.what === 'exercise') { if (game && game.id === j.id) { game.tried = true; game.result = { stuck: true }; } }
			else if (j.what === 'coach') { if (game && game.id === j.id) coached(null); }
			else if (j.what === 'shortcuts') shortcuts.set(j.as, { list: [], of: answerId(j.result) });
			else if (j.what === 'undo') { if (game && game.id === j.id) game.back = { of: j.of, found: null }; }
			else answerFor(j.key)[j.what] = [];
		} else if (j && j.type === 'game' && game && game.id === j.id && game.status !== 'ok' && game.status !== 'broken') {
			// Once more before giving up: the computer may just have been busy.
			game.status = game.again ? 'stuck' : 'new';
			game.again = true;
		}
		growPool();
		render();
	}

	// ---- handing out work --------------------------------------------------------

	function answerFor(key) {
		var a = answers.get(key);
		if (!a) {
			a = { result: null, spent: 0, proof: 0, final: false, more: 0, room: 1, parts: null, hints: null, warned: [], why: null, shownHints: 0 };
			if (answers.size > 3000) answers.delete(answers.keys().next().value);
			answers.set(key, a);
		}
		return a;
	}
	function playable(g) { return g && g.levels ? g.levels.filter(function (l) { return !l.message; }) : []; }
	function currentGameOf(id) {
		return game && game.id === id ? game : paintGame && paintGame.id === id ? paintGame : null;
	}

	// The level being worked on, while it has no answer, is searched by all the
	// workers at once, each in its own way. What each of them has done so far:
	function partOf(a, index) {
		if (!a.parts) a.parts = [];
		return a.parts[index] || (a.parts[index] = { spent: 0, positions: 0, holder: null, done: false });
	}
	function partCount() { return Math.min(3, pool.length + growing); }   // a worker that is being replaced still counts
	function canSplit(a) { return SPLIT && kind !== 'frame' && partCount() > 1 && a.room === 1; }
	function allDone(a) {
		for (var k = 0; k < partCount(); k++) if (!partOf(a, k).done) return false;
		return true;
	}
	function stopParts(key, except) {
		pool.forEach(function (w) {
			if (w.job && w.job.type === 'solve' && w.job.key === key && w.job.part && w.job.part.index !== except) w.port.post({ type: 'stop' });
		});
	}
	function holderOf(j) {
		var a = answers.get(j.key);
		return j.part ? partOf(a, j.part.index).holder : a.holder;
	}
	function nameOf(j) { return j.key + (j.part ? '#' + j.part.index : ''); }

	// How long to search for next, or 0 when there is nothing more to do.
	function timeFor(a, isCurrent, everyLevelTried, spent) {
		if (spent === undefined) spent = a.spent;
		if (a.final || a.result && a.result.status === 'impossible') return 0;
		// Won, but maybe not in the fewest moves: spend a little longer on that.
		if (a.result && a.result.status === 'won') return a.result.shortest ? 0 : Math.max(0, (isCurrent ? PROOF_LOOK : PROOF_LOOK_OTHERS) - a.proof);
		if (spent < FIRST_LOOK) return FIRST_LOOK - spent;
		if (!everyLevelTried && !isCurrent) return 0;
		var most = (isCurrent ? CURRENT_LOOK : SECOND_LOOK) + a.more;
		return spent < most ? Math.min(most - spent, 5000) : 0;
	}

	// The levels before a level matter to what counts as a shortcut in it.
	function shortcutKey(levels, i) {
		var l = levels[i];
		return l.as || (l.as = l.key + '|' + (i ? hash(shortcutKey(levels, i - 1)) : written()));
	}
	// So does what the maker wrote about them: the title, the messages and the comments.
	function written() {
		return game.written || (game.written = hash((game.source.match(/^[ \t]*(title\b|message\b|\/\/|\().*$/gim) || []).join('\n')));
	}
	function answerId(r) { return r.moves + (r.shortest ? '!' : ''); }

	// All the work there is, most wanted first: a first look at every level, more
	// time for those without an answer, and only then whether answers are the shortest.
	function wanted() {
		var list = [];
		var put = function (order, type, g, key, isCurrent, more, extra) {
			list.push(Object.assign({ order: order, type: type, game: g, id: g.id, key: key, current: isCurrent, result: answers.get(key).result }, more, extra));
		};
		var add = function (g, key, isCurrent, tried, extra) {
			var a = answerFor(key), r = a.result, ms = timeFor(a, isCurrent, tried);
			if (r && r.status === 'impossible' && r.reason !== 'no-win-condition' && a.why === null)
				put(isCurrent ? 0 : 1, 'insight', g, key, isCurrent, { what: 'why' }, extra);
			var proof = r && r.status === 'won';
			if (!proof && isCurrent && canSplit(a)) {
				// Two parts start at once, the third when the explanation is out of the way.
				for (var k = 0; k < partCount(); k++) {
					var p = partOf(a, k);
					ms = p.done ? 0 : timeFor(a, isCurrent, tried, p.spent);
					if (ms) put((p.spent < FIRST_LOOK ? 0 : 2) + (k === PROVER ? 0 : k === 0 ? 0.1 : 0.6), 'solve', g, key, isCurrent, { ms: ms, first: true, part: { index: k, of: partCount() } }, extra);
				}
				return;
			}
			if (!ms) return;
			if (proof && a.parts && a.parts[PROVER] && a.parts[PROVER].done) return;     // it has no more to say
			// The one that goes through every position carries on to prove the shortest.
			if (proof && a.parts && a.parts[PROVER] && !a.parts[PROVER].done && canSplit(a)) extra = Object.assign({ part: { index: PROVER, of: partCount() } }, extra);
			put(proof ? (isCurrent ? 5 : 6) : a.spent < FIRST_LOOK ? (isCurrent ? 0 : 1) : isCurrent ? 2 : 4, 'solve', g, key, isCurrent, { ms: ms, first: !proof }, extra);
		};
		if (painted) {
			var pg = painted.game;
			if (pg.status === 'ok' || pg.status === 'new') add(pg, painted.key, true, true, { level: painted.level });
		}
		// What is wrong, or worth a look. When the game works, the level being edited comes first.
		if (game && !game.explained && (game.status === 'ok' || game.status === 'broken'))
			if (!slowExplain || game.status === 'broken' || Date.now() - lastKey > REST) list.push({ order: game.status === 'broken' ? -1 : slowExplain ? 3.5 : 0.5, type: 'insight', what: 'explain', budget: pool.length > 1 ? 1500 : 600, game: game, id: game.id, key: 'explain' + game.id, current: true });
		var about = !painted && game && game.explained && Date.now() - lastKey > REST ? whatBroke() : null;
		if (about && !(game.back && game.back.of === about.of))
			list.push({ order: 2.5, type: 'insight', what: 'undo', of: about.of, about: about, game: game, id: game.id, key: 'undo' + game.id, current: true });
		if (canCoach() && game.coach && game.coach.step && !game.coach.done)
			list.push({ order: 0.1, type: 'insight', what: 'coach', game: game, id: game.id, key: 'coach' + game.id, current: true });
		if (game && game.status === 'ok' && game.exercise && !game.tried)
			list.push({ order: 0.2, type: 'insight', what: 'exercise', game: game, id: game.id, key: 'exercise' + game.id, current: true });
		if (game && game.status === 'ok' && !game.problem) {
			var levels = playable(game);
			var tried = levels.every(function (l) { var a = answers.get(l.key); return a && (a.spent >= FIRST_LOOK || a.final || a.result && a.result.status !== 'unknown'); });
			var rested = Date.now() - lastKey > REST;
			for (var n = 0; n < levels.length; n++) {
				var i = (selected + n) % levels.length, l = levels[i], here = n === 0 && !painted;
				add(game, l.key, here, tried, { levelIndex: l.index });
				var r = answers.get(l.key).result;
				if (!r || r.status !== 'won' || !here && !rested || game.exercise) continue;
				var as = shortcutKey(levels, i), known = shortcuts.get(as);
				if (!known || known.of !== answerId(r)) put(here ? 3 : 7, 'insight', game, l.key, here, { what: 'shortcuts', as: as, levelIndex: l.index });
			}
		}
		// Two levels drawn the same share an answer: once is enough.
		var seen = {};
		return list.sort(function (a, b) { return a.order - b.order; }).filter(function (j) {
			var id = j.type + j.what + (j.as || nameOf(j));
			return seen[id] ? false : seen[id] = true;
		});
	}

	function schedule() {
		if (!on) return;
		if (!pool.length) { if (!growing) startWorkers(); return; }
		// The text that was just typed comes before anything else.
		if (game && game.status === 'new') {
			var reader = pool.find(function (w) { return !w.job; });
			if (reader) { game.status = 'reading'; giveGame(reader, game); }
			else {
				stopSolving();
				// An explanation can't be stopped, and this one is about a text that is gone.
				var old = kind !== 'frame' && !pool.some(function (w) { return canStop(w.job); }) && pool.find(function (w) { return w.job.what === 'explain'; });
				if (old) { replace(old); return; }
			}
		}
		var list = wanted(), taken = pool.map(function (w) { return w.job && w.job.key && nameOf(w.job); });
		list = list.filter(function (j) { return taken.indexOf(nameOf(j)) < 0; });
		pool.forEach(function (w) {
			if (w.job || !list.length) return;
			// A paused search carries on where it stopped, in the worker that has it.
			var i = list.findIndex(function (j) { var h = /^(ex|undo|coach)/.test(j.what) ? pool.find(function (x) { return x.games.indexOf(j.id) >= 0; }) : holderOf(j); return !h || h === w || pool.indexOf(h) < 0 || h.job; });
			if (i < 0) i = 0;
			give(w, list.splice(i, 1)[0]);
		});
		// Everyone is busy, and the level being worked on is still waiting: make room.
		if (list.length && list[0].order <= 3 && list[0].current && pool.every(function (w) { return w.job && !w.stopping; })) {
			var w = pool.find(function (x) { return canStop(x.job) && x.job.order > list[0].order; });
			if (w) { w.stopping = true; w.port.post({ type: 'stop' }); }
		}
		clearTimeout(restTimer);
		if (Date.now() - lastKey <= REST) restTimer = setTimeout(schedule, lastKey + REST + 50 - Date.now());
		if (!tickTimer) tickTimer = setInterval(tick, 500);
	}
	function giveGame(w, g) {
		w.job = { type: 'game', id: g.id };
		w.stopping = false;
		w.heard = Date.now();
		w.port.post({ type: 'game', id: g.id, source: g.source, rules: g.rules });
	}
	var slowExplain = false;         // the last one took too long: next time, wait for a quiet moment
	function give(w, j) {
		if (w.games.indexOf(j.id) < 0) { giveGame(w, j.game); return; }
		w.job = j;
		w.stopping = false;
		w.heard = Date.now();
		if (j.type === 'solve') {
			if (j.part) partOf(answerFor(j.key), j.part.index).holder = w;
			else answerFor(j.key).holder = w;
			w.port.post({ type: 'solve', id: j.id, key: j.key, ms: j.ms, first: j.first, part: j.part, room: answerFor(j.key).room, levelIndex: j.levelIndex, level: j.level });
		} else {
			w.port.post({ type: 'insight', id: j.id, key: j.key, what: j.what, budget: j.budget, levelIndex: j.levelIndex, level: j.level, result: j.result, about: j.about });
		}
	}
	function tick() {
		var now = Date.now();
		pool.slice().forEach(function (w) {
			if (w.job && now - w.heard > (w.job.what === 'explain' ? EXPLAIN_LIMIT : SILENCE[w.job.type])) replace(w);
		});
		if (pool.every(function (w) { return !w.job; })) { clearInterval(tickTimer); tickTimer = null; }
		if (panel) render();
	}
	function canStop(j) { return j.type === 'solve' || j.what === 'shortcuts' || j.what === 'undo' || j.what === 'coach'; }
	function stopSolving() {
		pool.forEach(function (w) { if (w.job && canStop(w.job)) w.port.post({ type: 'stop' }); });
	}

	function sum(a) { return a.parts.reduce(function (n, p) { return n + (p ? p.positions : 0); }, 0); }
	function hear(w, m) {
		var a;
		if (m.type === 'progress') {
			a = answerFor(m.key);
			if (m.part) partOf(a, m.part.index).positions = m.positions;
			a.positions = m.part ? sum(a) : m.positions;
			return;
		}
		if (m.type === 'compiled') {
			w.job = null;
			w.games = w.games.concat(m.id).slice(-3);
			var g = currentGameOf(m.id);
			if (g && g.status !== 'ok' && g.status !== 'broken') readGame(g, m);
		} else if (m.type === 'found') {
			// The first answer shows at once. A shorter one waits until this search
			// ends, so that the number changes once and doesn't count down.
			a = answerFor(m.key);
			if (a.result && a.result.status !== 'unknown') return;
			a.result = m.result;
			if (m.part) stopParts(m.key, PROVER);
			render();
			return;
		} else if (m.type === 'result') {
			var proving = w.job && !w.job.first;
			w.job = null;
			a = answerFor(m.key);
			var p = m.part && partOf(a, m.part.index);
			if (p) {
				p.spent += m.spent || 0;
				p.positions = m.result.positions || p.positions;
				a.spent = Math.max(a.spent, p.spent);
				a.positions = sum(a);
				if (m.result.status === 'impossible') stopParts(m.key);
				else if (m.result.status === 'won') stopParts(m.key, PROVER);
			} else a.spent += m.spent || 0;
			if (proving) a.proof += m.spent || 0;
			if (a.result === null || a.result.status === 'unknown' && (!p || m.result.status !== 'unknown' || m.part.index === PROVER)) a.result = m.result;
			else if (a.result.status === 'won' && m.result.status === 'won') {
				if (moveCount(m.result) < moveCount(a.result)) {
					a.result = m.result;
					if (!a.shownHints) a.hints = null;     // hints being read stay: they still lead to a win
				} else if (m.result.shortest) a.result.shortest = true;
			}
			var over = m.finished || !m.stopped && m.result.reason && m.result.reason !== 'time';
			if (!p) a.final = a.final || over;
			else if (over) {
				p.done = true;
				p.holder = null;
				// Only the prover's word is the last one, and not when it merely ran out of memory.
				if (m.result.status === 'impossible' || m.part.index === PROVER && (m.result.status === 'won' || m.result.reason !== 'memory')) a.final = true;
				else if (a.result.status === 'unknown' && allDone(a)) a.final = true;
			}
			if (m.finished || a.final) a.holder = null;
		} else if (m.type === 'insight') {
			var j = w.job;
			w.job = null;
			if (m.what === 'explain') { slowExplain = false; explained(m.id, m.failed ? null : m.list || []); schedule(); render(); return; }
			if (m.what === 'exercise') {
				if (game && game.id === m.id && !m.stopped) { game.tried = true; game.result = m.failed || !m.list.id ? { stuck: true } : m.list; }
				schedule();
				render();
				return;
			}
			if (m.what === 'coach') {
				if (game && game.id === m.id && !m.stopped) coached(m.failed || !m.list.id ? null : m.list);
				schedule();
				render();
				return;
			}
			if (m.what === 'undo') {
				if (game && game.id === m.id && !m.stopped && j) {
					var got = m.list && m.list.changes ? m.list : null;
					game.back = { of: j.of, found: got && Object.assign(got, { level: j.about.goal ? j.about.goal.to : -1 }) };
				}
				schedule();
				render();
				return;
			}
			a = answerFor(m.key);
			if (m.what === 'why' && m.won) {     // trying every position found a way after all
				a.result = m.won;
				a.why = a.hints = null;
				a.final = true;
			} else if (m.what === 'why') { a.why = m.list || []; a.proved = !!m.proved; }
			else if (m.what !== 'shortcuts') a[m.what] = m.list || [];
			else if (!m.stopped && j) {
				if (shortcuts.size > 3000) shortcuts.delete(shortcuts.keys().next().value);
				shortcuts.set(j.as, { list: m.list || [], of: answerId(j.result) });
				a.warned = m.list || [];
			}
		} else if (m.type === 'ready') return;
		schedule();
		render();
	}

	// ---- the text ------------------------------------------------------------------

	function typed(cm, change) {
		if (change && change.origin === 'setValue') wins = [], worked = null;      // another game
		else if (Date.now() - lastKey > CALM_PAUSE) keepWhatWorked();
		lastKey = Date.now();
		note = '';
		clearHintCells();
		clearTimeout(typeTimer);
		clearTimeout(calmTimer);
		if (!on) return;
		stopSolving();
		typeTimer = setTimeout(read, TYPING_PAUSE);
	}
	function read() {
		if (!on || !ed) return;
		var text = source();
		if (game && game.source === text) { schedule(); settle(); render(); return; }
		if (!looksLikeAGame(text)) {
			game = { id: nextId++, source: text, status: 'empty', levels: [] };
			clearChips();
			render();
			return;
		}
		game = { id: nextId++, source: text, rules: rulesKey(text), status: 'new', exercise: game && game.exercise, result: game && game.result, levels: game && game.levels || [], explanations: game && game.explanations || [], wasBroken: !!(game && (game.status === 'broken' || game.wasBroken && game.status !== 'ok')), stale: true };
		var before = said.get(hash(text));
		if (before) { game.explanations = before.slice(); game.known = true; }
		schedule();
	}
	// What the worker made of the text.
	function readGame(g, m) {
		g.status = m.ok ? 'ok' : 'broken';
		g.stale = false;
		g.problem = m.problem;
		if (g.exercise !== m.exercise) g.result = null;
		g.exercise = m.exercise;
		g.noWin = m.noWin;                       // an exercise that comes without a win condition
		g.unsupported = m.unsupported;
		g.usesRandom = m.usesRandom;
		g.usesMouse = m.usesMouse;
		g.isRealtime = m.isRealtime;
		if (m.ok) g.levels = m.levels;
		if (g !== game) return;
		if (m.ok) matchLevels(g);
		g.errors = m.errors;
		// The explanations take a little longer. Until they are here the last ones
		// stay, unless they were about a game that ran and this one doesn't, or the
		// other way round.
		if (COACH && m.ok && m.exercise) {        // one voice about an exercise that runs: the coach's, when asked
			g.explained = true;
			g.explanations = [];
			problemShown = null;
		} else if (g.known) g.explained = true;
		else if (g.wasBroken !== !m.ok) { g.explanations = []; problemShown = null; }
		if (m.ok) {
			good = g;
			followCursor();
			placeChips();
		}
		settle();
	}
	// list: null when it took too long. Then what was said last stays, as far as
	// the lines it is about are still the same.
	var said = new Map();            // a text -> its explanations, for the last few
	function explained(id, list) {
		if (!game || game.id !== id) return;
		game.explained = true;
		if (list) {
			list.forEach(function (e) { e.about = e.line ? game.source.split('\n')[e.line - 1] : undefined; });
			said.set(hash(game.source), list);
			if (said.size > 20) said.delete(said.keys().next().value);
		} else {
			var lines = game.source.split('\n');
			list = game.explanations.filter(function (e) { return !e.line || e.about !== undefined && lines[e.line - 1] === e.about; });
		}
		game.explanations = list.slice();
		if (game.status === 'broken' && !list.length) {
			game.explanations = game.errors.slice(0, 5).map(function (e) {
				return { line: e.line, title: e.line ? 'Something is wrong on line ' + e.line : 'Something is wrong in the game', text: e.text };
			});
		}
		settle();
	}
	// Decides when to say that something is wrong: once the typing has stopped
	// for a while, and later still if the cursor hasn't left that line.
	function settle() {
		clearTimeout(calmTimer);
		if (game && !game.explained) return;
		if (game && game.status === 'ok' && game.explanations) game.explanations = game.explanations.filter(function (e) { return !hidden[e.title] && !(e.confidence < DOUBT); });
		// In an exercise one thing at a time: a second note only when it is about another line the compiler refuses.
		if (game && game.status === 'broken' && game.exercise) game.explanations = game.explanations.filter(function (e, i, all) {
			return !i || e.line && e.line !== all[0].line && (game.errors || []).some(function (x) { return x.line === e.line; });
		});
		if (!game || !(game.explanations || []).length) { problemShown = null; return; }
		if (game.status !== 'ok' && game.status !== 'broken') return;
		var first = game.explanations[0];
		if (problemShown && problemShown.kind === first.kind && problemShown.title === first.title) { showProblem(); return; }
		var here = first.line && ed.hasFocus() && ed.getCursor().line === first.line - 1;
		var wait = lastKey + (here ? CALM_PAUSE_HERE : CALM_PAUSE) - Date.now();
		if (wait <= 0) showProblem();
		else calmTimer = setTimeout(function () { showProblem(); render(); }, wait);
	}
	function showProblem() {
		var first = game.explanations[0];
		if (!problemShown || problemShown.title !== first.title) problemStep = 0;
		problemShown = first;
		problemStep = Math.min(problemStep, game.explanations.length - 1);
	}

	// ---- what worked before -----------------------------------------------------------
	// For as long as the page is open: the last text that compiled with every level
	// looked at, and for each level the last one in which it could be won. Only texts
	// someone rested at count, not what a line looks like halfway through typing it.

	var worked = null;               // that text
	var wins = [];                   // by place among the levels: { source, from, count, moves }
	var winTexts = [];               // the levels that `wins` goes with, as drawn
	function levelTexts(g) {
		var lines = g.source.split('\n');
		return playable(g).map(function (l) { return lines.slice(l.lineNumber - 1, l.lineNumber - 1 + l.height).join('\n'); });
	}
	function keepWhatWorked() {
		if (!on || !game || game.status !== 'ok' || game.problem) return;
		var levels = playable(game);
		if (!levels.length || !levels.every(function (l) { var a = answers.get(l.key); return a && a.result; })) return;
		worked = game.source;
		levels.forEach(function (l, i) {
			var r = answers.get(l.key).result;
			if (r.status === 'won' && r.movesDetail) wins[i] = { source: game.source, from: i, count: levels.length, moves: r.movesDetail };
		});
		winTexts = levelTexts(game);
	}
	// Levels may have been added, taken out or moved since: keep each one's history with it.
	function matchLevels(g) {
		var now = levelTexts(g), old = winTexts, had = wins, top = 0, end = 0;
		if (worked && !muchTheSame(worked, g.source)) { worked = null; had = []; }
		while (top < now.length && top < old.length && now[top] === old[top]) top++;
		while (end < now.length - top && end < old.length - top && now[now.length - 1 - end] === old[old.length - 1 - end]) end++;
		wins = now.map(function (t, i) {
			if (i < top) return had[i];
			if (i >= now.length - end || now.length === old.length) return had[i + old.length - now.length];
			var j = old.indexOf(t);
			return j < 0 ? undefined : had[j];
		});
		winTexts = now;
	}
	function muchTheSame(a, b) {
		var lines = new Set(b.split('\n')), all = a.split('\n').filter(function (l) { return l.trim(); });
		return all.filter(function (l) { return lines.has(l); }).length >= all.length / 2;
	}
	function lost(levels, i) {
		var r = wins[i] && answers.get(levels[i].key) && answers.get(levels[i].key).result;
		return !!r && r.status === 'impossible';
	}
	// What to look into, or null: { of, before, goal, others, ... } as history.js takes it.
	function whatBroke() {
		if (game.status === 'broken') return worked && worked !== game.source && muchTheSame(worked, game.source) ? { of: 'game', before: worked, goal: null } : null;
		if (game.status !== 'ok' || game.problem) return null;
		var levels = playable(game), gone = [];
		levels.forEach(function (l, i) { if (lost(levels, i)) gone.push(i); });
		if (!gone.length) return null;
		var at = lost(levels, selected) ? selected : gone[0], was = wins[at];
		var goal = function (i) { return { from: wins[i].from, to: i, line: levels[i].lineNumber, height: levels[i].height, moves: wins[i].moves }; };
		return {
			of: 'level' + at, before: was.source, goal: goal(at), levelsNow: levels.length, levelsThen: was.count,
			others: gone.filter(function (i) { return i !== at && wins[i].count === was.count; }).map(goal),
		};
	}
	// What was found, when there is something to say about it now: { found, text, lines }.
	function whatToPutBack() {
		if (!game || painted || !textIsRead() || !game.back || !game.back.found) return null;
		var f = game.back.found, c = f.changes, about = whatBroke();
		if (!about || about.of !== game.back.of) return null;
		// A line that is still being written is not news.
		var here = ed.hasFocus() ? ed.getCursor().line + 1 : 0;
		if (c.every(function (x) { return x.before === null || !x.before.trim(); }) && c.some(function (x) { return x.line === here; })) return null;
		var row = c.every(function (x, i) { return !i || x.line - c[i - 1].line <= 1; });
		if (c.length > (row ? 12 : 3)) return null;
		var name = function (i) { return i === selected ? 'This level' : 'Level ' + (i + 1); };
		var others = f.others.filter(function (i) { return i !== f.level; }).map(function (i) { return i + 1; });
		var kinds = c.map(function (x) { return x.before === null ? 'added' : x.after === null ? 'took out' : 'changed'; });
		var said;
		if (c.length > 1 && row) said = kinds.every(function (k) { return k === 'took out'; }) ? 'took out ' + c.length + ' lines before line ' + c[0].line
			: 'changed lines ' + c[0].line + ' to ' + c[c.length - 1].line;
		else said = c.map(function (x, i) {
			return (i && kinds[i] === kinds[i - 1] ? '' : kinds[i] + ' ') + (kinds[i] === 'took out' ? 'a line before line ' : 'line ') + x.line;
		}).join(c.length === 2 ? ' and ' : ', ');
		return {
			changes: c, of: game.back.of, level: f.level,
			canPut: f.tested,
			text: (f.level < 0 ? 'This worked' : name(f.level) + ' could be won') + ' before you ' + said + '.' +
				(others.length ? ' So could level' + (others.length > 1 ? 's ' : ' ') + others.join(', ').replace(/, (\d+)$/, ' and $1') + '.' : ''),
		};
	}
	function fillBack(back, box) {
		say('live-text', back.text, box);
		var list = box.appendChild(make('div', 'live-fix'));
		back.changes.slice(0, 3).forEach(function (x) {
			var one = function (label, code) {
				var part = list.appendChild(make('div', ''));
				part.appendChild(make('span', 'live-quiet', label));
				part.appendChild(make('code', '', code.trim() ? code : '(an empty line)'));
			};
			if (x.before !== null) one(x.after === null ? 'It said ' : 'Line ' + x.line + ' was ', x.before);
			if (x.after !== null) one(x.before === null ? 'Line ' + x.line + ' is new ' : 'and is now ', x.after);
		});
		if (back.changes.length > 3) say('live-quiet', 'and ' + count(back.changes.length - 3, 'more line') + '.', list);
	}
	function backButtons(back, row, skipLine, mayHide) {
		var added = back.changes.every(function (x) { return x.before === null; }), line = back.changes[0].line;
		if (back.canPut) button(row, 'putback', added ? 'Take it out again' : 'Put it back', function () { putBack(back); });
		if (line !== skipLine) button(row, 'gotoback', 'Go to line ' + line, function () { goTo(line); });
		if (mayHide) button(row, 'meantback', 'That\'s on purpose', function () {
			forget(back);
			schedule();
			render();
		});
	}
	function forget(back) {
		if (back.level < 0) worked = null;
		// Levels still being looked at may turn out the same way: they aren't news later.
		else playable(game).forEach(function (l, i) {
			var r = answers.get(l.key) && answers.get(l.key).result;
			if (!r || r.status !== 'won') delete wins[i];
		});
		game.back = null;
	}
	// Only the lines it is about, as one step to undo.
	function putBack(back) {
		var c = back.changes;
		if (!textIsRead() || !c.every(function (x) { return x.after === null || ed.getLine(x.line - 1) === x.after; })) {
			note = 'The code has changed since. Give it a moment.';
			render();
			return;
		}
		var lines = c.map(function (x) { return x.line; });
		ed.operation(function () {
			ed.changeGeneration(true);
			c.slice().reverse().forEach(function (x) {
				var at = x.line - 1, from = { line: at, ch: 0 }, last = ed.lastLine();
				if (x.after === null) {
					if (at > last) ed.replaceRange('\n' + x.before, { line: last, ch: ed.getLine(last).length }, undefined, '+livefix');
					else ed.replaceRange(x.before + '\n', from, undefined, '+livefix');
				} else if (x.before !== null) ed.replaceRange(x.before, from, { line: at, ch: ed.getLine(at).length }, '+livefix');
				else if (at < last) ed.replaceRange('', from, { line: at + 1, ch: 0 }, '+livefix');
				else ed.replaceRange('', at ? { line: at - 1, ch: ed.getLine(at - 1).length } : from, { line: at, ch: ed.getLine(at).length }, '+livefix');
			});
			ed.changeGeneration(true);
		});
		goTo(lines[0]);
		note = (c.length > 1 ? count(c.length, 'line') + ' are' : 'Line ' + lines[0] + ' is') + (c.every(function (x) { return x.before === null; }) ? ' taken out.' : ' back as before.') + ' Undo (Ctrl+Z) takes this back.';
		problemShown = null;
		clearTimeout(typeTimer);
		read();
		drawBody('putback' + lines, function () { say('live-text', note); });
	}
	// Is a remark about one of the lines that changed?
	function sameLines(e, back) {
		var lines = back.changes.map(function (x) { return x.line; });
		return !!e && (lines.indexOf(e.line) >= 0 || !!e.fix && fixParts(e.fix).some(function (f) { return lines.indexOf(f.line) >= 0; }));
	}

	// Notes about the lines to put back come before the others.
	function thatFirst(list, back) {
		return list.filter(function (e) { return sameLines(e, back); }).concat(list.filter(function (e) { return !sameLines(e, back); }));
	}

	function textIsRead() { return game && !game.stale && game.source === source(); }

	// The playable level the cursor is in: the last one that starts at or before it.
	function followCursor() {
		var levels = playable(game);
		if (!levels.length) { selected = 0; return; }
		var line = ed.getCursor().line, found = -1;
		levels.forEach(function (l, i) { if (firstLine(i, l) - 1 <= line) found = i; });
		if (found >= 0) selected = found;
		selected = Math.min(selected, levels.length - 1);
	}
	// 0-based line of a level's first row, moving with the text as it is edited.
	function firstLine(i, level) {
		var chip = chips.get(i), at = chip && chip.mark.find();
		return at ? at.line + 1 : level.lineNumber - 1;
	}
	function cursorMoved() {
		if (!on || !game || game.status !== 'ok' && !good) { if (game && game.back) render(); return; }
		var before = selected;
		if (!painted) followCursor();
		if (before !== selected) { clearHintCells(); schedule(); render(); }
		else if (game.back) render();
	}

	// ---- the note above each level -----------------------------------------------------

	function clearChips() {
		chips.forEach(function (c) { c.mark.clear(); });
		chips.clear();
	}
	function placeChips() {
		if (!textIsRead()) return;
		var levels = playable(game);
		ed.operation(function () {
			chips.forEach(function (c, i) {
				var at = c.mark.find(), want = levels[i] && levels[i].lineNumber - 2;
				if (!at || at.line !== want) { c.mark.clear(); chips.delete(i); }
			});
			levels.forEach(function (l, i) {
				if (chips.has(i) || l.lineNumber < 2) return;
				var line = l.lineNumber - 2, el = make('span', 'live-chip');
				el.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); select(i, false); });
				var mark = ed.setBookmark({ line: line, ch: ed.getLine(line).length }, { widget: el, insertLeft: true, handleMouseEvents: false });
				chips.set(i, { mark: mark, el: el });
			});
		});
	}

	var SIGNS = { won: '\u2713', impossible: '\u2715', looking: '\u2026', unknown: '?', off: '\u2013' };

	var SEEMINGLY = 'The checker took shortcuts to work this out, so it could be wrong. If you see a way to win, trust yourself.';

	function moveCount(r) {
		var n = r.moves ? r.moves.length : r.movesDetail ? r.movesDetail.length : 0;
		return n;
	}
	// One level's state, in words: { sign, text, more }.
	function wordsFor(g, key) {
		var a = answers.get(key), r = a && a.result;
		if (g.problem || r && r.reason === 'unsupported') return cantCheck(g);
		if (r && r.status === 'won') {
			var n = moveCount(r);
			if (!n) return { sign: 'won', text: 'Already won at the start', more: 'Nothing has to be moved to win this level.' };
			return {
				sign: 'won',
				text: 'Winnable in ' + count(n, 'move') + (r.luck ? ', with luck' : ''),
				more: r.luck ? 'The rules use random, so the same moves may not work every time.'
					: r.shortest ? (n > 1 ? 'There is no shorter way.' : '') : 'There may be a shorter way.',
			};
		}
		if (r && r.reason === 'no-win-condition' && g.noWin) return { sign: 'off', text: '', goalless: true };     // as it should be: nothing to say
		if (r && r.reason === 'no-win-condition') return { sign: 'off', text: 'No way to win yet', beside: 'No way to win yet: this game has no win condition', more: 'This game has no win condition, so there is nothing to check.', goalless: true };
		if (r && r.status === 'impossible') {
			var why = {
				'no-player': 'There is no player in this level.',
				'no-moves': 'Nothing the player presses does anything in this game.',
				'needed-object-missing': 'Winning needs something that isn\'t in this level, and no rule can make it.',
				'too-few-targets': 'There are not enough places to put everything that has to be put somewhere.',
				'all-positions-tried': a.proved ? 'Every position that can be reached was tried, and none of them wins.' : 'It looked everywhere it could and found no way to win.',
			}[r.reason] || '';
			var vague = !why || r.reason === 'all-positions-tried';
			if (a.why && a.why.length) { why = a.why.map(function (w) { return w.text; }).join(' '); vague = false; }
			// Only trying every position, with nothing left out, makes it certain.
			return { sign: 'impossible', text: 'Can\'t be won' + (a.proved ? '' : ' (seemingly)'), sure: !!a.proved, pending: a.why === null, doubt: !a.proved && a.why !== null ? SEEMINGLY : '', more: why, vague: vague, cells: a.why && a.why.some(function (w) { return w.cells.length; }) };
		}
		if (!a || !a.final && busyOn(key)) {
			return {
				sign: 'looking', text: 'Still looking\u2026',
				more: a && a.positions && a.spent > 1000 ? a.positions.toLocaleString() + ' positions tried so far.' : '',
			};
		}
		// Looked everywhere it could, and there is still no telling.
		var because = {
			random: 'The rules use random, so there is no telling for certain.',
			'leaves-level': 'Some moves here jump to another level, so there is no telling for certain.',
			inexact: 'No answer was found, but some of these rules are too unusual to be certain.',
			failed: 'The checker could not work with this level.',
		}[r && r.reason];
		if (because) return { sign: 'unknown', text: 'Can\'t tell', more: because };
		var tried = (a.parts && a.positions ? a.positions.toLocaleString() + ' positions tried' : r && r.positions ? r.positions.toLocaleString() + ' positions tried' : 'Tried for a while') + ', and no answer yet.';
		if (a.final && a.room >= MOST_ROOM) return { sign: 'unknown', text: 'Not found', more: tried + ' This level is too big for the checker. It may still be winnable.' };
		return { sign: 'unknown', text: 'Not found yet', canKeep: true, more: tried + ' It may still be winnable.' };
	}
	function cantCheck(g) {
		var why = g.isRealtime ? 'This game runs on a clock, which the checker can\'t follow.'
			: g.usesMouse ? 'This game is played with the mouse, which the checker can\'t use.'
			: g.unsupported ? g.unsupported
			: g.problem === 'missing' ? 'Part of the level checker is missing from this copy of the editor.'
			: 'The checker could not work with this game.';
		return { sign: 'off', text: 'Can\'t be checked', more: why };
	}
	function busyOn(key) {
		var a = answerFor(key);
		if (pool.some(function (w) { return w.job && w.job.key === key; })) return true;
		if (!pool.length) return starting;
		return (waiting || waitingKeys())[key] || a.spent === 0 && !a.final;
	}
	// Levels with searching still to come. Worked out once for each redraw.
	var waiting = null;
	function waitingKeys() {
		var keys = {};
		wanted().forEach(function (j) { if (j.type === 'solve') keys[j.key] = true; });
		return keys;
	}

	function renderChips() {
		var broken = game && (game.status === 'broken' || game.status === 'stuck');
		var levels = playable(good && game && game.status !== 'ok' ? game : game);
		chips.forEach(function (c, i) {
			var l = levels[i];
			if (!l) return;
			var words;
			if (blocked) words = { sign: 'off', text: '' };
			else if (broken) words = problemShown ? { sign: 'off', text: 'Waiting for the problem to be fixed' } : null;
			else if (painted && painted.differs && painted.index === l.index && painted.game.status === 'ok') {
				words = wordsFor(painted.game, painted.key);
				words = { sign: words.sign, text: 'As you\'ve painted it: ' + words.text.charAt(0).toLowerCase() + words.text.slice(1) };
			}
			else if (game.status === 'ok') words = wordsFor(game, l.key);
			if (!words) return;
			// Don't flash "still looking" at someone when the answer is about to arrive.
			if (words.sign === 'looking' && c.text && Date.now() - lastKey < 700) { c.el.classList.add('live-old'); return; }
			var start = words.sign === 'won' && game.status === 'ok' && !(painted && painted.differs && painted.index === l.index) && startsWon(levels, i);
			var text = start ? SIGNS.won + ' ' + start : words.text ? tickOf(words.sign) + (words.beside || words.text) : '';
			if (!start && words.sign === 'won' && game.status === 'ok' && !(painted && painted.differs && painted.index === l.index) && loud(shortcutsOf(levels, i)).length) text += ' \u00b7 there may be a shortcut';
			c.el.classList.remove('live-old');
			if (c.text === text && c.on === (i === selected)) return;
			c.text = text;
			c.on = i === selected;
			c.el.textContent = text;
			c.el.className = 'live-chip live-' + words.sign + (c.on ? ' live-here' : '');
			c.mark.changed();
		});
	}
	// Until the check has caught up with an edit, what it said last stays.
	// None in a course exercise: its levels are given.
	function shortcutsOf(levels, i) {
		if (game && game.exercise) return [];
		var known = shortcuts.get(shortcutKey(levels, i)), a = answers.get(levels[i].key);
		return (known ? known.list : a && a.warned || []).filter(function (s) { return !hidden[shortcutName(s, i)]; });
	}
	// Not the ones that are most likely fine and only worth a remark.
	function loud(list) { return list.filter(function (s) { return !s.mild; }); }
	// What to say instead of "Winnable in 1 move" when it is won before that.
	function startsWon(levels, i) {
		if (game && game.exercise) return '';
		var known = shortcuts.get(shortcutKey(levels, i)), a = answers.get(levels[i].key);
		var s = (known ? known.list : a && a.warned || []).find(function (x) { return x.title; });
		return s ? s.title : '';
	}
	function shortcutName(s, i) { return i + s.kind + s.text.replace(/\d+/g, ''); }

	// ---- the panel -----------------------------------------------------------------------

	function build() {
		panel = make('div', 'live-panel');
		panel.id = 'livePanel';
		panel.setAttribute('role', 'region');
		panel.setAttribute('aria-label', 'Level check');
		var head = make('div', 'live-head');
		head.appendChild(make('span', 'live-name', 'Level check'));
		sumEl = make('span', 'live-sum');
		head.appendChild(sumEl);
		var helpEl = make('button', 'live-link', 'What is this?');
		helpEl.type = 'button';
		helpEl.setAttribute('aria-expanded', 'false');
		helpEl.addEventListener('click', function () {
			helpBox.hidden = !helpBox.hidden;
			helpEl.setAttribute('aria-expanded', String(!helpBox.hidden));
			helpEl.textContent = helpBox.hidden ? 'What is this?' : 'Close help';
		});
		head.appendChild(helpEl);
		var helpBox = make('ul', 'live-help');
		helpBox.hidden = true;
		[
			SIGNS.won + ' can be won.  ' + SIGNS.impossible + ' can\'t be won, whatever you do; "seemingly" means that not everything could be tried.  ' + SIGNS.looking + ' still looking.  ? no answer found, so nobody knows yet. This is about the level only: it doesn\'t say that your rules do what you meant.',
			'It keeps up as you type or paint. You don\'t have to press RUN.',
			'Hint gives away a little at a time. Show me plays the answer; any key stops it.',
			'Put this right changes the line for you. Undo (Ctrl+Z) puts it back.',
			'Worth a look, and a note about a shortcut, are only suggestions. Your game works without them.',
			'Alt+L comes here from the code, Esc goes back. On/Off turns all this off.',
		].forEach(function (t) { helpBox.appendChild(make('li', '', t)); });
		switchEl = make('button', 'live-switch');
		switchEl.type = 'button';
		switchEl.setAttribute('role', 'switch');
		switchEl.setAttribute('aria-label', 'Check levels as I work');
		switchEl.title = 'Check levels as I work';
		switchEl.addEventListener('click', function () { setOn(!on); });
		head.appendChild(switchEl);
		stripEl = make('div', 'live-strip');
		stripEl.setAttribute('role', 'group');
		stripEl.setAttribute('aria-label', 'Levels. Use the arrow keys.');
		stripEl.addEventListener('keydown', function (e) {    // one stop for Tab, arrows within
			var last = stripEl.children.length - 1;
			var to = { ArrowRight: selected + 1, ArrowDown: selected + 1, ArrowLeft: selected - 1, ArrowUp: selected - 1, Home: 0, End: last }[e.key];
			if (to === undefined) return;
			e.preventDefault();
			select(Math.max(0, Math.min(last, to)), true);
			if (stripEl.children[selected]) stripEl.children[selected].focus();
		});
		bodyEl = make('div', 'live-body');
		tellEl = make('span', 'live-spoken');
		tellEl.setAttribute('role', 'status');
		head.appendChild(tellEl);
		panel.appendChild(head);
		panel.appendChild(helpBox);
		panel.appendChild(stripEl);
		panel.appendChild(bodyEl);
		// The game listens for keys on the whole page. Keys pressed here are for here.
		['keydown', 'keyup'].forEach(function (type) {
			panel.addEventListener(type, function (e) {
				e.stopPropagation();
				if (type === 'keydown' && e.key === 'Escape') { if (show) stopShow(); ed.focus(); }
			});
		});
		var lower = document.getElementById('lowerarea');
		lower.parentNode.insertBefore(panel, lower);
		var fit = function () { lower.style.top = (30 + panel.offsetHeight) + 'px'; };
		if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe(panel);
		else setInterval(fit, 1000);
		fit();
	}

	var toldNews = '';
	var lastBody = '', lastStrip = '';
	function render() {
		if (!panel) return;
		var levels = playable(game);
		switchEl.setAttribute('aria-checked', String(on));
		switchEl.textContent = on ? 'On' : 'Off';
		panel.classList.toggle('live-off', !on);
		if (!on) {
			setText(sumEl, 'Off');
			stripEl.hidden = true;
			drawBody('off', function () {});
			return;
		}
		waiting = waitingKeys();
		if (ed) ed.operation(renderChips);
		panel.classList.toggle('live-coached', !!(canCoach() && game.coach && game.coach.step));
		panel.classList.toggle('live-tracing', !!game && /^\s*(verbose_logging|debug)\b/im.test(game.source.split(/^\s*OBJECTS\s*$/im)[0]));
		setText(sumEl, summary(levels));
		renderStrip(levels);
		renderBody(levels);
		waiting = null;
		tell(levels);
	}
	// For screen readers: the news about the level being worked on, once it is known.
	function tell(levels) {
		if (show || blocked || !game || painted && painted.game.status !== 'ok') return;
		var text = '';
		var help = !painted && canCoach() && game.coach && game.coach.step ? coachWords(game.coach) : '';
		if (help && help !== toldHelp) { toldHelp = help; setText(tellEl, help); return; }
		if (!help) toldHelp = '';
		if (game.status === 'broken' && problemShown) text = problemShown.title + (whatToPutBack() ? '. ' + whatToPutBack().text : '');
		else if (painted || game.status === 'ok' && levels[selected]) {
			var target = painted || { game: game, key: levels[selected].key };
			var w = wordsFor(target.game, target.key), a = answers.get(target.key);
			if (w.sign === 'looking' || w.pending) return;
			// The number may drop while a shorter way is looked for: that isn't news.
			var news = target.key + w.sign + (a && a.shownHints) + !!problemShown + !!whatToPutBack() + (game.exercise && game.result ? exerciseWords(false) : '');
			if (news === toldNews) return;
			toldNews = news;
			text = 'Level ' + (selected + 1) + (painted && painted.differs ? ', as painted' : '') + ': ' + w.text;
			if (!w.text) text = '';
			var said = problemShown && !painted ? remarks(levels) : null;
			if (said && said.lead) text = said.list[0].title + '. ' + text;
			if (game.exercise && !painted && game.result) text = 'Exercise check: ' + exerciseWords(false) + ' ' + text;
			if (whatToPutBack()) text += '. ' + whatToPutBack().text;
			if (a && a.hints && a.shownHints) text = 'Hint ' + a.shownHints + ': ' + a.hints[a.shownHints - 1].text;
		} else return;
		if (game.status === 'broken') toldNews = '';
		setText(tellEl, text);
	}
	function setText(el, text) { if (el.textContent !== text) el.textContent = el === sumEl ? el.title = text : text; }

	function summary(levels) {
		if (blocked || !game || game.status === 'empty') return '';
		if (problemShown && game.status === 'broken') return count(game.explanations.length, 'thing') + ' to fix';
		if (!levels.length || game.status !== 'ok' || game.problem) return '';
		var n = { won: 0, impossible: 0, looking: 0, unknown: 0, off: 0 };
		var doubt = false;
		levels.forEach(function (l) { var w = wordsFor(game, l.key); n[w.sign]++; if (w.sign === 'impossible' && !w.sure) doubt = true; });
		var parts = [];
		if (levels.every(function (l) { return wordsFor(game, l.key).goalless; })) return game.noWin ? '' : 'No win condition yet';
		if (n.won) parts.push(n.won === levels.length ? (n.won === 1 ? '' : 'All ' + n.won + ' levels can be won') : n.won + ' can be won');
		if (n.impossible && levels.length > 1) parts.push(n.impossible === levels.length && n.impossible > 1 ? (doubt ? 'Seemingly none' : 'None') + ' of the ' + n.impossible + ' levels can be won' : n.impossible + (doubt ? ' seemingly' : '') + ' can\'t' + (n.won ? '' : ' be won'));
		if (n.unknown) parts.push(n.unknown + ' not found yet');
		if (n.looking) parts.push(n.looking + ' still looking');
		return parts.filter(Boolean).join(', ');
	}

	function renderStrip(levels) {
		var hide = levels.length < 2 || blocked || game.status !== 'ok' || !!game.problem;
		stripEl.hidden = hide;
		if (hide) { lastStrip = ''; return; }
		var parts = levels.map(function (l, i) {
			var w = wordsFor(game, l.key);
			return { n: i + 1, sign: w.sign, text: w.text, on: i === selected };
		});
		var now = JSON.stringify(parts);
		if (now === lastStrip) return;
		lastStrip = now;
		var focused = Array.prototype.indexOf.call(stripEl.children, document.activeElement);
		while (stripEl.children.length > parts.length) stripEl.lastChild.remove();
		parts.forEach(function (p, i) {
			var b = stripEl.children[i];
			if (!b) {
				b = make('button', '');
				b.type = 'button';
				b.addEventListener('click', function () { select(i, true); });
				stripEl.appendChild(b);
			}
			b.className = 'live-' + p.sign + (p.on ? ' live-on' : '');
			b.textContent = p.n + ' ' + SIGNS[p.sign];
			b.title = 'Level ' + p.n + ': ' + p.text;
			b.setAttribute('aria-label', b.title);
			b.setAttribute('aria-pressed', String(p.on));
			b.tabIndex = p.on ? 0 : -1;
		});
		if (focused >= 0 && stripEl.children[focused]) stripEl.children[focused].focus();
	}

	// Redraws the body only when what it says has changed, and keeps the focus.
	function drawBody(signature, fill) {
		if (signature === lastBody) return;
		lastBody = signature;
		var act = bodyEl.contains(document.activeElement) && document.activeElement.dataset.act;
		bodyEl.textContent = '';
		fill();
		if (act) {
			var again = bodyEl.querySelector('[data-act="' + act + '"]') || bodyEl.querySelector('button');
			if (again) again.focus();
		}
	}
	function say(className, text, parent) { return (parent || bodyEl).appendChild(make('p', className, text)); }
	function button(row, act, text, run, main) {
		var b = make('button', 'live-btn' + (main ? ' live-main' : ''), text);
		b.type = 'button';
		b.dataset.act = act;
		b.addEventListener('click', run);
		row.appendChild(b);
		return b;
	}

	function renderBody(levels) {
		if (show) {
			drawBody('show' + show.text, function () {
				say('live-line', show.text);
				var row = bodyEl.appendChild(make('div', 'live-row'));
				button(row, 'stop', 'Stop', stopShow, true);
			});
			return;
		}
		if (blocked) { drawBody('blocked', function () { say('live-quiet', blocked); }); return; }
		if (!game || game.status === 'empty') {
			drawBody('empty', function () { say('live-quiet', 'Open or write a game, and each level will say here whether it can be won.'); });
			return;
		}
		if (game.status === 'stuck') {
			var last = game.explanations || [];
			drawBody('stuck' + (last.length ? problemSignature(last) : ''), function () {
				say('live-quiet', 'Reading this game took too long, so its levels weren\'t checked. Change anything to try again.');
				if (last.length) fillProblem(last, true, true);
			});
			return;
		}
		if (problemShown && !painted && game.status !== 'ok') {
			var broken = game.explanations;
			var undo = whatToPutBack();
			if (undo) broken = thatFirst(broken, undo);
			var same = undo && sameLines(broken[problemStep] || broken[0], undo);
			if (broken.length) drawBody('problem' + (game.exercise || '') + problemSignature(broken) + JSON.stringify(undo), function () {
				if (game.exercise) fillExercise(true);
				if (undo && !same) {
					var box = bodyEl.appendChild(make('div', 'live-lead'));
					fillBack(undo, box);
					backButtons(undo, box.appendChild(make('div', 'live-row')), 0, true);
				}
				fillProblem(broken, false, false, same && undo);
			});
			return;
		}
		else if (game.status !== 'ok' && !painted) {
			// Reading, or broken a moment ago: leave what was there.
			if (!bodyEl.childNodes.length) say('live-quiet', 'Reading the game\u2026');
			return;
		}
		var target = painted ? { game: painted.game, key: painted.key } : levels[selected] && { game: game, key: levels[selected].key };
		if (!target) { drawBody('none' + JSON.stringify([game.exercise, game.result, exerciseOpen, canCoach(), game.coach]), function () { if (game.exercise) fillExercise(false); say('live-quiet', 'There are no levels to check yet.'); }); return; }
		renderLevel(target, levels);
	}

	// ---- the course's exercises ----

	var exerciseOpen = true;         // the small boards
	var KEY_NAMES = { U: 'up', D: 'down', L: 'left', R: 'right', X: 'X', Z: 'undo', T: 'wait' };
	function exerciseWords(waiting) {
		var r = game.result;
		if (waiting) return 'This waits until the problem below is put right.';
		if (!r) return 'Trying it out\u2026';
		if (r.stuck) return 'Trying it out took too long. A rule may be going round and round.';
		if (!r.started) return 'Not started yet. Write or change the rules, and this will show what works and what doesn\'t yet.';
		if (r.more) return 'Nearly there. This doesn\'t work yet: ' + r.more.name + '.';
		if (!r.first) {
			var now = levelNews();
			if (now.stuck.length) return 'Everything we check works, but level' + (now.stuck.length > 1 ? 's ' : ' ') + now.stuck.map(function (i) { return i + 1; }).join(', ').replace(/, (\d+)$/, ' and $1') +
				(now.sure ? ' can\'t be won, so something is still wrong.' : ' can\'t be won (seemingly), so something may still be wrong.');
			if (now.looking) return 'Everything it asks for works. Checking the level' + (playable(game).length > 1 ? 's' : '') + '\u2026';
			return SIGNS.won + ' This exercise is done: everything it asks for works.';
		}
		// No total: "6 of 7" sounds as if one thing were left, and there may be more.
		return (r.passed ? count(r.passed, 'thing') + (r.passed > 1 ? ' work' : ' works') + ' so far. ' : '') + 'This doesn\'t work yet: ' + r.first.name + '.';
	}
	// The checks may miss something, so before an exercise is called done its levels have a say too: which are proved
	// unwinnable, and is one still being looked at? A level with no answer, or with no win condition to meet, is no objection.
	function levelNews() {
		var all = playable(game).map(function (l) { return wordsFor(game, l.key); }), stuck = [];
		all.forEach(function (w, i) { if (w.sign === 'impossible' && !w.pending) stuck.push(i); });
		return { stuck: stuck, sure: stuck.some(function (i) { return all[i].sure; }), looking: all.some(function (w) { return w.sign === 'looking' || w.pending; }) };
	}
	function checksPass() { var r = game.result; return !!r && !!r.started && !r.stuck && !failing(r); }
	function exerciseDone() { if (!checksPass()) return false; var now = levelNews(); return !now.stuck.length && !now.looking; }
	// The sign before a level's words. No tick in an exercise that isn't done: it reads as "finished".
	function tickOf(sign) { return sign === 'won' && game && game.exercise && !exerciseDone() ? '' : SIGNS[sign] + ' '; }
	// The check to work on: one of the drill's own, or, once those pass, one more thing the task asks for.
	function failing(r) { return r.first || r.more; }
	// How far a course exercise is, and the first thing that doesn't work.
	function fillExercise(waiting) {
		var r = game.result, box = bodyEl.appendChild(make('div', 'live-exercise'));
		var line = box.appendChild(make('p', 'live-line' + (!waiting && exerciseDone() ? ' live-won' : '')));
		line.appendChild(make('span', 'live-quiet', 'Exercise check  '));
		line.appendChild(make('span', 'live-say', exerciseWords(waiting)));
		var stuck = !waiting && checksPass() ? levelNews().stuck : [];
		if (stuck.length && stuck.indexOf(selected) < 0) {     // the reason stands with the level: go there
			line.appendChild(document.createTextNode('  '));
			button(line, 'stucklevel', 'Go to level ' + (stuck[0] + 1), function () { select(stuck[0], true); });
		}
		if (waiting || !r || !r.started || !failing(r)) return;
		var mine = canCoach(), c0 = mine && game.coach;
		line.appendChild(document.createTextNode('  '));
		button(line, 'exercise', exerciseOpen ? 'Less' : 'More', function () { exerciseOpen = !exerciseOpen; render(); }).setAttribute('aria-expanded', String(exerciseOpen));
		if (mine && !(c0 && c0.step)) {
			line.appendChild(document.createTextNode(' '));
			button(line, 'coach', 'Where should I look?', function () { askCoach(); });
		}
		// What the coach says comes first, then the boards it marks, then the rest: so both are in sight in a small window.
		var coach = c0 && c0.step ? c0 : null, own = coach && coach.said && coach.said.say;
		if (own) say('live-text live-hint', own.lead, box);
		if (exerciseOpen) fillCheck(r, box, own && (!coach.said.about || coach.said.about.name === failing(r).name) ? own.marks : null);
		if (coach) fillCoach(coach, box);
	}
	// The first check that doesn't work, drawn out.
	// marks: squares the coach talks about: [{ board: 'start' | 'expect' | 'got', row, col, what }], counted from 1.
	function fillCheck(r, box, marks) {
		var c = failing(r), map = typeof c.expect !== 'string';
		if (!c.shown) { say('live-text', /compile/.test(c.why) ? 'The small level for this can\'t be read with your OBJECTS and LEGEND. Keep the ones the exercise came with; you can add to them.' : 'This one could not be tried out.', box); return; }
		var keys = c.keys.toUpperCase().replace(/ /g, '').split('').map(function (k) { return KEY_NAMES[k] || k; });
		if (!map) say('live-text', c.expect === 'win' ? 'This small level should be won now, but it isn\'t.' : 'This small level should not be won yet, but it is.', box);
		var row = box.appendChild(make('div', 'live-maps'));
		[[keys.length ? 'Start, then press ' + keys.join(', ') : 'Start', c.map], map && ['It should become', c.expect], [c.shown.join() === c.map.join() ? 'With your rules nothing changes' : 'With your rules it becomes', c.shown]].forEach(function (m, i) {
			if (!m) return;
			var one = row.appendChild(make('div', ''));
			say('live-quiet', m[0], one);
			drawBoard(m[1], (marks || []).filter(function (x) { return x.board === ['start', 'expect', 'got'][i]; }), one);
		});
		if (c.shown.join('').indexOf('?') >= 0) say('live-quiet', '? is a square with something, or a mix of things, that has no letter in your LEGEND.', box);
	}

	function drawBoard(rows, marks, box) {
		var pre = box.appendChild(make('pre', '')), told = [];
		rows.forEach(function (text, y) {
			if (y) pre.appendChild(document.createTextNode('\n'));
			var from = 0;
			for (var x = 0; x < text.length; x++) {
				var here = marks.filter(function (m) { return m.row === y + 1 && m.col === x + 1; });
				if (!here.length) continue;
				pre.appendChild(document.createTextNode(text.slice(from, x)));
				var what = here.map(function (m) { return m.what; }).filter(Boolean).join('; ');
				pre.appendChild(make('mark', '', text[x])).title = what;
				told.push('row ' + (y + 1) + ', column ' + (x + 1) + (what ? ': ' + what : ''));
				from = x + 1;
			}
			pre.appendChild(document.createTextNode(text.slice(from)));
		});
		if (told.length) box.appendChild(make('span', 'live-spoken', 'Marked: ' + told.join('. ') + '.'));
	}

	// ---- where to look in an exercise ----
	// Only when asked, and one step at a time: where, then why, then the change.
	// game.coach: { step, done, said }. A changed text is another game, so it starts afresh.

	var toldHelp = '';
	var NO_IDEA = 'It\'s hard to say where to look this time. Read the task at the top of the file once more, or ask your teacher.';
	function canCoach() {
		return COACH && !!game && game.status === 'ok' && !!game.exercise && !!game.tried && !!game.result && !!game.result.started && !!failing(game.result);
	}
	function askCoach() {
		if (!canCoach()) return;
		if (!game.coach) game.coach = { step: 0, done: false, said: null };
		game.coach.step = 1;
		exerciseOpen = true;
		schedule();
		render();
	}
	// said: what coach.js found, or null when it can't tell.
	function coached(said) {
		if (!game.coach) return;
		game.coach.done = true;
		game.coach.said = said && said.begun ? said : null;
	}
	// What there is to show, in order: 'where', then 'more' and 'change' when it has them.
	function coachSteps(said) {
		return ['where'].concat(said && said.hints[1] ? 'more' : [], said && said.all && said.after && said.kind !== 'trace' ? 'change' : []);
	}
	// The words of the step just asked for, for screen readers.
	function coachWords(c) {
		if (!c.done) return 'Looking through your rules\u2026';
		if (!c.said) return NO_IDEA;
		var now = coachSteps(c.said)[c.step - 1];
		if (now !== 'change') return c.said.hints[now === 'more' ? 1 : 0];
		return 'It says: ' + c.said.before + (c.said.afterKind === 'line' ? '. It could be: ' : '. What to try: ') + c.said.after;
	}
	function fillCoach(c, box) {
		var steps = coachSteps(c.said), open = steps.slice(0, c.step);
		var part = box.appendChild(make('div', 'live-coach')), s = c.said, row = make('div', 'live-row');
		if (!c.done) say('live-quiet', 'Looking through your rules\u2026', part);
		else if (!s) say('live-text', NO_IDEA, part);
		else {
			if (s.kind === 'line' && s.about && s.why !== 'where' && s.about.name !== failing(game.result).name) say('live-quiet', 'About this one: ' + s.about.name + '.', part);
			if (!s.say) say('live-text live-hint', s.hints[0], part);
			else if ((s.say.steps || []).length === 1) say('live-text', s.say.steps[0], part);
			else if ((s.say.steps || []).length) {
				var ol = part.appendChild(make('ol', 'live-steps'));
				s.say.steps.forEach(function (t) { ol.appendChild(make('li', '', t)); });
			}
			if (open.indexOf('more') >= 0) say('live-text', s.hints[1], part);
			if (open.indexOf('change') >= 0) {
				var fix = part.appendChild(make('div', 'live-fix'));
				var one = function (label, code) {
					var p = fix.appendChild(make('div', ''));
					p.appendChild(make('span', 'live-quiet', label));
					if (code) p.appendChild(make('code', '', code));
				};
				one('Line ' + s.line + ' says ', s.before);
				// A line as it could be, or advice in words. Only to read: nobody's rules are changed for them.
				if (s.afterKind === 'line') one('It could be ', s.after);
				else say('live-text', 'What to try: ' + s.after, part);
			}
			if (s.kind === 'line' && !s.all) say('live-quiet', 'There may be more to do after this.', part);
			if (s.line) button(row, 'coachline', 'Go to line ' + s.line, function () { goTo(s.line); });
		}
		// One button in the same place for the next step, so that the keyboard stays on it.
		var over = c.done && c.step >= steps.length;
		var b = button(row, 'coach', !c.done ? 'Looking\u2026' : over ? 'Hide this' : steps[c.step] === 'more' ? 'Tell me more' : 'Show me the change', function () {
			if (!c.done) return;
			c.step = over ? 0 : c.step + 1;
			render();
		});
		if (!c.done) b.setAttribute('aria-disabled', 'true');
		part.appendChild(row);
	}

	function problemSignature(list) {
		var e = list[problemStep] || list[0];
		return JSON.stringify([e.line, e.title, e.text, e.fix, problemStep, list.length, note, unfolded]);
	}
	// What there is to say about a game that runs: { list, lead }. lead: the first
	// one is the real news, because it is why no level can be won, or because the
	// rule does nothing at all. What a level's own reason already says is left out.
	function remarks(levels) {
		var won = 0, no = 0;
		levels.forEach(function (l) {
			var res = answers.get(l.key) && answers.get(l.key).result;
			if (res && res.status === 'won') won++;
			if (res && res.status === 'impossible' && res.reason !== 'no-win-condition') no++;
		});
		var list = game.explanations.filter(function (e) {
			if (e.kind === 'no-win' && levels.some(function (l) { return wordsFor(game, l.key).goalless; })) return false;   // the level says it
			var l = levelAt(levels, e.line);
			if (e.kind === 'already-won') return !levels.some(function (x, i) { return (l === x || levels.length === 1) && startsWon(levels, i); });   // the level says it
			if (!/^level-/.test(e.kind || '')) return true;
			return !(l && wordsFor(game, l.key).sign === 'impossible');
		});
		var at = list.findIndex(function (e) {
			if (!(e.confidence >= 0.5) || /^level-/.test(e.kind || '')) return false;
			return levels.length && no === levels.length || !won && /^(rule-nothing|no-arrow-left|no-arrow-right)$/.test(e.kind);
		});
		if (at > 0) list.unshift(list.splice(at, 1)[0]);
		return { list: list, lead: at >= 0 };
	}
	// The explainer's reason why a level can't be won, when it has one and is fairly sure.
	function ownReason(levels, i) {
		return game.explanations.find(function (e) { return /^level-(stuck|count|no-player|split|joined)$/.test(e.kind || '') && !(e.confidence < 0.5) && levelAt(levels, e.line) === levels[i]; });
	}
	function levelAt(levels, line) {
		return levels.find(function (l) { return line >= l.lineNumber && line < l.lineNumber + l.height; });
	}
	// What is wrong, or, when the game works all the same, what may be worth a
	// look: one quiet line until someone asks for more.
	// back: what to put back, when it is about the same line.
	function fillProblem(list, gentle, runs, back) {
		var e = list[problemStep] || list[0];
		var box = bodyEl.appendChild(make('div', gentle ? 'live-aside' : runs ? 'live-lead' : ''));
		var line = box.appendChild(make('p', 'live-line'));
		if (gentle) line.appendChild(make('span', 'live-quiet', 'Worth a look  '));
		line.appendChild(make('span', 'live-say', e.title || 'Something is wrong'));
		if (gentle && unfolded !== e.title) {    // one quiet line until someone asks
			line.appendChild(document.createTextNode('  '));
			button(line, 'more', 'More', function () { unfolded = e.title; render(); }).setAttribute('aria-expanded', 'false');
			return;
		}
		if (e.text) say('live-text', e.text, box);
		if (e.fix && e.fix.after !== undefined) {
			var fix = box.appendChild(make('div', 'live-fix'));
			fixParts(e.fix).forEach(function (f, i) {
				var part = fix.appendChild(make('div', '')), gone = f.after === null;
				part.appendChild(make('span', 'live-quiet', (i ? 'and line ' : 'Line ') + f.line + (gone ? ' would be taken out: ' : ' would become ')));
				part.appendChild(make('code', '', gone ? f.before || '' : f.after === '' ? '(an empty line)' : f.after));
			});
		}
		if (back) fillBack(back, box);
		var row = box.appendChild(make('div', 'live-row'));
		if (e.fix && e.fix.after !== undefined) button(row, 'fix', 'Put this right', function () { putRight(e.fix); }, true);
		if (e.line) button(row, 'goto', 'Go to line ' + e.line, function () { goTo(e.line); });
		(e.related || []).filter(function (x) { return x.line && x.line !== e.line; }).slice(0, 2).forEach(function (x, i) {
			button(row, 'related' + i, 'See line ' + x.line + (x.text ? ': ' + x.text : ''), function () { goTo(x.line); });
		});
		if (back) backButtons(back, row, e.line, !runs);
		if (runs) button(row, 'hide', 'That\'s on purpose', function () { hidden[e.title] = true; if (back) forget(back); problemStep = 0; problemShown = null; settle(); render(); });
		if (list.length > 1) {
			button(row, 'next', problemStep + 1 < list.length ? 'Next' : 'Back to the first', function () {
				problemStep = (problemStep + 1) % list.length;
				render();
			});
			row.appendChild(make('span', 'live-quiet', (problemStep + 1) + ' of ' + list.length));
		}
		if (note && !gentle) say('live-quiet', note, box);
	}

	function renderLevel(target, levels) {
		var w = wordsFor(target.game, target.key), a = answerFor(target.key), r = a.result;
		var won = r && r.status === 'won' && moveCount(r) > 0;
		var name = 'Level ' + (selected + 1) + (painted && painted.differs ? ', as painted' : '');
		var shown = a.hints ? a.hints.slice(0, a.shownHints) : [];
		var canUse = painted && painted.differs && placeForPainting();
		var warn = painted || !won && !(r && r.status === 'won') ? [] : shortcutsOf(levels, selected);
		var start = !painted && r && r.status === 'won' && startsWon(levels, selected);
		if (start) {
			w.text = start;
			w.more = '';
			// The explainer knows which condition it is, and why it is already true.
			var why = game.explanations.find(function (e) { return e.kind === 'already-won' && (levels.length === 1 || levelAt(levels, e.line) === levels[selected]); });
			if (why) warn = warn.map(function (x) { return x.title ? Object.assign({}, x, { said: why.text }) : x; });
		}
		var said = problemShown && !painted && game.status === 'ok' ? remarks(levels) : { list: [] };
		var own = !painted && w.sign === 'impossible' && ownReason(levels, selected);    // the explainer may know better why this level is stuck
		if (own) {
			w.more = own.title + '. ' + own.text;
			if (w.cells) w.cells = a.why.some(function (x) { return x.cells.some(function (c) { return levels[selected].lineNumber + c.y === own.line; }); });
		}
		var back = whatToPutBack();
		// A remark about the line that broke it says why: then that leads.
		if (back) said.list = thatFirst(said.list, back);
		var about = back && sameLines(said.list[problemStep] || said.list[0], back);
		if (about) said.lead = true;
		var exercise = !painted && game.status === 'ok' && game.exercise;
		var sig = JSON.stringify([name, w, back, shown.length, a.hints && a.hints.length, a.waitingHint, canUse ? 1 : 0, warn, note, levels.length, said.lead, said.list.length ? problemSignature(said.list) : 0, exercise && [exerciseWords(false), game.result, exerciseOpen, canCoach(), game.coach]]);
		drawBody(sig, function () {
			if (exercise) fillExercise(false);
			if (said.lead) fillProblem(said.list, false, true, about && back);
			var line = make('p', 'live-line live-' + w.sign);
			if (w.text) bodyEl.appendChild(line);
			line.appendChild(make('span', 'live-quiet', name + '  '));
			// Until the exercise is done, this is not the news.
			var aside = exercise && !exerciseDone() && !(checksPass() && w.sign === 'impossible');
			if (aside) line.className = 'live-line live-minor';
			line.appendChild(make('span', aside ? 'live-quiet' : 'live-say', tickOf(w.sign) + w.text));
			if (w.more && !loud(warn).length) say('live-text', w.more);
			if (w.doubt) say('live-quiet', w.doubt);
			if (back && !about) fillBack(back, bodyEl);
			warn.slice(0, 2).forEach(function (s) { say(s.mild ? 'live-quiet' : 'live-warn', s.said || s.text); });
			if (shown.length) {
				var ol = bodyEl.appendChild(make('ol', 'live-hints'));
				shown.forEach(function (h) { ol.appendChild(make('li', '', h.text)); });
			}
			var row = make('div', 'live-row');
			if (won) {
				var left = a.hints === null || a.shownHints < a.hints.length;
				var b = button(row, 'hint', a.waitingHint ? 'Thinking\u2026' : !left ? 'No more hints' : a.shownHints ? 'Next hint' : 'Hint', function () { hint(target); });
				if (!left || a.waitingHint) b.setAttribute('aria-disabled', 'true');
				button(row, 'show', 'Show me', function () { startShow(target); });
				var s = warn.find(function (x) { return !x.mild && !x.title && /^[uldrx.]+$/.test(x.moves); });
				if (s) button(row, 'shortcut', 'Show the shortcut', function () { startShow(target, s.moves); });
			}
			var spots = [].concat.apply([], warn.map(function (x) { return x.cells || []; }));
			if (spots.length) button(row, 'spots', 'Show where', function () { markCells(target, spots, true); });
			if (warn.length) button(row, 'meant', 'That\'s on purpose', function () {
				warn.forEach(function (x) { hidden[shortcutName(x, selected)] = true; });
				clearHintCells();
				render();
			});
			if (w.cells && !painted) button(row, 'where', 'Show where', function () {
				markCells(target, [].concat.apply([], a.why.map(function (x) { return x.cells; })), true);
			});
			if (back && !about) backButtons(back, row, 0, true);
			if (w.canKeep) button(row, 'keep', 'Keep looking', function () { keepLooking(a); });
			if (w.sign === 'looking' && a.more) button(row, 'enough', 'Stop looking', function () { a.more = 0; stopSolving(); render(); });
			if (canUse) button(row, 'use', 'Put it in my code', usePainting, true);
			if (row.childNodes.length) bodyEl.appendChild(row);
			if (note) say('live-quiet', note);
			if (said.list.length && !said.lead) fillProblem(said.list, true, true);
		});
	}

	// ---- what the buttons do ----------------------------------------------------------------

	function keepLooking(a) {
		// What stopped it was the memory it may use, or a hang: start afresh with more room.
		if (a.final) { a.final = false; a.room = MOST_ROOM; a.holder = null; a.parts = null; }
		a.more = a.spent + LONG_LOOK;
		schedule();
		render();
	}
	function goTo(line) {
		var at = Math.min(line - 1, ed.lastLine());
		ed.setCursor({ line: at, ch: 0 });
		ed.scrollIntoView({ line: at, ch: 0 }, 80);
		ed.focus();
	}
	function select(i, scroll) {
		var l = playable(game)[i];
		if (!l) return;
		note = '';
		clearHintCells();
		if (scroll) {
			var line = firstLine(i, l);
			ed.setCursor({ line: Math.min(line, ed.lastLine()), ch: 0 }, null, { scroll: false });
			ed.scrollIntoView({ from: { line: Math.max(0, line - 1), ch: 0 }, to: { line: Math.min(ed.lastLine(), line + l.height), ch: 0 } }, 20);
		}
		selected = i;
		schedule();
		render();
	}
	// The lines a correction changes, top to bottom.
	function fixParts(fix) {
		return [fix].concat(fix.more || []).sort(function (a, b) { return a.line - b.line; });
	}
	function putRight(fix) {
		var parts = fixParts(fix);
		var ready = parts.every(function (f) {
			var now = ed.getLine(f.line - 1);
			return now !== undefined && (f.before === undefined || f.before === null || now.trim() === String(f.before).trim());
		});
		if (!ready) {
			note = (parts.length > 1 ? 'Those lines have' : 'That line has') + ' changed since. Give it a moment.';
			render();
			return;
		}
		// All line numbers are from before the change, so go from the bottom up, as one step to undo.
		ed.operation(function () {
			ed.changeGeneration(true);
			parts.slice().reverse().forEach(function (f) {
				var line = f.line - 1, from = { line: line, ch: 0 }, to = { line: line, ch: ed.getLine(line).length };
				if (f.after === null) {
					if (line < ed.lastLine()) to = { line: line + 1, ch: 0 };
					else if (line > 0) from = { line: line - 1, ch: ed.getLine(line - 1).length };
				}
				ed.replaceRange(f.after === null ? '' : f.after, from, to, '+livefix');
			});
			ed.changeGeneration(true);
		});
		goTo(fix.line);
		note = parts.length > 1 ? 'Lines ' + parts.map(function (f) { return f.line; }).join(' and ') + ' are changed. Undo (Ctrl+Z) puts them back.'
			: 'Line ' + fix.line + (fix.after === null ? ' is taken out.' : ' is changed.') + ' Undo (Ctrl+Z) puts it back.';
		problemShown = null;
		clearTimeout(typeTimer);
		read();
		drawBody('fixed' + fix.line, function () { say('live-text', note); });
	}

	function hint(target) {
		var a = answerFor(target.key);
		if (a.waitingHint) return;
		if (a.hints) {
			if (a.shownHints < a.hints.length) a.shownHints++;
			markHint(target, a);
			render();
			return;
		}
		a.waitingHint = true;
		render();
		var w = pool.find(function (x) { return !x.job && x.games.indexOf(target.game.id) >= 0; }) || pool[0];
		var ask = function () {
			var job = { type: 'insight', what: 'hints', id: target.game.id, game: target.game, key: target.key, result: a.result };
			if (painted && painted.key === target.key) job.level = painted.level;
			else job.levelIndex = playable(game)[selected].index;
			return job;
		};
		var tries = 0;
		(function wait() {
			if (!on || pool.indexOf(w) < 0) w = pool[0];
			if (!w || ++tries > 200) { a.waitingHint = false; a.hints = []; render(); return; }
			if (a.hints) {
				a.waitingHint = false;
				a.shownHints = Math.min(1, a.hints.length);
				if (!a.hints.length) note = 'No hint for this one. Show me plays the answer.';
				markHint(target, a);
				render();
				return;
			}
			if (!w.job) give(w, ask());
			else if (canStop(w.job)) w.port.post({ type: 'stop' });
			setTimeout(wait, 40);
		})();
	}
	// Outlines the squares a hint is about, on the level in the code.
	function markHint(target, a) {
		var h = a.hints && a.hints[a.shownHints - 1];
		markCells(target, h && h.cells || []);
	}
	function markCells(target, cells, scroll) {
		clearHintCells();
		if (!cells.length || painted || !textIsRead()) return;
		var l = playable(game)[selected];
		if (!l || l.key !== target.key) return;
		var top = firstLine(selected, l);
		if (scroll) ed.scrollIntoView({ from: { line: Math.max(0, top - 1), ch: 0 }, to: { line: Math.min(ed.lastLine(), top + l.height), ch: 0 } }, 20);
		cells.forEach(function (c) {
			var x = c.x, y = c.y;
			if (typeof c === 'number') { x = Math.floor(c / l.height); y = c % l.height; }
			else if (Array.isArray(c)) { x = c[0]; y = c[1]; }
			hintCells.push(ed.markText({ line: top + y, ch: x }, { line: top + y, ch: x + 1 }, { className: 'live-cell' }));
		});
	}
	function clearHintCells() {
		hintCells.forEach(function (m) { m.clear(); });
		hintCells = [];
	}

	// ---- Show me: plays an answer in the game view with the real engine ------------------------

	function startShow(target, moves) {
		if (show) stopShow();
		var a = answerFor(target.key), r = a.result, steps;
		if (moves === undefined && r.movesDetail) steps = r.movesDetail.slice();
		else steps = (typeof moves === 'string' ? moves : r.moves).split('').map(function (c) { return { dir: 'uldrx'.indexOf(c) }; });
		var from = null;
		if (painted && painted.key === target.key) {
			from = { board: backupLevel(), restart: restartTarget };
			levelEditorOpened = false;
			restoreLevel(from.board);
			backups = [];
		} else {
			var l = playable(game)[selected];
			compile(['loadLevel', l.index]);
			if (textMode) return;
		}
		winning = false;
		show = { steps: steps, at: 0, from: from, level: curLevelNo, text: '', next: performance.now() + 600, luck: !!r.luck, target: lastDownTarget, won: false, clock: autotickinterval };
		autotickinterval = 0;
		lastDownTarget = canvas;
		canvasResize();
		document.addEventListener('keydown', showKey, true);
		document.getElementById('gameCanvas').addEventListener('mousedown', stopShow, true);
		var me = show;
		(function frame() {
			if (show !== me) return;
			stepShow(performance.now());
			if (show === me) requestAnimationFrame(frame);
		})();
		render();
	}
	// Gives random rules the same luck the search had (makeRandom in solver.js),
	// so that a lucky answer plays out as it was found.
	function sameLuck(seed) {
		var x = (Math.imul(seed, 0x9e3779b1) ^ 0x5bd1e995) | 1;
		RandomGen = { uniform: function () {
			x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
			return (x >>> 0) / 4294967296;
		} };
	}
	function showText(s) {
		var t = s.won ? 'Won in ' + count(s.steps.length, 'move') + '.'
			: s.at >= s.steps.length && s.ended ? (s.luck ? 'Not won this time: luck is involved.' : 'That didn\'t win this time.')
			: 'Move ' + s.at + ' of ' + s.steps.length;
		if (t !== s.text) { s.text = t; render(); }
	}
	function stepShow(now) {
		var s = show;
		// Reaching the end would load the next level after half a second. Hold it here.
		if (winning) { winning = false; s.won = true; }
		if (textMode) {                     // a message from the rules: let it be read, then go on
			if (!s.message) { s.message = now + 1500; return; }
			if (now < s.message) return;
			messagetext = '';
			textMode = false;
			titleScreen = false;
			quittingMessageScreen = false;
			s.message = 0;
			canvasResize();
			return;
		}
		if (againing || isTweening && now < s.next + 500 || now < s.next) return;
		if (s.won || s.at >= s.steps.length) {
			if (!s.ended) { s.ended = true; s.next = now + 1800; showText(s); return; }
			stopShow();
			return;
		}
		var m = s.steps[s.at++];
		if (m.seed !== undefined) sameLuck(m.seed);
		if (m.button) {
			var at = m.y + m.x * curLevel.height, right = m.button === 'right';
			if (m.dir === 5) {
				mouseInput(right ? state.rmbID : state.lmbID, at);
				var up = right ? state.rmbupID : state.lmbupID;
				if (!winning && up !== undefined && up >= 0) mouseInput(up, at);
			} else mouseInput(right ? -2 : -1, at);
		} else processInput(m.dir);
		redraw();
		s.next = now + Math.max(120, Math.min(280, 9000 / s.steps.length));
		showText(s);
	}
	function showKey(e) {
		if (panel.contains(e.target)) return;
		stopShow();
		if (!ed.hasFocus()) { e.preventDefault(); e.stopPropagation(); }
	}
	function stopShow() {
		var s = show;
		if (!s) return;
		show = null;
		document.removeEventListener('keydown', showKey, true);
		document.getElementById('gameCanvas').removeEventListener('mousedown', stopShow, true);
		winning = false;
		againing = false;
		messagetext = '';
		autotickinterval = s.clock;
		RandomGen = new RNG(String(Math.random()));
		lastDownTarget = s.target;
		if (s.from) {
			textMode = false;
			restoreLevel(s.from.board);
			restartTarget = s.from.restart;
			levelEditorOpened = true;
		} else if (state.levels[s.level]) {
			textMode = false;
			loadLevelFromState(state, s.level);
		}
		backups = [];
		canvasResize();
		render();
	}

	// ---- the level editor ---------------------------------------------------------------------------

	// The level editor paints straight onto the running game's board and has no
	// event to listen for, so look at the board a few times a second while it's open.
	var paintLast = '', paintSince = 0, paintTold = '';
	function watchPainting() {
		if (!on || show) return;
		var open = levelEditorOpened && !textMode && curLevel && curLevel.objects && curLevel.objects.length && typeof compiledText === 'string';
		if (!open) {
			if (painted) { painted = null; paintLast = ''; note = ''; schedule(); render(); }
			return;
		}
		var g = game && game.source === compiledText && game.status !== 'empty' ? game : paintGame && paintGame.source === compiledText ? paintGame : null;
		if (!g) g = paintGame = { id: nextId++, source: compiledText, rules: rulesKey(compiledText), status: 'new', levels: [] };
		var key = levelKey(g.rules, curLevel);
		if (key !== paintLast) { paintLast = key; paintSince = Date.now(); if (painted) stopSolving(); return; }
		if (painted && painted.key === key && painted.game === g || Date.now() - paintSince < 200) return;
		var from = state.levels[curLevelNo];
		painted = {
			key: key, game: g, index: curLevelNo,
			level: { width: curLevel.width, height: curLevel.height, objects: new Int32Array(curLevel.objects) },
			differs: !from || !from.objects || levelKey(g.rules, from) !== key,
		};
		var l = playable(game).findIndex(function (x) { return x.index === curLevelNo; });
		if (l >= 0) selected = l;
		if (paintTold !== key) { paintTold = key; note = ''; }
		schedule();
		render();
	}

	// Where the painted level is in the code, if the code can still be trusted
	// to have it: { top, height }.
	function placeForPainting() {
		if (!textIsRead() || game.status !== 'ok' || !state.levels[curLevelNo]) return null;
		var i = playable(game).findIndex(function (l) { return l.index === curLevelNo; });
		var l = playable(game)[i], from = state.levels[curLevelNo];
		if (!l || l.width !== from.width || l.height !== from.height) return null;
		return { top: firstLine(i, l), height: l.height };
	}
	// Writes the painted board over the level in the code, as one undoable edit.
	// Squares that still match keep the character they had.
	function usePainting() {
		var place = placeForPainting();
		if (!place) return;
		var bg = state.layerMasks[state.backgroundlayer], masks = [];
		var bitsOf = function (name) {
			var glyph = state.glyphDict[name], mask = new BitVec(STRIDE_OBJ);
			if (!glyph) return null;
			glyph.forEach(function (id) { if (id >= 0) mask.ibitset(id); });
			return mask;
		};
		Object.keys(state.glyphDict).forEach(function (name) {
			if (name.length !== 1) return;
			var all = bitsOf(name), some = all.clone();
			some.iclear(bg);
			masks.push([name, some, all]);
		});
		var rows = [], kept = place.height === curLevel.height;
		for (var y = 0; y < curLevel.height; y++) {
			var row = '', old = kept ? ed.getLine(place.top + y) || '' : '';
			for (var x = 0; x < curLevel.width; x++) {
				var cell = curLevel.getCell(y + x * curLevel.height), ch = old.charAt(x).toLowerCase(), had = ch && bitsOf(ch), same = false;
				if (had && old.length === curLevel.width) {
					var now = cell.clone();
					if (!bg.anyBitsInCommon(had)) now.iclear(bg);
					same = now.equals(had);
				}
				row += same ? old.charAt(x) : matchGlyph(cell, masks);
			}
			rows.push(row);
		}
		var last = place.top + place.height - 1;
		ed.replaceRange(rows.join('\n'), { line: place.top, ch: 0 }, { line: last, ch: ed.getLine(last).length }, '+livepaint');
		state.levels[curLevelNo] = Object.assign(state.levels[curLevelNo].clone(), {
			width: curLevel.width, height: curLevel.height, n_tiles: curLevel.n_tiles, objects: new Int32Array(curLevel.objects),
		});
		painted.differs = false;
		clearTimeout(typeTimer);
		read();
		note = 'Your code now has this level.';
		render();
	}

	// ---- on and off -----------------------------------------------------------------------------------

	function setOn(want) {
		if (on === want) return;
		on = want;
		remember(OFF_KEY, on ? null : '1');
		if (on) {
			blocked = null;
			game = null;
			paintTimer = setInterval(watchPainting, 150);
			read();
		} else {
			if (show) stopShow();
			clearInterval(paintTimer);
			clearInterval(tickTimer);
			clearTimeout(typeTimer);
			clearTimeout(calmTimer);
			clearTimeout(restTimer);
			tickTimer = null;
			stopWorkers();
			clearChips();
			clearHintCells();
			painted = paintGame = problemShown = null;
			answers.forEach(function (a) { a.holder = null; a.waitingHint = false; if (a.parts) a.parts.forEach(function (p) { p.holder = null; }); });
		}
		render();
	}

	function start() {
		ed = window.editor;
		if (!ed || !ed.setBookmark || !document.getElementById('lowerarea')) return;
		build();
		ed.on('change', typed);
		ed.on('cursorActivity', cursorMoved);
		// Keys pressed in the code are for the code and not the game, however the
		// focus got there (the game goes by the last mouse click, or the last RUN).
		ed.getWrapperElement().addEventListener('keydown', function () {
			if (!show && lastDownTarget === canvas) lastDownTarget = ed.getWrapperElement();
		}, true);
		document.addEventListener('keydown', function (e) {   // Alt+L goes from the code to the panel
			if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyL') {
				var b = bodyEl.querySelector('button') || switchEl;
				b.focus();
				e.preventDefault();
				e.stopPropagation();
			}
		}, true);
		if (recall(OFF_KEY) === '1') render();
		else setOn(true);
	}
	start();

	return {
		setOn: setOn,
		// For tests and the curious.
		look: function () {
			var levels = playable(game);
			return {
				on: on, kind: kind, workers: pool.length, blocked: blocked, status: game && game.status, selected: selected,
				read: !!textIsRead(), showing: show ? show.at : null,
				explained: !!game && !!game.explained, exercise: game && game.exercise ? { id: game.exercise, tried: !!game.tried, result: game.result, coach: game.coach || null } : null,
				notes: (game && game.explanations || []).map(function (e) { return e.line; }), errorLines: (game && game.errors || []).map(function (e) { return e.line; }),
				problem: problemShown && Object.assign({}, problemShown),
				painted: painted && { words: wordsFor(painted.game, painted.key), differs: painted.differs },
				beside: Array.from(chips.values()).map(function (c) { var at = c.mark.find(); return { line: at ? at.line + 2 : 0, text: c.text || '' }; }),
				levels: levels.map(function (l, i) { return Object.assign({ warnings: shortcutsOf(levels, i), key: l.key, line: l.lineNumber, result: answers.get(l.key) && answers.get(l.key).result }, wordsFor(game, l.key)); }),
			};
		},
	};
})();
