// See ui.h. The timing constants are the ones in PuzzleScript's inputoutput.js.
#include "ui.h"
#include <string.h>

#define D G.d
#define H G.h
#define COLS 34
#define CW 11
#define CH 18
enum { S_PLAY, S_TITLE, S_SELECT, S_PAUSE, S_MESSAGE };

static int screen, sel, top, timer, tween, repeatT, throttleT, autoT, prevHeld, lastDir, dirty, leaving, resumable, ignoreHeldA, pauseText;
static float crankSum;
static int menu[4], nMenu;
static uint32_t rowClip[13];

// ---------------------------------------------------------------- sprites
typedef struct { int w, h, ox, oy, wpr; const uint32_t *bits; uint32_t *own; } Sprite;
static Sprite *spr; static int cellPxW, cellPxH;

static void freeSprites(void) { if (!spr) return; for (uint32_t i = 0; i < H->nObj; i++) if (spr[i].own) pl_free(spr[i].own); pl_free(spr); spr = 0; cellPxW = cellPxH = 0; }
static void makeSprites(int cw, int ch) {
	if (spr && cw == cellPxW && ch == cellPxH) return;
	freeSprites(); cellPxW = cw; cellPxH = ch; spr = pl_alloc(H->nObj * sizeof(Sprite)); if (!spr) return;
	int bw = (int)H->cellW, bh = (int)H->cellH;
	for (uint32_t i = 0; i < H->nObj; i++) {
		const uint32_t *s = D + H->sprites + i * 5; Sprite *o = spr + i; int sw = (int)s[0], sh = (int)s[1], wpr = (sw + 31) >> 5; const uint32_t *src = D + s[4];
		o->own = 0;
		if (cw == bw && ch == bh) { o->w = sw; o->h = sh; o->ox = (int)s[2]; o->oy = (int)s[3]; o->wpr = wpr; o->bits = src; continue; }
		o->w = sw * cw / bw; o->h = sh * ch / bh; if (o->w < 1) o->w = 1; if (o->h < 1) o->h = 1;
		o->ox = (int)s[2] * cw / bw; o->oy = (int)s[3] * ch / bh; o->wpr = (o->w + 31) >> 5;
		size_t n = (size_t)(o->wpr * o->h * 2); uint32_t *d = pl_alloc(n * 4); o->own = d; o->bits = d; if (!d) { o->w = o->h = 0; continue; }
		memset(d, 0, n * 4);
		for (int p = 0; p < 2; p++) for (int y = 0; y < o->h; y++) { const uint32_t *r = src + p * sh * wpr + (y * sh / o->h) * wpr; uint32_t *t = d + (p * o->h + y) * o->wpr;
			for (int x = 0; x < o->w; x++) { int q = x * sw / o->w; if (r[q >> 5] << (q & 31) & 0x80000000u) t[x >> 5] |= 0x80000000u >> (x & 31); } }
	}
}
static inline uint32_t rd(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4); return __builtin_bswap32(v); }
static inline void wr(uint8_t *p, uint32_t v) { v = __builtin_bswap32(v); memcpy(p, &v, 4); }
static void setClip(int x0, int x1) { for (int i = 0; i < 13; i++) { uint32_t m = 0; for (int b = 0; b < 32; b++) { int x = i * 32 + b; if (x >= x0 && x < x1) m |= 0x80000000u >> b; } rowClip[i] = m; } }
static void blit(uint8_t *fb, const Sprite *s, int x, int y, int y0, int y1) {
	const uint32_t *mask = s->bits, *white = s->bits + s->h * s->wpr; int wd = x >> 5, sh = x & 31;
	for (int r = 0; r < s->h; r++, mask += s->wpr, white += s->wpr) {
		int py = y + r; if (py < y0 || py >= y1) continue;
		uint8_t *row = fb + py * UI_ROW;
		for (int k = 0; k < s->wpr; k++) {
			uint32_t m = mask[k], w = white[k]; if (!m) continue;
			int a = wd + k; uint32_t mm;
			if (a >= 0 && a < 13 && (mm = (m >> sh) & rowClip[a])) wr(row + a * 4, (rd(row + a * 4) & ~mm) | (w >> sh & mm));
			if (sh && ++a >= 0 && a < 13 && (mm = (m << (32 - sh)) & rowClip[a])) wr(row + a * 4, (rd(row + a * 4) & ~mm) | (w << (32 - sh) & mm));
		}
	}
}

// ---------------------------------------------------------------- text
static uint32_t nextChar(const char **p) {
	const uint8_t *s = (const uint8_t *)*p; uint32_t c = *s++; int n = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0; if (n) c &= 0x3fu >> n; while (n-- && (*s & 0xc0) == 0x80) c = c << 6 | (*s++ & 0x3f);
	*p = (const char *)s; return c;
}
static int textLen(const char *s) { int n = 0; while (*s && *s != '\n') { nextChar(&s); n++; } return n; }
static const uint32_t *glyph(uint32_t c) { const uint32_t *f = D + H->font; uint32_t lo = 0, hi = *f++; while (lo < hi) { uint32_t m = (lo + hi) / 2; if (f[m * 3] == c) return f + m * 3; if (f[m * 3] < c) lo = m + 1; else hi = m; } return 0; }
static void px(uint8_t *fb, int x, int y, int on) { if (x < 0 || y < 0 || x >= 400 || y >= 240) return; uint8_t *b = fb + y * UI_ROW + (x >> 3), m = (uint8_t)(0x80 >> (x & 7)); if (on) *b |= m; else *b &= (uint8_t)~m; }
static void textAt(uint8_t *fb, const char *s, int x, int y, int ink) {
	for (; *s && *s != '\n'; x += CW) { uint32_t c = nextChar(&s); if (c == ' ') continue; const uint32_t *g = glyph(c); if (!g && !(g = glyph('?'))) continue;
		for (int r = 0; r < 12; r++) { uint32_t b = g[1 + r / 6] >> (r % 6 * 5) & 31; for (int k = 0; k < 5; k++) if (b >> (4 - k) & 1) { int X = x + k * 2, Y = y + r * 2 - 4; px(fb, X, Y, ink); px(fb, X + 1, Y, ink); px(fb, X, Y + 1, ink); px(fb, X + 1, Y + 1, ink); } } }
}
static void line(uint8_t *fb, const char *s, int row, int align, int ink) { int n = textLen(s), x = align == 1 ? 0 : align == 2 ? COLS - n : (COLS - n) / 2; textAt(fb, s, 13 + (x < 0 ? 0 : x) * CW, 3 + row * CH, ink); }
static int lines(uint8_t *fb, const char *s, int row, int align, int ink) { int n = 0; while (*s) { if (fb) line(fb, s, row + n, align, ink); n++; while (*s && *s != '\n') s++; if (*s) s++; } return n; }
static void option(uint8_t *fb, const char *s, int row, int on, int ink) {
	line(fb, s, row, 0, ink);
	if (on) { int w = textLen(s) * CW / 2 + CW + 6, y = 3 + row * CH + 2; for (int k = 0; k < 6; k++) for (int j = -k; j <= k; j++) { px(fb, 200 - w - k, y + 7 + j, ink); px(fb, 200 + w + k, y + 7 + j, ink); } }
}

// ---------------------------------------------------------------- drawing
static void view(int *sw, int *sh, int rc[4]) { // the window part of redrawCellGrid
	uint32_t f = G.meta[M_FLICK], z = G.meta[M_ZOOM], s = G.meta[M_SMOOTH]; int p = ps_player(), px_ = p < 0 ? 0 : p / G.hgt, py = p < 0 ? 0 : p % G.hgt;
	*sw = G.w; *sh = G.hgt; rc[0] = rc[1] = 0; rc[2] = G.w; rc[3] = G.hgt;
	uint32_t v = f != NONE ? f : z != NONE ? z : s; if (v == NONE) return;
	int w = (int)(v >> 16), h = (int)(v & 0xffff), x, y; *sw = w; *sh = h;
	if (f != NONE || z != NONE) {
		if (p < 0) { memcpy(rc, G.flick, sizeof G.flick); return; }
		if (f != NONE) { x = px_ / w * w; y = py / h * h; }
		else { x = px_ - w / 2; y = py - h / 2; if (x > G.w - w) x = G.w - w; if (y > G.hgt - h) y = G.hgt - h; if (x < 0) x = 0; if (y < 0) y = 0; }
	} else { if (!G.camValid) { memcpy(rc, G.flick, sizeof G.flick); return; } x = G.camX - w / 2; y = G.camY - h / 2; if (x > G.w - w) x = G.w - w; if (y > G.hgt - h) y = G.hgt - h; if (x < 0) x = 0; if (y < 0) y = 0; }
	rc[0] = x; rc[1] = y; rc[2] = x + w < G.w ? x + w : G.w; rc[3] = y + h < G.hgt ? y + h : G.hgt; memcpy(G.flick, rc, sizeof G.flick);
}
static void drawBoard(uint8_t *fb) {
	int sw, sh, rc[4], status = G.meta[M_STATUS_LINE] != NONE ? CH : 0, bw = (int)H->cellW, bh = (int)H->cellH; view(&sw, &sh, rc);
	int k = 400 / (sw * bw), k2 = (240 - status) / (sh * bh), cw, ch; if (k2 < k) k = k2;
	if (k >= 1) { cw = bw * k; ch = bh * k; }
	else { cw = 400 / sw; ch = cw * bh / bw; if (ch * sh > 240 - status) { ch = (240 - status) / sh; cw = ch * bw / bh; } if (cw < 1) cw = 1; if (ch < 1) ch = 1; }
	makeSprites(cw, ch); if (!spr) return;
	int X = (400 - cw * sw) / 2, Y = (240 - status - ch * sh) / 2, x1 = X + (rc[2] - rc[0]) * cw, y1 = Y + (rc[3] - rc[1]) * ch;
	int slide = G.anyMoved && G.meta[M_TWEEN] != NONE && tween < (int)G.meta[M_TWEEN], rest = slide ? 256 - tween * 256 / (int)G.meta[M_TWEEN] : 0;
	setClip(X, x1);
	const uint32_t *g = D + H->groups; uint32_t ng = *g++;
	for (; ng; ng--, g += 4) {
		uint32_t a = g[0], b = g[0] + g[1]; if (a >= b) continue;
		int down = g[2] < 2 ? (int)g[2] : (int)g[3], right = g[2] < 2 ? (int)g[3] - 2 : (int)g[2] - 2, colsOuter = g[2] >= 2, nx = rc[2] - rc[0], ny = rc[3] - rc[1];
		for (int o = 0; o < (colsOuter ? ny : nx); o++) for (int i = 0; i < (colsOuter ? nx : ny); i++) {
			// "right down" runs along a row before moving down, "down right" down a column first
			int cx = colsOuter ? i : o, cy = colsOuter ? o : i; if (right) cx = nx - 1 - cx; if (down) cy = ny - 1 - cy;
			int cell = (cx + rc[0]) * G.hgt + cy + rc[1];
			for (uint32_t w = a >> 5; w <= (b - 1) >> 5; w++) {
				uint32_t m = ps_obj(cell, (int)w); if (w == a >> 5) m &= 0xffffffffu << (a & 31); if (w == (b - 1) >> 5 && (b & 31)) m &= (1u << (b & 31)) - 1;
				for (; m; m &= m - 1) {
					uint32_t id = w * 32 + (uint32_t)__builtin_ctz(m); const Sprite *s = spr + id; int dx = 0, dy = 0;
					if (slide) { int dir = G.moved[(uint32_t)cell * H->nLayers + D[H->objLayer + id]]; if (dir == 1) dy = ch; else if (dir == 2) dy = -ch; else if (dir == 4) dx = cw; else if (dir == 8) dx = -cw; dx = dx * rest / 256; dy = dy * rest / 256; }
					blit(fb, s, X + cx * cw + s->ox + dx, Y + cy * ch + s->oy + dy, Y, y1);
				}
			}
		}
	}
	if (status && G.statusText) { const char *t = ps_str(G.statusText); textAt(fb, t, 13 + (COLS - textLen(t)) / 2 * CW, 240 - CH, !H->paperWhite); }
}
static int locked(int i) {
	if (G.meta[M_SELECT_LOCK] == NONE) return 0;
	int until = -1; for (int k = 0; k < (int)H->nSections; k++) if (ps_isSolved(k)) until = k;
	if (G.meta[M_UNLOCK_AHEAD] != NONE) until += (int)G.meta[M_UNLOCK_AHEAD]; else if (G.meta[M_UNLOCK_ROLLOVER] != NONE) until = G.nSolved + (int)G.meta[M_UNLOCK_ROLLOVER] - 1; else until++;
	return until >= 0 && i > until;
}
static void draw(uint8_t *fb) {
	int ink = !H->paperWhite; memset(fb, ink ? 0 : 255, UI_ROW * 240);
	if (screen == S_PLAY) { drawBoard(fb); return; }
	if (screen == S_MESSAGE) {
		const char *s = leaving ? "" : ps_str(G.messageText); int n = lines(0, s, 0, 0, 0); lines(fb, s, 5 - n / 2 < 0 ? 0 : 5 - n / 2, (int)G.meta[M_ALIGN], ink);
		if (!leaving) line(fb, ps_text(T_NEXT), 12, 0, ink);
		return;
	}
	if (screen == S_TITLE) { lines(fb, ps_text(T_TITLE), 1, 0, ink); lines(fb, ps_text(T_AUTHOR), 3, 2, ink); lines(fb, ps_text(T_CONTROLS), 10, 1, ink); for (int i = 0; i < nMenu; i++) option(fb, ps_text(menu[i]), 6 + i, i == sel, ink); }
	if (screen == S_PAUSE) { line(fb, ps_text(T_PAUSED), 2, 0, ink); for (int i = 0; i < nMenu; i++) option(fb, ps_text(menu[i]), 5 + i, i == sel, ink); }
	if (screen == S_SELECT) {
		line(fb, ps_text(T_LEVELSELECT), 1, 0, ink);
		for (int i = top; i < (int)H->nSections && i < top + 9; i++) {
			const char *s = ps_str(D[H->sections + (uint32_t)i * 2]); char b[100]; int n = 0, c = 0; int lk = locked(i);
			while (*s && c < 24 && n < 90) { const char *q = s; nextChar(&q); if (lk) b[n++] = '*'; else while (s < q) b[n++] = *s++; s = q; c++; } b[n] = 0;
			textAt(fb, b, 13 + 5 * CW, 3 + (3 + i - top) * CH, ink);
			if (ps_isSolved(i)) line(fb, ps_text(T_SOLVED), 3 + i - top, 1, ink);
			if (i == sel) for (int k = 0; k < 6; k++) for (int j = -k; j <= k; j++) px(fb, 13 + 4 * CW - k, 3 + (3 + i - top) * CH + 9 + j, ink);
		}
	}
}

// ---------------------------------------------------------------- screens
static int savedLevel, savedSolved; static const void *savedCheckpoint; static int quiet;
static void save(void) {
	size_t n = ps_saveSize(); uint8_t *b = pl_alloc(n); if (!b) return;
	pl_save(b, ps_save(b)); pl_free(b); savedLevel = G.curLevel; savedSolved = G.nSolved; savedCheckpoint = G.checkpoint;
}
static void go(int s) {
	screen = s; dirty = 1; timer = 0; leaving = 0; sel = 0; top = 0; nMenu = 0; repeatT = 0;
	if (s == S_TITLE) {
		int more = ps_hasContinue(), ls = G.meta[M_LEVEL_SELECT] != NONE, cs = G.meta[M_CONTINUE_IS_SELECT] != NONE;
		if (!more) menu[nMenu++] = ls ? T_NEWGAME : T_START; else menu[nMenu++] = T_CONTINUE;
		if (ls && (!cs || !more)) menu[nMenu++] = T_LEVELSELECT;
		if (more) menu[nMenu++] = T_NEWGAME;
	} else if (s == S_PAUSE) { menu[nMenu++] = T_RESUME; if (G.meta[M_NORESTART] == NONE) menu[nMenu++] = T_REPLAY; if (G.meta[M_LEVEL_SELECT] != NONE) menu[nMenu++] = T_TOSELECT; menu[nMenu++] = T_TOTITLE; }
	else if (s == S_SELECT) { sel = (int)H->nSections - 1; for (int i = 0; i < (int)H->nSections; i++) if ((int)D[H->sections + (uint32_t)i * 2 + 1] > G.curLevel) { sel = i > 0 ? i - 1 : 0; break; } if (sel < 0) sel = 0; if (sel > 8) top = sel - 8; }
}
static void follow(void) { // move to whichever screen the engine now wants
	int w = G.wantScreen; G.wantScreen = SCREEN_NONE; dirty = 1;
	if (w) { resumable = 0; go(w == SCREEN_TITLE ? S_TITLE : w == SCREEN_SELECT ? S_SELECT : S_PAUSE); }
	else if (G.textMode) go(S_MESSAGE);
	else if (screen != S_PLAY) go(S_PLAY);
	if (!G.titleScreen && (G.curLevel != savedLevel || G.nSolved != savedSolved || G.checkpoint != savedCheckpoint)) save();
}
static void acted(void) { timer = 0; tween = 0; follow(); }
static void chosen(void) {
	int m = nMenu ? menu[sel] : -1; leaving = 0;
	if (screen == S_TITLE) {
		if (m == T_LEVELSELECT || (m == T_CONTINUE && G.meta[M_CONTINUE_IS_SELECT] != NONE)) { resumable = 0; go(S_SELECT); return; }
		if (m == T_CONTINUE) { if (resumable) { G.textMode = G.titleScreen = 0; } else ps_continue(); } else ps_newGame();
		resumable = 0; follow();
	} else if (screen == S_PAUSE) {
		if (m == T_RESUME) { G.titleScreen = 0; G.textMode = pauseText; follow(); }
		else if (m == T_REPLAY) { G.titleScreen = G.textMode = 0; ps_restart(); acted(); }
		else if (m == T_TOSELECT) go(S_SELECT);
		else { ps_toTitle(); follow(); }
	} else if (screen == S_SELECT) { ps_gotoLevel((int)D[H->sections + (uint32_t)sel * 2 + 1]); follow(); }
}
int ui_open(const void *game, size_t len, const uint8_t *sv, size_t svLen) {
	freeSprites(); if (!ps_open(game, len)) return 0;
	quiet = 1; resumable = 0; if (sv && ps_restore(sv, svLen) == 2 && !G.wantScreen) resumable = 1; else if (sv && G.curLevel >= 0 && !G.titleScreen) resumable = 1;
	quiet = 0; savedLevel = G.curLevel; savedSolved = G.nSolved; savedCheckpoint = G.checkpoint; prevHeld = 0; crankSum = 0; G.titleScreen = G.textMode = 1; G.wantScreen = 0;
	uint32_t t = D[H->events + E_TITLE]; if (t != NONE) pl_sound((int)t);
	go(S_TITLE);
	if (G.meta[M_SKIP_TITLE] != NONE) { if (G.meta[M_CONTINUE_IS_SELECT] != NONE) go(S_SELECT); else chosen(); }
	return 1;
}
void ui_redraw(void) { dirty = 1; }
void ui_restart(void) { if (screen == S_PLAY && !G.winning) { ps_restart(); acted(); } }
void ui_title(void) {
	if (screen == S_TITLE) return;
	if (!G.titleScreen) save();
	if (G.meta[M_LEVEL_SELECT] != NONE && screen != S_SELECT) { go(S_SELECT); G.titleScreen = G.textMode = 1; } else { ps_toTitle(); follow(); }
	uint32_t t = D[H->events + E_TITLE]; if (t != NONE) pl_sound((int)t);
}

// ---------------------------------------------------------------- input and time
static void sound(int e) { uint32_t s = D[H->events + (uint32_t)e]; if (s != NONE) pl_sound((int)s); }
static void key(int dir, int fresh) { // checkKey, from the point where a direction is known
	if (G.winning) return;
	int rep = G.meta[M_REPEAT] != NONE ? (int)G.meta[M_REPEAT] : 200;
	if (dir == 4) { if (fresh) ignoreHeldA = 0; else if (ignoreHeldA || G.meta[M_NOREPEAT_ACTION] != NONE) return; }
	if (G.meta[M_THROTTLE] != NONE && dir < 4) { if (lastDir == dir && throttleT < rep) return; lastDir = dir; throttleT = 0; }
	if (screen == S_PLAY) {
		if (G.againing || (dir == 4 && G.meta[M_NOACTION] != NONE)) return;
		ps_input(dir); acted(); return;
	}
	if (leaving) return;
	if (dir == 4) {
		if (!fresh) return;
		if (screen == S_SELECT && locked(sel)) return;
		leaving = 1; timer = 0; dirty = 1; sound(screen == S_MESSAGE ? E_CLOSEMESSAGE : E_STARTGAME);
	} else if (dir == 0 || dir == 2) {
		int n = screen == S_SELECT ? (int)H->nSections : nMenu, s = sel + (dir ? 1 : -1); if (screen == S_MESSAGE || s < 0 || s >= n) return;
		sel = s; if (sel < top) top = sel; if (screen == S_SELECT && sel > top + 8) top = sel - 8; dirty = 1;
	}
}
static void undo(void) { if (screen != S_PLAY || G.winning) return; ps_undo(); acted(); }
#define CRANK_STEP 30.0f // degrees of crank per move taken back

int ui_frame(int ms, int held, float crank, uint8_t *fb) {
	static const int bits[] = { UI_UP, UI_LEFT, UI_DOWN, UI_RIGHT, UI_A }; int down = held & ~prevHeld;
	if (ms > 100) ms = 100;
	timer += ms; tween += ms; throttleT += ms;
	if (leaving && timer > (screen == S_MESSAGE ? 150 : 300)) { if (screen == S_MESSAGE) { leaving = 0; ps_closeMessage(); ignoreHeldA = 1; follow(); } else chosen(); }
	if (G.againing && screen == S_PLAY && timer > (G.meta[M_AGAIN] != NONE ? (int)G.meta[M_AGAIN] : 150)) { ps_input(-1); repeatT = 0; autoT = 0; acted(); }
	if (G.winning && timer > 500) { G.winning = 0; ignoreHeldA = 1; ps_nextLevel(); follow(); }
	if (down & UI_B) { if (screen == S_PLAY) undo(); else if (screen == S_SELECT) { ps_toTitle(); follow(); } repeatT = -200; }
	for (int i = 0; i < 5; i++) if (down & bits[i]) { repeatT = 0; key(i, 1); }
	int n = 0; for (int i = 0; i < 5; i++) n += (held & bits[i]) != 0;
	if (n || held & UI_B) {
		int rep = G.meta[M_REPEAT] != NONE ? (int)G.meta[M_REPEAT] : 200; repeatT += ms;
		if (n > 1 && G.meta[M_THROTTLE] == NONE) rep = rep * 181 / 256; // interval / sqrt(keys held)
		if (repeatT > rep) { repeatT = 0; if (held & UI_B) undo(); else { static int turn; for (int k = 0; k < 5; k++) { turn = (turn + 1) % 5; if (held & bits[turn]) { key(turn, 0); break; } } } }
	}
	prevHeld = held;
	// Winding the crank backwards takes moves back, one per 30 degrees.
	if (screen == S_PLAY && crank != 0) { crankSum += crank; if (crankSum > 0) crankSum = 0; int guard = 0; while (crankSum <= -CRANK_STEP && guard++ < 12) { crankSum += CRANK_STEP; undo(); } } else if (screen != S_PLAY) crankSum = 0;
	if (G.meta[M_REALTIME] != NONE && G.meta[M_REALTIME] && screen == S_PLAY && !G.againing && !G.winning) { autoT += ms; if (autoT > (int)G.meta[M_REALTIME]) { autoT = 0; int a = G.againing; ps_input(-1); if (G.againing != a) timer = 0; follow(); if (G.anyMoved) tween = 0; } }
	if (screen == S_PLAY && G.anyMoved && G.meta[M_TWEEN] != NONE && tween <= (int)G.meta[M_TWEEN] + 60) dirty = 1;
	if (!dirty) return 0;
	dirty = 0; draw(fb); return 1;
}
void ui_saveNow(void) { if (!G.titleScreen) save(); }
int ui_quiet(void) { return quiet; }
