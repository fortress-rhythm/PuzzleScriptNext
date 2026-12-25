#!/usr/bin/env node
// Converts games and compares them with the original engine, move by move.
//   node tests/check.js [--moves 20000] [--ms 60000] [--seed 1] [--jobs 4] files... (or --open / --holdout)
//   --saves 12   also save and restore at about that many random points (tests/saves.c)
//   --robust     also play with too little memory and with damaged files (tests/robust.c)
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync, spawn } = require('child_process');
const root = path.join(__dirname, '..'), demo = path.join(process.env.PSNEXT || path.join(root, '..'), 'src/demo');
const build = process.env.PSBUILD || path.join(root, 'build'), replay = path.join(build, 'replay');
const a = process.argv.slice(2), o = { moves: 20000, ms: 1e9, seed: 1, saves: 0, jobs: Math.max(1, os.cpus().length), files: [] };
while (a.length) { const x = a.shift(); if (x == '--one') o.one = true; else if (x == '--robust') o.robust = true; else if (x == '--json') o.json = a.shift(); else if (x == '--open' || x == '--holdout') o.files.push(...fs.readFileSync(path.join(__dirname, x.slice(2) + '.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f))); else if (x.startsWith('--')) o[x.slice(2)] = +a.shift(); else o.files.push(x); }

// new pictures and new words for everything, as the try-out page would write them
function changeAll(c) { const { patchGame } = require('../web/player.js'), spr = new Map(); for (let i = 0; i < c.data.readUInt32LE(16); i++) spr.set(i, { w: 5, h: 5, rows: ['01010', '1...1', '.111.', '1...1', '01010'] }); return patchGame(new Uint8Array(c.data), spr, c.texts.map(t => ({ at: t.at, text: 'Changed: ' + t.text + ' é' }))); }

function one(file) {
	const { convert, makeEngine } = require('../converter/convert.js'), { trace } = require('./trace.js');
	const r = { game: path.relative(demo, file).startsWith('..') ? path.basename(file) : path.relative(demo, file) };
	try {
		const ctx = makeEngine(), c = convert(ctx, fs.readFileSync(file, 'utf8'), { silent: true });
		r.rules = c.rules; r.bytes = c.data.length; if (c.errors.length) r.warning = c.errors[0].slice(0, 160);
		const base = path.join(build, r.game.replace(/[^\w.-]/g, '_') + '.' + o.seed); fs.writeFileSync(base + '.psd', c.data);
		const t = trace(ctx, c.sounds, c.texts, o); Object.assign(r, t.info); fs.writeFileSync(base + '.trace', t.data);
		const p = spawnSync(replay, [base + '.psd', base + '.trace'], { encoding: 'utf8', timeout: 300000 });
		r.ok = p.status === 0; r.out = (p.stdout || '').trim().split('\n')[0] || 'crash ' + (p.signal || p.status); if (r.crashes) r.out += ` | the ORIGINAL crashed ${r.crashes} times, on empty MESSAGE levels ${r.crashLevels}`; if (!r.maps) { r.ok = false; r.out = 'no playable levels'; }
		const also = (exe, args) => { if (!r.ok) return; const q = spawnSync(path.join(build, exe), args, { encoding: 'utf8', timeout: 1200000, env: { ...process.env, ASAN_OPTIONS: 'detect_leaks=0' } }); r.ok = q.status === 0; r.out += ' | ' + exe + ': ' + (r.ok ? q.stdout.trim() : (q.stdout + q.stderr).trim().split('\n').slice(0, 14).join('\n    ')); };
		if (o.saves) { fs.writeFileSync(base + '.new.psd', changeAll(c)); also('saves', [base + '.psd', base + '.trace', base + '.new.psd', path.join(build, 'other.psd'), String(o.seed), String(o.saves)]); }
		if (o.robust) also('robust', [base + '.psd', base + '.trace', String(o.seed)]);
	} catch (e) { r.ok = false; r.out = 'convert: ' + String(e && e.message || e).slice(0, 200); }
	return r;
}
if (o.one) { console.log(JSON.stringify(one(o.files[0]))); process.exit(0); }
fs.mkdirSync(build, { recursive: true });
const cc = spawnSync('cc', ['-O2', '-g', '-std=gnu11', '-o', replay, path.join(__dirname, 'replay.c'), path.join(root, 'runtime/engine.c')], { stdio: 'inherit' }); if (cc.status) process.exit(1);
const checked = (exe, ...src) => { if (spawnSync('cc', ['-O1', '-g', '-std=gnu11', '-fsanitize=address,undefined', '-fno-sanitize-recover=undefined', '-o', path.join(build, exe), ...src.map(f => path.join(root, f))], { stdio: 'inherit' }).status) process.exit(1); };
if (o.saves) { checked('saves', 'tests/saves.c'); const { convert, makeEngine } = require('../converter/convert.js'); fs.writeFileSync(path.join(build, 'other.psd'), convert(makeEngine(), fs.readFileSync(path.join(__dirname, 'games/other.txt'), 'utf8'), { silent: true }).data); }
if (o.robust) checked('robust', 'tests/robust.c', 'runtime/engine.c', 'runtime/ui.c');
const q = [...o.files], res = []; let live = 0;
function next() {
	while (live < o.jobs && q.length) {
		const f = q.shift(); live++; let out = '';
		const p = spawn(process.execPath, ['--stack-size=4000', __filename, '--one', '--moves', o.moves, '--ms', o.ms, '--seed', o.seed, '--saves', o.saves, ...(o.robust ? ['--robust'] : []), f], { stdio: ['ignore', 'pipe', 'inherit'] });
		p.stdout.on('data', d => out += d); p.on('close', () => { live--; let r; try { r = JSON.parse(out); } catch (e) { r = { game: f, ok: false, out: 'crashed' }; } res.push(r); if (!r.ok || o.files.length < 8) console.log(r.ok ? 'ok  ' : 'BAD ', r.game, `${r.moves || 0} moves ${r.wins || 0} wins, ${r.rules || 0} rules:`, r.out, r.warning ? '| ' + r.warning : ''); next(); });
	}
	if (!live && !q.length) { const good = res.filter(r => r.ok); console.log(`${good.length} of ${res.length} games match, ${good.reduce((n, r) => n + r.moves, 0)} moves compared`); if (o.json) fs.writeFileSync(o.json, JSON.stringify(res.sort((x, y) => x.game < y.game ? -1 : 1), null, 1)); process.exit(good.length == res.length ? 0 : 1); }
}
next();
