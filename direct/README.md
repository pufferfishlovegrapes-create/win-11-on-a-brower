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
to JavaScript after at most 16,384 iterations. JS handles the specific ROM load, UART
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
