// Converts a visitor's game inside the page. The same compiler files and the
// same converter/*.js that Node runs are loaded here; what they ask of Node
// (vm, fs, path, Buffer) is answered by the small stand-ins below.
// One worker does one game: a fresh start each time, and it can be stopped.
'use strict';
importScripts('puzzlescript.js', 'converter.js');

// the parts of Buffer the converter uses
class Bytes extends Uint8Array {
	static alloc(n) { return new Bytes(n); }
	static from(x) { return typeof x == 'string' ? new Bytes(new TextEncoder().encode(x).buffer) : super.from(x); }
	static concat(list) { const out = new Bytes(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length; } return out; }
	copy(to, at = 0) { to.set(this, at); return this.length; }
	toString() { return new TextDecoder('utf-8', { ignoreBOM: true }).decode(this); }
	view() { return new DataView(this.buffer, this.byteOffset, this.length); }
	writeInt16LE(v, at) { this.view().setInt16(at, v, true); }
	writeUInt32LE(v, at) { this.view().setUint32(at, v, true); }
}
const node = {
	// puzzlescript.js already holds the compiler files, so reading them gives nothing
	fs: { existsSync: () => true, readFileSync: () => '' }, path: { join: (...a) => a.join('/') },
	vm: { createContext(ctx) { ctx.__run = puzzlescript(ctx); }, runInContext: (code, ctx, o) => o && o.filename ? undefined : ctx.__run(code) },
};
const loaded = {};
function need(name) {
	const file = name.split('/').pop(); if (node[name]) return node[name]; if (!CONVERTER[file]) return {}; // some other part of Node, not needed to convert
	if (!loaded[file]) { loaded[file] = { exports: {} }; CONVERTER[file](loaded[file], loaded[file].exports, need, Bytes, { env: {} }, ''); }
	return loaded[file].exports;
}
need.main = null;

onmessage = e => {
	const { convert, makeEngine } = need('convert.js'), { describe, problems, leftOut } = need('describe.js');
	let ctx; try {
		ctx = makeEngine(); const r = convert(ctx, e.data.src, e.data.opt);
		postMessage({ data: r.data, title: String(r.state.metadata.title || ''), boards: r.state.levels.filter(l => l.objects).length, ...describe(ctx, r), problems: problems(ctx), leftOut: leftOut(ctx, r) }, [r.data.buffer]);
	} catch (x) {
		let p = []; try { p = problems(ctx); } catch (y) { /* it never got that far */ }
		postMessage({ failed: String(x && x.message || x), problems: p });
	}
};
