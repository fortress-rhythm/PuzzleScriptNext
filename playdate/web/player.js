// Runs the Playdate runtime (runtime/, built to WebAssembly) in a page.
// It only needs a canvas; the page around it supplies buttons and crank.
class PlaydateGame {
	static async load(wasmBytes) { PlaydateGame.module = await WebAssembly.compile(wasmBytes); }
	constructor(canvas, key) {
		this.canvas = canvas; this.g = canvas.getContext('2d'); this.img = this.g.createImageData(400, 240); this.key = key;
		this.held = 0; this.crank = 0; this.mute = false; this.last = 0; this.pending = 0; this.tap = 0;
		this.loop = t => { if (this.dead) return; const ms = t - this.last; if (ms >= 30) { this.last = t; try { this.step(Math.min(ms, 100)); } catch (e) { this.dead = true; if (this.onstop) this.onstop(e); return; } } requestAnimationFrame(this.loop); };
	}
	open(psd, sprites, words, fresh) {
		let save = null; if (!fresh) try { const s = localStorage.getItem(this.key); if (s) save = Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch (e) { /* no storage */ }
		const env = { sound: i => this.play(i), seed: () => Math.random() * 2 ** 32 >>> 0,
			save: (p, n) => { let s = ''; for (const b of this.mem(p, n)) s += String.fromCharCode(b); try { localStorage.setItem(this.key, btoa(s)); } catch (e) { /* no storage */ } } };
		this.x = new WebAssembly.Instance(PlaydateGame.module, { env }).exports; this.psd = psd; this.buffers = [];
		const put = b => { const p = this.x.pl_alloc(b.length); this.mem(p, b.length).set(b); return p; };
		const ok = this.x.open(put(psd), psd.length, save ? put(save) : 0, save ? save.length : 0); this.head = new Uint32Array(psd.buffer, 0, 64);
		this.mine = []; this.words = []; if (ok) { this.change(sprites, words); this.step(0); } return !!ok;
	}
	// Put new sprites and words into the game as it runs, so that the level, the
	// moves to take back and any screen stay as they are. Takes what patchGame takes.
	change(sprites, words) {
		const d = this.x.gameData(), table = this.head[30] * 4, strings = this.head[2] * 4, same = (at, n) => this.mem(d + at, n).set(this.psd.subarray(at, at + n));
		same(table, this.head[4] * 20); for (const at of this.words) same(strings + at, 6); // back to the finished file first
		for (const p of this.mine) this.x.pl_free(p); this.mine = []; this.words = words.map(w => w.at);
		const put = b => { const p = this.x.pl_alloc(b.length); this.mem(p, b.length).set(b); this.mine.push(p); return p - d; };
		for (const [id, s] of sprites) { const at = put(spriteBits(s)); new Uint32Array(this.x.memory.buffer, d + table + id * 20, 5).set([s.w, s.h, 0, 0, at / 4]); }
		for (const w of words) { const at = put(wordBytes(w.text)); this.mem(d + strings + w.at, 6).set(pointer(at - strings)); }
		this.x.edited();
	}
	start() { requestAnimationFrame(this.loop); }
	mem(p, n) { return new Uint8Array(this.x.memory.buffer, p, n); }
	press(bit, down) { if (down) { this.held |= bit; this.tap |= bit; } else this.held &= ~bit; }
	step(ms) {
		if (!this.x) return;
		const h = this.held | this.tap; this.tap = 0; const c = this.crank; this.crank = 0; // a tap shorter than a frame still counts
		if (!this.x.frame(ms, h, c)) return;
		const fb = this.mem(this.x.screen(), 52 * 240), d = this.img.data;
		for (let y = 0, o = 0; y < 240; y++) for (let x = 0; x < 400; x++, o += 4) { const w = fb[y * 52 + (x >> 3)] >> (7 - (x & 7)) & 1; d[o] = w ? 0xc9 : 0x26; d[o + 1] = w ? 0xc7 : 0x25; d[o + 2] = w ? 0xbf : 0x28; d[o + 3] = 255; }
		this.g.putImageData(this.img, 0, 0); if (this.onframe) this.onframe();
	}
	play(i) {
		if (this.mute || !this.audio) return;
		const t = this.head[38] + i * 3, w = new Uint32Array(this.psd.buffer), at = w[t], n = w[t + 1] >> 1, rate = w[t + 2]; if (!n) return;
		if (!this.buffers[i]) { const b = this.audio.createBuffer(1, n, rate), ch = b.getChannelData(0), s = new Int16Array(this.psd.buffer, at, n); for (let k = 0; k < n; k++) ch[k] = s[k] / 32768; this.buffers[i] = b; }
		const s = this.audio.createBufferSource(); s.buffer = this.buffers[i]; s.connect(this.audio.destination); s.start();
	}
	wake() { if (!this.audio) try { this.audio = new AudioContext(); } catch (e) { return; } if (this.audio.state == 'suspended') this.audio.resume(); }
	get level() { return this.x.info(0); }
	get levels() { return this.head[23]; }
}

// How the file stores a sprite (see-through plane, then white plane), a word, and
// the six bytes that send the runtime to a new word (ps_str in runtime/engine.h).
function spriteBits(s) {
	const wpr = (s.w + 31) >> 5, bits = new Uint32Array(wpr * s.h * 2);
	s.rows.forEach((r, y) => { for (let x = 0; x < s.w; x++) if (r[x] && r[x] != '.') { const k = y * wpr + (x >> 5), b = 0x80000000 >>> (x & 31); bits[k] |= b; if (r[x] == '1') bits[wpr * s.h + k] |= b; } });
	return new Uint8Array(bits.buffer);
}
const wordBytes = t => new TextEncoder().encode(t + '\0'), pointer = to => [1, ...[24, 18, 12, 6, 0].map(k => to >> k & 63 | 64)];

// Put new sprites and words into a finished game file.
//   sprites: Map(object number -> {w, h, rows: ['.01', ...]});  words: [{at, text}]
function patchGame(psd, sprites, words) {
	const add = [], base = psd.length, head = new Uint32Array(psd.buffer, psd.byteOffset, 64); let extra = 0;
	const push = b => { const at = base + extra; add.push(b); extra += b.length; const pad = (4 - extra % 4) % 4; if (pad) { add.push(new Uint8Array(pad)); extra += pad; } return at; };
	const table = [...sprites].map(([id, s]) => [id, s.w, s.h, push(spriteBits(s)) / 4]);
	const strings = head[2] * 4, moves = words.map(w => [w.at, push(wordBytes(w.text)) - strings]);
	const out = new Uint8Array(base + extra); out.set(psd); let at = base; for (const b of add) { out.set(b, at); at += b.length; }
	const w = new Uint32Array(out.buffer);
	for (const [id, sw, sh, off] of table) w.set([sw, sh, 0, 0, off], head[30] + id * 5);
	for (const [a, to] of moves) out.set(pointer(to), strings + a);
	return out;
}
if (typeof module != 'undefined') module.exports = { PlaydateGame, patchGame };
