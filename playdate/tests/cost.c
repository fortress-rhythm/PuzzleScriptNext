// Counts what drawing costs on the device's processor: built for a Cortex-M7 and
// run by qemu-arm with one instruction per block. The frame in question runs in
// a second copy of the code, so that tests/cost.sh can log only that.
//   cost game.psd level kind    kind: 1 full redraw, 2 a key press, engine included, 3 nothing changed, 9 sizes
#include "../runtime/ui.h"
#include <string.h>
static long sys(long n, long a, long b, long c) { register long r0 __asm__("r0") = a, r1 __asm__("r1") = b, r2 __asm__("r2") = c, r7 __asm__("r7") = n; __asm__ volatile("svc 0" : "+r"(r0) : "r"(r1), "r"(r2), "r"(r7) : "memory"); return r0; }
static uint8_t heap[48 << 20] __attribute__((aligned(16))), fb[UI_ROW * 240]; static size_t used;
void *pl_alloc(size_t n) { void *p = heap + used; used += (n + 15) & ~(size_t)15; return used > sizeof heap ? 0 : p; }
void pl_free(void *p) { (void)p; }
void pl_sound(int s) { (void)s; }
void pl_save(const uint8_t *p, size_t n) { (void)p; (void)n; }
void pl_seed(char *o, int m) { (void)m; o[0] = '1'; o[1] = 0; }
extern char etext[]; static uint8_t twin[1 << 20] __attribute__((aligned(65536)));
typedef int Frame(int, int, float, uint8_t *);
static void num(uint32_t v) { char b[12]; int i = 11; b[i] = ' '; do b[--i] = (char)('0' + v % 10); while (v /= 10); sys(4, 1, (long)(b + i), 12 - i); }
static int go(char **v) {
	uint8_t *g = pl_alloc(16 << 20); long f = sys(5, (long)v[1], 0, 0), n = 0, k; while ((k = sys(3, f, (long)(g + n), 1 << 20)) > 0) n += k;
	int level = 0, kind = v[3][0] - '0'; for (const char *s = v[2]; *s; s++) level = level * 10 + *s - '0';
	if (!ui_open(g, (size_t)n, 0, 0)) return 2;
	ui_jump(level); for (int i = 0; i < 90; i++) ui_frame(33, 0, 0, fb);
	if (kind == 9) { num((uint32_t)G.w); num((uint32_t)G.hgt); num((uint32_t)ui_cell[0]); num((uint32_t)ui_cell[1]); num((uint32_t)G.textMode); return 0; }
	size_t text = (size_t)(etext - (char *)0x10000); memcpy(twin, (void *)0x10000, text); sys(125, (long)twin, sizeof twin, 7);
	Frame *frame = (Frame *)((uintptr_t)ui_frame - 0x10000 + (uintptr_t)twin);
	if (kind == 1) ui_redraw();
	frame(33, kind == 2 ? 1 << (v[4][0] - '0') : 0, 0, fb);
	return 0;
}
__attribute__((used)) static void start(long *sp) { int r = go((char **)(sp + 1)); for (;;) sys(1, r, 0, 0); }
__attribute__((naked, noreturn)) void _start(void) { __asm__("mov r0, sp\n bl start"); }
