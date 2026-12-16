// =============================================================
// backend-mips.js — Back-end MIPS32 (MARS / SPIM compatible)
// Fase 6 del compilador
//
// Consume el 3AC de la Fase 4 y genera únicamente .asm MIPS32.
// (No genera VHDL: ProgramaPkg es exclusivo de RISC-V.)
//
// Convención de registros:
//   $s0-$s7  → variables locales de main (hasta 8; extras a .data)
//   $t0-$t7  → temporales del 3AC (hasta 8; extras a .data)
//   $t8, $t9 → scratch para operandos
//   $v0      → scratch / resultado / código de syscall
//   $0       → cero
// =============================================================

(function (global) {
    'use strict';

    const LOCAL_REGS = ['$s0', '$s1', '$s2', '$s3', '$s4', '$s5', '$s6', '$s7'];
    const TEMP_REGS  = ['$t0', '$t1', '$t2', '$t3', '$t4', '$t5', '$t6', '$t7'];
    const SCRATCH1 = '$t8';
    const SCRATCH2 = '$t9';
    const SCRATCH3 = '$v0';
    const ZERO     = '$0';

    const CAMPOS_3AC = ['dst', 'a', 'b', 'src', 'cond', 'idx'];

    class MipsBackend {
        constructor(tac) {
            this.tac = tac;              // { code, symbols }
            this.lines = [];             // cuerpo .text (sin cabecera)

            this.localReg = {};          // local → $sX
            this.tempReg  = {};          // temp  → $tX
            this.dataSet  = new Set();   // nombres en .data (globales, arreglos, spills)
            this.arrays   = [];          // symbols de tipo array
            this.globals  = [];          // symbols globales
            this.localSpill = [];        // locales que no caben en $sX
            this.tempSpill  = [];        // temporales que no caben en $tX
            this.scanTemps = new Set();  // temporales detectados en el 3AC

            this.stats = {
                instrucciones: 0,
                datos: 0,
                localesEnReg: 0,
                localesEnMem: 0,
                temporalesEnReg: 0,
                temporalesEnMem: 0
            };
        }

        // ---- Helpers de emisión ----
        emit(line) {
            this.lines.push(line);
            if (!line.endsWith(':')) this.stats.instrucciones++;
        }
        emitLabel(name) { this.lines.push(`${name}:`); }

        // ============================================================
        // 1. Recolectar temporales del 3AC
        // ============================================================
        recolectarTemps() {
            const symNames = new Set((this.tac.symbols || []).map(s => s.name));
            for (const ins of this.tac.code) {
                for (const c of CAMPOS_3AC) {
                    const v = ins[c];
                    if (typeof v !== 'string') continue;
                    if (/^-?\d+$/.test(v)) continue;
                    if (symNames.has(v)) continue;
                    if (/^t\d+$/.test(v)) this.scanTemps.add(v);
                }
            }
        }

        // ============================================================
        // 2. Asignación de recursos
        // ============================================================
        asignarRecursos() {
            const syms = this.tac.symbols || [];

            // Arrays → .data
            for (const s of syms) {
                if (s.kind === 'array') {
                    this.arrays.push(s);
                    this.dataSet.add(s.name);
                }
            }

            // Globales → .data
            for (const s of syms) {
                if (s.kind === 'var' && s.scope === 'global') {
                    this.globals.push(s);
                    this.dataSet.add(s.name);
                }
            }

            // Locales → $s0..$s7, resto a .data
            let idxLocal = 0;
            for (const s of syms) {
                if (s.kind === 'var' && s.scope === 'local') {
                    if (idxLocal < LOCAL_REGS.length) {
                        this.localReg[s.name] = LOCAL_REGS[idxLocal++];
                        this.stats.localesEnReg++;
                    } else {
                        this.localSpill.push(s.name);
                        this.dataSet.add(s.name);
                        this.stats.localesEnMem++;
                    }
                }
            }

            // Temporales → $t0..$t7, resto a .data
            let idxTemp = 0;
            for (const t of this.scanTemps) {
                if (idxTemp < TEMP_REGS.length) {
                    this.tempReg[t] = TEMP_REGS[idxTemp++];
                    this.stats.temporalesEnReg++;
                } else {
                    this.tempSpill.push(t);
                    this.dataSet.add('tmp_' + t);
                    this.stats.temporalesEnMem++;
                }
            }

            this.stats.datos = this.dataSet.size;
        }

        // ---- Resolución de nombres → ubicación ----
        regDe(name) {
            if (this.localReg[name]) return this.localReg[name];
            if (this.tempReg[name])  return this.tempReg[name];
            return null;
        }
        labelMemDe(name) {
            // Temporales spill se etiquetan como tmp_tX para no chocar con $tX
            if (this.tempSpill.includes(name)) return 'tmp_' + name;
            return name;
        }
        esMemoria(name) {
            return this.dataSet.has(name) || this.dataSet.has('tmp_' + name);
        }

        // ============================================================
        // 3. Helpers de carga / almacenamiento
        // ============================================================
        loadOperand(op, reg) {
            if (/^-?\d+$/.test(op)) {
                this.emit(`li ${reg}, ${op}`);
                return;
            }
            const r = this.regDe(op);
            if (r) {
                if (r !== reg) this.emit(`move ${reg}, ${r}`);
                return;
            }
            if (this.esMemoria(op)) {
                this.emit(`lw ${reg}, ${this.labelMemDe(op)}`);
                return;
            }
            throw new Error(`Backend MIPS: operando desconocido '${op}'`);
        }

        storeResult(dst, reg) {
            const r = this.regDe(dst);
            if (r) {
                if (r !== reg) this.emit(`move ${r}, ${reg}`);
                return;
            }
            if (this.esMemoria(dst)) {
                this.emit(`sw ${reg}, ${this.labelMemDe(dst)}`);
                return;
            }
            throw new Error(`Backend MIPS: destino desconocido '${dst}'`);
        }

        resRegPara(dst) {
            return this.regDe(dst) || SCRATCH3;
        }

        // ============================================================
        // 4. Traducción 3AC → MIPS
        // ============================================================
        traducir() {
            for (const ins of this.tac.code) {
                switch (ins.op) {
                    case 'label':
                        this.emitLabel(ins.label);
                        break;

                    case 'goto':
                        this.emit(`j ${ins.label}`);
                        break;

                    case 'ifFalse':
                        this.loadOperand(ins.cond, SCRATCH1);
                        this.emit(`beq ${SCRATCH1}, ${ZERO}, ${ins.label}`);
                        break;

                    case 'copy':
                        this.loadOperand(ins.src, SCRATCH1);
                        this.storeResult(ins.dst, SCRATCH1);
                        break;

                    case 'un': {
                        this.loadOperand(ins.a, SCRATCH1);
                        const res = this.resRegPara(ins.dst);
                        switch (ins.uop) {
                            case '-': this.emit(`sub ${res}, ${ZERO}, ${SCRATCH1}`); break;
                            case '~': this.emit(`xori ${res}, ${SCRATCH1}, -1`); break;
                            case '!': this.emit(`sltiu ${res}, ${SCRATCH1}, 1`); break;
                            default:
                                throw new Error(`Backend MIPS: unario no soportado '${ins.uop}'`);
                        }
                        this.storeResult(ins.dst, res);
                        break;
                    }

                    case 'bin': {
                        this.loadOperand(ins.a, SCRATCH1);
                        this.loadOperand(ins.b, SCRATCH2);
                        const res = this.resRegPara(ins.dst);

                        switch (ins.bop) {
                            case '+':  this.emit(`add ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '-':  this.emit(`sub ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '&':  this.emit(`and ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '|':  this.emit(`or ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '^':  this.emit(`xor ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '<<': this.emit(`sllv ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '>>': this.emit(`srav ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '<':  this.emit(`slt ${res}, ${SCRATCH1}, ${SCRATCH2}`); break;
                            case '>':  this.emit(`slt ${res}, ${SCRATCH2}, ${SCRATCH1}`); break;
                            case '<=':
                                this.emit(`slt ${res}, ${SCRATCH2}, ${SCRATCH1}`);
                                this.emit(`xori ${res}, ${res}, 1`);
                                break;
                            case '>=':
                                this.emit(`slt ${res}, ${SCRATCH1}, ${SCRATCH2}`);
                                this.emit(`xori ${res}, ${res}, 1`);
                                break;
                            case '==':
                                this.emit(`xor ${res}, ${SCRATCH1}, ${SCRATCH2}`);
                                this.emit(`sltiu ${res}, ${res}, 1`);
                                break;
                            case '!=':
                                this.emit(`xor ${res}, ${SCRATCH1}, ${SCRATCH2}`);
                                this.emit(`sltu ${res}, ${ZERO}, ${res}`);
                                break;
                            case '&&':
                                this.emit(`sltu ${SCRATCH1}, ${ZERO}, ${SCRATCH1}`);
                                this.emit(`sltu ${SCRATCH2}, ${ZERO}, ${SCRATCH2}`);
                                this.emit(`and ${res}, ${SCRATCH1}, ${SCRATCH2}`);
                                break;
                            case '||':
                                this.emit(`sltu ${SCRATCH1}, ${ZERO}, ${SCRATCH1}`);
                                this.emit(`sltu ${SCRATCH2}, ${ZERO}, ${SCRATCH2}`);
                                this.emit(`or ${res}, ${SCRATCH1}, ${SCRATCH2}`);
                                break;
                            default:
                                throw new Error(`Backend MIPS: binario no soportado '${ins.bop}'`);
                        }
                        this.storeResult(ins.dst, res);
                        break;
                    }

                    case 'load': {
                        // dst = arr[idx]
                        const res = this.resRegPara(ins.dst);
                        if (/^-?\d+$/.test(ins.idx)) {
                            this.emit(`la ${SCRATCH1}, ${ins.arr}`);
                            this.emit(`lw ${res}, ${Number(ins.idx) * 4}(${SCRATCH1})`);
                        } else {
                            this.loadOperand(ins.idx, SCRATCH1);
                            this.emit(`sll ${SCRATCH1}, ${SCRATCH1}, 2`);
                            this.emit(`la ${SCRATCH2}, ${ins.arr}`);
                            this.emit(`add ${SCRATCH1}, ${SCRATCH1}, ${SCRATCH2}`);
                            this.emit(`lw ${res}, 0(${SCRATCH1})`);
                        }
                        this.storeResult(ins.dst, res);
                        break;
                    }

                    case 'store': {
                        // arr[idx] = src
                        this.loadOperand(ins.src, SCRATCH2);
                        if (/^-?\d+$/.test(ins.idx)) {
                            this.emit(`la ${SCRATCH1}, ${ins.arr}`);
                            this.emit(`sw ${SCRATCH2}, ${Number(ins.idx) * 4}(${SCRATCH1})`);
                        } else {
                            this.loadOperand(ins.idx, SCRATCH1);
                            this.emit(`sll ${SCRATCH1}, ${SCRATCH1}, 2`);
                            this.emit(`la ${SCRATCH3}, ${ins.arr}`);
                            this.emit(`add ${SCRATCH1}, ${SCRATCH1}, ${SCRATCH3}`);
                            this.emit(`sw ${SCRATCH2}, 0(${SCRATCH1})`);
                        }
                        break;
                    }

                    case 'return':
                        this.emit('li $v0, 10');
                        this.emit('syscall');
                        break;

                    default:
                        throw new Error(`Backend MIPS: instrucción 3AC no soportada '${ins.op}'`);
                }
            }

            // Epílogo por si no hubo return explícito
            this.emit('li $v0, 10');
            this.emit('syscall');
        }

        // ============================================================
        // 5. Generación del .asm completo
        // ============================================================
        generarASM() {
            const L = [];
            L.push('# ============================================================');
            L.push('# Salida ensamblador MIPS32 (MARS / SPIM)');
            L.push('# ============================================================');
            L.push('# Convención de registros:');
            L.push('#   $s0-$s7 : variables locales de main (hasta 8; extras en .data)');
            L.push('#   $t0-$t7 : temporales del 3AC (hasta 8; extras en .data)');
            L.push('#   $t8,$t9 : scratch para operandos');
            L.push('#   $v0     : scratch / código de salida (syscall 10)');
            L.push('#   $0      : cero');
            L.push('');

            // ---- .data ----
            const tieneDatos = this.arrays.length + this.globals.length +
                               this.localSpill.length + this.tempSpill.length > 0;
            if (tieneDatos) {
                L.push('.data');
                L.push('.align 2');
                for (const a of this.arrays) {
                    L.push(`${a.name}: .space ${a.size * 4}`);
                }
                for (const g of this.globals) {
                    L.push(`${g.name}: .word 0`);
                }
                for (const s of this.localSpill) {
                    L.push(`${s}: .word 0`);
                }
                for (const t of this.tempSpill) {
                    L.push(`tmp_${t}: .word 0`);
                }
                L.push('');
            }

            // ---- .text ----
            L.push('.text');
            L.push('.globl main');
            L.push('main:');
            for (const line of this.lines) {
                L.push('    ' + line);
            }
            L.push('');
            L.push('# Total instrucciones (aprox): ' + this.stats.instrucciones);
            return L.join('\n');
        }

        generar() {
            this.recolectarTemps();
            this.asignarRecursos();
            this.traducir();
            const asm = this.generarASM();
            return { asm, stats: this.stats };
        }
    }

    function generar(tac) {
        return new MipsBackend(tac).generar();
    }

    const api = { generar };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.BackendMips = api;

})(typeof window !== 'undefined' ? window : globalThis);