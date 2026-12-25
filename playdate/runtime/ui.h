// Screens, input, timing and drawing. Everything a platform has to provide is
// here and at the end of engine.h.
#ifndef PS_UI_H
#define PS_UI_H
#include "engine.h"
enum { UI_LEFT = 1, UI_RIGHT = 2, UI_UP = 4, UI_DOWN = 8, UI_B = 16, UI_A = 32 }; // same bits as the Playdate SDK
#define UI_ROW 52      // bytes per screen row: 400 pixels, 1 = white, highest bit first, padded to 416
int  ui_open(const void *game, size_t len, const uint8_t *save, size_t saveLen);
int  ui_frame(int ms, int held, float crank, uint8_t *screen); // returns 1 if the screen was redrawn
void ui_redraw(void);  // draw everything on the next frame
void ui_restart(void); // system menu
void ui_title(void);
void ui_saveNow(void);  // the device is about to lock or quit
int  ui_quiet(void);   // sounds asked for while a save is being put back are not played
void pl_save(const uint8_t *data, size_t len);
#endif
