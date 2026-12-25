// The original, played frame by frame: engine.js, inputoutput.js and graphics.js
// run unmodified on a 400x240 canvas that only notes what is drawn on it.
// paint() then shows that in the Playdate's black and white, so that
// tests/ui.js can compare the two pictures pixel by pixel.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { makeEngine, compile } = require('../converter/engine.js');
const root = process.env.PSNEXT || path.join(__dirname, '../..');
const KEY = { b: 90, a: 88, r: 39, l: 37, u: 38, d: 40 }; // in the order pollGamepads looks at them
const COLS = 34, CW = 11, CH = 18;

class Original {
	constructor(src, seed = 1) {
		const c = this.ctx = makeEngine(root); this.sounds = []; this.draws = []; this.seed = seed;
		c.requestAnimationFrame = () => 0; c.addEventListener = () => {}; c.alert = () => {}; c.HTMLCanvasElement = class {};
		for (const f of ['graphics.js', 'inputoutput.js']) vm.runInContext(fs.readFileSync(path.join(root, 'src/js', f), 'utf8'), c, { filename: f });
		this.state = compile(c, src).state;
		let at = [0, 0], turn = 0, saved = []; const self = this, spare = () => {};
		c.__canvas = { width: 400, height: 240, parentNode: { clientWidth: 400, clientHeight: 240 }, style: {}, getContext: () => c.__cx };
		c.__cx = { fillRect: spare, clearRect: spare, save() { saved.push([...at]); }, restore() { if (saved.length) at = saved.pop(); }, beginPath: spare, moveTo: spare, lineTo: spare, clip: spare, fillText(t, x, y) { self.status = t; }, measureText: () => ({ width: 0 }),
			translate(x, y) { at = [at[0] + x, at[1] + y]; }, rotate(a) { turn = a; }, scale: spare, setTransform() { at = [0, 0]; turn = 0; }, globalAlpha: 1,
			drawImage(img, sx, sy, sw, sh, x, y, w, h) { if (img && img.id >= 0) self.draws.push({ id: img.id, x: Math.min(x, x + w) + at[0], y: Math.min(y, y + h) + at[1], w: Math.abs(w), h: Math.abs(h), alpha: this.globalAlpha, turn }); } };
		c.__sound = s => this.sounds.push(String(s)); c.__seed = () => { let v = this.seed++ >>> 0, s = ''; while (s.length < 10) { s += v % 10; v = v / 10 | 0; } return s; };
		c.__held = []; c.__drawn = () => { this.draws = []; this.frames++; };
		c.run(`canvas=__canvas; ctx=__cx; tryLoadCustomFont=function(){}; tryLoadImages=function(){}; killAudioButton=showAudioButton=function(){}; loadedCustomFont=false; printLevel=function(){}; muted=0; unitTesting=false;
			regenSpriteImages=function(){ spriteImages=[]; if(!textMode&&state.idDict) for(let i=0;i<state.objectCount;i++) spriteImages[i]={id:i}; };
			drawTextWithFont=function(){};
			playSound=function(s){ __sound(s); };
			{ const load=loadLevelFromLevelDat; loadLevelFromLevelDat=function(s,l,seed,c){ seedsToAnimate={}; return load(s,l,__seed(),c); }; }
			// one picture a frame, however often the original asks: its smooth camera moves with every drawing
			var __want=false; { const real=redraw; redraw=function(){ __want=true; }; var __redraw=function(){ __drawn(); real(); }; }
			// buttons go the way of a game pad's, except that one still held when a level clears keybuffer comes back as held, not as newly pressed
			var __pressed=[];
			pollGamepads=function(){
				for(const k of __held) if(!__pressed.includes(k)){ keybuffer.splice(keyRepeatIndex,0,k); keyRepeatTimer=0; const b=keybuffer; checkKey({keyCode:k,preventDefault(){}},true); }
					else if(!keybuffer.includes(k)){ keybuffer.push(k); keyRepeatTimer=0; }
				for(const k of __pressed) if(!__held.includes(k)){ const i=keybuffer.indexOf(k); if(i>=0){ keybuffer.splice(i,1); if(keyRepeatIndex>=i) keyRepeatIndex--; } }
				__pressed=__held.slice(); };
			// level select opens on the section being played. The original does too, except after a win and in the last section, where it falls back to the first
			{ const real=gotoLevelSelectScreen; gotoLevelSelectScreen=function(){ if(state.metadata.level_select){ const n=state.sections.findIndex(s=>s.firstLevel>curLevelNo); titleSelection=n<0?state.sections.length-1:Math.max(0,n-1); } real(); }; }
			// an undo or restart ends the object animations; the original goes on showing them, objects that are gone included
			{ const real=DoRestart; DoRestart=function(force){ real(force); if(!force) seedsToAnimate={}; }; }
			{ const real=DoUndo; DoUndo=function(force,...a){ const any=backups.length, r=real(force,...a); if(!force&&any) seedsToAnimate={}; return r; }; }
			prevent=function(){ return false; }; ULBS=function(){};
			curLevelNo=0; curlevelTarget=null; solvedSections=[]; hasUsedCheckpoint=false; keybuffer=[]; keyRepeatIndex=0; keyRepeatTimer=0; textMode=true; titleScreen=true;
			setGameState(__state); ignoreNotJustPressedAction=true; canvasResize(); __redraw();`);
	}
	frame(held, ms) { // held: string of button letters
		this.ctx.__held = Object.keys(KEY).filter(k => held.includes(k)).map(k => KEY[k]); this.ctx.__ms = ms;
		this.ctx.run('deltatime=__ms; __want=false; { const n=curLevelNo; update(); } if(__want||isAnimating) __redraw();');
	}
	get(s) { return this.ctx.run(s); }
	escape() { this.get('checkKey({keyCode:27,preventDefault(){}},true)'); this.redraw(); }
	restart() { this.get('checkKey({keyCode:82,preventDefault(){}},true)'); this.redraw(); }
	jump(i) { this.get(`winning=false;againing=false;textMode=false;titleScreen=false;titleMode=0;quittingTitleScreen=quittingMessageScreen=false;messageselected=false;linkStack=[];gotoLevel(${-1 - i})`); this.redraw(); }
	redraw() { this.get('if(__want){__want=false;__redraw();}'); }
	level() { return this.get('curLevelNo'); }
	board() { return this.get(`(function(){let h=0x811c9dc5|0;for(const v of curLevel.objects){h=Math.imul(h^v,0x01000193);h^=h>>>15;}return h>>>0;})()`); }
	flags() { return this.get('(textMode?1:0)|(titleScreen?2:0)|(winning?4:0)|(againing?8:0)'); }
	rows() { // the text screens, less what is only for a keyboard or a mouse
		const r = this.get('titleImage').slice(0, 13).map(String), t = this.flags() & 2, mode = this.get('titleMode');
		if (!t) return r.map(l => /^ *# (X|Click or X) to continue # *$/.test(l) || /^ *(X|Click or X) to continue *$/.test(l) ? '' : l);
		if (mode == 2) r[0] = r[2] = r[12] = ''; else if (mode < 2) r[10] = r[11] = r[12] = '';
		return r;
	}
	arrows() { return this.flags() & 2 && this.get('titleMode') == 2 ? this.get('[levelSelectScrollPos>0,levelSelectScrollPos+amountOfLevelsOnScreen<state.sections.length]') : [false, false]; }
	takeSounds() { const s = this.sounds; this.sounds = []; return s; }
	// Black and white picture of the last frame. conv is what converter/convert.js made of the same game.
	paint(conv) {
		const fb = Buffer.alloc(400 * 240, conv.art.paperWhite ? 255 : 0), ink = conv.art.paperWhite ? 0 : 255;
		if (this.get('textMode')) { this.rows().forEach((r, y) => text(fb, this.font(), [...r.slice(0, COLS)], 13, 3 + y * CH, ink)); this.arrows().forEach((on, i) => { if (on) for (let r = 0; r < 7; r++) for (let k = -r; k <= r; k++) fb[(3 + (i ? 12 : 2) * CH + 5 + (i ? 6 - r : r)) * 400 + 13 + 31 * CW + k] = ink; }); return fb; }
		const cw = this.get('cellwidth'), ch = this.get('cellheight'), clip = this.get('[xoffset,yoffset,xoffset+screenwidth*cellwidth,yoffset+screenheight*cellheight]');
		if (this.state.metadata.status_line) clip[3] += CH;
		this.warped = false; // something is zoomed or turned, which the two round differently
		// a smooth camera a whole number of pixels along: rounding errors tear the original's picture, some rows a pixel off
		if (this.state.metadata.smoothscreen) this.warped = this.get('[cameraPosition.x%1*cellwidth,cameraPosition.y%1*cellheight]').some(v => v && Math.abs(v - Math.round(v)) < 1e-6);
		for (const d of this.draws) { const s = conv.art.sprites[d.id]; if (d.turn || Math.abs(d.w - s.w * cw / conv.art.cellW) > 0.01) this.warped = true;
			const w = Math.round(s.w * cw / conv.art.cellW), h = Math.round(s.h * ch / conv.art.cellH), n = Math.floor(d.alpha * 16);
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				const X = Math.floor(d.x) + x, Y = Math.floor(d.y) + y; if (X < clip[0] || Y < clip[1] || X >= clip[2] || Y >= clip[3] || BAYER[(Y & 3) * 4 + (X & 3)] >= n) continue;
				const v = sample(s, x, y, w, h); if (v >= 0) fb[Y * 400 + X] = v ? 255 : 0;
			} }
		const st = this.state.metadata.status_line && [...String(this.get('statusText') || '')];
		if (st && st.length) { const z = st.length > COLS ? 1 : 2, w = z == 2 ? CW : 6; let x = clip[0] + Math.trunc((clip[2] - clip[0] - st.length * w) / 2); if (x + st.length * w > 400) x = 400 - st.length * w; text(fb, this.font(), st, Math.max(x, 1), clip[3] - CH + (z == 2 ? 0 : 4), ink, z); }
		return fb;
	}
	font() { return this.fontMap || (this.fontMap = this.get('font')); }
}
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function sample(s, x, y, w, h) { // as resample() in ui.c. -1 is see-through
	const x0 = x * s.w / w | 0, y0 = y * s.h / h | 0; if (w >= s.w && h >= s.h) return s.mask[y0 * s.w + x0] ? s.white[y0 * s.w + x0] : -1;
	const x1 = Math.ceil((x + 1) * s.w / w), y1 = Math.ceil((y + 1) * s.h / h); let m = 0, v = 0;
	for (let b = y0; b < y1; b++) for (let a = x0; a < x1; a++) if (s.mask[b * s.w + a]) { m++; v += s.white[b * s.w + a]; }
	return !m || m * 2 < (x1 - x0) * (y1 - y0) ? -1 : v * 8 >= m * 3 && v * 8 <= m * 5 ? (x + y) & 1 : v * 2 > m ? 1 : 0;
}
function text(fb, font, chars, x, y, ink, z = 2) {
	const w = z == 2 ? CW : 6;
	chars.forEach((c, i) => { if (c == ' ') return; const g = font[c] || font[c.toLowerCase()] || font['?']; if (!g) return;
		g.split('\n').slice(1).forEach((l, r) => [...l.trim()].slice(0, 5).forEach((b, k) => { if (b == '1' && r < 12) for (let q = 0; q < z * z; q++) { const X = x + i * w + k * z + q % z, Y = y + (r - 2) * z + (q / z | 0); if (X >= 0 && Y >= 0 && X < 400 && Y < 240) fb[Y * 400 + X] = ink; } })); });
}
module.exports = { Original, KEY };
