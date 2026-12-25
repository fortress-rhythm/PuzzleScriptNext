#!/usr/bin/env node
// Plays through the try-out page in Chromium, the way a visitor would.
//   node tests/page.js [folder for pictures]
// Needs build/page with charmroach.json and sokobam.json in it.
'use strict';
const fs = require('fs'), path = require('path'), { serve } = require('./browser.js'), demo = path.join(process.env.PSNEXT || path.join(__dirname, '../..'), 'src/demo');
const shots = process.argv[2]; if (shots) fs.mkdirSync(shots, { recursive: true });
const { convert, makeEngine } = require('../converter/convert.js'), { Player } = require('./screens.js');
let bad = 0, good = 0; const check = (what, ok, more = '') => { if (ok) good++; else { bad++; console.log('BAD ', what, more); } };
const GAME = fs.readFileSync(path.join(demo, 'sokoban_basic.txt'), 'utf8').replace(/^title .*$/m, 'title Crates <b>& Co</b>').replace('levels', 'LEVELS').replace(/(LEVELS\s*\n=+\s*\n)/i, '$1\nmessage hello from the maker\n');
// a stand-in for what claude.ai offers a page
const FAKE = () => { const rows = JSON.parse(localStorage.getItem('fake-db') || '{}'), saved = window.saved = []; window.rows = rows;
	const db = { doc: p => ({ set: async v => { rows[p] = v; localStorage.setItem('fake-db', JSON.stringify(rows)); } }), collection: k => ({ get: async () => ({ docs: Object.keys(rows).filter(p => p.startsWith(k + '/')).map(p => ({ data: () => rows[p] })) }) }) };
	window.claude = { use: async n => n == 'db' ? db : n == 'downloads' ? { save: async ({ filename, data }) => { saved.push([filename, [...new Uint8Array(await data.arrayBuffer())]]); } } : null }; };

async function run(browser, web, width, dark, withClaude) {
	const tag = `${width}-${dark ? 'dark' : 'light'}`, cx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: dark ? 'dark' : 'light', hasTouch: width < 500 }), p = await cx.newPage(), errors = [];
	await p.route(/fonts\.g/, r => r.abort());
	await p.route(web.url, async r => { const a = await r.fetch(), t = await a.text(); await r.fulfill({ response: a, body: t.replace('<script>{', '<script>').replace('}</script>', '</script>') }); }); // the page keeps its names in a block; the checks need to see them
	p.setDefaultTimeout(8000); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() == 'error' && !/ERR_FAILED/.test(m.text())) errors.push(m.text()); });
	if (withClaude) await p.addInitScript(FAKE);
	const ok = (what, v, more) => check(tag + ': ' + what, v, more), wait = ms => p.waitForTimeout(ms);
	const info = k => p.evaluate(k => document.querySelector('#lcd') && game.x.info(k), k), press = async (k, n = 1) => { while (n--) { await p.keyboard.press(k); await wait(90); } };
	const screen = () => p.evaluate(() => { const c = document.getElementById('lcd'), d = c.getContext('2d').getImageData(0, 0, 400, 240).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = h * 31 + d[i] | 0; return h; });
	const ready = () => p.waitForFunction(() => { try { return game && data && !game.dead; } catch (e) { return false; } }), shot = async n => { if (shots) await p.screenshot({ path: path.join(shots, `${n}-${tag}.png`) }); }, full = async n => { if (shots) await p.screenshot({ path: path.join(shots, `${n}-${tag}.png`), fullPage: true }); };
	const wide = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth), focus = () => p.evaluate(() => document.activeElement.id || document.activeElement.tagName), text = s => p.locator(s).innerText();

	const apart = () => p.evaluate(() => document.querySelector('.ab').getBoundingClientRect().left - document.querySelector('.dp').getBoundingClientRect().right);
	// ---- a built-in game: keys, buttons, crank, undo
	await p.goto(web.url); await ready(); ok('opens Charmroach', (await text('.gname >> nth=0')).length && await p.evaluate(() => cur) == 'charmroach'); ok('no sideways scroll', await wide() <= 0, await wide()); ok('screen buttons do not touch', await apart() >= 8, await apart());
	if (width == 390) { await p.setViewportSize({ width: 360, height: 780 }); ok('fits 360 px', await wide() <= 0 && await apart() >= 8, `${await wide()} ${await apart()}`); await p.setViewportSize({ width, height: 900 }); }
	await p.click('[data-id=sokobam]'); await p.waitForFunction(() => cur == 'sokobam'); ok('mouse click on a game gives the keys to it', await focus() == 'lcd', await focus());
	await press('x'); await wait(500); for (let i = 0; i < 4 && await p.evaluate(() => !game.x.info(3)); i++) { await press('x'); await wait(300); }
	while (await p.evaluate(() => { const g = game.x; return !g.info(1); }) && bad < 50) { const u = await info(1); for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) await press(k); if (await info(1) == u) { await press('x'); await wait(400); } }
	const moves = await info(1); ok('arrow keys move', moves > 0, moves); const before = await screen(); await shot('play');
	await press('z'); ok('Z takes a move back', await info(1) == moves - 1);
	await press('ArrowLeft'); await press('ArrowRight'); const m2 = await info(1);
	const cr = await p.locator('#crank').boundingBox(); await p.mouse.move(cr.x + 20, cr.y + 120); await p.mouse.down(); for (let i = 1; i <= 12; i++) await p.mouse.move(cr.x + 20 + i, cr.y + 120 - i * 9); await p.mouse.up(); await wait(120);
	ok('dragging the crank anticlockwise takes moves back', await info(1) < m2, `${m2} ${await info(1)}`);
	for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) await press(k); const m3 = await info(1); await p.locator('#crank').focus(); await p.keyboard.press('ArrowLeft'); await wait(120); ok('crank by key takes back exactly one', await info(1) == m3 - 1, `${m3} ${await info(1)}`);
	const pads = await info(1); for (const l of ['Left', 'Right', 'Up', 'Down']) { await p.locator(`button[aria-label=${l}]`).click(); await wait(80); } ok('screen buttons move', await info(1) > pads);

	// ---- drawing keeps the place
	const level = await info(0), undo = await info(1); ok('something to lose', undo > 0);
	await p.locator('#big').scrollIntoViewIfNeeded(); const s0 = await screen(); const draw = async (x0, y0, x1, y1) => { await p.locator('#big').scrollIntoViewIfNeeded(); const b = await p.locator('#big').boundingBox(); await p.mouse.move(b.x + b.width * x0, b.y + b.height * y0); await p.mouse.down(); await p.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 4 }); await p.mouse.up(); await wait(200); };
	await p.click('#tools [data-t=f1]'); await draw(.5, .5, .5, .5); await p.click('#tools [data-t="0"]'); await draw(.2, .2, .8, .8);
	ok('drawing changes the game', await screen() != s0); ok('drawing keeps level and moves', await info(0) == level && await info(1) == undo && !await info(2), [await info(0), await info(1), await info(2)].join()); await shot('draw');
	const mineNow = () => p.evaluate(() => { const r = store[cur].art[data.objects[obj].name]; return r ? r.join('/') : ''; }), two = await mineNow();
	await draw(.2, .2, .8, .8); ok('a stroke that changes nothing is no step', await p.evaluate(() => past.length) == 2);
	await p.click('#undo'); const one = await mineNow(); ok('undo takes one stroke', one != two && !one.includes('0') && one.includes('1')); await p.click('#undo'); await wait(150); ok('undo to the stand-in', await mineNow() == '' && await screen() == s0); ok('undo is then off', await p.locator('#undo').isDisabled());
	await p.keyboard.press('ArrowDown'); await wait(100); ok('keys stay out of the game after drawing', await info(1) == undo);
	await p.click('#tools [data-t=f1]'); await draw(.5, .5, .5, .5); await p.click('#tools [data-t="0"]'); await draw(.1, .1, .1, .9); const pix = await mineNow(); await p.click('#flip'); ok('flip', await mineNow() == pix.split('/').map(l => [...l].reverse().join('')).join('/'), pix + ' | ' + await mineNow()); await p.click('#turn'); ok('turn', await mineNow() != pix); await p.click('#undo'); await p.click('#undo'); ok('undo flip and turn', await mineNow() == pix);
	await p.click('#copy'); await p.locator('#objs button').nth(1).click(); await p.click('#paste'); ok('copy to another sprite', await mineNow() == pix, await mineNow() + await text('#say')); await p.click('#undo'); ok('undo the paste', await mineNow() == ''); await p.click('#flip'); await p.click('#turn'); ok('an undrawn sprite stays a stand-in', await mineNow() == '');

	// ---- words
	await p.fill('#w-title', 'A NEW NAME'); await wait(900); ok('words keep the place', await info(0) == level && await info(1) == undo && await focus() == 'w-title', await focus());
	await p.keyboard.press('End'); await p.keyboard.type('x'); ok('typing x stays in the box', await p.inputValue('#w-title') == 'A NEW NAMEx' && await info(1) == undo);
	await p.locator('button[aria-label=B\\,\\ take\\ a\\ move\\ back]').click(); await wait(100); ok('pressing B leaves the text box', await focus() == 'lcd' && await info(1) == undo - 1, await focus());

	// ---- switching and coming back
	const board = await screen(); await p.click('[data-id=charmroach]'); await p.waitForFunction(() => cur == 'charmroach'); await p.click('[data-id=sokobam]'); await p.waitForFunction(() => cur == 'sokobam'); await press('x'); await wait(600);
	ok('switching games comes back to the same board', await screen() == board && await info(0) == level); await p.click('[data-id=sokobam]'); await wait(100); ok('picking the open game changes nothing', !await info(2));
	await wait(700); await p.reload(); await ready(); ok('reload opens the last game', await p.evaluate(() => cur) == 'sokobam'); ok('reload keeps words', await p.inputValue('#w-title') == 'A NEW NAMEx'); ok('reload keeps the drawing', await mineNow() == pix); await press('x'); await wait(600); ok('reload keeps the board', await screen() == board);
	if (withClaude) { const k = await p.evaluate(() => Object.keys(window.rows)); ok('same places in the page store', k.some(x => x.startsWith('art/sokobam~')) && k.includes('words/sokobam~title'), k.join()); await p.evaluate(() => localStorage.removeItem('mine-sokobam')); await p.reload(); await ready(); await wait(300); ok('comes back from the page store', await mineNow() == pix && await p.inputValue('#w-title') == 'A NEW NAMEx'); }

	// ---- your own game
	await p.click('#games button:last-child'); ok('own game button leads to the paste box', await focus() == 'src'); await p.click('#go'); ok('empty box', /Paste a game first/.test(await text('#ostat')));
	await p.fill('#src', 'just some text'); await p.click('#go'); ok('not a game', /does not look like/.test(await text('#ostat')));
	const broken = GAME.replace(/^(\[.*->.*)$/m, '$1\n[ > Playr | Crate ] -> [ > Player | > Crate ]'), line = broken.split('\n').findIndex(l => l.includes('Playr')) + 1; await p.fill('#src', broken); await p.click('#go'); await p.waitForFunction(() => /is converted|yet\.|Fix what/.test(document.getElementById('ostat').textContent));
	const btn = p.locator('#found button', { hasText: 'Line ' + line }).first(); ok('error names its line', await btn.count() == 1, line + ' ' + await text('#ostat') + await text('#found')); await p.locator('#own').scrollIntoViewIfNeeded(); await full('errors');
	if (await btn.count()) { await btn.click(); ok('line button selects it', await p.evaluate(() => { const t = document.getElementById('src'); return t.value.slice(t.selectionStart, t.selectionEnd); }) == broken.split('\n')[line - 1]); }
	await p.fill('#src', GAME); await p.click('#go'); await p.waitForFunction(() => cur == 'own-crates-b-co-b' && /^Crates.*is converted/.test(document.getElementById('ostat').textContent) && !document.querySelector('#found button')); await wait(200);
	ok('own game plays, title as text', (await text('#games button:last-child')) == 'Crates <b>& Co</b>' && await focus() == 'lcd', await focus()); ok('says what will not carry over', /What will not carry over[^]*Colours/.test(await text('#found')));
	await press('x'); await wait(500); ok('own game opens on its message', await info(0) == 0); await press('x'); await wait(400); for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) await press(k); const om = await info(1); ok('own game moves', await info(0) == 1 && om > 0, `${await info(0)} ${om}`);
	await p.locator('#big').scrollIntoViewIfNeeded(); await p.click('#tools [data-t=f1]'); await draw(.5, .5, .5, .5); await p.fill('#w-message-1', 'hello again'); await wait(200); ok('own game: drawing and words keep the place', await info(1) == om);
	if (withClaude) {
		ok('own game stays out of the page store', !(await p.evaluate(() => Object.keys(window.rows))).some(k => k.includes('own-')));
		await p.click('#getdata'); await p.click('#getart'); await p.click('#getwords'); await wait(200); await p.click('#getsheet'); await wait(300); const got = Object.fromEntries((await p.evaluate(() => saved)).map(([n, b]) => [n.replace(/.*(\.\w+)$/, '$1'), Buffer.from(b)])); ok('four files', ['.psd', '.art', '.words', '.png'].every(k => got[k]), Object.keys(got).join());
		// the files must be good for the converter on the command line
		const r = convert(makeEngine(), GAME, { art: got['.art'].toString(), words: got['.words'].toString() }), show = d => { const q = new Player(d); const out = [q.pixels()]; for (const k of ['a', 'a', 'l', 'u']) { q.wait(600); q.press(k); q.wait(400); out.push(q.pixels()); } return Buffer.concat(out); };
		ok('art file is read back', r.art.drawn == 1, r.art.drawn); ok('data file and command line show the same screens', show(got['.psd']).equals(show(r.data)));
		// a sheet: blank it, fill one cell at three times the size, bring it back
		if (shots) fs.writeFileSync(path.join(shots, `sheet-${tag}.png`), got['.png']);
		const three = await p.evaluate(async b => { const img = await createImageBitmap(new Blob([new Uint8Array(b)])), pl = sheetPlan(data.objects), c = document.createElement('canvas'); c.width = pl.W * 3; c.height = pl.H * 3; const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, c.width, c.height); const [x, y] = pl.cell(1); g.fillStyle = '#000'; g.fillRect(x * 3, y * 3, pl.w * 3, 3); return [...new Uint8Array(await (await new Promise(d => c.toBlob(d))).arrayBuffer())]; }, [...got['.png']]);
		const was = await p.evaluate(() => JSON.stringify(store[cur].art)); await p.setInputFiles('#png', { name: 's.png', mimeType: 'image/png', buffer: Buffer.from(three) }); await wait(400); const now = await p.evaluate(() => ({ art: store[cur].art, n: data.objects[1].name }));
		ok('sheet comes back', /^2 sprites brought in/.test(await text('#sstat')) && /^0+$/.test(now.art[now.n][0]) && !/[01]/.test(now.art[now.n].slice(1).join('')) && JSON.stringify(Object.assign({}, now.art, { [now.n]: undefined })) == was, await text('#sstat')); await p.click('#undo'); ok('undo takes the sheet back', await p.evaluate(() => JSON.stringify(store[cur].art)) == was);
		await p.setInputFiles('#png', { name: 's.png', mimeType: 'image/png', buffer: Buffer.from(await p.locator('#big').screenshot()) }); await wait(200); ok('wrong picture is refused', /The sheet for this game is/.test(await text('#sstat')), await text('#sstat'));
	} else ok('no download buttons without downloads', !await p.locator('#files').isVisible() && !await p.locator('#sheets').isVisible());
	const art1 = await p.evaluate(() => JSON.stringify(store[cur].art)); await p.click('#hero h1'); await p.evaluate(() => scrollTo(0, 0)); const ob = await screen(); await wait(200); await p.reload(); await ready(); await p.waitForFunction(() => cur && cur.startsWith('own-')); await wait(200);
	ok('reload brings the own game back with drawing and words', await p.evaluate(() => JSON.stringify(store[cur].art)) == art1 && await p.inputValue('#w-message-1') == 'hello again' && await p.inputValue('#src') == GAME.replace(/\r\n?/g, '\n')); await press('x'); await wait(600); ok('and its board', await screen() == ob && await info(0) == 1); ok('reload does not jump', await p.evaluate(() => scrollY) < 50);
	// a new version of the source, with a message in front and a bigger level: words follow their message, sprites keep their size
	const v2 = GAME.replace('message hello from the maker', 'message brand new\nmessage hello from the maker') + '\n\n' + Array(20).fill('#'.repeat(40)).join('\n').replace('##', '#P') + '\n'; await p.setInputFiles('#file', { name: 'crates.txt', mimeType: 'text/plain', buffer: Buffer.from(v2) }); await p.waitForFunction(() => data.texts.some(t => t.text == 'brand new')); await wait(200);
	ok('words follow their message', await p.inputValue('#w-message-1') == 'brand new' && await p.inputValue('#w-message-2') == 'hello again', await p.inputValue('#w-message-2')); ok('drawing still fits', await p.evaluate(() => data.objects.filter(drawn).length) == 1); ok('squeezed level is mentioned', /too big for the screen/.test(await text('#found')), await text('#found'));
	// dropping a file anywhere
	await p.evaluate(t => { const d = new DataTransfer(); d.items.add(new File([t], 'x.txt', { type: 'text/plain' })); for (const k of ['dragover', 'drop']) document.querySelector('#done').dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: d })); }, GAME.replace(/^title .*$/m, 'title Второй')); await p.waitForFunction(() => own.title == 'Второй'); await wait(200); ok('dropped file plays', await p.evaluate(() => cur == own.id && /^own-\w+$/.test(cur)));
	await full('page'); ok('still no sideways scroll', await wide() <= 0, await wide());
	await p.click('#forget'); await p.waitForFunction(() => cur == 'charmroach'); ok('forget', await text('#games button:last-child') == 'Your own game' && await p.evaluate(() => localStorage.getItem('own-game')) === null);
	for (const n of ['own', 'draw', 'write']) if (shots) await p.locator('#' + n).screenshot({ path: path.join(shots, `${n}-${tag}.png`) });
	ok('no script errors', !errors.length, errors.slice(0, 3).join(' | ')); await cx.close(); console.log(tag, 'done');
}
(async () => { const web = await serve(), browser = await require('playwright').chromium.launch(); const only = +process.env.WIDTH || 0; for (const w of [390, 720, 1280].filter(w => !only || w == only)) for (const dark of [false, true]) await run(browser, web, w, dark, dark || w == 720).catch(e => { bad++; console.log('BAD ', w, dark, String(e.stack).slice(0, 700)); }); await browser.close(); web.close(); console.log(`${good} checks passed, ${bad} failed`); process.exit(bad ? 1 : 0); })();
