// The replayer of tests/replay.c for tests/speed.js: runs under qemu, checks
// every step, and puts a marker instruction before and after each one.
#define main replay_main
#ifndef CLOCK_MONOTONIC
#define CLOCK_MONOTONIC 0
#endif
#define clock_gettime(c, t) memset(t, 0, sizeof *(t))
#include "replay.c"
#undef main
// start-up for qemu's mps2-an500 board (a Cortex-M7): switch the FPU on, then the C library's own start
void _start(void);
static void reset(void) { *(volatile uint32_t *)0xe000ed88 |= 0xfu << 20; __asm__ volatile("dsb; isb"); _start(); }
static void fault(void) { puts("FAULT"); exit(3); }
__attribute__((section(".vectors"), used)) static void (*const vectors[16])(void) = { (void (*)(void))0x61000000, reset, fault, fault, fault, fault, fault };
int main(int c, char **v) {
	size_t n, m; if (c < 3) return 2;
	uint8_t *g = slurp(v[1], &n); uint32_t *t = (uint32_t *)(void *)slurp(v[2], &m), k = t[0], *p = t + 1;
	if (!ps_open(g, n)) { puts("BAD FILE"); return 2; }
	for (uint32_t i = 0; i < k; i++, p += 3) {
		uint32_t op = p[0]; snd = 7;
		__asm__ volatile("mov.w r9, r9" ::: "memory"); // moves that do nothing; the plugin looks for them
		if (op <= 4) ps_input((int)op); else if (op == 5) ps_input(-1); else if (op == 6) ps_undo(); else if (op == 7) ps_restart(); else if (op == 8) ps_closeMessage(); else if (op == 9) { G.winning = 0; ps_nextLevel(); }
		else { G.againing = G.winning = 0; G.messageText = G.statusText = 0; G.titleScreen = G.textMode = 0; G.hasUsedCheckpoint = 0; ps_loadLevel((int)op - 16); }
		__asm__ volatile("mov.w r10, r10" ::: "memory");
		if (hash() != p[1] || snd != p[2]) { printf("MISMATCH step %u op %u\n", (unsigned)i, (unsigned)op); return 1; }
	}
	return 0;
}
