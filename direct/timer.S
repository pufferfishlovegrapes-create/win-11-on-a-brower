// GICv2 virtual timer PPI 27. Take two IRQs, EOI each and return.
mov x0,#0x800
msr vbar_el1,x0
mov x1,#0x8000000
mov x2,#0x8010000
mov w3,#1
str w3,[x1]
str w3,[x2]
mov w4,#255
str w4,[x2,#4]
mov w4,#0x8000000
str w4,[x1,#0x100]
mov x5,#0x9000000
mov w6,#2
mov w7,#0x100000
mrs x8,cntfrq_el0
mrs x9,cntvct_el0
msr daifclr,#2
arm:
msr cntv_tval_el0,x7
msr cntv_ctl_el0,x3
isb
wait:
wfi
cbnz w6,arm
mrs x10,cntvct_el0
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
.org 0xa80
ldr w11,[x2,#12]
mrs x12,cntv_ctl_el0
msr cntv_ctl_el0,xzr
isb
str w11,[x5]
str w12,[x5]
str w11,[x2,#16]
sub w6,w6,#1
eret
