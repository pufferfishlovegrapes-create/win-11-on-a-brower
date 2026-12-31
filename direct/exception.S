mov x0,#0x800
msr vbar_el1,x0
mrs x1,CurrentEL
svc #0x42
mrs x2,esr_el1
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
.org 0xa00
mrs x3,elr_el1
eret
