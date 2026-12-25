#!/bin/sh
# Builds build/pdx-runtime/pdex.bin, the program every converted game shares.
#   PLAYDATE_SDK_PATH=/path/to/PlaydateSDK sh build-playdate.sh
# After this, converter/package.js makes a .pdx without the SDK or a compiler.
set -e; cd "$(dirname "$0")"; SDK=${PLAYDATE_SDK_PATH:?set PLAYDATE_SDK_PATH}; B=build/pdx-runtime; rm -rf $B; mkdir -p $B/Source
F="-mthumb -mcpu=cortex-m7 -mfloat-abi=hard -mfpu=fpv5-sp-d16 -D__FPU_USED=1 -DTARGET_PLAYDATE=1 -DTARGET_EXTENSION=1 -I $SDK/C_API -std=gnu11 -O2 -falign-functions=16 -fomit-frame-pointer -Wall -Wdouble-promotion -mword-relocations -fno-common -ffunction-sections -fdata-sections -Wstack-usage=8192"
arm-none-eabi-gcc $F -Wno-unused-parameter -nostartfiles -T $SDK/C_API/buildsupport/link_map.ld -Wl,--gc-sections,--no-warn-mismatch,--emit-relocs -o $B/Source/pdex.elf runtime/main_playdate.c runtime/ui.c runtime/engine.c $SDK/C_API/buildsupport/setup.c
printf 'name=x\nauthor=x\nbundleID=com.example.game\nversion=1\nbuildNumber=1\n' > $B/Source/pdxinfo
# the Linux Simulator's own copy, for trying a game there
cc -shared -fPIC -O2 -std=gnu11 -DTARGET_SIMULATOR=1 -DTARGET_EXTENSION=1 -I $SDK/C_API -o $B/Source/pdex.so runtime/main_playdate.c runtime/ui.c runtime/engine.c $SDK/C_API/buildsupport/setup.c
$SDK/bin/pdc -sdkpath $SDK $B/Source $B/out.pdx; cp $B/out.pdx/pdex.bin $B/out.pdx/pdex.so $B/; ls -l $B $B/out.pdx; cat $B/out.pdx/pdxinfo
