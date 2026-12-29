#!/usr/bin/env node
// Checks that leaving the look ahead of an "again" for the next frame cannot be
// seen or heard (see tests/speed-frames.c). Uses the games check.js left in PSBUILD.
//   node tests/speed-frames.js [--frames 2000] [--seeds 2] files.psd...
'use strict';
const path = require('path'), { spawnSync } = require('child_process'), root = path.join(__dirname, '..'), build = process.env.PSBUILD || path.join(root, 'build');
const o = { frames: 2000, seeds: 2, files: [] }; for (const a = process.argv.slice(2); a.length;) { const x = a.shift(); if (x.startsWith('--')) o[x.slice(2)] = +a.shift(); else o.files.push(x); }
const make = (name, ...f) => { const out = path.join(build, name), p = spawnSync('cc', ['-O2', '-std=gnu11', ...f, '-o', out, ...['tests/speed-frames.c', 'runtime/engine.c', 'runtime/ui.c'].map(x => path.join(root, x))], { stdio: 'inherit' }); if (p.status) process.exit(1); return out; };
const two = [make('frames-split'), make('frames-whole', '-DLONG_FRAME=100000')]; let bad = 0, split = 0, used = 0;
for (const f of o.files) for (let seed = 1; seed <= o.seeds; seed++) {
	const [a, b] = two.map(e => spawnSync(e, [f, seed, o.frames], { encoding: 'utf8', maxBuffer: 1 << 30 })), x = a.stdout.split('\n'), y = b.stdout.split('\n'), i = x.findIndex((l, k) => l != y[k]);
	if (a.status || b.status || i >= 0 || x.length != y.length) { bad++; console.log('BAD ', path.basename(f), 'seed', seed, a.status, b.status, '\n  ' + x[i] + '\n  ' + y[i]); }
	split += +a.stderr; used += +a.stderr > 0; if (+b.stderr) { bad++; console.log('BAD  the whole one split a turn'); }
}
console.log(`${o.files.length * o.seeds - bad} of ${o.files.length * o.seeds} runs the same; ${split} turns were split, in ${used} runs`); process.exit(bad ? 1 : 0);
