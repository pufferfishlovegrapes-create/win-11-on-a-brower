// Read the fixed 800x600 XRGB Setup framebuffer from QEMU's shared RAM.
// One request per capture. Reply with the changed row range (exclusive end).
#include <stdint.h>
#include <stdlib.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <string.h>
#include <errno.h>

enum { stride = 800 * 4, rows = 600, size = stride * rows };
int main(int argc, char **argv) {
    if (argc != 2) return 1;
    char *end;
    unsigned long long offset = strtoull(argv[1], &end, 10);
    if (!*argv[1] || *end || offset % 4096 || offset > (1ULL << 32) - size) return 1;
    int ram = open("/dev/wdb", O_RDONLY);
    int shm = open("/dev/shm/setup.raw", O_RDWR);
    if (ram < 0 || shm < 0) return 2;
    const char *src = mmap(NULL, size, PROT_READ, MAP_SHARED, ram, offset);
    char *dst = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, shm, 0);
    if (src == MAP_FAILED || dst == MAP_FAILED) return 3;
    for (;;) {
        char request;
        ssize_t n = read(0, &request, 1);
        if (n < 0 && errno == EINTR) continue;
        if (n != 1) return n == 0 ? 0 : 4;
        unsigned first = 0, last = rows;
        while (first < last && !memcmp(src + first * stride, dst + first * stride, stride)) first++;
        while (last > first && !memcmp(src + (last-1) * stride, dst + (last-1) * stride, stride)) last--;
        if (last > first) memcpy(dst + first * stride, src + first * stride, (last-first) * stride);
        uint16_t reply[] = {first, last};
        if (write(1, reply, sizeof reply) != sizeof reply) return 5;
    }
}
