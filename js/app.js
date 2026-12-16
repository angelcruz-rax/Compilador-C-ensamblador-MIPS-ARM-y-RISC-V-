// =============================================================
// app.js — interacción de la interfaz del compilador WYROK
// Fase actual: análisis léxico (Lexer).
// Cuando exista el pipeline completo (Parser → 3AC → Back-end),
// se reemplaza el cuerpo de "compilar()" por:
//   const res = window.Compiler.compilar(codigoC, arq);
// =============================================================

(function () {
    'use strict';

    // ---- DOM ----
    const textarea      = document.getElementById('codigo-c');
    const selector      = document.getElementById('arquitectura');
    const btnCompilar   = document.getElementById('btn-compilar');

    const tabAsm        = document.querySelector('.tab[data-tab="asm"]');
    const tabVhdl       = document.getElementById('tab-vhdl');
    const salidaAsm     = document.getElementById('salida-asm');
    const salidaVhdl    = document.getElementById('salida-vhdl');

    const btnDlAsm      = document.getElementById('btn-descargar-asm');
    const btnDlVhdl     = document.getElementById('btn-descargar-vhdl');

    // ---- Estado ----
    let ultimoAsm  = null;
    let ultimoVhdl = null;
    let ultimaArq  = null;

    // ---- Visibilidad de la pestaña VHDL ----
    function actualizarVisibilidadVhdl() {
        const esRiscv = selector.value === 'riscv';
        tabVhdl.classList.toggle('oculto', !esRiscv);
        btnDlVhdl.classList.toggle('oculto', !esRiscv);
        if (!esRiscv && tabVhdl.classList.contains('activo')) activarTab('asm');
    }
    selector.addEventListener('change', actualizarVisibilidadVhdl);

    // ---- Pestañas ----
    function activarTab(nombre) {
        const esAsm = nombre === 'asm';
        tabAsm.classList.toggle('activo',  esAsm);
        tabVhdl.classList.toggle('activo', !esAsm);
        salidaAsm.classList.toggle('oculto',  !esAsm);
        salidaVhdl.classList.toggle('oculto', esAsm);
    }
    tabAsm.addEventListener('click',  () => activarTab('asm'));
    tabVhdl.addEventListener('click', () => activarTab('vhdl'));

    // ---- Helpers de salida ----
    function mostrarSalida(textoAsm, textoVhdl) {
        salidaAsm.textContent  = textoAsm;
        salidaVhdl.textContent = textoVhdl || textoAsm;
    }
    function mostrarError(msg) {
        mostrarSalida(`// ERROR: ${msg}`, `-- ERROR: ${msg}`);
        btnDlAsm.disabled  = true;
        btnDlVhdl.disabled = true;
        ultimoAsm = ultimoVhdl = null;
    }

    // ---- Compilar (fase 2: solo lexer) ----
    btnCompilar.addEventListener('click', () => {
        const codigoC = textarea.value;
        const arq     = selector.value;

        if (!codigoC.trim()) {
            mostrarError('El área de código C está vacía.');
            return;
        }

        let tokens;
        try {
            tokens = window.Lexer.lex(codigoC);
        } catch (e) {
            mostrarError('Lexer: ' + e.message);
            return;
        }

        const cabecera =
            `; ============================================\n` +
            `; WYROK — Fase 1: Análisis Léxico (Lexer)\n` +
            `; Arquitectura destino: ${arq.toUpperCase()}\n` +
            `; Tokens generados: ${tokens.length - 1}  (sin contar EOF)\n` +
            `; ============================================\n\n`;

        const cuerpo = window.Lexer.formatear(tokens);
        mostrarSalida(cabecera + cuerpo, '-- Fase 1 completada.\n-- El ProgramaPkg se generará cuando el back-end RISC-V esté listo.');

        // Todavía no hay archivos descargables (no hay .asm real ni VHDL)
        btnDlAsm.disabled  = true;
        btnDlVhdl.disabled = true;
        ultimoAsm  = null;
        ultimoVhdl = null;
        ultimaArq  = arq;
    });

    // ---- Descargas ----
    function descargarContenido(contenido, nombre, mime = 'text/plain') {
        const blob = new Blob([contenido], { type: mime });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href     = url;
        a.download = nombre;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
    btnDlAsm.addEventListener('click', () => {
        if (ultimoAsm) descargarContenido(ultimoAsm, `programa_${ultimaArq}.asm`);
    });
    btnDlVhdl.addEventListener('click', () => {
        if (ultimoVhdl) descargarContenido(ultimoVhdl, 'ProgramaPkg.vhd');
    });

    // ---- Init ----
    actualizarVisibilidadVhdl();
})();