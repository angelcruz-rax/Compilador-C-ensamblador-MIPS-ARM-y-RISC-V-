// =============================================================
// tac.js — Generador de Código Intermedio de 3 Direcciones (3AC)
// Fase 4 del compilador
//
// API pública:
//   window.TAC.generar(ast)   → { code: Array<Instr>, symbols: Array<Sym> }
//   window.TAC.formatear(res) → string legible (debug / UI)
//
// Formato de instrucciones (contrato C-Sub v1):
//   { op:'bin',     dst, a, bop, b }
//   { op:'un',      dst, uop, a }
//   { op:'copy',    dst, src }
//   { op:'goto',    label }
//   { op:'ifFalse', cond, label }
//   { op:'label',   label }
//   { op:'load',    dst, arr, idx }
//   { op:'store',   arr, idx, src }
//   { op:'return',  src|null }
// =============================================================

(function (global) {
    'use strict';

    // Mapa de operadores compuestos de asignación → operador binario
    const COMPOUND_TO_BIN = {
        '+=':  '+',
        '-=':  '-',
        '&=':  '&',
        '|=':  '|',
        '^=':  '^',
        '<<=': '<<',
        '>>=': '>>'
    };

    class TACGenerator {
        constructor() {
            this.code      = [];   // Array<Instr>
            this.symbols   = [];   // Array<{ name, kind, scope, storage, size? }>
            this.tempCount = 0;
            this.labelCount = 0;
            this.loopStack = [];   // { breakLabel, continueLabel }
        }

        nuevoTemp() { return 't' + (this.tempCount++); }
        nuevaLabel() { return 'L' + (this.labelCount++); }

        registrarSimbolo(sym) {
            // Evita duplicados por nombre
            if (this.symbols.some(s => s.name === sym.name)) return;
            this.symbols.push(sym);
        }

        emitir(instr) { this.code.push(instr); return instr; }

        // ============================================================
        // Programa
        // ============================================================
        generarPrograma(ast) {
            // 1. Declaraciones globales
            for (const decl of ast.globals) {
                this.registrarDeclaracion(decl, 'global', false);
            }
            // 2. Cuerpo de main (las declaraciones locales se registran dentro)
            this.generarStmt(ast.main.body);
            return { code: this.code, symbols: this.symbols };
        }

        // Registra VarDecl / ArrayDecl (y emite init si corresponde)
        registrarDeclaracion(decl, scope, emitirInit) {
            if (decl.type === 'ArrayDecl') {
                this.registrarSimbolo({
                    name: decl.name,
                    kind: 'array',
                    scope,
                    storage: 'ram',   // arreglos siempre en RAM
                    size: decl.size
                });
                return;
            }
            if (decl.type === 'VarDecl') {
                const storage = (scope === 'global') ? 'ram' : 'reg';
                this.registrarSimbolo({
                    name: decl.name,
                    kind: 'var',
                    scope,
                    storage
                });
                if (decl.init && emitirInit) {
                    const val = this.generarExpr(decl.init);
                    this.emitir({ op: 'copy', dst: decl.name, src: val });
                }
                return;
            }
            if (decl.type === 'DeclList') {
                for (const d of decl.declarations) {
                    this.registrarDeclaracion(d, scope, emitirInit);
                }
            }
        }

        // ============================================================
        // Sentencias
        // ============================================================
        generarStmt(node) {
            if (!node) return;

            switch (node.type) {
                case 'Block':
                    for (const s of node.statements) {
                        if (s.type === 'VarDecl' || s.type === 'ArrayDecl') {
                            this.registrarDeclaracion(s, 'local', true);
                        } else if (s.type === 'DeclList') {
                            this.registrarDeclaracion(s, 'local', true);
                        } else {
                            this.generarStmt(s);
                        }
                    }
                    return;

                case 'VarDecl':
                case 'ArrayDecl':
                case 'DeclList':
                    // Si aparece suelto (ej. init de for)
                    this.registrarDeclaracion(node, 'local', true);
                    return;

                case 'EmptyStmt':
                    return;

                case 'ExprStmt':
                    this.generarExpr(node.expression);
                    return;

                case 'IfStmt': {
                    const cond = this.generarExpr(node.condition);
                    if (node.elseBranch) {
                        const lElse = this.nuevaLabel();
                        const lEnd  = this.nuevaLabel();
                        this.emitir({ op: 'ifFalse', cond, label: lElse });
                        this.generarStmt(node.thenBranch);
                        this.emitir({ op: 'goto', label: lEnd });
                        this.emitir({ op: 'label', label: lElse });
                        this.generarStmt(node.elseBranch);
                        this.emitir({ op: 'label', label: lEnd });
                    } else {
                        const lEnd = this.nuevaLabel();
                        this.emitir({ op: 'ifFalse', cond, label: lEnd });
                        this.generarStmt(node.thenBranch);
                        this.emitir({ op: 'label', label: lEnd });
                    }
                    return;
                }

                case 'WhileStmt': {
                    const lStart = this.nuevaLabel();
                    const lEnd   = this.nuevaLabel();
                    this.emitir({ op: 'label', label: lStart });
                    const cond = this.generarExpr(node.condition);
                    this.emitir({ op: 'ifFalse', cond, label: lEnd });
                    this.loopStack.push({ breakLabel: lEnd, continueLabel: lStart });
                    this.generarStmt(node.body);
                    this.loopStack.pop();
                    this.emitir({ op: 'goto', label: lStart });
                    this.emitir({ op: 'label', label: lEnd });
                    return;
                }

                case 'ForStmt': {
                    // init
                    if (node.init) {
                        if (node.init.type === 'VarDecl' ||
                            node.init.type === 'ArrayDecl' ||
                            node.init.type === 'DeclList') {
                            this.registrarDeclaracion(node.init, 'local', true);
                        } else {
                            this.generarStmt(node.init);
                        }
                    }
                    const lCond   = this.nuevaLabel();
                    const lUpdate = this.nuevaLabel();
                    const lEnd    = this.nuevaLabel();

                    this.emitir({ op: 'label', label: lCond });
                    if (node.condition) {
                        const cond = this.generarExpr(node.condition);
                        this.emitir({ op: 'ifFalse', cond, label: lEnd });
                    }
                    this.loopStack.push({ breakLabel: lEnd, continueLabel: lUpdate });
                    this.generarStmt(node.body);
                    this.loopStack.pop();

                    this.emitir({ op: 'label', label: lUpdate });
                    if (node.update) {
                        this.generarExpr(node.update);
                    }
                    this.emitir({ op: 'goto', label: lCond });
                    this.emitir({ op: 'label', label: lEnd });
                    return;
                }

                case 'BreakStmt': {
                    if (this.loopStack.length === 0) {
                        throw new Error('TAC: break fuera de un ciclo');
                    }
                    this.emitir({ op: 'goto', label: this.loopStack[this.loopStack.length - 1].breakLabel });
                    return;
                }

                case 'ContinueStmt': {
                    if (this.loopStack.length === 0) {
                        throw new Error('TAC: continue fuera de un ciclo');
                    }
                    this.emitir({ op: 'goto', label: this.loopStack[this.loopStack.length - 1].continueLabel });
                    return;
                }

                case 'ReturnStmt': {
                    const src = node.value ? this.generarExpr(node.value) : null;
                    this.emitir({ op: 'return', src });
                    return;
                }

                default:
                    throw new Error(`TAC: sentencia no soportada '${node.type}'`);
            }
        }

        // ============================================================
        // Expresiones — devuelven el nombre de operando (temp, var o const)
        // ============================================================
        generarExpr(node) {
            if (!node) return '0';

            switch (node.type) {
                case 'IntLit':
                    return String(node.value);

                case 'Identifier':
                    return node.name;

                case 'ArrayAccess': {
                    const idx = this.generarExpr(node.index);
                    const tmp = this.nuevoTemp();
                    this.emitir({ op: 'load', dst: tmp, arr: node.array, idx });
                    return tmp;
                }

                case 'UnaryExpr': {
                    // Plegado de -literal → const negativa
                    if (node.operator === '-' && node.argument.type === 'IntLit') {
                        return String(-node.argument.value);
                    }
                    const a = this.generarExpr(node.argument);
                    const t = this.nuevoTemp();
                    this.emitir({ op: 'un', dst: t, uop: node.operator, a });
                    return t;
                }

                case 'BinaryExpr': {
                    const a = this.generarExpr(node.left);
                    const b = this.generarExpr(node.right);
                    const t = this.nuevoTemp();
                    this.emitir({ op: 'bin', dst: t, a, bop: node.operator, b });
                    return t;
                }

                case 'AssignExpr':
                    return this.generarAssign(node);

                default:
                    throw new Error(`TAC: expresión no soportada '${node.type}'`);
            }
        }

        generarAssign(node) {
            const op = node.operator;

            // --- Asignación simple '=' ---
            if (op === '=') {
                if (node.target.type === 'Identifier') {
                    const val = this.generarExpr(node.value);
                    this.emitir({ op: 'copy', dst: node.target.name, src: val });
                    return node.target.name;
                }
                if (node.target.type === 'ArrayAccess') {
                    const idx = this.generarExpr(node.target.index);
                    const val = this.generarExpr(node.value);
                    this.emitir({ op: 'store', arr: node.target.array, idx, src: val });
                    return val;
                }
                throw new Error('TAC: destino de asignación inválido');
            }

            // --- Asignación compuesta: +=, -=, &=, ... ---
            const binOp = COMPOUND_TO_BIN[op];
            if (!binOp) {
                throw new Error(`TAC: operador de asignación no soportado '${op}'`);
            }

            if (node.target.type === 'Identifier') {
                const name = node.target.name;
                const val  = this.generarExpr(node.value);
                const t    = this.nuevoTemp();
                this.emitir({ op: 'bin', dst: t, a: name, bop: binOp, b: val });
                this.emitir({ op: 'copy', dst: name, src: t });
                return name;
            }

            if (node.target.type === 'ArrayAccess') {
                const idx   = this.generarExpr(node.target.index);
                const curr  = this.nuevoTemp();
                this.emitir({ op: 'load', dst: curr, arr: node.target.array, idx });
                const val   = this.generarExpr(node.value);
                const res   = this.nuevoTemp();
                this.emitir({ op: 'bin', dst: res, a: curr, bop: binOp, b: val });
                this.emitir({ op: 'store', arr: node.target.array, idx, src: res });
                return res;
            }

            throw new Error('TAC: destino de asignación compuesta inválido');
        }
    }

    // ============================================================
    // API pública
    // ============================================================
    function generar(ast) {
        const g = new TACGenerator();
        return g.generarPrograma(ast);
    }

    // ---- Formateador legible ----
    function formatearInstr(ins) {
        switch (ins.op) {
            case 'bin':     return `${ins.dst} = ${ins.a} ${ins.bop} ${ins.b}`;
            case 'un':      return `${ins.dst} = ${ins.uop}${ins.a}`;
            case 'copy':    return `${ins.dst} = ${ins.src}`;
            case 'goto':    return `goto ${ins.label}`;
            case 'ifFalse': return `ifFalse ${ins.cond} goto ${ins.label}`;
            case 'label':   return `${ins.label}:`;
            case 'load':    return `${ins.dst} = ${ins.arr}[${ins.idx}]`;
            case 'store':   return `${ins.arr}[${ins.idx}] = ${ins.src}`;
            case 'return':  return ins.src ? `return ${ins.src}` : `return`;
            default:        return `/* ? ${JSON.stringify(ins)} */`;
        }
    }

    function formatear(resultado) {
        const { code, symbols } = resultado;
        const partes = [];

        // Cabecera de símbolos
        if (symbols.length > 0) {
            partes.push('; === Símbolos ===');
            for (const s of symbols) {
                const sizeStr = s.kind === 'array' ? `[${s.size}]` : '';
                partes.push(`; ${s.scope.padEnd(6)} ${s.kind.padEnd(5)} ${s.storage.padEnd(3)}  ${s.name}${sizeStr}`);
            }
            partes.push('');
        }

        // Código
        partes.push('; === 3AC ===');
        for (const ins of code) {
            partes.push(formatearInstr(ins));
        }
        return partes.join('\n');
    }

    // ---- Exportar ----
    const api = { generar, formatear, formatearInstr };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.TAC = api;

})(typeof window !== 'undefined' ? window : globalThis);