# Compilador Web de C a RISC-V, MIPS y ARM

Compilador web desarrollado en JavaScript que traduce un subconjunto de C
a tres arquitecturas: RISC-V, MIPS y ARM. Para RISC-V genera además el
archivo de memoria `ProgramaPkg` en VHDL, compatible con un procesador
segmentado diseñado en Active-HDL.

## Flujo de compilación

    Código C
       |
       v
    +-------------------------+
    |  Front-end compartido   |
    |  Lexer -> Parser -> AST |
    |       -> Código 3AC     |
    +-------------------------+
       |
       +--> Back-end RISC-V --> .asm + ProgramaPkg (VHDL)
       +--> Back-end MIPS   --> .asm
       +--> Back-end ARM    --> .asm

El usuario selecciona la arquitectura destino en la interfaz web y se
ejecuta únicamente el back-end correspondiente. Los tres back-ends
consumen el mismo código intermedio de tres direcciones producido por
el front-end.

## Características

- Interfaz web con área de texto para código C, selector de arquitectura,
  visualización de resultados y botones de descarga.
- Front-end único: análisis léxico, parser descendente recursivo y
  generación de código intermedio de tres direcciones (temporales y
  etiquetas).
- Back-ends independientes con tablas de traducción propias.
- Back-end RISC-V validado contra el VHDL de un procesador segmentado
  diseñado en Active-HDL (conjunto de instrucciones efectivo, codificación,
  riesgos del pipeline, memoria y banco de registros).
- Generación de ensamblador legible (.asm) y de ProgramaPkg.vhd (1024
  palabras con relleno de nop) únicamente para RISC-V.
- Subconjunto de C acotado a las capacidades del hardware RISC-V.

## Estructura del proyecto

    .
    ├── index.html
    ├── css/
    │   └── styles.css          estilos de la interfaz
    ├── js/
    │   ├── lexer.js            análisis léxico
    │   ├── parser.js           parser descendente recursivo -> AST
    │   ├── tac.js              generador de código intermedio (3AC)
    │   ├── backend-riscv.js    RISC-V -> .asm + ProgramaPkg (VHDL)
    │   ├── backend-mips.js     MIPS32 -> .asm
    │   ├── backend-arm.js      ARM32  -> .asm
    │   └── app.js              interfaz de usuario y orquestación
    ├── fonts/
    │   ├── Orbitron/
    │   └── Rajdhani/
    └── README.md

## Uso

### En línea

Abrir la dirección publicada mediante GitHub Pages.

### En local

El proyecto es un sitio estático. Basta con clonar el repositorio y abrir
`index.html` en un navegador:

    git clone https://github.com/angelcruz-rax/Compilador-C-ensamblador-MIPS-ARM-y-RISC-V-.git
    cd Compilador-C-ensamblador-MIPS-ARM-y-RISC-V-
    # abrir index.html en el navegador

## Subconjunto de C soportado (C-Sub v1)

Tipos: únicamente `int` (32 bits con signo) y `void` para `main`.

Declaraciones:

    int x;
    int x = expr;
    int arr[10];          // arreglo unidimensional, tamaño constante

Expresiones: paréntesis, indexación `arr[i]`, unarios `- ! ~`,
`+ -`, `<< >>`, `< <= > >=`, `== !=`, `& ^ |`, `&& ||`, y asignaciones
`= += -= &= |= ^= <<= >>=`.

Sentencias: expresión suelta, bloque `{...}`, `if/else`, `while`, `for`,
`break`, `continue`, `return expr;`.

No soportado: funciones (excepto `main`), llamadas a función,
`printf/scanf`, cadenas, punteros, `sizeof`, casts, preprocesador,
arreglos multidimensionales, inicialización de arreglos con `{...}` y
los operadores `* / %` en expresiones (la ALU RISC-V no implementa
multiplicación ni división).

## Restricciones del hardware RISC-V

El back-end RISC-V se desarrolló contra el diseño VHDL de un procesador
segmentado en Active-HDL. El compilador respeta las siguientes
restricciones:

- Conjunto de instrucciones efectivo: R/I/L/S/B (`add` a `andi`, `lw`,
  `sw`, `beq` a `bgeu`). Sin `jal/jalr`, sin `lui/auipc`, sin
  `mul/div/rem`, sin llamadas al sistema.
- ROM de instrucciones: 1024 palabras (PC de 0x000 a 0xFFC), con relleno
  de `nop` (0x00000013).
- RAM de datos: 1024 palabras (de 0x000 a 0xFFC), alineación a 4 bytes.
- Banco de registros: `x0` fijo a 0; `x28 = 0xDEADBEEF` y
  `x29 = 0xCAFEBABE` son constantes de hardware y nunca se usan como
  destino; las variables locales se asignan a `x8`–`x27`.
- Riesgos del pipeline resueltos por hardware (forwarding, un ciclo de
  espera por load-use y dos ciclos de descarte por salto tomado). El
  ensamblador no emite `nop` defensivos.
- Terminación del programa: `beq x0, x0, 0` (bucle infinito) al final
  del programa.

## Estado del proyecto

- [x] Subconjunto de C definido (C-Sub v1)
- [x] Lexer
- [x] Parser descendente recursivo -> AST
- [x] Generador de código intermedio (3AC)
- [x] Back-end RISC-V + ProgramaPkg
- [x] Back-end MIPS32
- [x] Back-end ARM32
- [x] Interfaz web y descargas
- [x] Despliegue en GitHub Pages

## Notas de desarrollo

Este proyecto se desarrolló como trabajo universitario con el apoyo de un
asistente de inteligencia artificial (Claude, de Anthropic) para la
generación y revisión de código, la validación del encoding de
instrucciones contra el VHDL del procesador y la redacción de
documentación técnica. La definición de requisitos, el diseño del
procesador destino en Active-HDL, la validación en simulación, la
organización del proyecto y las decisiones de arquitectura del
compilador fueron responsabilidad del autor.

## Autor

Luis Angel Reyes Cruz — 502 B  
Universidad Tecnológica de la Mixteca

## Licencia

Proyecto académico. Sin licencia explícita.