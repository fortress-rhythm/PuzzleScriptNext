// PuzzleScript sounds are recipes (a seed number) run through sfxr. This runs
// the engine's own sfxr and the three low-pass filters its web player adds,
// and stores the result as 16-bit samples the device can play directly.
'use strict';
const RATE = 11025;

function lowpass(x, freq) { // Web Audio's biquad low-pass, Q = 1 dB
	const w = 2 * Math.PI * freq / RATE, a = Math.sin(w) / (2 * Math.pow(10, 1 / 20)), c = Math.cos(w);
	const b0 = (1 - c) / 2 / (1 + a), b1 = (1 - c) / (1 + a), a1 = -2 * c / (1 + a), a2 = (1 - a) / (1 + a);
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	return x.map(v => { const y = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; return y; });
}
function render(ctx, seeds) {
	return seeds.map(seed => {
		if (!/^\d/.test(seed)) return { data: Buffer.alloc(0), rate: RATE }; // afx: animations make no sound
		ctx.__seed = seed;
		// noise comes from Math.random: pin it so a build is repeatable
		const raw = ctx.run(`(function(){let s=12345;const keep=Math.random;Math.random=()=>{s=(s*1103515245+12345)&0x7fffffff;return s/0x7fffffff;};
			try{const p=generateFromSeed(__seed.split(':')[0]);p.sample_rate=SAMPLE_RATE;p.bit_depth=BIT_DEPTH;return SoundEffect.generate(p)._buffer;}finally{Math.random=keep;}})()`);
		let s = []; for (let i = 0; i < raw.length; i++) { const v = Math.max(-1, Math.min(1, raw[i] || 0)); s.push(v, v); }
		for (let i = 0; i < 3; i++) s = lowpass(s, 1600);
		let n = s.length; while (n > 0 && Math.abs(s[n - 1]) < 0.002) n--;
		const b = Buffer.alloc(n * 2);
		for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(s[i] * 32767))), i * 2);
		return { data: b, rate: RATE };
	});
}
module.exports = { render, RATE };
