// Minimal modern virtio-mmio block device. One split queue, synchronous
// guest notification with async host I/O, write-through, polling only.
export async function openScratch(openDataDisk) {
    const disk=await openDataDisk({
        name:"win11-direct-probe-v1",
        template:{size:80*1024**3,blockSize:4096,indices:[]}
    });
    if (!disk.persistent) throw Error("Persistent scratch disk unavailable");
    return disk;
}

export class Block {
    constructor(ram,disk) {
        this.ram=ram;
        this.disk=disk;
        this.reset();
    }
    reset() {
        this.reg=new Uint32Array(64);
        this.last=0;
        this.version=false;
    }
    read(off) {
        const sectors=this.disk.size/512;
        switch(off) {
            case 0: return 0x74726976;
            case 4: return 2;
            case 8: return 2;
            case 12: return 0x554d4551;
            case 0x10: return this.reg[0x14/4]===1 ? 1 : this.reg[0x14/4]===0 && this.disk.readOnly ? 32 : 0;
            case 0x34: return this.reg[0x30/4]===0 ? 128 : 0;
            case 0x100: return sectors>>>0;
            case 0x104: return Math.floor(sectors/2**32);
            default: return this.reg[off/4] || 0;
        }
    }
    write(off,v) {
        if (off===0x70 && !v) return this.reset();
        if (off===0x20 && this.reg[0x24/4]===1) this.version=v===1;
        if (off===0x70 && !this.version) v&=~8;
        if (off===0x64) { this.reg[0x60/4]&=~v; return; }
        if (off===0x50) {
            if (v!==0 || (this.read(0x70)&0xff)!==15 || this.read(0x44)!==1)
                throw Error("Queue is not ready");
            return this.drain();
        }
        if ([0x14,0x24,0x30,0x38,0x44,0x70,0x80,0x84,0x90,0x94,0xa0,0xa4].includes(off))
            this.reg[off/4]=v;
    }
    async drain() {
        const ram=this.ram, n=this.read(0x38);
        if (!n || n>128 || (n&(n-1)) || this.read(0x30)) throw Error("Invalid queue");
        const base=(offset,length,align)=>{
            const addr=this.read(offset)+this.read(offset+4)*2**32;
            ram.check(addr,length);
            if (addr%align) throw Error("Ring alignment");
            return addr;
        };
        const table=base(0x80,n*16,16), avail=base(0x90,4+n*2,2), used=base(0xa0,4+n*8,4);
        const end=Number(ram.load(avail+2,2));
        if (((end-this.last)&65535)>n) throw Error("Queue overrun");
        while (this.last!==end) {
            const index=this.last%n;
            const head=Number(ram.load(avail+4+2*index,2));
            const chain=[];
            let id=head;
            for (;;) {
                if (id>=n || chain.length>=n) throw Error("Invalid descriptor chain");
                const p=table+16*id;
                const addr=Number(ram.load(p,8)), len=Number(ram.load(p+8,4));
                const flags=Number(ram.load(p+12,2));
                ram.check(addr,len);
                if (flags&~3) throw Error("Unsupported descriptor flags");
                chain.push({addr,len,writable:!!(flags&2)});
                if (!(flags&1)) break;
                id=Number(ram.load(p+14,2));
            }
            const status=chain.pop();
            if (!status.writable || !status.len) throw Error("Missing completion byte");
            let written=0, result=0;
            try { written=await this.request(chain); }
            catch (e) { result=1; this.lastError=e; }
            ram.store(status.addr,1,BigInt(result));
            ram.store(used+4+8*index,4,BigInt(head));
            ram.store(used+8+8*index,4,BigInt(written+1));
            this.last=(this.last+1)&65535;
            ram.store(used+2,2,BigInt(this.last));
            if (!(ram.load(avail,2)&1n)) this.reg[0x60/4]|=1;
        }
    }
    async request(chain) {
        const header=chain.shift();
        if (!header || header.writable || header.len!==16) throw Error("Invalid block header");
        const type=this.ram.load(header.addr,4);
        const start=this.ram.load(header.addr+8,8)*512n;
        const size=chain.reduce((sum,d)=>sum+d.len,0);
        if ((type===1n && this.disk.readOnly) || type>1n || !size || size%512 || size>1048576 || start+BigInt(size)>BigInt(this.disk.size)
            || chain.some(d=>d.writable!==(type===0n))) throw Error("Invalid block request");
        const buffers=chain.map(d=>new Uint8Array(d.len));
        if (type===0n) {
            await this.disk.read(Number(start),buffers);
            chain.forEach((d,i)=>this.ram.transfer(d.addr,buffers[i],true));
            return size;
        }
        chain.forEach((d,i)=>this.ram.transfer(d.addr,buffers[i]));
        await this.disk.write(Number(start),buffers);
        await this.disk.flush();
        return 0;
    }
}
