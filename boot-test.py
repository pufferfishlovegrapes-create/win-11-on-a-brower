"""Run with python3 boot-test.py from the repository root on Linux."""
import concurrent.futures
import hashlib
import io
import lzma
import os
import sys
import subprocess
import tarfile

def download(path):
    return subprocess.check_output([
        "curl", "-fsSL", "--retry", "2", "https://deb.debian.org/debian/" + path
    ])

def package_index():
    data = download("dists/trixie/main/binary-arm64/Packages.xz")
    packages = {}
    for record in lzma.decompress(data).decode().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in record.splitlines()
                      if ": " in line and not line.startswith(" "))
        if "Package" in fields:
            packages[fields["Package"]] = fields
    return packages

def unpack(package):
    data = download(package["Filename"])
    if hashlib.sha256(data).hexdigest() != package["SHA256"]:
        raise ValueError(package["Filename"])
    return subprocess.check_output(["dpkg-deb", "--fsys-tarfile", "-"], input=data)

names = """
qemu-system-arm libaio1t64 libbpf1 libcapstone5 libfdt1 libfuse3-4
libglib2.0-0t64 libibverbs1 libjpeg62-turbo libnuma1 libpixman-1-0
libpmem1 libpng16-16t64 librdmacm1t64 libsasl2-2 libslirp0 liburing2
libvdeplug2t64 libnl-3-200 libnl-route-3-200 libdaxctl1 libndctl6
libelf1t64 libexecs1 libkmod2
""".split()
compiler = os.getenv("CC", "aarch64-linux-gnu-gcc")
objcopy = os.getenv("OBJCOPY", "aarch64-linux-gnu-objcopy")
subprocess.run([compiler, "-c", "boot.S", "-o", "boot.o"], check=True)
subprocess.run([objcopy, "-O", "binary", "-j", ".text", "boot.o", "boot.bin"], check=True)
uefi = "--uefi" in sys.argv
if uefi:
    names.extend(["qemu-efi-aarch64", "seabios"])
packages = package_index()
output = io.BytesIO()
with tarfile.open(fileobj=output, mode="w") as archive:
    archive.add("boot.bin")
    if uefi:
        import tempfile
        with tempfile.TemporaryDirectory() as temp:
            reader = os.path.join(temp, "ramfb-reader")
            subprocess.run([compiler, "-O3", "-static", "-s", "ramfb.c", "-o", reader], check=True)
            archive.add(reader, arcname="ramfb-reader")
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        for data in pool.map(unpack, [packages[name] for name in names]):
            with tarfile.open(fileobj=io.BytesIO(data)) as source:
                for entry in source:
                    library = ".so" in entry.name and "/lib/aarch64-linux-gnu/" in entry.name
                    if library or entry.name.endswith(("/qemu-system-aarch64", "/QEMU_EFI.fd", "/vgabios-ramfb.bin")):
                        archive.addfile(entry, source.extractfile(entry) if entry.isfile() else None)
if __name__ == "__main__":
    subprocess.run(["node", "tcg.mjs"] + (["--uefi"] if uefi else []), input=output.getvalue(), check=True)
