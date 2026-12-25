#!/bin/sh
# Builds build/runtime.wasm (web/live.c includes runtime/ui.c)
set -e; cd "$(dirname "$0")/.."; mkdir -p build
clang --target=wasm32 -O2 -std=gnu11 -Wall -Wextra -nostdlib -ffreestanding -isystem web/libc -mbulk-memory -fno-builtin-memset -fno-builtin-memcpy -Wl,--no-entry -Wl,-z,stack-size=65536 -o build/runtime.wasm runtime/main_web.c web/live.c runtime/engine.c
ls -l build/runtime.wasm
