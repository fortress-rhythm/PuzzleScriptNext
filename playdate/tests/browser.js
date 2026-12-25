#!/usr/bin/env node
// Checks that converting in the page gives exactly the file that Node gives.
//   node web/build-page.js && node tests/browser.js [--open] [files...]
// It also compares what the page shows about the game, and one run with the
// game's own art and words files in play.
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const { convert, makeEngine } = require('../converter/convert.js'), { formatArt } = require('../converter/art.js'), { describe, problems, leftOut } = require('../web/describe.js');
const page = path.join(__dirname, '../build/page'), demo = path.join(process.env.PSNEXT || path.join(__dirname, '../..'), 'src/demo');
const TYPES = { html: 'text/html', js: 'text/javascript', json: 'application/json' };
// No turning text into code: the page must not depend on being allowed to.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:";
const serve = () => new Promise(done => { const s = http.createServer((q, r) => { const f = path.join(page, path.basename(q.url.split('?')[0]) || 'index.html'); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': TYPES[f.split('.').pop()] || 'text/plain', 'content-security-policy': CSP }); r.end(fs.readFileSync(f)); }).listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${s.address().port}/`, close: () => s.close() })); });
module.exports = { serve };

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function inNode(src, opt) {
	let ctx; try { ctx = makeEngine(); const r = convert(ctx, src, opt); return { sha: sha(r.data), bytes: r.data.length, about: JSON.stringify([describe(ctx, r), problems(ctx), leftOut(ctx, r)]), sounds: r.sounds.filter(s => /^\d/.test(s)).length, r }; }
	catch (e) { return { failed: String(e.message || e), about: JSON.stringify(problems(ctx)) }; }
}
const inPage = (tab, src, opt) => tab.evaluate(({ src, opt }) => new Promise((done, no) => {
	const w = new Worker('worker.js'); w.onerror = e => no(new Error(e.message || 'worker'));
	w.onmessage = async ({ data: d }) => { w.terminate(); if (d.failed) return done({ failed: d.failed, about: JSON.stringify(d.problems) });
		const h = await crypto.subtle.digest('SHA-256', d.data); done({ sha: [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''), bytes: d.data.length, about: JSON.stringify([{ rules: d.rules, objects: d.objects, texts: d.texts }, d.problems, d.leftOut]) }); };
	w.postMessage({ src, opt });
}), { src, opt });

async function main() {
	const files = []; for (const a of process.argv.slice(2)) if (a == '--open') files.push(...fs.readFileSync(path.join(__dirname, 'open.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f))); else files.push(a);
	const web = await serve(), browser = await require('playwright').chromium.launch(), tab = await browser.newPage(); await tab.goto(web.url + 'runtime.js');
	let same = 0, dressed = 0, sounds = 0, bytes = 0, refused = 0, bad = 0;
	for (const f of files) {
		const src = fs.readFileSync(f, 'utf8'), a = inNode(src, {}), b = await inPage(tab, src, {}), ok = a.sha == b.sha && a.failed == b.failed && a.about == b.about;
		if (!ok) { bad++; console.log('BAD ', path.basename(f), a.sha, b.sha, a.failed || '', b.failed || '', a.about == b.about ? '' : 'the description differs'); continue; }
		if (a.failed) { refused++; console.log('both refuse', path.basename(f), a.failed); continue; }
		same++; sounds += a.sounds; bytes += a.bytes;
		// the same again with an art file and a words file
		const opt = { art: formatArt(a.r.art), words: a.r.texts.map(t => `${t.id}: Ünique ${t.id}\\n★ two`).join('\n') };
		let c = inNode(src, opt), d = await inPage(tab, src, opt); if (c.sha == d.sha && c.failed == d.failed) dressed++; else { bad++; console.log('BAD with art and words', path.basename(f), c.failed || '', d.failed || ''); }
	}
	console.log(`${same} of ${files.length} games: same bytes in the browser and in Node (${bytes} bytes, ${sounds} sounds), ${dressed} also with art and words files; ${refused} refused by both; ${bad} different`);
	await browser.close(); web.close(); process.exit(bad ? 1 : 0);
}
if (require.main === module) main();
