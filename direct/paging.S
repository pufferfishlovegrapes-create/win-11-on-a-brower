// EL1h on virt, firmware at 0, zero-filled RAM at 1 GiB.
// TTBR0 uses three levels, 4 KiB granule, 39-bit VA. Identity map
// firmware, UART and RAM. Install the final data alias on first fault.
mov x0,#0x800
msr vbar_el1,x0
mov x1,#0x40000000
mov x2,#0x401
str x2,[x1]
movk x2,#0x4000,lsl #16
str x2,[x1,#8]
mov x2,#0x1003
movk x2,#0x4000,lsl #16
str x2,[x1,#16]
add x3,x1,#4096
add x2,x2,#4096
str x2,[x3]
add x4,x3,#4096
add x5,x4,#4096
mov x6,#0x61
str x6,[x5,#32]
msr ttbr0_el1,x1
mov x0,#0x19
movk x0,#0x80,lsl #16
msr tcr_el1,x0
dsb sy
isb
mov x0,#1
msr sctlr_el1,x0
isb
mov x7,#0x80000000
retry:
ldr x8,[x7,#32]
add x8,x8,#1
str w8,[x7,#32]
ldr w9,[x5,#32]
mov x10,#0x09000000
str w11,[x10]
str w12,[x10]
str w13,[x10]
str w9,[x10]
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
.org 0xa00
mrs x11,esr_el1
mrs x12,far_el1
mrs x13,elr_el1
add x14,x5,#0x403
str x14,[x4]
dsb sy
isb
eret
