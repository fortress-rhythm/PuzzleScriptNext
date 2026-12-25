#!/bin/sh
# Instructions per frame: sh tests/cost.sh game.psd level [level...]
set -e; cd "$(dirname "$0")/.."; mkdir -p build; g=$1; shift
arm-none-eabi-gcc -mcpu=cortex-m7 -mthumb -mfloat-abi=hard -mfpu=fpv5-sp-d16 -O2 -std=gnu11 -Wno-misleading-indentation -nostartfiles -static -Wl,-z,max-page-size=65536 -Wl,-Ttext=0x10000 -o build/cost tests/cost.c runtime/ui.c runtime/engine.c -lc -lgcc 2>/dev/null
at=$(arm-none-eabi-nm build/cost | awk '$3=="twin"{print $1}')
count() { qemu-arm -cpu max -one-insn-per-tb -d exec,nochain -dfilter 0x$at+0xfffff -D /dev/stdout build/cost "$g" "$l" $1 | wc -l; }
for l in "$@"; do echo "$(basename "$g") level $l: board, cell, text $(qemu-arm -cpu max build/cost "$g" "$l" 9) | full redraw $(count 1) | nothing changed $(count 3) | left, right, up, down with the engine $(count '2 0') $(count '2 1') $(count '2 2') $(count '2 3')"; done
