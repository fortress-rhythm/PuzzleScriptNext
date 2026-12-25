// All sprites of a game on one picture, to draw in any pixel editor and bring
// back. Cells go in object order, left to right and then down. Each has the
// colour sprite on its left as a guide; only the framed cell is read back.
const SHEET_GAP = 4, SHEET_COLS = 6;
function sheetPlan(objects) {
	const { w, h } = objects[0], sw = 2 * w + 3 * SHEET_GAP, sh = h + 2 * SHEET_GAP, cols = Math.min(SHEET_COLS, objects.length);
	return { w, h, W: cols * sw + SHEET_GAP, H: Math.ceil(objects.length / cols) * sh, cell: i => [i % cols * sw + SHEET_GAP * 2 + w, Math.floor(i / cols) * sh + SHEET_GAP] };
}
// rows: object -> ['.01', ...] or nothing if it is not drawn yet; those cells stay see-through
function makeSheet(objects, rows) {
	const p = sheetPlan(objects), c = document.createElement('canvas'); c.width = p.W; c.height = p.H; const g = c.getContext('2d');
	g.fillStyle = '#d8d4e2'; g.fillRect(0, 0, p.W, p.H);
	objects.forEach((o, i) => {
		const [x, y] = p.cell(i), n = o.px.length, m = Math.max(1, ...o.px.map(l => l.length)), k = Math.max(1, Math.floor(Math.min(p.w / m, p.h / (n || 1))));
		g.clearRect(x - SHEET_GAP - p.w, y, p.w, p.h); o.px.forEach((l, b) => l.forEach((v, a) => { if (v >= 0 && a * k < p.w && b * k < p.h) { g.fillStyle = o.colors[v] || '#888'; g.fillRect(x - SHEET_GAP - p.w + a * k, y + b * k, k, k); } }));
		g.fillStyle = '#ff5fa2'; g.fillRect(x - 1, y - 1, p.w + 2, p.h + 2); g.clearRect(x, y, p.w, p.h);
		(rows(o) || []).forEach((l, b) => { for (let a = 0; a < l.length; a++) if (l[a] != '.') { g.fillStyle = l[a] == '1' ? '#fff' : '#000'; g.fillRect(x + a, y + b, 1, 1); } });
	});
	return c;
}
// {art: {name: rows}, grey: pixels that were neither black nor white} or {error}
function readSheet(img, objects) {
	const p = sheetPlan(objects), k = img.width / p.W;
	if (k < 1 || k % 1 || img.height != p.H * k) return { error: `This picture is ${img.width} by ${img.height}. The sheet for this game is ${p.W} by ${p.H}, or a whole number of times that.` };
	const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0);
	const d = g.getImageData(0, 0, c.width, c.height).data, art = {}; let grey = 0;
	objects.forEach((o, i) => {
		const [x, y] = p.cell(i); let any = 0; const rows = Array.from({ length: p.h }, (_, b) => Array.from({ length: p.w }, (_, a) => {
			const at = (Math.floor((y + b + .5) * k) * c.width + Math.floor((x + a + .5) * k)) * 4; if (d[at + 3] < 128) return '.';
			any = 1; const v = d[at] * .3 + d[at + 1] * .59 + d[at + 2] * .11; if (v > 40 && v < 215) grey++; return v > 127 ? '1' : '0'; }).join(''));
		if (any) art[o.name] = rows;
	});
	return { art, grey };
}
