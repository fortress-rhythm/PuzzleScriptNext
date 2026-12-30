#!/usr/bin/env node
// Puts the whole working editor in one folder that can be published anywhere,
// including inside a sandboxed frame: no other site is asked for anything, and
// what a sandbox refuses (dialogs, downloads, new windows, saved storage) is
// either replaced or taken out of the toolbar.
//
//   node tools/live/build-page.js [folder]
//
// The editor is editor.html in that folder, and tools/live/page/index.html is the
// cover page that frames it. The page around the editor can send
//   { type: 'open', source: '...', line: 12 }  open this game, with that line in view
//   { type: 'open', example: 'next/2048' }  or one of the examples by name
// once the editor has sent { type: 'ready' } to it.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.resolve(process.argv[2] || '/tmp/claude-0/s/725496518437/scratchpad/page');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const written = new Set();
function put(name, data) {
	const to = path.join(OUT, name);
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.writeFileSync(to, data);
	written.add(name);
}
const copy = name => put(name, fs.readFileSync(path.join(SRC, name)));

// ---- the editor page ---------------------------------------------------------

let html = read('src/editor.html').replace(/\r\n/g, '\n');
function swap(what, by) {
	const next = html.replace(what, by);
	if (next === html) throw new Error('editor.html has changed: could not find ' + what);
	html = next;
}
const ids = ['mapEditorClickLink', 'exportClickLink', 'shareClickLink'];
for (const id of ids) swap(new RegExp(`- <a id="${id}"[^\\n]*\\n`), `<a id="${id}" hidden></a>\n`);
swap(/- <a href="Documentation[^\n]*\n/, '');
swap('&nbsp;<span data-site-menu></span>&nbsp;<a href="index.html"><h2>PuzzleScript Next</h2></a>', '&nbsp;<h2>PuzzleScript Next</h2>');
swap(/<br>Please see the <a href="https:[\s\S]*?this release\.<br>\n/, '');
swap(/<script src="\.\.\/site-menu\.js"[^\n]*\n/, '');
swap(/<link rel="shortcut icon"[^\n]*\n/, '');
swap(/<!--<script[^\n]*-->\n/, '');
// Exporting is a download, which a sandbox refuses. These files do nothing else.
for (const f of ['Blob', 'FileSaver', 'buildStandalone']) swap(`<script src="js/${f}.js"></script>\n`, '');
swap('<optgroup label="Puzzlescript Next">', '<optgroup label="Workshop">\n' +
	fs.readdirSync(path.join(ROOT, 'workshop/games')).filter(f => f.endsWith('.txt')).map(f => {
		const title = (read('workshop/games/' + f).match(/^title\s+(.+)$/mi) || [, f])[1].trim();
		return `\t<option value="workshop/${f.slice(0, -4)}">${title}</option>\n`;
	}).join('') + '<optgroup label="Puzzlescript Next">');
swap('<!--___SCRIPTINSERT___-->', '<script src="js/page.js"></script>');
swap('<script src="js/live/ui.js"></script>', '<script src="js/page-loader.js"></script>\n<script src="js/live-sources.js"></script>\n<script src="js/live/ui.js"></script>');

// ---- examples ------------------------------------------------------------------

const demos = {};
for (const [, value] of html.matchAll(/<option value="([^"]+)"/g)) {
	if (value === 'load') continue;
	const file = value.startsWith('workshop/') ? 'workshop/games/' + value.slice(9) + '.txt' : 'src/demo/' + value + '.txt';
	const text = read(file).replace(/\r\n?/g, '\n');
	if (/^\s*load_images\b.*https?:/im.test(text)) console.warn('left out, it loads pictures from another site: ' + value);
	else demos[value] = text;
}
const asScript = (name, value) => `window.${name} = ${JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};\n`;

// ---- what only this page needs ---------------------------------------------------

// First of all the scripts, before anything can ask for storage or a dialog.
put('js/page.js', `(function () {
	var kept = false;
	try { localStorage.setItem('page_test', '1'); localStorage.removeItem('page_test'); kept = true; } catch (e) { /* refused */ }
	if (!kept) {
		var box = {};
		var fake = {
			getItem: function (k) { return Object.prototype.hasOwnProperty.call(box, k) ? box[k] : null; },
			setItem: function (k, v) { box[k] = String(v); },
			removeItem: function (k) { delete box[k]; },
			clear: function () { box = {}; },
		};
		Object.defineProperty(window, 'localStorage', { value: fake, configurable: true });
	}
	window.PAGE_KEEPS = kept;
	// A sandboxed frame answers no to every question without showing it.
	window.confirm = function () { return true; };
	window.alert = function (text) { if (typeof consolePrint === 'function') consolePrint(String(text), true); };
	window.prompt = function () { return null; };
	window.open = function () { return null; };
	window.saveAs = function () { consolePrint('This page can\\'t save files. Copy what you need instead.', true); };
})();
`);

// After the editor's own scripts: examples come from demos.js instead of files.
put('js/page-loader.js', `(function () {
	tryLoadFile = function (fileName, docompile, doclear) {
		var name = String(fileName).replace(/^demo\\//, '').replace(/\\.txt$/, '');
		var text = window.PAGE_DEMOS[name];
		if (text === undefined) { consoleError('That example is not part of this page.'); return; }
		var had = _editorDirty;
		loadGame(text, docompile, doclear);
		if (had) consolePrint('Your changes to the last game were replaced. Click in the code and press Ctrl+Z to get them back.', true);
	};
	document.getElementById('saveClickLink').addEventListener('click', function () {
		if (!window.PAGE_KEEPS) consolePrint('This page forgets saved games when it closes. To keep one, copy all of the code into a text file.', true);
	});
	window.addEventListener('message', function (e) {
		var m = e.data;
		if (e.source !== parent || parent === window || !m || m.type !== 'open') return;
		if (typeof m.source === 'string') loadGame(m.source.replace(/\\r\\n?/g, '\\n'));
		else if (typeof m.example === 'string') tryLoadFile(m.example);
		if (m.line > 0) {
			var at = { line: Math.min(Math.floor(m.line) - 1, editor.lastLine()), ch: 0 };
			editor.setCursor(at, null, { scroll: false });
			// Once the pane has its size and the text is measured, bring the line to the middle.
			setTimeout(function () { editor.scrollIntoView(at, Math.floor(editor.getScrollInfo().clientHeight / 2) - 20); }, 0);
		}
	});
	window.addEventListener('load', function () {
		if (parent !== window) parent.postMessage({ type: 'ready' }, '*');
	});
})();
`);
swap('<script src="js/page-loader.js"></script>', '<script src="js/demos.js"></script>\n<script src="js/page-loader.js"></script>');
put('js/demos.js', asScript('PAGE_DEMOS', demos));

// Everything the checker's workers need, as one text: a sandboxed page may only
// start a worker from text it already has.
const worker = read('src/js/live/worker.js');
const list = name => JSON.parse(worker.match(new RegExp(`var ${name} = (\\[[\\s\\S]*?\\]);`))[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
const live = list('LIVE_FILES').concat(list('LIVE_OPTIONAL').filter(f => {
	const there = fs.existsSync(path.join(SRC, 'js', f));
	if (!there) console.warn('not there yet: src/js/' + f);
	return there;
}));
put('js/live-sources.js', asScript('LIVE_SOURCES', [worker].concat(live.map(f => {
	const text = read('src/js/' + f);
	const name = { 'live/fast_engine.js': 'FastEngine', 'live/solver.js': 'LiveSolver', 'live/insight.js': 'LiveInsight', 'live/explain.js': 'LiveExplain', 'live/exercises.js': 'LiveExercises', 'live/history.js': 'LiveHistory', 'live/coach.js': 'LiveCoach' }[f];
	// One that fails to start must not take the rest with it.
	return name ? `var ${name} = (function () { try {\n${text}\nreturn ${name}; } catch (e) { return undefined; } })();` : text;
})).join('\n;\n')));

// ---- the files --------------------------------------------------------------------

put('editor.html', html);
for (const [, file] of html.matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g)) if (!written.has(file)) copy(file);
for (const f of ['js/live/worker.js'].concat(live.map(f => 'js/' + f))) if (!written.has(f)) copy(f);   // for the hidden frame
for (const f of fs.readdirSync(path.join(SRC, 'images'))) copy('images/' + f);
// A sandboxed page may not fetch a font, so it goes inside the style sheet.
const font = fs.readFileSync(path.join(SRC, 'fonts/SourceSansPro-Regular.woff')).toString('base64');
put('css/docs.css', read('src/css/docs.css').replace(/url\("\.\.\/fonts\/SourceSansPro-Regular\.woff"\) format\('woff'\),\s*url\([^)]*\) format\('truetype'\)/, `url("data:font/woff;base64,${font}") format('woff')`));

// The cover page.
const COVER = path.join(__dirname, 'page');
for (const f of ['index.html', 'status.js']) if (fs.existsSync(path.join(COVER, f))) put(f, fs.readFileSync(path.join(COVER, f)));
if (fs.existsSync(path.join(COVER, 'make-examples.js')))
	require('child_process').execFileSync(process.execPath, [path.join(COVER, 'make-examples.js'), OUT], { stdio: 'inherit' });

let files = 0, bytes = 0;
(function count(dir) {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) count(p);
		else { files++; bytes += fs.statSync(p).size; }
	}
})(OUT);
console.log(`${OUT}: ${files} files, ${(bytes / 1048576).toFixed(1)} MB, ${Object.keys(demos).length} examples`);
if (files > 200 || bytes > 30 * 1048576) { console.error('Too big to publish.'); process.exit(1); }
