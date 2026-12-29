// The original engine behind the same interface as FastEngine (src/js/live/README.md).
// Development only: slow, but it is the reference every answer is checked against.
//
//   const { load } = require('./original_program.js');
//   const g = load(source);          g.state, g.program, g.levels = [{index, width, height, objects}]
'use strict';
const fs = require('fs');
const path = require('path');
const { makeEngine, ROOT } = require('../lib/engine.js');

// The compiler checks tween_easing against two tables that only graphics.js has, and
// tools/lib/engine.js does not load that file. Without them it aborts on such games.
const graphics = fs.readFileSync(path.join(ROOT, 'src', 'js', 'graphics.js'), 'utf8');
const table = name => graphics.match(new RegExp(`^[ \\t]*(?:var|let|const)?[ \\t]*${name}[ \\t]*=[ \\t]*\\{[^}]*\\}`, 'm'))[0].trim().replace(/^(var|let|const)\s+/, '');

const EXTRA = `
	var ${table('EasingFunctions')}, ${table('easingAliases')};
	let __flags = 0;
	const __F = { CHANGED: 1, WIN: 2, AGAIN: 4, CANCEL: 8, RESTART: 16, CHECKPOINT: 32, UNDO: 64, GOTO: 128, LINK: 256, QUIT: 512, MESSAGE: 1024, LOOPED: 2048 };
	playSound = function () {};
	let __live = false, __gone = false;
	const __keep = { gotoLevel, gotoLink, goToTitleScreen, gotoLevelSelectScreen, goToPauseScreen, DoRestart, showTempMessage, DoWin, storage_set, DoUndo, processInput, logErrorCacheable };
	let __depth = 0;
	// Replaced only while a turn is being run for the adapter.
	gotoLevel = function (i) { if (!__live) return __keep.gotoLevel(i); __flags |= __F.GOTO; __gone = true; };
	gotoLink = function () { if (!__live) return __keep.gotoLink(); __flags |= __F.LINK; __gone = true; };
	goToTitleScreen = function () { if (!__live) return __keep.goToTitleScreen(); __flags |= __F.QUIT; __gone = true; };
	gotoLevelSelectScreen = function () { if (!__live) return __keep.gotoLevelSelectScreen(); __flags |= __F.QUIT; __gone = true; };
	goToPauseScreen = function () { if (!__live) return __keep.goToPauseScreen(); __flags |= __F.QUIT; __gone = true; };
	DoRestart = function (f) { if (!__live) return __keep.DoRestart(f); __flags |= __F.RESTART; __gone = true; };
	showTempMessage = function (m) { if (!__live) return __keep.showTempMessage(m); __flags |= __F.MESSAGE; };
	storage_set = function (k, v) { if (!__live) return __keep.storage_set(k, v); };

	processInput = function (a, b, c, d, e) { __depth++; try { return __keep.processInput(a, b, c, d, e); } finally { __depth--; } };
	// Played only where a turn is really cancelled: not when require_player_movement takes it
	// back with a cancel waiting, and not when the look-ahead for AGAIN cancels.
	tryPlayCancelSound = function () { if (__live && __depth === 1) __flags |= __F.CANCEL; };
	// The engine counts these and throws after a few hundred, which would end a long search.
	logErrorCacheable = function (a, b, c) { if (!__live) return __keep.logErrorCacheable(a, b, c); __flags |= __F.LOOPED; };

	function __board(width, height) {
		const lev = new Level(0, width, height, state.collisionLayers.length, new Int32Array(width * height * STRIDE_OBJ), '');
		const start = new Int32Array(width * height * STRIDE_OBJ);
		const use = () => {
			if (curLevel === lev) return;
			curLevel = lev; RebuildLevelArrays();
		};
		const b = {
			get objects() { return lev.objects; },
			load(a) { lev.objects.set(a); },
			setRandom(fn) { RandomGen = { uniform: fn }; b.random = fn; },
			random: Math.random,
			turn(dir, coord) {
				use();
				RandomGen = { uniform: b.random };
				start.set(lev.objects);
				__flags = 0; __gone = false; __live = true;
				backups = []; winning = false; againing = false; textMode = false; titleScreen = false;
				restarting = false; unitTesting = false; solving = false; linkStack = []; hasUsedCheckpoint = false;
				restartTarget = null; messagetext = '';
				state.metadata = state.default_metadata;
				lev.commandQueue = []; lev.commandQueueSourceRules = [];
				curLevelNo = 0;
				let q = '';
				const undo = DoUndo;
				DoUndo = function (a, b2, c, d, e) { if (e) __flags |= __F.UNDO; return undo(a, b2, c, d, e); };
				try { processInput(dir, undefined, undefined, undefined, coord); } finally { __live = false; DoUndo = undo; }
				if (winning) __flags |= __F.WIN;
				if (againing) __flags |= __F.AGAIN;
				if (hasUsedCheckpoint) __flags |= __F.CHECKPOINT;
				winning = againing = textMode = false;
				if (__gone) { lev.objects.set(start); __flags &= ~(__F.WIN | __F.AGAIN); }
				for (let i = 0; i < start.length; i++) if (start[i] !== lev.objects[i]) { __flags |= __F.CHANGED; break; }
				return __flags;
			},
			move(dir, coord) {
				let f = b.turn(dir, coord), all = f, n = 0;
				while ((f & __F.AGAIN) && n++ < 500) { f = b.turn(-1); all |= f; }
				if (f & __F.AGAIN) all |= __F.LOOPED;
				return all & ~__F.AGAIN;
			},
			won() { use(); lev.commandQueue = []; const w = winning; winning = false; const u = unitTesting; unitTesting = false; linkStack = []; checkWin(false); const r = winning; winning = w; unitTesting = u; return r; },
		};
		return b;
	}
	function __program() {
		const m = state.metadata;
		let usesRandom = false;
		for (const g of state.rules.concat(state.lateRules)) for (const r of g) {
			if (r.isRandom) usesRandom = true;
			for (const p of r.patterns) for (const c of p) if (c.replacement && (!c.replacement.randomEntityMask.iszero() || !c.replacement.randomDirMask.iszero())) usesRandom = true;
		}
		return {
			unsupported: null, state, F: __F, board: __board,
			inputs: 'noaction' in m ? [0, 1, 2, 3] : [0, 1, 2, 3, 4],
			usesRandom, usesMouse: ['mouse_left', 'mouse_right', 'mouse_clicks', 'mouse_drag', 'mouse_up', 'mouse_rup', 'mouse_rdrag'].some(k => k in m),
			isRealtime: !!m.realtime_interval,
		};
	}
`;

function compile(source) {
	const run = makeEngine(EXTRA);
	run('unitTesting = true');
	const ok = run('s => { compile(["loadLevel", 0], s); return state && !!state.rules; }')(source);
	if (!ok) return null;
	const state = run('state');
	const levels = [];
	state.levels.forEach((l, index) => {
		if (l.objects && l.objects.length) levels.push({ index, lineNumber: l.lineNumber, width: l.width, height: l.height, objects: new Int32Array(l.objects) });
	});
	return { run, state, levels, errors: run('errorCount') };
}
function load(source) {
	const g = compile(source);
	if (g) g.program = g.run('__program()');
	return g;
}
module.exports = { load, compile };
