// Install a two-instruction function in RAM. Replace it in place and call again.
mov x1,#0x40000000
adr x2,first
ldr x3,[x2]
str x3,[x1]
dc cvau,x1
dsb sy
ic ivau,x1
dsb sy
isb
adr x30,returned
br x1
returned:
mov w4,#0x9000000
str w5,[x4]
adr x2,second
ldr w3,[x2]
str w3,[x1]
dc cvau,x1
dsb sy
ic ivau,x1
dsb sy
isb
adr x30,again
br x1
again:
str w5,[x4]
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
.balign 8
first:
mov w5,#65
ret
second:
mov w5,#66
