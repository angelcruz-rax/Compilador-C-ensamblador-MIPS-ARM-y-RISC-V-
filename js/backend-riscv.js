// =============================================================
// backend-riscv.js — Back-end RISC-V (RV32I custom)
// Fase 5 del compilador
//
// Traduce el 3AC de la Fase 4 a:
//   1) Ensamblador legible (.asm)
//   2) ProgramaPkg (VHDL) compatible con el procesador segmentado
//
// Restricciones del HW (validadas):
//   - ISA: R/I/L/S/B (sin mul/div, sin jal/jalr, sin lui/auipc)
//   - ROM: 1024 palabras (pc 0x000–0xFFC), relleno con 0x00000013
//   - RAM: 1024 palabras (0x000–0xFFC), inicializada a 0
//   - Registros: x0=0, x28=0xDEADBEEF, x29=0xCAFEBABE (no destino)
//   - Locales en x8–x27; temporales y globales/arreglos en RAM
//   - Salto B: offset en bytes, estándar RV32I
//   - Hazards resueltos por HW (no se emiten nops defensivos)
// =============================================================

(function (global) {
    'use strict';

    // ---- Opcodes ----
    const OP_R      = 0b0110011;
    const OP_I      = 0b0010011;
    const OP_LOAD   = 0b0000011;
    const OP_STORE  = 0b0100011;
    const OP_BRANCH = 0b1100011;

    // ---- Tablas R-type ----
    const R_TABLE = {
        add:  { f3: 0b000, f7: 0b0000000 },
        sub:  { f3: 0b000, f7: 0b0100000 },
        sll:  { f3: 0b001, f7: 0b0000000 },
        slt:  { f3: 0b010, f7: 0b0000000 },
        sltu: { f3: 0b011, f7: 0b0000000 },
        xor:  { f3: 0b100, f7: 0b0000000 },
        srl:  { f3: 0b101, f7: 0b0000000 },
        sra:  { f3: 0b101, f7: 0b0100000 },
        or:   { f3: 0b110, f7: 0b0000000 },
        and:  { f3: 0b111, f7: 0b0000000 }
    };

    // ---- Tablas I-type ----
    const I_TABLE = {
        addi:  { f3: 0b000 },
        slti:  { f3: 0b010 },
        sltiu: { f3: 0b011 },
        xori:  { f3: 0b100 },
        ori:   { f3: 0b110 },
        andi:  { f3: 0b111 },
        slli:  { f3: 0b001, shift: true },
        srli:  { f3: 0b101, shift: true },
        srai:  { f3: 0b101, shift: true, bit30: true }
    };

    // ---- Tablas B-type ----
    const B_TABLE = {
        beq:  { f3: 0b000 },
        bne:  { f3: 0b001 },
        blt:  { f3: 0b100 },
        bge:  { f3: 0b101 },
        bltu: { f3: 0b110 },
        bgeu: { f3: 0b111 }
    };

    // ---- Helpers de registro ----
    function regNum(r) {
        if (typeof r === 'number') return r;
        if (typeof r === 'string' && r[0] === 'x') return parseInt(r.slice(1), 10);
        throw new Error(`Backend RISC-V: registro inválido '${r}'`);
    }

    // ---- Encoding ----
    function encodeR(op, rd, rs1, rs2) {
        const { f3, f7 } = R_TABLE[op];
        const r = (f7 << 25) | (regNum(rs2) << 20) | (regNum(rs1) << 15) |
                  (f3 << 12) | (regNum(rd) << 7) | OP_R;
        return r >>> 0;
    }

    function encodeI(op, rd, rs1, imm, opcode = OP_I) {
        const f3 = (op === 'lw') ? 0b010 : I_TABLE[op].f3;
        if (imm < -2048 || imm > 2047) {
            throw new Error(`Backend RISC-V: inmediato fuera de rango (${imm}) en '${op}'`);
        }
        const r = ((imm & 0xFFF) << 20) | (regNum(rs1) << 15) |
                  (f3 << 12) | (regNum(rd) << 7) | opcode;
        return r >>> 0;
    }

    function encodeS(op, rs1, rs2, imm) {
        if (imm < -2048 || imm > 2047) {
            throw new Error(`Backend RISC-V: inmediato fuera de rango (${imm}) en 'sw'`);
        }
        const f3 = 0b010;
        const hi = (imm >> 5) & 0x7F;
        const lo = imm & 0x1F;
        const r = (hi << 25) | (regNum(rs2) << 20) | (regNum(rs1) << 15) |
                  (f3 << 12) | (lo << 7) | OP_STORE;
        return r >>> 0;
    }

    function encodeB(op, rs1, rs2, offset) {
        const { f3 } = B_TABLE[op];
        if (offset % 2 !== 0) {
            throw new Error(`Backend RISC-V: offset de salto no alineado (${offset}) en '${op}'`);
        }
        if (offset < -4096 || offset > 4094) {
            throw new Error(`Backend RISC-V: offset de salto fuera de rango (${offset}) en '${op}'`);
        }
        const imm12   = (offset >> 12) & 1;
        const imm10_5 = (offset >> 5) & 0x3F;
        const imm4_1  = (offset >> 1) & 0xF;
        const imm11   = (offset >> 11) & 1;
        const r = (imm12 << 31) | (imm10_5 << 25) | (regNum(rs2) << 20) |
                  (regNum(rs1) << 15) | (f3 << 12) | (imm4_1 << 8) |
                  (imm11 << 7) | OP_BRANCH;
        return r >>> 0;
    }

    function hex8(n) {
        return (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
    }

    // ============================================================
    // Generador
    // ============================================================
    class RiscvBackend {
        constructor(tac) {
            this.tac = tac;             // { code, symbols }
            this.items = [];            // instrucciones simbólicas + labels
            this.dataAddr = {};         // nombre → dirección en bytes (RAM)
            this.localReg = {};         // local var → 'x8'..'x27'
            this.labels = {};           // label → byte address
            this.dataSize = 0;

            this.scanTemps = new Set();
        }

        // ---- Emisión simbólica ----
        push(item) { this.items.push(item); }
        pushR(op, rd, rs1, rs2) { this.push({ fmt: 'R', op, rd, rs1, rs2 }); }
        pushI(op, rd, rs1, imm) { this.push({ fmt: 'I', op, rd, rs1, imm }); }
        pushLW(rd, rs1, imm)    { this.push({ fmt: 'I', op: 'lw', rd, rs1, imm }); }
        pushSW(rs2, rs1, imm)   { this.push({ fmt: 'S', op: 'sw', rs2, rs1, imm }); }
        pushB(op, rs1, rs2, label, offsetOverride) {
            this.push({ fmt: 'B', op, rs1, rs2, label, offsetOverride });
        }
        pushLabel(name) { this.push({ fmt: 'LABEL', name }); }

        // ============================================================
        // 1. Asignación de memoria y registros
        // ============================================================
        asignarRecursos() {
            const syms = this.tac.symbols || [];
            let addr = 0;

            // 1.a Arreglos (RAM)
            for (const s of syms) {
                if (s.kind === 'array') {
                    this.dataAddr[s.name] = addr;
                    addr += s.size * 4;
                }
            }
            // 1.b Globales (RAM)
            for (const s of syms) {
                if (s.kind === 'var' && s.scope === 'global') {
                    this.dataAddr[s.name] = addr;
                    addr += 4;
                }
            }
            // 1.c Locales → x8..x27, o RAM si exceden
            let regIdx = 8;
            for (const s of syms) {
                if (s.kind === 'var' && s.scope === 'local') {
                    if (regIdx <= 27) {
                        this.localReg[s.name] = 'x' + regIdx;
                        regIdx++;
                    } else {
                        this.dataAddr[s.name] = addr;
                        addr += 4;
                    }
                }
            }
            // 1.d Temporales → RAM
            for (const t of this.scanTemps) {
                if (this.dataAddr[t] === undefined && this.localReg[t] === undefined) {
                    this.dataAddr[t] = addr;
                    addr += 4;
                }
            }

            this.dataSize = addr;
            if (addr > 4096) {
                throw new Error(`Backend RISC-V: memoria de datos excede 1024 palabras (${addr} bytes usados)`);
            }
        }

        recolectarTemps() {
            const known = new Set(Object.keys(this.localReg).concat(Object.keys(this.dataAddr)));
            const campos = ['dst', 'a', 'b', 'src', 'cond', 'idx'];
            for (const ins of this.tac.code) {
                for (const c of campos) {
                    const v = ins[c];
                    if (typeof v !== 'string') continue;
                    if (/^-?\d+$/.test(v)) continue;
                    if (known.has(v)) continue;
                    if (/^t\d+$/.test(v)) this.scanTemps.add(v);
                }
            }
        }

        // ============================================================
        // 2. Helpers de carga/almacenamiento
        // ============================================================
        emitLoadImm(reg, val) {
            // val: entero JS (puede ser negativo, hasta 32-bit)
            if (!Number.isInteger(val)) {
                throw new Error(`Backend RISC-V: constante no entera '${val}'`);
            }
            if (val >= -2048 && val <= 2047) {
                this.pushI('addi', reg, 'x0', val);
                return;
            }
            const neg = val < 0;
            let abs = neg ? -val : val;

            // Descomponer abs en trozos de 11 bits (base 2048)
            const chunks = [];
            while (abs > 0) {
                chunks.unshift(abs & 0x7FF);
                abs = Math.floor(abs / 2048);
            }
            if (chunks.length === 0) chunks.push(0);

            // Primer trozo (cabe en addi: 0..2047)
            this.pushI('addi', reg, 'x0', chunks[0]);
            for (let i = 1; i < chunks.length; i++) {
                this.pushI('slli', reg, reg, 11);
                if (chunks[i] !== 0) {
                    this.pushI('addi', reg, reg, chunks[i]);
                }
            }
            if (neg) {
                this.pushR('sub', reg, 'x0', reg);
            }
        }

        emitLW(rd, addr) {
            if (addr >= 0 && addr <= 2044) {
                this.pushLW(rd, 'x0', addr);
            } else {
                this.emitLoadImm('x31', addr);
                this.pushLW(rd, 'x31', 0);
            }
        }

        emitSW(rs, addr) {
            if (addr >= 0 && addr <= 2044) {
                this.pushSW(rs, 'x0', addr);
            } else {
                this.emitLoadImm('x31', addr);
                this.pushSW(rs, 'x31', 0);
            }
        }

        emitLoadOperandToReg(operand, targetReg) {
            if (/^-?\d+$/.test(operand)) {
                this.emitLoadImm(targetReg, Number(operand));
                return;
            }
            if (this.localReg[operand]) {
                const src = this.localReg[operand];
                if (src !== targetReg) this.pushI('addi', targetReg, src, 0);
                return;
            }
            if (this.dataAddr[operand] !== undefined) {
                this.emitLW(targetReg, this.dataAddr[operand]);
                return;
            }
            throw new Error(`Backend RISC-V: operando desconocido '${operand}'`);
        }

        emitStoreResultFromReg(dst, srcReg) {
            if (this.localReg[dst]) {
                const d = this.localReg[dst];
                if (d !== srcReg) this.pushI('addi', d, srcReg, 0);
                return;
            }
            if (this.dataAddr[dst] !== undefined) {
                this.emitSW(srcReg, this.dataAddr[dst]);
                return;
            }
            throw new Error(`Backend RISC-V: destino desconocido '${dst}'`);
        }

        // ============================================================
        // 3. Traducción 3AC → RISC-V simbólico
        // ============================================================
        traducir() {
            for (const ins of this.tac.code) {
                switch (ins.op) {
                    case 'label':
                        this.pushLabel(ins.label);
                        break;

                    case 'goto':
                        this.pushB('beq', 'x0', 'x0', ins.label);
                        break;

                    case 'ifFalse': {
                        if (/^-?\d+$/.test(ins.cond)) {
                            const v = Number(ins.cond);
                            if (v === 0) {
                                this.pushB('beq', 'x0', 'x0', ins.label);
                            }
                            // Si es verdadero constante → no se emite salto
                        } else {
                            this.emitLoadOperandToReg(ins.cond, 'x6');
                            this.pushB('beq', 'x6', 'x0', ins.label);
                        }
                        break;
                    }

                    case 'copy': {
                        this.emitLoadOperandToReg(ins.src, 'x30');
                        this.emitStoreResultFromReg(ins.dst, 'x30');
                        break;
                    }

                    case 'un': {
                        this.emitLoadOperandToReg(ins.a, 'x6');
                        switch (ins.uop) {
                            case '-': this.pushR('sub', 'x30', 'x0', 'x6'); break;
                            case '~': this.pushI('xori', 'x30', 'x6', -1); break;
                            case '!': this.pushI('sltiu', 'x30', 'x6', 1); break;
                            default:
                                throw new Error(`Backend RISC-V: operador unario no soportado '${ins.uop}'`);
                        }
                        this.emitStoreResultFromReg(ins.dst, 'x30');
                        break;
                    }

                    case 'bin': {
                        this.emitLoadOperandToReg(ins.a, 'x6');
                        this.emitLoadOperandToReg(ins.b, 'x7');
                        const res = 'x30';
                        switch (ins.bop) {
                            case '+':  this.pushR('add',  res, 'x6', 'x7'); break;
                            case '-':  this.pushR('sub',  res, 'x6', 'x7'); break;
                            case '&':  this.pushR('and',  res, 'x6', 'x7'); break;
                            case '|':  this.pushR('or',   res, 'x6', 'x7'); break;
                            case '^':  this.pushR('xor',  res, 'x6', 'x7'); break;
                            case '<<': this.pushR('sll',  res, 'x6', 'x7'); break;
                            case '>>': this.pushR('sra',  res, 'x6', 'x7'); break;
                            case '<':  this.pushR('slt',  res, 'x6', 'x7'); break;
                            case '>':  this.pushR('slt',  res, 'x7', 'x6'); break;
                            case '<=':
                                this.pushR('slt', res, 'x7', 'x6');
                                this.pushI('xori', res, res, 1);
                                break;
                            case '>=':
                                this.pushR('slt', res, 'x6', 'x7');
                                this.pushI('xori', res, res, 1);
                                break;
                            case '==':
                                this.pushR('sub', res, 'x6', 'x7');
                                this.pushI('sltiu', res, res, 1);
                                break;
                            case '!=':
                                this.pushR('sub', res, 'x6', 'x7');
                                this.pushI('sltiu', res, res, 1);
                                this.pushI('xori', res, res, 1);
                                break;
                            case '&&':
                                this.pushR('sltu', 'x6', 'x0', 'x6');
                                this.pushR('sltu', 'x7', 'x0', 'x7');
                                this.pushR('and',  res, 'x6', 'x7');
                                break;
                            case '||':
                                this.pushR('sltu', 'x6', 'x0', 'x6');
                                this.pushR('sltu', 'x7', 'x0', 'x7');
                                this.pushR('or',   res, 'x6', 'x7');
                                break;
                            default:
                                throw new Error(`Backend RISC-V: operador binario no soportado '${ins.bop}'`);
                        }
                        this.emitStoreResultFromReg(ins.dst, res);
                        break;
                    }

                    case 'load': {
                        // dst = arr[idx]
                        const base = this.dataAddr[ins.arr];
                        if (base === undefined) {
                            throw new Error(`Backend RISC-V: arreglo desconocido '${ins.arr}'`);
                        }
                        if (/^-?\d+$/.test(ins.idx)) {
                            const total = base + Number(ins.idx) * 4;
                            this.emitLW('x6', total);
                        } else {
                            this.emitLoadOperandToReg(ins.idx, 'x5');
                            this.pushI('slli', 'x5', 'x5', 2);
                            if (base !== 0) {
                                if (base <= 2047) {
                                    this.pushI('addi', 'x5', 'x5', base);
                                } else {
                                    this.emitLoadImm('x6', base);
                                    this.pushR('add', 'x5', 'x5', 'x6');
                                }
                            }
                            this.pushLW('x6', 'x5', 0);
                        }
                        this.emitStoreResultFromReg(ins.dst, 'x6');
                        break;
                    }

                    case 'store': {
                        // arr[idx] = src
                        const base = this.dataAddr[ins.arr];
                        if (base === undefined) {
                            throw new Error(`Backend RISC-V: arreglo desconocido '${ins.arr}'`);
                        }
                        // Cargar src en x7 (si es local, se puede usar directo)
                        let srcReg;
                        if (this.localReg[ins.src]) {
                            srcReg = this.localReg[ins.src];
                        } else {
                            this.emitLoadOperandToReg(ins.src, 'x7');
                            srcReg = 'x7';
                        }
                        if (/^-?\d+$/.test(ins.idx)) {
                            const total = base + Number(ins.idx) * 4;
                            this.emitSW(srcReg, total);
                        } else {
                            this.emitLoadOperandToReg(ins.idx, 'x5');
                            this.pushI('slli', 'x5', 'x5', 2);
                            if (base !== 0) {
                                if (base <= 2047) {
                                    this.pushI('addi', 'x5', 'x5', base);
                                } else {
                                    this.emitLoadImm('x6', base);
                                    this.pushR('add', 'x5', 'x5', 'x6');
                                }
                            }
                            this.pushSW(srcReg, 'x5', 0);
                        }
                        break;
                    }

                    case 'return':
                        // Terminación: bucle infinito sobre sí mismo
                        this.pushB('beq', 'x0', 'x0', null, 0);
                        break;

                    default:
                        throw new Error(`Backend RISC-V: instrucción 3AC no soportada '${ins.op}'`);
                }
            }

            // Epílogo si el último item no es ya una terminación
            const last = this.items[this.items.length - 1];
            if (!last || !(last.fmt === 'B' && last.offsetOverride === 0)) {
                this.pushB('beq', 'x0', 'x0', null, 0);
            }
        }

        // ============================================================
        // 4. Resolución de etiquetas y encoding
        // ============================================================
        resolverYEncodear() {
            // 4.a Asignar direcciones a instrucciones y labels
            let byteAddr = 0;
            for (const item of this.items) {
                if (item.fmt === 'LABEL') {
                    this.labels[item.name] = byteAddr;
                } else {
                    item.addr = byteAddr;
                    byteAddr += 4;
                }
            }
            const numInstr = byteAddr / 4;
            if (numInstr > 1024) {
                throw new Error(`Backend RISC-V: programa excede 1024 instrucciones (${numInstr})`);
            }

            // 4.b Codificar cada instrucción
            const encodings = [];
            const asmLines = [];

            for (const item of this.items) {
                if (item.fmt === 'LABEL') {
                    asmLines.push(`${item.name}:`);
                    continue;
                }
                let word;
                let asmText;
                const addrStr = (item.addr).toString(16).toUpperCase().padStart(4, '0');

                if (item.fmt === 'R') {
                    word = encodeR(item.op, item.rd, item.rs1, item.rs2);
                    asmText = `${item.op} ${item.rd}, ${item.rs1}, ${item.rs2}`;
                } else if (item.fmt === 'I') {
                    if (item.op === 'lw') {
                        word = encodeI('lw', item.rd, item.rs1, item.imm, OP_LOAD);
                        asmText = `lw ${item.rd}, ${item.imm}(${item.rs1})`;
                    } else if (I_TABLE[item.op].shift) {
                        // slli/srli/srai: imm puede traer bit30 para srai
                        const shamt = item.imm & 0x1F;
                        word = encodeI(item.op, item.rd, item.rs1, item.imm, OP_I);
                        asmText = `${item.op} ${item.rd}, ${item.rs1}, ${shamt}`;
                    } else {
                        word = encodeI(item.op, item.rd, item.rs1, item.imm, OP_I);
                        asmText = `${item.op} ${item.rd}, ${item.rs1}, ${item.imm}`;
                    }
                } else if (item.fmt === 'S') {
                    word = encodeS(item.op, item.rs1, item.rs2, item.imm);
                    asmText = `sw ${item.rs2}, ${item.imm}(${item.rs1})`;
                } else if (item.fmt === 'B') {
                    let offset;
                    let targetTxt;
                    if (item.offsetOverride !== undefined) {
                        offset = item.offsetOverride;
                        targetTxt = `0 ; self-loop`;
                    } else {
                        if (this.labels[item.label] === undefined) {
                            throw new Error(`Backend RISC-V: etiqueta no definida '${item.label}'`);
                        }
                        offset = this.labels[item.label] - item.addr;
                        targetTxt = `${item.label} ; offset ${offset >= 0 ? '+' : ''}${offset}`;
                    }
                    word = encodeB(item.op, item.rs1, item.rs2, offset);
                    asmText = `${item.op} ${item.rs1}, ${item.rs2}, ${targetTxt}`;
                }

                encodings.push(word);
                asmLines.push(`${addrStr}:  ${asmText}`);
            }

            return { encodings, asmLines };
        }

        // ============================================================
        // 5. Salidas (.asm y ProgramaPkg)
        // ============================================================
        generarASM(asmLines) {
            const L = [];
            L.push('; ============================================================');
            L.push('; Salida ensamblador RISC-V (RV32I custom)');
            L.push('; Procesador segmentado Active-HDL / ProgramaPkg compatible');
            L.push('; ============================================================');
            L.push('; Convención de registros:');
            L.push(';   x0        : cero duro');
            L.push(';   x5-x7,x30 : temporales del compilador (scratch)');
            L.push(';   x8-x27    : variables locales de main');
            L.push(';   x28,x29   : constantes HW (0xDEADBEEF, 0xCAFEBABE) - NO escribir');
            L.push(';   x31       : base temporal para direcciones grandes');
            L.push('');
            L.push('; === MAPA DE MEMORIA DE DATOS (RAM 0x000-0xFFC) ===');
            const names = Object.keys(this.dataAddr);
            if (names.length === 0) {
                L.push(';   (sin datos en RAM)');
            } else {
                for (const n of names) {
                    L.push(`;   0x${this.dataAddr[n].toString(16).toUpperCase().padStart(3, '0')}  ${n}`);
                }
            }
            L.push('');
            L.push('; === TEXTO (ROM de instrucciones) ===');
            L.push(...asmLines);
            L.push('');
            L.push(`; Total: ${asmLines.filter(l => !l.endsWith(':')).length} instrucciones`);
            return L.join('\n');
        }

        generarVHDL(encodings) {
            const L = [];
            L.push('library ieee;');
            L.push('use ieee.std_logic_1164.all;');
            L.push('');
            L.push('package ProgramaPkg is');
            L.push('    type rom_type is array (0 to 1023) of std_logic_vector(31 downto 0);');
            L.push('    constant PROGRAMA: rom_type := (');
            for (let i = 0; i < encodings.length; i++) {
                L.push(`        ${i} => x"${hex8(encodings[i])}",`);
            }
            L.push('        others => x"00000013" -- nop');
            L.push('    );');
            L.push('end package ProgramaPkg;');
            return L.join('\n');
        }

        generar() {
            // 1. Recursos
            this.recolectarTemps();   // (antes de asignar recursos? necesita symbols ya cargados)
            // Primero necesitamos localReg/dataAddr para evitar colisión; hacemos en dos pasos:
            // Recolectar temps crudos de code (excluyendo símbolos)
            const symNames = new Set((this.tac.symbols || []).map(s => s.name));
            const campos = ['dst', 'a', 'b', 'src', 'cond', 'idx'];
            for (const ins of this.tac.code) {
                for (const c of campos) {
                    const v = ins[c];
                    if (typeof v !== 'string') continue;
                    if (/^-?\d+$/.test(v)) continue;
                    if (symNames.has(v)) continue;
                    if (/^t\d+$/.test(v)) this.scanTemps.add(v);
                }
            }
            this.asignarRecursos();

            // 2. Traducir 3AC → RISC-V simbólico
            this.traducir();

            // 3. Resolver labels y encodear
            const { encodings, asmLines } = this.resolverYEncodear();

            // 4. Generar strings
            const asm  = this.generarASM(asmLines);
            const vhdl = this.generarVHDL(encodings);

            return {
                asm,
                vhdl,
                hex: encodings.map(hex8),
                stats: {
                    instrucciones: encodings.length,
                    bytesDatos: this.dataSize,
                    temporales: this.scanTemps.size,
                    labels: Object.keys(this.labels).length
                }
            };
        }
    }

    function generar(tac) {
        return new RiscvBackend(tac).generar();
    }

    // ---- Exportar ----
    const api = { generar, encodeR, encodeI, encodeS, encodeB, hex8 };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.BackendRiscv = api;

})(typeof window !== 'undefined' ? window : globalThis);