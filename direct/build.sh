#!/bin/sh
set -eu
cd "$(dirname "$0")"
for name in boot exception loop scan; do
    src="$name.S"
    if [ "$name" = boot ]; then src=../boot.S; fi
    aarch64-linux-gnu-as "$src" -o "$name.o"
    aarch64-linux-gnu-objcopy -O binary -j .text "$name.o" "$name.bin"
done
