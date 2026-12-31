// PL011 markers around 16,777,216 iterations. Print E only if sum matches.
mov x2, #0x09000000
mov w3, #83
str w3, [x2]
mov w0, #0x1000000
mov x1, #0
loop:
add x1, x1, #3
sub w0, w0, #1
cbnz w0, loop
add x4, x1, #0
// subtract 0x3000000 in four immediate steps
.rept 4
sub x4, x4, #0xc00, lsl #12
.endr
cbnz x4, done
mov w3, #69
str w3, [x2]
done:
movz w0, #8
movk w0, #0x8400, lsl #16
hvc #0
