# Windows 11 ARM64 on Unkernel

**Chromium reached the Windows install/repair screen from a local Setup checkpoint.** A pointer click advanced from language to keyboard selection. Enter then opened the install/repair choices. This is a slow, disposable Setup preview. Installation, desktop startup, TPM, Windows networking and cold boot from the ISO alone remain unverified in the browser.

[Language](browser-setup.svg) · [Keyboard](browser-keyboard.svg) · [Install or repair](browser-setup-option.svg)

![Chromium running Windows Setup inside Unkernel after the keyboard test](browser-setup-option.svg)

## Reproduce the Setup preview

The preparation step runs headless QEMU locally on Linux. It boots the original ARM64 ISO, waits for the language page, saves the paused machine and exits. Chromium then runs an independent QEMU process inside Unkernel's Debian guest. No remote display connection is needed. Preparation is optional for the original ISO boot experiment below.

1. Use a trusted [Microsoft Windows 11 ARM64 ISO](https://www.microsoft.com/software-download/windows11arm64). The tested image was English, build 26300.9457. Keep the ISO for the browser step.
2. On Debian 13 with Python 3, install the local QEMU packages. The QEMU version must match the launcher, including the patch version. The test used Debian 10.0.13 QEMU packages. Use matching firmware. Allow at least 4 GiB for VM memory plus host overhead, and several GiB of free disk for the checkpoint.
3. Run these commands from the project directory, replacing the example ISO path.

```sh
sudo apt-get install qemu-system-arm qemu-efi-aarch64 seabios
python3 prepare-setup.py /path/to/Windows11_ARM64.iso -o setup.wsetup
```

4. Start the launcher using the instructions below. In Chromium, select the original ISO and expand **Resume a local Windows Setup checkpoint**. Choose your own `setup.wsetup` and press **Resume Setup preview**. Keep the tab in the foreground. The checkpoint supplies the clock setting.
5. At the language page, click **Next** once. On the keyboard page, press **Enter** once. Allow several minutes per action. Stop at the install/repair choices. The preview uses a blank temporary 80 GiB SATA disk and loses changes on close. The ordinary NVMe disk is never mounted in this mode.

**Only restore a checkpoint you created yourself.** It contains guest memory and can run guest code. Keep it private. The launcher compares ISO size and samples from the first and last MiB to catch mistakes. That check cannot authenticate a checkpoint. Use HTTPS or localhost. If the helper times out, check the screen layout, language, firmware and QEMU version. Detection expects the tested 800 × 600 layout. The helper refuses to save after a system disk write. NVMe is excluded because the tested QEMU controller blocks migration.

### What was measured

The 8 ns virtual clock (`-icount shift=3,align=off,sleep=off`) is the preview helper default. The standard clock restored the picture but did not demonstrate a successful input transition in the shorter test. Changing clock mode between save and restore failed, so the helper records the mode in the file.

| Stage | Approximate elapsed time |
| --- | --- |
| Headless preparation, separate from the browser test | 23 min to language controls, plus saving |
| Browser restore to language screen | 3 min |
| Click Next to keyboard screen | 16–17 min |
| Enter to install/repair choices | 3–4 min |

These are observations from one instrumented Chromium run, not speed estimates for a particular PC. The test environment used a local range adapter for ISO and checkpoint bytes because it lacked disk space for both files. The source QEMU process had stopped before the browser resumed. Browser instrumentation logged QEMU input acknowledgments and captured guest frames. The separate file-format tests checked padding, metadata and ISO mismatch handling. The packaged CLI with a full local ISO and the two normal file pickers still needs an end-to-end test. The unchecked deletion box and zero system-disk writes were preserved.

### Shared display and latency

Restart the launcher after updating so the UEFI tools include the ARM64 reader. On a trusted Setup restore, the browser checks for an 800 × 600 XRGB8888 ramfb configuration in the last 2 MiB of the migration stream. It compares the first frame against QEMU, then reads changed rows from a Linux shared memory file. The guest helper maps the Windows RAM backing device read-only. QEMU still handles input. The browser rechecks the display every 30 seconds and switches back to screenshots on mismatch or reader failure. Other modes use QEMU screenshots.

The on-screen timer measures a key or left button press to the next changed canvas pixels from a capture started after the press. A cursor or animation can trigger it. Verify the intended UI change separately. Run `node test-ramfb.mjs` for synthetic checks.

In one headless Chromium run of Windows 11 ARM64 Setup with the 8 ns clock, 58 sampled shared capture durations before clicking Next had an 11 ms median and 46 ms maximum. These are capture times only. QEMU acknowledged the button press in 67 ms. The pointer appeared after 43 seconds. The language controls began disappearing after about 92 seconds. A Tab press preceded the click in this run. The keyboard page settled about 501 seconds after the click. After over four minutes without a visible change, Enter on that page was acknowledged in 23 ms. The first changed frame arrived 19.4 seconds after Enter and took 12 ms to capture. The install/repair page settled after about 118 seconds. No installation was authorized. Page settling times use the last observed changed frame before a prolonged idle period. These separate runs do not isolate the effect of the reader from differences in host speed or Windows state.

The 500 ms interaction goal remains unmet. This test covers Setup, not an installed Windows desktop.

## Run the launcher

Use Linux with Node 24, Python 3, curl, dpkg-deb, gcc-aarch64-linux-gnu, libc6-dev-arm64-cross and binutils-aarch64-linux-gnu. Set UNKERNEL_ROOT to a built [Unkernel checkout](https://github.com/pufferfishlovegrapes-create/web-luix-thing) containing dist/web.mjs, dist/unkernel.wasm and vendor/build/distro/debian.erofs. From this repository root run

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

Look for ARM64 UART in the browser console while booting. Firmware exceptions also appear in the page log. The TianoCore logo indicates firmware execution only. The cold boot path has yet to reach the Setup controls.

## Earlier ISO-only boot tests

If the default boot reports a synchronous exception at 0x13F639A48, reload the launcher, choose your ARM64 ISO, select **Experimental · 512 ns per instruction** under **Installer clock**, then click **Boot machine**. Focus the canvas and press Space once at the DVD prompt. This mode changes the guest clock for the entire session (`-icount shift=9,align=off,sleep=off`) and holds the first Space for 500 guest milliseconds. It may affect timer-sensitive software. Its reliability is unknown.

One instrumented headless Chromium run used those settings with HTTP range reads of Microsoft ARM64 installation media and periodic QEMU CPU samples. Times include booting Unkernel and vary with hardware and media access.

| Elapsed | Observation |
| --- | --- |
| 3 min 7 s | Sent Space at the DVD prompt |
| 11 min 54 s | Guest ISO read counter reached 609.84 MiB |
| About 30 min | CPU execution sampled in the fffff800 address range |
| About 43 min 35 s | Browser canvas updates resumed with a loading spinner |
| 62 min | Test time limit reached with spinner still moving |

The test ended before a language selector, Setup window or desktop appeared. The spinner alone cannot establish whether installation will finish. The clock options were tested separately by checking the generated QEMU arguments.

![Last browser frame showing the firmware logo and loading spinner](installer-boot.svg)

## Display and extended boot test

Click **Full screen** after QEMU starts. Press Escape to leave fullscreen. The canvas scales to fit the screen while preserving guest coordinates and aspect ratio. This does not change the guest display resolution. The capture counter counts complete QEMU framebuffer reads. The visible change counter counts frames with changed pixels. Capture pauses on hidden tabs.

A separate Chromium firmware test verified that the 800 × 600 image occupied 960 × 720 in a 1280 × 720 viewport and 600 × 450 in a 600 × 900 viewport. Keyboard focus stayed on the canvas.

An extended instrumented Windows ISO run using experimental timing reached 10,475 seconds of elapsed time with 50,499 changed canvas frames at the last sample. Both virtual CPUs were sampled executing in the Windows kernel address range. The displayed image remained the firmware logo with a moving spinner. At approximately 27 and 171 minutes, QMP reported identical disk totals of 5,632 bytes read and 512 bytes written on the system disk and 642,406,400 bytes read on the CD. Windows PE can work from RAM, so these counters alone cannot identify a stall. This was a cold boot test. The separate checkpoint test above reached Setup.

## Windows PE comparison and diagnostics

![Direct QEMU control test outside Unkernel, showing Windows 11 Setup language selection](direct-qemu-setup.svg)

The direct control ran Debian QEMU 10.0.13 on the host, outside Chromium. It used the same ARM64 UEFI, two emulated CPUs, 4 GiB RAM, RAM framebuffer, NVMe and USB installer layout, with anonymous QEMU RAM, restricted networking and the unmodified Microsoft ARM64 26300.9457 ISO served by a local read-only range adapter. With standard timing the Setup window was visible by 311 seconds and the language controls by 391 seconds. Five Tab events caused no visible focus change. No installation was performed. Those timings do not predict browser performance.

In Chromium the standard clock reproduced the ARM64 firmware exception. A temporary verbose boot configuration produced no visible driver list. The failing driver, if any, remains unknown. Increasing Debian to 3 GiB under an 8 GiB host limit triggered an out-of-memory kill. The launcher retains 1.5 GiB for Debian and keeps 4 GiB of temporary QEMU RAM on a separate sparse device. Whole aligned zero pages can now be released. The persistent NVMe disk is unchanged.

To reproduce the latest browser experiment, choose **Experimental · 64 ns per instruction** in **Installer clock** before booting. This uses QEMU instruction counting with shift 6 and less frequent polling of idle frames. Press Space once at the DVD prompt. The instrumented Chromium run used a local range adapter in place of the file picker. At 5,088 seconds it still showed the spinner, with 817.6 MiB of RAM backing pages and 3,456.8 MiB of cumulative zero writes. The host session disconnected. These counters measure retained page payload and cumulative traffic respectively, not total browser memory or guaranteed savings.

Open **Boot diagnostics** to sample every 30 seconds. **Save local trace** downloads up to 720 samples in JSON. Close the panel to pause sampling. The trace records CPU program counters, disk bytes, Debian memory availability, Linux major faults and RAM backing activity. Repeated addresses or an idle ISO alone cannot identify a stuck driver. The trace contains no guest memory dump.
