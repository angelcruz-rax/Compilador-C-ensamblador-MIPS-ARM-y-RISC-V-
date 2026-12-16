// =============================================================
// lexer.js — Análisis léxico del subconjunto C-Sub
// Fase 2 del compilador WYROK
//
// API pública:
//   window.Lexer.lex(source) → Array<Token>
//   Token = { type, value, line, col }
//   type ∈ { 'KEYWORD', 'IDENT', 'INT', 'OP', 'DELIM', 'EOF' }
//
// Lanza Error con { line, col } en el mensaje ante cualquier
// carácter inválido, literal mal formado o comentario sin cerrar.
// =============================================================

(function (global) {
    'use strict';

    // ---- Palabras reservadas del subconjunto C-Sub ----
    const KEYWORDS = new Set([
        'int', 'void',
        'if', 'else',
        'while', 'for',
        'break', 'continue',
        'return'
    ]);

    // ---- Operadores ----
    // Se comprueban por longitud (longest match): 3 → 2 → 1
    const OPS_3 = new Set(['<<=', '>>=']);
    const OPS_2 = new Set([
        '<<', '>>', '<=', '>=', '==', '!=', '&&', '||',
        '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='
    ]);
    const OPS_1 = new Set([
        '+', '-', '*', '/', '%',
        '<', '>', '&', '|', '^', '!', '~', '='
    ]);

    // ---- Delimitadores ----
    const DELIMS = new Set(['(', ')', '{', '}', '[', ']', ';', ',']);

    // ---- Helpers de caracteres ----
    const isDigit    = (c) => c >= '0' && c <= '9';
    const isHexDigit = (c) => isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    const isAlpha    = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
    const isIdentCh  = (c) => isAlpha(c) || isDigit(c);

    // ---- Lexer principal ----
    function lex(source) {
        const tokens = [];
        let i = 0;
        const n = source.length;
        let line = 1;
        let col = 1;

        function push(type, value, sLine, sCol) {
            tokens.push({ type, value, line: sLine, col: sCol });
        }
        function advance() {
            const c = source[i++];
            if (c === '\n') { line++; col = 1; }
            else { col++; }
            return c;
        }
        function err(msg, l, c) {
            throw new Error(`${msg} (línea ${l}, col ${c})`);
        }

        while (i < n) {
            const c = source[i];
            const sLine = line;
            const sCol = col;

            // --- Espacios en blanco ---
            if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
                advance();
                continue;
            }

            // --- Comentario de línea // ---
            if (c === '/' && source[i + 1] === '/') {
                while (i < n && source[i] !== '\n') advance();
                continue;
            }

            // --- Comentario de bloque /* ... */ ---
            if (c === '/' && source[i + 1] === '*') {
                advance(); advance(); // consume /*
                let closed = false;
                while (i < n) {
                    if (source[i] === '*' && source[i + 1] === '/') {
                        advance(); advance();
                        closed = true;
                        break;
                    }
                    advance();
                }
                if (!closed) err('Comentario de bloque sin cerrar', sLine, sCol);
                continue;
            }

            // --- Literal entero (decimal o hexadecimal) ---
            if (isDigit(c)) {
                let value = '';
                if (c === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
                    value += advance(); // 0
                    value += advance(); // x/X
                    if (!isHexDigit(source[i])) {
                        err('Literal hexadecimal inválido (falta dígito tras 0x)', sLine, sCol);
                    }
                    while (i < n && isHexDigit(source[i])) value += advance();
                } else {
                    while (i < n && isDigit(source[i])) value += advance();
                }
                push('INT', value, sLine, sCol);
                continue;
            }

            // --- Identificador o palabra reservada ---
            if (isAlpha(c)) {
                let value = '';
                while (i < n && isIdentCh(source[i])) value += advance();
                push(KEYWORDS.has(value) ? 'KEYWORD' : 'IDENT', value, sLine, sCol);
                continue;
            }

            // --- Operadores (longest match) ---
            const s3 = source.substr(i, 3);
            if (OPS_3.has(s3)) {
                advance(); advance(); advance();
                push('OP', s3, sLine, sCol);
                continue;
            }
            const s2 = source.substr(i, 2);
            if (OPS_2.has(s2)) {
                advance(); advance();
                push('OP', s2, sLine, sCol);
                continue;
            }
            if (OPS_1.has(c)) {
                advance();
                push('OP', c, sLine, sCol);
                continue;
            }

            // --- Delimitadores ---
            if (DELIMS.has(c)) {
                advance();
                push('DELIM', c, sLine, sCol);
                continue;
            }

            // --- Carácter no reconocido ---
            err(`Carácter inesperado '${c}'`, sLine, sCol);
        }

        push('EOF', '', line, col);
        return tokens;
    }

    // ---- Utilidad: pretty-print de tokens (útil para debug) ----
    function formatear(tokens) {
        return tokens.map(t => {
            const loc = `[${String(t.line).padStart(3)}:${String(t.col).padStart(3)}]`;
            return `${loc} ${t.type.padEnd(7)} ${JSON.stringify(t.value)}`;
        }).join('\n');
    }

    // ---- Exportar (browser + Node) ----
    const api = { lex, formatear, KEYWORDS };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.Lexer = api;

})(typeof window !== 'undefined' ? window : globalThis);