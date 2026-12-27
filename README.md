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

## ARM64 installer timing test

If the default boot reports a synchronous exception at 0x13F639A48, reload the launcher, choose your ARM64 ISO, check **Experimental installer timing**, then click **Boot machine**. Focus the canvas and press Space once at the DVD prompt. This mode changes the guest clock for the entire session (`-icount shift=9,align=off,sleep=off`) and holds the first Space for 500 guest milliseconds. It may affect timer-sensitive software. Its reliability is unknown.

One instrumented headless Chromium run used those settings with HTTP range reads of Microsoft ARM64 installation media and periodic QEMU CPU samples. Times include booting Unkernel and vary with hardware and media access.

| Elapsed | Observation |
| --- | --- |
| 3 min 7 s | Sent Space at the DVD prompt |
| 11 min 54 s | Guest ISO read counter reached 609.84 MiB |
| About 30 min | CPU execution sampled in the fffff800 address range |
| About 43 min 35 s | Browser canvas updates resumed with a loading spinner |
| 62 min | Test time limit reached with spinner still moving |

The test ended before a language selector, Setup window or desktop appeared. The spinner alone cannot establish whether installation will finish. The checkbox was tested separately by checking the generated QEMU arguments.

![Last browser frame showing the firmware logo and loading spinner](installer-boot.svg)

## Display and extended boot test

Click **Full screen** after QEMU starts. Press Escape to leave fullscreen. The canvas scales to fit the screen while preserving guest coordinates and aspect ratio. This does not change the guest display resolution. The capture counter counts complete QEMU framebuffer reads. The visible change counter counts frames with changed pixels. Capture pauses on hidden tabs.

A separate Chromium firmware test verified that the 800 × 600 image occupied 960 × 720 in a 1280 × 720 viewport and 600 × 450 in a 600 × 900 viewport. Keyboard focus stayed on the canvas.

An extended instrumented Windows ISO run using experimental timing reached 10,475 seconds of elapsed time with 50,499 changed canvas frames at the last sample. Both virtual CPUs were sampled executing in the Windows kernel address range. The displayed image remained the firmware logo with a moving spinner. At approximately 27 and 171 minutes, QMP reported identical disk totals of 5,632 bytes read and 512 bytes written on the system disk and 642,406,400 bytes read on the CD. Windows PE can work from RAM, so these counters alone cannot identify a stall. Graphical Setup, desktop and Windows input remain unverified. A useful next test is a Windows PE boot trace that identifies the last completed driver initialization.
