// Loads the real PuzzleScript Next engine (src/js, unchanged) for command-line tools.
//
//   const { makeEngine } = require('../tools/lib/engine.js');
//   const run = makeEngine();
//   run('compile(["loadLevel", 0], src)')        evaluate code inside the engine
//   const step = run('x => processInput(x)')     fetch a function once and call it many times
//
// The engine keeps its state in about 300 global variables. Loaded into its own
// vm context, every read of one of them goes through a slow lookup, and the
// engine runs 15 to 20 times slower than it does in a browser. Here the files
// are wrapped in one function, so those globals become ordinary local variables
// and it runs at full speed. Each call to makeEngine() gives a separate copy.

'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ENGINE_FILES = [
	'src/tests/resources/wrapper.js', 'src/js/storagewrapper.js', 'src/js/globalVariables.js',
	'src/js/debug.js', 'src/js/font.js', 'src/js/rng.js', 'src/js/riffwave.js', 'src/js/sfxr.js',
	'src/js/codemirror/stringstream.js', 'src/js/colors.js', 'src/js/engine.js', 'src/js/parser.js',
	'src/js/compiler.js', 'src/js/soundbar.js',
];

const PRELUDE = `
	const __noop = () => {};
	// A DOM element that accepts anything and returns more of itself.
	const __element = () => new Proxy(function () {}, {
		get: (t, k) => k === Symbol.toPrimitive ? () => '' : __element(),
		apply: () => __element(),
		set: () => true,
	});
	const console = { log: __noop, warn: __noop, error: __noop, info: __noop, debug: __noop, trace: __noop };
	const setTimeout = __noop, clearTimeout = __noop, setInterval = __noop, clearInterval = __noop;
	const Event = class { constructor(type) { this.type = type; } };
	const KeyboardEvent = class {}, CustomEvent = class {}, Image = class { set src(v) {} }, FontFace = class { load() { return { then: () => ({ catch: __noop }) }; } };
	const localStorage = { getItem: () => null, setItem: __noop, removeItem: __noop };
	const navigator = { userAgent: 'node', platform: 'node' };
	const document = __element(), regenText = __noop, regenSpriteImages = __noop;
	const performance = { now: () => Date.now() };
	const location = { href: '', search: '' };
	const window = { console, document, localStorage, navigator, location, Event, get CodeMirror() { return CodeMirror; } };
	var xmin, xmax, ymin, ymax, j; // the engine assigns these without declaring them; as true globals they are slow
	const self = window, require = undefined, module = undefined, exports = undefined, process = undefined;
`;

// `extra` is source added after the engine's own. Declare functions there rather
// than in run(): a function declared inside run() is forgotten when it returns.
const scripts = new Map();
function makeEngine(extra = '') {
	if (!scripts.has(extra)) {
		const body = ENGINE_FILES.map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n;\n');
		scripts.set(extra, new vm.Script(`(function () {${PRELUDE}\n${body}\n;${extra}\n;return __code => eval(__code);})`, { filename: 'puzzlescript-engine.js' }));
	}
	return scripts.get(extra).runInThisContext()();
}

module.exports = { makeEngine, ENGINE_FILES, ROOT };
