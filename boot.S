// QEMU virt PL011 UART, followed by PSCI SYSTEM_OFF via HVC.
.global _start
_start:
    mov x0, #0x09000000
    adr x1, message
next:
    ldrb w2, [x1], #1
    cbz w2, poweroff
    str w2, [x0]
    b next
poweroff:
    movz w0, #8
    movk w0, #0x8400, lsl #16
    hvc #0
    b .
message:
    .asciz "ARM64 TCG BOOT OK\n"
