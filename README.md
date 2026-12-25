# Windows 11 ARM64 on Unkernel

The nested ARM64 machine reaches the EDK II shell in Chromium. Windows Setup is unverified. The display polls PNG frames every 1.5 seconds plus processing time. Keyboard support covers letters, digits, arrows, Tab, Escape, Space, Backspace and Enter. Mouse input, persistent storage and TPM are pending.

![Chromium canvas showing UEFI and NVMe](uefi.svg)

## Run the experiment

Use Linux with Node 24, Python 3, curl, dpkg-deb, gcc-aarch64-linux-gnu and binutils-aarch64-linux-gnu. Set UNKERNEL_ROOT to a built [Unkernel checkout](https://github.com/pufferfishlovegrapes-create/web-luix-thing) containing dist/web.mjs, dist/unkernel.wasm and vendor/build/distro/debian.erofs. From this repository root run

```sh
UNKERNEL_ROOT=../web-luix-thing python3 serve.py
```

Open http://127.0.0.1:8080 in Chromium. Leave the picker empty for the shell, or choose a [Windows 11 ARM64 ISO](https://www.microsoft.com/software-download/windows11arm64) before Boot machine. The ISO stays local and read-only. Click the canvas and press Space if firmware requests a boot key.

Both the 4 GiB RAM backing and 80 GiB NVMe disk use temporary browser memory allocated on demand. A full installation may exhaust browser memory. Reloading discards all writes.
