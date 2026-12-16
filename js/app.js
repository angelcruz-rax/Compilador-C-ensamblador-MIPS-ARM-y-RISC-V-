// =============================================================
// app.js — interfaz del compilador
// Fase 7: pipeline completo (RISC-V / MIPS / ARM)
// =============================================================

(function () {
    'use strict';

    const textarea      = document.getElementById('codigo-c');
    const selector      = document.getElementById('arquitectura');
    const btnCompilar   = document.getElementById('btn-compilar');

    const tabAsm        = document.querySelector('.tab[data-tab="asm"]');
    const tabVhdl       = document.getElementById('tab-vhdl');
    const salidaAsm     = document.getElementById('salida-asm');
    const salidaVhdl    = document.getElementById('salida-vhdl');

    const btnDlAsm      = document.getElementById('btn-descargar-asm');
    const btnDlVhdl     = document.getElementById('btn-descargar-vhdl');

    let ultimoAsm  = null;
    let ultimoVhdl = null;
    let ultimaArq  = null;

    function actualizarVisibilidadVhdl() {
        const esRiscv = selector.value === 'riscv';
        tabVhdl.classList.toggle('oculto', !esRiscv);
        btnDlVhdl.classList.toggle('oculto', !esRiscv);
        if (!esRiscv && tabVhdl.classList.contains('activo')) activarTab('asm');
    }
    selector.addEventListener('change', actualizarVisibilidadVhdl);

    function activarTab(nombre) {
        const esAsm = nombre === 'asm';
        tabAsm.classList.toggle('activo',  esAsm);
        tabVhdl.classList.toggle('activo', !esAsm);
        salidaAsm.classList.toggle('oculto',  !esAsm);
        salidaVhdl.classList.toggle('oculto', esAsm);
    }
    tabAsm.addEventListener('click',  () => activarTab('asm'));
    tabVhdl.addEventListener('click', () => activarTab('vhdl'));

    function mostrarSalida(tAsm, tVhdl) {
        salidaAsm.textContent  = tAsm;
        salidaVhdl.textContent = tVhdl || tAsm;
    }
    function mostrarError(msg) {
        mostrarSalida(`; ERROR: ${msg}`, `-- ERROR: ${msg}`);
        btnDlAsm.disabled  = true;
        btnDlVhdl.disabled = true;
        ultimoAsm = ultimoVhdl = null;
    }

    // ---- Compilar ----
    btnCompilar.addEventListener('click', () => {
        const codigoC = textarea.value;
        const arq     = selector.value;

        if (!codigoC.trim()) {
            mostrarError('El área de código C está vacía.');
            return;
        }

        let tokens, ast, tac;
        try { tokens = window.Lexer.lex(codigoC); }
        catch (e) { mostrarError('Lexer → ' + e.message); return; }

        try { ast = window.Parser.parse(tokens); }
        catch (e) { mostrarError('Parser → ' + e.message); return; }

        try { tac = window.TAC.generar(ast); }
        catch (e) { mostrarError('TAC → ' + e.message); return; }

        try {
            if (arq === 'riscv') {
                const res = window.BackendRiscv.generar(tac);
                salidaAsm.textContent  = res.asm;
                salidaVhdl.textContent = res.vhdl;
                ultimoAsm  = res.asm;
                ultimoVhdl = res.vhdl;
                ultimaArq  = 'riscv';
                btnDlAsm.disabled  = false;
                btnDlVhdl.disabled = false;
            } else if (arq === 'mips') {
                const res = window.BackendMips.generar(tac);
                salidaAsm.textContent  = res.asm;
                salidaVhdl.textContent = '-- MIPS no genera ProgramaPkg (solo RISC-V).';
                ultimoAsm  = res.asm;
                ultimoVhdl = null;
                ultimaArq  = 'mips';
                btnDlAsm.disabled  = false;
                btnDlVhdl.disabled = true;
            } else if (arq === 'arm') {
                const res = window.BackendArm.generar(tac);
                salidaAsm.textContent  = res.asm;
                salidaVhdl.textContent = '-- ARM no genera ProgramaPkg (solo RISC-V).';
                ultimoAsm  = res.asm;
                ultimoVhdl = null;
                ultimaArq  = 'arm';
                btnDlAsm.disabled  = false;
                btnDlVhdl.disabled = true;
            }
            activarTab('asm');
        } catch (e) {
            mostrarError(`Backend ${arq.toUpperCase()} → ` + e.message);
        }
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

    actualizarVisibilidadVhdl();
})();