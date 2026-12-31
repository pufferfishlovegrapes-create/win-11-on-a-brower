"""Compare guest UART records on a native QEMU virt board. No Windows media."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as tmp:
    disk = Path(tmp) / "scratch.raw"
    with disk.open("wb") as f:
        f.truncate(80 * 1024**3)
    for name in ("paging", "execute", "write", "read"):
        args = ["-M","virt","-cpu","max","-accel","tcg","-m","256M","-nodefaults",
                "-display","none","-serial","stdio","-bios",str(root / (name + ".bin"))]
        if name in ("write", "read"):
            args += ["-global","virtio-mmio.force-legacy=false",
                     "-drive",f"if=none,id=d0,file={disk},format=raw",
                     "-device","virtio-blk-device,bus=virtio-mmio-bus.0,drive=d0"]
        uart = subprocess.check_output(["qemu-system-aarch64", *args], timeout=15)
        print(name, uart.hex())
        expected = "07206c62" if name == "paging" else "4142" if name == "execute" else "010001efbefeca"
        if uart.hex() != expected:
            raise RuntimeError("Unexpected guest record")
