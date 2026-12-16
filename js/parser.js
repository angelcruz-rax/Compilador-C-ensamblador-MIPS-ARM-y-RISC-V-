// =============================================================
// parser.js — Parser descendente recursivo (C-Sub → AST)
// Fase 3 del compilador
//
// API pública:
//   window.Parser.parse(tokens) → AST (Program)
//   window.Parser.formatear(ast) → string legible (debug)
//
// Lanza Error con línea/columna ante cualquier error sintáctico
// o construcción fuera del subconjunto C-Sub v1.
// =============================================================

(function (global) {
    'use strict';

    // ---- Operadores permitidos ----
    const ASSIGN_OPS = new Set(['=', '+=', '-=', '&=', '|=', '^=', '<<=', '>>=']);
    const UNSUPPORTED_ASSIGN = new Set(['*=', '/=', '%=']);
    const REL_OPS    = new Set(['<', '<=', '>', '>=']);
    const EQ_OPS     = new Set(['==', '!=']);
    const SHIFT_OPS  = new Set(['<<', '>>']);
    const ADD_OPS    = new Set(['+', '-']);
    const MUL_OPS    = new Set(['*', '/', '%']);
    const UNARY_OPS  = new Set(['-', '!', '~']);

    // ============================================================
    // Clase Parser
    // ============================================================
    class Parser {
        constructor(tokens) {
            this.tokens = tokens;
            this.pos = 0;
            this.labelCount = 0; // no se usa aquí; labels van en 3AC
        }

        // ---- Helpers de tokens ----
        peek(offset = 0) {
            return this.tokens[this.pos + offset] || this.tokens[this.tokens.length - 1];
        }
        advance() {
            return this.tokens[this.pos++];
        }
        check(type, value) {
            const t = this.peek();
            if (t.type !== type) return false;
            return value === undefined || t.value === value;
        }
        match(type, value) {
            if (this.check(type, value)) return this.advance();
            return null;
        }
        expect(type, value, msg) {
            const t = this.peek();
            if (t.type === type && (value === undefined || t.value === value)) {
                return this.advance();
            }
            const esperado = value !== undefined ? `'${value}'` : type;
            this.error(msg || `Se esperaba ${esperado}, se encontró '${t.value || 'EOF'}'`, t);
        }
        error(msg, token) {
            const t = token || this.peek();
            throw new Error(`Parser: ${msg} (línea ${t.line}, col ${t.col})`);
        }
        isEOF() {
            return this.peek().type === 'EOF';
        }

        // ============================================================
        // Programa: secuencia de declaraciones globales y la función main
        // ============================================================
        parseProgram() {
        const items = [];
        let mainFunc = null;
        let hayCodigoSuelto = false;
        while (!this.isEOF()) {
            const t = this.peek();
            if (t.type === 'KEYWORD' && (t.value === 'int' || t.value === 'void')) {
                const next = this.peek(1);
                const after = this.peek(2);
                if (next.type === 'IDENT' && after && after.type === 'DELIM' && after.value === '(') {
                    const fn = this.parseFunction();
                    if (fn.name !== 'main') {
                        this.error(`Solo se permite la función 'main' en C-Sub (se encontró '${fn.name}')`, t);
                    }
                    if (mainFunc) {
                        this.error(`La función 'main' ya fue definida anteriormente`, t);
                    }
                    mainFunc = fn;
                } else {
                    if (t.value === 'void') {
                        this.error(`'void' no puede usarse para declarar variables`, t);
                    }
                    const decls = this.parseDeclaration(true);
                    items.push(...decls);
                }
            } else {
                // Sentencia suelta o código de script (sin main explícito)
                hayCodigoSuelto = true;
                items.push(this.parseStatement());
            }
        }
        if (mainFunc && hayCodigoSuelto) {
            this.error(`Hay sentencias sueltas fuera de 'main'`, this.peek());
        }
        // Modo main implícito: si no hay función main(), envolvemos todo
        if (!mainFunc) {
            mainFunc = {
                type: 'FuncDecl',
                returnType: 'int',
                name: 'main',
                params: [],
                body: { type: 'Block', statements: items }
            };
            return { type: 'Program', globals: [], main: mainFunc };
        }
        return { type: 'Program', globals: items, main: mainFunc };
    }

        // ============================================================
        // Función: tipo nombre ( [void] ) { body }
        // ============================================================
        parseFunction() {
            const retTypeTok = this.advance(); // int | void
            const nameTok    = this.expect('IDENT', undefined, 'Se esperaba nombre de función');
            this.expect('DELIM', '(', "Se esperaba '(' después del nombre de función");

            // Parámetros: permitimos vacío o 'void'
            if (!this.check('DELIM', ')')) {
                if (this.check('KEYWORD', 'void') && this.peek(1).type === 'DELIM' && this.peek(1).value === ')') {
                    this.advance(); // consume 'void'
                } else {
                    this.error(`main no recibe parámetros en C-Sub v1`, this.peek());
                }
            }
            this.expect('DELIM', ')', "Se esperaba ')' tras los parámetros");

            const body = this.parseBlock();

            return {
                type: 'FuncDecl',
                returnType: retTypeTok.value,   // 'int' | 'void'
                name: nameTok.value,
                params: [],                     // siempre vacío en C-Sub v1
                body
            };
        }

        // ============================================================
        // Bloque: { (declaración | sentencia)* }
        // ============================================================
        parseBlock() {
            this.expect('DELIM', '{', "Se esperaba '{' para iniciar bloque");
            const statements = [];

            while (!this.check('DELIM', '}') && !this.isEOF()) {
                if (this.check('KEYWORD', 'int')) {
                    const decls = this.parseDeclaration(true);
                    statements.push(...decls);
                } else if (this.check('KEYWORD', 'void')) {
                    this.error("'void' no es un tipo válido para variables", this.peek());
                } else {
                    statements.push(this.parseStatement());
                }
            }

            this.expect('DELIM', '}', "Se esperaba '}' para cerrar bloque");
            return { type: 'Block', statements };
        }

        // ============================================================
        // Declaración: int a, b = 2, arr[10];
        // (consumeSemicolon=false se usa dentro de for-init)
        // ============================================================
        parseDeclaration(consumeSemicolon = true) {
            const typeTok = this.expect('KEYWORD', 'int', "Se esperaba 'int'");
            const decls = [];

            do {
                const nameTok = this.expect('IDENT', undefined, 'Se esperaba nombre de variable');
                if (this.check('DELIM', '[')) {
                    // Arreglo 1D: int arr[N];
                    this.advance(); // [
                    const sizeTok = this.expect('INT', undefined, 'Se esperaba tamaño constante del arreglo');
                    const size = Number(sizeTok.value);
                    if (!Number.isInteger(size) || size <= 0) {
                        this.error(`Tamaño de arreglo inválido '${sizeTok.value}' (debe ser entero positivo)`, sizeTok);
                    }
                    this.expect('DELIM', ']', "Se esperaba ']' tras el tamaño del arreglo");
                    if (this.check('OP', '=')) {
                        this.error(`La inicialización de arreglos no está soportada en C-Sub v1`, this.peek());
                    }
                    decls.push({
                        type: 'ArrayDecl',
                        elemType: 'int',
                        name: nameTok.value,
                        size
                    });
                } else {
                    // Variable simple: int x [= expr];
                    let init = null;
                    if (this.match('OP', '=')) {
                        init = this.parseExpression();
                    }
                    decls.push({
                        type: 'VarDecl',
                        kind: 'int',
                        name: nameTok.value,
                        init
                    });
                }
            } while (this.match('DELIM', ','));

            if (consumeSemicolon) {
                this.expect('DELIM', ';', "Se esperaba ';' al final de la declaración");
            }
            return decls;
        }

        // ============================================================
        // Sentencias
        // ============================================================
        parseStatement() {
            const t = this.peek();

            if (t.type === 'DELIM' && t.value === '{') {
                return this.parseBlock();
            }
            if (t.type === 'DELIM' && t.value === ';') {
                this.advance();
                return { type: 'EmptyStmt' };
            }
            if (t.type === 'KEYWORD') {
                switch (t.value) {
                    case 'if':       return this.parseIf();
                    case 'while':    return this.parseWhile();
                    case 'for':      return this.parseFor();
                    case 'break':    return this.parseBreak();
                    case 'continue': return this.parseContinue();
                    case 'return':   return this.parseReturn();
                }
            }
            // Expresión suelta
            const expr = this.parseExpression();
            this.expect('DELIM', ';', "Se esperaba ';' tras la expresión");
            return { type: 'ExprStmt', expression: expr };
        }

        parseIf() {
            this.expect('KEYWORD', 'if');
            this.expect('DELIM', '(', "Se esperaba '(' tras 'if'");
            const condition = this.parseExpression();
            this.expect('DELIM', ')', "Se esperaba ')' tras la condición de 'if'");
            const thenBranch = this.parseStatement();
            let elseBranch = null;
            if (this.match('KEYWORD', 'else')) {
                elseBranch = this.parseStatement();
            }
            return { type: 'IfStmt', condition, thenBranch, elseBranch };
        }

        parseWhile() {
            this.expect('KEYWORD', 'while');
            this.expect('DELIM', '(', "Se esperaba '(' tras 'while'");
            const condition = this.parseExpression();
            this.expect('DELIM', ')', "Se esperaba ')' tras la condición de 'while'");
            const body = this.parseStatement();
            return { type: 'WhileStmt', condition, body };
        }

        parseFor() {
            this.expect('KEYWORD', 'for');
            this.expect('DELIM', '(', "Se esperaba '(' tras 'for'");

            // --- init ---
            let init = null;
            if (this.check('DELIM', ';')) {
                // vacío
            } else if (this.check('KEYWORD', 'int')) {
                // declaración sin consumir ';'
                const decls = this.parseDeclaration(false);
                init = decls.length === 1 ? decls[0] : { type: 'DeclList', declarations: decls };
            } else {
                const expr = this.parseExpression();
                init = { type: 'ExprStmt', expression: expr };
            }
            this.expect('DELIM', ';', "Se esperaba ';' tras el init de 'for'");

            // --- cond ---
            let condition = null;
            if (!this.check('DELIM', ';')) {
                condition = this.parseExpression();
            }
            this.expect('DELIM', ';', "Se esperaba ';' tras la condición de 'for'");

            // --- update ---
            let update = null;
            if (!this.check('DELIM', ')')) {
                update = this.parseExpression();
            }
            this.expect('DELIM', ')', "Se esperaba ')' tras el encabezado de 'for'");

            const body = this.parseStatement();
            return { type: 'ForStmt', init, condition, update, body };
        }

        parseBreak() {
            this.expect('KEYWORD', 'break');
            this.expect('DELIM', ';', "Se esperaba ';' tras 'break'");
            return { type: 'BreakStmt' };
        }

        parseContinue() {
            this.expect('KEYWORD', 'continue');
            this.expect('DELIM', ';', "Se esperaba ';' tras 'continue'");
            return { type: 'ContinueStmt' };
        }

        parseReturn() {
            this.expect('KEYWORD', 'return');
            let value = null;
            if (!this.check('DELIM', ';')) {
                value = this.parseExpression();
            }
            this.expect('DELIM', ';', "Se esperaba ';' tras 'return'");
            return { type: 'ReturnStmt', value };
        }

        // ============================================================
        // Expresiones (por precedencia, de menor a mayor)
        // ============================================================
        parseExpression() {
            return this.parseAssignment();
        }

        parseAssignment() {
            const left = this.parseLogicalOr();

            const t = this.peek();
            if (t.type === 'OP') {
                if (UNSUPPORTED_ASSIGN.has(t.value)) {
                    this.error(`Operador '${t.value}' no soportado en C-Sub v1 (sin mul/div en el hardware)`, t);
                }
                if (ASSIGN_OPS.has(t.value)) {
                    if (left.type !== 'Identifier' && left.type !== 'ArrayAccess') {
                        this.error(`El lado izquierdo de '${t.value}' debe ser una variable o arreglo`, t);
                    }
                    this.advance();
                    const right = this.parseAssignment(); // right-assoc
                    return {
                        type: 'AssignExpr',
                        operator: t.value,
                        target: left,
                        value: right
                    };
                }
            }
            return left;
        }

        parseLogicalOr() {
            let left = this.parseLogicalAnd();
            while (this.check('OP', '||')) {
                const op = this.advance().value;
                const right = this.parseLogicalAnd();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseLogicalAnd() {
            let left = this.parseBitOr();
            while (this.check('OP', '&&')) {
                const op = this.advance().value;
                const right = this.parseBitOr();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseBitOr() {
            let left = this.parseBitXor();
            while (this.check('OP', '|')) {
                const op = this.advance().value;
                const right = this.parseBitXor();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseBitXor() {
            let left = this.parseBitAnd();
            while (this.check('OP', '^')) {
                const op = this.advance().value;
                const right = this.parseBitAnd();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseBitAnd() {
            let left = this.parseEquality();
            while (this.check('OP', '&')) {
                const op = this.advance().value;
                const right = this.parseEquality();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseEquality() {
            let left = this.parseRelational();
            while (this.check('OP', '==') || this.check('OP', '!=')) {
                const op = this.advance().value;
                const right = this.parseRelational();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseRelational() {
            let left = this.parseShift();
            while (this.check('OP', '<') || this.check('OP', '<=') ||
                   this.check('OP', '>') || this.check('OP', '>=')) {
                const op = this.advance().value;
                const right = this.parseShift();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseShift() {
            let left = this.parseAdditive();
            while (this.check('OP', '<<') || this.check('OP', '>>')) {
                const op = this.advance().value;
                const right = this.parseAdditive();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseAdditive() {
            let left = this.parseMultiplicative();
            while (this.check('OP', '+') || this.check('OP', '-')) {
                const op = this.advance().value;
                const right = this.parseMultiplicative();
                left = { type: 'BinaryExpr', operator: op, left, right };
            }
            return left;
        }

        parseMultiplicative() {
            let left = this.parseUnary();
            while (this.check('OP', '*') || this.check('OP', '/') || this.check('OP', '%')) {
                const t = this.peek();
                this.error(`Operador '${t.value}' no soportado en C-Sub v1 (la ALU no implementa mul/div)`, t);
            }
            return left;
        }

        parseUnary() {
            const t = this.peek();
            if (t.type === 'OP' && UNARY_OPS.has(t.value)) {
                this.advance();
                const argument = this.parseUnary();
                return { type: 'UnaryExpr', operator: t.value, argument };
            }
            return this.parsePrimary();
        }

        parsePrimary() {
            const t = this.peek();

            // Literal entero
            if (t.type === 'INT') {
                this.advance();
                return { type: 'IntLit', value: Number(t.value), raw: t.value };
            }

            // Identificador o acceso a arreglo
            if (t.type === 'IDENT') {
                this.advance();
                if (this.check('DELIM', '[')) {
                    this.advance();
                    const index = this.parseExpression();
                    this.expect('DELIM', ']', "Se esperaba ']' en acceso a arreglo");
                    return { type: 'ArrayAccess', array: t.value, index };
                }
                return { type: 'Identifier', name: t.value };
            }

            // Paréntesis
            if (t.type === 'DELIM' && t.value === '(') {
                this.advance();
                const expr = this.parseExpression();
                this.expect('DELIM', ')', "Se esperaba ')' para cerrar paréntesis");
                return expr;
            }

            this.error(`Expresión inválida: se encontró '${t.value || 'EOF'}'`, t);
        }
    }

    // ============================================================
    // Utilidades de formato para debug
    // ============================================================
    function formatear(ast) {
        return JSON.stringify(ast, null, 2);
    }

    function parse(tokens) {
        const p = new Parser(tokens);
        return p.parseProgram();
    }

    // ---- Exportar ----
    const api = { parse, formatear, Parser };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.Parser = api;

})(typeof window !== 'undefined' ? window : globalThis);