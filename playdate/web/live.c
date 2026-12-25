// The page edits sprites and words inside the open game, so that nobody loses
// their place while drawing. This is ui.c plus the two doors that needs; the
// device has no use for them.
#include "../runtime/ui.c"
#define EXPORT(n) __attribute__((export_name(#n))) n
const uint32_t *EXPORT(gameData)(void) { return G.d; }
void EXPORT(edited)(void) { freeSprites(); ui_redraw(); } // sprites are kept at the size last drawn: make them again
