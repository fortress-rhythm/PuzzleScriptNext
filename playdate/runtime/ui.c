// See ui.h. Screens, timing and input follow PuzzleScript's inputoutput.js
// (checkKey, update), layout and animation its graphics.js (canvasResize,
// redrawCellGrid); names in comments are the originals.
#include "ui.h"
#include <string.h>

#define D G.d
#define H G.h
#define COLS 34
#define CW 11
#define CH 18
#define PAGE 11 // message lines on a page when there are too many for one screen
enum { S_PLAY, S_TITLE, S_SELECT, S_PAUSE, S_MESSAGE };
enum { K_UP, K_LEFT, K_DOWN, K_RIGHT, K_A, K_B, NKEYS };
static int keyRank(int k) { return k == K_B ? 0 : k == K_A ? 1 : k == K_RIGHT ? 2 : k == K_LEFT ? 3 : k == K_UP ? 4 : 5; } // the order pollGamepads looks at them

static int screen, sel, top, page, leaving, resumable, dirty; // dirty: 1 the board may have changed, 2 draw it all
static int timer, tween, repeatT, throttleT, autoT, lastDir, ignoreHeldA;
static int keys[NKEYS], nKeys, keyAt, prevHeld;               // keybuffer, keyRepeatIndex
static int seenTurns, seenLoads, seenJumps;
static float crankSum;
static int menu[4], nMenu;
static int curX, curY, mouseDown, dragCell, repeated;         // the cursor of games that need a mouse
int ui_rows[2], ui_cell[2];

static int clampi(int v, int lo, int hi) { if (v > hi) v = hi; return v < lo ? lo : v; } // lo wins, as in the original's max(min())
static int metaMs(int m, int otherwise) { return G.meta[m] != NONE ? (int)G.meta[m] : otherwise; }
static int cursor(void) { return G.meta[M_MOUSE] == 1; }

// ---------------------------------------------------------------- sprites
typedef struct { int w, h, ox, oy, wpr; const uint32_t *bits; uint32_t *own; } Sprite;
static Sprite *spr; static int cellPxW, cellPxH;
static int over[4]; // how far any sprite reaches out of its cell: left, up, right, down
static uint32_t solid[64], inside[64]; static int hides; // objects that cover their whole cell, and that stay within it: under a solid one those need no drawing

static void freeSprites(void) { if (!spr) return; for (uint32_t i = 0; i < H->nObj; i++) if (spr[i].own) pl_free(spr[i].own); pl_free(spr); spr = 0; cellPxW = cellPxH = 0; }
static inline int bitAt(const uint32_t *r, int x) { return r[x >> 5] >> (31 - (x & 31)) & 1; }
// Shrinking looks at every pixel a new one covers, so that a checker stays a checker instead of turning solid.
static void resample(const uint32_t *src, int sw, int sh, int wpr, Sprite *o, uint32_t *d) {
	const uint32_t *wh = src + sh * wpr; int small = o->w < sw || o->h < sh;
	for (int y = 0; y < o->h; y++) for (int x = 0; x < o->w; x++) {
		int x0 = x * sw / o->w, y0 = y * sh / o->h, x1 = small ? ((x + 1) * sw + o->w - 1) / o->w : x0 + 1, y1 = small ? ((y + 1) * sh + o->h - 1) / o->h : y0 + 1, m = 0, w = 0;
		for (int b = y0; b < y1; b++) for (int a = x0; a < x1; a++) if (bitAt(src + b * wpr, a)) { m++; w += bitAt(wh + b * wpr, a); }
		if (!m || m * 2 < (x1 - x0) * (y1 - y0)) continue;
		uint32_t bit = 0x80000000u >> (x & 31); int at = y * o->wpr + (x >> 5); d[at] |= bit;
		if (small && w * 8 >= m * 3 && w * 8 <= m * 5 ? (x + y) & 1 : w * 2 > m) d[o->h * o->wpr + at] |= bit;
	}
}
static int makeSprites(int cw, int ch) {
	if (spr && cw == cellPxW && ch == cellPxH) return 1;
	freeSprites(); spr = pl_alloc(H->nObj * sizeof(Sprite)); if (!spr) return 0;
	cellPxW = cw; cellPxH = ch; memset(over, 0, sizeof over); memset(solid, 0, sizeof solid); memset(inside, 0, sizeof inside);
	hides = 1; for (uint32_t k = 1; k < D[H->groups]; k++) if (D[H->groups + 1 + k * 4] < D[H->groups + 1 + k * 4 - 4]) hides = 0; // only when higher numbers are drawn later
	int bw = (int)H->cellW, bh = (int)H->cellH;
	for (uint32_t i = 0; i < H->nObj; i++) {
		const uint32_t *s = D + H->sprites + i * 5; Sprite *o = spr + i; int sw = (int)s[0], sh = (int)s[1]; const uint32_t *src = D + s[4];
		o->own = 0; o->w = sw; o->h = sh; o->ox = (int)s[2]; o->oy = (int)s[3]; o->wpr = (sw + 31) >> 5; o->bits = src;
		if (cw != bw || ch != bh) {
			o->w = (sw * cw + bw / 2) / bw; o->h = (sh * ch + bh / 2) / bh; if (o->w < 1) o->w = 1; if (o->h < 1) o->h = 1;
			o->ox = (int)s[2] * cw / bw; o->oy = (int)s[3] * ch / bh; int wpr = o->wpr; o->wpr = (o->w + 31) >> 5;
			size_t n = (size_t)(o->wpr * o->h * 2) * 4; uint32_t *d = pl_alloc(n); o->own = d; o->bits = d; if (!d) { o->w = o->h = 0; continue; }
			memset(d, 0, n); resample(src, sw, sh, wpr, o, d);
		}
		int e[4] = { -o->ox, -o->oy, o->ox + o->w - cw, o->oy + o->h - ch }; for (int k = 0; k < 4; k++) if (e[k] > over[k]) over[k] = e[k];
		if (e[0] <= 0 && e[1] <= 0 && e[2] <= 0 && e[3] <= 0) inside[i >> 5] |= 1u << (i & 31);
		if (e[0] >= 0 && e[1] >= 0 && e[2] >= 0 && e[3] >= 0) { int full = 1; for (int y = -o->oy; y < ch - o->oy && full; y++) for (int x = -o->ox; x < cw - o->ox; x++) if (!bitAt(o->bits + y * o->wpr, x)) { full = 0; break; } if (full) solid[i >> 5] |= 1u << (i & 31); }
	}
	return 1;
}
static inline uint32_t rd(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4); return __builtin_bswap32(v); }
static inline void wr(uint8_t *p, uint32_t v) { v = __builtin_bswap32(v); memcpy(p, &v, 4); }
static uint32_t rowClip[13], fade[4]; static int clip[4]; // the part of the screen being redrawn: x0, y0, x1, y1
static void setClip(int x0, int y0, int x1, int y1) {
	clip[0] = clampi(x0, 0, 400); clip[1] = clampi(y0, 0, 240); clip[2] = clampi(x1, 0, 400); clip[3] = clampi(y1, 0, 240);
	for (int i = 0; i < 13; i++) { int a = clampi(clip[0] - i * 32, 0, 32), b = clampi(clip[2] - i * 32, 0, 32); rowClip[i] = a >= b ? 0 : (0xffffffffu >> a) & (b == 32 ? 0xffffffffu : ~(0xffffffffu >> b)); }
}
static void setFade(double a) { // 1-bit see-through: an ordered 4x4 pattern
	static const uint8_t t[] = { 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 }; int n = (int)(a * 16);
	for (int y = 0; y < 4; y++) { uint32_t m = 0; for (int x = 0; x < 4; x++) m = m << 1 | (t[y * 4 + x] < n); fade[y] = m * 0x11111111u; }
}
static void blit(uint8_t *fb, const Sprite *s, int x, int y) {
	int r0 = y < clip[1] ? clip[1] - y : 0, r1 = y + s->h > clip[3] ? clip[3] - y : s->h, wd = x >> 5, sh = x & 31, n = s->wpr;
	if (r0 >= r1 || x >= clip[2] || x + s->w <= clip[0]) return;
	const uint32_t *mask = s->bits + r0 * n, *white = mask + s->h * n; uint8_t *row = fb + (y + r0) * UI_ROW;
	if (n == 1 && wd >= 0 && wd < 13 && (fade[0] & fade[1] & fade[2] & fade[3]) == 0xffffffffu) { // nearly every sprite: one word wide, not see-through
		uint32_t c = rowClip[wd], c2 = sh && wd < 12 ? rowClip[wd + 1] : 0; row += wd * 4; int up = 32 - sh;
		if (sh && x + s->w > (wd + 1) * 32 && c2) for (int r = r1 - r0; r; r--, row += UI_ROW) { uint32_t m = *mask++, w = *white++, a = (m >> sh) & c, b = (m << up) & c2; wr(row, (rd(row) & ~a) | (w >> sh & a)); wr(row + 4, (rd(row + 4) & ~b) | (w << up & b)); }
		else for (int r = r1 - r0; r; r--, row += UI_ROW) { uint32_t m = (*mask++ >> sh) & c; wr(row, (rd(row) & ~m) | (*white++ >> sh & m)); }
		return;
	}
	for (int r = r0; r < r1; r++, mask += n, white += n, row += UI_ROW) {
		uint32_t f = fade[(y + r) & 3];
		for (int k = 0; k < n; k++) {
			uint32_t m = mask[k], w = white[k], mm; int a = wd + k; if (!m) continue;
			if (a >= 0 && a < 13 && (mm = (m >> sh) & rowClip[a] & f)) { uint8_t *p = row + a * 4; wr(p, mm == 0xffffffffu ? w >> sh : (rd(p) & ~mm) | (w >> sh & mm)); }
			if (sh && ++a >= 0 && a < 13 && (mm = (m << (32 - sh)) & rowClip[a] & f)) { uint8_t *p = row + a * 4; wr(p, (rd(p) & ~mm) | (w << (32 - sh) & mm)); }
		}
	}
}
static void px(uint8_t *fb, int x, int y, int on) { if (x < clip[0] || y < clip[1] || x >= clip[2] || y >= clip[3]) return; uint8_t *b = fb + y * UI_ROW + (x >> 3), m = (uint8_t)(0x80 >> (x & 7)); if (on) *b |= m; else *b &= (uint8_t)~m; }
static float sinTurn(float t) { t -= (float)(int)t; if (t > .5f) t -= 1; if (t < -.5f) t += 1; float y = 8 * t - 16 * t * (t < 0 ? -t : t); return .225f * (y * (y < 0 ? -y : y) - y) + y; }
static void blitTurned(uint8_t *fb, const Sprite *s, int x, int y, float scale, float turn) { // zoomed or rotated about its middle
	float w = (float)s->w * scale, h = (float)s->h * scale, cx = (float)x + w / 2, cy = (float)y + h / 2, sn = sinTurn(turn), cs = sinTurn(turn + .25f), r = (w + h) / 2; if (w < .5f || h < .5f) return;
	int x0 = clampi((int)(cx - r) - 1, clip[0], 400), x1 = clampi((int)(cx + r) + 2, 0, clip[2]), y0 = clampi((int)(cy - r) - 1, clip[1], 240), y1 = clampi((int)(cy + r) + 2, 0, clip[3]);
	const uint32_t *white = s->bits + s->h * s->wpr;
	for (int b = y0; b < y1; b++) for (int a = x0; a < x1; a++) {
		float dx = (float)a + .5f - cx, dy = (float)b + .5f - cy, u = ((cs * dx + sn * dy) / w + .5f) * (float)s->w, v = ((cs * dy - sn * dx) / h + .5f) * (float)s->h;
		if (u < 0 || v < 0 || u >= (float)s->w || v >= (float)s->h) continue;
		int at = (int)v * s->wpr; if (bitAt(s->bits + at, (int)u) && fade[b & 3] >> (31 - (a & 31)) & 1) px(fb, a, b, bitAt(white + at, (int)u));
	}
}

// ---------------------------------------------------------------- text
static uint32_t nextChar(const char **p) {
	const uint8_t *s = (const uint8_t *)*p; uint32_t c = *s++; int n = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0; if (n) c &= 0x3fu >> n; while (n-- && (*s & 0xc0) == 0x80) c = c << 6 | (*s++ & 0x3f);
	*p = (const char *)s; return c;
}
static int textLen(const char *s) { int n = 0; while (*s && *s != '\n') { nextChar(&s); n++; } return n; }
static const uint32_t *glyph(uint32_t c) { const uint32_t *f = D + H->font; uint32_t lo = 0, hi = *f++; while (lo < hi) { uint32_t m = (lo + hi) / 2; if (f[m * 3] == c) return f + m * 3; if (f[m * 3] < c) lo = m + 1; else hi = m; } return 0; }
static void charAt(uint8_t *fb, uint32_t c, int x, int y, int size, int ink) { // the original's 5x12 letters, doubled
	const uint32_t *g = glyph(c); if (c == ' ' || (!g && !(g = glyph('?')))) return;
	for (int r = 0; r < 12; r++) { uint32_t b = g[1 + r / 6] >> (r % 6 * 5) & 31; for (int k = 0; k < 5; k++) if (b >> (4 - k) & 1) for (int q = 0; q < size * size; q++) px(fb, x + k * size + q % size, y + (r - 2) * size + q / size, ink); }
}
static int ink(void) { return !H->paperWhite; }
static void put(uint8_t *fb, const char *s, int col, int row) { for (; *s && *s != '\n' && col < COLS; col++) charAt(fb, nextChar(&s), 13 + col * CW, 3 + row * CH, 2, ink()); }
static void line(uint8_t *fb, const char *s, int row, int align) { int n = textLen(s), x = align == 1 ? 0 : align == 2 ? COLS - n : (COLS - n) / 2; put(fb, s, x < 0 ? 0 : x, row); }
static int nextLine(const char **s) { while (**s && **s != '\n') ++*s; if (!**s) return 0; ++*s; return 1; }
static int nLines(const char *s) { int n = *s != 0; while (nextLine(&s)) n++; return n; }
static void lines(uint8_t *fb, const char *s, int from, int count, int row, int align) { if (*s) do { if (from-- <= 0 && count-- > 0) line(fb, s, row++, align); } while (nextLine(&s)); }
static void marks(uint8_t *fb, int col, int n, int row, int on) { // fillAndHighlight: "# text #", or # to both edges once chosen
	int a = col - 2, b = col + n + 1; if (!on) return;
	if (on == 1) { if (a >= 0) put(fb, "#", a, row); if (b < COLS) put(fb, "#", b, row); }
	else { for (int i = 0; i <= a; i++) put(fb, "#", i, row); for (int i = b; i < COLS; i++) put(fb, "#", i, row); }
}
static void option(uint8_t *fb, const char *s, int row, int on) { int n = textLen(s), x = (COLS - n - (on ? 4 : 0)) / 2 + (on ? 2 : 0); if (x < (on ? 2 : 0)) x = on ? 2 : 0; put(fb, s, x, row); marks(fb, x, n, row, on); }
static void triangle(uint8_t *fb, int x, int row, int down) { int y = 3 + row * CH + 5; for (int r = 0; r < 7; r++) for (int k = -r; k <= r; k++) px(fb, x + k, down ? y + 6 - r : y + r, ink()); }

// ---------------------------------------------------------------- where the board goes
typedef struct { int cw, ch, X, Y, sw, sh, rc[4], status, dx, dy; } Layout; // sw x sh cells of screen show cells rc[0..3] of the level, moved by dx, dy pixels
static Layout L, shownL;
static double camX, camY; static int focusX, focusY;
static int floorD(double v) { int i = (int)v; return (double)i > v ? i - 1 : i; }

static void glide(int ms) { // the smooth camera, one step for each 60th of a second: the original moves it once a frame
	if (G.meta[M_SMOOTH] == NONE || !G.camValid) return;
	for (int n = (ms * 60 + 500) / 1000; n > 0; n--) for (int a = 0; a < 2; a++) {
		double *c = a ? &camY : &camX, to = a ? G.camY : G.camX, v = to - *c; if (v == 0) continue;
		if ((v < 0 ? -v : v) < 0.5 / (L.cw ? L.cw : 1)) *c = to; else *c += v * (double)G.meta[M_SMOOTH_SPEED] / (1 << 30);
		dirty = 2;
	}
}
static void layout(void) { // canvasResize, and the window part of redrawCellGrid
	uint32_t f = G.meta[M_FLICK], z = G.meta[M_ZOOM], s = G.meta[M_SMOOTH], v = f != NONE ? f : z != NONE ? z : s; int p = ps_player(), least = 8;
	int S = (int)H->spriteW, C = (int)H->spriteH, *rc = L.rc, x = p < 0 ? 0 : p / G.hgt, y = p < 0 ? 0 : p % G.hgt;
	L.status = G.meta[M_STATUS_LINE] != NONE ? CH : 0; L.dx = L.dy = 0; L.sw = G.w; L.sh = G.hgt; rc[0] = rc[1] = 0; rc[2] = G.w; rc[3] = G.hgt;
	if (v != NONE) {
		int w = L.sw = (int)(v >> 16), h = L.sh = (int)(v & 0xffff), have = 1;
		if (f != NONE || z != NONE) { if (p < 0) have = 0; else if (f != NONE) { x = x / w * w; y = y / h * h; } else { x = clampi(x - w / 2, 0, G.w - w); y = clampi(y - h / 2, 0, G.hgt - h); if (x < 0) x = 0; if (y < 0) y = 0; } }
		else if (!G.camValid) have = 0;
		else { x = floorD(camX) - w / 2; y = floorD(camY) - h / 2; if (x > G.w - w) x = G.w - w; if (y > G.hgt - h) y = G.hgt - h; if (x < 0) x = 0; if (y < 0) y = 0; }
		if (have) { rc[0] = x; rc[1] = y; rc[2] = x + w < G.w ? x + w : G.w; rc[3] = y + h < G.hgt ? y + h : G.hgt; memcpy(G.flick, rc, sizeof G.flick); } else memcpy(rc, G.flick, sizeof G.flick);
	} else if (G.meta[M_MIN_CELL] != NONE) least = clampi((int)G.meta[M_MIN_CELL], 8, 16); // meant for a browser window: taken literally it would show very little here
	int high = L.status ? 221 : 240, /* the status line takes a 13th */ k = 400 / (L.sw * S), k2 = high / (L.sh * C), small = 0; if (k2 < k) k = k2;
	L.cw = S * k; L.ch = C * k;
	if (L.cw * L.ch < least * least) { // no whole number of pixels per pixel fits: shrink to fit, and below that show only what is around the player
		L.cw = 400 / L.sw; L.ch = L.cw * C / S; if (L.ch * L.sh > high) { L.ch = high / L.sh; L.cw = L.ch * S / C; }
		if (L.cw * L.ch < least * least) { small = 1; k = 1; while (S * C * k * k < least * least) k++; L.cw = S * k; L.ch = C * k; while (k == 1 && !(L.cw & 1) && !(L.ch & 1) && L.cw * L.ch >= least * least * 4) { L.cw /= 2; L.ch /= 2; } }
	}
	if (cursor()) { if (!small) { curX = clampi(curX, rc[0], rc[2] - 1); curY = clampi(curY, rc[1], rc[3] - 1); } focusX = curX; focusY = curY; }
	else if (p >= 0) { focusX = p / G.hgt; focusY = p % G.hgt; }
	if (small) { // the original's min_cell_size does the same with its zoomscreen camera
		int w = 400 / L.cw, h = high / L.ch; if (w > rc[2] - rc[0]) w = rc[2] - rc[0]; if (h > rc[3] - rc[1]) h = rc[3] - rc[1];
		rc[0] = clampi(focusX - w / 2, rc[0], rc[2] - w); rc[1] = clampi(focusY - h / 2, rc[1], rc[3] - h); rc[2] = rc[0] + w; rc[3] = rc[1] + h; L.sw = w; L.sh = h;
	} else if (s != NONE && f == NONE && z == NONE && G.camValid) { L.dx = floorD(1e-6 - (camX - floorD(camX)) * L.cw); L.dy = floorD(1e-6 - (camY - floorD(camY)) * L.ch); }
	ui_cell[0] = L.cw; ui_cell[1] = L.ch; L.X = (400 - L.cw * L.sw) / 2; L.Y = L.status ? (2880 - 13 * L.ch * L.sh) / 26 : (240 - L.ch * L.sh) / 2;
}

// ---------------------------------------------------------------- animation
static double ease(int e, double t) { // EasingFunctions: in, out and in-out of the powers 2 to 5
	if (e <= 0) return t;
	int n = (e - 1) / 3 + 2, m = (e - 1) % 3, back = m == 1 || (m == 2 && t >= .5); double q = back ? 1 - t : t, r = q; for (int i = 1; i < n; i++) r *= q;
	if (m == 2) r *= 1 << (n - 1);
	return back ? 1 - r : r;
}
static int snapSteps(void) { return G.meta[M_SNAP] != NONE ? (int)G.meta[M_SNAP] : (int)H->spriteW; }
static int slideStep(void) { // calcTweening: how many of the steps are still to go
	int len = (int)G.meta[M_TWEEN]; if (!G.anyMoved || G.meta[M_TWEEN] == NONE || !len || tween >= len) return 0;
	return (int)(ease((int)G.meta[M_EASING], 1 - (double)tween / len) * snapSteps());
}
static int fxLen(void) { return metaMs(M_ANIMATE, 250); }
typedef struct { double x, y, scale, alpha, turn; } Pose;
static void pose(const Fx *f, Pose *p) { // calcAnimate
	enum { MOVE, CANT, CREATE, DESTROY, HIT };
	static const struct { int8_t n; int16_t v[4]; } T[5][4] = { // slide, zoom, fade, turn, in thousandths
		{ { 2, { -1000, 0 } }, { 2, { 0, 1000 } }, { 2, { 0, 1000 } }, { 2, { 0, 250 } } },
		{ { 3, { 0, 200, 0 } }, { 3, { 1000, 1200, 1000 } }, { 3, { 1000, 500, 1000 } }, { 3, { 0, 100, 0 } } },
		{ { 2, { 1000, 0 } }, { 2, { 0, 1000 } }, { 2, { 0, 1000 } }, { 2, { -125, 0 } } },
		{ { 2, { 0, 1000 } }, { 2, { 1000, 0 } }, { 2, { 1000, 0 } }, { 2, { 0, 125 } } },
		{ { 3, { 0, 200, 0 } }, { 3, { 1000, 1200, 1000 } }, { 3, { 1000, 500, 1000 } }, { 4, { 0, -100, 100, 0 } } } };
	const uint32_t *a = D + D[H->afx + f->seed]; int kind = f->kind, dir = f->dir, cardinal = dir == 1 || dir == 2 || dir == 4 || dir == 8; double left = 1 - (double)tween / fxLen();
	for (uint32_t n = *a++; n; n--) {
		uint32_t fn = a[0], c = a[1]; const uint32_t *v = a + 2; a = v + c;
		if (fn == AFX_EASE) { left = ease((int)v[0], left); continue; }
		if (kind == MOVE && !cardinal) kind = HIT;
		int cnt = c ? (int)c : T[kind][fn].n; double at = (1 - left) * (cnt - 1); int i = (int)at;
		#define VAL(q) (c ? (double)(int32_t)v[q] / 65536 : T[kind][fn].v[q] / 1000.0)
		if (i > cnt - 1) i = cnt - 1;
		double t = VAL(i); if (i < cnt - 1) t += (VAL(i + 1) - t) * (at - i);
		if (fn == AFX_SLIDE) { p->x = dir == 4 ? -t : dir == 8 ? t : 0; p->y = dir == 2 ? t : dir == 4 || dir == 8 ? 0 : -t; }
		else if (fn == AFX_ZOOM) { p->scale = t < 0 ? 0 : t; p->x = p->y = 0.5 - t / 2; } else if (fn == AFX_FADE) p->alpha = t; else p->turn = t;
	}
}
static const Fx *fxFor(int cell, uint32_t obj) { for (int i = 0; i < G.nFx; i++) if (G.fx[i].cell == cell && G.fx[i].obj == obj) return G.fx + i; return 0; }

// ---------------------------------------------------------------- drawing
static uint32_t *shown; static int slideBox[4]; // cells the slides drawn last could reach
static int shownCells, shownStep, shownFx, shownCur; static uint32_t shownStatus; // what is on the screen now
static int fdiv(int a, int b) { return a >= 0 ? a / b : -((b - 1 - a) / b); }

static void drawObjects(uint8_t *fb, int step) { // whatever touches the clip rectangle
	const int *rc = L.rc; int edge = G.meta[M_SMOOTH] != NONE, X = L.X + L.dx, Y = L.Y + L.dy, cw = L.cw, ch = L.ch, steps = snapSteps(), far = step ? 1 : 0;
	int i0 = clampi(rc[0] + fdiv(clip[0] - X - over[2], cw) - far, rc[0] - edge > 0 ? rc[0] - edge : 0, rc[2]), i1 = clampi(rc[0] + fdiv(clip[2] - 1 - X + over[0], cw) + 1 + far, i0, rc[2] + edge < G.w ? rc[2] + edge : G.w);
	int j0 = clampi(rc[1] + fdiv(clip[1] - Y - over[3], ch) - far, rc[1] - edge > 0 ? rc[1] - edge : 0, rc[3]), j1 = clampi(rc[1] + fdiv(clip[3] - 1 - Y + over[1], ch) + 1 + far, j0, rc[3] + edge < G.hgt ? rc[3] + edge : G.hgt);
	if (G.nFx) { i0 = rc[0]; i1 = rc[2]; j0 = rc[1]; j1 = rc[3]; }
	int nx = i1 - i0, ny = j1 - j0; const uint32_t *g = D + H->groups; uint32_t ng = *g++; setFade(1);
	for (; ng; ng--, g += 4) {
		uint32_t a = g[0], b = g[0] + g[1]; if (a >= b) continue;
		int rowsOut = g[2] >= 2, up = (int)g[2] == (rowsOut ? 3 : 1), left = (int)g[3] == (rowsOut ? 1 : 3); // "right down" runs along a row, "down right" down a column. In the original "left down" turns the rows round, not the columns, and "right up" the columns
		uint32_t w0 = a >> 5, w1 = (b - 1) >> 5, m0 = 0xffffffffu << (a & 31), m1 = b & 31 ? (1u << (b & 31)) - 1 : 0xffffffffu;
		for (int o = 0; o < (rowsOut ? ny : nx); o++) for (int i = 0; i < (rowsOut ? nx : ny); i++) {
			int cx = rowsOut ? i : o, cy = rowsOut ? o : i; cx = left ? i1 - 1 - cx : i0 + cx; cy = up ? j1 - 1 - cy : j0 + cy;
			int cell = cx * G.hgt + cy, tw = -1; uint32_t under = 0; // the topmost solid object: its word, and the bits below it there
			if (hides && !step && !G.nFx) for (tw = (int)G.so - 1; tw >= 0; tw--) { uint32_t t = ps_obj(cell, tw) & solid[tw]; if (t) { under = (0x80000000u >> __builtin_clz(t)) - 1; break; } }
			for (uint32_t w = w0; w <= w1; w++) {
				uint32_t m = ps_obj(cell, (int)w), k = 0xffffffffu; for (int q = 0; q < G.nFx; q++) if (G.fx[q].cell == cell && G.fx[q].obj >> 5 == w) m |= 1u << (G.fx[q].obj & 31); // a destroyed object is still seen going
				if (w == w0) k &= m0; if (w == w1) k &= m1;
				if ((int)w < tw) k &= ~inside[w]; else if ((int)w == tw) k &= ~(inside[w] & under);
				for (m &= k; m; m &= m - 1) {
					uint32_t id = w * 32 + (uint32_t)__builtin_ctz(m); const Sprite *s = spr + id; int x = X + (cx - rc[0]) * cw + s->ox, y = Y + (cy - rc[1]) * ch + s->oy; const Fx *f;
					int dir = G.anyMoved && G.meta[M_TWEEN] != NONE ? G.moved[(uint32_t)cell * H->nLayers + D[H->objLayer + id]] : 0;
					if (dir) { // getTweening
						if (!step) { blit(fb, s, x, y); continue; }
						if (dir == 16) { setFade(1 - (double)step / steps); blit(fb, s, x, y); setFade(1); continue; }
						if (dir == 1) y += ch * step / steps; else if (dir == 2) y += fdiv(-ch * step, steps); else if (dir == 4) x += cw * step / steps; else if (dir == 8) x += fdiv(-cw * step, steps);
					} else if (G.nFx && (f = fxFor(cell, id))) {
						Pose p = { 0, 0, 1, 1, 0 }; pose(f, &p); x += floorD(p.x * cw); y += floorD(p.y * ch); setFade(p.alpha);
						if (p.scale != 1 || p.turn != 0) blitTurned(fb, s, x, y, (float)p.scale, (float)p.turn); else blit(fb, s, x, y);
						setFade(1); continue;
					}
					blit(fb, s, x, y);
				}
			}
		}
	}
}
static void wipe(uint8_t *fb) {
	uint32_t p = ink() ? 0 : 0xffffffffu; int a0 = clip[0] >> 5, a1 = (clip[2] + 31) >> 5; ui_rows[0] = clip[1]; ui_rows[1] = clip[3];
	for (int y = clip[1]; y < clip[3]; y++) for (int a = a0; a < a1; a++) { uint8_t *q = fb + y * UI_ROW + a * 4; wr(q, (rd(q) & ~rowClip[a]) | (p & rowClip[a])); }
}
static void noBox(int *b) { b[0] = b[1] = 1 << 20; b[2] = b[3] = -(1 << 20); }
static void touch(int *b, int x, int y) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
static int curCell(void) { return cursor() ? curX * G.hgt + curY : -1; }
int ui_cursor(void) { return curCell(); }
static int drawBoard(uint8_t *fb) { // returns 0 if nothing on the screen would change
	layout(); if (!makeSprites(L.cw, L.ch)) return 0;
	int step = slideStep(), n = G.n * (int)G.so, all = dirty == 2 || !shown || shownCells != n || memcmp(&L, &shownL, sizeof L) || shownStatus != G.statusText || G.nFx || shownFx;
	int box[4], sl[4]; const int *rc = L.rc; noBox(box); noBox(sl);
	if (step) for (int i = 0; i < G.n; i++) for (uint32_t l = 0; l < H->nLayers; l++) if (G.moved[(uint32_t)i * H->nLayers + l]) { touch(sl, i / G.hgt - 1, i % G.hgt - 1); touch(sl, i / G.hgt + 1, i % G.hgt + 1); break; }
	if (!all) { // only the rectangle around what is different
		const uint32_t *c = G.cell, *o = shown;
		for (int i = 0; i < G.n; i++, c += G.s, o += G.so) {
			int d = 0; for (uint32_t w = 0; w < G.so; w++) d |= c[w] != o[w];
			if (d) touch(box, i / G.hgt, i % G.hgt);
		}
		int k = curCell(); if (k != shownCur) { if (k >= 0) touch(box, k / G.hgt, k % G.hgt); if (shownCur >= 0) touch(box, shownCur / G.hgt, shownCur % G.hgt); }
		for (int k = 0; k < 2; k++) { const int *b = k ? slideBox : sl; if (b[2] >= b[0]) { touch(box, b[0], b[1]); touch(box, b[2], b[3]); } }
		if (box[2] < box[0]) return 0;
	}
	int bx0 = L.X, by0 = L.Y, bx1 = L.X + L.sw * L.cw, by1 = L.Y + L.sh * L.ch + L.status; // setClip: oversized sprites may run into the status line, no further
	if (all) { setClip(0, 0, 400, 240); wipe(fb); setClip(bx0, by0, bx1, by1); }
	else {
		int x0 = bx0 + L.dx + (box[0] - rc[0]) * L.cw - over[0], y0 = by0 + L.dy + (box[1] - rc[1]) * L.ch - over[1], x1 = bx0 + L.dx + (box[2] + 1 - rc[0]) * L.cw + over[2], y1 = by0 + L.dy + (box[3] + 1 - rc[1]) * L.ch + over[3];
		setClip(x0 > bx0 ? x0 : bx0, y0 > by0 ? y0 : by0, x1 < bx1 ? x1 : bx1, y1 < by1 ? y1 : by1); wipe(fb);
	}
	drawObjects(fb, step);
	if (cursor()) { int x = L.X + (curX - rc[0]) * L.cw, y = L.Y + (curY - rc[1]) * L.ch; // a black and white frame shows on anything
		for (int q = 0; q < 2; q++) for (int i = q; i < L.cw - q; i++) { px(fb, x + i, y + q, q); px(fb, x + i, y + L.ch - 1 - q, q); } for (int q = 0; q < 2; q++) for (int i = q; i < L.ch - q; i++) { px(fb, x + q, y + i, q); px(fb, x + L.cw - 1 - q, y + i, q); } }
	if (L.status && G.statusText) { const char *t = ps_str(G.statusText); int k = textLen(t), z = k > COLS ? 1 : 2, w = z == 2 ? CW : 6, x = L.X + (L.sw * L.cw - k * w) / 2; setClip(0, all ? 0 : ui_rows[0], 400, all ? 240 : ui_rows[1]);
		if (x + k * w > 400) x = 400 - k * w; if (x < 1) x = 1;
		for (int y = L.Y + L.sh * L.ch + (z == 2 ? 0 : 4); *t && *t != '\n'; x += w) charAt(fb, nextChar(&t), x, y, z, ink()); }
	if (shownCells != n || !shown) { if (shown) pl_free(shown); shown = pl_alloc((size_t)n * 4 + 4); shownCells = n; }
	if (shown) { const uint32_t *c = G.cell; uint32_t *o = shown; for (int i = 0; i < G.n; i++, c += G.s) for (uint32_t w = 0; w < G.so; w++) *o++ = c[w]; }
	memcpy(slideBox, sl, sizeof sl); shownL = L; shownStep = step; shownFx = G.nFx; shownStatus = G.statusText; shownCur = curCell();
	return 1;
}
static int locked(int i) {
	if (G.meta[M_SELECT_LOCK] == NONE) return 0;
	int until = -1; for (int k = 0; k < (int)H->nSections; k++) if (ps_isSolved(k)) until = k;
	if (G.meta[M_UNLOCK_AHEAD] != NONE) until += (int)G.meta[M_UNLOCK_AHEAD]; else if (G.meta[M_UNLOCK_ROLLOVER] != NONE) until = G.nSolved + (int)G.meta[M_UNLOCK_ROLLOVER] - 1; else until++;
	return until >= 0 && i > until;
}
static int draw(uint8_t *fb) {
	if (screen == S_PLAY) return drawBoard(fb);
	setClip(0, 0, 400, 240); wipe(fb); int on = leaving ? 2 : 1;
	if (screen == S_MESSAGE) { // drawMessageScreen. What the original cuts off is paged instead.
		if (leaving) return 1;
		const char *s = ps_str(G.messageText); int n = nLines(s), last = page >= (n - 1) / PAGE, row = n > PAGE ? 0 : 5 - n / 2, here = n > PAGE ? n - page * PAGE : n;
		lines(fb, s, page * PAGE, PAGE, row, (int)G.meta[M_ALIGN]);
		if (!last) triangle(fb, 200, 12, 1); else if (row + here <= 10) line(fb, ps_text(T_NEXT), 10, 0);
	}
	if (screen == S_TITLE) { lines(fb, ps_text(T_TITLE), 0, 4, 1, 0); lines(fb, ps_text(T_AUTHOR), 0, 2, 3, 2); lines(fb, ps_text(T_CONTROLS), 0, 3, 10, 1); for (int i = 0; i < nMenu; i++) option(fb, ps_text(menu[i]), 6 + i, i == sel ? on : 0); }
	if (screen == S_PAUSE) {
		const uint32_t *l = D + D[H->levels + (uint32_t)G.curLevel]; line(fb, ps_text(T_PAUSED), 1, 0); if (!l[0]) line(fb, ps_str(l[5]), 2, 0);
		for (int i = 0; i < nMenu; i++) option(fb, ps_text(menu[i]), 4 + i, i == sel ? on : 0);
	}
	if (screen == S_SELECT) {
		line(fb, ps_text(T_LEVELSELECT), 1, 0);
		if (top > 0) triangle(fb, 13 + 31 * CW, 2, 0); // the original's [ PREV ] and [ NEXT ] are for a mouse
		if (top + 9 < (int)H->nSections) triangle(fb, 13 + 31 * CW, 12, 1);
		for (int i = top; i < (int)H->nSections && i < top + 9; i++) {
			const char *s = ps_str(D[H->sections + (uint32_t)i * 2]), *mark = ps_text(T_SOLVED); int lk = locked(i), solved = ps_isSolved(i), len = textLen(s), row = 3 + i - top, a = solved ? textLen(mark) : 1;
			if (!lk && len > 24) len = 24;
			int w = a + 1 + (len > 24 ? len : 24), x = (COLS - w) / 2; if (x < 0) x = 0;
			if (solved) put(fb, mark, x, row);
			if (i == sel && leaving) put(fb, "#", x + a, row);
			for (int k = 0; k < len && x + a + 1 + k < COLS; k++) { uint32_t c = nextChar(&s); charAt(fb, lk ? '*' : c, 13 + (x + a + 1 + k) * CW, 3 + row * CH, 2, ink()); }
			if (i == sel) marks(fb, x, w, row, on);
		}
	}
	return 1;
}

// ---------------------------------------------------------------- screens
static int heldText; // a message was up when the board was saved
static int savedLevel, savedSolved; static const void *savedCheckpoint; static int quiet;
static void sound(int e) { uint32_t s = D[H->events + (uint32_t)e]; if (s != NONE) pl_sound((int)s); }
static int keepT, owedT; // whether that turn left the timer alone, and time for autoT that counts only if no "again" follows
static void settle(void) { if (!G.pending) return; ps_finish(); if (!G.againing) autoT += owedT; else if (!keepT) timer = 0; owedT = 0; } // do what the last turn left for a later frame
static int again(void) { settle(); return G.againing; }
static void save(void) { // updateLocalStorage, plus the board in play
	settle(); size_t n = ps_saveSize(); uint8_t *b = pl_alloc(n); if (!b) return;
	pl_save(b, ps_save(b)); pl_free(b); savedLevel = G.curLevel; savedSolved = G.nSolved; savedCheckpoint = G.checkpoint;
}
static void go(int s) {
	screen = s; dirty = 2; leaving = 0; sel = top = page = nMenu = 0; mouseDown = 0;
	if (s == S_TITLE) { // generateTitleScreen
		int more = resumable || ps_hasContinue(); // also in the first level, if its board was kept
		if (!more) menu[nMenu++] = T_START;
		else { menu[nMenu++] = T_CONTINUE; if (G.meta[M_LEVEL_SELECT] != NONE && G.meta[M_CONTINUE_IS_SELECT] == NONE) menu[nMenu++] = T_LEVELSELECT; menu[nMenu++] = T_NEWGAME; }
	} else if (s == S_PAUSE) { menu[nMenu++] = T_RESUME; if (G.meta[M_NORESTART] == NONE) menu[nMenu++] = T_REPLAY; if (G.meta[M_LEVEL_SELECT] != NONE) menu[nMenu++] = T_TOSELECT; menu[nMenu++] = T_TOTITLE; }
	else if (s == S_SELECT) { sel = (int)H->nSections - 1; for (int i = 0; i < (int)H->nSections; i++) if ((int)D[H->sections + (uint32_t)i * 2 + 1] > G.curLevel) { sel = i > 0 ? i - 1 : 0; break; } if (sel < 0) sel = 0; if (sel > 8) top = sel - 8; }
}
static void follow(int keepTimer) { // after anything the engine did: catch up with its timers, and with the screen it now wants
	int w = G.wantScreen; G.wantScreen = SCREEN_NONE; if (!dirty) dirty = 1;
	if (G.turns != seenTurns) { seenTurns = G.turns; tween = 0; }
	if (G.camJumps != seenJumps) { seenJumps = G.camJumps; autoT = 0; camX = G.camX; camY = G.camY; dirty = 2; }
	if (G.loads != seenLoads) { // keys still held come back after one repeat
		for (int i = 1; i < nKeys; i++) for (int k = i; k && keyRank(keys[k]) < keyRank(keys[k - 1]); k--) { int t = keys[k]; keys[k] = keys[k - 1]; keys[k - 1] = t; } // in the order they are looked at
		seenLoads = G.loads; resumable = 0; ignoreHeldA = 1; repeatT = autoT = 0; mouseDown = 0; dragCell = -1; if (G.cell) { curX = focusX = G.w / 2; curY = focusY = G.hgt / 2; }
	}
	keepT = keepTimer; if (!keepTimer && (G.againing || G.winning)) timer = 0;
	if (w) { resumable = 0; timer = 0; go(w == SCREEN_TITLE ? S_TITLE : w == SCREEN_SELECT ? S_SELECT : S_PAUSE); }
	else if (G.textMode) { ignoreHeldA = 1; go(S_MESSAGE); }
	else if (screen != S_PLAY) go(S_PLAY);
	if (G.curLevel != savedLevel || G.nSolved != savedSolved || G.checkpoint != savedCheckpoint) save();
}
static void recentre(void) { int j = G.camJumps; ps_recentre(); G.camJumps = seenJumps = j; camX = G.camX; camY = G.camY; } // canvasResize
static void chosen(void) {
	int m = nMenu ? menu[sel] : -1; leaving = 0;
	if (screen == S_TITLE) {
		if (m == T_LEVELSELECT || (m == T_CONTINUE && G.meta[M_CONTINUE_IS_SELECT] != NONE)) { go(S_SELECT); return; }
		if (m == T_CONTINUE) { if (resumable) { G.textMode = heldText; G.titleScreen = resumable = 0; } else ps_continue(); } else ps_newGame();
		follow(0);
	} else if (screen == S_PAUSE) { // selectPauseScreen
		if (m == T_RESUME) { const uint32_t *l = D + D[H->levels + (uint32_t)G.curLevel]; G.titleScreen = 0; G.textMode = l[0] == 1; if (l[0] == 1) G.messageText = l[1]; else recentre(); follow(0); }
		else if (m == T_REPLAY) { G.titleScreen = G.textMode = 0; ps_restart(); follow(0); }
		else if (m == T_TOSELECT) { ps_toSelect(); follow(0); }
		else { ps_toTitle(); follow(0); save(); }
	} else if (screen == S_SELECT) { ps_gotoLevel((int)D[H->sections + (uint32_t)sel * 2 + 1]); follow(0); }
}
static void finishWin(void) { settle(); if (G.winning) { G.winning = 0; ps_nextLevel(); follow(0); } } // leaving during the half second after a win must not lose it
int ui_open(const void *game, size_t len, const uint8_t *sv, size_t svLen) {
	if (H) freeSprites();
	if (shown) { pl_free(shown); shown = 0; }
	if (!ps_open(game, len)) return 0;
	quiet = 1; resumable = sv && ps_restore(sv, svLen) == 2 && !G.titleScreen; quiet = 0; heldText = resumable && G.textMode; // the board in play waits behind "Continue"
	savedLevel = G.curLevel; savedSolved = G.nSolved; savedCheckpoint = G.checkpoint; seenTurns = G.turns; seenLoads = G.loads; seenJumps = G.camJumps; camX = G.camX; camY = G.camY;
	if (G.cell) { curX = focusX = G.w / 2; curY = focusY = G.hgt / 2; }
	prevHeld = nKeys = keyAt = 0; timer = repeatT = throttleT = autoT = owedT = mouseDown = 0; tween = 1 << 20; dragCell = lastDir = -1; crankSum = 0; ignoreHeldA = 1; G.titleScreen = G.textMode = 1; G.wantScreen = 0;
	sound(E_TITLE); go(S_TITLE);
	if (G.meta[M_SKIP_TITLE] != NONE) { if (G.meta[M_CONTINUE_IS_SELECT] != NONE) go(S_SELECT); else chosen(); }
	return 1;
}
void ui_redraw(void) { dirty = 2; }
void ui_restart(void) { settle(); if (screen == S_PLAY && !G.winning && G.meta[M_NORESTART] == NONE) { ps_restart(); follow(0); } }
void ui_jump(int l) { settle(); G.againing = G.winning = 0; G.titleScreen = G.textMode = 0; ps_gotoLevel(l); follow(0); }
static void leave(int word) {
	finishWin(); if (screen == S_TITLE) return;
	if (word == T_LEVELSELECT) ps_toSelect(); else ps_toTitle();
	follow(0); save(); sound(E_TITLE);
}
void ui_title(void) { // checkKey, escape
	finishWin(); if (screen == S_TITLE) return;
	int playing = screen == S_PLAY || screen == S_MESSAGE;
	if (playing && G.meta[M_PAUSE] != NONE) { ps_cancelAgain(); G.titleScreen = G.textMode = 1; go(S_PAUSE); }
	else leave(playing && G.meta[M_LEVEL_SELECT] != NONE ? T_LEVELSELECT : T_TOTITLE);
}
int ui_menu(int i) {
	if (screen == S_PLAY && G.meta[M_NORESTART] == NONE && !i--) return T_RESTART;
	if (screen != S_TITLE && screen != S_SELECT && G.meta[M_LEVEL_SELECT] != NONE && !i--) return T_LEVELSELECT;
	return screen != S_TITLE && !i ? T_TOTITLE : -1;
}
void ui_pick(int word) { if (word == T_RESTART) ui_restart(); else if (word == T_LEVELSELECT || word == T_TOTITLE) leave(word); }

// ---------------------------------------------------------------- input and time
static void undo(void) { settle(); if (screen != S_PLAY || G.winning || !G.undoCount || G.meta[M_NOUNDO] != NONE) return; ps_undo(); follow(1); if (G.meta[M_TWIDDLE] != NONE) autoT = 0; recentre(); }
static void click(int m, int cell) { if (G.meta[m] == NONE || again() || G.winning || screen != S_PLAY) return; ps_click(cell, G.meta[m]); follow(0); } // mouseAction
static void drag(int cell) { if (cell == dragCell) return; dragCell = cell; click(mouseDown == 1 ? M_MDRAG : M_MRDRAG, cell); }
static int hasRight(void) { return G.meta[M_MRIGHT] != NONE; }
static void point(int k, int fresh) { // a mouse for games that need one: d-pad moves, A clicks, B is the right button if the game has a use for it
	if (k < 4) {
		int from = curCell(), was = mouseDown, x = curX + (k == K_RIGHT) - (k == K_LEFT), y = curY + (k == K_DOWN) - (k == K_UP), *rc = L.rc, whole = G.meta[M_FLICK] == NONE && G.meta[M_ZOOM] == NONE && G.meta[M_SMOOTH] == NONE;
		if (x < (whole ? 0 : rc[0]) || y < (whole ? 0 : rc[1]) || x >= (whole ? G.w : rc[2]) || y >= (whole ? G.hgt : rc[3])) return;
		curX = x; curY = y; if (!dirty) dirty = 1;
		if (was) { int l = G.loads; drag(from); if (G.loads == l && mouseDown == was) drag(curCell()); }
	} else if (fresh && !again()) { mouseDown = k == K_A ? 1 : 2; dragCell = -1; click(k == K_A ? M_MLEFT : M_MRIGHT, curCell()); }
}
static void unpoint(int k) { if (mouseDown == (k == K_A ? 1 : 2)) { mouseDown = 0; click(k == K_A ? M_MUP : M_MRUP, curCell()); } }
static void key(int k, int fresh) { // checkKey
	if (G.winning) return;
	int rep = metaMs(M_REPEAT, 200), title = screen != S_PLAY && screen != S_MESSAGE, slow = G.meta[M_THROTTLE] != NONE;
	if (k == K_A) { if (fresh) ignoreHeldA = 0; else if (ignoreHeldA || G.meta[M_NOREPEAT_ACTION] != NONE) return; }
	if (screen == S_PLAY && cursor() && (k != K_B || hasRight())) { point(k, fresh); return; }
	if (k == K_B) { if (screen == S_PLAY) undo(); else if (fresh && !leaving && screen == S_SELECT) { if (resumable) go(S_TITLE); else { ps_toTitle(); follow(0); } sound(E_TITLE); } return; }
	if (slow ? k < 4 : screen != S_PLAY) { if ((slow || !title) && lastDir == k && throttleT < rep) return; lastDir = k; throttleT = 0; }
	if (screen == S_PLAY) { if (again() || (k == K_A && G.meta[M_NOACTION] != NONE)) return; ps_input(k); follow(0); return; }
	if (leaving) return;
	if (k == K_A) {
		if (!fresh) return;
		if (screen == S_MESSAGE && page < (nLines(ps_str(G.messageText)) - 1) / PAGE) { page++; dirty = 2; return; }
		if (screen != S_PAUSE) sound(screen == S_MESSAGE ? E_CLOSEMESSAGE : E_STARTGAME);
		if (screen == S_SELECT && locked(sel)) return;
		leaving = 1; timer = 0; dirty = 2;
	} else if ((k == K_UP || k == K_DOWN) && title) {
		int n = screen == S_SELECT ? (int)H->nSections : nMenu, s = sel + (k == K_DOWN ? 1 : -1); if (s < 0 || s >= n) return;
		sel = s; if (sel < top) top = sel; if (screen == S_SELECT && sel > top + 8) top = sel - 8; dirty = 2;
	}
}
#ifndef LONG_FRAME
#define LONG_FRAME 25 // ms
#endif
#define CRANK_STEP 30.0f // degrees of crank per move taken back

int ui_frame(int ms, int held, float crank, uint8_t *fb) { // update
	static const struct { int bit, key; } order[] = { { UI_B, K_B }, { UI_A, K_A }, { UI_RIGHT, K_RIGHT }, { UI_LEFT, K_LEFT }, { UI_UP, K_UP }, { UI_DOWN, K_DOWN } }; // as pollGamepads
	if (ms > 100) ms = 100;
	settle(); G.later = ms >= LONG_FRAME; // with frames as long as the device's, a heavy turn is better spread over two
	timer += ms; if (tween < 1 << 20) tween += ms; throttleT += ms;
	if (leaving && screen != S_MESSAGE && timer > 300) chosen();
	if (G.againing && screen == S_PLAY && timer > metaMs(M_AGAIN, 150)) { if (ps_input(-1)) repeatT = autoT = 0; follow(0); }
	if (leaving && screen == S_MESSAGE && timer > 150) { leaving = 0; ignoreHeldA = 1; int l = G.loads, wasWon = G.winning; ps_closeMessage(); if (G.loads == l && !G.titleScreen) recentre(); follow(!(G.winning && !wasWon) && G.loads == l); }
	if (G.winning && timer > 500) finishWin();
	for (int i = 0; i < NKEYS; i++) if (held & order[i].bit && !(prevHeld & order[i].bit)) {
		int at = nKeys < NKEYS ? clampi(keyAt < 0 ? nKeys - 1 : keyAt, 0, nKeys) : 0; if (nKeys < NKEYS) { for (int k = nKeys++; k > at; k--) keys[k] = keys[k - 1]; keys[at] = order[i].key; }
		repeatT = repeated = 0; key(order[i].key, 1);
	}
	for (int i = 0; i < NKEYS; i++) if (prevHeld & order[i].bit && !(held & order[i].bit)) {
		int at = 0; while (at < nKeys && keys[at] != order[i].key) at++;
		if (at < nKeys) { for (int k = at; k < nKeys - 1; k++) keys[k] = keys[k + 1]; nKeys--; if (keyAt >= at) keyAt--; }
		if (order[i].key >= K_A) unpoint(order[i].key);
	}
	prevHeld = held;
	if (nKeys) {
		static const float root[] = { 1, 1, 1.41421356f, 1.73205081f, 2, 2.23606798f, 2.44948974f }; float rep = (float)metaMs(M_REPEAT, 200); // interval / sqrt(keys held)
		if (cursor() && screen == S_PLAY && repeated) rep = 60; else if (G.meta[M_THROTTLE] == NONE) rep /= root[nKeys];
		repeatT += ms; if ((float)repeatT > rep) { repeatT = 0; repeated = 1; keyAt = (keyAt + 1) % nKeys; key(keys[keyAt], 0); }
	}
	// Winding the crank backwards takes moves back, one per 30 degrees.
	if (screen == S_PLAY && crank != 0) { crankSum += crank; if (crankSum > 0) crankSum = 0; for (int guard = 0; crankSum <= -CRANK_STEP && guard < 12; guard++) { crankSum += CRANK_STEP; undo(); } } else if (screen != S_PLAY) crankSum = 0;
	if (G.meta[M_REALTIME] != NONE && G.meta[M_REALTIME] && screen == S_PLAY && !G.winning) { if (G.pending && autoT + ms <= (int)G.meta[M_REALTIME]) owedT = ms; else if (!again()) { autoT += ms; if (autoT > (int)G.meta[M_REALTIME]) { autoT = 0; ps_input(-1); follow(0); } } }
	if (screen == S_PLAY) {
		glide(ms);
		if (!dirty && slideStep() != shownStep) dirty = 1;
		if (G.nFx) { dirty = 2; if (tween >= fxLen()) G.nFx = 0; }
	}
	if (!dirty) return 0;
	int drew = draw(fb); dirty = 0; return drew;
}
void ui_saveNow(void) { finishWin(); if (!G.titleScreen || G.titleMode == 3) save(); }
int ui_quiet(void) { return quiet; }
