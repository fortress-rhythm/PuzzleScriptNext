#!/usr/bin/env node
// Runs a converted game in the web build and writes pictures of the screen.
//   node tests/screens.js game.psd out-prefix script...
// Script words: u d l r a b (press), w500 (wait ms), crank-90, shot, sj3 (jump to level index 3)
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
function png(w, h, gray) { // 8-bit greyscale
	const raw = Buffer.alloc((w + 1) * h); for (let y = 0; y < h; y++) gray.copy(raw, y * (w + 1) + 1, y * w, y * w + w);
	const crc = b => { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
	const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length); o.write(t, 4); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
	const hd = Buffer.alloc(13); hd.writeUInt32BE(w); hd.writeUInt32BE(h, 4); hd[8] = 8;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', hd), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
class Player {
	constructor(psd, save, seed = 1) {
		const m = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '../build/runtime.wasm')));
		this.sounds = []; this.saved = null;
		this.x = new WebAssembly.Instance(m, { env: { sound: s => this.sounds.push(s), save: (p, n) => { this.saved = Buffer.from(this.mem(p, n)); }, seed: () => seed++ } }).exports;
		const put = b => { const p = this.x.pl_alloc(b.length); this.mem(p, b.length).set(b); return p; };
		if (!this.x.open(put(psd), psd.length, save ? put(save) : 0, save ? save.length : 0)) throw Error('could not open');
		this.time = 0; this.frame(0);
	}
	mem(p, n) { return new Uint8Array(this.x.memory.buffer, p, n); }
	frame(held, crank = 0, ms = 33) { this.time += ms; return this.x.frame(ms, held, crank); }
	wait(ms) { for (; ms > 0; ms -= 33) this.frame(0); }
	press(k) { this.frame({ l: 1, r: 2, u: 4, d: 8, b: 16, a: 32 }[k]); this.wait(200); }
	pixels() { const fb = this.mem(this.x.screen(), 52 * 240), g = Buffer.alloc(400 * 240); for (let y = 0; y < 240; y++) for (let x = 0; x < 400; x++) g[y * 400 + x] = fb[y * 52 + (x >> 3)] >> (7 - (x & 7)) & 1 ? 255 : 0; return g; }
	png() { return png(400, 240, this.pixels()); }
}
module.exports = { Player, png };
if (require.main === module) {
	const [f, out, ...s] = process.argv.slice(2), p = new Player(fs.readFileSync(f)); let n = 0;
	for (const w of s) { if (w == 'shot') fs.writeFileSync(`${out}${n++}.png`, p.png()); else if (/^w\d/.test(w)) p.wait(+w.slice(1)); else if (w.startsWith('crank')) { p.frame(0, +w.slice(5)); p.wait(66); } else if (w.startsWith('sj')) { p.x.jump(+w.slice(2)); p.wait(66); } else p.press(w); }
	console.log('level', p.x.info(0), 'undo', p.x.info(1), 'title', p.x.info(2), 'sounds', p.sounds.join(' '), 'save', p.saved && p.saved.length);
}
