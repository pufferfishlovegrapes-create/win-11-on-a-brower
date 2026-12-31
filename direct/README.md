# Direct AArch64 CPU experiment

This directory is independent of the launcher. There is no Windows boot support here yet.
In the Unkernel checkout b027f6e, src/a64/branch.zig rejects HVC and ERET and
include/kw_emu.h describes a user-mode CPU. Running an OS requires privileged execution
and a system memory model. The existing Linux page mappings cannot stand in for Windows page tables.

## Run

From the repository root with binutils-aarch64-linux-gnu and Node installed, run

```sh
sh direct/build.sh
node direct/test.mjs
node direct/system-test.mjs
```

For the paired test start the normal python3 serve.py launcher and in a second terminal run
`python3 direct/browser.py` after installing Python Playwright. Set CHROME to a Chromium
executable and PORT to the launcher port if different from /usr/bin/chromium and 8080.
The runner intercepts fixture requests in its own tab. The launcher does not serve the
experiment. No Windows ISO, checkpoint or persistent disk is used.

## Scope

cpu.mjs decodes little-endian A64 words from a trusted immutable image at address zero.
It generates and caches WebAssembly blocks for move-wide, immediate arithmetic, ADR,
direct branches and compare-and-branch subsets. Self-looping conditional blocks return
to JavaScript after at most 16,384 iterations. Bounds-checked post-indexed ROM byte loads run in Wasm. JS handles UART
store, PSCI shutdown and limited system operations. Tests cover the existing boot.S
UART message, a same-level EL1h SVC with ESR and ELR readback and ERET, invalid operations
and a dispatch limit. The UART text mentioning TCG is a literal from boot.S.

The exception test assumes EL1h throughout. It does not save or restore complete PSTATE.
This prototype lacks interrupts, timers, most
instructions, firmware and virtual hardware. Unsupported encodings can fail or have
incomplete semantics. Only use the supplied tests. A QEMU migration stream cannot
be loaded by this CPU.

## Comparison

Four fresh headless Chromium 156 sessions ran the same loop.bin. Each checked
16,777,216 iterations of ADD, SUB and CBNZ by validating the sum 50,331,648.
The direct column is the median of seven timed calls after one warm-up. The nested
column measures one interval between separate serial marker deliveries from QEMU
with the 8 ns clock, two virtual CPUs and one Unkernel CPU. Both exclude machine startup.

| Session | Direct warm ms | Nested UART ms |
| --- | ---: | ---: |
| 1 | 20.85 | 177.69 |
| 2 | 21.64 | 290.79 |
| 3 | 22.80 | 201.28 |
| 4 | 20.94 | 169.34 |

The median times differ by about 8.9× on this register loop. The nested interval
includes serial delivery scheduling and cold translation. The direct loop benefits
from Wasm optimization and omits system emulation costs. This ratio cannot predict
Windows performance or input latency.

## Register and ROM optimization

Each translated block loads only guest registers read before their first write.
Modified registers stay in Wasm locals across loop iterations and are committed
on exit, including fuel exhaustion. LDRB with post-increment by one checks the
64-bit address before narrowing and loading from a copy of the ROM after the
register area. This fast path is ROM-only when translation is disabled. An invalid address there traps and ends the run. The scalar data path below supports a limited recoverable abort.

For a direct-to-direct comparison run these from the repository root with Python
Playwright, Chromium and Git history including f0444aa available.

```sh
sh direct/build.sh
python3 direct/bench.py
```

The two columns for each test are the old and new median time in milliseconds.
The harness alternates order within a tab, skips five warm-ups per version, then
measures 15 calls per version. It runs the correctness tests first. No server
or Windows media is needed.

| Chromium session | Arithmetic before | Arithmetic after | Scan before | Scan after |
| --- | ---: | ---: | ---: | ---: |
| 1 | 18.0 | 11.4 | 31.9 | 0.2 |
| 2 | 16.6 | 9.0 | 27.5 | 0.1 |
| 3 | 17.5 | 9.4 | 27.7 | 0.2 |
| 4 | 16.2 | 10.5 | 29.3 | 0.1 |
| 5 | 16.1 | 10.5 | 27.6 | 0.2 |

The median arithmetic time across sessions fell from 16.6 to 10.5 ms. The
scan reads the same 4 KiB 64 times and checks the last byte and final pointer.
Only the last byte is live, so the engine may eliminate intermediate loads.
The new times are near timer resolution. Treat this as a dispatch test, not
memory bandwidth or a prediction of Windows responsiveness. The measurements
used a local byte-identical baseline copy because the test workspace lacked
Git history.

## RAM, translation and storage probes

Use a built Unkernel checkout for the storage test. The Python runner requires
Playwright and Chromium. The optional reference test requires a native
qemu-system-aarch64 and a filesystem supporting sparse files. Run after build.sh.

```sh
UNKERNEL_ROOT=../web-luix-thing python3 direct/storage.py
python3 direct/reference.py
```

- RAM defaults to 4 GiB starting at physical address 0x40000000. Untouched
  pages read as zeros. Writes allocate 4 KiB pages on demand. No swap or memory
  pressure management is provided. RAM belongs to the Ram instance, persists
  through CPU resets and disappears when the instance is discarded.
- Aligned unsigned-offset scalar loads and stores support 1, 2, 4 and 8 bytes.
  This EL1h subset supports TTBR0, TCR 0x800019, SCTLR.M, L1/L2 blocks, L3 pages,
  access flags, read-only mappings and limited execute permissions. Page
  tables live in guest RAM. No TLB, TTBR1, general instruction
  aborts or complete protection model. The instruction PC remains 32 bits.
- execute.S writes a function to RAM, calls it via BR and RET, then replaces
  its first instruction and calls the same address again. Each compiled block
  covers one page at most. Changes to the mapped physical address or page
  generation force recompilation, including writes from disk DMA. The model
  assumes coherent caches. DC CVAU and IC IVAU need no extra synchronization
  in this single-CPU experiment.
- paging.S maps a missing page inside a synchronous handler and retries the
  original load. Tests check ESR 0x96000007, FAR 0x80000020 and ELR 0x6c,
  then read back 98 after a write through the alias. The UART record includes
  only the low bytes of the three registers and the resulting data byte.
- The experimental device at 0x0a000000 uses modern virtio-mmio, queue zero,
  a split ring up to 128 entries and sector-aligned IN/OUT requests up to 1 MiB.
  It requires a separate 16-byte header descriptor and status byte. Host I/O
  pauses CPU execution until completion. Writes flush before reporting success.
  Use await on the run function when a device is attached. Interrupt delivery,
  boot enumeration, other request types and complete feature negotiation remain
  unimplemented. This does not provide a Windows boot driver.
- storage.py creates an isolated browser context. The ARM64 write probe replaces
  sector 17 on a sparse 80 GiB scratch disk named win11-direct-probe-v1. The
  read probe uses fresh RAM and reopens the disk after a page reload. It checks
  0xcafebeef at byte 508. Closing this disposable context removes its data.
  Browser quota limits actual persistent capacity. The existing launcher disk
  and Windows installation media are never attached to these tests.

Native QEMU 10.0.13 and the direct engine produced the same UART records,
07206c62 for paging, 4142 (AB) for RAM execution and 010001efbefeca for both disk operations. The native
reference used a temporary raw file. Node tests include >4 GiB physical
addresses, permission faults, cyclic descriptors, failed flushes and reset.
Next steps include interrupt delivery, timers and additional firmware instructions
before attempting UEFI. Windows Setup still uses the nested launcher.
