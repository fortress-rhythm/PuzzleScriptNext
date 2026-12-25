// The runtime as a WebAssembly module, for the try-out page. No libc.
#include "ui.h"
#define EXPORT(n) __attribute__((export_name(#n))) n
__attribute__((import_module("env"), import_name("sound"))) void js_sound(int s);
__attribute__((import_module("env"), import_name("save"))) void js_save(const uint8_t *p, size_t n);
__attribute__((import_module("env"), import_name("seed"))) uint32_t js_seed(void);
void *memset(void *d, int c, size_t n) { uint8_t *p = d; while (n--) *p++ = (uint8_t)c; return d; }
void *memcpy(void *d, const void *s, size_t n) { uint8_t *p = d; const uint8_t *q = s; while (n--) *p++ = *q++; return d; }
int memcmp(const void *a, const void *b, size_t n) { const uint8_t *p = a, *q = b; for (; n--; p++, q++) if (*p != *q) return *p - *q; return 0; }
size_t strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
// first-fit free list, joining neighbours as it goes
typedef struct Block { size_t size; struct Block *next; } Block; // size includes the header
extern uint8_t __heap_base; static Block *freeList; static uintptr_t brk_;
void EXPORT(pl_free)(void *p) {
	if (!p) return; Block *b = (Block *)p - 1, **at = &freeList; while (*at && *at < b) at = &(*at)->next;
	b->next = *at; *at = b; if (b->next && (uint8_t *)b + b->size == (uint8_t *)b->next) { b->size += b->next->size; b->next = b->next->next; }
	if (at != &freeList) { Block *a = (Block *)((uint8_t *)at - offsetof(Block, next)); if ((uint8_t *)a + a->size == (uint8_t *)b) { a->size += b->size; a->next = b->next; } }
}
void *EXPORT(pl_alloc)(size_t n) {
	n = (n + sizeof(Block) + 15) & ~(size_t)15;
	for (Block **at = &freeList; *at; at = &(*at)->next) if ((*at)->size >= n) { Block *b = *at; if (b->size > n + 32) { Block *r = (Block *)((uint8_t *)b + n); r->size = b->size - n; r->next = b->next; b->size = n; *at = r; } else *at = b->next; return b + 1; }
	if (!brk_) brk_ = ((uintptr_t)&__heap_base + 15) & ~(uintptr_t)15;
	size_t want = n > 65536 ? n : 65536; uintptr_t end = brk_ + want, have = __builtin_wasm_memory_size(0) * 65536u;
	if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535) / 65536) == (size_t)-1) return 0;
	Block *b = (Block *)brk_; b->size = want; brk_ = end; pl_free(b + 1); return pl_alloc(n - sizeof(Block));
}
void pl_sound(int s) { if (!ui_quiet()) js_sound(s); }
void pl_save(const uint8_t *p, size_t n) { js_save(p, n); }
void pl_seed(char *o, int m) { uint32_t v = js_seed(); int i = 0; while (i < 10 && i < m - 1) { o[i++] = (char)('0' + v % 10); v /= 10; } o[i] = 0; }
static uint8_t fb[UI_ROW * 240];
uint8_t *EXPORT(screen)(void) { return fb; }
int EXPORT(open)(const void *g, size_t n, const uint8_t *s, size_t sn) { return ui_open(g, n, s, sn); }
int EXPORT(frame)(int ms, int held, float crank) { return ui_frame(ms, held, crank, fb); }
void EXPORT(restart)(void) { ui_restart(); }
void EXPORT(title)(void) { ui_title(); }
void EXPORT(redraw)(void) { ui_redraw(); }
void EXPORT(saveNow)(void) { ui_saveNow(); }
void EXPORT(pick)(int w) { ui_pick(w); }
int EXPORT(menu)(int i) { return ui_menu(i); }
static int boardHash(void) { uint32_t h = 0x811c9dc5u; for (int i = 0; i < G.n; i++) for (uint32_t w = 0; w < G.so; w++) { h = (h ^ ps_obj(i, (int)w)) * 0x01000193u; h ^= h >> 15; } return (int)h; }
int EXPORT(info)(int k) { return k == 0 ? G.curLevel : k == 1 ? G.undoCount : k == 2 ? G.titleScreen : k == 3 ? G.w << 16 | G.hgt : k == 4 ? G.textMode | G.titleScreen << 1 | G.winning << 2 | G.againing << 3 : k == 5 ? ui_rows[0] << 16 | ui_rows[1] : k == 6 ? ui_cell[0] << 16 | ui_cell[1] : k == 7 ? boardHash() : k == 8 ? ui_cursor() : (int)G.meta[(k - 100) % M_COUNT]; }
void EXPORT(jump)(int l) { ui_jump(l); }
