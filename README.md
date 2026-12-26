# Windows 11 ARM64 on Unkernel

The nested ARM64 machine reaches the EDK II shell in Chromium. Windows Setup is unverified. The display reads raw QEMU frames through Unkernel shared memory. Capture targets 20 ms between requests during changes and backs off on static screens. Achieved rates depend on emulation speed. Keyboard support covers letters, digits, arrows, Tab, Escape, Space, Backspace and Enter. USB tablet input is wired up. Windows pointer behavior is unverified and TPM is pending.

![Chromium canvas showing UEFI and NVMe](uefi.svg)

## Run the experiment

Use Linux with Node 24, Python 3, curl, dpkg-deb, gcc-aarch64-linux-gnu and binutils-aarch64-linux-gnu. Set UNKERNEL_ROOT to a built [Unkernel checkout](https://github.com/pufferfishlovegrapes-create/web-luix-thing) containing dist/web.mjs, dist/unkernel.wasm and vendor/build/distro/debian.erofs. From this repository root run

```sh
UNKERNEL_ROOT=../web-luix-thing python3 serve.py
```

Open http://127.0.0.1:8080 in Chromium. Leave the picker empty for the shell, or choose a [Windows 11 ARM64 ISO](https://www.microsoft.com/software-download/windows11arm64) before Boot machine. The ISO stays local and read-only. Click the canvas and press Space if firmware requests a boot key.

The 80 GiB NVMe disk uses Unkernel’s IndexedDB storage and grows as blocks are written. Use the same origin and browser profile to reopen it. Shut down before closing the tab. Clearing site data deletes the disk. Browser quota and memory limits can interrupt installation. The 4 GiB RAM backing and firmware variables are temporary.
