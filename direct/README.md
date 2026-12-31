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
This prototype lacks writable guest RAM, a page walker, interrupts, timers, most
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

Next test writable RAM and an EL1 4 KiB translation table with a deliberate page fault,
handler and retry. Compare register state and fault addresses with QEMU before extending
the firmware path. Keep the nested launcher available as a reference.

## Register and ROM optimization

Each translated block loads only guest registers read before their first write.
Modified registers stay in Wasm locals across loop iterations and are committed
on exit, including fuel exhaustion. LDRB with post-increment by one checks the
64-bit address before narrowing and loading from a copy of the ROM after the
register area. An invalid address traps and ends the run. There is no recoverable
data abort or precise register state on traps yet.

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
