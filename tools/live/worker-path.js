// Runs the editor's own worker (src/js/live/worker.js) inside node, with its own copy of
// the engine and its own compile, so that a check sees what a student sees.
//   const { ask } = require('./worker-path.js');  ask(source, budget) -> { list, errors, warnings }
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const JS = path.join(__dirname, '..', '..', 'src', 'js');

function makeWorker(files) {
	const out = [], world = {
		Event, MessageChannel: undefined, navigator: { deviceMemory: 8, hardwareConcurrency: 4, userAgent: '' }, setTimeout, clearTimeout, setInterval, clearInterval, performance, URL, TextEncoder, TextDecoder,
		postMessage: m => out.push(m), LIVE_BASE: '/',
		importScripts: (...list) => { for (const f of list) { const name = String(f).replace(/^\//, '').replace(/\?.*$/, ''), at = files && files[path.basename(name)] || path.join(JS, name); vm.runInContext(fs.readFileSync(at, 'utf8'), world, { filename: at }); } },
	};
	world.self = world; world.globalThis = world;
	world.addEventListener = (type, f) => { if (type === 'message') world.onmessage = f; };
	vm.createContext(world);
	vm.runInContext(fs.readFileSync(path.join(JS, 'live', 'worker.js'), 'utf8'), world, { filename: 'worker.js' });
	return { world, out, post: m => world.onmessage({ data: m }) };
}
let shared = null, id = 0;
// what the panel would be told about this game
function ask(source, budget, files) {
	const w = shared && !files ? shared : makeWorker(files);
	if (!files) shared = w;
	w.out.length = 0; id++;
	w.post({ type: 'game', id, source, rules: 'r' + id });
	const made = w.out.find(m => m.type === 'compiled') || {};
	w.post({ type: 'insight', id, what: 'explain', budget: budget || 1500, key: 'k' });
	const said = w.out.find(m => m.type === 'insight') || {};
	return { list: said.list || [], failed: said.failed, errors: made.errors || [], warnings: made.warnings || [] };
}
module.exports = { makeWorker, ask };
if (require.main === module) { const r = ask(fs.readFileSync(process.argv[2], 'utf8').replace(/\r\n?/g, '\n')); console.log(JSON.stringify(r, null, 1)); }
