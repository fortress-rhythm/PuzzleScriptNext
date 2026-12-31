#!/usr/bin/env node
// Checks the level panel in a real browser, using the editor as people do.
//
//   node tools/live/ui-test.js [--shots folder] [--part panel,exercises,searching,history]
//
// Needs Playwright with Chromium. A part takes a minute or two.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
let playwright;
try { playwright = require('playwright'); }
catch (e) { playwright = require(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')); }

const ROOT = path.join(__dirname, '..', '..');
let PAGE = '';                   // set when the server has found a free port
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const crates = fs.readFileSync(path.join(ROOT, 'workshop/games/crate-yard.txt'), 'utf8');

const examples = (() => {
	const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'live-'));
	execFileSync(process.execPath, [path.join(__dirname, 'page/make-examples.js'), dir]);
	const window = {};
	new Function('window', fs.readFileSync(path.join(dir, 'examples.js'), 'utf8'))(window);
	fs.rmSync(dir, { recursive: true });
	return window.EXAMPLES;
})();

let failed = 0;
function check(name, ok, detail) {
	if (!ok) failed++;
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ': ' + detail}`);
}

let browser;
async function open(url, { before, csp, explain, solver, viewport = { width: 1280, height: 800 } } = {}) {
	const context = await browser.newContext({ viewport });
	if (before) await context.addInitScript(before);
	if (csp) await context.route('**/live/worker.js', async r => { const got = await r.fetch(); await r.fulfill({ response: got, headers: { ...got.headers(), 'content-security-policy': csp } }); });
	if (explain) await context.route('**/live/explain.js', r => r.fulfill({ contentType: 'text/javascript', body: 'var LiveExplain = { explain: ' + explain + ' };' }));
	if (solver) await context.route('**/live/solver.js', r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(ROOT, 'src/js/live/solver.js'), 'utf8') + solver }));
	const page = await context.newPage();
	page.errors = [];
	page.on('pageerror', e => page.errors.push(e.message));
	page.on('dialog', d => d.accept());
	await page.goto(url || PAGE);
	await page.waitForFunction(() => window.LiveUI && window.editor);
	await page.waitForTimeout(300);
	await page.evaluate(t => loadGame(t), crates);
	return page;
}
const look = page => page.evaluate(() => LiveUI.look());
async function until(page, test, ms = 10000) {
	const t = Date.now();
	for (;;) {
		const s = await look(page);
		if (test(s)) return { s, ms: Date.now() - t };
		if (Date.now() - t > ms) return { s, ms: null };
		await page.waitForTimeout(20);
	}
}
const settled = s => s.read && s.status === 'ok' && s.levels.length > 0 && s.levels.every(l => l.sign !== 'looking');
const shot = async (page, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
// Puts the cursor in the code as a person would leave it: focused, at a place.
const cursor = (page, line, ch) => page.evaluate(([l, c]) => { editor.focus(); editor.setCursor(l, c); editor.scrollIntoView({ line: Math.min(l + 8, editor.lastLine()), ch: 0 }); }, [line, ch]);
const lineOf = (page, text) => page.evaluate(t => editor.getValue().split('\n').findIndex(l => l.startsWith(t)), text);

let page, r, said;                // the page a part works on, and what was last seen there
const text = () => page.$eval('.live-body', e => e.innerText);
const show = async name => {
	await page.evaluate(e => { loadGame(e.source); editor.setCursor(e.line - 1, 0); }, examples.find(e => e.name === name));
	await until(page, settled);
	await page.waitForTimeout(1500);
	return text();
};const loadText = async t => { await page.evaluate(x => loadGame(x), t); return until(page, settled); };
const CASES = require('./insight-cases.js'), byNote = t => CASES.find(c => c.note.includes(t)).source;
const beside = () => page.evaluate(() => LiveUI.look().beside.map(c => c.text).join(' | '));

// ================ typing, notes, hints and the level editor
async function panel() {
	page = await open();
	r = await until(page, settled);
	check('every level gets an answer', r.ms !== null, r.s.levels.map(l => l.text).join(', '));
	const before = r.s;
	await cursor(page, before.levels[1].line, 1);
	await page.waitForTimeout(100);
	const chips = await page.$$eval('.live-chip', els => els.map(e => e.textContent));
	check('and says so above the level in the code', chips.length > 0 && chips.every(t => /moves?/.test(t)), chips[0]);

	// ---- typing
	const row = before.levels[1].line;          // 0-based: the second row of level 2
	const wasRunning = await page.evaluate(() => { const t = textMode + '|' + curLevelNo + '|' + document.title; return t; });
	const times = [];
	let walls = null;
	for (const [at, key] of [[4, '#'], [4, '.'], [5, '#'], [5, '.'], [2, '#'], [2, '.']]) {
		await cursor(page, row, at);
		await page.keyboard.press('Shift+ArrowRight');
		await page.keyboard.type(key);
		const t = Date.now();
		await page.waitForFunction(([l, c, k]) => editor.getLine(l)[c] === k, [row, at, key]);
		const got = await until(page, s => s.read && s.status === 'ok' && s.levels[1].sign !== 'looking');
		times.push(got.ms === null ? Infinity : Date.now() - t);
		if (key === '#') walls = got.s;
	}
	check('typing in a level brings an answer within 2 s', Math.max(...times) < 2000, times.join(', ') + ' ms after the last key');
	check('levels that did not change keep their answer', walls.levels[0].key === before.levels[0].key && walls.levels[1].key !== before.levels[1].key);
	check('the game being played is left alone', wasRunning === await page.evaluate(() => textMode + '|' + curLevelNo + '|' + document.title));
	const lag = await page.evaluate(async () => {
		let worst = 0;
		for (let i = 0; i < 30; i++) {
			editor.replaceSelection('.', 'end', '+input');
			const t = performance.now();
			await new Promise(done => requestAnimationFrame(() => setTimeout(done)));
			worst = Math.max(worst, performance.now() - t);
			await new Promise(done => setTimeout(done, 40));
		}
		for (let i = 0; i < 30; i++) editor.execCommand('delCharBefore');
		return Math.round(worst);
	});
	check('typing does not lag', lag < 120, 'slowest key ' + lag + ' ms');

	// ---- hint, show me
	await cursor(page, row, 1);
	r = await until(page, s => settled(s) && s.selected === 1);
	check('the panel follows the cursor', r.s.selected === 1);
	await shot(page, 'levels');
	await page.click('[data-act=hint]', { timeout: 5000 });
	await page.waitForTimeout(700);
	const hints = await page.$$eval('.live-hints li', els => els.map(e => e.textContent));
	const missing = !fs.existsSync(path.join(ROOT, 'src/js/live/insight.js'));
	check('one hint at a time', missing ? hints.length === 0 : hints.length === 1, missing ? 'insight.js is not there yet' : hints[0]);
	await shot(page, 'hint');
	await page.click('[data-act=show]');
	await page.waitForTimeout(2200);
	check('Show me plays the answer', (await look(page)).showing > 2, 'move ' + (await look(page)).showing);
	await shot(page, 'show');
	await page.click('[data-act=stop]');
	check('and can be stopped, back at the start', await page.evaluate(() => LiveUI.look().showing === null && !textMode && curLevel.objects.every((v, i) => v === state.levels[curLevelNo].objects[i])));
	await page.click('[data-act=show]');
	await page.waitForFunction(() => /^Won/.test(document.querySelector('.live-body').textContent), null, { timeout: 15000 }).then(() => check('and it wins', true), () => check('and it wins', false));
	const level = await page.evaluate(() => curLevelNo);
	await until(page, s => s.showing === null);
	await page.waitForTimeout(700);
	check('without going on to the next level', level === await page.evaluate(() => curLevelNo));

	// ---- a broken rule
	const rule = await lineOf(page, '[ > Pushers | Pushable');
	await cursor(page, rule, 9);
	await page.keyboard.type('zz', { delay: 100 });
	await page.waitForTimeout(600);
	check('nothing is said straight away in the middle of a word', !(await look(page)).problem);
	r = await until(page, s => s.problem, 5000);
	check('a broken rule is explained', r.s.problem && r.s.problem.line === rule + 1, r.s.problem && r.s.problem.title);
	await page.waitForTimeout(100);
	await shot(page, 'broken');
	await cursor(page, 0, 0);
	await page.click('[data-act=goto]');
	check('Go to line goes there', await page.evaluate(() => editor.getCursor().line) === rule);
	if (await page.$('[data-act=fix]')) {
		await page.click('[data-act=fix]');
		r = await until(page, settled);
		check('Put this right mends it', r.ms !== null, await page.evaluate(l => editor.getLine(l), rule));
		await page.keyboard.press('Control+z');
		check('and undo takes it back', /zz/.test(await page.evaluate(l => editor.getLine(l), rule)));
		await page.keyboard.press('Control+y');
	} else {
		check('Put this right is offered', false);
		await page.evaluate(() => { editor.undo(); });
	}
	r = await until(page, settled);
	check('the message goes when the game works again', r.ms !== null && !(r.s.problem && r.s.problem.line === rule + 1));

	// ---- the level editor
	await cursor(page, row, 1);
	await page.evaluate(line => { compile(['levelline', line]); }, row);
	await page.click('#levelEditorClickLink');
	await until(page, s => s.painted);
	const box = await page.evaluate(() => {
		glyphSelectedIndex = glyphImagesCorrespondance.indexOf('#');
		const c = canvas.getBoundingClientRect();
		return { x: c.left + xoffset, y: c.top + yoffset, w: cellwidth, h: cellheight };
	});
	await page.mouse.click(box.x + box.w * 4.5, box.y + box.h * 1.5);
	r = await until(page, s => s.painted && s.painted.differs && s.painted.words.sign !== 'looking', 4000);
	check('painting brings an answer within 2 s', r.ms !== null && r.ms < 2000, r.ms + ' ms, ' + (r.s.painted && r.s.painted.words.text));
	await page.waitForTimeout(200);
	await shot(page, 'painted');
	await page.click('[data-act=use]');
	check('Put it in my code writes it down', await page.evaluate(l => editor.getLine(l), row) === '#..##..#', await page.evaluate(l => editor.getLine(l), row));

	// ---- which news comes first

	said = await show('A rule that does nothing');
	check('a rule that does nothing leads', said.indexOf('This rule') === 0 && said.indexOf("Can't be won") > 0, said.split('\n')[0]);
	await shot(page, 'rule-first');
	said = await show("A level that can't be won");
	check('one stuck level gives its own reason, once', said.indexOf('Level 2') === 0 && !/Worth a look/.test(said), said.split('\n')[2]);
	check('every position was tried: said for certain', /Can't be won/.test(said) && !/seemingly|shortcuts/.test(said) && !/seemingly/.test(await page.$eval('#livePanel', e => e.innerText.replace(/"seemingly"/, ''))), said.replace(/\n+/g, ' / '));
	{
		// A game that can switch a clock on: not everything can be tried there.
		const stuck = examples.find(e => e.name === "A level that can't be won").source;
		await loadText(stuck.replace(/^(title .*)$/im, '$1\nruntime_metadata_twiddling'));
		await page.waitForTimeout(1200);
		await page.evaluate(() => { const l = LiveUI.look().levels[1]; editor.setCursor(l.line, 0); });
		await page.waitForTimeout(400);
		said = await text();
		const s = await look(page);
		check('not everything was tried: seemingly, and why', s.levels[1].sign !== 'impossible' || /Level 2\s+\u2715 Can't be won \(seemingly\)/.test(said) && /it could be wrong/.test(said), s.levels[1].text + ' / ' + said.replace(/\n+/g, ' / '));
		check('and the panel\'s summary says so too', s.levels[1].sign !== 'impossible' || /1 seemingly can't/.test(await page.$eval('#livePanel', e => e.innerText)));
		await shot(page, 'seemingly');
		// A solver that is wrong: trying every position finds the way after all.
		const other = await open(null, { solver: `;{ const was = LiveSolver.start; LiveSolver.start = (...a) => { const s = was(...a); s.step = () => true; s.result = () => ({ status: 'impossible', reason: 'needed-object-missing', positions: 1, ms: 1 }); return s; }; }` });
		await other.evaluate(x => loadGame(x), stuck);
		await until(other, x => settled(x) && x.levels.every(l => !l.pending));
		await other.waitForTimeout(1000);
		const o = await look(other);
		check('a wrong verdict is put right by trying every position', o.levels[0].sign === 'won' && o.levels[1].sign === 'impossible' && o.levels[1].text === "Can't be won", o.levels.map(l => l.text).join(' / '));
		check('and its answer can be played', !other.errors.length, other.errors.join());
		await other.context().close();
	}
	await show("A level that can't be won");
	await page.keyboard.press('Alt+l');
	await page.keyboard.press('Enter');
	check('Alt+L and Enter: Show where', await page.$$eval('.live-cell', e => e.length) > 0);
	await page.keyboard.press('Escape');
	check('Esc goes back to the code', await page.evaluate(() => editor.hasFocus()));
	await page.click('.live-link');
	check('What is this? opens a few lines', await page.$$eval('.live-help li', e => e.length <= 6 && e[0].offsetHeight > 0));
	await shot(page, 'help');
	await page.click('.live-link');

	// ---- hints and shortcuts
	const way = examples.find(e => e.name === 'An easy way out');
	await show(way.name);
	await page.waitForSelector('.live-warn', { timeout: 6000 }).catch(() => {});
	said = await text();
	check('an unintended way out is pointed out', /Level 2/.test(said) && /without using/.test(said), said.split('\n')[2]);
	check('and noted above that level only', await page.$$eval('.live-chip', e => e.filter(x => /shortcut/.test(x.textContent)).length) === 1);
	check('all of it is in the panel once', said.split('without using').length === 2);
	await shot(page, 'shortcut');
	await page.click('[data-act=spots]');
	check('Show where marks the piece nobody needs and the way round', await page.$$eval('.live-cell', e => e.map(x => x.textContent).join()).then(t => /K/.test(t) && !/[#*P]/.test(t)), await page.$$eval('.live-cell', e => e.map(x => x.textContent).join()));
	const steps = [];
	for (let i = 0; i < 6 && await page.$('[data-act=hint]:not([aria-disabled])'); i++) {
		await page.click('[data-act=hint]');
		await page.waitForTimeout(400);
		steps.push(await page.$$eval('.live-hints li', e => e.map(x => x.textContent)));
	}
	check('hints come one at a time and end with moves', steps.every((h, i) => h.length === i + 1) && /up|down|left|right/.test(steps[steps.length - 1].slice(-1)[0]) && !/(up|down|left|right)[,. ]/.test(steps[0][0]), steps.length && steps[steps.length - 1].join(' / '));
	await shot(page, 'hints-all');
	await page.click('[data-act=meant]');
	check('That\'s on purpose puts the warning away', !await page.$('.live-warn') && !/shortcut/.test(await page.$$eval('.live-chip', e => e.map(x => x.textContent).join())));
	r = await loadText(way.source.replace('#......O#', '#...#..O#').replace('Locked room', 'Locked room 2'));
	await page.waitForTimeout(3500);
	check('no warning once the gap is closed, and still winnable', r.s.levels[1].sign === 'won' && !/shortcut/.test(await page.$$eval('.live-chip', e => e.map(x => x.textContent).join())), r.s.levels[1].text);
	for (const k of JSON.parse(fs.readFileSync(path.join(__dirname, 'insight-leaks.json'), 'utf8'))) {
		await loadText(fs.readFileSync(path.join(ROOT, k.game), 'utf8').replace(k.find, () => k.put).replace(/^title Drill \d+: /m, 'title '));     // as a game of one's own: a drill gets no warnings
		r = await until(page, s => s.levels.some(l => l.warnings.some(w => w.kind === k.kind)), 15000);
		const loud = l => l.warnings.some(w => !w.mild), at = r.s.levels.findIndex(loud);
		check('leak pointed out: ' + k.note, r.ms !== null && r.s.levels.filter(loud).length === 1, `after ${r.ms} ms, level ${at + 1}: ${at >= 0 && r.s.levels[at].warnings[0].text}`);
	}

	// Won before it begins: said once, in place of "Winnable in 1 move".
	await loadText(byNote('nothing of what must go'));
	await page.waitForSelector('.live-warn', { timeout: 6000 }).catch(() => {});
	said = await text();
	check('won at the start: said once, and nothing about 1 move', (said.match(/already won/gi) || []).length === 1 && !/1 move/.test(said) && /^\S+ Already won at the start$/.test(await beside()), said.replace(/\n+/g, ' / '));
	await shot(page, 'won-at-start');
	// Rules looser than the maker thinks, one of them known only from a note in the game.
	for (const [t, kind] of [['any crate counts', 'mixed-pair'], ['crates burn', 'fewer-pieces'], ['crates may not go on grass', 'said-not-done']]) {
		await loadText(byNote(t));
		r = await until(page, s => s.levels.some(l => l.warnings.some(w => w.kind === kind)), 15000);
		check('looser than meant: ' + t, r.ms !== null, r.ms !== null && r.s.levels.map(l => l.warnings.map(w => w.text)).join());
	}
	// The button is there although the shortcut is the answer itself.
	await loadText(byNote('stand on the plate'));
	await page.waitForSelector('.live-warn', { timeout: 6000 }).catch(() => {});
	await page.click('[data-act=shortcut]');
	check('Show the shortcut plays it', await page.waitForFunction(() => LiveUI.look().showing > 1, null, { timeout: 6000 }).then(() => true, () => false));
	await page.keyboard.press('Escape');
	await loadText(byNote('more crates than targets'));
	await until(page, s => s.levels.some(l => l.warnings.length), 8000);
	check('a spare is a remark, not a warning', /meant as spares/.test(await text()) && !await page.$('.live-warn') && !/shortcut/.test(await beside()), (await text()).replace(/\n+/g, ' / '));
	await shot(page, 'spare');

	await page.context().close();
}

// ================ the course's exercises
async function exercises() {
	page = await open();
	// ---- no win condition is not a fault
	await loadText(fs.readFileSync(path.join(ROOT, 'drills/08-toggle-gates/starter.txt'), 'utf8').replace('Drill 08: ', ''));
	await page.waitForTimeout(1500);
	said = await text();
	check('no win condition: says so calmly, once', /No way to win yet/.test(said) && !/Can't be won/.test(said) && said.match(/no way to win/gi).length === 1 && !await page.$('.live-chip.live-impossible'), said.replace(/\n+/g, ' / '));
	await shot(page, 'no-win-condition');

	// ---- the course's drills
	const tryDrill = async source => { await page.evaluate(x => loadGame(x), source); return (await until(page, s => s.read && s.exercise && s.exercise.tried, 15000)).s.exercise; };
	const drills = fs.readdirSync(path.join(ROOT, 'drills')).filter(d => /^\d\d-/.test(d));
	const differ = [];
	for (const d of drills) for (const f of [d + '/starter.txt', 'answers/' + d + '.txt']) {
		const got = await tryDrill(fs.readFileSync(path.join(ROOT, 'drills', f), 'utf8'));
		const said = spawnSync(process.execPath, [path.join(ROOT, 'drills/check.js'), d.slice(0, 2), path.join(ROOT, 'drills', f)], { encoding: 'utf8' }).stdout;
		const theirs = (/(\d+\/\d+) cases pass/.exec(said) || [])[1];
		const ours = got && got.result && got.result.passed + '/' + got.result.total;
		if (!ours || ours !== theirs || got.result.started !== /^answers/.test(f)) differ.push(`${f} ${ours}, not ${theirs}`);
	}
	check('exercise check agrees with drills/check.js on every starter and answer', differ.length === 0, differ.join('; ') || drills.length * 2 + ' games');
	await page.waitForTimeout(300);
	check('a finished drill says so', /This exercise is done/.test(await text()) && /\u2713 Winnable/.test(await text()) && /\u2713 Winnable/.test(await beside()), (await text()).split('\n')[0]);
	const push = fs.readFileSync(path.join(ROOT, 'drills/01-push/starter.txt'), 'utf8').replace(/\r\n/g, '\n');
	await tryDrill(push);
	await page.waitForTimeout(300);
	check('an untouched drill is only "not started"', /Not started yet/.test(await text()) && !/so far|doesn't work yet:/.test(await text()), (await text()).split('\n')[0]);
	await tryDrill(push.replace(/^RULES\n=+\n/m, m => m + '\n[ > Player | Crate ] -> [ > Player | ]\n'));
	await page.waitForTimeout(300);
	check('a half-done drill names the first thing that fails, once, and gives no total', (await text()).split("doesn't work yet: ").length === 2 && !/ of \d/.test(await text()), (await text()).split('\n')[0]);
	check('with its small boards straight away', await page.$$eval('.live-maps pre', e => e.length) === 3, (await page.$eval('.live-exercise', e => e.innerText)).replace(/\n+/g, ' / '));
	await shot(page, 'exercise');
	await page.click('[data-act=exercise]');
	check('Less folds the boards, More brings them back', !await page.$('.live-maps') && await page.$eval('[data-act=exercise]', e => e.textContent === 'More' && (e.click(), true)) && !!await page.$('.live-maps'));
	for (const d of ['08-toggle-gates', '10-gravity']) {
		await tryDrill(fs.readFileSync(path.join(ROOT, 'drills', d, 'starter.txt'), 'utf8'));
		await page.waitForTimeout(1200);
		check('nothing about a win condition where the drill has none: ' + d, !/win/i.test(await page.$eval('.live-panel', e => e.innerText)) && !await beside(), (await text()).replace(/\n+/g, ' / '));
	}
	// The trace that two drills ask for has room under the panel, also with the boards in it.
	await tryDrill(fs.readFileSync(path.join(ROOT, 'drills/08-toggle-gates/starter.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/^author.*$/m, '$&\nverbose_logging').replace('[ GateShut ] -> [ action Player ] [ GateOpen ]', '[ GateShut ] -> [ action Player ] [ ]'));
	await page.waitForSelector('.live-maps');
	await page.click('#gameCanvas');
	for (const key of ['x', 'x', 'x']) { await page.keyboard.press(key); await page.waitForTimeout(600); }
	const seen = await page.evaluate(() => {
		const line = [...document.querySelectorAll('#consoletextarea *')].filter(e => !e.children.length || /^Rule/.test(e.textContent)).filter(e => /^Rule \d+|Turn starts/.test(e.textContent)), under = document.getElementById('livePanel').getBoundingClientRect().bottom;
		const last = line.map(e => [e.textContent.slice(0, 30), Math.round(e.getBoundingClientRect().top - under), Math.round(innerHeight - e.getBoundingClientRect().bottom)]).slice(-3);
		return { room: Math.round(innerHeight - under), last };
	});
	check('a whole turn of the rule trace is in sight', seen.room >= 145 && seen.last.length > 0 && seen.last.every(l => l[1] >= 0 && l[2] >= 0), JSON.stringify(seen));
	await shot(page, 'trace');

	// The checks may miss something: a level that can't be won keeps a drill from being called done.
	{
		const right = push.replace(/^RULES\n=+\n/m, m => m + '\n[ > Player | Crate ] -> [ > Player | > Crate ]\n');
		const head = right.slice(0, right.search(/^=+\nLEVELS/m)) + '======\nLEVELS\n======\n\n', good = '######\n#P*O.#\n######\n', bad = '######\n#*PO.#\n######\n';
		// Everything the exercise line says from here until a second after it has settled.
		const spoken = async source => {
			await page.evaluate(x => {
				window.lines = [];
				if (window.linesTimer) clearInterval(window.linesTimer);
				loadGame(x);
				window.linesTimer = setInterval(() => { const e = document.querySelector('.live-exercise .live-say'), l = LiveUI.look(); if (e && l.read && l.exercise && l.exercise.tried && lines[lines.length - 1] !== e.textContent) lines.push(e.textContent); }, 5);
			}, source);
			await until(page, s => s.read && s.exercise && s.exercise.tried && settled(s), 15000);
			await page.waitForTimeout(1200);
			return page.evaluate(() => { clearInterval(linesTimer); return lines; });
		};
		let lines = await spoken(head + bad);
		said = await text();
		check('checks pass but the level can\'t be won: not done, and never said so', /^Everything we check works, but level 1 can't be won, so something is still wrong\.$/.test(lines[lines.length - 1]) && !lines.some(l => /is done/.test(l)), JSON.stringify(lines));
		check('with that level\'s reason in full view below', /Level 1\s+\u2715 Can't be won\n+\S/.test(said) && !await page.$('.live-minor') && !await page.$('.live-exercise .live-won'), said.replace(/\n+/g, ' / '));
		await shot(page, 'drill-stuck-level');
		lines = await spoken(head + good);
		check('the level can be won: done, and not taken back', /This exercise is done/.test(lines[lines.length - 1]) && lines.slice(0, -1).every(l => /Checking the level/.test(l)), JSON.stringify(lines));
		lines = await spoken(head + good + '\n' + bad);
		check('another level that can\'t be won is named, with a way there', /but level 2 can't be won/.test(lines[lines.length - 1]) && await page.$eval('[data-act=stucklevel]', e => e.textContent) === 'Go to level 2', JSON.stringify(lines));
		await page.click('[data-act=stucklevel]');
		check('and that shows its reason', /Level 2\s+\u2715 Can't be won/.test(await text()) && !await page.$('[data-act=stucklevel]'), (await text()).replace(/\n+/g, ' / '));
		// A rule that never works is not worth a word here.
		lines = await spoken(head.replace('> Crate ]\n', '> Crate ]\n[ > Player | Wall ] -> [ > Player | Wall ]\n') + good);
		check('a harmless rule on a finished drill is no warning', /This exercise is done/.test(lines[lines.length - 1]) && !await page.$('.live-lead, .live-warn, [data-act=fix]'), (await text()).replace(/\n+/g, ' / '));
		for (const d of ['08-toggle-gates', '10-gravity', '11-portals']) {
			lines = await spoken(fs.readFileSync(path.join(ROOT, 'drills/answers', d + '.txt'), 'utf8'));
			check('a finished drill without a win condition is done: ' + d, /This exercise is done/.test(lines[lines.length - 1]), JSON.stringify(lines));
		}
	}

	// ---- where to look in a drill
	{
		const withRules = (d, rules) => fs.readFileSync(path.join(ROOT, 'drills', d, 'starter.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/^RULES\n=+\n/m, m => m + '\n' + rules.join('\n') + '\n');
		const coach = () => page.evaluate(() => [...document.querySelectorAll('.live-exercise > .live-hint, .live-coach')].map(e => e.innerText).join(' / ').replace(/\n+/g, ' / '));
		const heard = () => page.$eval('.live-spoken', e => e.textContent);
		const pressed = () => page.evaluate(() => document.activeElement.dataset.act + ': ' + document.activeElement.textContent);
		const remarks = () => page.$$eval('.live-lead, .live-aside, [data-act=fix]', e => e.length);
		const openDrill = async (d, rules) => { await tryDrill(withRules(d, rules)); await page.waitForSelector('[data-act=coach]'); };
		const askWhere = async () => {
			await page.focus('[data-act=coach]');
			const from = Date.now();
			await page.keyboard.press('Enter');
			const at = await coach();
			await page.waitForFunction(() => { const c = LiveUI.look().exercise.coach; return c && c.done; }, null, { timeout: 20000 });
			await page.waitForFunction(() => !document.querySelector('[data-act=coach][aria-disabled]'));
			return { at, ms: Date.now() - from };
		};
		await tryDrill(push);
		await page.waitForTimeout(300);
		check('an untouched drill has no Where should I look?', !await page.$('[data-act=coach]'));
		const slip = '[ > Player | Crate ] -> [ > Player | Crate ]';
		await openDrill('01-push', [slip]);
		await page.waitForTimeout(3500);
		check('nothing looks until it is asked for', (await look(page)).exercise.coach === null && !await coach());
		check('one voice: no other remark on a drill that runs', await remarks() === 0, (await text()).replace(/\n+/g, ' / '));
		const waited = await askWhere();
		said = await coach();
		const line = await page.evaluate(t => editor.getValue().split('\n').indexOf(t) + 1, slip);
		check('where to look: says that it is looking, then the line', (/Looking/.test(waited.at) || waited.ms < 400) && said.includes('Look at line ' + line) && !/About this one/.test(said) && !/could be|What to try|has none/.test(said), waited.ms + ' ms: ' + said);
		check('read out, and the keyboard stays on the button', /Look at line/.test(await heard()) && /^coach: Tell me more$/.test(await pressed()), await pressed());
		await shot(page, 'coach-where');
		await page.keyboard.press('Enter');
		said = await coach();
		check('Tell me more: a stronger hint, not the change', /has none/.test(said) && !/could be|What to try/.test(said) && /Show me the change/.test(await pressed()), said);
		await page.keyboard.press('Enter');
		said = await coach();
		check('Show me the change: the line as it is and as it could be, to read and not to press', said.includes(slip) && /It could be/.test(said) && said.includes('| > Crate ]') && !/more to do/.test(said) && await page.$$eval('.live-coach button', e => e.map(x => x.dataset.act).join()) === 'coachline,coach', said);
		await shot(page, 'coach-change');
		await page.keyboard.press('Enter');
		check('Hide this folds it all away', !await coach() && /Where should I look/.test(await pressed()), await pressed());
		await page.keyboard.press('Enter');
		await page.waitForTimeout(100);
		check('asked again it answers at once, from the first step', /Look at line/.test(await coach()) && !/has none/.test(await coach()));
		// How the change is shown depends on what kind it is.
		const kinds = await page.evaluate(() => {
			const c = LiveUI.look().exercise.coach, was = Object.assign({}, c.said), out = [];
			for (const [kind, after] of [['line', '[ A ] -> [ B ]'], ['advice', 'Take this line out.'], [undefined, 'Put this rule first.']]) {
				c.step = 3; delete c.said.say; c.said.afterKind = kind; c.said.after = after;
				LiveUI.look(); document.querySelector('[data-act=exercise]').click();
				out.push(Array.from(document.querySelectorAll('.live-coach code')).map(x => x.textContent).slice(1).join() + '|' + /What to try: /.test(document.querySelector('.live-coach').innerText));
			}
			Object.assign(c.said, was); if (!was.afterKind) delete c.said.afterKind; c.step = 1;
			document.querySelector('[data-act=exercise]').click();
			return out;
		});
		check('a line is shown as code, advice as a sentence, and unmarked counts as advice', JSON.stringify(kinds) === JSON.stringify(['[ A ] -> [ B ]|false', '|true', '|true']), JSON.stringify(kinds));
		await page.click('[data-act=coachline]');
		check('Go to line goes there', await page.evaluate(() => editor.hasFocus() && editor.getCursor().line + 1) === line);
		await page.evaluate(n => editor.replaceRange(' ', { line: n - 1, ch: editor.getLine(n - 1).length }, undefined, '+input'), line);
		await until(page, s => s.read && s.exercise && s.exercise.tried && !s.exercise.coach, 15000);
		await page.waitForTimeout(700);
		check('a changed text starts afresh', !await coach() && !!await page.$('[data-act=coach]'));
		// These two are set by hand, so that they hold however clever the coach gets.
		await openDrill('01-push', [slip]);
		await askWhere();
		const redraw = change => page.evaluate(change => { Object.assign(LiveUI.look().exercise.coach, change.coach); Object.assign(LiveUI.look().exercise.coach.said || {}, change.said); document.querySelector('[data-act=exercise]').click(); }, change);
		await redraw({ coach: { step: 2 }, said: { all: false } });
		said = await coach();
		check('a change that isn\'t everything says so, and stops at the second hint', /may be more to do/.test(said) && /has none/.test(said) && /Hide this/.test(said) && !/Show me the change|could be|What to try/.test(said) && !!(await look(page)).exercise.coach.said.after, said);
		await redraw({ coach: { step: 1 }, said: { all: true, after: null, afterKind: null, why: 'where' } });
		const placed = await coach();
		await redraw({ coach: { step: 2 } });
		said = await coach();
		check('where only the place is known, that is all it says', !/About this one|more to do/.test(placed + said) && /Tell me more/.test(placed) && /Hide this/.test(said) && !/What to try|could be/.test(said), said);
		await redraw({ coach: { step: 1 }, said: { kind: 'trace', say: null, all: false, after: null, hints: ['First your rule on line 66 pushes the crate.', 'Then nothing moves the player.'] } });
		const told = await coach();
		await redraw({ coach: { step: 2 } });
		said = await coach();
		check('what the rules do: two hints and no change', /pushes the crate/.test(told) && !/nothing moves/.test(told) && /Tell me more/.test(told) && /nothing moves/.test(said) && /Hide this/.test(said) && !/About this one|more to do|Show me the change/.test(told + said), said);
		// The hint drawn: lead, marked squares, steps. In plain words where the squares can't be seen.
		await redraw({ coach: { step: 1 }, said: { kind: 'trace', about: null, hints: ['Plain words.'], say: { lead: 'The lead.', steps: ['First this.', 'Then that.'], marks: [{ board: 'start', row: 2, col: 2, what: 'the player' }, { board: 'got', row: 2, col: 3, what: 'the crate' }, { board: 'got', row: 9, col: 9, what: 'nowhere' }] } } });
		if (!await page.$('.live-maps')) await page.click('[data-act=exercise]');
		const drawn = await page.evaluate(() => ({ marks: [...document.querySelectorAll('.live-maps > div')].map(d => [...d.querySelectorAll('mark')].map(m => m.textContent + ' ' + m.title).join()), rows: document.querySelector('.live-maps pre').textContent, told: [...document.querySelectorAll('.live-maps .live-spoken')].map(e => e.textContent), steps: [...document.querySelectorAll('.live-steps li')].map(e => e.textContent), looks: (s => s.textDecorationLine + s.fontWeight)(getComputedStyle(document.querySelector('.live-maps mark'))) }));
		said = await text();
		check('the hint drawn: lead, marked squares and steps', said.includes('The lead.') && !said.includes('Plain words') && drawn.marks.join('|') === 'P the player||* the crate' && drawn.rows === '######\n#P*..#\n######' && drawn.steps.join() === 'First this.,Then that.', JSON.stringify(drawn));
		check('the marks can be heard, and seen without colour', drawn.told.join('|') === 'Marked: row 2, column 2: the player.|Marked: row 2, column 3: the crate.' && /underline700/.test(drawn.looks));
		check('one hint only: no Tell me more', /Hide this/.test(await coach()) && !/Tell me more/.test(await coach()));
		for (const [width, height] of [[1366, 768], [1280, 720]]) {
			await page.setViewportSize({ width, height });
			await page.waitForTimeout(400);
			const cut = await page.evaluate(() => { const p = document.getElementById('livePanel'); p.scrollTop = 0; const box = p.getBoundingClientRect(), row = document.querySelector('.live-coach .live-row').getBoundingClientRect(); return ['.live-hint', '.live-maps', '.live-steps'].filter(q => { const r = document.querySelector(q).getBoundingClientRect(); return r.top < box.top || r.bottom > Math.min(box.bottom, row.top) + 1; }); });
			check('lead, boards and steps in sight without scrolling at ' + width + 'x' + height, cut.length === 0, cut.join());
		}
		await page.setViewportSize({ width: 1280, height: 800 });
		await redraw({ coach: { step: 1, said: null } });
		said = await coach();
		check('when it can\'t tell it says so', /hard to say where to look/.test(said) && /ask your teacher/.test(said) && /Hide this/.test(said) && !await page.$('[data-act=coachline]'), said);
		await shot(page, 'coach-lost');
		await openDrill('03-chain-push', ['[ > Player | Crate ] -> [ > Player | > Crate ]', '[ > Player | Barrel ] -> [ > Player | > Barrel ]']);
		await askWhere();
		await page.keyboard.press('Enter');
		said = await coach();
		check('a rule that isn\'t there yet: no line and no change to show', /in front of it stays/.test(said) && !/None of your rules/.test(said) && /Write one more rule/.test(said) && /Hide this/.test(said) && !await page.$('[data-act=coachline]'), said);
		await shot(page, 'coach-missing');
		// The levels are given: no word on shortcuts, and a level that can be won doesn't look like a finished drill.
		const pushed = withRules('02-pull', ['[ > Player | Crate ] -> [ > Player | > Crate ]']);
		await tryDrill(pushed);
		await until(page, settled);
		await page.waitForTimeout(4000);
		said = await text();
		const level = () => page.evaluate(() => { const css = q => { const e = document.querySelector(q); return e && [getComputedStyle(e).fontWeight, getComputedStyle(e).fontSize, getComputedStyle(e).color].join(); }; return { level: css('.live-body > .live-line span:last-child'), exercise: css('.live-exercise .live-say') }; });
		const look1 = await level();
		check('no shortcut remarks in a drill', /Winnable in/.test(said) && !/over as soon|shortcut|without using/i.test(said) && !await page.$('[data-act=shortcut], [data-act=meant], .live-warn') && (await look(page)).levels.every(l => !l.warnings.length) && !/shortcut/.test(await beside()), said.replace(/\n+/g, ' / '));
		check('its level line is quieter than the exercise line, without a tick', !/\u2713/.test(said + await beside()) && /Winnable/.test(await beside()) && !!await page.$('.live-minor') && parseInt(look1.level) < parseInt(look1.exercise), JSON.stringify(look1));
		await shot(page, 'drill-not-done');
		await tryDrill(pushed.replace('Drill 02: Pull', 'Drill 02: Tug'));
		await until(page, s => s.levels.some(l => l.warnings.length), 8000);
		check('the same game without the drill\'s title still gets them', (await look(page)).levels.some(l => l.warnings.length));
		// All of the drill's own checks pass, and still it isn't right.
		const got = await tryDrill(withRules('01-push', ['[ Player | Crate ] -> [ > Player | > Crate ]']));
		await page.waitForSelector('[data-act=coach]');
		said = await text();
		const more = got.result.more;
		check('all checks pass, but not all the task asks for: not called done', got.result.passed === 5 && got.result.total === 5 && !got.result.first && !!more && said.includes("Nearly there. This doesn't work yet: " + more.name + '.') && !/is done|checks/.test(said) && !await page.$('.live-exercise .live-won'), said.split('\n')[0]);
		if (!await page.$('.live-maps')) await page.click('[data-act=exercise]');
		check('with the same small boards', await page.$$eval('.live-maps pre', e => e.map(x => x.textContent)).then(m => m.length === 3 && m[0] === more.map.join('\n') && m[1] === more.expect.join('\n') && m[2] === more.shown.join('\n')));
		await askWhere();
		said = await coach();
		check('and the coach can be asked about it', /Look at line \d+|None of your rules|hard to say/.test(said) && await page.$$eval('.live-coach button', e => e.length > 0), said);
		check('its next button is in sight, with nothing over it', await page.evaluate(() => { const b = document.querySelector('.live-coach [data-act=coach]'), q = b.getBoundingClientRect(); return document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2) === b; }));
		await shot(page, 'coach-more');
		check('read out as not done yet', await tryDrill(withRules('01-push', ['[ Player | Crate ] -> [ > Player | > Crate ] '])).then(() => page.waitForFunction(() => /Nearly there/.test(document.querySelector('.live-spoken').textContent), null, { timeout: 8000 })).then(() => true, () => false), await heard());
		await page.evaluate(x => loadGame(x), withRules('01-push', ['[ > Player | Craet ] -> [ > Player | > Craet ]']));
		await page.waitForFunction(() => /should be Crate/.test(document.querySelector('.live-body').innerText), null, { timeout: 10000 }).catch(() => {});
		check('a drill that doesn\'t compile is still explained, without the coach', /should be Crate/.test(await text()) && !await page.$('[data-act=coach]'), (await text()).replace(/\n+/g, ' / '));
		// One thing at a time while it doesn't compile, unless the compiler stops at another line too.
		const notes = () => page.evaluate(() => LiveUI.look().notes);
		await page.evaluate(x => loadGame(x), withRules('01-push', ['[ > Player | Craet ] -> [ > Player | > Craet ]', '[ > Playr | Wall ] -> [ Playr | Wall ]']));
		await until(page, s => s.read && s.explained && s.problem, 10000);
		const two = await notes(), bad = await page.evaluate(() => LiveUI.look().errorLines);
		check('a second note only for another line that doesn\'t compile', two.length >= 1 && two.slice(1).every(l => l !== two[0] && bad.includes(l)), JSON.stringify([two, bad]));
	}
	await tryDrill(push.replace('Drill 01: Push', 'Drill 01: Oil rig')).catch(() => {});
	await until(page, settled);
	check('another game with a drill-like title gets no exercise check', !(await look(page)).exercise);

	await page.context().close();

	// ---- a drill whose level takes a while, and then has no answer
	page = await open(PAGE, { before: () => {
		const set = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage').set;
		Object.defineProperty(Worker.prototype, 'onmessage', { set(f) {
			set.call(this, e => {
				if (!window.slowly || !/^(found|result)$/.test(e.data.type)) return f(e);
				if (e.data.type === 'found') return;
				setTimeout(() => f({ data: Object.assign({}, e.data, { finished: false, stopped: false, spent: 3000, result: { status: 'unknown', reason: 'time', positions: 5 } }) }), 700);
			});
		} });
	} });
	await page.evaluate(x => { window.slowly = true; loadGame(x); }, push.replace(/^RULES\n=+\n/m, m => m + '\n[ > Player | Crate ] -> [ > Player | > Crate ]\n'));
	said = await page.waitForFunction(() => { const t = document.querySelector('.live-body').innerText; return /Checking the level|is done/.test(t) && t; }, null, { timeout: 15000 }).then(h => h.jsonValue(), () => 'nothing');
	check('while the level is still looked at: says so, not done yet', /Everything it asks for works\. Checking the level\u2026/.test(said) && !/is done/.test(said), said.replace(/\n+/g, ' / '));
	await until(page, s => s.levels.length && s.levels.every(l => l.sign === 'unknown'), 30000);
	await page.waitForTimeout(600);
	check('no answer for the level is no objection', /This exercise is done/.test(await text()) && !/can't be won/i.test(await text()), (await text()).replace(/\n+/g, ' / '));
	await page.context().close();
}

// ================ slow and big things, the switch, and places that refuse things
async function searching() {
	page = await open();
	// ---- a slow read takes nothing away
	await show('A rule that does nothing');
	await page.evaluate(() => { editor.replaceRange(' ', { line: 0, ch: 200 }); });
	await until(page, s => s.read && s.explained);
	await page.evaluate(() => editor.undo());
	await page.waitForFunction(() => LiveUI.look().read);
	check('a text read before keeps its explanation at once', (await look(page)).explained);

	// ---- an answer first, whether it is the shortest later
	await page.evaluate(t => {
		window.seen = {};
		const old = LiveUI.look().levels.map(l => l.key);
		const id = setInterval(() => LiveUI.look().levels.filter(l => !old.includes(l.key)).forEach(l => {
			const now = l.sign === 'won' ? l.text + (l.result.shortest ? ' (shortest)' : '') : l.sign;
			const had = seen[l.key] = seen[l.key] || [];
			if (had[had.length - 1] !== now) had.push(now);
		}), 5);
		setTimeout(() => clearInterval(id), 14000);
		loadGame(t);
	}, fs.readFileSync(path.join(ROOT, 'src/demo/limerick.txt'), 'utf8').replace(/\r\n?/g, '\n'));
	r = await until(page, settled, 14000);
	await page.waitForTimeout(Math.max(0, 14000 - (r.ms || 14000)));
	const tale = await page.evaluate(() => ({ seen }));
	const words = Object.values(tale.seen).map(s => s.filter(x => !/looking|unknown/.test(x)));
	check('an answer shows before it is known to be the shortest', words.some(w => w.length > 1 && !/shortest/.test(w[0])), words.map(w => w.join(' > ')).slice(0, 3).join(' | '));
	check('the number does not count down before your eyes', words.every(w => new Set(w.map(x => x.replace(' (shortest)', ''))).size <= 3), 'most numbers for one level: ' + Math.max(...words.map(w => new Set(w.map(x => x.replace(' (shortest)', ''))).size)));
	check('it never goes from an answer back to looking', Object.values(tale.seen).every(s => { const i = s.findIndex(x => /Winnable/.test(x)); return i < 0 || s.slice(i).every(x => /Winnable/.test(x)); }));
	await shot(page, 'answers-first');

	// ---- a level too big to finish
	await page.evaluate(t => { loadGame(t); }, fs.readFileSync(path.join(ROOT, 'src/demo/plus/enigmash.txt'), 'utf8').replace(/\r\n?/g, '\n'));
	r = await until(page, s => s.levels.length === 1 && s.levels[0].sign === 'unknown', 25000);
	if (r.ms === null) check('a big level (this one was answered, so nothing to check)', true, r.s.levels[0].text);
	else {
		await page.waitForTimeout(600);
		check('a level it gives up on says so', /Not found yet/.test(await text()), (await text()).replace(/\n+/g, ' '));
		await shot(page, 'gave-up');
		await page.click('[data-act=keep]');
		r = await until(page, s => s.levels[0].sign === 'looking', 3000);
		check('Keep looking goes on', r.ms !== null);
		await page.click('[data-act=enough]');
		r = await until(page, s => s.levels[0].sign === 'unknown', 4000);
		check('Stop looking stops', r.ms !== null);
	}

	// ---- the switch, and narrow windows
	await page.click('.live-switch');
	check('off means off', await page.evaluate(() => LiveUI.look().workers === 0 && !document.querySelector('.live-chip') && document.querySelector('.live-switch').getAttribute('aria-checked') === 'false'));
	await page.reload();
	await page.waitForTimeout(500);
	check('and it is remembered', !(await look(page)).on);
	await page.focus('.live-switch');
	await page.keyboard.press('Enter');
	check('the keyboard turns it on again', (await look(page)).on);
	check('no errors on the page', page.errors.length === 0, page.errors[0]);
	await page.setViewportSize({ width: 1024, height: 700 });
	await page.evaluate(() => resize_widths(700));
	await page.waitForTimeout(500);
	check('fits a narrow panel', await page.evaluate(() => { const p = document.getElementById('livePanel'); return p.scrollWidth <= p.clientWidth; }));
	await shot(page, 'narrow');
	await page.context().close();

	// ---- places that refuse things
	for (const [name, url, options, kind] of [
		['opened from a disk', 'file://' + path.join(ROOT, 'src/editor.html'), {}, 'frame'],
		['no workers', PAGE, { before: () => { window.Worker = function () { throw new Error('refused'); }; } }, 'frame'],
	]) {
		page = await open(url, options);
		r = await until(page, settled, 15000);
		check(name + ': still works', r.ms !== null && r.s.kind === kind, `${r.ms} ms, ${r.s.kind}`);
		await page.context().close();
	}
	// ---- several workers on the level being worked on, and only there
	page = await open(PAGE, { before: () => {
		const Real = window.Worker;
		window.solves = [];
		window.Worker = function (url) { const w = new Real(url), post = w.postMessage.bind(w); w.postMessage = m => { if (m.type === 'solve') window.solves.push(m); post(m); }; return w; };
		Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 });
	} });
	await until(page, settled);
	await page.evaluate(() => { solves.length = 0; });
	await page.evaluate(t => { loadGame(t); }, fs.readFileSync(path.join(ROOT, 'src/demo/plus/enigmash.txt'), 'utf8').replace(/\r\n?/g, '\n'));
	await until(page, s => s.levels.length === 1 && s.levels[0].sign === 'unknown', 40000);
	const jobs = await page.evaluate(() => [...new Set(solves.filter(m => m.key === LiveUI.look().levels[0].key).map(m => m.part ? m.part.index + '/' + m.part.of : 'whole'))].sort());
	check('a hard level is searched by both workers, each in its own way', jobs.join() === '0/2,1/2', jobs.join());
	await page.evaluate(t => { solves.length = 0; loadGame(t); }, crates.replace(/^title .*/m, 'title Crates again'));
	await until(page, s => settled(s) && s.levels.length > 1);
	const others = await page.evaluate(() => { const first = LiveUI.look().levels[LiveUI.look().selected].key; return solves.filter(m => m.part && m.key !== first).length; });
	check('other levels are not split', others === 0);
	await page.context().close();

	// ---- the explainer hangs, or reading does
	const hangs = `(source) => { if (/zzslow/.test(source)) for (const t = Date.now(); Date.now() - t < 60000;); return [{ line: 5, kind: 'x', title: 'Said before', text: 'Text.', confidence: 0.6 }]; }`;
	page = await open(PAGE, { explain: hangs });
	await until(page, s => s.problem, 6000);
	await page.evaluate(() => editor.replaceRange('\n(zzslow)\n', { line: editor.lastLine(), ch: 0 }));
	await page.waitForTimeout(1500);
	check('what was said stays while the text is looked at again', (await look(page)).problem && (await look(page)).problem.title === 'Said before');
	r = await until(page, s => s.explained, 30000);
	check('and when that takes too long', r.ms !== null && !!r.s.problem && r.s.problem.title === 'Said before', r.ms + ' ms');
	// Typing again and again while explanations hang must not hold up the answers.
	const late = [];
	for (const key of ['#', '.', '#']) {
		const l = (await look(page)).levels[1], t = Date.now();
		await page.evaluate(([line, k]) => { editor.setCursor(line, 4); editor.replaceRange(k, { line, ch: 4 }, { line, ch: 5 }, '+input'); }, [l.line, key]);
		await until(page, s => s.read && s.status === 'ok' && s.levels[1].key !== l.key && s.levels[1].sign !== 'looking', 15000);
		late.push(Date.now() - t);
	}
	check('an explanation that never ends does not hold up the answers', Math.max(...late) < 2500, late.join(', ') + ' ms');
	await page.context().close();

	page = await open(PAGE, { csp: "script-src 'self'" });
	r = await until(page, s => s.blocked, 15000);
	check('building code is refused: says so', !!r.s.blocked, r.s.blocked);
	await shot(page, 'blocked');
	await page.context().close();
}

// ================ what worked before, and corrections
async function history() {
	// ---- what worked before
	page = await open();
	const body = () => page.$eval('.live-body', e => e.innerText.replace(/\n+/g, ' / '));
	const lineAt = t => page.evaluate(x => editor.getValue().split('\n').findIndex(l => l.startsWith(x)), t);
	// Changes part of a line as typing would, and leaves the cursor there.
	const edit = async (start, from, to) => {
		const l = await lineAt(start);
		await page.evaluate(([l, a, b]) => { const t = editor.getLine(l), i = t.indexOf(a); editor.focus(); editor.setCursor(l, i); editor.replaceRange(b, { line: l, ch: i }, { line: l, ch: i + a.length }, '+input'); }, [l, from, to]);
		return l;
	};
	const rest = async () => { await until(page, settled); await page.waitForTimeout(1500); };
	const code = () => page.evaluate(() => editor.getValue());
	await rest();
	await edit('author', 'The Workshop', 'Someone');
	await rest();
	const slip = await edit('[ > Pushers | Pushable', 'Pushable ] ->', 'Pushabel ] ->');
	await page.waitForTimeout(700);
	check('nothing about it while the line is being typed', !await page.$('[data-act=putback]'));
	await edit('message Two crates', 'Two crates', 'A pair of crates');
	await page.waitForSelector('[data-act=putback]', { timeout: 8000 }).catch(() => {});
	let news = await body();
	check('a slip: the line that broke the game, with the explanation of it', news.includes('This worked before you changed line ' + (slip + 1) + '.') && /Pushabel/.test(news) && (news.match(/This worked/g) || []).length === 1, news);
	await shot(page, 'worked-before');
	const broken = await code();
	await page.keyboard.press('Alt+l');
	await page.focus('[data-act=putback]');
	await page.keyboard.press('Enter');
	const mended = await code();
	check('Put it back changes that line only', mended === broken.replace('Pushabel', 'Pushable') && /A pair of/.test(mended) && /Someone/.test(mended));
	r = await until(page, settled);
	check('and the game works again', r.ms !== null);
	await page.keyboard.press('Control+z');
	check('one undo takes that back', await code() === broken);
	await page.keyboard.press('Control+y');
	await rest();

	const cut = await edit('[ > Pushers | Pushable', '| > Pushable ]', '| Pushable ]');
	await page.waitForSelector('[data-act=putback]', { timeout: 15000 }).catch(() => {});
	news = await body();
	check('a rule edit that no level survives', news.includes('could be won before you changed line ' + (cut + 1) + '.') && /So could levels/.test(news), news);
	await page.waitForFunction(() => /doesn.t push/.test((document.querySelector('.live-lead .live-say') || {}).textContent), null, { timeout: 15000 }).catch(() => {});
	check('the note about that line leads, with the button beside it', await page.$$eval('.live-lead', e => e.length === 1 && /doesn.t push/.test(e[0].querySelector('.live-say').textContent) && !!e[0].querySelector('[data-act=putback]')), await body());
	await shot(page, 'could-be-won');
	await page.click('[data-act=hide], [data-act=meantback]');
	await page.waitForTimeout(3500);
	check('That\'s on purpose puts it away', !await page.$('[data-act=putback]') && !/could be won/.test(await body()), await body());
	await page.evaluate(() => editor.undo());
	await rest();

	const first = (await look(page)).levels[0].line;
	await page.evaluate(l => { editor.setCursor(l, 4); editor.replaceRange('#', { line: l, ch: 4 }, { line: l, ch: 5 }, '+input'); }, first + 1);
	await page.waitForSelector('[data-act=putback]', { timeout: 15000 }).catch(() => {});
	news = await body();
	check('a wall in the way: which row did it', /^Level 1 .*Can't be won/.test(news) && news.includes('This level could be won before you changed line ' + (first + 2) + '.'), news);
	await shot(page, 'wall');
	await page.click('[data-act=gotoback]');
	check('Go to line goes to it', await page.evaluate(() => editor.getCursor().line) === first + 1);
	await page.click('[data-act=putback]');
	r = await until(page, settled);
	check('and Put it back opens the way', r.s.levels[0].sign === 'won');

	await rest();
	await page.evaluate(l => { editor.replaceRange('late [ Filler |\n', { line: l, ch: 0 }, undefined, '+input'); editor.setCursor(l, 15); }, await lineAt('late [ Filler Hole'));
	await page.waitForTimeout(4500);
	check('a new line that is not finished is not news', !/This worked/.test(await body()) && (await look(page)).status === 'broken');
	await page.evaluate(() => editor.setCursor(0, 0));
	await page.waitForTimeout(300);
	check('it is once the cursor has left', /before you added line/.test(await body()) && !!await page.$('[data-act=putback]'), await body());
	await page.click('[data-act=putback]');
	check('and it is taken out whole', !/late \[ Filler \|\n/.test(await code()));
	await page.evaluate(t => loadGame(t), crates.replace('[ > Pushers | Pushable ] ->', '[ > Pushers | Pushabel ] ->'));
	await page.waitForTimeout(4500);
	check('another game has no history', (await look(page)).status === 'broken' && !/This worked/.test(await body()));
	check('no errors on the page', page.errors.length === 0, page.errors[0]);
	await page.context().close();

	// ---- how sure a remark has to be, and whose reason counts
	page = await open(PAGE, { explain: `() => [{ line: 1, kind: 'a', title: 'Hardly', text: 'T.', confidence: 0.45 }, { line: 2, kind: 'b', title: 'Perhaps', text: 'T.', confidence: 0.55 }]` });
	await until(page, s => settled(s) && s.problem, 6000);
	await page.waitForTimeout(300);
	check('a remark nobody is sure of is left unsaid', await page.$eval('.live-body', e => /Perhaps/.test(e.innerText) && !/Hardly/.test(e.innerText)));
	const corner = require('./insight-cases.js').find(c => /more crates than/.test(c.note)).source;
	const draw = (map, win) => corner.replace(/#######\n[^]*$/, map.join('\n') + '\n').replace('All Target on Crate', win);
	for (const [map, win, wants] of [
		[['#####', '#*.O#', '#P..#', '#####'], 'All Target on Crate', /The crate at row 2, column 2 can never be moved/],
		[['#####', '#*.O#', '#P..#', '#####'], 'All Crate on Target', /The crate at row 2, column 2 can never be moved/],
		[['#######', '#P*.#O#', '#...#.#', '#######'], 'All Crate on Target', /No crate can ever get to the target at row 2, column 6/],
		[['######', '#P..##', '#..#O#', '######'], 'Some Player on Target', /The player can never get to the target at row 3, column 5/],
	]) {
		await page.evaluate(t => loadGame(t), draw(map, win));
		await until(page, s => s.read && s.levels.length === 1 && s.levels[0].sign === 'impossible', 6000);
		await page.waitForTimeout(500);
		const says = await page.$eval('.live-body', e => e.innerText.replace(/\n+/g, ' / '));
		check('why it can\'t be won, the right way round: ' + win, wants.test(says) && !/target can/.test(says), says);
	}
	await page.context().close();

	// ---- in an exercise that doesn't compile, one thing at a time
	page = await open(PAGE, { explain: `(source, compiled) => [{ line: compiled.errors.length ? compiled.errors[0].line : 1, kind: 'a', title: 'The slip', text: 'T.', confidence: 0.9 }, { line: 8, kind: 'b', title: 'Nonsense', text: 'T.', confidence: 0.9 }]` });
	const slipped = fs.readFileSync(path.join(ROOT, 'drills/01-push/starter.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/^RULES\n=+\n/m, m => m + '\n[ > Player | Craet ] -> [ > Player | > Craet ]\n');
	for (const [source, notes] of [[slipped, 'The slip'], [slipped.replace('Drill 01: ', ''), 'The slip, Nonsense']]) {
		await page.evaluate(x => loadGame(x), source);
		await until(page, s => s.status === 'broken' && s.explained && s.problem, 10000);
		await page.waitForTimeout(300);
		const next = !!await page.$('.live-body [data-act=next]');
		check('notes on a game that doesn\'t compile: ' + notes, next === /Nonsense/.test(notes) && (await body()).includes('The slip'), await body());
	}
	await page.context().close();

	// ---- a correction to several lines: change one, take one out, add one
	page = await open(PAGE, { explain: `(source, compiled, options) => {
		const l = source.split('\\n'), i = l.indexOf('RULES') + 1;
		if (!/^Undo me/m.test(source) || typeof options.compile !== 'function') return [];
		return [{ line: 2, kind: 'x', title: 'Three lines', text: 'Text.', confidence: 0.9, related: [{ line: 5, text: 'the other one' }],
			fix: { line: 2, before: l[1], after: null, more: [{ line: 1, before: l[0], after: 'title One\\nauthor Two' }, { line: 4, before: l[3], after: '' }] } }];
	}` });
	await page.evaluate(t => loadGame('title First\nUndo me\n(a)\n(b)\n(c)\n' + t.replace(/^title.*\n/, '').replace(/^author.*\n/m, '')), crates);
	await until(page, s => s.problem, 6000);
	await page.waitForTimeout(200);
	const old = await page.evaluate(() => editor.getValue());
	check('a correction to several lines shows them all', (await page.$$eval('.live-fix > div', e => e.map(x => x.textContent))).length === 3, (await page.$$eval('.live-fix > div', e => e.map(x => x.textContent))).join(' | '));
	check('and offers the related line', !!await page.$('[data-act=related0]'));
	await shot(page, 'several-lines');
	await page.click('[data-act=fix]');
	const five = await page.evaluate(() => editor.getValue().split('\n').slice(0, 5).join('|'));
	check('Put this right changes all of them', five === 'title One|author Two|(a)||(c)', five);
	await page.keyboard.press('Control+z');
	check('and one undo takes them all back', old === await page.evaluate(() => editor.getValue()));
	await page.context().close();
}

const PARTS = { panel, exercises, searching, history };
(async () => {
	const PORT = await new Promise(done => { const s = require('net').createServer(); s.listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });
	PAGE = `http://localhost:${PORT}/src/editor.html`;
	const server = spawn(process.execPath, [path.join(ROOT, 'puzzlescript-map-editor/src/serve.js'), '--root', ROOT, '--port', String(PORT)], { stdio: 'ignore' });
	await new Promise(done => setTimeout(done, 700));
	browser = await playwright.chromium.launch();
	const only = process.argv.includes('--part') ? process.argv[process.argv.indexOf('--part') + 1].split(',') : Object.keys(PARTS);
	for (const name of only) try { await PARTS[name](); }
	catch (e) { failed++; console.log('FAIL stopped: ' + e.message.split('\n')[0] + '\n' + (e.stack || '').split('\n').filter(l => /ui-test/.test(l))[0]); }
	await browser.close();
	server.kill();
	console.log(failed ? failed + ' failed' : 'all good');
	process.exit(failed ? 1 : 0);
})();
