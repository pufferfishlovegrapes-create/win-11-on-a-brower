#include <fcntl.h>
#include <linux/kvm.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <unistd.h>

int main(void) {
    int kvm = open("/dev/kvm", O_RDWR | O_CLOEXEC);
    if (kvm < 0) {
        perror("open /dev/kvm");
        return 1;
    }
    int version = ioctl(kvm, KVM_GET_API_VERSION, 0);
    if (version != KVM_API_VERSION) {
        fprintf(stderr, "KVM API version %d, expected %d\n", version, KVM_API_VERSION);
        return 1;
    }
    int vm = ioctl(kvm, KVM_CREATE_VM, 0);
    if (vm < 0) {
        perror("KVM_CREATE_VM");
        return 1;
    }
    int cpu = ioctl(vm, KVM_CREATE_VCPU, 0);
    if (cpu < 0) {
        perror("KVM_CREATE_VCPU");
        return 1;
    }
    puts("KVM created a VM and one vCPU");
    close(cpu);
    close(vm);
    close(kvm);
    return 0;
}
