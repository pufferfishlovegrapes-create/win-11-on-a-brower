"""Create a private, local Windows Setup checkpoint with Debian QEMU."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

MIB = 1024 * 1024


def sample(iso):
    with iso.open("rb") as src:
        head = src.read(MIB)
        src.seek(-MIB, 2)
        return hashlib.sha256(head + src.read(MIB)).hexdigest()


def screen(path):
    # QEMU's default ramfb mode on this firmware is 800 x 600.
    raw = path.read_bytes()
    header = b"P6\n800 600\n255\n"
    if not raw.startswith(header) or len(raw) != len(header) + 800 * 600 * 3:
        return None
    pixels = raw[len(header):]

    def area(x, y, w, h):
        for row in range(y, y + h):
            offset = (row * 800 + x) * 3
            yield from pixels[offset:offset + w * 3]

    if any(area(0, 0, 350, 22)) and not any(area(0, 100, 800, 480)):
        return "prompt"
    # Require a white panel, a blue heading, selector text and an enabled Next
    # outline. Do not send Enter or activate any installer controls.
    if (min(area(115, 400, 10, 10)) > 240
            and min(area(90, 90, 320, 45)) < 150
            and min(area(300, 163, 220, 18)) < 150
            and min(area(300, 218, 220, 18)) < 150
            and min(area(620, 523, 80, 3)) < 70):
        return "setup"
    return None


def save(stream, output, iso, version, clock="standard"):
    size = stream.stat().st_size
    with stream.open("rb") as src:
        if src.read(8) != b"QEVM\0\0\0\3":
            raise RuntimeError("Unexpected migration stream header")
    meta = dict(format="unkernel-setup-1", bytes=size, version=version, clock=clock,
                isoSize=iso.stat().st_size, isoSample=sample(iso))
    with stream.open("ab") as dst:
        dst.write(json.dumps(meta).encode().ljust(4096, b" "))
    os.chmod(stream, 0o600)
    os.link(stream, output)  # same filesystem, never replace an existing file


def prepare(iso, dest, bios, timeout, clock):
    exe = shutil.which("qemu-system-aarch64")
    if not exe or not bios.is_file():
        raise RuntimeError("Install qemu-system-arm, qemu-efi-aarch64 and seabios")
    if not iso.is_file() or iso.stat().st_size < 2 * MIB or iso.stat().st_size % 2048:
        raise ValueError("Expected a Windows 11 ARM64 ISO")
    if dest.exists():
        raise FileExistsError(dest)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        work = Path(tmp)
        (work / "media.iso").symlink_to(iso.resolve())
        with (work / "blank.raw").open("xb") as disk:
            disk.truncate(80 * 1024 ** 3)
        args = [
            exe, "-M", "virt,memory-backend=ram", "-cpu", "max", "-accel", "tcg,thread=single",
            "-object", "memory-backend-ram,id=ram,size=4G", "-smp", "2", "-m", "4G",
            "-nodefaults", "-display", "none", "-L", "/usr/share/seabios",
            "-device", "ramfb", "-qmp", "stdio", "-chardev", "ringbuf,id=uart,size=65536",
            "-serial", "chardev:uart", "-bios", str(bios.resolve()),
            "-device", "qemu-xhci", "-device", "usb-kbd", "-device", "usb-tablet",
            "-netdev", "user,id=internet,restrict=on", "-device", "e1000e,netdev=internet,romfile=",
            "-drive", "if=none,id=system,file=blank.raw,format=raw",
            "-device", "ich9-ahci,id=sata", "-device", "ide-hd,bus=sata.0,drive=system,serial=WIN11,bootindex=2",
            "-drive", "if=none,id=cd,format=raw,readonly=on,media=cdrom,file=media.iso",
            "-device", "usb-bot,id=optical", "-device", "scsi-cd,bus=optical.0,drive=cd,bootindex=1"
        ]
        if clock == "8ns":
            args += ["-icount", "shift=3,align=off,sleep=off"]
        proc = subprocess.Popen(args, cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

        def command(name, **params):
            print(json.dumps(dict(execute=name, arguments=params)), file=proc.stdin, flush=True)
            for line in proc.stdout:
                reply = json.loads(line)
                if "error" in reply:
                    raise RuntimeError(reply["error"]["desc"])
                if "return" in reply:
                    return reply["return"]
            raise RuntimeError("QEMU stopped unexpectedly")

        try:
            command("qmp_capabilities")
            q = command("query-version")["qemu"]
            version = ".".join(str(q[k]) for k in ("major", "minor", "micro"))
            if q["major"] != 10:
                raise RuntimeError("Expected Debian QEMU 10.x matching the launcher")
            print("Booting with QEMU", version, flush=True)
            deadline = time.monotonic() + timeout
            sent = False
            while time.monotonic() < deadline:
                command("screendump", filename="frame.ppm", format="ppm")
                phase = screen(work / "frame.ppm")
                if phase == "prompt" and not sent:
                    command("send-key", keys=[dict(type="qcode", data="spc")], **{"hold-time": 500})
                    sent = True
                    print("Sent Space at the DVD prompt. Waiting for Setup.", flush=True)
                if phase == "setup":
                    break
                time.sleep(1 if sent else 0.15)
            else:
                raise TimeoutError("No matching 800 × 600 Setup screen. Check ISO build and firmware.")
            command("stop")
            system = next(d for d in command("query-blockstats") if d["device"] == "system")
            if system["stats"]["wr_bytes"]:
                raise RuntimeError("System disk changed. Refusing to save an incomplete checkpoint.")
            print("Saving the paused Setup session", flush=True)
            command("migrate", uri="file:setup.stream")
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline:
                migration = command("query-migrate")
                if migration["status"] == "completed":
                    break
                if migration["status"] in ("failed", "cancelled"):
                    raise RuntimeError(migration.get("error-desc", "Checkpoint failed"))
                time.sleep(1)
            else:
                raise TimeoutError("Checkpoint save timed out")
            save(work / "setup.stream", dest, iso, version, clock)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
    print("Local checkpoint saved to", dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    parser.add_argument("-o", "--output", type=Path, default=Path("setup.wsetup"))
    parser.add_argument("--bios", type=Path, default=Path("/usr/share/qemu-efi-aarch64/QEMU_EFI.fd"))
    parser.add_argument("--timeout", type=int, default=2700, help="Setup wait in seconds")
    parser.add_argument("--clock", choices=("standard","8ns"), default="8ns", help="match guest timing (default 8ns)")
    args = parser.parse_args()
    prepare(args.iso, args.output, args.bios, args.timeout, args.clock)
