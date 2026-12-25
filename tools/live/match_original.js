// The original engine, driven the way a player drives it, for tools/live/match.js.
// Nothing in the engine's own files is changed: a few of its functions are wrapped
// from outside so that what a turn did (cancel, checkpoint, ...) can be seen, and
// so that leaving the level is noted instead of done.
'use strict';
const fs = require('fs');
const path = require('path');
const { makeEngine, ROOT } = require('../lib/engine.js');

// Same bits as FastEngine.F, plus NOSAVE (the turn asked not to be stored for undo).
// Only the names have to agree.
const F = {
	CHANGED: 1, WIN: 2, AGAIN: 4, CANCEL: 8, RESTART: 16, CHECKPOINT: 32, UNDO: 64,
	GOTO: 128, LINK: 256, QUIT: 512, MESSAGE: 1024, LOOPED: 2048,
	CRASH: 1 << 21, NOSAVE: 1 << 22,
};

// The compiler checks tween_easing against two tables that only graphics.js has, and
// tools/lib/engine.js does not load that file. Without them it aborts on such games.
const graphics = fs.readFileSync(path.join(ROOT, 'src', 'js', 'graphics.js'), 'utf8');
const table = name => graphics.match(new RegExp(`^[ \\t]*(?:var|let|const)?[ \\t]*${name}[ \\t]*=[ \\t]*\\{[^}]*\\}`, 'm'))[0].trim().replace(/^(var|let|const)\s+/, '');
const EASING = `var ${table('EasingFunctions')}, ${table('easingAliases')};`;

const EXTRA = `
	${EASING}

	const __F = ${JSON.stringify(F)};
	let __flags = 0, __depth = 0, __gen = null, __trace = null, __restartIsCallers = false, __ruleHits = new Set();
	const __real = {};

	function __hook() {
		playSound = function () {};
		RNG = function () { return __gen; };
		__real.processInput = processInput;
		processInput = function (dir, dontDoWin, dontModify, bak, coord) {
			__depth++;
			try { return __real.processInput(dir, dontDoWin, dontModify, bak, coord); } finally { __depth--; }
		};
		// The queue as it stands when the last rule of the real turn (not of the
		// engine's look-ahead for AGAIN) has run.
		__real.applyRules = applyRules;
		applyRules = function (a, b, c, d, e) {
			__real.applyRules(a, b, c, d, e);
			if (__depth === 1) {
				if (curLevel.commandQueue.includes('nosave')) __flags |= __F.NOSAVE; else __flags &= ~__F.NOSAVE;
			}
		};
		const leave = bit => function () { __flags |= __depth > 1 ? __LEFT_EARLY | bit : bit; againing = false; };
		gotoLevel = leave(__F.GOTO);
		__real.gotoLink = gotoLink;
		gotoLink = leave(__F.LINK);
		goToTitleScreen = goToPauseScreen = gotoLevelSelectScreen = leave(__F.QUIT);
		// Shows the message without drawing it. __dismiss() is the player closing it.
		showTempMessage = function () { textMode = true; };
		__real.DoRestart = DoRestart;
		DoRestart = function (force) {
			if (__depth === 1) __flags |= __F.RESTART;
			if (!__restartIsCallers) __real.DoRestart(force);
		};
		__real.DoUndo = DoUndo;
		DoUndo = function (force, dups, tween, tick, forceSFX) {
			if (forceSFX) __flags |= __depth > 1 ? __LEFT_EARLY : __F.UNDO;
			__real.DoUndo(force, dups, tween, tick, forceSFX);
		};
		tryPlayCancelSound = function () { if (__depth === 1) __flags |= __F.CANCEL; };
		storage_set = function (key) { if (String(key).endsWith('_checkpoint')) __flags |= __F.CHECKPOINT; };
		logErrorCacheable = function () { __flags |= __F.LOOPED; };
		consolePrint = function (text) { if (String(text).startsWith('looped through 250')) __flags |= __F.LOOPED; };

		// Which rules did something: evidence of how much of the game was exercised.
		const applyAt = Rule.prototype.applyAt, queue = Rule.prototype.queueCommands;
		Rule.prototype.applyAt = function (a, b, c, d) {
			const did = applyAt.call(this, a, b, c, d);
			if (did) { if (!this.__hit) { this.__hit = true; __ruleHits.add(this.lineNumber); } if (__trace) __trace.push(this.lineNumber); }
			return did;
		};
		Rule.prototype.queueCommands = function () {
			if (this.commands.length) { if (!this.__hit) { this.__hit = true; __ruleHits.add(this.lineNumber); } if (__trace) __trace.push(this.lineNumber); }
			return queue.call(this);
		};
	}
	const __LEFT_EARLY = 1 << 20;	// the look-ahead for AGAIN itself undid a turn or left the level

	function __compile(source) {
		IDE = false; unitTesting = true;
		compile(['loadLevel', 0], source, 'x');
		unitTesting = false; verbose_logging = false;
		return !!(state && state.rules);
	}
	function __reset(gen) {
		__gen = gen; RandomGen = gen; __flags = 0; __depth = 0;
		winning = againing = textMode = titleScreen = restarting = solving = runrulesonlevelstart_phase = hasUsedCheckpoint = false;
		linkStack = []; backups = []; messagetext = ''; gosubTarget = -1; curlevelTarget = null;
	}
	// What update() in inputoutput.js does when the player closes a message.
	function __dismiss() {
		if (!textMode) return;
		__flags |= __F.MESSAGE;
		messagetext = ''; textMode = false;
		checkWin();
	}
	function __finish() {
		if (winning) { __flags |= __F.WIN; winning = false; againing = false; }
		if (againing) __flags |= __F.AGAIN;
		return __flags;
	}
	// The load, including the turn run_rules_on_level_start asks for.
	function __load(index, objects, gen) {
		__reset(gen);
		const own = state.levels[index].objects;
		state.levels[index].objects = objects;
		try { loadLevelFromState(state, index, 'x'); } finally { state.levels[index].objects = own; }
		__dismiss();
		return __finish();
	}
	function __turn(dir, coord, id) {
		__flags = 0;
		if (dir === 5) {	// as mouseInput() does: drop the mouse object, then run the turn
			const bak = backupLevel(), cell = curLevel.getCell(coord);
			cell.ibitset(id);
			curLevel.setCell(coord, cell);
			processInput(5, false, false, bak);
		} else processInput(dir, false, false, undefined, coord);
		__dismiss();
		return __finish();
	}
	function __undo() { __flags = 0; __real.DoUndo(false, true); return __finish(); }
	function __restart() { __flags = 0; __real.DoRestart(); __dismiss(); return __finish(); }
	function __won() {
		const q = curLevel.commandQueue, a = againing;
		curLevel.commandQueue = []; winning = false;
		checkWin();
		const won = winning;
		winning = false; againing = a; curLevel.commandQueue = q;
		return won;
	}
	function __mayDo() { return { undo: !('noundo' in state.metadata), restart: !('norestart' in state.metadata), tick: autotickinterval > 0, action: !('noaction' in state.metadata) }; }

	// ---- the original engine as a stand-in for the fast one, for the self-test ----
	function __standIn(width, height) {
		const lev = new Level(0, width, height, state.collisionLayers.length, new Int32Array(width * height * STRIDE_OBJ), '');
		let gen = { uniform: Math.random }, after = null;
		const use = () => { if (curLevel !== lev) { curLevel = lev; RebuildLevelArrays(); } };
		const LEAVE = __F.UNDO | __F.GOTO | __F.LINK | __F.QUIT;
		const run = (dir, coord, id, dontDoWin, ignoreRestart) => {
			use();
			const start = new Int32Array(lev.objects);
			__reset(gen); __restartIsCallers = true;
			restartTarget = null;
			try {
				if (dir === 5) {
					const bak = backupLevel(), cell = lev.getCell(coord);
					cell.ibitset(id); lev.setCell(coord, cell);
					processInput(5, dontDoWin, false, bak);
				} else processInput(dir, dontDoWin, false, undefined, coord);
			} catch (e) { __flags = __F.CRASH; lev.objects = start; RebuildLevelArrays(); return __flags; }
			if (textMode) { textMode = false; messagetext = ''; __flags |= __F.MESSAGE; }
			let f = __finish();
			if (f & (ignoreRestart ? LEAVE : LEAVE | __F.RESTART)) { after = lev.objects; lev.objects = start; f &= ~(__F.WIN | __F.AGAIN); }
			else for (let i = 0; i < start.length; i++) if (start[i] !== lev.objects[i]) { f |= __F.CHANGED; break; }
			againing = false;
			return f;
		};
		return {
			get objects() { return lev.objects; },
			get after() { return after; },
			load(a) { lev.objects.set(a); },
			setRandom(fn) { gen = { uniform: fn }; },
			turn(dir, coord, id) { return run(dir, coord, id, false, false); },
			start() {
				if (!('run_rules_on_level_start' in state.metadata)) return 0;
				const f = run(-1, undefined, undefined, true, false);
				return f & __F.RESTART ? run(-1, undefined, undefined, true, true) & ~__F.RESTART : f;
			},
			won() { use(); return __won(); },
		};
	}
`;

const DIRS = ['up', 'left', 'down', 'right', 'action', 'mouse object', 'left click', 'right click'];

// null when the original engine cannot load the game at all.
function loadOriginal(source) {
	const run = makeEngine(EXTRA);
	let ok = false;
	try { ok = run('__compile')(source); } catch (e) { ok = false; }
	if (!ok) return null;	// with errors but still loaded, the original lets people play it, so it is judged
	const state = run('state'), compileErrors = run('errorCount');
	run('__hook')();
	const levels = [];
	state.levels.forEach((l, index) => {
		if (l.objects && l.objects.length) levels.push({ index, lineNumber: l.lineNumber, width: l.width, height: l.height, objects: new Int32Array(l.objects) });
	});
	const ruleLines = new Set();
	for (const g of state.rules.concat(state.lateRules)) for (const r of g) ruleLines.add(r.lineNumber);
	return {
		run, state, levels, ruleLines, compileErrors,
		ruleHits: run('__ruleHits'),
		stride: run('STRIDE_OBJ'),
		runsRulesOnStart: 'run_rules_on_level_start' in state.metadata,
		load: run('__load'), turn: run('__turn'), undo: run('__undo'), restart: run('__restart'), won: run('__won'), mayDo: run('__mayDo'),
		board: run('() => curLevel.objects'),
		againing: run('() => againing'),
		trace: run('on => { const t = __trace; __trace = on ? [] : null; return t; }'),
		standIn: run('__standIn'),
	};
}

module.exports = { loadOriginal, F, DIRS };
