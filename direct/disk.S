// Polling virtio-mmio, queue 0, three descriptors, sector 17.
mov x1,#0xa000000
ldr w15,[x1]
ldr w16,[x1,#0x100]
mov w2,#1
str w2,[x1,#0x70]
mov w3,#3
str w3,[x1,#0x70]
str w2,[x1,#0x14]
ldr w4,[x1,#0x10]
str w2,[x1,#0x24]
str w4,[x1,#0x20]
mov w3,#11
str w3,[x1,#0x70]
mov w3,#8
str w3,[x1,#0x38]
mov x5,#0x40000000
add x6,x5,#4096
add x7,x6,#4096
add x8,x7,#4096
add x9,x8,#4096
add x10,x9,#4096
str w5,[x1,#0x80]
str w6,[x1,#0x90]
str w7,[x1,#0xa0]
str w2,[x1,#0x44]
mov w3,#15
str w3,[x1,#0x70]
str x8,[x5]
mov w3,#16
str w3,[x5,#8]
mov w3,#1
movk w3,#1,lsl #16
str w3,[x5,#12]
str x9,[x5,#16]
mov w3,#512
str w3,[x5,#24]
.ifdef OUT
mov w3,#1
movk w3,#2,lsl #16
str w2,[x8]
mov w4,#0xbeef
movk w4,#0xcafe,lsl #16
str w4,[x9,#508]
.else
mov w3,#3
movk w3,#2,lsl #16
.endif
str w3,[x5,#28]
str x10,[x5,#32]
str w2,[x5,#40]
mov w3,#2
str w3,[x5,#44]
mov w3,#17
str w3,[x8,#8]
mov w3,#255
strb w3,[x10]
strh w2,[x6]
strh w2,[x6,#2]
dsb sy
str wzr,[x1,#0x50]
wait_used:
ldrh w11,[x7,#2]
cbz w11,wait_used
dsb sy
ldrb w12,[x10]
ldr w13,[x9,#508]
ldr w14,[x7,#8]
mov x17,#0x9000000
str w11,[x17]
str w12,[x17]
str w14,[x17]
str w13,[x17]
ldrb w18,[x9,#509]
str w18,[x17]
ldrb w18,[x9,#510]
str w18,[x17]
ldrb w18,[x9,#511]
str w18,[x17]
movz w0,#8
movk w0,#0x8400,lsl #16
hvc #0
