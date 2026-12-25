#!/usr/bin/env node
// A converted game, with the shared runtime, as a Playdate program (.pdx folder or .pdx.zip).
//   node converter/package.js game.txt --id com.you.game [--art f] [--words f] [--images folder]
//        [--version 1.0] [--build 1] [--description text] [--warning text] [-o out] [--runtime pdex.bin] [--simulator pdex.so]
// The images folder may hold card.png (350x155), icon.png (32x32), launchImage.png (400x240)
// and the numbered folders the SDK describes. The art is the game maker's; none is made here.
'use strict';
const SIZES = { card: [350, 155], 'card-pressed': [350, 155], 'card-highlighted': [350, 155], icon: [32, 32], 'icon-pressed': [32, 32], 'icon-highlighted': [32, 32], launchImage: [400, 240], 'launchImage-list': [400, 240], launchImages: [400, 240], 'wrapping-pattern': [400, 240] };

function pdxinfo(o) {
	const one = s => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
	if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+){2,}$/.test(o.id || '')) throw new Error('the game needs an id such as com.yourname.gamename');
	if (!one(o.name)) throw new Error('the game needs a name');
	if (!(Number.isInteger(+o.build) && +o.build > 0)) throw new Error('the build number must be a whole number, higher with every release');
	const l = [['name', o.name], ['author', o.author], ['description', o.description], ['bundleID', o.id], ['version', o.version || '1.0'], ['buildNumber', +o.build], ['imagePath', o.images ? 'images' : ''], ['contentWarning', o.warning], ['pdxversion', o.sdk || 30101]];
	return l.filter(x => one(x[1])).map(x => x[0] + '=' + one(x[1])).join('\n') + '\n';
}

// One picture in the SDK's compiled form. px(x, y) gives 1 white, 0 black, -1 see-through; deflate makes a zlib stream.
async function pdi(w, h, px, deflate) {
	const stride = (w + 15 >> 4) * 2, white = new Uint8Array(stride * h), solid = new Uint8Array(stride * h); let holes = 0;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = px(x, y), at = y * stride + (x >> 3), b = 128 >> (x & 7); if (v > 0) white[at] |= b; if (v >= 0) solid[at] |= b; else holes = 1; }
	const cell = new Uint8Array(16 + stride * h * (1 + holes)); new Uint16Array(cell.buffer, 0, 8).set([w, h, stride, 0, 0, 0, 0, holes ? 7 : 4]); cell.set(white, 16); if (holes) cell.set(solid, 16 + stride * h);
	const z = await deflate(cell), out = new Uint8Array(32 + z.length); out.set([...'Playdate IMG'].map(c => c.charCodeAt(0))); new Uint32Array(out.buffer, 12, 5).set([0x80000000, cell.length, w, h, 0]); out.set(z, 32); return out;
}

// files: [[path, bytes]]. Stored, not compressed: the data is small and this needs no library.
function zip(files) {
	const T = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 0xedb88320 : n >>> 1; return n; }), crc = b => { let c = -1; for (const x of b) c = c >>> 8 ^ T[(c ^ x) & 255]; return ~c >>> 0; };
	const parts = [], dir = []; let at = 0; const enc = new TextEncoder();
	for (const [name, data] of files) {
		const n = enc.encode(name), h = new DataView(new ArrayBuffer(46)), c = crc(data);
		h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x800, true); h.setUint16(14, 0x21, true); h.setUint32(16, c, true); h.setUint32(20, data.length, true); h.setUint32(24, data.length, true); h.setUint16(28, n.length, true); h.setUint32(42, at, true);
		const l = new Uint8Array(30); l.set([0x50, 0x4b, 3, 4]); l.set(new Uint8Array(h.buffer, 6, 24), 4); l.set([0, 0], 28); // the same fields, two bytes earlier
		parts.push(l, n, data); dir.push(new Uint8Array(h.buffer), n); at += 30 + n.length + data.length;
	}
	const size = dir.reduce((s, d) => s + d.length, 0), e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
	const all = [...parts, ...dir, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((s, d) => s + d.length, 0)); let p = 0; for (const b of all) { out.set(b, p); p += b.length; } return out;
}
// images: [[path without extension, {w, h, px}]]
async function pack(o) {
	const files = [['pdxinfo', new TextEncoder().encode(pdxinfo({ ...o, images: (o.images || []).length }))], ['pdex.bin', o.runtime], ['game.psd', o.data]]; if (o.simulator) files.push(['pdex.so', o.simulator]);
	for (const [name, p] of o.images || []) {
		const want = SIZES[name.split('/')[0]]; if (!want) throw new Error(name + ' is not a picture the Playdate uses'); if (p.w != want[0] || p.h != want[1]) throw new Error(`${name} must be ${want[0]} by ${want[1]} pixels, not ${p.w} by ${p.h}`);
		files.push(['images/' + name + '.pdi', await pdi(p.w, p.h, p.px, o.deflate)]);
	}
	return files;
}
module.exports = { pack, pdi, zip, pdxinfo, SIZES };

if (typeof process != 'undefined' && require.main === module) {
	const fs = require('fs'), path = require('path'), zlib = require('zlib'), { convert, makeEngine } = require('./convert.js'), png = require('./png.js');
	const a = process.argv.slice(2), o = { build: 1 }, f = {}; let file;
	while (a.length) { const x = a.shift(); if (/^--(art|words|images|runtime|simulator)$/.test(x)) f[x.slice(2)] = a.shift(); else if (x == '-o') f.out = a.shift(); else if (x.startsWith('--')) o[x.slice(2)] = a.shift(); else file = x; }
	(async () => {
		if (!file) throw new Error('usage: package.js game.txt --id com.you.game (see the top of this file)');
		const r = convert(makeEngine(), fs.readFileSync(file, 'utf8'), { art: f.art && fs.readFileSync(f.art, 'utf8'), words: f.words && fs.readFileSync(f.words, 'utf8') });
		const images = [];
		if (f.images) for (const n of fs.readdirSync(f.images, { recursive: true })) if (/\.png$/i.test(n)) { const p = png.decode(fs.readFileSync(path.join(f.images, n))); images.push([n.replace(/\\/g, '/').slice(0, -4), { w: p.w, h: p.h, px: (x, y) => { const i = (y * p.w + x) * 4; return p.rgba[i + 3] < 128 ? -1 : p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2] > 382 ? 1 : 0; } }]); }
		const files = await pack({ name: r.state.metadata.title, author: r.state.metadata.author, ...o, data: r.data, images, deflate: b => zlib.deflateSync(b), runtime: fs.readFileSync(f.runtime || path.join(__dirname, '../build/pdx-runtime/pdex.bin')), simulator: f.simulator && fs.readFileSync(f.simulator) });
		const out = f.out || path.basename(file).replace(/\.txt$/i, '') + '.pdx.zip', top = path.basename(out).replace(/\.zip$/, '').replace(/(\.pdx)?$/, '.pdx');
		if (/\.zip$/.test(out)) fs.writeFileSync(out, zip(files.map(([n, d]) => [top + '/' + n, d]))); else for (const [n, d] of files) { const p = path.join(out, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); }
		for (const n of ['card', 'icon', 'launchImage']) if (!images.some(i => i[0] == n)) console.error(`still needed before release: ${n}.png, ${SIZES[n].join(' by ')} pixels`);
		console.log(`${out}: ${files.reduce((s, x) => s + x[1].length, 0)} bytes, ${files.length} files`);
	})().catch(e => { console.error(e.message); process.exit(1); });
}
