// Run with node test-ramfb.mjs. Synthetic guest state, no Windows media.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source = readFileSync(new URL("./desktop.mjs", import.meta.url), "utf8");
const {setupOffset, setupReader} = Function(
    source.slice(source.indexOf("async function setupOffset"), source.indexOf("async function displayMachine")) +
    "return {setupOffset,setupReader};"
)();

function config(address, stride = 3200) {
    const bytes = new DataView(new ArrayBuffer(28));
    bytes.setBigUint64(0, address);
    [0x34325258, 0, 800, 600, stride].forEach((n,i) => bytes.setUint32(8 + i*4, n));
    return bytes;
}
const disk = new Blob([Uint8Array.of(0), config(0x13f0f0000n)]);
assert.equal(await setupOffset(disk), 0xff0f0000);
for (const bad of [
    config(0n), config(0x40000001n), config(0x13ffff000n),
    config(0x40000000n, 4096), disk.slice(0, 25),
    new Blob([disk, config(0x40000000n)])
]) assert.equal(await setupOffset(new Blob([bad])), undefined);

let closed = 0;
const data = new Uint8Array(1920000);
const image = {data: new Uint8ClampedArray(data.length).fill(255)};
data.fill(255);
const vm = {
    shm: {create: async () => ({
        read: async (offset, length) => data.slice(offset,offset + length),
        close: async () => { closed++; }
    })},
    spawn: async () => ({
        stdin: new WritableStream(),
        stdout: new ReadableStream({start(c) {
            c.enqueue(Uint8Array.of(0,0,88,2));
            c.enqueue(Uint8Array.of(1));
            c.enqueue(Uint8Array.of(0,2,0));
            c.enqueue(Uint8Array.of(88,2,88,2));
            c.close();
        }})
    })
};
const reader = await setupReader(vm, disk, image);
data.set([4,5,6,0], 3200);
assert.equal(await reader.capture(), true);
assert.deepEqual([...image.data.slice(3200,3204)], [6,5,4,255]);
assert.equal(await reader.capture(), false);
await assert.rejects(reader.capture(), /stopped/);
await reader.close();
image.data[0] = 0;
await assert.rejects(setupReader(vm, disk, image), /differ/);
assert.equal(closed, 2);
console.log("Framebuffer checks passed");
