# Windows 11 ARM64 on Unkernel

The nested ARM64 machine reaches the EDK II shell in Chromium. Windows Setup is unverified. The display reads raw QEMU frames through Unkernel shared memory. Capture targets 20 ms between requests during changes and backs off on static screens. Achieved rates depend on emulation speed. Keyboard support covers letters, digits, arrows, Tab, Escape, Space, Backspace and Enter. USB tablet input is wired up. Windows pointer behavior is unverified and TPM is pending.

![Chromium canvas showing UEFI and NVMe](uefi.svg)

## Run the experiment

Use Linux with Node 24, Python 3, curl, dpkg-deb, gcc-aarch64-linux-gnu and binutils-aarch64-linux-gnu. Set UNKERNEL_ROOT to a built [Unkernel checkout](https://github.com/pufferfishlovegrapes-create/web-luix-thing) containing dist/web.mjs, dist/unkernel.wasm and vendor/build/distro/debian.erofs. From this repository root run

```sh
export UNKERNEL_ROOT=../web-luix-thing
npm install --prefix "$UNKERNEL_ROOT/wisp-server" --workspaces=false --omit=dev --no-package-lock
python3 serve.py
```

Open http://127.0.0.1:8080 in Chromium. Leave the picker empty for the shell, or choose a [Windows 11 ARM64 ISO](https://www.microsoft.com/software-download/windows11arm64) before Boot machine. The ISO stays local and read-only. Click the canvas and press Space if firmware requests a boot key.

The 80 GiB NVMe disk uses Unkernel’s IndexedDB storage and grows as blocks are written. Use the same origin and browser profile to reopen it. Shut down before closing the tab. Clearing site data deletes the disk. Browser quota and memory limits can interrupt installation. The 4 GiB RAM backing and firmware variables are temporary.

## Networking and boot diagnostics

Keep port 8080 private. The gateway checks browser origins but has no user authentication. It serves /wisp/ over WebSocket on the launcher's port. The intended route is Windows e1000e → QEMU user networking → Debian eth0 → Unkernel Wisp → Node gateway. Windows ARM64 needs a compatible NIC driver.

Chromium testing confirmed the Wisp handshake, Debian default route and emulated PCI Ethernet controller. A Debian HTTPS probe failed with a Wisp network error. Windows internet access remains unverified.

Look for ARM64 UART in the browser console while booting. Firmware exceptions also appear in the page log. The TianoCore logo indicates firmware execution only. Windows Setup and desktop operation remain unconfirmed.
