// Reading and writing PNG pictures with nothing but plain JavaScript, so that it
// runs in a web page as well. Pixels are always RGBA, one byte each.
'use strict';

const crcTab = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n; });
const crc = b => { let c = -1; for (const x of b) c = crcTab[(c ^ x) & 255] ^ c >>> 8; return ~c >>> 0; };
const LEN = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LENX = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], DISTX = DIST.map((_, i) => i < 2 ? 0 : (i >> 1) - 1);

// Packs with fixed codes and only two distances: the last pixel and the row above. Sheets are mostly empty, so that is plenty.
function deflate(d, row) {
	const out = [0x78, 0x01]; let bits = 0, n = 0;
	const put = (v, k) => { bits |= v << n; n += k; while (n >= 8) { out.push(bits & 255); bits >>>= 8; n -= 8; } };
	const code = (v, k) => { let r = 0; for (let i = 0; i < k; i++) r |= (v >> i & 1) << (k - 1 - i); put(r, k); };
	const sym = s => s < 144 ? code(48 + s, 8) : s < 256 ? code(400 + s - 144, 9) : s < 280 ? code(s - 256, 7) : code(192 + s - 280, 8);
	put(1, 1); put(1, 2);
	const dists = [4, row].filter(x => x <= 32768 && x > 3);
	for (let i = 0; i < d.length;) {
		let best = 0, at = 0; for (const x of dists) if (i >= x) { let k = 0; while (k < 258 && i + k < d.length && d[i + k] == d[i + k - x]) k++; if (k > best) { best = k; at = x; } }
		if (best < 4) { sym(d[i++]); continue; }
		let l = 28; while (LEN[l] > best) l--; sym(257 + l); put(best - LEN[l], LENX[l]);
		let q = 29; while (DIST[q] > at) q--; code(q, 5); put(at - DIST[q], DISTX[q]); i += best;
	}
	sym(256); put(0, 7);
	let a = 1, b = 0; for (const x of d) { a = (a + x) % 65521; b = (b + a) % 65521; }
	out.push(b >> 8, b & 255, a >> 8, a & 255); return Uint8Array.from(out);
}
function inflate(src, size) {
	const out = new Uint8Array(size); let n = 0, p = 2, bits = 0, k = 0; // the size is known from the picture's header
	const get = c => { while (k < c) { if (p >= src.length) throw new Error('the PNG file is cut short'); bits |= src[p++] << k; k += 8; } const v = bits & (1 << c) - 1; bits >>>= c; k -= c; return v; };
	const tree = lens => { const count = new Uint16Array(16), at = new Uint16Array(16), syms = []; for (const l of lens) count[l]++; count[0] = 0; for (let i = 1; i < 16; i++) at[i] = at[i - 1] + count[i - 1]; lens.forEach((l, s) => { if (l) syms[at[l]++] = s; }); return { count, syms }; };
	const read = t => { let c = 0, first = 0, i = 0; for (let l = 1; l < 16; l++) { c |= get(1); const m = t.count[l]; if (c - first < m) return t.syms[i + c - first]; i += m; first = first + m << 1; c <<= 1; } throw new Error('the PNG file is damaged'); };
	const add = v => { if (n >= size) throw new Error('the PNG file is damaged'); out[n++] = v; };
	for (let last = 0; !last;) {
		last = get(1); const type = get(2);
		if (type == 0) { bits = k = 0; const l = src[p] | src[p + 1] << 8; p += 4; if (p + l > src.length) throw new Error('the PNG file is cut short'); for (let i = 0; i < l; i++) add(src[p++]); continue; }
		if (type == 3) throw new Error('the PNG file is damaged');
		let lit, dist;
		if (type == 1) { lit = tree(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)); dist = tree(new Array(30).fill(5)); }
		else {
			const nl = get(5) + 257, nd = get(5) + 1, nc = get(4) + 4, cl = new Array(19).fill(0); for (let i = 0; i < nc; i++) cl[[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][i]] = get(3);
			const ct = tree(cl), l = []; while (l.length < nl + nd) { const s = read(ct); if (s < 16) l.push(s); else { const v = s == 16 ? l[l.length - 1] : 0; for (let r = s == 16 ? 3 + get(2) : s == 17 ? 3 + get(3) : 11 + get(7); r; r--) l.push(v); } }
			lit = tree(l.slice(0, nl)); dist = tree(l.slice(nl, nl + nd));
		}
		for (;;) { const s = read(lit); if (s < 256) add(s); else if (s == 256) break; else { let l = LEN[s - 257] + get(LENX[s - 257]); const q = read(dist), d = DIST[q] + get(DISTX[q]); if (!(d <= n)) throw new Error('the PNG file is damaged'); while (l--) add(out[n - d]); } }
	}
	if (n < size) throw new Error('the PNG file is cut short');
	return out;
}

function encode(w, h, rgba) {
	const row = w * 4 + 1, raw = new Uint8Array(row * h); for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * row + 1);
	const u32 = v => [v >>> 24, v >>> 16 & 255, v >>> 8 & 255, v & 255], parts = [[137, 80, 78, 71, 13, 10, 26, 10]];
	for (const [t, d] of [['IHDR', [...u32(w), ...u32(h), 8, 6, 0, 0, 0]], ['IDAT', deflate(raw, row)], ['IEND', []]]) { const b = new Uint8Array(4 + d.length); for (let i = 0; i < 4; i++) b[i] = t.charCodeAt(i); b.set(d, 4); parts.push(u32(d.length), b, u32(crc(b))); }
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out;
}

// Any kind of PNG: greyscale, RGB, palette, with or without alpha, 1 to 16 bits, interlaced or not.
function decode(file) {
	const b = new Uint8Array(file.buffer || file, file.byteOffset || 0, file.byteLength), u32 = i => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0;
	if (b.length < 33 || u32(0) != 0x89504e47) throw new Error('this is not a PNG picture');
	let w, h, depth, type, lace, pal, trns; const idat = [];
	for (let p = 8; p + 8 <= b.length;) { const n = u32(p), t = String.fromCharCode(...b.subarray(p + 4, p + 8)), d = b.subarray(p + 8, p + 8 + n); p += n + 12;
		if (t == 'IHDR') { w = u32(16); h = u32(20); depth = d[8]; type = d[9]; lace = d[12]; } else if (t == 'PLTE') pal = d; else if (t == 'tRNS') trns = d; else if (t == 'IDAT') idat.push(d); else if (t == 'IEND') break; }
	const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]; if (!ch || !w || !h || w * h > 1 << 26 || type == 3 && !pal) throw new Error('this PNG picture cannot be read');
	const z = new Uint8Array(idat.reduce((n, d) => n + d.length, 0)); { let at = 0; for (const d of idat) { z.set(d, at); at += d.length; } }
	const passes = (lace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]]).map(([x, y, dx, dy]) => ({ x, y, dx, dy, w: Math.ceil((w - x) / dx), h: Math.ceil((h - y) / dy) })).filter(p => p.w > 0 && p.h > 0);
	const bpp = Math.max(1, ch * depth >> 3), stride = p => Math.ceil(p.w * ch * depth / 8), raw = inflate(z, passes.reduce((n, p) => n + (stride(p) + 1) * p.h, 0)), out = new Uint8Array(w * h * 4); let at = 0;
	const key = trns && type != 3 ? Array.from({ length: ch }, (_, i) => trns[i * 2] << 8 | trns[i * 2 + 1]) : null, max = (1 << depth) - 1;
	for (const p of passes) {
		const n = stride(p); let prev = new Uint8Array(n);
		for (let y = 0; y < p.h; y++) {
			const f = raw[at], r = raw.subarray(at + 1, at + 1 + n); at += n + 1;
			for (let i = 0; i < n; i++) { const a = i >= bpp ? r[i - bpp] : 0, u = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = 0; if (f == 1) v = a; else if (f == 2) v = u; else if (f == 3) v = a + u >> 1; else if (f == 4) { const q = a + u - c, qa = Math.abs(q - a), qb = Math.abs(q - u), qc = Math.abs(q - c); v = qa <= qb && qa <= qc ? a : qb <= qc ? u : c; } r[i] += v; }
			prev = r;
			for (let x = 0; x < p.w; x++) {
				const s = []; for (let c = 0; c < ch; c++) { const i = x * ch + c; s.push(depth == 8 ? r[i] : depth == 16 ? r[i * 2] << 8 | r[i * 2 + 1] : r[i * depth >> 3] >> 8 - depth - (i * depth & 7) & max); }
				const o = ((p.y + y * p.dy) * w + p.x + x * p.dx) * 4, to8 = v => depth == 8 ? v : Math.round(v * 255 / max);
				if (type == 3) { out.set(pal.subarray(s[0] * 3, s[0] * 3 + 3), o); out[o + 3] = trns && s[0] < trns.length ? trns[s[0]] : 255; }
				else { const g = type == 0 || type == 4; out[o] = to8(s[0]); out[o + 1] = to8(s[g ? 0 : 1]); out[o + 2] = to8(s[g ? 0 : 2]); out[o + 3] = type == 4 ? to8(s[1]) : type == 6 ? to8(s[3]) : key && key.every((k, i) => k == s[i]) ? 0 : 255; }
			}
		}
	}
	return { w, h, rgba: out };
}
module.exports = { encode, decode };
