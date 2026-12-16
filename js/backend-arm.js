// =============================================================
// backend-arm.js — Back-end ARM32 (ARMv7, GNU as, ELF)
// Fase 7 del compilador
//
// Consume el 3AC de la Fase 4 y genera únicamente .asm ARM32.
// (No genera VHDL: ProgramaPkg es exclusivo de RISC-V.)
//
// Convención de registros:
//   r0-r3   → temporales del 3AC (hasta 4; extras a .data)
//   r4-r10  → variables locales de main (hasta 7; extras a .data)
//   r11,r12 → scratch del compilador (no asignados a variables)
//   r7      → número de syscall (ARM Linux EABI)
//   sp,lr,pc→ sistema
//
// Syscalls (ARM Linux EABI):
//   exit(0) → mov r7, #1 ; mov r0, #0 ; svc #0
// =============================================================

(function (global) {
    'use strict';

    const LOCAL_REGS = ['r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10'];
    const TEMP_REGS  = ['r0', 'r1', 'r2', 'r3'];
    const SCRATCH1   = 'r11';
    const SCRATCH2   = 'r12';

    const CAMPOS_3AC = ['dst', 'a', 'b', 'src', 'cond', 'idx'];

    // Detección de constantes 32-bit (con signo)
    const isConst = (s) => typeof s === 'string' && /^-?\d+$/.test(s);

    class ArmBackend {
        constructor(tac) {
            this.tac = tac;
            this.lines = [];

            this.localReg = {};          // local → r4..r10
            this.tempReg  = {};          // temp  → r0..r3
            this.dataSet  = new Set();   // nombres en .data
            this.arrays   = [];
            this.globals  = [];
            this.localSpill = [];
            this.tempSpill  = [];
            this.scanTemps  = new Set();

            this.stats = {
                instrucciones: 0,
                datos: 0,
                localesEnReg: 0,
                localesEnMem: 0,
                temporalesEnReg: 0,
                temporalesEnMem: 0
            };

            this.labelCounter = 0;
        }

        // ---- Helpers de emisión ----
        emit(line) {
            this.lines.push('    ' + line);
            if (!line.endsWith(':')) this.stats.instrucciones++;
        }
        emitLabel(name) { this.lines.push(`${name}:`); }
        nuevoLabelInterno() { return `.L__arm_${this.labelCounter++}`; }

        // ============================================================
        // 1. Recolectar temporales
        // ============================================================
        recolectarTemps() {
            const symNames = new Set((this.tac.symbols || []).map(s => s.name));
            for (const ins of this.tac.code) {
                for (const c of CAMPOS_3AC) {
                    const v = ins[c];
                    if (typeof v !== 'string') continue;
                    if (isConst(v)) continue;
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

            for (const s of syms) {
                if (s.kind === 'array') { this.arrays.push(s); this.dataSet.add(s.name); }
            }
            for (const s of syms) {
                if (s.kind === 'var' && s.scope === 'global') {
                    this.globals.push(s);
                    this.dataSet.add(s.name);
                }
            }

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

        // ---- Resolución de nombres ----
        regDe(name) {
            if (this.localReg[name]) return this.localReg[name];
            if (this.tempReg[name])  return this.tempReg[name];
            return null;
        }
        labelMemDe(name) {
            if (this.tempSpill.includes(name)) return 'tmp_' + name;
            return name;
        }
        esMemoria(name) {
            return this.dataSet.has(name) || this.dataSet.has('tmp_' + name);
        }

        // ============================================================
        // 3. Helpers de carga/almacenamiento
        // ============================================================
        // Coloca el valor del operando en un registro y devuelve el nombre
        // Si el operando ya está en un registro, lo devuelve sin mover.
        // Si es constante o memoria, usa el scratchReg indicado.
        materializar(op, scratchReg) {
            if (isConst(op)) {
                const val = Number(op);
                // ARM mov solo admite 8-bit rotados; usamos ldr = (pseudo)
                // para robustez con cualquier constante 32-bit.
                this.emit(`ldr ${scratchReg}, =${val}`);
                return scratchReg;
            }
            const r = this.regDe(op);
            if (r) return r;
            if (this.esMemoria(op)) {
                this.emit(`ldr ${scratchReg}, =${this.labelMemDe(op)}`);
                this.emit(`ldr ${scratchReg}, [${scratchReg}]`);
                return scratchReg;
            }
            throw new Error(`Backend ARM: operando desconocido '${op}'`);
        }

        // Devuelve el registro donde debe quedar el resultado
        resRegPara(dst) {
            const r = this.regDe(dst);
            if (r) return r;
            if (this.esMemoria(dst)) return SCRATCH2; // usaremos str después
            throw new Error(`Backend ARM: destino desconocido '${dst}'`);
        }

        // Guarda el resultado (en regRes) en el destino (dst)
        guardarResultado(dst, regRes) {
            const r = this.regDe(dst);
            if (r) {
                if (r !== regRes) this.emit(`mov ${r}, ${regRes}`);
                return;
            }
            if (this.esMemoria(dst)) {
                this.emit(`ldr ${SCRATCH1}, =${this.labelMemDe(dst)}`);
                this.emit(`str ${regRes}, [${SCRATCH1}]`);
                return;
            }
            throw new Error(`Backend ARM: no se puede guardar en '${dst}'`);
        }

        // ============================================================
        // 4. Traducción 3AC → ARM
        // ============================================================
        traducir() {
            for (const ins of this.tac.code) {
                switch (ins.op) {

                    case 'label':
                        this.emitLabel(ins.label);
                        break;

                    case 'goto':
                        this.emit(`b ${ins.label}`);
                        break;

                    case 'ifFalse': {
                        // if (cond == 0) goto label
                        if (isConst(ins.cond)) {
                            if (Number(ins.cond) === 0) this.emit(`b ${ins.label}`);
                            // si es verdadero constante, no se emite salto
                            break;
                        }
                        const rC = this.materializar(ins.cond, SCRATCH1);
                        this.emit(`cmp ${rC}, #0`);
                        this.emit(`beq ${ins.label}`);
                        break;
                    }

                    case 'copy': {
                        const rSrc = this.materializar(ins.src, SCRATCH1);
                        this.guardarResultado(ins.dst, rSrc);
                        break;
                    }

                    case 'un': {
                        const rA = this.materializar(ins.a, SCRATCH1);
                        const rRes = this.resRegPara(ins.dst);
                        switch (ins.uop) {
                            case '-':
                                this.emit(`rsb ${rRes}, ${rA}, #0`);
                                break;
                            case '~':
                                this.emit(`mvn ${rRes}, ${rA}`);
                                break;
                            case '!': {
                                // rRes = (rA == 0) ? 1 : 0
                                this.emit(`cmp ${rA}, #0`);
                                this.emit(`moveq ${rRes}, #1`);
                                this.emit(`movne ${rRes}, #0`);
                                break;
                            }
                            default:
                                throw new Error(`Backend ARM: unario no soportado '${ins.uop}'`);
                        }
                        this.guardarResultado(ins.dst, rRes);
                        break;
                    }

                    case 'bin': {
                        // Materializar operandos (con scratch1/scratch2)
                        const rA = this.materializar(ins.a, SCRATCH1);
                        const rB = this.materializar(ins.b, SCRATCH2);
                        const rRes = this.resRegPara(ins.dst);

                        this.emitirBinOp(ins.bop, rRes, rA, rB);
                        this.guardarResultado(ins.dst, rRes);
                        break;
                    }

                    case 'load': {
                        // dst = arr[idx]
                        const rRes = this.resRegPara(ins.dst);
                        if (isConst(ins.idx)) {
                            const offset = Number(ins.idx) * 4;
                            this.emit(`ldr ${SCRATCH1}, =${ins.arr}`);
                            this.emit(`ldr ${rRes}, [${SCRATCH1}, #${offset}]`);
                        } else {
                            const rIdx = this.materializar(ins.idx, SCRATCH1);
                            this.emit(`ldr ${SCRATCH2}, =${ins.arr}`);
                            // ARM soporta índice escalado por 2^1..2^5
                            // arr[idx] → offset = idx*4 → lsl #2
                            this.emit(`ldr ${rRes}, [${SCRATCH2}, ${rIdx}, lsl #2]`);
                        }
                        this.guardarResultado(ins.dst, rRes);
                        break;
                    }

                    case 'store': {
                        // arr[idx] = src
                        const rSrc = this.materializar(ins.src, SCRATCH2);
                        if (isConst(ins.idx)) {
                            const offset = Number(ins.idx) * 4;
                            this.emit(`ldr ${SCRATCH1}, =${ins.arr}`);
                            this.emit(`str ${rSrc}, [${SCRATCH1}, #${offset}]`);
                        } else {
                            // Nota: rSrc puede venir de materializar usando SCRATCH2;
                            // si idx también usa SCRATCH2, colisiona. Usamos otro para idx.
                            // Como materializar para src ya usó SCRATCH2 si era mem/const,
                            // aquí forzamos idx a un registro distinto:
                            let rIdx;
                            if (isConst(ins.idx)) {
                                rIdx = null;
                            } else {
                                const regIdx = this.regDe(ins.idx);
                                if (regIdx) {
                                    rIdx = regIdx;
                                } else {
                                    // materializar en SCRATCH1 (no en SCRATCH2)
                                    // pero SCRATCH1 se va a usar para base...
                                    // Estrategia: usar SCRATCH1 para idx y luego liberar
                                    // Reordenamos: cargamos idx en SCRATCH1, base en otro
                                    // Para no colisionar con rSrc, usamos temporalmente r0 si no está ocupado.
                                    // Simplificamos: usar un registro interno temporal seguro
                                    const rTmpIdx = this.pickFreeReg([rSrc]);
                                    this.emit(`ldr ${rTmpIdx}, =${this.labelMemDe(ins.idx)}`);
                                    this.emit(`ldr ${rTmpIdx}, [${rTmpIdx}]`);
                                    rIdx = rTmpIdx;
                                }
                            }
                            this.emit(`ldr ${SCRATCH1}, =${ins.arr}`);
                            this.emit(`str ${rSrc}, [${SCRATCH1}, ${rIdx}, lsl #2]`);
                        }
                        break;
                    }

                    case 'return':
                        this.emit('mov r7, #1');   // syscall exit
                        this.emit('mov r0, #0');   // código de salida
                        this.emit('svc #0');
                        break;

                    default:
                        throw new Error(`Backend ARM: instrucción 3AC no soportada '${ins.op}'`);
                }
            }

            // Epílogo si no hubo return explícito
            this.emit('mov r7, #1');
            this.emit('mov r0, #0');
            this.emit('svc #0');
        }

        // Busca un registro libre para uso temporal: prefiere r0..r3 si no están usados
        pickFreeReg(excluir) {
            const candidatos = ['r0', 'r1', 'r2', 'r3', SCRATCH1];
            const usados = new Set(excluir.filter(Boolean));
            for (const c of candidatos) {
                if (!usados.has(c)) return c;
            }
            return SCRATCH1; // fallback (posible colisión, pero caso raro)
        }

        // Emite la operación binaria ARM
        emitirBinOp(bop, rRes, rA, rB) {
            switch (bop) {
                case '+':  this.emit(`add ${rRes}, ${rA}, ${rB}`); return;
                case '-':  this.emit(`sub ${rRes}, ${rA}, ${rB}`); return;
                case '&':  this.emit(`and ${rRes}, ${rA}, ${rB}`); return;
                case '|':  this.emit(`orr ${rRes}, ${rA}, ${rB}`); return;
                case '^':  this.emit(`eor ${rRes}, ${rA}, ${rB}`); return;
                case '<<': this.emit(`lsl ${rRes}, ${rA}, ${rB}`); return;
                case '>>': this.emit(`asr ${rRes}, ${rA}, ${rB}`); return;

                // Comparaciones con signo → 0/1
                case '<':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`movlt ${rRes}, #1`);
                    this.emit(`movge ${rRes}, #0`);
                    return;
                case '<=':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`movle ${rRes}, #1`);
                    this.emit(`movgt ${rRes}, #0`);
                    return;
                case '>':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`movgt ${rRes}, #1`);
                    this.emit(`movle ${rRes}, #0`);
                    return;
                case '>=':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`movge ${rRes}, #1`);
                    this.emit(`movlt ${rRes}, #0`);
                    return;
                case '==':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`moveq ${rRes}, #1`);
                    this.emit(`movne ${rRes}, #0`);
                    return;
                case '!=':
                    this.emit(`cmp ${rA}, ${rB}`);
                    this.emit(`movne ${rRes}, #1`);
                    this.emit(`moveq ${rRes}, #0`);
                    return;

                // Lógicos: normalizar a 0/1 y combinar
                case '&&': {
                    // rA = (rA != 0) ? 1 : 0
                    this.emit(`cmp ${rA}, #0`);
                    this.emit(`movne ${rA}, #1`);
                    this.emit(`moveq ${rA}, #0`);
                    // rB = (rB != 0) ? 1 : 0
                    this.emit(`cmp ${rB}, #0`);
                    this.emit(`movne ${rB}, #1`);
                    this.emit(`moveq ${rB}, #0`);
                    this.emit(`and ${rRes}, ${rA}, ${rB}`);
                    return;
                }
                case '||': {
                    this.emit(`cmp ${rA}, #0`);
                    this.emit(`movne ${rA}, #1`);
                    this.emit(`moveq ${rA}, #0`);
                    this.emit(`cmp ${rB}, #0`);
                    this.emit(`movne ${rB}, #1`);
                    this.emit(`moveq ${rB}, #0`);
                    this.emit(`orr ${rRes}, ${rA}, ${rB}`);
                    return;
                }
                default:
                    throw new Error(`Backend ARM: operador binario no soportado '${bop}'`);
            }
        }

        // ============================================================
        // 5. Generación del .asm completo
        // ============================================================
        generarASM() {
            const L = [];
            L.push('@ ============================================================');
            L.push('@ Salida ensamblador ARM32 (ARMv7, GNU as, ELF)');
            L.push('@ ============================================================');
            L.push('@ Convención de registros:');
            L.push('@   r0-r3   : temporales del 3AC (hasta 4; extras en .data)');
            L.push('@   r4-r10  : variables locales de main (hasta 7; extras en .data)');
            L.push('@   r11,r12 : scratch del compilador');
            L.push('@   r7      : número de syscall (ARM Linux EABI)');
            L.push('@   sp,lr,pc: sistema');
            L.push('');

            // ---- .data ----
            const tieneDatos = (this.arrays.length + this.globals.length +
                               this.localSpill.length + this.tempSpill.length) > 0;
            if (tieneDatos) {
                L.push('.section .data');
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
            L.push('.section .text');
            L.push('.global main');
            L.push('.type main, %function');
            L.push('main:');
            // Prólogo mínimo (no llamamos a otras funciones, pero respetamos AAPCS)
            L.push('    push {r4-r10, lr}');
            for (const line of this.lines) {
                L.push(line);
            }
            // Epílogo (por si el return no se ejecutó, ya hay svc después)
            L.push('    pop {r4-r10, pc}');
            L.push('');
            L.push('@ Total instrucciones (aprox): ' + this.stats.instrucciones);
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
        return new ArmBackend(tac).generar();
    }

    const api = { generar };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.BackendArm = api;

})(typeof window !== 'undefined' ? window : globalThis);