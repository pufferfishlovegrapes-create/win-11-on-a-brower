// Single PE, GICv2 group 0, level-sensitive architected virtual timer PPI.
const bit = 1<<27;
export class Timer {
    constructor() {
        this.count=0n;
        this.compare=0n;
        this.control=this.pmr=this.priority=0;
        this.dist=this.cpu=this.enabled=this.active=false;
    }
    get asserted() {
        return !!(this.control&1) && this.count>=this.compare;
    }
    get pending() {
        return this.dist && this.cpu && this.enabled && this.priority<this.pmr &&
            !this.active && !(this.control&2) && this.asserted;
    }
    wait() {
        if ((this.control&3)===1 && this.count<this.compare) this.count=this.compare;
        if (!this.pending) throw Error("WFI without a deliverable virtual timer");
    }
    sys(reg,value) {
        switch(reg) {
            case 0xd53be000: return 62500000n;
            case 0xd53be040: return this.count;
            case 0xd53be300: return BigInt.asUintN(32,this.compare-this.count);
            case 0xd53be320: return BigInt(this.control+(this.asserted?4:0));
            case 0xd53be340: return this.compare;
            case 0xd51be300: this.compare=BigInt.asUintN(64,this.count+BigInt.asIntN(32,value)); return;
            case 0xd51be320: this.control=Number(value&3n); return;
            case 0xd51be340: this.compare=value; return;
            default: throw Error("Unsupported timer register");
        }
    }
    access(off,load,value) {
        const v=Number(value&0xffffffffn);
        switch(off) {
            case 0: if (!load) this.dist=!!(v&1); return +this.dist;
            case 0x100: if (!load && (v&bit)) this.enabled=true; return this.enabled?bit:0;
            case 0x180: if (!load && (v&bit)) this.enabled=false; return this.enabled?bit:0;
            case 0x418: if (!load) this.priority=v>>>24; return this.priority*2**24;
            case 0x10000: if (!load) this.cpu=!!(v&1); return +this.cpu;
            case 0x10004: if (!load) this.pmr=v&255; return this.pmr;
            case 0x1000c:
                if (!load || !this.pending) return 1023;
                this.active=true;
                return 27;
            case 0x10010:
                if (!load && (v&1023)===27) this.active=false;
                return 0;
            default: throw Error("Unsupported GIC register 0x"+off.toString(16));
        }
    }
}
