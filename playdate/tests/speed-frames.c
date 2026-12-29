// Prints a line per frame of a game played with random buttons: picture, board,
// sounds and saves. tests/speed-frames.js builds it twice, with turns spread
// over two frames as on the device and without, and wants the same lines.
//   speed-frames game.psd seed frames
#include "steps.h"
#include "../runtime/ui.h"
static uint32_t rs, saved = 7; static uint8_t fb[UI_ROW * 240];
static uint32_t sum(const void *b, size_t n, uint32_t x) { const uint8_t *p = b; while (n--) x = (x ^ *p++) * 16777619u; return x; }
void pl_save(const uint8_t *p, size_t n) { saved = sum(p, n, saved); }
int main(int c, char **v) {
	size_t n; if (c < 4) return 2;
	uint8_t *g = slurp(v[1], &n); rs = (uint32_t)atoi(v[2]) * 7919u + 1; int split = 0, held = 0, playable = 0;
	if (!ui_open(g, n, 0, 0)) return 2;
	for (uint32_t i = 0; i < G.h->nLevels; i++) playable += !G.d[G.d[G.h->levels + i]];
	for (int i = 0, k = atoi(v[3]); i < k && playable; i++) {
		if (rnd(&rs) % 6 == 0) held = rnd(&rs) % 5 ? 1 << rnd(&rs) % 6 : 0;
		uint32_t q = rnd(&rs) % 400; if (q == 0) ui_restart(); else if (q == 1) ui_title(); else if (q == 2) ui_saveNow(); else if (q < 5) { uint32_t l = rnd(&rs) % G.h->nLevels; if (!G.d[G.d[G.h->levels + l]]) ui_jump((int)l); }
		int drew = ui_frame(25 + (int)(rnd(&rs) % 40), held, rnd(&rs) % 60 ? 0 : -40, fb); split += G.pending;
		printf("%d %d %08x %08x %08x %08x %d %d\n", i, drew, sum(fb, sizeof fb, 7), sum(G.cell, G.cell ? (size_t)G.n * G.s * 4 : 0, 7), snd, saved, G.undoCount, G.curLevel);
	}
	fprintf(stderr, "%d", split); return 0;
}
