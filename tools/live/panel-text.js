#!/usr/bin/env node
// Prints what the level checker's panel shows for a game, and the notes beside its
// levels, as plain text. For someone working without a screen.
//
//   node tools/live/panel-text.js game.txt [--level N] [--hint K] [--press "Next"]
//
//   --level N    put the cursor in level N (1 is the first; messages don't count)
//   --hint K     press Hint K times
//   --press B    press a button of the panel by its name: More (opens all that is folded), Next, Show where,
//                What is this?, Where should I look?, Tell me more, Show me the change.
//                Can be given more than once
//
// It opens the real editor in Chromium, loads the game, waits 3 seconds and reads the
// page, so it can't differ from what a student sees. Runs wait for each other.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { read, command, stop } = require('./student-file.js');
let playwright;
try { playwright = require('playwright'); }
catch (e) { playwright = require(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')); }

const SRC = path.join(__dirname, '..', '..', 'src'), PORT = 8067;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const MAY_PRESS = ['More', 'Next', 'Back to the first', 'Show where', 'What is this?', 'Where should I look?', 'Tell me more', 'Show me the change'];
const usage = 'node tools/live/panel-text.js game.txt [--level N] [--hint K] [--press "Next"]';
const { file, options } = command(usage, { level: 'number', hint: 'number', press: 'list' });
const game = read(file);
for (const p of options.press || []) if (!MAY_PRESS.includes(p)) stop('--press takes one of: ' + MAY_PRESS.join(', ') + '.');
const sleep = ms => new Promise(done => setTimeout(done, ms));

// Serves the editor. Only one run can hold the port, which makes the others wait.
async function serve() {
	const server = http.createServer((q, r) => {
		const f = path.join(SRC, path.normalize(decodeURIComponent(q.url.split('?')[0])));
		if (!f.startsWith(SRC + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
		r.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream');
		r.end(fs.readFileSync(f));
	});
	for (const end = Date.now() + 240000; Date.now() < end; await sleep(200 + Math.random() * 300)) {
		const ok = await new Promise(done => { server.once('error', () => done(false)); server.listen(PORT, '127.0.0.1', () => { server.removeAllListeners('error'); done(true); }); });
		if (ok) return server;
		server.removeAllListeners('error');
		server.removeAllListeners('listening');
	}
	stop('Another run has been busy for 4 minutes. Try again.');
}

// The panel as text: a line for each line, buttons in [square brackets].
function panelText() {
	const lines = [];
	const walk = (el, out) => {
		for (const n of el.childNodes) {
			if (n.nodeType === 3) { out.push(n.textContent); continue; }
			if (n.nodeType !== 1 || n.hidden || n.classList.contains('live-spoken')) continue;
			if (n.tagName === 'BUTTON') out.push('[' + n.textContent.trim() + (n.getAttribute('aria-disabled') ? ' (greyed out)' : '') + '] ');
			else walk(n, out);
		}
		return out;
	};
	const add = el => { const t = walk(el, []).join('').replace(/\s+/g, ' ').trim(); if (t) lines.push(t); };
	const block = el => {
		if (el.hidden) return;
		if (el.tagName === 'PRE') el.textContent.split('\n').forEach(r => lines.push('    ' + r));
		else if (el.tagName === 'OL') [...el.children].forEach((li, i) => lines.push((i + 1) + '. ' + li.textContent));
		else if (el.tagName === 'UL') [...el.children].forEach(li => lines.push('- ' + li.textContent));
		else if ([...el.children].some(c => /^(P|DIV|OL|UL|PRE)$/.test(c.tagName))) [...el.children].forEach(block);
		else add(el);
	};
	const p = document.getElementById('livePanel');
	const sum = p.querySelector('.live-sum').textContent;
	if (sum) lines.push(sum + '.');
	block(p.querySelector('.live-help'));
	block(p.querySelector('.live-body'));
	return lines;
}

(async () => {
	const server = await serve();
	let browser, failed = null;
	try {
		browser = await playwright.chromium.launch();
		const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
		page.on('dialog', d => d.accept());
		await page.goto(`http://127.0.0.1:${PORT}/editor.html`);
		await page.waitForFunction(() => window.LiveUI && window.editor && LiveUI.look().workers > 0, null, { timeout: 30000 });
		await page.evaluate(t => loadGame(t), game);
		const look = () => page.evaluate(() => LiveUI.look());
		await sleep(3000);
		// Everything has been said once it was read and explained, and a drill was tried.
		for (let i = 0; i < 160; i++) {
			const s = await look();
			if (s.read && (s.status === 'empty' || s.status === 'stuck' || s.explained && (s.status !== 'ok' || !s.exercise || s.exercise.tried))) break;
			await sleep(250);
		}
		if (options.level) {
			const { levels, status } = await look();
			if (status === 'ok') {
				if (options.level > levels.length) throw new Error('This game has ' + levels.length + ' level' + (levels.length === 1 ? '' : 's') + '.');
				await page.evaluate(line => { editor.setCursor(line - 1, 0); }, levels[options.level - 1].line);
				await sleep(1500);
			}
		}
		const press = async name => {
			const b = page.locator('#livePanel button', { hasText: new RegExp('^' + name.replace('?', '\\?') + '$') }).first();
			if (!await b.count()) return false;
			await b.evaluate(e => e.click());
			await sleep(500);
			for (let i = 0; i < 80 && /Looking through your rules/.test(await page.textContent('#livePanel')); i++) await sleep(250);
			return true;
		};
		const missed = [];
		for (const p of options.press || []) {
			if (!await press(p)) missed.push('There is no [' + p + '] button here.');
			else if (p === 'More') while (await press(p));       // everything that is folded
		}
		for (let i = 0; i < (options.hint || 0); i++) {
			if (await press(i ? 'Next hint' : 'Hint')) continue;
			missed.push(i ? 'There are only ' + i + ' hint' + (i === 1 ? '' : 's') + '.' : 'There is no Hint button here.');
			break;
		}
		const state = await look();
		const marked = await page.evaluate(() => editor.getAllMarks().filter(m => m.className === 'live-cell').map(m => m.find()).filter(Boolean).map(m => {
			let level = 0;
			LiveUI.look().levels.forEach((l, i) => { if (l.line <= m.from.line + 1) level = i + 1; });
			return 'row ' + (m.from.line - (LiveUI.look().levels[level - 1].line - 1) + 1) + ', column ' + (m.from.ch + 1) + ' of level ' + level;
		}));
		console.log('BESIDE THE LEVELS');
		const notes = state.beside.filter(b => b.text).sort((a, b) => a.line - b.line);
		console.log(notes.length ? notes.map(b => `  above line ${b.line}: ${b.text}`).join('\n') : '  (nothing)');
		console.log('\nPANEL');
		console.log((await page.evaluate(panelText)).map(l => '  ' + l).join('\n'));
		if (marked.length) console.log('\nOUTLINED IN THE MAP\n  ' + marked.join('\n  '));
		if (missed.length) console.log('\n' + missed.join('\n'));
	} catch (e) { failed = e.message.split('\n')[0]; }
	if (browser) await browser.close();
	server.close();
	if (server.closeAllConnections) server.closeAllConnections();
	if (failed) stop(failed);
})();
