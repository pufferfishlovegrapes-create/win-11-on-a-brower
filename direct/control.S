// Firmware integer and branch regression. Use high register numbers so the
// register field cannot silently contribute to a branch displacement.
mov x29,#1
cbnz x29,call
b .
call:
bl compute
mov x1,#0x9000000
str w2,[x1]
str w3,[x1]
str w4,[x1]
str w5,[x1]
str w6,[x1]
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
compute:
mov w2,#0x1122
movk w2,#0x3344,lsl #16
rev w2,w2
ubfx x3,x2,#8,#8
cmp x3,#0x44
b.ne fail
cinc x4,x3,eq
tbz x29,#0,fail
mov w5,#0x41
bfi w5,w4,#4,#4
add x6,x3,w4,uxtw #1
ret
fail:
b .
