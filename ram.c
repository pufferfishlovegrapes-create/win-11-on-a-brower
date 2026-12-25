#include <fcntl.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc != 2 || sizeof(void *) != 8) return 2;
    const size_t size = 4ULL << 30;
    int fd = open(argv[1], O_RDWR, 0600);
    if (fd < 0) { perror("open"); return 1; }
    volatile unsigned char *ram = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (ram == MAP_FAILED) { perror("mmap"); return 1; }
    for (size_t i = 0; i < 64; ++i) ram[(i + 1) * (size / 64) - 1] = i + 1;
    if (fsync(fd)) { perror("fsync"); return 1; }
    for (size_t i = 0; i < 64; ++i) {
        unsigned char byte;
        if (pread(fd, &byte, 1, (i + 1) * (size / 64) - 1) != 1 || byte != i + 1) return 1;
    }
    puts("PASS 4 GiB shared mapping, 64 disk offsets verified");
}
