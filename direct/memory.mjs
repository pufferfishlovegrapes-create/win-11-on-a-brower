// Physical RAM starts at 1 GiB on the virt board. Allocate only dirty pages.
export const BASE = 0x40000000;
export class Ram {
    pages = new Map();
    versions = new Map();
    generation(addr) { return this.versions.get(Math.floor(addr/4096)) || 0; }
    constructor(size = 4 * 1024 ** 3) {
        if (!Number.isSafeInteger(size) || size <= 0 || size % 4096 || size > 2**36) throw RangeError("RAM size");
        this.end = BASE + size;
    }
    check(addr,n) {
        if (!Number.isSafeInteger(addr) || !Number.isSafeInteger(n) ||
            n < 0 || addr < BASE || addr+n > this.end) throw RangeError("Outside guest RAM");
    }
    transfer(addr,bytes,write=false) {
        this.check(addr,bytes.length);
        for (let pos=0; pos<bytes.length;) {
            const at = addr+pos, page = Math.floor(at/4096), off = at%4096;
            const chunk = bytes.subarray(pos,pos+4096-off);
            let data = this.pages.get(page);
            if (write) {
                if (!data) this.pages.set(page,data=new Uint8Array(4096));
                data.set(chunk,off);
                this.versions.set(page,this.generation(at)+1);
            } else if (data) chunk.set(data.subarray(off,off+chunk.length));
            else chunk.fill(0);
            pos += chunk.length;
        }
        return bytes;
    }
    load(addr,n) {
        const view = new DataView(this.transfer(addr,new Uint8Array(n)).buffer);
        return n===8 ? view.getBigUint64(0,true) : BigInt(view['getUint'+n*8](0,true));
    }
    store(addr,n,value) {
        const view = new DataView(new ArrayBuffer(n));
        if (n===8) view.setBigUint64(0,value,true);
        else view['setUint'+n*8](0,Number(BigInt.asUintN(n*8,value)),true);
        this.transfer(addr,new Uint8Array(view.buffer),true);
    }
}

export class Abort extends Error {
    constructor(address,write,status) {
        super("Data abort at 0x"+address.toString(16));
        this.address = address;
        this.syndrome = 0x96000000 + (write ? 64 : 0) + status;
    }
}

// Fixed TTBR0_EL1 regime, 39-bit virtual addresses, 4 KiB granule.
// Walk every time so a handler's descriptor writes take effect on retry.
export class Mmu {
    constructor(ram) { this.ram=ram; this.reset(); }
    reset() { this.enabled=false; this.root=0n; this.tcr=0n; }
    resolve(va,write=false,execute=false) {
        if (!this.enabled) return Number(va);
        const fail = code => { throw new Abort(va,write,code); };
        if (va<0n || va>=1n<<39n) fail(1);
        let table = this.root & 0xfffffffff000n;
        let ro=false, pxn=false;
        for (let level=1; level<=3; level++) {
            const shift = BigInt(39-level*9);
            const slot = Number(table + ((va>>shift)&511n)*8n);
            let desc;
            try { desc=this.ram.load(slot,8); }
            catch { fail(0x14+level); }
            if (!(desc&1n) || (level===3 && !(desc&2n))) fail(4+level);
            const base = desc & 0xfffffffff000n;
            if (level<3 && (desc&2n)) {
                table=base;
                ro ||= !!(desc&(1n<<62n));
                pxn ||= !!(desc&(1n<<59n));
                continue;
            }
            const mask = (1n<<shift)-1n;
            if (base&mask) fail(level);
            if (!(desc&1024n)) fail(8+level);
            if ((write && (ro || (desc&128n))) || (execute && (pxn || (desc&(1n<<53n))))) fail(12+level);
            return Number(base | (va&mask));
        }
    }
}
