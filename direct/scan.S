// Scan 4 KiB 64 times. Keep the last byte and the final address.
mov w5, #64
outer:
adr x1, data
mov w0, #4096
inner:
ldrb w2, [x1], #1
sub w0, w0, #1
cbnz w0, inner
sub w5, w5, #1
cbnz w5, outer
movz w0, #8
movk w0, #0x8400, lsl #16
hvc #0
data:
.fill 4095,1,0x55
.byte 0xab
