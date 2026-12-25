#!/usr/bin/env node
// Builds the try-out page into build/page: node web/build-page.js id=game.txt ...
'use strict';
const fs = require('fs'), path = require('path'), { makeEngine, convert } = require('../converter/convert.js'), { FILES, defaultRoot } = require('../converter/engine.js'), { describe } = require('./describe.js');
const here = f => path.join(__dirname, f), read = f => fs.readFileSync(f, 'utf8'), out = here('../build/page'); fs.mkdirSync(out, { recursive: true });
const write = (f, s) => fs.writeFileSync(path.join(out, f), s);
for (const f of ['index.html', 'player.js', 'sheet.js', 'worker.js']) fs.copyFileSync(here(f), path.join(out, f));
write('runtime.js', 'const RUNTIME = "' + fs.readFileSync(here('../build/runtime.wasm')).toString('base64') + '";\n');
const program = here('../build/pdx-runtime/pdex.bin'); // from build-playdate.sh, which needs the SDK
write('package.js', '// converter/package.js, and the program every converted game shares (runtime/, built with the Playdate SDK).\nconst PACKAGE = (module => {\n' + read(here('../converter/package.js')).replace(/^#!.*/, '').replace(/\nif \(typeof process[^]*$/, '\n') + 'return module.exports; })({});\nconst PROGRAM = "' + (fs.existsSync(program) ? fs.readFileSync(program).toString('base64') : '') + '";\n');

// ---- the converter's own files, each wrapped the way Node wraps a module
const mine = [...fs.readdirSync(here('../converter')).filter(f => f.endsWith('.js')).map(f => here('../converter/' + f)), here('describe.js')].map(f => [path.basename(f), read(f).replace(/^#!.*/, '')]);
write('converter.js', '// Written by web/build-page.js from converter/*.js and web/describe.js: change those, not this.\nconst CONVERTER = {\n' + mine.map(([f, s]) => `// ======== ${f}\n${JSON.stringify(f)}: function (module, exports, require, Buffer, process, __dirname) {\n${s}\n},\n`).join('') + '};\n');

// ---- the PuzzleScript Next compiler: its files unchanged, one after the other in one function
// The converter reaches into it with run('code'). A page may not be allowed to
// turn text into code, so each piece is written out here as a real function.
const runs = new Set(); for (const [, s] of mine) for (const m of s.matchAll(/\brun\(\s*((['"`])(?:\\[^]|(?!\2)[^\\])*\2)\s*\)/g)) runs.add(new Function('return ' + m[1])());
const body = c => { c = c.replace(/\b__[a-z]\w*/g, 'window.$&'); try { new Function('return (' + c + '\n)'); return `return (${c});`; } catch (e) { return c; } };
const root = defaultRoot();
write('puzzlescript.js', `// PuzzleScript Next's compiler, from https://github.com/fortress-rhythm/puzzlescriptnext, MIT licence.
// Written by web/build-page.js from the files named below: change those, not this.
function puzzlescript(window) {
const { console, setTimeout, clearTimeout, setInterval, clearInterval, Event, KeyboardEvent, CustomEvent, FontFace, localStorage, navigator, document, performance, location } = window, self = window;
let exports, module, require, AudioContext, webkitAudioContext, parent, name, onmessage; // not there in Node's version either
// Rule matchers are only written here, never run: do not make them until somebody asks.
function Function(...code) { let f; return function (...a) { f = f || new globalThis.Function(...code); return f.apply(this, a); }; }
return (function () {
${FILES.map(f => `// ======== ${f}\n${read(path.join(root, f))}\n${/stringstream/.test(f) ? 'window.CodeMirror = CodeMirror; // the one global the files look up on window\n' : ''}`).join('')}
// ======== what the converter asks for
const answers = new Map([
${[...runs].map(c => `[${JSON.stringify(c)}, function () { ${body(c)} }],`).join('\n')}
]);
return code => { if (!answers.has(code)) throw new Error('build the page again: it does not know ' + code); return answers.get(code)(); };
})();
}
`);
for (const f of ['puzzlescript.js', 'converter.js', 'worker.js']) new (require('vm').Script)(read(path.join(out, f)), { filename: f }); // a slip here should stop the build, not the page

for (const a of process.argv.slice(2)) {
	const [id, file] = a.split('='), ctx = makeEngine(), r = convert(ctx, read(file)), { rules, objects, texts } = describe(ctx, r);
	write(id + '.json', JSON.stringify({ id, rules, psd: r.data.toString('base64'), objects, texts }));
}
console.log(fs.readdirSync(out).map(f => f + ' ' + fs.statSync(path.join(out, f)).size).join('\n'));
