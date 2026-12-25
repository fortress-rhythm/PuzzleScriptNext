// Loads the real PuzzleScript Next engine (unmodified, from a checkout) into a
// Node vm context. Used by the converter to compile games, and by the tests as
// the reference to compare the Playdate runtime against.
'use strict';
const vm = require('vm'), fs = require('fs'), path = require('path');

const FILES = [
	'src/tests/resources/wrapper.js', 'src/js/storagewrapper.js', 'src/js/globalVariables.js',
	'src/js/debug.js', 'src/js/font.js', 'src/js/rng.js', 'src/js/riffwave.js', 'src/js/sfxr.js',
	'src/js/codemirror/stringstream.js', 'src/js/colors.js', 'src/js/engine.js', 'src/js/parser.js',
	'src/js/compiler.js', 'src/js/soundbar.js',
];

function defaultRoot() {
	const r = process.env.PSNEXT || path.join(__dirname, '..', '..');
	if (!fs.existsSync(path.join(r, FILES[0]))) throw new Error('PuzzleScript Next not found: set PSNEXT to a checkout');
	return r;
}

function makeEngine(root = defaultRoot()) {
	const noop = () => {};
	const element = () => new Proxy(function () {}, {
		get: (t, k) => k === Symbol.toPrimitive ? () => '' : element(),
		apply: () => element(), set: () => true,
	});
	const store = {};
	const ctx = {
		console: { log: noop, warn: noop, error: noop, info: noop, debug: noop, trace: noop },
		setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop,
		Event: class { constructor(type) { this.type = type; } },
		KeyboardEvent: class {}, CustomEvent: class {},
		FontFace: class { load() { return { then() { return { catch() {} }; } }; } },
		localStorage: { getItem: k => k in store ? store[k] : null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
		navigator: { userAgent: 'node', platform: 'node' },
		document: element(), performance: { now: () => 0 },
		location: { href: '', search: '' }, URLSearchParams,
	};
	ctx.window = ctx; ctx.self = ctx;
	vm.createContext(ctx);
	for (const f of FILES) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
	ctx.run = code => vm.runInContext(code, ctx);
	// the compiler checks tween_easing against a table that lives with the drawing code
	const g = fs.readFileSync(path.join(root, 'src/js/graphics.js'), 'utf8'), at = g.indexOf('function easingFunction('); if (at >= 0) ctx.run(g.slice(at));
	ctx.run('function clamp(number,min,max){return Math.min(Math.max(number,min),max);}'); // from inputoutput.js: smoothscreen with a speed
	ctx.run('canvasResize=function(){};redraw=function(){};regenSpriteImages=function(){};');
	return ctx;
}

// Compile a game. Returns { state, errors } where state is the engine's own
// compiled form; nothing about the rules is re-parsed on our side.
function compile(ctx, src) {
	ctx.__src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n';
	ctx.run(`unitTesting=true;errorStrings=[];errorStringsOnly=[];errorCount=0;solvedSections=[];curlevelTarget=null;linkStack=[];
		curLevelNo=0;hasUsedCheckpoint=false;winning=false;
		__state=compile(["none"],__src,"seed");`);
	const errors = ctx.run('errorCount') > 0 ? ctx.run('errorStringsOnly').map(s => String(s).replace(/<[^>]*>/g, '')) : [];
	return { state: ctx.__state, errors };
}
module.exports = { makeEngine, compile, FILES, defaultRoot };
