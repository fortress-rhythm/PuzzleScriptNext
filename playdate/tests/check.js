#!/usr/bin/env node
// Converts games and compares them with the original engine, move by move.
//   node tests/check.js [--moves 20000] [--ms 60000] [--seed 1] [--jobs 4] files... (or --open / --holdout)
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync, spawn } = require('child_process');
const root = path.join(__dirname, '..'), demo = path.join(process.env.PSNEXT || path.join(root, '..'), 'src/demo');
const build = process.env.PSBUILD || path.join(root, 'build'), replay = path.join(build, 'replay');
const a = process.argv.slice(2), o = { moves: 20000, ms: 1e9, seed: 1, jobs: Math.max(1, os.cpus().length), files: [] };
while (a.length) { const x = a.shift(); if (x == '--one') o.one = true; else if (x == '--json') o.json = a.shift(); else if (x == '--open' || x == '--holdout') o.files.push(...fs.readFileSync(path.join(__dirname, x.slice(2) + '.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f))); else if (x.startsWith('--')) o[x.slice(2)] = +a.shift(); else o.files.push(x); }

function one(file) {
	const { convert, makeEngine } = require('../converter/convert.js'), { trace } = require('./trace.js');
	const r = { game: path.relative(demo, file).startsWith('..') ? path.basename(file) : path.relative(demo, file) };
	try {
		const ctx = makeEngine(), c = convert(ctx, fs.readFileSync(file, 'utf8'), { silent: true });
		r.rules = c.rules; r.bytes = c.data.length; if (c.errors.length) r.warning = c.errors[0].slice(0, 160);
		const base = path.join(build, r.game.replace(/[^\w.-]/g, '_') + '.' + o.seed); fs.writeFileSync(base + '.psd', c.data);
		const t = trace(ctx, c.sounds, o); Object.assign(r, t.info); fs.writeFileSync(base + '.trace', t.data);
		const p = spawnSync(replay, [base + '.psd', base + '.trace'], { encoding: 'utf8', timeout: 300000 });
		r.ok = p.status === 0; r.out = (p.stdout || '').trim().split('\n')[0] || 'crash ' + (p.signal || p.status); if (!r.maps) { r.ok = false; r.out = 'no playable levels'; }
	} catch (e) { r.ok = false; r.out = 'convert: ' + String(e && e.message || e).slice(0, 200); }
	return r;
}
if (o.one) { console.log(JSON.stringify(one(o.files[0]))); process.exit(0); }
fs.mkdirSync(build, { recursive: true });
const cc = spawnSync('cc', ['-O2', '-g', '-std=gnu11', '-o', replay, path.join(__dirname, 'replay.c'), path.join(root, 'runtime/engine.c')], { stdio: 'inherit' }); if (cc.status) process.exit(1);
const q = [...o.files], res = []; let live = 0;
function next() {
	while (live < o.jobs && q.length) {
		const f = q.shift(); live++; let out = '';
		const p = spawn(process.execPath, ['--stack-size=4000', __filename, '--one', '--moves', o.moves, '--ms', o.ms, '--seed', o.seed, f], { stdio: ['ignore', 'pipe', 'inherit'] });
		p.stdout.on('data', d => out += d); p.on('close', () => { live--; let r; try { r = JSON.parse(out); } catch (e) { r = { game: f, ok: false, out: 'crashed' }; } res.push(r); if (!r.ok || o.files.length < 8) console.log(r.ok ? 'ok  ' : 'BAD ', r.game, `${r.moves || 0} moves ${r.wins || 0} wins, ${r.rules || 0} rules:`, r.out, r.warning ? '| ' + r.warning : ''); next(); });
	}
	if (!live && !q.length) { const good = res.filter(r => r.ok); console.log(`${good.length} of ${res.length} games match, ${good.reduce((n, r) => n + r.moves, 0)} moves compared`); if (o.json) fs.writeFileSync(o.json, JSON.stringify(res.sort((x, y) => x.game < y.game ? -1 : 1), null, 1)); process.exit(good.length == res.length ? 0 : 1); }
}
next();
