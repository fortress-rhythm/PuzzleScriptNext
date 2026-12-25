// What the page needs to know about a converted game, besides the data itself.
// Used by build-page.js for the two built-in games and by worker.js for a
// visitor's own game.
'use strict';

function describe(ctx, r) {
	const s = r.state, hex = ctx.run('colorToHex'), pal = s.metadata.color_palette;
	const objects = s.idDict.slice(0, s.objectCount).map(n => { const o = s.objects[n];
		return { name: n, w: r.art.cellW, h: r.art.cellH, colors: (o.colors || []).map(c => { try { return hex(pal, c); } catch (e) { return '#888'; } }), px: (o.spritematrix || []).map(row => Array.from(row, c => c >= 0 ? +c : -1)) }; });
	return { rules: r.rules, objects, texts: r.texts };
}

// PuzzleScript's messages are bits of HTML with the line in a link: [{line, text, bad}]
function problems(ctx) {
	const plain = s => s.replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|amp|nbsp);/g, (_, k) => ({ lt: '<', gt: '>', quot: '"', amp: '&', nbsp: ' ' })[k]).replace(/\s+/g, ' ').trim();
	return ctx.run('errorStrings').map(e => {
		const raw = String(e && e.message || e), m = raw.match(/errorTextLineNumber[^>]*>\s*line (\d+)/i) || raw.match(/jumpToLine\((\d+)/);
		return { line: m ? +m[1] : 0, text: plain(raw).replace(/^line \d+\s*:\s*/i, ''), bad: !/warningText/.test(raw) };
	});
}

// Things in the source that the Playdate version leaves out or changes.
function leftOut(ctx, r) {
	const s = r.state, md = s.metadata, out = [], say = (t, on) => { if (on) out.push(t); }, few = a => a.slice(0, 4).join(', ') + (a.length > 4 ? ' and ' + (a.length - 4) + ' more' : '');
	const count = (n, one, many) => n + ' ' + (n == 1 ? one : many), objs = s.idDict.slice(0, s.objectCount).map(n => [n, s.objects[n]]);
	const cmds = [...s.rules, ...s.lateRules].flat().flatMap(q => q.commands.map(c => c[0]));
	say('Mouse and touch. The Playdate has neither, so anything that needs a click cannot be played.', Object.keys(md).some(k => k.startsWith('mouse_')));
	say('Animations (afx). The game plays the same without them.', r.sounds.some(x => /^afx/.test(x)) || cmds.some(c => /^afx/.test(c)));
	const odd = objs.filter(([, o]) => o.vector || o.spritetext || !o.spritematrix || !o.spritematrix.length).map(o => o[0].replace(/[:_]/g, ' '));
	say('Sprites made from text or vector drawings. These show as a box until you draw them: ' + few(odd) + '.', odd.length);
	say('Pictures loaded from other sites (load_images).', md.load_images);
	say('Your own font. The Playdate version uses the PuzzleScript letters.', md.custom_font);
	say('Music from YouTube.', md.youtube);
	say('The sound for the pause screen.', s.sfx_Events.pausescreen !== undefined);
	say('Your own text for the controls (text_controls). Write it again under Words, in the controls box.', md.text_controls);
	const { cellW: w, cellH: h } = r.art, tight = s.levels.filter(l => { if (!l.objects) return false;
		const [a, b] = md.flickscreen || md.zoomscreen || (md.smoothscreen ? [md.smoothscreen.screenSize.width, md.smoothscreen.screenSize.height] : [l.width, l.height]);
		return a * w > 400 || b * h > (md.status_line ? 222 : 240); });
	say(count(tight.length, 'level is', 'levels are') + ' too big for the screen at full sprite size. The sprites are squeezed there and may be hard to read.', tight.length);
	const wordwrap = ctx.run('wordwrap'), long = r.texts.filter(t => /^message/.test(t.id) && (wordwrap(t.text, 34, true) || []).length > 12);
	say('The end of ' + count(long.length, 'message', 'messages') + ' longer than 12 lines: ' + few(long.map(t => t.id)) + '. Shorten the text under Words.', long.length);
	const font = ctx.run('font'), no = [...new Set(r.texts.flatMap(t => [...t.text]))].filter(c => !/\s/.test(c) && !font[c] && !font[c.toLowerCase()]);
	say('Letters I have no drawing for, shown as a question mark: ' + no.slice(0, 20).join(' '), no.length);
	return out;
}
module.exports = { describe, problems, leftOut };
