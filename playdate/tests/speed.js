#!/usr/bin/env node
// Estimates how long each move takes on a Playdate, by running recorded traces
// through the ARM build of the engine in an emulator.
//   node tests/speed.js [--moves 2000] [--ms 20000] [--seed 1] [--again] [--kb 4] [--why [--at step]] [--json out] [--was old.json] files... (or --open)
// Traces are the ones tests/check.js leaves in the build folder (PSBUILD);
// missing ones are made first, --again makes them all anew. --why also shows which functions the time goes to, in the whole trace or in one step.
//
// "whole" is the worst move with both its frames together, "load" the slowest level load or restart.
//
// THIS IS AN ESTIMATE, not a measurement on a device. The emulator counts
// instructions exactly but knows no timing, so cycles are put together from:
//   instructions * CPI       A Cortex-M7 runs up to two a cycle and code like this near one;
//                            1.5 leaves room for branch misses, load delays and divisions.
//   cache misses * FILL      32 bytes from 16-bit SDRAM at half the core clock: about 24 memory
//                            clocks (row, column, 16 transfers), 48 core clocks, and the bus and refresh on top.
//   dirty lines * WRITE      the same the other way.
// The misses come from a model of 4 KB + 4 KB caches, the smallest of the real units (--kb 16 for
// later ones), with the program, its stack and all data in the slow memory.
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const CPI = 1.5, FILL = 70, WRITE = 50, KHZ = 168000;
const root = path.join(__dirname, '..'), demo = path.join(process.env.PSNEXT || path.join(root, '..'), 'src/demo'), build = process.env.PSBUILD || path.join(root, 'build');
const a = process.argv.slice(2), o = { moves: 2000, ms: 20000, seed: 1, kb: 4, files: [] };
while (a.length) { const x = a.shift(); if (x == '--again') o.again = true; else if (x == '--why') o.why = true; else if (x == '--json' || x == '--was') o[x.slice(2)] = a.shift(); else if (x == '--open') o.files.push(...fs.readFileSync(path.join(__dirname, 'open.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f))); else if (x.startsWith('--')) o[x.slice(2)] = +a.shift(); else o.files.push(x); }
const run = (c, args, opt) => spawnSync(c, args, Object.assign({ encoding: 'utf8' }, opt)), must = p => { if (p.status) { console.error(p.stderr || p.stdout || p.error); process.exit(1); } };
fs.mkdirSync(build, { recursive: true });
const plugin = path.join(build, 'speed-plugin.so'), elf = path.join(build, 'speed.elf'), counts = path.join(build, 'speed.txt');
must(run('cc', ['-O2', '-shared', '-fPIC', '-o', plugin, path.join(__dirname, 'speed-plugin.c')]));
must(run('arm-none-eabi-gcc', ['-O2', '-mcpu=cortex-m7', '-mthumb', '-mfpu=fpv5-sp-d16', '-mfloat-abi=hard', '-std=gnu11', '--specs=rdimon.specs', '-Wl,--section-start=.vectors=0', '-Wl,-Ttext=0x60000000', '-o', elf, path.join(__dirname, 'speed.c'), path.join(root, 'runtime/engine.c')]));

const name = f => path.relative(demo, f).startsWith('..') ? path.basename(f) : path.relative(demo, f), base = f => path.join(build, name(f).replace(/[^\w.-]/g, '_') + '.' + o.seed);
const missing = () => o.files.filter(f => !fs.existsSync(base(f) + '.trace'));
if (o.again) for (const f of o.files) fs.rmSync(base(f) + '.trace', { force: true });
// the original engine stops with an error in a few games (after 100 runaway loops, for one), so try shorter runs of those
for (let m = o.moves; m >= 25 && missing().length; m >>= 1) run(process.execPath, [path.join(__dirname, 'check.js'), '--moves', m, '--ms', o.ms, '--seed', o.seed, '--jobs', 1, ...missing()], { stdio: 'inherit' });

const was = o.was ? Object.fromEntries(JSON.parse(fs.readFileSync(o.was)).map(r => [r.game, r])) : {}, res = [];
for (const f of o.files) {
	if (!fs.existsSync(base(f) + '.trace')) { console.log('no trace:', name(f)); continue; }
	const p = run('qemu-system-arm', ['-M', 'mps2-an500', '-display', 'none', '-monitor', 'none', '-serial', 'none', '-semihosting-config', `enable=on,target=native,arg=speed,arg=${base(f)}.psd,arg=${base(f)}.trace`, '-kernel', elf, '-plugin', `file=${plugin},out=${counts},kb=${o.kb}${o.why ? ',why=1' : ''}${o.at === undefined ? '' : ',at=' + o.at * 2}`], { timeout: 1800000 });
	const t = fs.readFileSync(base(f) + '.trace'), text = fs.readFileSync(counts, 'utf8').trim(), rows = text ? text.split('\n').map(l => l.split(' ').map(Number)) : [];
	// Each step is two stretches: the move, and the trial run after an "again" that ui.c leaves for the next frame. What counts is the longer.
	const each = rows.map(([n, i, d, w]) => (n * CPI + (i + d) * FILL + w * WRITE) / KHZ), long = i => i * 2 + (each[i * 2 + 1] > each[i * 2] ? 1 : 0), ms = each.filter((v, i) => i % 2 == 0).map((v, i) => each[long(i)]), both = ms.map((v, i) => each[i * 2] + each[i * 2 + 1]), op = i => t.readUInt32LE(4 + i * 12) & 0xffff;
	const moves = ms.map((v, i) => i).filter(i => op(i) <= 5).sort((x, y) => ms[x] - ms[y]), other = ms.map((v, i) => i).filter(i => op(i) == 6 || op(i) == 8), loads = ms.map((v, i) => i).filter(i => op(i) == 7 || op(i) > 8);
	const max = l => l.reduce((m, i) => Math.max(m, ms[i]), 0), at = q => moves[Math.min(moves.length - 1, Math.floor(q * moves.length))], top = at(1), r1 = v => v === undefined ? 0 : Math.round(v * 100) / 100;
	// steps: a move with everything it sets off through "again" is several, shown over time; 0-4 are keys and 5 a tick
	res.push({ game: name(f), ok: p.status === 0, moves: moves.length, typical: r1(ms[at(.5)]), p99: r1(ms[at(.99)]), worst: r1(ms[top]), step: top, whole: r1(moves.reduce((m, i) => Math.max(m, both[i]), 0)), insns: top === undefined ? 0 : rows[long(top)][0], misses: top === undefined ? 0 : rows[long(top)][1] + rows[long(top)][2], over33: moves.filter(i => ms[i] > 33).length, over50: moves.filter(i => ms[i] > 50).length, undo: r1(max(other)), load: r1(max(loads)) });
	if (o.why) {
		const cost = ([n, i, d, w]) => n * CPI + (i + d) * FILL + w * WRITE, fs_ = p.stderr.trim().split('\n').map(l => l.split(' ')).filter(l => l.length == 5).map(l => [l[0], ...l.slice(1).map(Number)]).filter(l => !/^(hash|main|\?)$/.test(l[0])), all = fs_.reduce((s, l) => s + cost(l.slice(1)), 0);
		console.log(`${name(f)}: share of time, instructions, instruction and data misses`); for (const l of fs_.sort((x, y) => cost(y.slice(1)) - cost(x.slice(1))).slice(0, 12)) console.log('  ' + l[0].padEnd(24) + (cost(l.slice(1)) / all * 100).toFixed(1).padStart(6) + '%' + l.slice(1, 4).map(v => String(v).padStart(12)).join(''));
	}
	if (p.status !== 0) console.log('BAD', name(f), (p.stdout + p.stderr).trim().split('\n')[0]);
}
res.sort((x, y) => y.worst - x.worst);
const num = (v, n) => String(v).padStart(n);
console.log(`estimated ms per move, ${o.kb} KB caches\n${'game'.padEnd(44)} moves  typical     p99   worst ${o.was ? '    was ' : ''} whole   instrs  misses  >33ms  >50ms    undo    load`);
for (const r of res) console.log(r.game.padEnd(44) + num(r.moves, 6) + num(r.typical.toFixed(2), 9) + num(r.p99.toFixed(2), 8) + num(r.worst.toFixed(2), 8) + (o.was ? num(was[r.game] ? was[r.game].worst.toFixed(2) : '-', 8) : '') + num(r.whole.toFixed(2), 8) + num(r.insns, 9) + num(r.misses, 8) + num(r.over33, 7) + num(r.over50, 7) + num(r.undo.toFixed(2), 8) + num(r.load.toFixed(2), 8) + (r.ok ? '' : '  MISMATCH'));
if (o.json) fs.writeFileSync(o.json, JSON.stringify(res, null, 1));
