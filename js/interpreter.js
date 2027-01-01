/*
 * Interpretador de um subconjunto de C, pensado para visualizar a memória.
 *
 * Suporta, uma linha por vez:
 *   - declarações: bool, char, short, int, long, float, double (signed/unsigned),
 *     ponteiros (int *p), arrays de uma dimensão (int v[3] = {1, 2, 3}),
 *     arrays de char inicializados com texto (char nome[] = "Ana")
 *   - atribuições (=, +=, -=, *=, /=, %=, &=, |=, ^=, <<=, >>=), ++ e --
 *   - expressões com operadores aritméticos, lógicos, bit a bit,
 *     comparações, casts, sizeof, & (endereço) e * (conteúdo)
 *   - saída: printf, puts e putchar; entrada: scanf
 *   - if, else if, else, while e for, com ou sem chaves, e blocos { } com escopo próprio
 *   - funções do usuário: uma chamada a uma função que ainda não existe faz a página pedir a
 *     função, escrita logo em seguida, acima da main (veja "funções")
 *     (a condição precisa ser um booleano: mais estrito que o C)
 *   - #include de math.h, string.h, stdlib.h e stdbool.h, que liberam as suas
 *     funções e constantes (bool, true e false só existem com a stdbool.h)
 *   - #define de constantes (#define MAX 100), em state.defines; macros com parâmetros, não
 *
 * O estado é um objeto simples: { vars: [...], nextAddr, out, in, term, libs, rng, ctl, dead,
 *   lines, code }.
 *   libs: as bibliotecas incluídas além da stdio.h, na ordem
 *   rng:  o estado do rand(), ou null se ainda não foi usado
 *   out:  tudo o que o programa já imprimiu
 *   in:   o que foi digitado e ainda não foi lido (o buffer do stdin)
 *   term: o terminal, em pedaços { k: 'out' | 'in', s }, na ordem em que apareceram
 *   ctl:  a pilha de blocos e ifs ainda abertos (veja "controle de fluxo")
 *   lines: quantas linhas já foram executadas
 *   code: os passos já digitados de um while ainda aberto, { st, line, indent }, para repeti-los
 *   dead: as variáveis de blocos e funções que já terminaram, { name, addr, end, fn? }, e os blocos
 *         liberados com free ({ freed: true }), para explicar ponteiros que sobraram. Os endereços
 *         deles não são reaproveitados.
 *   heapAddr: o próximo endereço livre do heap (veja "heap")
 *   funcs, pending, defs, order, stack: as funções do usuário (veja "funções")
 * runLine() nunca altera o estado recebido: devolve um novo estado, ou um erro.
 */
(function (root) {
  'use strict';

  class CError extends Error {
    constructor(message, col) {
      super(message);
      this.col = col;
    }
  }

  // ---------------------------------------------------------------- tipos

  const BASE = {
    bool: { size: 1, float: false, bits: 1 },
    char: { size: 1, float: false, bits: 8 },
    short: { size: 2, float: false, bits: 16 },
    int: { size: 4, float: false, bits: 32 },
    long: { size: 8, float: false, bits: 64 },
    float: { size: 4, float: true },
    double: { size: 8, float: true },
  };
  const POINTER_SIZE = 8;

  const TYPE_WORDS = new Set([
    'bool', '_Bool', 'char', 'short', 'int', 'long', 'float', 'double', 'unsigned', 'signed', 'const',
  ]);
  const KEYWORDS = new Set([
    ...TYPE_WORDS, 'void', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default',
    'break', 'continue', 'return', 'goto', 'struct', 'union', 'enum', 'typedef', 'static',
    'extern', 'register', 'volatile', 'sizeof', 'auto', 'true', 'false',
  ]);
  // ---------------------------------------------------------------- bibliotecas

  /** Bibliotecas que o usuário pode incluir; a stdio.h já vem incluída. */
  const EXTRA_LIBS = ['math.h', 'string.h', 'stdlib.h', 'stdbool.h'];

  const MATH1 = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, exp: Math.exp, exp2: (x) => 2 ** x, log: Math.log, log2: Math.log2,
    log10: Math.log10, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos,
    atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, fabs: Math.abs, floor: Math.floor,
    ceil: Math.ceil, trunc: Math.trunc,
    round: (x) => (x < 0 ? -Math.round(-x) : Math.round(x)), // metade se afasta do zero, como no C
  };
  const MATH2 = {
    pow: (x, y) => x ** y, atan2: Math.atan2, fmod: (x, y) => x % y, hypot: Math.hypot,
    fmin: Math.min, fmax: Math.max,
  };
  const STRING_FUNCS = ['strlen', 'strcpy', 'strncpy', 'strcat', 'strncat', 'strcmp', 'strncmp', 'strchr',
    'strrchr', 'strstr', 'memset', 'memcpy'];
  const STDLIB_FUNCS = ['abs', 'labs', 'atoi', 'atol', 'atof', 'rand', 'srand', 'malloc', 'calloc', 'realloc', 'free'];

  /** Função -> biblioteca onde ela está. */
  const FUNC_LIB = {};
  for (const f of ['printf', 'puts', 'putchar', 'scanf']) FUNC_LIB[f] = 'stdio.h';
  for (const f of [...Object.keys(MATH1), ...Object.keys(MATH2)]) FUNC_LIB[f] = 'math.h';
  for (const f of STRING_FUNCS) FUNC_LIB[f] = 'string.h';
  for (const f of STDLIB_FUNCS) FUNC_LIB[f] = 'stdlib.h';
  const NOT_YET = new Set(['exit', 'qsort', 'gets', 'fgets', 'getchar']);

  /** Lançado quando o scanf precisa de mais entrada do que a já digitada. */
  class NeedInput {}
  /** Lançado quando o programa chega ao fim do que já foi escrito de uma função: ele para ali. */
  class Suspend {}
  /** Lançado pelo return de uma função (ou pelo } do fim dela), com o valor devolvido. */
  class Return {
    constructor(value) { this.value = value; }
  }
  const CONTROL = new Set(['do', 'switch', 'case', 'default', 'break', 'continue', 'goto']);

  const INT_T = { base: 'int', unsigned: false, ptr: 0 };
  const LONG_T = { base: 'long', unsigned: false, ptr: 0 };
  const SIZE_T = { base: 'long', unsigned: true, ptr: 0 };
  const FLOAT_T = { base: 'float', unsigned: false, ptr: 0 };
  const DOUBLE_T = { base: 'double', unsigned: false, ptr: 0 };
  /** O que o malloc devolve: um endereço sem tipo, que só ganha um ao ser guardado num ponteiro. */
  const VOIDP_T = { base: 'void', unsigned: false, ptr: 1 };

  /** Constantes das bibliotecas: nome -> { lib, v, t }. */
  const CONSTS = {};
  const MATH_CONSTS = {
    M_PI: Math.PI, M_PI_2: Math.PI / 2, M_PI_4: Math.PI / 4, M_1_PI: 1 / Math.PI, M_2_PI: 2 / Math.PI,
    M_E: Math.E, M_LN2: Math.LN2, M_LN10: Math.LN10, M_LOG2E: Math.LOG2E, M_LOG10E: Math.LOG10E,
    M_SQRT2: Math.SQRT2, M_SQRT1_2: Math.SQRT1_2, HUGE_VAL: Infinity,
  };
  for (const [k, v] of Object.entries(MATH_CONSTS)) CONSTS[k] = { lib: 'math.h', v, t: DOUBLE_T };
  CONSTS.INFINITY = { lib: 'math.h', v: Infinity, t: FLOAT_T };
  CONSTS.NAN = { lib: 'math.h', v: NaN, t: FLOAT_T };
  CONSTS.RAND_MAX = { lib: 'stdlib.h', v: 2147483647, t: INT_T };
  CONSTS.EXIT_SUCCESS = { lib: 'stdlib.h', v: 0, t: INT_T };
  CONSTS.EXIT_FAILURE = { lib: 'stdlib.h', v: 1, t: INT_T };

  const includeHint = (lib) => `inclua antes com #include <${lib}>`;

  /*
   * Uma struct é o tipo { base: 'struct', struct: chave, sname, ptr }. A chave ('struct Ponto', ou o nome do
   * typedef numa struct sem nome) leva à definição em state.types; sname é o nome mostrado: o do typedef, se a struct tiver um.
   */
  const isStruct = (t) => t.base === 'struct' && t.ptr === 0;
  const isPtr = (t) => t.ptr > 0;
  const isFloatT = (t) => t.ptr === 0 && t.base !== 'struct' && BASE[t.base].float;
  /** O tamanho do tipo. O de uma struct está na definição dela, em s.types. */
  function sizeOf(t, s) {
    if (t.ptr > 0) return POINTER_SIZE;
    if (t.base === 'struct') return s.types[t.struct].size;
    return BASE[t.base].size;
  }
  /** O alinhamento: o endereço de uma variável do tipo é múltiplo dele. */
  function alignOf(t, s) {
    if (t.ptr > 0) return POINTER_SIZE;
    if (t.base === 'struct') return s.types[t.struct].align;
    return BASE[t.base].size;
  }
  // Um ponteiro para as linhas de uma matriz, como o parâmetro int m[][4], tem row: 4 (o número de colunas). No C,
  // o tipo é int (*)[4]; aqui, ele só serve para m[i][j] e m[i] (veja matrixBase).
  const withoutRow = ({ row, ...t }) => t;
  const pointee = (t) => ({ ...withoutRow(t), ptr: t.ptr - 1 });
  const pointerTo = (t) => ({ ...withoutRow(t), ptr: t.ptr + 1 });
  const sameType = (a, b) => a.base === b.base && a.ptr === b.ptr && a.struct === b.struct && (a.row || 0) === (b.row || 0);

  function typeName(t) {
    if (t.row) return `${typeName(pointee(t))} (*)[${t.row}]`;
    if (t.base === 'struct') return t.sname + '*'.repeat(t.ptr);
    return (t.unsigned ? 'unsigned ' : '') + t.base + '*'.repeat(t.ptr);
  }

  /** Converte um número para o que caberia de fato numa variável do tipo t. */
  function convert(v, t) {
    if (t.ptr > 0) return Math.trunc(v);
    const b = BASE[t.base];
    if (b.float) return t.base === 'float' ? Math.fround(v) : v;
    if (t.base === 'bool') return v === 0 ? 0 : 1; // usado pelo cast explícito (bool)x
    if (!Number.isFinite(v)) return 0;
    let n = Math.trunc(v);
    if (b.bits >= 64) return n; // simplificação: long sem estouro
    const mod = 2 ** b.bits;
    n = ((n % mod) + mod) % mod;
    if (!t.unsigned && n >= mod / 2) n -= mod;
    return n;
  }

  const RANK = { bool: 0, char: 0, short: 0, int: 1, long: 2 };

  /** Tipo resultante de uma operação aritmética entre a e b. */
  function arithType(a, b) {
    if (a.base === 'double' || b.base === 'double') return DOUBLE_T;
    if (a.base === 'float' || b.base === 'float') return FLOAT_T;
    const base = RANK[a.base] === 2 || RANK[b.base] === 2 ? 'long' : 'int';
    const r = RANK[base];
    const unsigned = (a.unsigned && RANK[a.base] >= r) || (b.unsigned && RANK[b.base] >= r);
    return { base, unsigned, ptr: 0 };
  }

  function promote(t) {
    if (isFloatT(t)) return t;
    return RANK[t.base] === 0 ? INT_T : t;
  }

  function hex(n) {
    return '0x' + n.toString(16);
  }

  // ---------------------------------------------------------------- léxico

  const PUNCT = [
    '<<=', '>>=', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '==', '!=', '<=',
    '>=', '&&', '||', '<<', '>>', '->', '+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|',
    '^', '~', '(', ')', '[', ']', '{', '}', ';', ',', '?', ':', '.',
  ];
  const ESC = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v' };

  function tokenize(src) {
    const toks = [];
    let i = 0;

    function escape() {
      const c = src[i + 1];
      if (c === undefined) throw new CError('barra invertida \\ sem continuação', i);
      if (!(c in ESC)) throw new CError(`sequência de escape desconhecida '\\${c}'`, i);
      i += 2;
      return ESC[c];
    }

    const closeLast = () => { // onde termina o último token
      const t = toks[toks.length - 1];
      if (t && t.end === undefined) t.end = i;
    };

    while (i < src.length) {
      closeLast();
      const c = src[i];
      const start = i;
      if (/\s/.test(c)) { i++; continue; }
      if (src.startsWith('//', i)) break;
      if (src.startsWith('/*', i)) {
        const end = src.indexOf('*/', i + 2);
        if (end < 0) throw new CError('comentário /* sem o */ de fechamento', i);
        i = end + 2;
        continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        const rest = src.slice(i);
        let m = /^0[xX][0-9a-fA-F]+[uUlL]*/.exec(rest);
        if (m) {
          toks.push({ k: 'num', v: parseInt(m[0].replace(/[uUlL]+$/, ''), 16), isFloat: false, pos: start });
          i += m[0].length;
          continue;
        }
        m = /^(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?([fFuUlL]*)/.exec(rest);
        const body = m[1] + (m[2] || '');
        toks.push({
          k: 'num',
          v: Number(body),
          isFloat: /[.eE]/.test(body),
          isF: /[fF]/.test(m[3]),
          pos: start,
        });
        i += m[0].length;
        if (/[A-Za-z_]/.test(src[i] || '')) throw new CError('número mal escrito', start);
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z_]\w*/.exec(src.slice(i));
        toks.push({ k: 'id', v: m[0], pos: start });
        i += m[0].length;
        continue;
      }
      if (c === "'") {
        i++;
        let ch;
        if (src[i] === '\\') ch = escape();
        else if (src[i] === undefined || src[i] === "'") throw new CError("caractere vazio ''", start);
        else ch = src[i++];
        if (src[i] !== "'") throw new CError("faltou fechar o caractere com '", start);
        i++;
        toks.push({ k: 'char', v: ch.charCodeAt(0), pos: start });
        continue;
      }
      if (c === '"') {
        i++;
        let s = '';
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\') s += escape();
          else s += src[i++];
        }
        if (i >= src.length) throw new CError('faltou fechar o texto com "', start);
        i++;
        toks.push({ k: 'str', v: s, pos: start });
        continue;
      }
      const p = PUNCT.find((p) => src.startsWith(p, i));
      if (!p) throw new CError(`caractere inesperado '${c}'`, i);
      toks.push({ k: 'op', v: p, pos: start });
      i += p.length;
    }
    closeLast();
    toks.push({ k: 'eof', v: '', pos: src.length });
    return toks;
  }

  // ---------------------------------------------------------------- sintaxe

  const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
  const COMPARE_OPS = new Set(['==', '!=', '<', '<=', '>', '>=']);
  const LEVELS = [
    ['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>'],
    ['+', '-'], ['*', '/', '%'],
  ];

  class Parser {
    /** types: as structs definidas (state.types); open: a struct sendo definida, que pode apontar para si mesma. */
    constructor(src, libs = [], types = {}, open = null) {
      this.src = src;
      this.t = tokenize(src);
      this.i = 0;
      this.libs = libs;
      this.types = types;
      this.open = open;
    }
    /** O nome de um tipo criado com typedef? */
    isTypedef(t) {
      return t.k === 'id' && !t.v.startsWith('struct ') && Object.hasOwn(this.types, t.v);
    }
    peek(o = 0) { return this.t[Math.min(this.i + o, this.t.length - 1)]; }
    next() {
      const t = this.t[this.i];
      if (t.k !== 'eof') this.i++;
      return t;
    }
    is(v) {
      const t = this.peek();
      return (t.k === 'op' || t.k === 'id') && t.v === v;
    }
    accept(v) { return this.is(v) ? this.next() : null; }
    expect(v, msg) {
      if (!this.is(v)) throw new CError(msg || `esperava '${v}'`, this.peek().pos);
      return this.next();
    }
    isTypeAt(o = 0) {
      const t = this.peek(o);
      return t.k === 'id' && (TYPE_WORDS.has(t.v) || t.v === 'void' || t.v === 'struct' || this.isTypedef(t));
    }

    parseProgram() {
      const stmts = [];
      while (this.peek().k !== 'eof') stmts.push(this.parseStatement());
      return stmts;
    }

    /**
     * Um passo da linha. O if, o else e as chaves são passos soltos, e não uma árvore,
     * porque podem continuar nas linhas seguintes: quem junta tudo é o Exec, com a pilha ctl.
     */
    parseStatement() {
      const t = this.peek();
      if (this.accept(';')) return { k: 'empty', pos: t.pos };
      if (this.accept('{')) return { k: 'open', pos: t.pos };
      if (this.accept('}')) return { k: 'close', pos: t.pos };
      if (this.accept('else')) {
        if (this.is('(')) this.rejectElseCondition();
        return { k: 'else', pos: t.pos };
      }
      if (this.accept('if')) return { k: 'if', c: this.parseCondition('if'), pos: t.pos };
      if (this.accept('while')) return { k: 'while', c: this.parseCondition('while'), pos: t.pos };
      if (this.accept('for')) return this.parseFor(t);
      if (this.accept('return')) {
        const start = this.peek().pos;
        const e = this.is(';') ? null : this.parseExpr();
        this.expect(';', "faltou o ';' no fim do return");
        // na tela, só a expressão, sem o return e sem o ;: n * [bloco]
        return this.tagCalls({ k: 'return', e, pos: t.pos }, start, this.t[this.i - 1].pos);
      }
      if (t.k === 'id' && CONTROL.has(t.v)) {
        throw new CError(`'${t.v}' ainda não é suportado: por enquanto, do controle de fluxo só há if, else, while e for`, t.pos);
      }
      if (t.k === 'id' && t.v === 'typedef') {
        throw new CError(this.peek(1).v === 'struct' ? 'a definição de uma struct começa a linha, como typedef struct {' : 'por enquanto, o typedef só serve para structs, como typedef struct {', t.pos);
      }
      if (t.k === 'id' && t.v === 'struct' && (this.peek(2).v === '{' || this.peek(1).v === '{')) {
        throw new CError('a definição de uma struct começa a linha, como struct Ponto {', t.pos);
      }
      if (t.k === 'id' && ['union', 'enum'].includes(t.v)) {
        throw new CError(`'${t.v}' ainda não é suportado`, t.pos);
      }
      if (t.k === 'id' && ['static', 'extern', 'register', 'volatile', 'auto'].includes(t.v)) {
        throw new CError(`o modificador '${t.v}' ainda não é suportado`, t.pos);
      }
      if (this.isTypeAt()) {
        const d = this.parseDeclaration();
        // na tela, sem o tipo e sem o ;: s = [bloco]
        return this.tagCalls(d, d.decls[0].pos, this.t[this.i - 1].pos);
      }
      if (t.k === 'id' && this.peek(1).k === 'id' && !KEYWORDS.has(this.peek(1).v)) {
        throw new CError(`tipo desconhecido '${t.v}'`, t.pos);
      }
      const e = this.parseExpr();
      const semi = this.expect(';', "faltou o ';' no fim da instrução");
      if (e.k === 'call') e.unused = true; // o valor devolvido é descartado
      const st = { k: 'expr', e };
      return e.k === 'assign' ? this.tagCalls(st, t.pos, semi.pos) : st; // na tela, sem o ;
    }

    /**
     * Uma atribuição, uma declaração ou um return que chama funções do usuário: cada chamada guarda o
     * texto da instrução (de from até to) e onde ela está nele, para o modo blocos da memória escrever
     * a instrução com o bloco da chamada no lugar dela: x = 2 + [bloco]
     */
    tagCalls(st, from, to) {
      const src = { text: this.src.slice(from, to), off: from };
      let found = false;
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        if (n.k === 'call' && n.user && n.end) {
          // fora das chaves enumeráveis: quem percorre a árvore (como walk, aqui) não volta por ela
          Object.defineProperty(n, 'stmt', { value: src });
          found = true;
        }
        for (const key of Object.keys(n)) if (key !== 'type' && key !== 'want') walk(n[key]);
      };
      // as expressões cujas partes sem chamadas viram valores na tela: o lado esquerdo de x = fica escrito
      src.roots = st.k === 'decl' ? st.decls.map((d) => d.init).filter(Boolean) : [st.k === 'expr' ? st.e.rhs : st.e];
      walk(src.roots);
      if (found) Object.defineProperty(st, 'src', { value: src });
      return st;
    }

    /** A condição entre parênteses de um if ou while. */
    parseCondition(word) {
      this.expect('(', `a condição do ${word} fica entre parênteses, como ${word} (x > 0)`);
      if (this.is(')')) throw new CError(`faltou a condição do ${word}`, this.peek().pos);
      const c = this.parseExpr();
      this.expect(')', `faltou fechar a condição do ${word} com ')'`);
      for (const w of ['then', 'do']) {
        if (this.is(w)) throw new CError(`em C não se usa '${w}' aqui: depois da condição vem direto a instrução ou {`, this.peek().pos);
      }
      return c;
    }

    /** for (início; condição; passo): o início e o passo podem faltar, a condição não. */
    parseFor(t) {
      this.expect('(', 'o for tem três partes entre parênteses, como for (int i = 0; i < n; i++)');
      let init = null;
      if (this.isTypeAt()) {
        init = this.parseDeclaration(); // já lê o ;
      } else if (!this.accept(';')) {
        init = { k: 'expr', e: this.parseValue() };
        if (init.e.k === 'call') init.e.unused = true;
        this.expect(';', "faltou o ';' depois do início do for, como em for (i = 0; i < n; i++)");
      }
      if (this.is(';') || this.is(')')) {
        throw new CError('faltou a condição do for: sem ela, o laço nunca terminaria', this.peek().pos);
      }
      const c = this.parseExpr();
      this.expect(';', "faltou o ';' depois da condição do for, como em for (i = 0; i < n; i++)");
      const inc = this.is(')') ? null : this.parseExpr();
      if (inc && inc.k === 'call') inc.unused = true;
      this.expect(')', "faltou fechar o for com ')'");
      for (const w of ['then', 'do']) {
        if (this.is(w)) throw new CError(`em C não se usa '${w}' aqui: depois do for vem direto a instrução ou {`, this.peek().pos);
      }
      return { k: 'for', init, c, inc, pos: t.pos };
    }

    /**
     * O cabeçalho de uma função, como int soma(int a, int b) {, e o que vier depois do { na
     * mesma linha. Devolve null se a linha não começa com um tipo.
     */
    parseHeader() {
      if (!this.isTypeAt()) return null;
      let ret = null; // void
      if (this.accept('void')) {
        if (this.is('*')) throw new CError('ponteiros para void ainda não são suportados', this.peek().pos);
      } else {
        ret = this.parseTypeName();
      }
      const name = this.peek();
      if (name.k !== 'id' || KEYWORDS.has(name.v)) throw new CError('esperava o nome da função', name.pos);
      this.next();
      this.expect('(', `depois do nome vêm os parâmetros entre parênteses, como ${name.v}(int a, int b)`);
      const params = [];
      if (this.is('void') && this.peek(1).v === ')') this.next(); // f(void): nenhum parâmetro
      while (!this.is(')')) {
        const t = this.peek();
        if (!this.isTypeAt()) throw new CError('cada parâmetro precisa de um tipo e um nome, como int a', t.pos);
        if (t.v === 'void') throw new CError('um parâmetro não pode ser void', t.pos);
        const type = this.parseTypeName();
        const pn = this.peek();
        if (pn.k !== 'id' || KEYWORDS.has(pn.v)) throw new CError('faltou o nome do parâmetro', pn.pos);
        this.next();
        let isArray = false;
        if (this.accept('[')) {
          if (!this.is(']')) this.parseExpr(); // o tamanho não importa: o parâmetro é um ponteiro
          this.expect(']', "faltou fechar o [ com ']'");
          type.ptr++;
          isArray = true;
          if (this.accept('[')) {
            // uma matriz, int m[][4]: um ponteiro para linhas de 4 colunas. O número de colunas é obrigatório, e é
            // calculado depois, com as constantes do #define (rowExpr; veja runDefLine)
            if (this.is(']')) throw new CError(`informe o número de colunas da matriz, como ${pn.v}[][4]`, this.peek().pos);
            type.rowExpr = this.parseExpr();
            this.expect(']', "faltou fechar o [ com ']'");
            if (this.is('[')) throw new CError('só há matrizes de duas dimensões, como m[][4]: três ou mais dimensões não são suportadas', this.peek().pos);
          }
        }
        if (params.some((p) => p.name === pn.v)) throw new CError(`o parâmetro '${pn.v}' aparece duas vezes`, pn.pos);
        params.push({ name: pn.v, type, isArray, pos: pn.pos });
        if (!this.accept(',')) break;
      }
      this.expect(')', "faltou fechar a lista de parâmetros com ')'");
      if (this.is(';')) throw new CError('aqui não precisa de protótipo: abra o corpo da função com {', this.peek().pos);
      this.expect('{', 'abra o corpo da função com { no fim desta linha');
      return { ret, name: name.v, params, pos: name.pos, body: this.parseProgram() };
    }

    /** else (x > 0) { ... }: o else não tem condição. Um else (x) = 1; continua valendo. */
    rejectElseCondition() {
      let depth = 0;
      for (let o = 0; this.peek(o).k !== 'eof'; o++) {
        const t = this.peek(o);
        if (t.k !== 'op') continue;
        if (t.v === '(') depth++;
        if (t.v === ')' && --depth === 0) {
          const after = this.peek(o + 1);
          if (after.k === 'eof' || after.v === '{') {
            throw new CError('o else não tem condição: para testar outra, use else if (...)', this.peek().pos);
          }
          return;
        }
      }
    }

    parseBaseType() {
      while (this.accept('const'));
      const first = this.peek();
      if (first.v === 'struct' || this.isTypedef(first)) {
        const t = this.parseStructType();
        while (this.accept('const'));
        return t;
      }
      if (first.v === 'void') throw new CError("o tipo 'void' ainda não é suportado", first.pos);
      const words = [];
      while (this.isTypeAt()) {
        const w = this.next();
        if (w.v === 'void') throw new CError("o tipo 'void' ainda não é suportado", w.pos);
        if (w.v === 'bool' && !this.libs.includes('stdbool.h')) {
          throw new CError(`o tipo 'bool' vem da stdbool.h: ${includeHint('stdbool.h')}`, w.pos);
        }
        words.push(w.v);
      }
      const unsigned = words.includes('unsigned');
      const w = words.filter((x) => x !== 'unsigned' && x !== 'signed' && x !== 'const');
      let base = 'int';
      for (const b of ['bool', 'char', 'short', 'double', 'float', 'long']) {
        if (w.includes(b) || (b === 'bool' && w.includes('_Bool'))) { base = b; break; }
      }
      if (unsigned && (BASE[base].float || base === 'bool')) {
        throw new CError(`'unsigned ${base}' não existe em C`, first.pos);
      }
      return { base, unsigned, ptr: 0 };
    }

    /** struct Ponto, ou o nome de um typedef: o tipo de uma struct já definida. */
    parseStructType() {
      const first = this.next();
      if (first.v !== 'struct') {
        const def = this.types[first.v];
        return { base: 'struct', struct: def.key, sname: first.v, unsigned: false, ptr: 0 };
      }
      const tag = this.peek();
      if (tag.k !== 'id' || KEYWORDS.has(tag.v)) throw new CError('depois de struct vem o nome dela, como struct Ponto', tag.pos);
      this.next();
      const key = `struct ${tag.v}`;
      const self = this.open && this.open.tag === tag.v; // um campo que aponta para a própria struct, como struct No *prox;
      if (!Object.hasOwn(this.types, key) && !self) {
        throw new CError(`a struct ${tag.v} não foi definida: defina-a antes, numa linha como struct ${tag.v} {`, tag.pos);
      }
      // com um typedef, o tipo aparece sempre pelo nome dele: struct No é mostrado como No
      const sname = (Object.hasOwn(this.types, key) && this.types[key].alias) || key;
      return { base: 'struct', struct: key, sname, unsigned: false, ptr: 0, ...(self && !Object.hasOwn(this.types, key) && { self: true }) };
    }

    parseDeclaration() {
      const base = this.parseBaseType();
      const decls = [];
      do {
        let ptr = 0;
        while (this.accept('*')) {
          ptr++;
          this.accept('const');
        }
        const nameTok = this.peek();
        if (nameTok.k !== 'id') throw new CError('esperava o nome da variável', nameTok.pos);
        if (KEYWORDS.has(nameTok.v)) {
          throw new CError(`'${nameTok.v}' é uma palavra reservada e não pode ser nome de variável`, nameTok.pos);
        }
        if (this.isTypedef(nameTok)) throw new CError(`'${nameTok.v}' é o nome de um tipo, e não pode ser nome de variável`, nameTok.pos);
        this.next();
        if (this.is('(')) {
          throw new CError('uma função nova começa por uma chamada: escreva antes a chamada a ela, como soma(1, 2);, e a página pede o cabeçalho', this.peek().pos);
        }
        let isArray = false;
        let arrayLen = null;
        let cols = null; // numa matriz, int m[5][4], o número de colunas
        if (this.accept('[')) {
          isArray = true;
          if (!this.is(']')) arrayLen = this.parseExpr();
          this.expect(']');
          if (this.is('[')) {
            const open = this.next();
            if (this.is(']')) throw new CError(`informe o número de colunas da matriz, como ${nameTok.v}[3][4]`, this.peek().pos);
            cols = this.parseExpr();
            this.expect(']', "faltou fechar o [ com ']'");
            if (this.is('[')) throw new CError('só há matrizes de duas dimensões, como m[3][4]: três ou mais dimensões não são suportadas', this.peek().pos);
            if (!arrayLen && !(this.is('=') && this.peek(1).v === '{')) throw new CError(`informe o número de linhas da matriz, como ${nameTok.v}[3][4]`, open.pos);
          }
        }
        let init = null;
        if (this.accept('=')) init = this.is('{') ? this.parseInitList() : this.parseValue();
        decls.push({ name: nameTok.v, type: { ...base, ptr }, isArray, arrayLen, init, pos: nameTok.pos, ...(cols && { cols }) });
      } while (this.accept(','));
      this.expect(';', "faltou o ';' no fim da declaração");
      return { k: 'decl', decls };
    }

    parseInitList() {
      const open = this.expect('{');
      const items = [];
      while (!this.is('}')) {
        items.push(this.is('{') ? this.parseInitList() : this.parseValue()); // chaves dentro de chaves: structs
        if (!this.accept(',')) break;
      }
      this.expect('}', "faltou fechar a lista com '}'");
      return { k: 'list', items, pos: open.pos };
    }

    /**
     * O valor de uma atribuição. Se for só uma constante, marca onde ela está no texto, em
     * lit: { from, to, name? }, para a interface poder trocá-la.
     */
    parseValue() {
      const first = this.i;
      const e = this.parseAssign();
      const toks = this.t.slice(first, this.i);
      const signed = toks.length === 2 && toks[0].k === 'op' && '+-'.includes(toks[0].v) && toks[1].k === 'num';
      const [t] = toks;
      const named = t.k === 'id' && t.v in CONSTS;
      if (signed || (toks.length === 1 && (['num', 'char', 'str'].includes(t.k) || e.isBool || named))) {
        e.lit = { from: t.pos, to: toks[toks.length - 1].end };
        if (named) e.lit.name = t.v;
      }
      return e;
    }

    parseExpr() {
      const e = this.parseAssign();
      if (this.is(',')) throw new CError('o operador vírgula ainda não é suportado', this.peek().pos);
      return e;
    }

    parseAssign() {
      const lhs = this.parseBin(0);
      const t = this.peek();
      if (this.is('?')) throw new CError('o operador ternário (? :) não é permitido: use if e else', t.pos);
      if (t.k === 'op' && ASSIGN_OPS.has(t.v)) {
        this.next();
        return { k: 'assign', op: t.v, lhs, rhs: this.parseValue(), pos: t.pos };
      }
      return lhs;
    }

    parseBin(level) {
      if (level === LEVELS.length) return this.parseUnary();
      const start = this.peek().pos;
      let l = this.parseBin(level + 1);
      for (;;) {
        const t = this.peek();
        if (t.k !== 'op' || !LEVELS[level].includes(t.v)) return l;
        this.next();
        const r = this.parseBin(level + 1);
        if (COMPARE_OPS.has(t.v)) this.rejectChain(start, l, t, r);
        l = this.span({ k: 'bin', op: t.v, l, r, pos: t.pos }, start);
      }
    }

    /** Marca onde a expressão n está no texto: de from até o fim do último token lido (from, to). */
    span(n, from) {
      n.from = from;
      n.to = this.t[this.i - 1].end;
      return n;
    }

    /**
     * 1 < x < 10 compara o resultado de 1 < x (0 ou 1) com 10: quase nunca é o que se quer.
     * Com parênteses, como em (a > 0) == (b > 0), a intenção é clara, e vale.
     */
    rejectChain(start, l, t, r) {
      const isCompare = (n) => n.k === 'bin' && COMPARE_OPS.has(n.op) && !n.paren;
      if (!isCompare(l) && !isCompare(r)) return;
      const isEquality = (op) => op === '==' || op === '!=';
      if (!isCompare(l) || isEquality(l.op) !== isEquality(t.v)) {
        throw new CError('comparações encadeadas não são permitidas: separe-as com && ou use parênteses', t.pos);
      }
      const text = (from, to) => this.src.slice(from, to).trim();
      const first = text(start, t.pos);
      const middle = text(l.pos + l.op.length, t.pos);
      const last = text(t.pos + t.v.length, this.peek().pos);
      throw new CError(`comparações encadeadas não são permitidas: use ${first} && ${middle} ${t.v} ${last}`, t.pos);
    }

    parseTypeName() {
      const type = this.parseBaseType();
      while (this.accept('*')) type.ptr++;
      return type;
    }

    parseUnary() {
      const from = this.peek().pos;
      return this.span(this.parseUnaryAt(), from); // com os parênteses em volta, se houver: (a + b)
    }

    parseUnaryAt() {
      const t = this.peek();
      if (t.k === 'op') {
        if (['-', '+', '!', '~', '*', '&'].includes(t.v)) {
          this.next();
          return { k: 'unary', op: t.v, e: this.parseUnary(), pos: t.pos };
        }
        if (t.v === '++' || t.v === '--') {
          this.next();
          return { k: 'preinc', op: t.v, e: this.parseUnary(), pos: t.pos };
        }
        if (t.v === '(' && this.isTypeAt(1)) {
          this.next();
          const type = this.parseTypeName();
          this.expect(')');
          return { k: 'cast', type, e: this.parseUnary(), pos: t.pos };
        }
      }
      if (t.k === 'id' && t.v === 'sizeof') {
        this.next();
        if (this.is('(') && this.isTypeAt(1)) {
          this.next();
          const type = this.parseTypeName();
          this.expect(')');
          return { k: 'sizeofType', type, pos: t.pos };
        }
        return { k: 'sizeofExpr', e: this.parseUnary(), pos: t.pos };
      }
      return this.parsePostfix();
    }

    parsePostfix() {
      let e = this.parsePrimary();
      for (;;) {
        const t = this.peek();
        if (this.accept('[')) {
          const i = this.parseExpr();
          this.expect(']');
          e = { k: 'index', a: e, i, pos: t.pos };
        } else if (t.k === 'op' && (t.v === '++' || t.v === '--')) {
          this.next();
          e = { k: 'postinc', op: t.v, e, pos: t.pos };
        } else if (this.is('(')) {
          if (e.k !== 'var') throw new CError('só dá para chamar funções pelo nome, como printf(...)', t.pos);
          const lib = FUNC_LIB[e.name];
          if (NOT_YET.has(e.name)) throw new CError(`a função '${e.name}' ainda não é suportada`, e.pos);
          if (lib && lib !== 'stdio.h' && !this.libs.includes(lib)) {
            throw new CError(`a função '${e.name}' é da biblioteca ${lib}: ${includeHint(lib)}`, e.pos);
          }
          this.next();
          const args = [];
          while (!this.is(')')) {
            args.push(this.parseAssign());
            if (!this.accept(',')) break;
          }
          const close = this.expect(')', "faltou fechar a chamada com ')'");
          e = { k: 'call', name: e.name, args, pos: e.pos, end: close.pos + 1, user: !lib }; // sem biblioteca: é do usuário
        } else if (this.is('.') || this.is('->')) {
          this.next();
          const name = this.peek();
          if (name.k !== 'id' || KEYWORDS.has(name.v)) throw new CError(`depois de ${t.v} vem o nome de um campo, como p${t.v}x`, name.pos);
          this.next();
          e = { k: 'member', e, name: name.v, arrow: t.v === '->', pos: t.pos };
        } else if (this.is('and') || this.is('or')) {
          throw new CError(`em C não se usa '${t.v}': escreva ${t.v === 'and' ? '&&' : '||'}`, t.pos);
        } else if (e.k === 'var' && e.name === 'not' && t.k === 'id') {
          throw new CError("em C não se usa 'not': escreva !", e.pos);
        } else {
          return e;
        }
      }
    }

    parsePrimary() {
      const t = this.next();
      if (t.k === 'num') return { k: 'num', v: t.v, isFloat: t.isFloat, isF: t.isF, pos: t.pos };
      if (t.k === 'char') return { k: 'num', v: t.v, isFloat: false, pos: t.pos };
      if (t.k === 'str') {
        let v = t.v;
        while (this.peek().k === 'str') v += this.next().v; // "a" "b" é o mesmo que "ab"
        return { k: 'str', v, pos: t.pos };
      }
      if (t.k === 'id') {
        if ((t.v === 'true' || t.v === 'false') && !this.libs.includes('stdbool.h')) {
          throw new CError(`'${t.v}' vem da stdbool.h: ${includeHint('stdbool.h')}`, t.pos);
        }
        if (t.v === 'true' || t.v === 'false') return { k: 'num', v: t.v === 'true' ? 1 : 0, isFloat: false, isBool: true, pos: t.pos };
        if (KEYWORDS.has(t.v)) throw new CError(`não esperava '${t.v}' aqui`, t.pos);
        return { k: 'var', name: t.v, pos: t.pos };
      }
      if (t.k === 'op' && t.v === '(') {
        const e = this.parseExpr();
        this.expect(')', "faltou fechar o parêntese com ')'");
        e.paren = true;
        return e;
      }
      if (t.k === 'eof') throw new CError('a expressão está incompleta', t.pos);
      throw new CError(`não esperava '${t.v}' aqui`, t.pos);
    }
  }

  // ---------------------------------------------------------------- memória

  const STACK_START = 0x1000;
  /*
   * O heap: os blocos do malloc, do calloc e do realloc começam em HEAP_START, longe da pilha. Um bloco é uma variável
   * como as outras em vars, com heap: true (também nos campos de uma struct), e o nome é o endereço dele
   * (0x8000), que nunca se confunde com o de uma variável. Ele não pertence a nenhuma função nem bloco: não
   * some quando eles terminam (veja dropFrom). O free marca o bloco com freed: true, e ele fica em vars,
   * apagado na tela, mas nenhum acesso o alcança mais (cellAt e recordAt o pulam).
   */
  const HEAP_START = 0x8000;
  /** Quantas voltas um while pode dar, cada vez que o programa chega nele. */
  const MAX_LAPS = 20;
  /** O maior array: igual ao limite de voltas, para que um laço sempre consiga percorrê-lo todo. */
  const MAX_ARRAY = MAX_LAPS;

  function createState() {
    return {
      vars: [], nextAddr: STACK_START, heapAddr: HEAP_START, reallocs: 0, defines: {}, out: '', in: '', term: [], libs: [], rng: null, ctl: [], dead: [], lines: 0, code: [],
      funcs: {}, pending: null, defs: [], order: [], stack: [], calls: [], exit: null, clock: 0,
      // as structs definidas (chave -> definição) e a que está sendo definida, que não mudam: cada linha faz cópias
      types: {}, structDef: null,
    };
  }

  /** A chamada de função em execução mais interna, ou undefined na main. */
  function openCall(s) {
    for (let k = s.calls.length - 1; k >= 0; k--) if (!s.calls[k].done) return s.calls[k];
    return undefined;
  }

  function cloneState(s) {
    return {
      vars: s.vars.map((v) => ({ ...v, type: { ...v.type }, values: [...v.values] })),
      nextAddr: s.nextAddr,
      heapAddr: s.heapAddr,
      reallocs: s.reallocs || 0,
      defines: s.defines || {}, // não muda: um #define novo faz uma cópia
      out: s.out,
      in: s.in,
      term: [...s.term],
      libs: [...s.libs],
      rng: s.rng && { buf: [...s.rng.buf] },
      ctl: s.ctl.map((f) => (f.names ? { ...f, names: [...f.names] } : { ...f })),
      dead: [...s.dead],
      lines: s.lines,
      code: [...s.code],
      // as funções e a escrita delas não mudam depois de prontas: cada linha nova faz cópias novas
      types: s.types,
      structDef: s.structDef,
      funcs: s.funcs,
      pending: s.pending,
      defs: s.defs,
      order: s.order,
      stack: [...s.stack],
      calls: [...s.calls],
      exit: s.exit && { v: s.exit.v, names: [...s.exit.names] },
      clock: s.clock,
    };
  }

  /**
   * A memória numa visita, só para a tela (nada roda a partir dela). As listas que só crescem não são
   * copiadas: a cópia guarda até onde cada uma ia (termLen, callsLen) e o relógio das chamadas (clock),
   * para saber quais já tinham terminado. Sem isso, cada visita copiaria todas as chamadas já feitas, e
   * uma recursão grande ocuparia centenas de MB.
   */
  function snapshot(s) {
    const c = cloneState({ ...s, code: [], dead: [], calls: [], term: [] });
    Object.assign(c, { dead: s.dead, term: s.term, termLen: s.term.length, calls: s.calls, callsLen: s.calls.length });
    return c;
  }

  /** Os pedaços do terminal na memória dada (que pode ser a de uma visita). */
  function termOf(s) {
    return s.termLen === undefined ? s.term : s.term.slice(0, s.termLen);
  }

  /** As chamadas como estavam na memória dada: numa visita, uma chamada que terminou depois está em execução. */
  function callsOf(s) {
    if (s.callsLen === undefined) return s.calls;
    return s.calls.slice(0, s.callsLen).map((c) => (!c.done || c.end <= s.clock ? c : { ...c, done: false, ret: null, vars: null }));
  }

  /** A célula (variável + índice) que começa exatamente no endereço addr. */
  /*
   * Uma variável struct é um registro em vars ({ struct: true, values: [] }, com count = quantas structs: mais de
   * uma num array), e os campos são variáveis comuns logo depois dela, com parent = o id do registro e label = o
   * nome do campo. O nome de um campo é o caminho até ele (p.x, v[1].nome), que nunca se confunde com o de uma
   * variável. Um array de structs tem um registro por elemento (v[0], v[1]...), cada um com os seus campos.
   */
  /** O texto de uma expressão simples, para as mensagens: p, v[i], p.x... */
  function exprText(n) {
    if (n.k === 'var') return n.name;
    if (n.k === 'member') return `${exprText(n.e)}${n.arrow ? '->' : '.'}${n.name}`;
    if (n.k === 'index') return `${exprText(n.a)}[...]`;
    if (n.k === 'unary' && n.op === '*') return `(*${exprText(n.e)})`;
    return 'a expressão';
  }

  const kidsOf = (state, rec) => state.vars.filter((v) => v.parent === rec.id);

  /** As células da struct, na ordem da memória: { v, idx }. */
  function leavesOf(state, rec) {
    return kidsOf(state, rec).flatMap((k) => (k.struct ? leavesOf(state, k) : k.values.map((_, idx) => ({ v: k, idx }))));
  }

  /** A struct (não um array delas) do tipo key que começa no endereço addr. */
  const recordAt = (state, addr, key) => state.vars.findLast((v) => v.struct && !v.isArray && !v.freed && v.addr === addr && v.type.struct === key);

  /** Os tipos das células de uma struct, na ordem da memória: para mostrar um valor struct. */
  function leafTypes(state, t) {
    return state.types[t.struct].fields.flatMap((f) => {
      const one = isStruct(f.type) ? leafTypes(state, f.type) : [f.type];
      return Array.from({ length: f.len }, () => one).flat();
    });
  }

  /** Quantos bytes a variável ocupa. */
  const bytesOf = (state, v) => sizeOf(v.type, state) * (v.struct ? v.count : v.values.length);

  function cellAt(state, addr) {
    for (const v of state.vars) {
      if (v.struct || v.freed) continue; // os campos é que têm as células; um bloco liberado não existe mais
      const es = sizeOf(v.type);
      const off = addr - v.addr;
      if (off >= 0 && off < es * v.values.length && off % es === 0) return { v, idx: off / es };
    }
    return null;
  }

  /**
   * O array para onde aponta o ponteiro de valor addr e tipo type, do elemento apontado até o fim:
   * { v, idx, values }, ou null se ele não aponta para um array. Uma posição depois do fim também vale
   * (values vazio), como em soma(v + n, 0). Ali pode começar outra variável, com o mesmo endereço: arr diz se o
   * ponteiro veio do array (fromArray), e decide.
   */
  function arrayFrom(state, addr, type, arr) {
    if (!type || type.ptr < 1 || !addr || type.row) return null; // uma matriz não vira lista
    for (const v of state.vars) {
      if (v.struct || v.freed || !v.isArray || v.type.base !== type.base || v.type.ptr !== type.ptr - 1) continue;
      const es = sizeOf(v.type);
      const off = addr - v.addr;
      if (off < 0 || off > es * v.values.length || off % es) continue;
      // logo depois do fim: se ali começa outra variável, só vale se o ponteiro veio do array
      if (off === es * v.values.length && !arr && cellAt(state, addr)) continue;
      return { v, idx: off / es, values: v.values.slice(off / es) };
    }
    return null;
  }

  /*
   * De onde veio o valor de um ponteiro guardado: v.fromArray[idx] é true se ele saiu de um array (o nome do
   * array, &v[i] ou aritmética de ponteiros). Só serve para a tela, no caso em que o endereço logo depois do fim
   * de um array é também o de outra variável. O objeto é trocado, nunca alterado: as cópias do estado o compartilham.
   */
  const fromArray = (v, idx) => !!(v.fromArray && v.fromArray[idx]);
  function markArray(v, idx, arr) {
    if (fromArray(v, idx) === !!arr) return;
    v.fromArray = { ...v.fromArray, [idx]: !!arr };
  }

  /**
   * Quantas células há da célula c até o fim da variável, e o nome desse fim, para os erros de estouro. Numa
   * matriz, o fim é o da linha: escrever um texto em nomes[0] não pode passar para nomes[1].
   */
  function roomOf(c) {
    if (c.v.cols) {
      const row = Math.floor(c.idx / c.v.cols);
      return { room: c.v.cols - (c.idx % c.v.cols), where: `a linha ${c.v.name}[${row}] (${c.v.cols} posições)` };
    }
    return { room: c.v.values.length - c.idx, where: c.v.isArray ? `${c.v.name}[${c.v.values.length}]` : c.v.name };
  }

  function cellName(c) {
    if (c.v.cols) return `${c.v.name}[${Math.floor(c.idx / c.v.cols)}][${c.idx % c.v.cols}]`; // matriz: m[1][2]
    return c.v.isArray ? `${c.v.name}[${c.idx}]` : c.v.name;
  }

  /**
   * Identifica a variável na tela: o nome, ou nome#2, nome#3... se ela esconde outra de
   * mesmo nome, de um bloco de fora.
   */
  const cellId = (c) => (c.v.isArray ? `${c.v.id}[${c.idx}]` : c.v.id);

  // ---------------------------------------------------------------- controle de fluxo

  /*
   * A pilha state.ctl guarda o que ainda está aberto, de fora para dentro:
   *   { k: 'block', run, from, names, indent }  um { esperando o }
   *       run:   o bloco é executado?
   *       from:  quantas variáveis existiam antes dele: as de depois somem no }
   *       names: variáveis declaradas nele sem executar, { name, type, isArray }, só para conferir
   *   { k: 'if', run, cond, stage, indent }
   *       run:   o próprio if foi alcançado?
   *       stage: 'then' ou 'else' esperando a instrução; 'after' esperando um possível else
   *   { k: 'while', word, run, cond, pc, lap, indent, from?, names? }  esperando o corpo
   *       word: 'while' ou 'for', que é um while com início e passo
   *       pc:   a posição do laço em state.code, para onde ele volta
   *       lap:  o número da volta atual
   *       from, names: no for, como no bloco: as variáveis declaradas no início somem no fim do laço
   * indent é o recuo da linha que abriu cada um, só para a interface.
   */

  const isVarName = (state, name) => state.vars.some((v) => v.name === name);

  /** O texto é só uma constante, que pode entrar no lugar de outra numa atribuição? */
  function isConstant(state, text) {
    try {
      const p = new Parser(text, state.libs, state.types);
      const { lit } = p.parseValue();
      return !!lit && lit.from === 0 && lit.to === text.length && !isVarName(state, lit.name);
    } catch (e) {
      if (e instanceof CError) return false;
      throw e;
    }
  }

  /** O próximo passo seria executado? */
  function isRunning(state) {
    if (state.exit) return false; // a main já deu return: o programa terminou
    const f = state.ctl[state.ctl.length - 1];
    if (!f) return true;
    if (f.k === 'while') return f.run && f.cond;
    if (f.k === 'block' || f.stage === 'after') return f.run;
    return f.run && (f.stage === 'then' ? f.cond : !f.cond);
  }

  /** Quantos níveis de recuo, dentro do main, a linha deve ter. */
  function indentOf(state, line) {
    if (state.structDef) return /^\s*\}/.test(line) ? 0 : 1; // os campos da struct, e o } que a fecha
    if (!state.pending) return levelIn(state.ctl, line);
    // escrevendo uma função: o recuo é dentro dela, e o cabeçalho não tem recuo
    const d = state.defs[state.defs.length - 1];
    return state.pending.need || !d ? 0 : levelIn(d.ctl, line);
  }

  function levelIn(ctl, line) {
    const s = line.trim();
    let i = ctl.length - 1;
    let f = ctl[i];
    if (f && f.stage === 'after') {
      if (/^else\b/.test(s)) return f.indent;
      while (i >= 0 && ctl[i].k !== 'block') i--; // sem else, os ifs terminaram
      f = ctl[i];
    }
    if (!f) return 0;
    return s.startsWith(f.k === 'block' ? '}' : '{') ? f.indent : f.indent + 1;
  }

  // ---------------------------------------------------------------- funções

  /*
   * Uma função nasce de uma chamada. Quando uma linha chama uma função que não existe, ela vira a
   * linha pendente (state.pending), e as linhas seguintes escrevem a função, acima da main.
   * Cada uma delas entra nos passos da função, e a linha pendente roda de novo, desde o estado de
   * antes dela: o programa vai até onde a função já foi escrita, e para ali (Suspend). Quando a
   * função fecha com }, a linha pendente termina, e a main continua.
   *
   *   funcs:   nome -> { name, ret (null: void), params, head, end, code, done }
   *            head e end: as linhas do cabeçalho e do }, code: os passos, como state.code
   *   pending: { base, line, src, indent, inputs, need, call, traceLen }, enquanto há função sendo escrita
   *            base: o estado antes da linha pendente; line e src: a linha
   *            inputs: a entrada de cada linha do grupo, [{ owner, text }], para repetir a execução
   *            need: a função chamada que ainda não tem cabeçalho; call: o que se sabe da chamada
   *            traceLen: quantas visitas a última execução teve, para destacar só as novas
   *   defs:    as funções sendo escritas, de fora para dentro: { name, ctl }, em que ctl é a pilha de
   *            blocos da escrita, que só confere a sintaxe e os nomes (nada roda nela)
   *   order:   os nomes das funções, na ordem do arquivo: uma função nova fica logo acima de quem a chamou
   *   stack:   as chamadas em andamento, para a tela separar as variáveis de cada função
   * Uma função pode chamar a si mesma (recursão), até enquanto é escrita: a chamada roda o que já foi
   * escrito dela. Por isso o caso base precisa vir antes da chamada recursiva, ou a recursão não para
   * e passa de MAX_DEPTH chamadas em andamento.
   */

  const countArgs = (k) => (k === 0 ? 'nenhum argumento' : k === 1 ? '1 argumento' : `${k} argumentos`);

  function checkArgs(f, n) {
    if (f.params.length !== n.args.length) {
      throw new CError(`${f.name} recebe ${countArgs(f.params.length)}, mas foram passados ${n.args.length}`, n.pos);
    }
    if (!f.ret && !n.unused) throw new CError(`a função ${f.name} é void: ela não devolve um valor para usar aqui`, n.pos);
  }

  /**
   * Confere as chamadas a funções do usuário numa linha, sem executar. Devolve a chamada a uma
   * função que ainda não existe, { node, used }, ou null. Duas funções novas numa linha dão erro.
   * ctx: { fn: a função sendo escrita, writing: as que estão sendo escritas, vars: nomes de variáveis }
   */
  function scanCalls(stmts, funcs, ctx) {
    const unknown = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) {
        n.forEach(walk);
        return;
      }
      // quem recebe o valor da chamada diz o tipo que a função nova deve devolver
      if (n.k === 'decl') for (const d of n.decls) if (d.init && d.init.k === 'call' && !d.isArray) d.init.want = d.type;
      if (n.k === 'assign' && n.op === '=' && n.rhs.k === 'call') n.rhs.wantOf = n.lhs; // resolvido depois (wantType)
      if (n.k === 'return' && n.e && n.e.k === 'call') n.e.want = ctx.fn ? funcs[ctx.fn] && funcs[ctx.fn].ret : INT_T;
      if (n.k === 'cast' && n.e.k === 'call') n.e.want = n.type;
      if (n.k === 'call' && n.user) {
        const { name } = n;
        if (ctx.vars.has(name)) throw new CError(`'${name}' é uma variável, não uma função`, n.pos);
        if (name === 'main') throw new CError('a main não pode ser chamada pelo programa', n.pos);
        if (funcs[name]) {
          checkArgs(funcs[name], n);
        } else {
          let u = unknown.find((c) => c.node.name === name);
          if (!u) unknown.push((u = { node: n, used: false, want: n.want || null, wantOf: n.wantOf || null }));
          u.used = u.used || !n.unused;
        }
      }
      Object.values(n).forEach(walk);
    };
    walk(stmts);
    if (unknown.length > 1) {
      const [a, b] = unknown.map((u) => u.node);
      throw new CError(`esta linha chama duas funções que ainda não existem (${a.name} e ${b.name}): chame uma de cada vez`, b.pos);
    }
    return unknown[0] || null;
  }

  /** O tipo que a função nova deve devolver, se quem recebe o valor é uma variável: a = f(...). */
  function wantType(found, ex) {
    if (!found || found.want || !found.wantOf) return;
    try {
      found.want = ex.typeOf(found.wantOf);
    } catch (e) {
      if (!(e instanceof CError)) throw e; // sem tipo conhecido, a sugestão fica int
    }
  }

  /** Uma declaração escrita como no C: int x, No *p. */
  function declText(t, name) {
    const base = t.base === 'struct' ? t.sname : (t.unsigned ? 'unsigned ' : '') + t.base;
    if (t.row) return `${base} ${'*'.repeat(t.ptr - 1)}${name}[][${t.row}]`; // uma matriz: int m[][4]
    return `${base} ${'*'.repeat(t.ptr)}${name}`;
  }

  /** O que se sabe da chamada a uma função nova, para conferir e sugerir o cabeçalho. */
  function callInfo(found, ex, bool) {
    const n = found.node;
    const types = ex.waits && ex.callTo === n.name ? ex.waitArgs : null;
    const taken = new Set();
    const params = n.args.map((a, i) => {
      let name = a.k === 'var' ? a.name : a.k === 'unary' && a.op === '&' && a.e.k === 'var' ? `p${a.e.name}` : null;
      if (name && Object.hasOwn(ex.s.defines, name)) name = null; // f(MAX): o parâmetro não pode se chamar MAX
      for (let k = 0; !name || taken.has(name); k++) name = 'abcdefgh'[k % 8] + (k >= 8 ? Math.floor(k / 8) : '');
      taken.add(name);
      // um array chega como ponteiro: a sugestão é int *v, e não int v[] (que também é aceito)
      return declText(types ? types[i] : INT_T, name);
    });
    const want = !bool && found.used && found.want ? found.want : null;
    const head = bool ? `bool ${n.name}` : want ? declText(want, n.name) : `${found.used ? 'int' : 'void'} ${n.name}`;
    return { name: n.name, argc: n.args.length, used: found.used, bool, want, hint: `${head}(${params.join(', ')}) {` };
  }

  function checkHeader(h, call) {
    if (h.name !== call.name) {
      throw new CError(`a chamada pede a função ${call.name}: escreva o cabeçalho dela, como ${call.hint}`, h.pos);
    }
    if (h.params.length !== call.argc) {
      const has = h.params.length === 1 ? '1 parâmetro' : `${h.params.length} parâmetros`;
      throw new CError(`${call.name} é chamada com ${countArgs(call.argc)}, mas o cabeçalho tem ${has}`, h.pos);
    }
    if (!h.ret && call.used) throw new CError(`a chamada usa o valor devolvido por ${call.name}: ela não pode ser void`, 0);
    // um ponteiro ou uma struct só cabe no mesmo tipo: int no lugar de No* não serve
    const w = call.want;
    if (w && h.ret && !sameType(w, h.ret) && (isPtr(w) || isStruct(w) || isPtr(h.ret) || isStruct(h.ret))) {
      throw new CError(`o valor devolvido por ${call.name} vai para ${typeName(w)}: ela precisa devolver ${typeName(w)}, como ${call.hint}`, 0);
    }
    if (call.bool && !(h.ret && h.ret.base === 'bool' && !h.ret.ptr)) {
      throw new CError(`${call.name} é usada como condição: ela precisa devolver bool`, 0);
    }
  }

  /** Para a tela: { fn, need, hint, caller } enquanto uma função é escrita, ou null. */
  function writing(state) {
    const p = state.pending;
    if (!p) return null;
    const d = state.defs[state.defs.length - 1];
    return { fn: d ? d.name : null, need: p.need, hint: p.call ? p.call.hint : null, caller: d ? d.name : 'main', depth: d ? d.ctl.length : 0 };
  }

  // ---------------------------------------------------------------- execução

  /** Quantas chamadas de função podem estar em andamento ao mesmo tempo: protege da recursão sem fim. */
  const MAX_DEPTH = 10;
  /** Proteção para laços aninhados: quantos passos uma linha digitada pode executar ao todo. */
  const MAX_VISITS = 5000;

  class Exec {
    /**
     * prior: a entrada das linhas anteriores do grupo, [{ owner, text }], quando a linha que
     * chamou uma função é executada de novo enquanto a função é escrita.
     */
    constructor(state, input = '', owner = state.lines, prior = []) {
      this.s = state;
      this.printed = '';
      // Entrada digitada para esta linha, uma linha do terminal por vez: cada uma só vai para
      // o buffer, e aparece no terminal, quando o scanf precisa dela. O que não for lido é descartado.
      // Cada pedaço lembra a linha (owner) que o recebeu e a posição dele entre os dela (idx).
      this.queue = [];
      for (const { owner: from, text } of [...prior, { owner, text: input }]) {
        let idx = this.queue.filter((q) => q.owner === from).length;
        for (const s of text.match(/[^\n]*\n|[^\n]+$/g) || []) this.queue.push({ s, owner: from, idx: idx++ });
      }
      this.fed = []; // o que já saiu da fila
      this.owner = owner; // a linha digitada; as visitas podem ser a linhas anteriores
      this.code = state.code; // os passos em execução: os da main ou os de uma função
      this.fn = null; // a função em execução; null é a main
      this.frameFrom = 0; // onde começam, em vars, as variáveis da função em execução
      this.ctlFrom = 0; // e, em ctl, os blocos dela
      this.calls = []; // as chamadas em andamento
      this.boolCalls = new Set(); // funções ainda não escritas usadas como condição
      this.waitArgs = null; // os tipos dos argumentos da chamada que espera uma função nova
      this.trace = [];
      this.line = null; // a linha em visita
      this.back = null; // o while cujo corpo acabou de terminar
      this.testing = null; // a volta que a condição em teste começaria, para as mensagens de erro
      // as anotações da visita atual: veja visit()
      this.changed = new Set();
      this.created = new Set();
    }

    // ------------------------------------------------------------ if, else e blocos

    top() { return this.s.ctl[this.s.ctl.length - 1]; }

    /**
     * Executa os passos de uma linha. Eles entram no fim de state.code, e pc anda por ele:
     * quando o corpo de um while termina, pc volta para o começo do corpo, que pode ter sido
     * digitado em linhas anteriores.
     */
    run(stmts, line, indent) {
      const { code } = this.s;
      this.code = code;
      const pc = code.length;
      for (const st of stmts) code.push({ st, line, indent });
      this.runCode(pc);
      if (!this.trace.some((v) => v.line === line) && this.line !== line) this.visit(line); // só um comentário
      this.endVisit(true);
    }

    /** Anda por this.code a partir de pc, até o fim. */
    runCode(pc) {
      const { code } = this;
      while (pc < code.length) {
        const at = code[pc];
        if (at.st.k !== 'else') this.closeIfs();
        if (!this.back) {
          this.visit(at.line);
          this.step(at.st, at.indent, pc);
          pc++;
        }
        pc = this.loop(pc);
      }
    }

    /** Se o corpo de um while terminou, testa a condição de novo. Devolve o próximo pc. */
    loop(pc) {
      while (this.back) {
        const f = this.back;
        const { st, line } = this.code[f.pc];
        this.visit(line, true);
        this.back = null;
        this.ran++;
        this.testing = f.lap; // o passo do for ainda é da volta que terminou
        if (st.inc) this.eval(st.inc);
        this.testing = f.lap + 1;
        const cond = this.eval(st.c).v !== 0;
        this.testing = null;
        this.conds.push(cond);
        if (cond) {
          if (f.lap >= MAX_LAPS) {
            this.testing = 0; // a mensagem já diz quantas voltas foram
            throw new CError(`o laço passou do limite de ${MAX_LAPS} voltas. ${this.code[f.pc + 1].st.k === 'empty'
              ? `O ; logo depois da condição do ${f.word} é o corpo dele: um laço que não faz nada`
              : 'Se ele deveria parar antes, confira se algo dentro dele faz a condição ficar falsa'}`, st.pos);
          }
          this.lap = f.lap + 1;
          this.s.ctl.push({ ...f, lap: this.lap });
          return f.pc + 1;
        }
        this.laps = f.lap;
        if (f.word === 'for') this.endScope(f.from);
        // o programa já saiu do laço: está no fim dele ou, se ele só tem uma linha, na próxima
        const end = this.code[pc - 1].line;
        this.at = end === line ? line + 1 : end;
        this.complete();
      }
      return pc;
    }

    /**
     * Começa a visita a uma linha: um passo da linha do tempo. Continuar na mesma linha não
     * começa outra, a não ser que um laço ou o fim de uma chamada volte para ela (again).
     */
    visit(line, again = false) {
      if (this.line === line && !again) return;
      if (this.line !== null) this.endVisit();
      if (this.trace.length >= MAX_VISITS) {
        this.line = null;
        throw new CError(`a execução passou de ${MAX_VISITS} passos nesta linha: use menos voltas nos laços ou menos chamadas recursivas`);
      }
      this.line = line;
      this.changed = new Set();
      this.created = new Set();
      this.conds = []; // resultado de cada condição de if ou while avaliada
      this.lap = 0; // a volta do while que começa aqui
      this.at = null; // onde o programa está, se não for na linha visitada
      this.laps = 0; // quantas voltas deu o while que termina aqui
      this.ran = 0; // quantos passos foram executados e quantos foram pulados
      this.skipped = 0;
      this.hasElse = false;
      this.ended = []; // variáveis que deixaram de existir
      this.consts = []; // onde estão, na linha, as constantes atribuídas a variáveis
      this.typedAt = this.fed.length; // a entrada lida nesta visita começa aqui
      this.termFrom = this.s.term.length;
      this.callTo = null; // a função que esta visita chama
      this.waits = false; // a função chamada ainda não foi escrita: o programa para aqui
      this.calledBy = null; // no cabeçalho de uma função: quem a chamou
      this.ret = null; // no return: o valor devolvido, e para quem
      this.backTo = null;
      this.exit = null; // o return da main: o valor com que o programa termina
    }

    /** Guarda a visita atual em trace, com a memória como ela ficou. */
    endVisit(isLast = false) {
      let { s: state } = this;
      if (!isLast) state = snapshot(state);
      // a entrada lida aqui pode ter sido digitada numa linha anterior do grupo: a visita é dela
      const fed = this.fed.slice(this.typedAt);
      this.trace.push({
        line: this.line,
        at: this.at === null ? this.line : this.at,
        owner: fed.length ? fed[0].owner : this.owner,
        state,
        created: [...this.created],
        changed: [...this.changed],
        conds: this.conds,
        lap: this.lap,
        laps: this.laps,
        skipped: this.skipped > 0 && !this.ran,
        elseRan: this.hasElse && this.ran > 0,
        ended: this.ended,
        consts: this.consts,
        typed: fed.map((q) => q.s),
        typedAt: fed.length ? fed[0].idx : 0,
        termFrom: this.termFrom,
        calls: this.callTo,
        waits: this.waits,
        calledBy: this.calledBy,
        ret: this.ret,
        backTo: this.backTo,
        exit: this.exit,
      });
    }

    /** Uma instrução inteira terminou: avança os ifs e os whiles que esperavam por ela. */
    complete() {
      const { ctl } = this.s;
      while (ctl.length && this.top().k !== 'block') {
        if (this.top().stage === 'then') {
          this.top().stage = 'after';
          return;
        }
        const f = ctl.pop();
        if (f.k === 'while' && f.run && f.cond && !this.s.exit) {
          this.back = f; // o método loop testa a condição de novo
          return;
        }
        if (f.word === 'for' && f.run) this.endScope(f.from); // não deu nenhuma volta
      }
    }

    /** As variáveis declaradas depois das from primeiras deixam de existir. */
    endScope(from) {
      for (const v of this.dropFrom(from)) {
        this.s.dead.push({ name: v.name, addr: v.addr, end: v.addr + this.bytesOf(v) });
        if (!v.parent) this.ended.push(v.name); // os campos somem junto com a struct
      }
    }

    /**
     * Tira de vars as variáveis depois das from primeiras, e as devolve. Os blocos do heap ficam: eles só
     * somem com free, e não quando o bloco ou a função em que nasceram termina.
     */
    dropFrom(from) {
      const out = this.s.vars.splice(from);
      this.s.vars.push(...out.filter((v) => v.heap));
      return out.filter((v) => !v.heap);
    }

    /**
     * Chama uma função do usuário: avalia os argumentos, cria as variáveis dela num quadro novo,
     * acima das de quem chamou, e executa os passos dela. Se ela ainda não foi escrita, ou não
     * terminou de ser, o programa para aqui (Suspend) até a próxima linha digitada.
     */
    callUser(n) {
      const f = this.s.funcs[n.name];
      const caller = this.fn || 'main';
      if (this.calls.length >= MAX_DEPTH) {
        if (!this.calls.includes(n.name)) throw new CError(`o programa passou de ${MAX_DEPTH} chamadas de função em andamento`, n.pos);
        const err = new CError(`a recursão de ${n.name} passou de ${MAX_DEPTH} chamadas em andamento: confira se o caso base vem antes da chamada recursiva e se ele é alcançado`, n.pos);
        err.deep = true; // a memória deste momento, com as chamadas abertas, vai junto com o erro, para a tela
        throw err;
      }
      const args = n.args.map((a) => this.eval(a));
      this.callTo = n.name;
      if (!f) {
        this.waits = true;
        this.waitArgs = args.map((r) => r.t);
        throw new Suspend();
      }
      checkArgs(f, n);
      const values = f.params.map((p, i) => this.coerce(args[i], p.type, `o parâmetro ${p.name} de ${n.name}`, n.args[i].pos));
      const saved = { code: this.code, fn: this.fn, frameFrom: this.frameFrom, ctlFrom: this.ctlFrom, stmt: this.stmt };
      const line = this.line;
      const { ctl, vars } = this.s;
      const from = vars.length;
      const depth = ctl.length;
      this.visit(f.head, true);
      this.calledBy = caller;
      this.calls.push(n.name);
      this.s.stack.push(n.name);
      // o registro da chamada, para o modo blocos da memória: fica depois que ela termina
      const open = openCall(this.s);
      const id = this.s.calls.length;
      // a chamada é parte de uma atribuição ou de um return: o texto da instrução e onde ela está nele.
      // run junta as chamadas da mesma execução da instrução: é o id da primeira.
      const cur = this.stmt && this.stmt.src === n.stmt ? this.stmt : null;
      if (cur && cur.run === null) Object.assign(cur, { run: id, values: this.knownValues(n.stmt) });
      const expr = cur && { text: n.stmt.text, from: n.pos - n.stmt.off, to: n.end - n.stmt.off, run: cur.run, values: cur.values };
      this.s.calls.push({ id, fn: n.name, args: values.map((v, i) => ({ v, t: f.params[i].type, arr: !!args[i].arr })),
        parent: open ? open.id : null, at: this.s.nextAddr, ret: null, done: false, vars: null, ...(expr && { expr }) });
      ctl.push({ k: 'block', run: true, from, names: [], indent: 0, fn: n.name, call: true });
      Object.assign(this, { code: f.code, fn: n.name, frameFrom: from, ctlFrom: depth });
      f.params.forEach((p, i) => {
        const v = this.declare({ name: p.name, type: p.type, isArray: false, arrayLen: null, init: null, pos: p.pos });
        if (v.struct) {
          this.writeStruct(v, values[i]); // uma cópia da struct: o parâmetro recebe o valor de cada campo
          return;
        }
        v.values[0] = values[i];
        if (isPtr(p.type)) markArray(v, 0, args[i].arr);
      });
      let r;
      try {
        this.runCode(0);
        throw new Suspend(); // os passos acabaram antes do } da função: ela ainda está sendo escrita
      } catch (e) {
        if (!(e instanceof Return)) throw e;
        r = e.value;
      }
      this.ret = r;
      this.backTo = caller;
      Object.assign(this, saved);
      this.calls.pop();
      this.back = null;
      // de volta a quem chamou: o quadro da função some
      this.visit(line, true);
      this.s.stack.pop();
      ctl.length = depth;
      // O registro muda uma vez só, aqui. As memórias das visitas anteriores o compartilham, e sabem
      // que, para elas, a chamada não tinha terminado pelo relógio: end é maior que o clock delas.
      Object.assign(this.s.calls[id], { done: true, ret: r, end: ++this.s.clock,
        vars: vars.slice(from).filter((v) => !v.heap).map((v) => ({ ...v, values: [...v.values] })) });
      for (const v of this.dropFrom(from)) {
        this.s.dead.push({ name: v.name, addr: v.addr, end: v.addr + this.bytesOf(v), fn: n.name });
      }
      return r || { v: 0, t: INT_T };
    }

    /**
     * As partes da instrução src que não chamam funções nem mudam nada (n, v[0], 2 * n, *p...), com o valor
     * que têm agora, na chamada: { from, to, text }, com from e to no texto da instrução. O modo blocos as
     * escreve no lugar do código: 3 * [bloco], em vez de n * [bloco]. Uma parte que daria erro fica como está.
     */
    knownValues(src) {
      const PURE = new Set(['var', 'num', 'index', 'member', 'bin', 'unary', 'cast', 'sizeofType', 'sizeofExpr']);
      const pure = (n) => PURE.has(n.k) && [n.l, n.r, n.e, n.a, n.i].every((c) => !c || pure(c));
      const out = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (n.k === 'call') {
          if (!n.user) n.args.forEach(walk); // sqrt(n): o n vira o valor; os argumentos de uma do usuário somem no bloco
          return;
        }
        if (pure(n) && n.from !== undefined) {
          const literal = n.k === 'num' || (n.k === 'unary' && n.e.k === 'num');
          if (literal) return;
          try {
            const r = this.eval(n);
            if (!isStruct(r.t)) out.push({ from: n.from - src.off, to: n.to - src.off, text: formatValue(this.s, r.v, r.t).text });
          } catch (e) {
            if (!(e instanceof CError)) throw e;
          }
          return;
        }
        for (const c of [n.l, n.r, n.e, n.a, n.i, n.rhs]) walk(c);
        if (n.k === 'list') n.items.forEach(walk);
      };
      src.roots.forEach(walk);
      return out;
    }

    /** Não veio um else: os ifs que podiam ter um terminaram. */
    closeIfs() {
      while (!this.back && this.top() && this.top().stage === 'after') {
        this.s.ctl.pop();
        this.complete();
      }
    }

    /** Executa um passo, ou só confere os nomes se ele estiver num trecho pulado. */
    step(st, indent, pc) {
      this.at = null;
      this.stmt = st.src ? { src: st.src, run: null } : null; // a instrução em execução, para as chamadas dela
      const { ctl } = this.s;
      const f = this.top();
      const owner = f && (f.k === 'while' ? f.word : f.stage === 'then' ? 'if' : 'else');
      if (st.k === 'else') {
        if (!f || f.stage !== 'after') {
          throw new CError('este else não tem um if logo antes dele (confira se há um ; depois da condição ou se faltaram chaves)', st.pos);
        }
        f.stage = 'else';
        this.hasElse = true;
        this.count(isRunning(this.s));
        return;
      }
      const run = isRunning(this.s);
      if (st.k === 'close') {
        if (!f) throw new CError("este } não fecha nenhum bloco: o } do main já está na última linha", st.pos);
        if (f.k !== 'block') throw new CError(`faltou a instrução do ${owner} antes do }`, st.pos);
        if (f.call) {
          // o } do fim de uma função: ela termina sem return
          const fn = this.s.funcs[f.fn];
          if (fn.ret) throw new CError(`a função ${f.fn} chegou ao fim sem return: ela precisa devolver um ${typeName(fn.ret)}`, st.pos);
          throw new Return(null);
        }
        ctl.pop();
        this.endScope(f.from);
        this.complete();
        return;
      }
      if (st.k === 'open') {
        ctl.push({ k: 'block', run, from: this.s.vars.length, names: [], indent });
        return;
      }
      this.count(run);
      if (st.k === 'if' || st.k === 'while' || st.k === 'for') {
        const loop = st.k === 'if' ? null : { k: 'while', word: st.k, run, cond: false, pc, lap: 1, indent };
        if (st.k === 'for') {
          // o início do for tem escopo próprio, como um bloco
          Object.assign(loop, { from: this.s.vars.length, names: [] });
          const outer = ctl.findLast((x) => x.k === 'while');
          if (outer) this.testing = outer.lap; // um erro aqui é da volta do laço de fora, e não deste
          ctl.push(loop);
          if (st.init && run) {
            this.noteConsts(st.init);
            this.exec(st.init);
          } else {
            this.checkNames(st.init);
          }
          this.checkNames(st.inc);
        }
        this.checkNames(st.c);
        this.checkBool(st.c, st.k);
        const cond = run && this.eval(st.c).v !== 0;
        this.testing = null;
        if (run) this.conds.push(cond);
        if (!loop) {
          ctl.push({ k: 'if', run, cond, stage: 'then', indent });
          return;
        }
        if (cond) this.lap = 1;
        loop.cond = cond;
        if (st.k === 'while') ctl.push(loop);
        return;
      }
      if (st.k === 'decl' && f && f.k !== 'block') {
        throw new CError(`uma declaração não pode ser a instrução do ${owner}: coloque-a entre { }`, st.decls[0].pos);
      }
      if (st.k === 'return' && this.fn) {
        this.doReturn(st, run); // se executado, termina a chamada
        this.complete();
        return;
      }
      if (st.k === 'return' && !st.e) throw new CError('a main devolve int: escreva o valor, como return 0;', st.pos);
      if (!run) this.checkNames(st);
      else if (st.k === 'return') {
        // o return da main termina o programa: daqui em diante, nada mais é executado
        const v = this.coerce(this.eval(st.e), INT_T, 'o valor devolvido pela main', st.e.pos);
        this.s.exit = { v, names: [] }; // names: as variáveis declaradas depois, que não chegam a existir
        this.exit = v;
      } else {
        this.noteConsts(st);
        this.exec(st);
      }
      this.complete();
    }

    /** return numa função: confere o valor e, se for executado, termina a chamada. */
    doReturn(st, run) {
      const f = this.s.funcs[this.fn];
      if (st.e && !f.ret) throw new CError(`a função ${this.fn} é void: o return dela não leva valor`, st.e.pos);
      if (!st.e && f.ret) throw new CError(`a função ${this.fn} devolve ${typeName(f.ret)}: escreva o valor, como return x;`, st.pos);
      if (!run) {
        this.checkNames(st.e);
        return;
      }
      throw new Return(st.e && { v: this.coerce(this.eval(st.e), f.ret, `o valor devolvido por ${this.fn}`, st.e.pos), t: f.ret });
    }

    /**
     * A condição do if, do while e do for precisa ser um booleano: um valor bool, uma comparação, ou uma
     * combinação deles com &&, || e !. O C aceitaria qualquer número, e até if (x = 5).
     * Confere sem executar, para valer também nas partes que não seriam avaliadas.
     */
    checkBool(n, word) {
      if (n.k === 'assign') {
        throw new CError(n.op === '='
          ? 'o = guarda um valor, não compara: para comparar, use =='
          : `a condição do ${word} precisa ser um booleano, e ${n.op} muda a variável`, n.pos);
      }
      if (n.k === 'bin') {
        if (COMPARE_OPS.has(n.op)) return;
        if (n.op === '&&' || n.op === '||') {
          this.checkBool(n.l, word);
          this.checkBool(n.r, word);
          return;
        }
        if (n.op === '&' || n.op === '|') {
          throw new CError(`o ${n.op} opera nos bits: para combinar condições, use ${n.op}${n.op}`, n.pos);
        }
      }
      if (n.k === 'unary' && n.op === '!') {
        this.checkBool(n.e, word);
        return;
      }
      if (n.k === 'call' && n.user && !this.s.funcs[n.name]) {
        this.boolCalls.add(n.name); // o cabeçalho dela, ainda não escrito, vai precisar devolver bool
        return;
      }
      const t = this.typeOf(n);
      if (n.isBool || (t && t.base === 'bool' && !t.ptr)) return;
      const example = n.k === 'var' ? `${n.name} != ${t && t.ptr ? 'NULL' : 0}` : 'x > 0';
      let what = n.k === 'var' && t ? `, e ${n.name} é ${typeName(t)}` : '';
      if (n.k === 'call' && n.user) what = `, e ${n.name} devolve ${t ? typeName(t) : 'void'}`;
      throw new CError(`a condição do ${word} precisa ser um booleano${what}: use uma variável bool ou uma comparação, como ${example}`, n.pos);
    }

    /** O tipo de uma expressão que designa memória (ou de um cast), sem executar; null nas outras. */
    typeOf(n) {
      if (n.k === 'cast') return n.type;
      if (n.k === 'member') {
        let t = this.typeOf(n.e);
        if (!t) return null;
        if (n.arrow) {
          if (t.ptr !== 1) return null;
          t = pointee(t);
        }
        const def = isStruct(t) && this.s.types[t.struct];
        const f = def && def.fields.find((x) => x.name === n.name);
        if (f && f.cols) return pointerTo(pointerTo(f.type)); // a.notas[i][j]: como uma matriz
        return f ? (f.isArray ? pointerTo(f.type) : f.type) : null;
      }
      if (n.k === 'call') return n.user && this.s.funcs[n.name] ? this.s.funcs[n.name].ret : null;
      if (n.k === 'var') {
        const def = this.define(n.name);
        if (def) return def.t;
        const all = [...this.scope(), ...(this.s.exit && !this.fn ? this.s.exit.names : []),
          ...this.s.ctl.slice(this.ctlFrom).flatMap((f) => f.names || [])];
        const v = all.findLast((v) => v.name === n.name);
        if (v && v.cols) return pointerTo(pointerTo(v.type)); // m[i] é uma linha (um ponteiro), e m[i][j], um elemento
        if (v && v.type.row) return pointerTo(v.type); // o parâmetro int m[][4], do mesmo jeito
        return v ? (v.isArray ? pointerTo(v.type) : v.type) : null;
      }
      if (n.k === 'index' || (n.k === 'unary' && n.op === '*')) {
        const t = this.typeOf(n.k === 'index' ? n.a : n.e);
        return t && t.ptr ? pointee(t) : null;
      }
      if (n.k === 'unary' && n.op === '&') {
        const t = this.typeOf(n.e);
        return t && pointerTo(t);
      }
      if (n.k === 'preinc' || n.k === 'postinc') {
        const t = this.typeOf(n.e);
        return t && t.ptr ? t : null; // *p++ serve; b++ não é uma condição
      }
      if (n.k === 'bin' && (n.op === '+' || n.op === '-')) {
        return [this.typeOf(n.l), this.typeOf(n.r)].find((t) => t && t.ptr) || null;
      }
      return null;
    }

    /** Guarda a posição das constantes de int a = 10; e de a = 10;, mas não as de a = 2 + 2; nem a += 10; */
    noteConsts(st) {
      let values = [];
      // numa matriz, os valores de cada linha também: { {1, 2}, {3, 4} }
      const items = (e) => (e && e.k === 'list' ? e.items.flatMap((x) => (x.k === 'list' ? x.items : [x])) : [e]);
      if (st.k === 'decl') values = st.decls.flatMap(({ init }) => items(init));
      else if (st.k === 'expr' && st.e.k === 'assign' && st.e.op === '=') values = [st.e.rhs];
      for (const e of values) {
        if (e && e.lit && !isVarName(this.s, e.lit.name)) this.consts.push({ from: e.lit.from, to: e.lit.to });
      }
    }

    count(run) {
      if (run) this.ran++;
      else this.skipped++;
    }

    /** Num trecho pulado nada roda, mas, como no compilador, as variáveis precisam existir. */
    checkNames(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) {
        n.forEach((x) => this.checkNames(x));
      } else if (n.k === 'decl') {
        // fora de qualquer bloco, só se chega aqui depois do return da main
        const top = this.top();
        const names = top ? top.names : this.s.exit.names;
        for (const d of n.decls) {
          this.notDefine(d.name, d.pos);
          if (names.some((v) => v.name === d.name) || (!top && this.s.vars.some((v) => v.name === d.name))) throw new CError(`a variável '${d.name}' já foi declarada`, d.pos);
          this.checkNames(d.arrayLen);
          names.push({ name: d.name, type: d.type, isArray: d.isArray, ...(d.cols && { cols: true }) });
          this.checkNames(d.init);
        }
      } else if (n.k === 'var') {
        const skipped = [...this.s.ctl.slice(this.ctlFrom).flatMap((f) => f.names || []), ...(this.s.exit && !this.fn ? this.s.exit.names : [])]
          .some((v) => v.name === n.name);
        if (skipped || n.name === 'NULL' || this.define(n.name) || this.scope().some((v) => v.name === n.name)) return;
        const k = CONSTS[n.name];
        if (!k) this.find(n.name, n.pos); // dá o erro de variável não declarada
        else if (!this.s.libs.includes(k.lib)) throw new CError(`${n.name} é da biblioteca ${k.lib}: ${includeHint(k.lib)}`, n.pos);
      } else {
        Object.values(n).forEach((x) => this.checkNames(x));
      }
    }

    /**
     * Uma matriz, int m[linhas][colunas]: uma variável só, com as linhas uma depois da outra em values, como na
     * memória do C, e cols, o número de colunas. m[i][j] é a célula i * cols + j (matrixCell).
     */
    declareMatrix(d, rows, cols) {
      const v = isStruct(d.type)
        ? this.declareStruct({ ...d, init: null }, rows * cols, cols)
        : this.declare({ ...d, cols: undefined, arrayLen: { k: 'num', v: rows * cols, isFloat: false }, init: null, isMatrix: true });
      v.cols = cols;
      if (d.init) this.initMatrix(v, d.init, d.pos);
      return v;
    }

    /**
     * O valor inicial de uma matriz (uma variável ou um campo de struct): com chaves por linha, { {1, 2}, {3, 4} },
     * com tudo seguido, { 1, 2, 3, 4 }, ou, numa matriz de char, com um texto por linha. Numa matriz de structs,
     * cada elemento é uma lista: { {{1, 2}, {3, 4}}, ... } por linha, ou { {1, 2}, {3, 4}, ... } seguidos.
     */
    initMatrix(v, init, pos) {
      const cols = v.cols;
      const elems = v.struct ? kidsOf(this.s, v) : null;
      const rows = (elems ? elems.length : v.values.length) / cols;
      const dims = `${v.name}[${rows}][${cols}]`;
      if (init.k !== 'list') throw new CError(`use chaves para inicializar a matriz ${v.name}, como { {1, 2}, {3, 4} }`, init.pos || pos);
      const zero = { v: 0, t: INT_T };
      const set = (k, item) => {
        if (elems) {
          if (item) this.initStruct(elems[k], item, pos);
          else {
            for (const c of leavesOf(this.s, elems[k])) {
              c.v.values[c.idx] = convert(0, c.v.type);
              this.changed.add(cellId(c));
            }
          }
          return;
        }
        if (item && item.k === 'list') throw new CError(`chaves demais: cada linha de ${v.name} vai entre chaves uma vez só`, item.pos);
        this.assignCell({ v, idx: k }, item ? this.eval(item) : zero, pos);
      };
      const nested = elems
        ? init.items.some((it) => it.k === 'list' && it.items.some((x) => x.k === 'list'))
        : init.items.some((it) => it.k === 'list' || it.k === 'str');
      if (!nested) {
        // todos os valores seguidos, linha por linha
        if (init.items.length > rows * cols) throw new CError(`valores demais para ${dims}`, init.pos);
        for (let k = 0; k < rows * cols; k++) set(k, init.items[k]);
        return;
      }
      if (init.items.length > rows) throw new CError(`linhas demais para ${dims}`, init.pos);
      for (let r = 0; r < rows; r++) {
        const item = init.items[r];
        if (item && item.k === 'str') {
          // char nomes[3][10] = {"Ana", "Bia"}: um texto por linha
          if (elems || v.type.base !== 'char' || v.type.ptr) throw new CError('texto entre aspas só inicializa linhas de matrizes de char', item.pos);
          if (item.v.length > cols) throw new CError(`o texto "${item.v}" não cabe numa linha de ${v.name}, que tem ${cols} posições`, item.pos);
          for (let c = 0; c < cols; c++) {
            v.values[r * cols + c] = c < item.v.length ? convert(item.v.charCodeAt(c), v.type) : 0;
            this.changed.add(cellId({ v, idx: r * cols + c }));
          }
          continue;
        }
        if (item && item.k !== 'list') throw new CError(`cada linha de ${v.name} vai entre chaves: { {1, 2}, {3, 4} }`, item.pos);
        const vals = item ? item.items : [];
        if (vals.length > cols) throw new CError(`valores demais na linha ${r} de ${v.name}, que tem ${cols} colunas`, item.pos);
        for (let c = 0; c < cols; c++) set(r * cols + c, vals[c]);
      }
    }

    /** O campo de e.campo ou p->campo, se for uma matriz: a variável dele. Sem executar nada se não for. */
    memberMatrix(n) {
      let t = this.typeOf(n.e);
      if (!t) return null;
      if (n.arrow) {
        if (t.ptr !== 1) return null;
        t = pointee(t);
      }
      const def = isStruct(t) && this.s.types[t.struct];
      const f = def && def.fields.find((x) => x.name === n.name);
      return f && f.cols ? this.member(n) : null;
    }

    /**
     * Se a expressão n é o nome de uma matriz, ou de um parâmetro que aponta para uma (int m[][4]): { v, start,
     * cols, name }, com v a matriz e start a célula onde começa a linha 0. Senão, null.
     */
    matrixBase(n) {
      if (n.k === 'member') {
        const kid = this.memberMatrix(n);
        return kid && { v: kid, start: 0, cols: kid.cols, name: kid.name };
      }
      if (n.k !== 'var' || this.define(n.name)) return null;
      const v = this.scope().findLast((x) => x.name === n.name);
      if (!v) return null;
      if (v.cols) return { v, start: 0, cols: v.cols, name: v.name };
      if (!v.type.row || v.isArray) return null;
      const addr = this.read({ v, idx: 0 }, n.pos);
      if (addr === 0) throw new CError('acesso por ponteiro NULL (num programa real: segmentation fault)', n.pos);
      let c = cellAt(this.s, addr);
      if (v.type.base === 'struct') {
        // numa matriz de structs, o endereço é o de um elemento, m[i][0]
        const el = recordAt(this.s, addr, v.type.struct);
        const arr = el && this.s.vars.find((x) => x.id === el.parent && x.cols);
        c = arr && { v: arr, idx: kidsOf(this.s, arr).indexOf(el) };
      }
      if (!c || c.v.cols !== v.type.row || c.idx % c.v.cols) {
        throw new CError(`${v.name} não aponta para o começo de uma linha de uma matriz de ${v.type.row} colunas`, n.pos);
      }
      return { v: c.v, start: c.idx, cols: c.v.cols, name: v.name };
    }

    /** m[i][j]: a célula, com os limites de cada dimensão conferidos. forAddress: &m[i][n] é o fim da linha. */
    matrixCell(b, iNode, jNode, pos, forAddress) {
      const m = { name: b.name, cols: b.cols };
      const rows = ((b.v.struct ? b.v.count : b.v.values.length) - b.start) / b.cols;
      const at = (node, what) => {
        const r = this.eval(node);
        if (isPtr(r.t) || isFloatT(r.t)) throw new CError(`o índice d${what} precisa ser um inteiro`, node.pos);
        return r.v;
      };
      const i = at(iNode, 'a linha');
      const j = at(jNode, 'a coluna');
      if (i < 0 || i >= rows) throw new CError(`linha ${i} fora dos limites de ${m.name} (linhas válidas: 0 a ${rows - 1})`, pos);
      if (j < 0 || j > m.cols || (j === m.cols && !forAddress)) {
        throw new CError(`coluna ${j} fora dos limites de ${m.name} (colunas válidas: 0 a ${m.cols - 1})`, pos);
      }
      const idx = b.start + i * m.cols + j;
      if (!b.v.struct) return { v: b.v, idx };
      // numa matriz de structs, o elemento (logo depois do fim, com &, só o endereço, como em structIndex)
      const elems = kidsOf(this.s, b.v);
      return idx < elems.length ? { v: elems[idx], idx: 0 } : { v: b.v, idx };
    }

    /** m[i]: o endereço do começo da linha i, como um ponteiro para o primeiro elemento dela. */
    matrixRow(b, iNode, pos) {
      const rows = ((b.v.struct ? b.v.count : b.v.values.length) - b.start) / b.cols;
      const r = this.eval(iNode);
      if (isPtr(r.t) || isFloatT(r.t)) throw new CError('o índice da linha precisa ser um inteiro', iNode.pos);
      if (r.v < 0 || r.v >= rows) throw new CError(`linha ${r.v} fora dos limites de ${b.name} (linhas válidas: 0 a ${rows - 1})`, pos);
      return { v: b.v.addr + (b.start + r.v * b.cols) * this.size(b.v.type), t: pointerTo(b.v.type), arr: true };
    }

    /** Uma variável nova não pode ter o nome de uma constante do #define. */
    notDefine(name, pos) {
      const def = this.define(name);
      if (def) throw new CError(`'${name}' é o nome de uma constante (#define ${name} ${def.src}): escolha outro nome para a variável`, pos);
    }

    /** A constante do #define com este nome, ou undefined. */
    define(name) {
      return Object.hasOwn(this.s.defines, name) ? this.s.defines[name] : undefined;
    }

    /** As variáveis visíveis: as da função em execução (ou da main). */
    scope() {
      return this.frameFrom ? this.s.vars.slice(this.frameFrom) : this.s.vars;
    }

    find(name, pos) {
      const v = this.scope().findLast((v) => v.name === name); // a do bloco mais de dentro
      if (v) return v;
      if (this.define(name)) {
        throw new CError(`${name} é uma constante (#define ${name} ${this.define(name).src}), e não uma variável: o valor dela não muda, e ela não tem endereço`, pos);
      }
      // existe, mas em outra função: a main, ou quem chamou esta
      const other = this.s.vars.findLast((x) => x.name === name);
      const owner = other ? other.fn || 'main' : this.s.foreign && this.s.foreign[name];
      if (owner && owner !== (this.fn || 'main')) {
        throw new CError(`a variável '${name}' é ${owner === 'main' ? 'da main' : `da função ${owner}`}, e não existe dentro de ${this.fn || 'main'}: cada função só enxerga as próprias variáveis. Para usar o valor, passe-o como parâmetro`, pos);
      }
      throw new CError(`a variável '${name}' não foi declarada`, pos);
    }

    read(cell, pos) {
      const val = cell.v.values[cell.idx];
      if (val === undefined) {
        throw new CError(`${cellName(cell)} ainda não recebeu um valor (contém lixo de memória)`, pos);
      }
      return val;
    }

    /** O tamanho de um tipo, e o de uma variável, em bytes. */
    size(t) { return sizeOf(t, this.s); }
    bytesOf(v) { return bytesOf(this.s, v); }

    /** O valor de uma posição de memória: o de uma célula, ou o de uma struct inteira (as células dela). */
    valueOf(c, pos) {
      if (c.v.struct) {
        return { v: leavesOf(this.s, c.v).map((x) => x.v.values[x.idx]), t: c.v.type };
      }
      return { v: this.read(c, pos), t: c.v.type, arr: fromArray(c.v, c.idx) };
    }

    /** Copia um valor struct (as células, em ordem) para a struct rec. Copiar campos sem valor também vale. */
    writeStruct(rec, values) {
      leavesOf(this.s, rec).forEach((c, i) => {
        c.v.values[c.idx] = values[i];
        this.changed.add(cellId(c));
      });
    }

    assignStruct(rec, r, pos) {
      if (!isStruct(r.t) || r.t.struct !== rec.type.struct) {
        throw new CError(`tipos incompatíveis: ${rec.name} é ${typeName(rec.type)}, mas o valor é ${typeName(r.t)}`, pos);
      }
      this.writeStruct(rec, r.v);
    }

    assignCell(cell, r, pos) {
      if (cell.v.struct) {
        this.assignStruct(cell.v, r, pos);
        return;
      }
      cell.v.values[cell.idx] = this.coerce(r, cell.v.type, cellName(cell), pos);
      if (isPtr(cell.v.type)) markArray(cell.v, cell.idx, r.arr);
      this.changed.add(cellId(cell));
    }

    /** O valor r convertido para o tipo target, ou um erro se não couber nele. what: quem recebe. */
    coerce(r, target, what, pos) {
      if (r.alloc) return this.allocate(r.alloc, target, what, pos);
      if (isStruct(target) || isStruct(r.t)) {
        if (isStruct(target) && isStruct(r.t) && r.t.struct === target.struct) return r.v;
        throw new CError(`tipos incompatíveis: ${what} é ${typeName(target)}, mas o valor é ${typeName(r.t)}`, pos);
      }
      if (isPtr(target)) {
        if (isPtr(r.t)) {
          if (!sameType(r.t, target)) {
            throw new CError(`tipos incompatíveis: ${what} é ${typeName(target)}, mas o valor é ${typeName(r.t)}`, pos);
          }
        } else if (r.v !== 0 || isFloatT(r.t)) {
          throw new CError(`${what} é um ponteiro: ele guarda endereços, como &variavel`, pos);
        }
      } else if (isPtr(r.t)) {
        throw new CError(`${what} é ${typeName(target)} e não guarda endereços (${typeName(r.t)}). Faltou um * ?`, pos);
      } else if (target.base === 'bool' && r.v !== 0 && r.v !== 1) {
        // Em C, qualquer valor diferente de zero viraria true; aqui o bool é estrito.
        const shown = isFloatT(r.t) ? formatFloat(r.v, r.t.base) : String(r.v);
        throw new CError(`${what} é bool: só aceita true, false, 0 ou 1 (recebeu ${shown})`, pos);
      }
      return convert(r.v, target);
    }

    exec(stmt) {
      if (stmt.k === 'decl') stmt.decls.forEach((d) => this.declare(d));
      else if (stmt.k === 'expr') {
        const e = stmt.e;
        if (e.k === 'call' && ['malloc', 'calloc', 'realloc'].includes(e.name)) {
          throw new CError(`o endereço devolvido pelo ${e.name} se perde aqui: guarde-o num ponteiro, como int *p = ${e.name}(...);`, e.pos);
        }
        this.eval(e);
      }
    }

    declare(d) {
      this.notDefine(d.name, d.pos);
      // num bloco de dentro, dá para repetir o nome de uma variável de fora
      const block = this.top();
      if (this.s.vars.slice(block ? block.from : 0).some((v) => v.name === d.name)) {
        throw new CError(`a variável '${d.name}' já foi declarada`, d.pos);
      }
      let len = 1;
      if (d.isArray) {
        if (d.arrayLen) {
          const r = this.eval(d.arrayLen);
          if (isPtr(r.t) || isFloatT(r.t)) throw new CError('o tamanho do array precisa ser um inteiro', d.pos);
          len = r.v;
        } else if (d.init && d.init.k === 'list') {
          len = d.init.items.length;
          // int m[][3] = {1, 2, 3, 4}: sem chaves por linha, as linhas são as que os valores enchem
          if (d.cols && !d.init.items.some((it) => it.k === 'list' || it.k === 'str')) len = -1;
        } else if (d.init && d.init.k === 'str') {
          len = d.init.v.length + 1;
        } else {
          throw new CError(`informe o tamanho do array '${d.name}', como ${d.name}[3]`, d.pos);
        }
        let cols = 0;
        if (d.cols) {
          const r = this.eval(d.cols);
          if (isPtr(r.t) || isFloatT(r.t)) throw new CError('o número de colunas da matriz precisa ser um inteiro', d.pos);
          cols = r.v;
          if (cols <= 0) throw new CError('o número de colunas da matriz precisa ser maior que zero', d.pos);
          if (cols > MAX_ARRAY) throw new CError(`use matrizes de até ${MAX_ARRAY} colunas, para caber na tela`, d.pos);
          if (len === -1) len = Math.ceil(d.init.items.length / cols);
        }
        if (len <= 0) throw new CError(`o ${cols ? 'número de linhas da matriz' : 'tamanho do array'} precisa ser maior que zero`, d.pos);
        if (len > MAX_ARRAY && !d.isMatrix) {
          throw new CError(cols ? `use matrizes de até ${MAX_ARRAY} linhas, para caber na tela` : `use arrays de até ${MAX_ARRAY} posições, para caber na tela`, d.pos);
        }
        if (cols) return this.declareMatrix(d, len, cols);
      }

      if (isStruct(d.type)) return this.declareStruct(d, len);
      const es = this.size(d.type);
      const addr = Math.ceil(this.s.nextAddr / es) * es; // alinhamento
      const hidden = this.scope().filter((v) => v.name === d.name).length;
      // na tela, a variável de uma função leva o nome dela: soma.x; na recursão, o nível também: fat@2.n
      let fnId = this.fn;
      if (fnId) {
        const level = this.s.calls.filter((c) => !c.done && c.fn === fnId).length;
        if (level > 1) fnId += `@${level}`;
      }
      const id = (fnId ? `${fnId}.` : '') + (hidden ? `${d.name}#${hidden + 1}` : d.name);
      const v = { name: d.name, id, type: d.type, isArray: d.isArray, addr, values: new Array(len).fill(undefined) };
      if (this.fn) {
        v.fn = this.fn;
        const c = openCall(this.s);
        if (c) v.call = c.id;
      }
      this.s.vars.push(v);
      this.s.nextAddr = addr + es * len;
      this.checkStack(addr);
      this.created.add(id);

      const init = d.init;
      if (!init) return v;
      if (d.isArray) {
        if (init.k === 'list') {
          if (init.items.length > len) throw new CError(`valores demais para ${d.name}[${len}]`, init.pos);
          for (let i = 0; i < len; i++) {
            const r = i < init.items.length ? this.eval(init.items[i]) : { v: 0, t: INT_T };
            this.assignCell({ v, idx: i }, r, d.pos);
          }
        } else if (init.k === 'str') {
          if (d.type.base !== 'char' || d.type.ptr) {
            throw new CError('texto entre aspas só inicializa arrays de char', init.pos);
          }
          if (init.v.length > len) throw new CError(`o texto não cabe em ${d.name}[${len}]`, init.pos);
          for (let i = 0; i < len; i++) {
            v.values[i] = i < init.v.length ? convert(init.v.charCodeAt(i), d.type) : 0;
          }
        } else {
          throw new CError(`use { ... } para inicializar o array ${d.name}`, d.pos);
        }
      } else {
        let e = init;
        if (init.k === 'list') {
          if (init.items.length !== 1) throw new CError(`${d.name} não é um array: use um único valor`, init.pos);
          e = init.items[0];
        }
        this.assignCell({ v, idx: 0 }, this.eval(e), d.pos);
      }
      return v;
    }

    /** A pilha cresceu até encostar no heap? */
    checkStack(addr) {
      if (addr < HEAP_START && this.s.nextAddr > HEAP_START) throw new CError('a memória da pilha acabou: ela chegou ao começo do heap', 0);
    }

    /** O id de uma variável nova: o nome, com a função (soma.x), o nível da recursão (fat@2.n) e #2 se esconde outra. */
    newId(name) {
      const hidden = this.scope().filter((v) => v.name === name).length;
      let fnId = this.fn;
      if (fnId) {
        const level = this.s.calls.filter((c) => !c.done && c.fn === fnId).length;
        if (level > 1) fnId += `@${level}`;
      }
      return (fnId ? `${fnId}.` : '') + (hidden ? `${name}#${hidden + 1}` : name);
    }

    /** Uma variável struct (ou um array delas): o registro dela e, logo depois, os campos. */
    declareStruct(d, len, cols = 0) {
      const def = this.s.types[d.type.struct];
      const addr = Math.ceil(this.s.nextAddr / def.align) * def.align;
      const owner = {};
      if (this.fn) {
        owner.fn = this.fn;
        const c = openCall(this.s);
        if (c) owner.call = c.id;
      }
      const id = this.newId(d.name);
      const rec = { name: d.name, id, type: d.type, isArray: d.isArray, addr, values: [], struct: true, count: len, ...owner, ...(cols && { cols }) };
      this.s.vars.push(rec);
      if (d.isArray) this.structElements(rec, owner);
      else this.structFields(rec, owner);
      this.s.nextAddr = addr + def.size * len;
      this.checkStack(addr);
      this.created.add(id);
      if (d.init) this.initStruct(rec, d.init, d.pos);
      return rec;
    }

    /** Os campos da struct r, um por um; os de tipo struct têm os seus próprios campos. owner: fn e call. */
    structFields(r, owner) {
      for (const f of this.s.types[r.type.struct].fields) {
        const at = r.addr + f.offset;
        const kid = { name: `${r.name}.${f.name}`, id: `${r.id}.${f.name}`, label: f.name, parent: r.id, type: f.type, isArray: f.isArray, addr: at, ...owner };
        if (f.cols) kid.cols = f.cols; // um campo matriz: int notas[3][4]
        if (isStruct(f.type)) {
          Object.assign(kid, { values: [], struct: true, count: f.len });
          this.s.vars.push(kid);
          if (f.isArray) this.structElements(kid, owner);
          else this.structFields(kid, owner);
        } else {
          kid.values = new Array(f.len).fill(undefined);
          this.s.vars.push(kid);
        }
      }
    }

    /** Os elementos do array de structs arr, a partir do elemento first (o realloc aumenta um array no lugar). */
    structElements(arr, owner, first = 0) {
      const size = this.size(arr.type);
      for (let i = first; i < arr.count; i++) {
        // numa matriz de structs, o elemento é m[1][2]
        const at = arr.cols ? `[${Math.floor(i / arr.cols)}][${i % arr.cols}]` : `[${i}]`;
        const el = { name: arr.name + at, id: arr.id + at, label: at, parent: arr.id, type: arr.type,
          isArray: false, addr: arr.addr + i * size, values: [], struct: true, count: 1, ...owner };
        this.s.vars.push(el);
        this.structFields(el, owner);
      }
    }

    /** Inicializa uma struct, ou um array delas, com { ... } ou com outra struct. */
    initStruct(rec, init, pos) {
      if (init.k !== 'list') {
        if (rec.isArray) throw new CError(`use { ... } para inicializar o array ${rec.name}`, pos);
        this.assignStruct(rec, this.eval(init), init.pos);
        return;
      }
      const kids = kidsOf(this.s, rec);
      if (init.items.length > kids.length) {
        throw new CError(rec.isArray ? `valores demais para ${rec.name}[${rec.count}]` : `valores demais: ${typeName(rec.type)} tem ${kids.length} ${kids.length === 1 ? 'campo' : 'campos'}`, init.pos);
      }
      kids.forEach((k, i) => {
        const item = init.items[i];
        if (!item) {
          // o que falta numa lista começa com zero, como no C
          for (const c of k.struct ? leavesOf(this.s, k) : k.values.map((_, idx) => ({ v: k, idx }))) {
            c.v.values[c.idx] = convert(0, c.v.type);
            this.changed.add(cellId(c));
          }
          return;
        }
        if (rec.isArray && item.k !== 'list' && !(item.k === 'var' || item.k === 'call' || item.k === 'member' || item.k === 'index')) {
          throw new CError(`cada elemento de ${rec.name} é uma struct: use chaves, como {{1, 2}, {3, 4}}`, item.pos);
        }
        if (k.cols) this.initMatrix(k, item, pos);
        else if (k.struct) this.initStruct(k, item, pos);
        else if (k.isArray) this.initArray(k, item, pos);
        else if (item.k === 'list') throw new CError(`${k.name} não é uma struct nem um array: use um único valor`, item.pos);
        else this.assignCell({ v: k, idx: 0 }, this.eval(item), item.pos);
      });
    }

    /** Um campo array, com { ... } ou "texto". */
    initArray(v, init, pos) {
      const len = v.values.length;
      if (init.k === 'str') {
        if (v.type.base !== 'char' || v.type.ptr) throw new CError('texto entre aspas só inicializa arrays de char', init.pos);
        if (init.v.length > len) throw new CError(`o texto não cabe em ${v.name}[${len}]`, init.pos);
        for (let i = 0; i < len; i++) v.values[i] = i < init.v.length ? convert(init.v.charCodeAt(i), v.type) : 0;
        return;
      }
      if (init.k !== 'list') throw new CError(`use { ... } para inicializar o array ${v.name}`, pos);
      if (init.items.length > len) throw new CError(`valores demais para ${v.name}[${len}]`, init.pos);
      for (let i = 0; i < len; i++) {
        const item = init.items[i];
        if (item && item.k === 'list') throw new CError('chaves dentro de chaves só servem para structs', item.pos);
        this.assignCell({ v, idx: i }, item ? this.eval(item) : { v: 0, t: INT_T }, pos);
      }
    }

    /** O campo de e.campo ou de p->campo: a variável dele. */
    member(n) {
      let rec;
      if (n.arrow) {
        const p = this.eval(n.e);
        if (isStruct(p.t)) throw new CError(`${typeName(p.t)} não é um ponteiro: use . no lugar de ->, como ${exprText(n.e)}.${n.name}`, n.pos);
        if (p.t.ptr !== 1 || p.t.base !== 'struct') throw new CError('o -> serve para ponteiros para struct, como p->x', n.pos);
        rec = this.deref(p.v, p.t, n.pos).v;
      } else {
        const c = this.lvalue(n.e, 'member'); // 'member': m[0][3].x não é só um endereço, como &m[0][3]
        const t = c.v.type;
        if (!c.v.struct && t.ptr === 1 && t.base === 'struct') {
          throw new CError(`${exprText(n.e)} é um ponteiro para ${typeName(pointee(t))}: use ->, como ${exprText(n.e)}->${n.name}`, n.pos);
        }
        if (c.v.struct && c.v.isArray && c.idx > 0) {
          throw new CError(`índice ${c.idx} fora dos limites de ${c.v.name} (índices válidos: 0 a ${c.v.count - 1})`, n.pos);
        }
        if (!c.v.struct || c.v.isArray) {
          throw new CError(`${c.v.struct ? `${c.v.name} é um array de structs: escolha uma, como ${c.v.name}[0].${n.name}` : `${cellName(c)} não é uma struct`}`, n.pos);
        }
        rec = c.v;
      }
      const kid = this.s.vars.find((v) => v.parent === rec.id && v.label === n.name);
      if (!kid) {
        const names = this.s.types[rec.type.struct].fields.map((f) => f.name);
        throw new CError(`${typeName(rec.type)} não tem o campo '${n.name}' (os campos são ${names.join(', ').replace(/, ([^,]*)$/, ' e $1')})`, n.pos);
      }
      return kid;
    }

    /** O elemento de um array de structs: v[i], ou p[i] com p apontando para um deles. */
    structIndex(base, i, n, forAddress) {
      const start = this.deref(base.v, base.t, n.pos).v;
      const arr = start.parent && this.s.vars.find((v) => v.id === start.parent && v.isArray);
      const elems = arr ? kidsOf(this.s, arr) : [start];
      const k = elems.indexOf(start) + i.v;
      if (forAddress && arr && k === elems.length) return { v: arr, idx: k }; // logo depois do fim: só o endereço
      if (k < 0 || k >= elems.length) {
        const range = arr ? ` (índices válidos: 0 a ${elems.length - 1})` : '';
        throw new CError(`índice ${i.v} fora dos limites de ${arr ? arr.name : start.name}${range}`, n.pos);
      }
      return { v: elems[k], idx: 0 };
    }

    /** Resolve uma expressão que designa uma posição de memória. */
    lvalue(n, forAddress = false) {
      if (n.k === 'member') {
        const kid = this.member(n);
        if (kid.isArray && !forAddress) {
          throw new CError(`não dá para atribuir a um array inteiro: use ${kid.name}[i] = ...`, n.pos);
        }
        return { v: kid, idx: 0 };
      }
      if (n.k === 'var') {
        const v = this.find(n.name, n.pos);
        if (v.isArray && !forAddress) {
          throw new CError(`não dá para atribuir a um array inteiro: use ${v.name}[i] = ...`, n.pos);
        }
        return { v, idx: 0 };
      }
      if (n.k === 'index') {
        const m = n.a.k === 'index' && this.matrixBase(n.a.a);
        if (m) return this.matrixCell(m, n.a.i, n.i, n.pos, forAddress === true);
        const row = this.matrixBase(n.a);
        if (row) throw new CError(`${row.name}[i] é uma linha inteira da matriz: para um elemento, use ${row.name}[i][j]`, n.pos);
        const base = this.eval(n.a);
        const i = this.eval(n.i);
        if (!isPtr(base.t)) throw new CError('só dá para usar [ ] em arrays e ponteiros', n.pos);
        if (isPtr(i.t) || isFloatT(i.t)) throw new CError('o índice precisa ser um inteiro', n.pos);
        if (base.t.ptr === 1 && base.t.base === 'struct') return this.structIndex(base, i, n, forAddress);
        const start = this.deref(base.v, base.t, n.pos);
        const idx = start.idx + i.v;
        // &v[n] num array de n posições é o endereço logo depois do fim: vale formar, como v + n, mas não ler
        const end = forAddress ? start.v.values.length + 1 : start.v.values.length;
        if (idx < 0 || idx >= end) {
          const range = start.v.isArray ? ` (índices válidos: 0 a ${start.v.values.length - 1})` : '';
          throw new CError(`índice ${i.v} fora dos limites de ${start.v.name}${range}`, n.pos);
        }
        return { v: start.v, idx };
      }
      if (n.k === 'unary' && n.op === '*') {
        const p = this.eval(n.e);
        if (!isPtr(p.t)) throw new CError('só dá para usar * em ponteiros', n.pos);
        return this.deref(p.v, p.t, n.pos);
      }
      throw new CError('aqui é preciso uma variável (algo que ocupe memória)', n.pos);
    }

    deref(addr, ptrType, pos) {
      if (ptrType.row) throw new CError('numa matriz, use m[i][j] para chegar a um elemento, ou m[i] para uma linha', pos);
      if (addr === 0) throw new CError('acesso por ponteiro NULL (num programa real: segmentation fault)', pos);
      const want = pointee(ptrType);
      if (isStruct(want)) {
        const rec = recordAt(this.s, addr, want.struct);
        if (rec) return { v: rec, idx: 0 };
      }
      const c = cellAt(this.s, addr);
      const dead = !c && this.s.dead.find((v) => addr >= v.addr && addr < v.end);
      if (dead && dead.freed) {
        throw new CError(`o endereço ${hex(addr)} é do bloco ${hex(dead.addr)}, que já foi liberado com free: o ponteiro ficou pendurado (num programa real, o resultado seria imprevisível)`, pos);
      }
      if (dead) {
        const when = dead.fn ? `quando a função ${dead.fn} terminou` : 'no fim do bloco dela';
        throw new CError(`o endereço ${hex(addr)} era da variável '${dead.name}', que deixou de existir ${when}`, pos);
      }
      if (!c) throw new CError(`o endereço ${hex(addr)} não pertence a nenhuma variável`, pos);
      if (!sameType(want, c.v.type)) {
        throw new CError(`o ponteiro espera um ${typeName(want)}, mas ${cellName(c)} é ${typeName(c.v.type)}`, pos);
      }
      return c;
    }

    eval(n) {
      switch (n.k) {
        case 'num':
          if (n.isFloat) return n.isF ? { v: Math.fround(n.v), t: FLOAT_T } : { v: n.v, t: DOUBLE_T };
          return { v: n.v, t: n.v > 2147483647 ? LONG_T : INT_T };
        case 'str':
          throw new CError('texto entre aspas só serve para inicializar arrays de char (char nome[] = "Ana";) ou como argumento de funções como printf e strcpy', n.pos);
        case 'var': {
          if (n.name === 'NULL' && !this.scope().some((v) => v.name === 'NULL')) return { v: 0, t: INT_T };
          const def = this.define(n.name);
          if (def) return { v: def.v, t: def.t };
          const k = CONSTS[n.name];
          if (k && !this.scope().some((v) => v.name === n.name)) {
            if (!this.s.libs.includes(k.lib)) throw new CError(`${n.name} é da biblioteca ${k.lib}: ${includeHint(k.lib)}`, n.pos);
            return { v: k.v, t: k.t };
          }
          const v = this.find(n.name, n.pos);
          // a matriz sozinha vira um ponteiro para as linhas dela, como no C: é o que se passa para uma função
          if (v.cols) return { v: v.addr, t: { ...pointerTo(v.type), row: v.cols }, arr: true };
          if (v.isArray) return { v: v.addr, t: pointerTo(v.type), arr: true }; // o array "vira" ponteiro
          return this.valueOf({ v, idx: 0 }, n.pos);
        }
        case 'member': {
          const kid = this.member(n);
          if (kid.cols) return { v: kid.addr, t: { ...pointerTo(kid.type), row: kid.cols }, arr: true };
          if (kid.isArray) return { v: kid.addr, t: pointerTo(kid.type), arr: true };
          return this.valueOf({ v: kid, idx: 0 }, n.pos);
        }
        case 'index': {
          const m = this.matrixBase(n.a);
          if (m) return this.matrixRow(m, n.i, n.pos); // m[i]: a linha vira um ponteiro, como um array
          return this.valueOf(this.lvalue(n), n.pos);
        }
        case 'assign': {
          const c = this.lvalue(n.lhs);
          if (c.v.struct && n.op !== '=') throw new CError(`o ${n.op} não funciona com structs: só dá para copiar uma inteira, com =`, n.pos);
          let r = this.eval(n.rhs);
          if (n.op !== '=') r = this.binop(n.op.slice(0, -1), { v: this.read(c, n.pos), t: c.v.type }, r, n.pos);
          this.assignCell(c, r, n.pos);
          return this.valueOf(c, n.pos);
        }
        case 'preinc':
        case 'postinc': {
          const c = this.lvalue(n.e);
          if (c.v.struct) throw new CError(`o ${n.op} não funciona com structs`, n.pos);
          const t = c.v.type;
          const old = this.read(c, n.pos);
          this.assignCell(c, this.binop(n.op === '++' ? '+' : '-', { v: old, t }, { v: 1, t: INT_T }, n.pos), n.pos);
          return n.k === 'preinc' ? { v: c.v.values[c.idx], t } : { v: old, t };
        }
        case 'unary': {
          if (n.op === '&') {
            const c = this.lvalue(n.e, true);
            return { v: c.v.addr + c.idx * this.size(c.v.type), t: pointerTo(c.v.type), arr: c.v.isArray };
          }
          if (n.op === '*') return this.valueOf(this.lvalue(n), n.pos);
          const r = this.eval(n.e);
          if (isStruct(r.t)) throw new CError(`o operador '${n.op}' não funciona com structs`, n.pos);
          if (n.op === '!') return { v: r.v ? 0 : 1, t: INT_T };
          if (isPtr(r.t)) throw new CError(`o operador '${n.op}' não funciona com ponteiros`, n.pos);
          const t = promote(r.t);
          if (n.op === '-') return { v: convert(-r.v, t), t };
          if (n.op === '+') return { v: r.v, t };
          if (isFloatT(t)) throw new CError("o operador '~' só funciona com inteiros", n.pos);
          return { v: convert(~r.v, t), t };
        }
        case 'cast': {
          const r = this.eval(n.e);
          if (r.alloc) {
            if (!isPtr(n.type)) throw new CError(`o ${r.alloc.fn} devolve um endereço: converta-o para um ponteiro, como (int*) ${r.alloc.fn}(...)`, n.pos);
            return { v: this.allocate(r.alloc, n.type, `o cast para ${typeName(n.type)}`, n.pos), t: n.type };
          }
          if (isStruct(r.t) || isStruct(n.type)) throw new CError('não dá para converter structs com cast', n.pos);
          if (isPtr(n.type) && isFloatT(r.t)) throw new CError('não dá para converter um número real em ponteiro', n.pos);
          if (isPtr(r.t) && isFloatT(n.type)) throw new CError('não dá para converter um ponteiro em número real', n.pos);
          return { v: convert(r.v, n.type), t: n.type, arr: r.arr };
        }
        case 'sizeofType':
          return { v: this.size(n.type), t: SIZE_T };
        case 'sizeofExpr': {
          const m = n.e.k === 'index' && this.matrixBase(n.e.a);
          if (m) return { v: m.cols * this.size(m.v.type), t: SIZE_T }; // sizeof(m[0]): uma linha
          if (n.e.k === 'var') {
            const v = this.find(n.e.name, n.e.pos);
            return { v: this.bytesOf(v), t: SIZE_T };
          }
          // sizeof não executa a expressão: avalia numa cópia descartável
          const copy = new Exec(cloneState(this.s));
          Object.assign(copy, { fn: this.fn, frameFrom: this.frameFrom, ctlFrom: this.ctlFrom, calls: [...this.calls] });
          const r = copy.eval(n.e);
          return { v: this.size(r.t), t: SIZE_T };
        }
        case 'call':
          return this.call(n);
        case 'bin': {
          if (n.op === '&&') {
            if (!this.eval(n.l).v) return { v: 0, t: INT_T };
            return { v: this.eval(n.r).v ? 1 : 0, t: INT_T };
          }
          if (n.op === '||') {
            if (this.eval(n.l).v) return { v: 1, t: INT_T };
            return { v: this.eval(n.r).v ? 1 : 0, t: INT_T };
          }
          return this.binop(n.op, this.eval(n.l), this.eval(n.r), n.pos);
        }
        default:
          throw new CError('expressão não suportada', n.pos);
      }
    }

    // ------------------------------------------------------------ saída

    print(text) {
      this.s.out += text;
      this.printed += text;
      if (text) this.s.term.push({ k: 'out', s: text });
      return { v: text.length, t: INT_T };
    }

    /** Lê o texto que começa no endereço de um char*, até o '\0'. */
    readString(r, pos, what) {
      if (!isPtr(r.t) || r.t.ptr !== 1 || r.t.base !== 'char') {
        throw new CError(`${what} precisa ser um texto (char*), mas recebeu ${typeName(r.t)}`, pos);
      }
      const start = this.deref(r.v, r.t, pos);
      let s = '';
      for (let i = start.idx; i < start.v.values.length; i++) {
        const code = this.read({ v: start.v, idx: i }, pos);
        if (code === 0) return s;
        s += String.fromCharCode(code & 255);
      }
      throw new CError(`o texto em ${start.v.name} não termina com '\\0': a leitura passaria do fim da variável`, pos);
    }

    call(n) {
      if (n.user) return this.callUser(n);
      const whole = n.args.find((a) => { const t = this.typeOf(a); return t && isStruct(t); });
      if (whole && n.name !== 'printf') throw new CError(`a função ${n.name} não recebe structs`, whole.pos);
      const lib = FUNC_LIB[n.name];
      if (lib === 'math.h') return this.callMath(n);
      if (lib === 'string.h') return this.callString(n);
      if (lib === 'stdlib.h') return this.callStdlib(n);
      const nargs = { puts: 1, putchar: 1 }[n.name];
      if (nargs !== undefined && n.args.length !== nargs) {
        throw new CError(`${n.name} recebe exatamente ${nargs} argumento`, n.pos);
      }
      if (n.name === 'putchar') {
        const r = this.eval(n.args[0]);
        if (isPtr(r.t) || isFloatT(r.t)) throw new CError('putchar recebe um caractere, como putchar(\'A\')', n.pos);
        this.print(String.fromCharCode(r.v & 255));
        return { v: r.v & 255, t: INT_T };
      }
      if (n.name === 'puts') {
        const a = n.args[0];
        const s = a.k === 'str' ? a.v : this.readString(this.eval(a), a.pos, 'o argumento do puts');
        this.print(s + '\n');
        return { v: s.length + 1, t: INT_T };
      }
      if (n.name === 'scanf') return this.scanf(n);
      return this.printf(n);
    }

    // ------------------------------------------------------------ bibliotecas

    arity(n, k) {
      if (n.args.length !== k) {
        const what = k === 0 ? 'nenhum argumento' : k === 1 ? '1 argumento' : `${k} argumentos`;
        throw new CError(`${n.name} recebe ${what}, mas foram passados ${n.args.length}`, n.pos);
      }
    }

    /** Argumento numérico (inteiro ou real). */
    numArg(n, i) {
      const a = n.args[i];
      if (a.k === 'str') throw new CError(`${n.name} recebe números, não texto`, a.pos);
      const r = this.eval(a);
      if (isPtr(r.t)) throw new CError(`${n.name} recebe números, mas recebeu ${typeName(r.t)}`, a.pos);
      return r;
    }

    /** Argumento inteiro (tamanhos, caracteres, sementes). */
    intArg(n, i, what = 'um inteiro') {
      const r = this.numArg(n, i);
      if (isFloatT(r.t)) throw new CError(`${n.name} espera ${what} aqui, mas recebeu ${typeName(r.t)}`, n.args[i].pos);
      return r.v;
    }

    ordinal(i) {
      return ['primeiro', 'segundo', 'terceiro'][i];
    }

    /** Texto lido de um argumento: texto entre aspas ou char* terminado em '\0'. */
    strIn(n, i) {
      const a = n.args[i];
      if (a.k === 'str') return a.v;
      return this.readString(this.eval(a), a.pos, `o ${this.ordinal(i)} argumento de ${n.name}`);
    }

    /** Argumento char* que aponta para dentro de uma variável (não pode ser texto entre aspas). */
    strVar(n, i, why) {
      const a = n.args[i];
      if (a.k === 'str') {
        throw new CError(`o ${this.ordinal(i)} argumento de ${n.name} precisa ser um array de char (uma variável), não um texto entre aspas: ${why}`, a.pos);
      }
      const r = this.eval(a);
      if (!isPtr(r.t) || r.t.ptr !== 1 || r.t.base !== 'char') {
        throw new CError(`o ${this.ordinal(i)} argumento de ${n.name} precisa ser um array de char (char*), mas recebeu ${typeName(r.t)}`, a.pos);
      }
      return { ...r, pos: a.pos };
    }

    /** Escreve caracteres a partir do endereço r, sem passar do fim da variável. */
    writeChars(r, chars, fn) {
      const start = this.deref(r.v, r.t, r.pos);
      const { room, where } = roomOf(start);
      if (chars.length > room) {
        throw new CError(
          `${fn} precisaria escrever ${chars.length} bytes a partir de ${cellName(start)}, mas só cabem ${room} ` +
          `até o fim de ${where}: num programa real, seria um estouro de buffer`, r.pos);
      }
      chars.forEach((ch, j) => {
        start.v.values[start.idx + j] = convert(ch.charCodeAt(0), start.v.type);
        this.changed.add(cellId({ v: start.v, idx: start.idx + j }));
      });
    }

    callMath(n) {
      const f1 = MATH1[n.name];
      this.arity(n, f1 ? 1 : 2);
      const x = this.numArg(n, 0).v;
      const v = f1 ? f1(x) : MATH2[n.name](x, this.numArg(n, 1).v);
      return { v, t: DOUBLE_T };
    }

    callStdlib(n) {
      switch (n.name) {
        case 'abs':
        case 'labs': {
          this.arity(n, 1);
          const r = this.numArg(n, 0);
          if (isFloatT(r.t)) {
            throw new CError(`${n.name} é para inteiros: para números reais, use fabs (da math.h)`, n.args[0].pos);
          }
          const t = n.name === 'abs' ? INT_T : LONG_T;
          return { v: convert(Math.abs(r.v), t), t };
        }
        case 'atoi':
        case 'atol': {
          this.arity(n, 1);
          const m = /^\s*([+-]?\d+)/.exec(this.strIn(n, 0));
          const t = n.name === 'atoi' ? INT_T : LONG_T;
          return { v: m ? convert(Number(m[1]), t) : 0, t };
        }
        case 'atof': {
          this.arity(n, 1);
          const m = /^\s*([+-]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan))/i.exec(this.strIn(n, 0));
          let v = 0;
          if (m) {
            const t = m[1].toLowerCase();
            v = /inf/.test(t) ? (t.startsWith('-') ? -Infinity : Infinity) : /nan/.test(t) ? NaN : Number(t);
          }
          return { v, t: DOUBLE_T };
        }
        case 'malloc': {
          this.arity(n, 1);
          const bytes = this.intArg(n, 0, 'o número de bytes');
          if (bytes <= 0) throw new CError(`malloc(${bytes}) não pede memória nenhuma: peça bytes, como malloc(sizeof(int))`, n.args[0].pos);
          return { v: 0, t: VOIDP_T, alloc: { fn: 'malloc', bytes } };
        }
        case 'calloc': {
          this.arity(n, 2);
          const count = this.intArg(n, 0, 'o número de elementos');
          const size = this.intArg(n, 1, 'o tamanho de cada elemento');
          if (count <= 0 || size <= 0) throw new CError(`calloc(${count}, ${size}) não pede memória nenhuma: use calloc(n, sizeof(int))`, n.pos);
          return { v: 0, t: VOIDP_T, alloc: { fn: 'calloc', bytes: count * size, zero: true } };
        }
        case 'realloc': {
          // realloc(p, bytes): um bloco novo, com o que cabe do antigo, que é liberado quando o novo nasce
          this.arity(n, 2);
          const p = this.eval(n.args[0]);
          if (p.alloc) throw new CError(`guarde o endereço do ${p.alloc.fn} num ponteiro antes de passá-lo ao realloc`, n.args[0].pos);
          if (!isPtr(p.t)) throw new CError(`o realloc recebe primeiro um ponteiro com o endereço devolvido pelo malloc, mas recebeu ${typeName(p.t)}`, n.args[0].pos);
          const bytes = this.intArg(n, 1, 'o número de bytes');
          if (bytes <= 0) throw new CError(`realloc(p, ${bytes}) não pede memória nenhuma: para devolver o bloco, use free(p)`, n.args[1].pos);
          if (p.v === 0) return { v: 0, t: VOIDP_T, alloc: { fn: 'realloc', bytes } }; // realloc(NULL, n) é um malloc(n)
          return { v: 0, t: VOIDP_T, alloc: { fn: 'realloc', bytes, old: this.heapBlock(p.v, 'realloc', n.args[0].pos) } };
        }
        case 'free':
          this.arity(n, 1);
          this.free(n.args[0]);
          return { v: 0, t: INT_T };
        case 'srand':
          this.arity(n, 1);
          this.s.rng = seedRng(this.intArg(n, 0, 'uma semente inteira'));
          return { v: 0, t: INT_T };
        default: // rand
          this.arity(n, 0);
          if (!this.s.rng) this.s.rng = seedRng(1); // sem srand, é como srand(1)
          return { v: nextRand(this.s.rng), t: INT_T };
      }
    }

    // ------------------------------------------------------------ heap

    /**
     * Cria o bloco pedido ao malloc (ou ao calloc), quando o endereço é guardado num ponteiro: o tipo do
     * ponteiro diz o que há no bloco. int *v = malloc(5 * sizeof(int)) é um array de 5 int; No *n =
     * malloc(sizeof(No)), uma struct. Devolve o endereço do bloco.
     */
    allocate(alloc, target, what, pos) {
      if (!isPtr(target)) {
        throw new CError(`${what} é ${typeName(target)}: o endereço devolvido pelo ${alloc.fn} vai para um ponteiro, como int *p = ${alloc.fn}(...);`, pos);
      }
      const t = pointee(target);
      const es = this.size(t);
      const tn = typeName(t);
      const hint = alloc.fn === 'calloc' ? `calloc(n, sizeof(${tn}))`
        : alloc.fn === 'realloc' ? (es === 1 ? 'realloc(p, n)' : `realloc(p, n * sizeof(${tn}))`)
        : es === 1 ? 'malloc(n)' : `malloc(n * sizeof(${tn}))`;
      const { old } = alloc;
      if (old && (old.freed || !sameType(old.type, t))) {
        // o bloco foi liberado (ou mudou) entre o realloc e a atribuição: só acontece em expressões estranhas
        if (old.freed) throw new CError(`o bloco em ${hex(old.addr)} já foi liberado`, pos);
        throw new CError(`o bloco em ${hex(old.addr)} guarda ${typeName(old.type)}, mas ${what} é ${typeName(target)}: o realloc não muda o tipo do que está no bloco`, pos);
      }
      if (alloc.bytes % es) {
        throw new CError(`o ${alloc.fn} pediu ${alloc.bytes} bytes, que não dão um número inteiro de ${tn} (${es} bytes cada): use ${hint}`, pos);
      }
      const len = alloc.bytes / es;
      if (len > MAX_ARRAY) throw new CError(`peça blocos de até ${MAX_ARRAY} ${tn}, para caber na tela (este teria ${len})`, pos);
      if (old) {
        // o realloc fica no mesmo lugar para diminuir; para aumentar (ou manter), só se houver espaço logo depois do
        // bloco, e aí com 70% de chance: com 30%, o bloco muda de lugar, como pode acontecer no C
        const n = old.struct ? old.count : old.values.length;
        if (len < n) return this.shrink(old, len);
        // (uma struct sozinha que vira um array delas muda de forma: vai sempre para um bloco novo)
        const room = old.addr + this.bytesOf(old) === this.s.heapAddr && !(old.struct && !old.isArray);
        if (room && !reallocMoves(this.s.reallocs++)) return this.grow(old, len);
      }
      const align = alignOf(t, this.s);
      const addr = Math.ceil(this.s.heapAddr / align) * align;
      // o bloco é declarado como uma variável, mas no heap: fora de qualquer função, com o endereço por nome
      const saved = { fn: this.fn, next: this.s.nextAddr };
      const from = this.s.vars.length;
      this.fn = null;
      this.s.nextAddr = addr;
      let v;
      try {
        v = this.declare({ name: hex(addr), type: t, isArray: len > 1, arrayLen: { k: 'num', v: len, isFloat: false }, init: null, pos });
      } finally {
        this.s.heapAddr = this.s.nextAddr;
        this.s.nextAddr = saved.next;
        this.fn = saved.fn;
      }
      for (const x of this.s.vars.slice(from)) x.heap = true;
      v.by = alloc.fn;
      const cells = (b) => (b.struct ? leavesOf(this.s, b) : b.values.map((_, idx) => ({ v: b, idx })));
      if (alloc.zero) {
        // o calloc zera a memória
        for (const c of cells(v)) c.v.values[c.idx] = convert(0, c.v.type);
      }
      if (old) {
        // o realloc copia o que cabe do bloco antigo (o resto do novo é lixo, como no C) e libera o antigo
        const from = cells(old);
        cells(v).forEach((c, k) => {
          if (k >= from.length) return;
          c.v.values[c.idx] = from[k].v.values[from[k].idx];
          if (from[k].v.fromArray) markArray(c.v, c.idx, from[k].v.fromArray[from[k].idx]);
        });
        this.release(old);
      }
      return addr;
    }

    /**
     * O realloc para um tamanho menor: o bloco só diminui, no mesmo lugar, e o fim dele é liberado (vai para
     * dead, e um ponteiro que apontava para lá fica pendurado). Devolve o endereço, que é o mesmo.
     */
    shrink(block, len) {
      const before = this.bytesOf(block);
      if (block.struct) {
        // Um array de structs: os elementos que sobram se soltam dele, liberados e com outro id (o antigo pode
        // voltar num realloc maior). Eles não saem de vars, porque tirá-los mudaria as posições que os quadros
        // e os blocos guardam (frameFrom, from); soltos, nenhuma lista e nenhum acesso os alcança.
        const tag = `~${this.s.dead.length}`;
        const detach = (v, parent) => {
          const kids = kidsOf(this.s, v);
          Object.assign(v, { id: v.id + tag, parent, freed: true });
          kids.forEach((k) => detach(k, v.id));
        };
        kidsOf(this.s, block).slice(len).forEach((el) => detach(el, `~${block.id}`));
        block.count = len;
      } else {
        block.values.length = len;
      }
      this.s.dead.push({ name: block.name, addr: block.addr + this.bytesOf(block), end: block.addr + before, freed: true });
      this.changed.add(block.id);
      return block.addr;
    }

    /** O realloc para um tamanho maior, no mesmo lugar: as posições novas são lixo, como no C. */
    grow(block, len) {
      if (block.struct) {
        const first = block.count;
        const from = this.s.vars.length;
        block.count = len;
        this.structElements(block, {}, first);
        for (const x of this.s.vars.slice(from)) x.heap = true;
      } else {
        const first = block.values.length;
        block.values.length = len;
        block.values.fill(undefined, first);
      }
      block.isArray = block.isArray || len > 1;
      this.s.heapAddr = block.addr + this.bytesOf(block);
      this.changed.add(block.id);
      return block.addr;
    }

    /** free(p): o bloco para onde p aponta deixa de existir. free(NULL) não faz nada, como no C. */
    free(a) {
      const r = this.eval(a);
      if (r.alloc) throw new CError(`free(${r.alloc.fn}(...)) devolveria a memória logo depois de pedi-la: guarde o endereço num ponteiro`, a.pos);
      if (!isPtr(r.t)) throw new CError(`free recebe um ponteiro com o endereço devolvido pelo malloc, mas recebeu ${typeName(r.t)}`, a.pos);
      if (r.v === 0) return;
      this.release(this.heapBlock(r.v, 'free', a.pos));
    }

    /** O bloco do heap que começa em addr, para o free ou o realloc (fn); ou o erro explicado. */
    heapBlock(addr, fn, pos) {
      const block = this.s.vars.find((v) => v.heap && !v.parent && addr >= v.addr && addr < v.addr + this.bytesOf(v));
      if (!block) {
        const c = cellAt(this.s, addr);
        const dead = !c && this.s.dead.find((v) => addr >= v.addr && addr < v.end);
        const whose = c ? `é de ${cellName(c)}, uma variável comum` : dead ? `era de '${dead.name}', uma variável comum` : 'não pertence a nenhuma variável';
        const what = fn === 'free' ? 'free só libera' : 'realloc só muda o tamanho da';
        throw new CError(`${what} memória pedida com malloc, calloc ou realloc, e ${hex(addr)} ${whose}: ela some sozinha quando o bloco ou a função dela termina`, pos);
      }
      if (block.freed) {
        throw new CError(fn === 'free'
          ? `o bloco em ${hex(block.addr)} já foi liberado: chamar free duas vezes para o mesmo bloco é um erro (double free)`
          : `o bloco em ${hex(block.addr)} já foi liberado: o realloc precisa de um bloco que ainda existe`, pos);
      }
      if (block.addr !== addr) {
        throw new CError(`${fn} precisa do endereço do começo do bloco (${hex(block.addr)}), e não de um ponto no meio dele (${hex(addr)})`, pos);
      }
      return block;
    }

    /** O bloco deixa de existir: fica em vars, para a tela, marcado como liberado. */
    release(block) {
      const mark = (v) => {
        v.freed = true;
        kidsOf(this.s, v).forEach(mark);
      };
      mark(block);
      this.s.dead.push({ name: block.name, addr: block.addr, end: block.addr + this.bytesOf(block), freed: true });
      this.changed.add(block.id);
    }

    callString(n) {
      const fn = n.name;
      switch (fn) {
        case 'strlen':
          this.arity(n, 1);
          return { v: this.strIn(n, 0).length, t: SIZE_T };
        case 'strcpy':
        case 'strncpy': {
          this.arity(n, fn === 'strcpy' ? 2 : 3);
          const d = this.strVar(n, 0, `é onde o ${fn} escreve`);
          const src = this.strIn(n, 1);
          let chars = [...src, '\0'];
          if (fn === 'strncpy') {
            const k = this.intArg(n, 2, 'um tamanho');
            chars = [...src.slice(0, k)];
            while (chars.length < k) chars.push('\0'); // sem '\0' se o texto tiver k ou mais caracteres
          }
          this.writeChars(d, chars, fn);
          return { v: d.v, t: d.t };
        }
        case 'strcat':
        case 'strncat': {
          this.arity(n, fn === 'strcat' ? 2 : 3);
          const d = this.strVar(n, 0, `é onde o ${fn} escreve`);
          const cur = this.readString(d, d.pos, `o primeiro argumento de ${fn}`);
          let src = this.strIn(n, 1);
          if (fn === 'strncat') src = src.slice(0, this.intArg(n, 2, 'um tamanho'));
          this.writeChars({ ...d, v: d.v + cur.length }, [...src, '\0'], fn);
          return { v: d.v, t: d.t };
        }
        case 'strcmp':
        case 'strncmp': {
          this.arity(n, fn === 'strcmp' ? 2 : 3);
          let a = this.strIn(n, 0);
          let b = this.strIn(n, 1);
          if (fn === 'strncmp') {
            const k = this.intArg(n, 2, 'um tamanho');
            a = a.slice(0, k);
            b = b.slice(0, k);
          }
          for (let i = 0; ; i++) {
            const x = i < a.length ? a.charCodeAt(i) & 255 : 0;
            const y = i < b.length ? b.charCodeAt(i) & 255 : 0;
            if (x !== y || x === 0) return { v: x - y, t: INT_T };
          }
        }
        case 'strchr':
        case 'strrchr': {
          this.arity(n, 2);
          const r = this.strVar(n, 0, `o ${fn} devolve um endereço dentro dele`);
          const s = this.readString(r, r.pos, `o primeiro argumento de ${fn}`);
          const c = String.fromCharCode(this.intArg(n, 1, 'um caractere') & 255);
          const idx = c === '\0' ? s.length : fn === 'strchr' ? s.indexOf(c) : s.lastIndexOf(c);
          return { v: idx < 0 ? 0 : r.v + idx, t: r.t };
        }
        case 'strstr': {
          this.arity(n, 2);
          const r = this.strVar(n, 0, 'o strstr devolve um endereço dentro dele');
          const idx = this.readString(r, r.pos, 'o primeiro argumento de strstr').indexOf(this.strIn(n, 1));
          return { v: idx < 0 ? 0 : r.v + idx, t: r.t };
        }
        case 'memset':
          return this.memset(n);
        default:
          return this.memcpy(n);
      }
    }

    /** Ponteiro para memória de variável, com quantos elementos cabem a partir dele. */
    memArg(n, i) {
      const a = n.args[i];
      if (a.k === 'str') throw new CError(`${n.name} trabalha com variáveis, não com texto entre aspas`, a.pos);
      const r = this.eval(a);
      if (!isPtr(r.t)) throw new CError(`o ${this.ordinal(i)} argumento de ${n.name} precisa ser um endereço, como v ou &x`, a.pos);
      const start = this.deref(r.v, r.t, a.pos);
      return { r, start, es: this.size(start.v.type), room: start.v.values.length - start.idx };
    }

    memCount(n, m, bytes) {
      if (bytes < 0) throw new CError(`o tamanho em ${n.name} não pode ser negativo`, n.pos);
      if (bytes % m.es) {
        throw new CError(`${n.name} com ${typeName(m.start.v.type)}: ${bytes} bytes não é um múltiplo de ${m.es} (o tamanho de cada elemento); use sizeof`, n.pos);
      }
      const k = bytes / m.es;
      if (k > m.room) {
        throw new CError(`${n.name} mexeria em ${bytes} bytes, mas só há ${m.room * m.es} até o fim de ${m.start.v.name}: num programa real, seria um estouro de buffer`, n.pos);
      }
      return k;
    }

    memset(n) {
      this.arity(n, 3);
      const m = this.memArg(n, 0);
      const b = this.intArg(n, 1, 'um byte') & 255;
      const k = this.memCount(n, m, this.intArg(n, 2, 'um tamanho em bytes'));
      const t = m.start.v.type;
      let v;
      if (isPtr(t) || isFloatT(t)) {
        if (b !== 0) throw new CError(`memset preenche byte a byte: em ${typeName(t)}, só o valor 0 tem resultado simples`, n.pos);
        v = 0;
      } else if (t.base === 'bool') {
        if (b > 1) throw new CError('memset em bool: só 0 ou 1 dão um bool válido', n.pos);
        v = b;
      } else {
        let big = 0n;
        for (let j = 0; j < m.es; j++) big = big * 256n + BigInt(b); // todos os bytes iguais a b
        const bits = BigInt(m.es * 8);
        v = Number(t.unsigned ? BigInt.asUintN(Number(bits), big) : BigInt.asIntN(Number(bits), big));
      }
      for (let j = 0; j < k; j++) {
        m.start.v.values[m.start.idx + j] = v;
        this.changed.add(cellId({ v: m.start.v, idx: m.start.idx + j }));
      }
      return { v: m.r.v, t: m.r.t };
    }

    memcpy(n) {
      this.arity(n, 3);
      const d = this.memArg(n, 0);
      const src = this.memArg(n, 1);
      if (!sameType(d.start.v.type, src.start.v.type)) {
        throw new CError(`memcpy entre tipos diferentes (${typeName(src.start.v.type)} para ${typeName(d.start.v.type)}) ainda não é suportado`, n.pos);
      }
      const bytes = this.intArg(n, 2, 'um tamanho em bytes');
      this.memCount(n, src, bytes);
      const k = this.memCount(n, d, bytes);
      const vals = src.start.v.values.slice(src.start.idx, src.start.idx + k);
      vals.forEach((val, j) => {
        d.start.v.values[d.start.idx + j] = val;
        this.changed.add(cellId({ v: d.start.v, idx: d.start.idx + j }));
      });
      return { v: d.r.v, t: d.r.t };
    }

    /** A próxima linha digitada pelo usuário, já mostrada no terminal. */
    nextTyped() {
      if (!this.queue.length) throw new NeedInput();
      const q = this.queue.shift();
      this.fed.push(q);
      this.s.term.push({ k: 'in', s: q.s });
      return q.s;
    }

    /** Avalia um argumento do scanf, que precisa ser um endereço. */
    scanfArg(a) {
      if (a.k === 'str') throw new CError('o scanf guarda o que lê em variáveis: passe endereços, como &x', a.pos);
      if (a.k === 'var' || (a.k === 'index' && a.a.k === 'var')) {
        const v = this.find(a.k === 'var' ? a.name : a.a.name, a.pos);
        // nomes[i], numa matriz de char, é o endereço de uma linha
        const isAddr = a.k === 'var' ? v.isArray || isPtr(v.type) : v.cols || (isPtr(v.type) && v.type.ptr > 1);
        if (!isAddr) {
          const shown = a.k === 'var' ? a.name : 'a variável';
          throw new CError(`faltou o &: o scanf precisa do endereço de ${shown}, como &${a.k === 'var' ? a.name : 'v[i]'}`, a.pos);
        }
      }
      const r = this.eval(a);
      if (!isPtr(r.t)) throw new CError('o scanf precisa de endereços (ponteiros), como &x', a.pos);
      return { ...r, pos: a.pos };
    }

    scanf(n) {
      const [fmtNode, ...rest] = n.args;
      if (!fmtNode || fmtNode.k !== 'str') {
        throw new CError('o primeiro argumento do scanf precisa ser um texto entre aspas, como scanf("%d", &x)', n.pos);
      }
      const fmt = fmtNode.v;
      const args = rest.map((a) => this.scanfArg(a));

      // Confere formato e endereços antes de ler, para o erro aparecer antes de pedir entrada.
      const SPEC = /%(\*)?(\d+)?(hh|h|ll|l|L|z)?(.?)/g;
      let need = 0;
      for (const [spec, suppress, w, len = '', conv] of fmt.matchAll(SPEC)) {
        if (conv === '%' && spec === '%%') continue;
        if (!conv) throw new CError("o formato termina com um '%' solto", fmtNode.pos);
        if (conv === '[') throw new CError('o formato %[...] ainda não é suportado', fmtNode.pos);
        if (!'diuoxXcsfeEgG'.includes(conv)) throw new CError(`formato '%${conv}' desconhecido no scanf`, fmtNode.pos);
        if (w === '0') throw new CError(`a largura em ${spec} precisa ser maior que zero`, fmtNode.pos);
        if (suppress) continue;
        if (need >= args.length) throw new CError(`faltou um endereço para o ${spec} do scanf`, n.pos);
        this.checkScanfTarget(spec, conv, len, args[need++]);
      }
      if (need < args.length) {
        throw new CError(`argumentos a mais no scanf: o formato usa ${need}, mas foram passados ${args.length}`, rest[need].pos);
      }

      let inp = this.s.in;
      let i = 0;
      const peekc = () => {
        if (i >= inp.length) inp += this.nextTyped();
        return inp[i];
      };
      const skipWs = () => { while (/\s/.test(peekc())) i++; };

      let count = 0;
      let ai = 0;
      let f = 0;
      scan: while (f < fmt.length) {
        const c = fmt[f];
        if (/\s/.test(c)) {
          while (f < fmt.length && /\s/.test(fmt[f])) f++;
          skipWs();
          continue;
        }
        if (c !== '%' || fmt[f + 1] === '%') {
          if (c === '%') { f++; skipWs(); }
          if (peekc() !== c) break; // o texto digitado não bate com o formato
          i++;
          f++;
          continue;
        }
        const m = /^%(\*)?(\d+)?(hh|h|ll|l|L|z)?(.?)/.exec(fmt.slice(f));
        f += m[0].length;
        const [spec, suppress, w, , conv] = m;
        const width = w ? Number(w) : Infinity;
        const target = suppress ? null : args[ai++];

        if (conv === 'c') {
          const k = w ? width : 1;
          const chars = [];
          for (let j = 0; j < k; j++) { chars.push(peekc()); i++; }
          if (target) this.storeChars(target, chars, spec, false);
          if (target) count++;
          continue;
        }

        skipWs();
        const rest_ = inp.slice(i, i + Math.min(width, inp.length - i));
        let tok;
        if (conv === 's') {
          tok = /^\S+/.exec(rest_)[0];
          i += tok.length;
          if (target) { this.storeChars(target, [...tok, '\0'], spec, true); count++; }
          continue;
        }
        const RE = {
          d: /^[+-]?\d+/, u: /^[+-]?\d+/, o: /^[+-]?[0-7]+/, x: /^[+-]?(?:0[xX](?=[0-9a-fA-F]))?[0-9a-fA-F]+/,
          i: /^[+-]?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*)/,
        };
        RE.X = RE.x;
        const FLOAT_RE = /^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan)/i;
        const isFloatConv = 'feEgG'.includes(conv);
        const mm = (isFloatConv ? FLOAT_RE : RE[conv]).exec(rest_);
        if (!mm) break scan; // não é um número: o scanf para aqui e o resto fica no buffer
        tok = mm[0];
        i += tok.length;
        if (!target) continue;
        let v;
        if (isFloatConv) {
          const t = tok.toLowerCase().replace(/^\+/, '');
          v = /inf/.test(t) ? (t.startsWith('-') ? -Infinity : Infinity) : /nan/.test(t) ? NaN : Number(t);
        } else {
          const neg = tok.startsWith('-');
          let digits = tok.replace(/^[+-]/, '');
          let radix = { o: 8, x: 16, X: 16 }[conv] || 10;
          if (conv === 'i') radix = /^0[xX]/.test(digits) ? 16 : /^0./.test(digits) ? 8 : 10;
          if (radix === 16) digits = digits.replace(/^0[xX]/, '');
          v = parseInt(digits, radix) * (neg ? -1 : 1);
        }
        const cell = this.deref(target.v, target.t, target.pos);
        cell.v.values[cell.idx] = convert(v, cell.v.type);
        this.changed.add(cellId(cell));
        count++;
      }
      this.s.in = inp.slice(i);
      return { v: count, t: INT_T };
    }

    checkScanfTarget(spec, conv, len, a) {
      const got = a.t;
      let want;
      if ('cs'.includes(conv)) want = 'char';
      else if ('feEgG'.includes(conv)) {
        if (len === 'L') throw new CError('long double ainda não é suportado', a.pos);
        want = len === 'l' ? 'double' : 'float';
      } else want = { hh: 'char', h: 'short', l: 'long', ll: 'long', z: 'long' }[len] || 'int';
      if (got.ptr === 1 && got.base === want) return;
      const wantT = typeName({ base: want, unsigned: false, ptr: 1 });
      let tip = '';
      if (got.ptr === 1 && got.base === 'double' && want === 'float') tip = `: para double, use %l${conv}`;
      else if (got.ptr === 1 && got.base === 'float' && want === 'double') tip = `: para float, use %${conv}`;
      else if (got.ptr === 1 && got.base === 'long' && want === 'int') tip = `: para long, use %l${conv}`;
      else if (got.ptr === 1 && got.base === 'char' && want === 'int') tip = ': para ler um caractere, use %c';
      throw new CError(`${spec} espera ${wantT}, mas recebeu ${typeName(got)}${tip}`, a.pos);
    }

    /** Guarda caracteres lidos a partir do endereço do argumento, sem passar do fim da variável. */
    storeChars(a, chars, spec, isString) {
      const start = this.deref(a.v, a.t, a.pos);
      const { room, where } = roomOf(start);
      if (chars.length > room) {
        const text = chars.join('').replace(/\0$/, '');
        const fix = isString ? `. Use %${room - 1}s para ler no máximo ${room - 1} caracteres` : '';
        throw new CError(
          `"${text}" (${chars.length} bytes${isString ? " com o '\\0'" : ''}) não cabe em ${where}: ` +
          `num programa real, o ${spec} escreveria além do fim da variável (estouro de buffer)${fix}`, a.pos);
      }
      chars.forEach((ch, j) => {
        start.v.values[start.idx + j] = convert(ch.charCodeAt(0), start.v.type);
        this.changed.add(cellId({ v: start.v, idx: start.idx + j }));
      });
    }

    printf(n) {
      const [fmtNode, ...rest] = n.args;
      if (!fmtNode) throw new CError('printf precisa de um texto, como printf("oi\\n")', n.pos);
      const fmt = fmtNode.k === 'str' ? fmtNode.v : this.readString(this.eval(fmtNode), fmtNode.pos, 'o formato do printf');
      // avalia todos os argumentos antes, como o C faz antes de chamar a função
      const args = rest.map((a) => ({ ...(a.k === 'str' ? { str: a.v, t: pointerTo({ ...INT_T, base: 'char' }) } : this.eval(a)), pos: a.pos }));
      const alloc = args.find((a) => a.alloc);
      if (alloc) throw new CError(`o endereço devolvido pelo ${alloc.alloc.fn} se perde aqui: guarde-o num ponteiro antes`, alloc.pos);
      const whole = args.find((a) => isStruct(a.t));
      if (whole) throw new CError(`o printf não imprime uma struct inteira: imprima campo a campo, como ${exprText(rest[args.indexOf(whole)])}.x`, whole.pos);
      let ai = 0;
      const nextArg = (spec) => {
        if (ai >= args.length) throw new CError(`faltou um argumento para o ${spec} do printf`, n.pos);
        return args[ai++];
      };

      let out = '';
      const re = /%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|h|ll|l|z)?(.?)/g;
      let last = 0;
      let m;
      while ((m = re.exec(fmt))) {
        out += fmt.slice(last, m.index);
        last = re.lastIndex;
        const [whole, flags, w, p, len = '', conv] = m;
        if (conv === '%' && whole === '%%') { out += '%'; continue; }
        if (!conv) throw new CError(`o formato termina com um '%' solto: para imprimir %, use %%`, fmtNode.pos);
        if (!'diuoxXcsfFeEgGp'.includes(conv)) {
          throw new CError(`formato '%${conv}' desconhecido no printf`, fmtNode.pos);
        }
        const spec = whole;
        const star = (x) => {
          if (x !== '*') return x;
          const a = nextArg(spec);
          if (isPtr(a.t) || isFloatT(a.t)) throw new CError(`o * em ${spec} pede um int`, a.pos);
          return String(a.v);
        };
        let width = star(w);
        let prec = p === undefined ? undefined : star(p);
        let fl = flags;
        if (width && width.startsWith('-')) { fl += '-'; width = width.slice(1); }
        width = width ? Number(width) : 0;
        prec = prec === undefined || Number(prec) < 0 ? undefined : Number(prec || 0);
        const a = nextArg(spec);
        out += this.formatOne(conv, len, fl, width, prec, a, spec);
      }
      out += fmt.slice(last);
      if (ai < args.length) {
        throw new CError(`argumentos a mais no printf: o formato usa ${ai}, mas foram passados ${args.length}`, args[ai].pos);
      }
      return this.print(out);
    }

    formatOne(conv, len, flags, width, prec, a, spec) {
      const shown = a.str !== undefined ? 'um texto' : typeName(a.t);
      const wrong = (want) => new CError(`${spec} espera ${want}, mas recebeu ${shown}`, a.pos);
      let body;
      let sign = '';
      let numeric = true;

      if ('di'.includes(conv) || 'uoxX'.includes(conv)) {
        if (a.str !== undefined || isPtr(a.t)) throw wrong('um inteiro');
        if (isFloatT(a.t)) throw new CError(`${spec} espera um inteiro, mas recebeu ${typeName(a.t)}: use %f para números reais`, a.pos);
        const isLong = len === 'l' || len === 'll' || len === 'z';
        if (a.t.base === 'long' && !isLong) throw new CError(`${spec} espera um int, mas recebeu long: use %l${conv}`, a.pos);
        const base = { hh: 'char', h: 'short' }[len] || (isLong ? 'long' : 'int');
        const unsigned = conv !== 'd' && conv !== 'i';
        let v = convert(a.v, { base, unsigned, ptr: 0 });
        if (unsigned && v < 0) v += 2 ** 64; // long sem sinal: só para mostrar
        if (v < 0) { sign = '-'; v = -v; }
        else if (!unsigned && flags.includes('+')) sign = '+';
        else if (!unsigned && flags.includes(' ')) sign = ' ';
        const radix = { o: 8, x: 16, X: 16 }[conv] || 10;
        body = BigInt(v).toString(radix);
        if (conv === 'X') body = body.toUpperCase();
        if (prec !== undefined) {
          body = prec === 0 && v === 0 ? '' : body.padStart(prec, '0');
        }
        if (flags.includes('#') && v !== 0) {
          if (conv === 'o' && !body.startsWith('0')) body = '0' + body;
          if (conv === 'x') sign = '0x';
          if (conv === 'X') sign = '0X';
        }
      } else if ('fFeEgG'.includes(conv)) {
        if (a.str !== undefined || isPtr(a.t)) throw wrong('um número real');
        if (!isFloatT(a.t)) {
          throw new CError(`${spec} espera um número real, mas recebeu ${typeName(a.t)}: use %d para inteiros, ou converta com (double)`, a.pos);
        }
        const v = a.v;
        if (v < 0 || Object.is(v, -0)) sign = '-';
        else if (flags.includes('+')) sign = '+';
        else if (flags.includes(' ')) sign = ' ';
        body = formatReal(Math.abs(v), conv, prec === undefined ? 6 : prec, flags.includes('#'));
        if (!Number.isFinite(v)) numeric = false; // inf e nan não levam zeros à esquerda
      } else if (conv === 'c') {
        if (a.str !== undefined || isPtr(a.t) || isFloatT(a.t)) throw wrong('um caractere');
        body = String.fromCharCode(a.v & 255);
        numeric = false;
      } else if (conv === 's') {
        body = a.str !== undefined ? a.str : this.readString(a, a.pos, spec);
        if (prec !== undefined) body = body.slice(0, prec);
        numeric = false;
      } else {
        // %p
        if (a.str !== undefined) body = '0x?';
        else if (!isPtr(a.t)) throw wrong('um ponteiro');
        else body = a.v === 0 ? '(nil)' : hex(a.v);
        numeric = false;
      }

      const total = sign.length + body.length;
      if (total >= width) return sign + body;
      const fill = width - total;
      if (flags.includes('-')) return sign + body + ' '.repeat(fill);
      const zeroOk = flags.includes('0') && numeric && !('diuoxX'.includes(conv) && prec !== undefined);
      if (zeroOk) return sign + '0'.repeat(fill) + body;
      return ' '.repeat(fill) + sign + body;
    }

    binop(op, a, b, pos) {
      if ((a.t.row || b.t.row) && (op === '+' || op === '-')) {
        throw new CError('contas com o endereço de uma matriz ainda não são suportadas: use m[i][j], ou m[i] para uma linha', pos);
      }
      const alloc = (a.alloc || b.alloc);
      if (alloc) throw new CError(`o endereço devolvido pelo ${alloc.fn} precisa ir direto para um ponteiro, como int *p = ${alloc.fn}(...);`, pos);
      if (isStruct(a.t) || isStruct(b.t)) {
        if (op === '==' || op === '!=') throw new CError(`structs não se comparam com ${op}: compare campo a campo, como a.x ${op} b.x`, pos);
        throw new CError(`o operador '${op}' não funciona com structs`, pos);
      }
      const cmp = { '==': (x, y) => x === y, '!=': (x, y) => x !== y, '<': (x, y) => x < y, '<=': (x, y) => x <= y, '>': (x, y) => x > y, '>=': (x, y) => x >= y };
      const pa = isPtr(a.t);
      const pb = isPtr(b.t);
      if (pa || pb) {
        if (op in cmp) return { v: cmp[op](a.v, b.v) ? 1 : 0, t: INT_T };
        if (op === '+' && pa !== pb) {
          const [p, i] = pa ? [a, b] : [b, a];
          if (isFloatT(i.t)) throw new CError('só dá para somar inteiros a um ponteiro', pos);
          return { v: p.v + i.v * this.size(pointee(p.t)), t: p.t, arr: true };
        }
        if (op === '-' && pa && !pb) {
          if (isFloatT(b.t)) throw new CError('só dá para subtrair inteiros de um ponteiro', pos);
          return { v: a.v - b.v * this.size(pointee(a.t)), t: a.t, arr: true };
        }
        if (op === '-' && pa && pb) {
          if (!sameType(a.t, b.t)) throw new CError('só dá para subtrair ponteiros do mesmo tipo', pos);
          return { v: (a.v - b.v) / this.size(pointee(a.t)), t: LONG_T };
        }
        throw new CError(`a operação '${op}' não faz sentido com ponteiros`, pos);
      }

      if (op in cmp) return { v: cmp[op](a.v, b.v) ? 1 : 0, t: INT_T };
      const t = arithType(a.t, b.t);
      const fl = isFloatT(t);
      const x = a.v;
      const y = b.v;
      const mk = (v) => ({ v: convert(v, t), t });
      const intOnly = () => {
        if (fl) throw new CError(`o operador '${op}' só funciona com inteiros`, pos);
      };
      switch (op) {
        case '+': return mk(x + y);
        case '-': return mk(x - y);
        case '*': return mk(x * y);
        case '/':
          if (!fl && y === 0) throw new CError('divisão por zero', pos);
          return mk(fl ? x / y : Math.trunc(x / y));
        case '%':
          intOnly();
          if (y === 0) throw new CError('divisão por zero (no %)', pos);
          return mk(x % y);
        case '&': intOnly(); return mk(x & y);
        case '|': intOnly(); return mk(x | y);
        case '^': intOnly(); return mk(x ^ y);
        case '<<': intOnly(); return mk(x * 2 ** y);
        case '>>': intOnly(); return mk(Math.floor(x / 2 ** y));
        default:
          throw new CError(`operador '${op}' não suportado`, pos);
      }
    }
  }

  // ---------------------------------------------------------------- rand

  // O mesmo algoritmo do rand() da glibc: srand(1); rand() dá 1804289383, como no Linux.
  /**
   * Se o realloc de número k (contado em state.reallocs, a partir de 0) muda o bloco de lugar. Os dois primeiros
   * ficam no lugar e o terceiro muda, para a aula mostrar os dois casos logo; do quarto em diante, 30% das vezes.
   * É um sorteio fixo
   * pelo número, e não o rand(), para não mexer nos números do programa, e para desfazer e abrir um arquivo
   * darem sempre o mesmo resultado.
   */
  function reallocMoves(k) {
    if (k < 3) return k === 2;
    let h = (k + 1) * 0x9e3779b1;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h = (h ^ (h >>> 16)) >>> 0;
    return h % 100 < 30;
  }

  function seedRng(seed) {
    let w = convert(seed, { base: 'int', unsigned: false, ptr: 0 });
    if (w === 0) w = 1;
    const r = [w];
    for (let i = 1; i < 31; i++) {
      const hi = Math.trunc(r[i - 1] / 127773);
      const lo = r[i - 1] % 127773;
      let word = 16807 * lo - 2836 * hi;
      if (word < 0) word += 2147483647;
      r.push(word);
    }
    for (let i = 31; i < 34; i++) r.push(r[i - 31]);
    const rng = { buf: r };
    for (let i = 0; i < 310; i++) nextRand(rng);
    return rng;
  }

  function nextRand(rng) {
    const b = rng.buf;
    const v = (b[b.length - 31] + b[b.length - 3]) >>> 0;
    b.push(v);
    b.shift();
    return v >>> 1;
  }

  // ---------------------------------------------------------------- API

  // Linhas que fazem sentido num programa C completo, mas que aqui não mudam a memória.
  const IGNORED = [
    /^int\s+main\s*\([^)]*\)\s*\{?$/,
  ];

  /**
   * Executa uma linha sobre o estado. Nunca altera `state`.
   * `input` é o texto digitado para esta linha (termina com '\n'), se o scanf pediu.
   * Sucesso: { ok: true, state, created: [nomes], changed: [nomes de célula], printed: texto, ignored?, included?,
   *            conds: [resultado de cada if avaliado], skipped: a linha foi pulada inteira?,
   *            elseRan: a linha tem um else e algo dela foi executado?, ended: [variáveis que sumiram], indent,
   *            consts: [{ from, to }], onde estão na linha as constantes atribuídas }
   *            trace: as visitas a cada linha, na ordem: uma, ou mais se um while deu voltas.
   *              { line, at, owner, state, created, changed, conds, lap, laps, ..., typed, typedAt, termFrom }
   *              line: a linha visitada; owner: a linha digitada que causou a visita
   *              at: a linha a destacar: a visitada ou, quando um while termina, o fim dele
   *              lap: a volta que começa aqui; laps: quantas voltas deu o laço que termina aqui
   *              typed: as linhas de entrada lidas na visita, a partir da typedAt-ésima de input
   *            input: o que foi lido da entrada dada
   * Falta entrada: { ok: false, needInput: true, state: estado parcial, só para mostrar o terminal }
   * Erro:    { ok: false, error: mensagem, col, line, lap?, deepState? }, em que line pode ser uma linha anterior, repetida por um laço
   *          deepState: na recursão que passa de MAX_DEPTH, a memória naquele momento, com as chamadas abertas
   */
  function runLine(state, line, input = '') {
    const trimmed = line.trim();
    if (!trimmed) return { ok: true, state, created: [], changed: [], printed: '', ignored: true };
    if (trimmed.startsWith('#')) return include(state, line);
    if (state.structDef || STRUCT_OPEN.test(trimmed)) return runStructLine(state, line);
    if (state.pending) return runDefLine(state, line, input);
    if (IGNORED.some((r) => r.test(trimmed)) || (trimmed === '}' && !state.ctl.length)) {
      const next = cloneState(state);
      next.lines++;
      const visit = { line: state.lines, at: state.lines, owner: state.lines, state: next, created: [], changed: [], typed: [] };
      return { ok: true, state: next, created: [], changed: [], printed: '', ignored: true, trace: [visit], input: '' };
    }
    const next = cloneState(state);
    next.lines++;
    if (!next.ctl.some((f) => f.k === 'while')) next.code = []; // sem laço aberto, nada volta atrás
    const ex = new Exec(next, input, state.lines);
    let found = null; // a chamada a uma função que ainda não existe
    let indent = 0;
    const success = () => {
      const { trace } = ex;
      const own = trace.find((v) => v.line === state.lines);
      const all = (key) => [...new Set(trace.flatMap((v) => v[key]))];
      return { ...own, ok: true, state: next, created: all('created'), changed: all('changed'), printed: ex.printed, indent, trace, input: ownInput(ex) };
    };
    /** A linha chama uma função nova: ela fica pendente, e as próximas linhas escrevem a função. */
    const pend = () => {
      next.pending = {
        base: state,
        line: state.lines,
        src: line,
        indent,
        inputs: [{ owner: state.lines, text: ownInput(ex) }],
        need: found.node.name,
        call: callInfo(found, ex, ex.boolCalls.has(found.node.name)),
        traceLen: ex.trace.length,
      };
      return { ...success(), group: state.lines };
    };
    try {
      const stmts = new Parser(line, state.libs, state.types).parseProgram();
      found = scanCalls(stmts, state.funcs, { fn: null, writing: [], vars: new Set(state.vars.map((v) => v.name)) });
      wantType(found, ex);
      indent = indentOf(state, line);
      ex.run(stmts, state.lines, indent);
      if (found) return pend(); // a chamada foi pulada, mas a função precisa existir
      return success();
    } catch (e) {
      if (e instanceof Suspend && found) {
        ex.endVisit(true);
        return pend();
      }
      const where = { line: ex.line === null ? state.lines : ex.line };
      // na condição, o laço em teste já saiu da pilha: a volta é a dele, e não a do laço de fora
      const loop = next.ctl.findLast((f) => f.k === 'while');
      const lap = ex.testing === null ? loop && loop.lap : ex.testing;
      if (where.line !== state.lines && lap) where.lap = lap;
      if (e instanceof CError) return { ok: false, error: e.message, col: e.col, ...where, ...(e.deep && { deepState: ex.s }) };
      if (e instanceof NeedInput) {
        ex.endVisit(true);
        return { ok: false, needInput: true, state: next, trace: ex.trace, ...where };
      }
      throw e;
    }
  }

  /** A entrada que a linha digitada leu (sem a das linhas anteriores do grupo). */
  const ownInput = (ex) => ex.fed.filter((q) => q.owner === ex.owner).map((q) => q.s).join('');

  /**
   * Uma linha digitada enquanto uma função é escrita: o cabeçalho dela, ou uma linha do corpo.
   * A linha entra nos passos da função, conferida sem executar, e a linha pendente roda de novo.
   */
  function runDefLine(state, line, input) {
    const p = state.pending;
    const at = state.lines;
    const funcs = { ...state.funcs };
    const defs = state.defs.map((d) => ({ ...d, ctl: d.ctl.map((f) => (f.names ? { ...f, names: [...f.names] } : { ...f })) }));
    let { order } = state;
    let { need, call } = p;
    let name;
    let indent = 0;
    const lead = line.length - line.trimStart().length;
    try {
      const parser = new Parser(line, state.libs, state.types);
      let stmts;
      if (need) {
        const h = parser.parseHeader();
        if (!h) throw new CError(`escreva agora o cabeçalho da função ${need}, como ${call.hint}`, lead);
        for (const x of h.params) {
          if (!x.type.rowExpr) continue;
          const r = new Exec(state).eval(x.type.rowExpr);
          if (isPtr(r.t) || isFloatT(r.t) || r.v <= 0 || r.v > MAX_ARRAY) {
            throw new CError(`o número de colunas de ${x.name} precisa ser um inteiro de 1 a ${MAX_ARRAY}`, x.pos);
          }
          x.type = { ...withoutRowExpr(x.type), row: r.v };
        }
        checkHeader(h, call);
        for (const x of h.params) {
          const def = Object.hasOwn(state.defines, x.name) && state.defines[x.name];
          if (def) throw new CError(`'${x.name}' é o nome de uma constante (#define ${x.name} ${def.src}): escolha outro nome para o parâmetro`, x.pos);
        }
        // a função nova fica logo acima de quem a chamou: a main, ou a função sendo escrita
        const caller = defs.length ? defs[defs.length - 1].name : null;
        order = [...order];
        order.splice(caller ? order.indexOf(caller) : order.length, 0, h.name);
        funcs[h.name] = { name: h.name, ret: h.ret, params: h.params, head: at, end: null, code: [], done: false };
        const names = h.params.map((x) => ({ name: x.name, type: x.type, isArray: false }));
        defs.push({ name: h.name, ctl: [{ k: 'block', run: false, from: 0, names, indent: 0 }] });
        need = null;
        call = null;
        name = h.name;
        stmts = h.body;
      } else {
        name = defs[defs.length - 1].name;
        indent = indentOf(state, line);
        stmts = parser.parseProgram();
      }
      const d = defs[defs.length - 1];
      const f = (funcs[name] = { ...funcs[name], code: [...funcs[name].code] });
      // confere sem executar, com as variáveis que a função enxerga
      const names = new Set(d.ctl.flatMap((x) => x.names || []).map((v) => v.name));
      const found = scanCalls(stmts, funcs, { fn: name, writing: defs.map((x) => x.name), vars: names });
      const foreign = {};
      for (const v of p.base.vars) foreign[v.name] = 'main';
      for (const x of defs.slice(0, -1)) for (const v of x.ctl.flatMap((fr) => fr.names || [])) foreign[v.name] = x.name;
      const check = new Exec({ ...createState(), libs: state.libs, types: state.types, defines: state.defines, funcs, ctl: d.ctl, foreign });
      check.fn = name;
      wantType(found, check);
      check.visit(at);
      for (const st of stmts) {
        if (!d.ctl.length) throw new CError(`a função ${name} já terminou: continue na próxima linha`, lead);
        if (st.k !== 'else') check.closeIfs();
        check.step(st, indent, 0);
      }
      f.code.push(...stmts.map((st) => ({ st, line: at, indent })));
      if (!d.ctl.length) {
        Object.assign(f, { done: true, end: at });
        defs.pop();
      }
      if (found) {
        need = found.node.name;
        call = { found, bool: check.boolCalls.has(need) };
      }
    } catch (e) {
      if (e instanceof CError) return { ok: false, error: e.message, col: e.col, line: at };
      throw e;
    }

    // a linha pendente roda de novo, desde o começo, com a função como está agora
    const base = cloneState(p.base);
    Object.assign(base, { funcs, libs: [...state.libs], defines: state.defines }); // o que foi incluído e definido depois vale
    if (!base.ctl.some((f) => f.k === 'while')) base.code = [];
    const ex = new Exec(base, input, at, p.inputs);
    const finish = () => {
      const next = ex.s;
      Object.assign(next, { funcs, defs, order, lines: at + 1 });
      if (call && call.found) call = callInfo(call.found, ex, call.bool);
      const open = defs.length > 0 || need;
      const inputs = [...p.inputs, { owner: at, text: ownInput(ex) }];
      next.pending = open ? { ...p, need, call, inputs, traceLen: ex.trace.length } : null;
      return next;
    };
    try {
      ex.run(new Parser(p.src, p.base.libs, p.base.types).parseProgram(), p.line, p.indent);
    } catch (e) {
      if (e instanceof Suspend) {
        ex.endVisit(true);
      } else if (e instanceof NeedInput) {
        ex.endVisit(true);
        const state2 = finish();
        state2.pending = state.pending; // só para mostrar: a linha roda de novo com a entrada
        return { ok: false, needInput: true, state: state2, trace: ex.trace, group: p.line, fn: name, line: ex.line === null ? at : ex.line };
      } else if (e instanceof CError) {
        const where = { line: ex.line === null ? at : ex.line };
        const loop = ex.s.ctl.findLast((f) => f.k === 'while');
        const lap = ex.testing === null ? loop && loop.lap : ex.testing;
        if (where.line !== at && lap) where.lap = lap;
        return { ok: false, error: e.message, col: e.col, ...where, ...(e.deep && { deepState: ex.s }) };
      } else {
        throw e;
      }
    }
    const next = finish();
    // as visitas novas: as anteriores são as mesmas da execução de antes, que já foram mostradas
    const fresh = ex.trace.slice(p.traceLen);
    const all = (key) => [...new Set(fresh.flatMap((v) => v[key]))];
    return {
      ok: true, state: next, created: all('created'), changed: all('changed'), printed: '', indent, trace: ex.trace,
      input: ownInput(ex), group: p.line, fn: name,
    };
  }

  // ---------------------------------------------------------------- structs

  /*
   * Uma linha como struct Ponto {, typedef struct { ou typedef struct Ponto { começa a definição de uma
   * struct. Ela fica no começo do programa, antes das funções, e as linhas seguintes são os campos, até o
   * }; (ou } Nome; num typedef), que a termina. Daí em diante, o código continua onde estava. Enquanto isso,
   * state.structDef é a struct sendo definida: { tag, typedef, fields }.
   * A definição pronta, em state.types: { key, tag, alias, fields: [{ name, type, isArray, len, offset }], size, align }.
   * Os campos ficam alinhados como no C: cada um num endereço múltiplo do tamanho do seu tipo.
   */
  const STRUCT_OPEN = /^(typedef\s+)?struct\b[^;=()]*\{/;

  function runStructLine(state, line) {
    const lead = line.length - line.trimStart().length;
    const p = new Parser(line, state.libs, state.types, state.structDef);
    let def = state.structDef && { ...state.structDef, fields: [...state.structDef.fields] };
    const opens = !def;
    let closed = null;
    try {
      if (!def) {
        const typedef = !!p.accept('typedef');
        p.expect('struct');
        let tag = null;
        if (p.peek().k === 'id') {
          const t = p.next();
          if (KEYWORDS.has(t.v)) throw new CError(`'${t.v}' é uma palavra reservada e não pode ser nome de struct`, t.pos);
          if (Object.hasOwn(state.types, `struct ${t.v}`)) throw new CError(`a struct ${t.v} já foi definida`, t.pos);
          tag = t.v;
        }
        if (!tag && !typedef) throw new CError('dê um nome à struct, como struct Ponto {', p.peek().pos);
        p.expect('{', `abra os campos da struct com { no fim da linha, como ${typedef ? 'typedef ' : ''}struct ${tag || ''}${tag ? ' ' : ''}{`);
        def = { tag, typedef, fields: [], line: state.lines };
        p.open = def;
      }
      while (p.peek().k !== 'eof' && !closed) {
        if (p.is('}')) closed = closeStruct(p, def, state);
        else structField(p, def, state);
      }
    } catch (e) {
      if (e instanceof CError) return { ok: false, error: e.message, col: e.col === undefined ? lead : e.col, line: state.lines };
      throw e;
    }
    const next = cloneState(state);
    next.lines++;
    if (closed) {
      next.types = { ...state.types, [closed.key]: closed };
      if (closed.alias) next.types[closed.alias] = closed;
      next.structDef = null;
    } else {
      next.structDef = def;
    }
    const name = def.tag ? `struct ${def.tag}` : closed ? closed.alias : null;
    return {
      ok: true, state: next, created: [], changed: [], printed: '',
      struct: { name, opens, closes: !!closed, indent: opens || line.trim().startsWith('}') ? 0 : 1 },
    };
  }

  /** Um campo da struct: int x;, char nome[20]; ou int x, y; */
  function structField(p, def, state) {
    const t = p.peek();
    if (!p.isTypeAt()) throw new CError('cada campo da struct tem um tipo e um nome, como int x;', t.pos);
    if (t.v === 'void') throw new CError('um campo não pode ser void', t.pos);
    const base = p.parseBaseType();
    do {
      let ptr = 0;
      while (p.accept('*')) ptr++;
      const type = { ...base, ptr };
      if (type.self && !ptr) throw new CError(`a struct não pode ter um campo dela mesma: use um ponteiro, como struct ${def.tag} *prox;`, t.pos);
      delete type.self;
      const name = p.peek();
      if (name.k !== 'id') throw new CError('esperava o nome do campo', name.pos);
      if (KEYWORDS.has(name.v)) throw new CError(`'${name.v}' é uma palavra reservada e não pode ser nome de campo`, name.pos);
      if (def.fields.some((f) => f.name === name.v)) throw new CError(`a struct já tem um campo '${name.v}'`, name.pos);
      p.next();
      let len = 1;
      let cols = 0;
      let isArray = false;
      if (p.accept('[')) {
        isArray = true;
        const n = p.peek();
        if (n.k !== 'num' || n.isFloat) throw new CError(`o tamanho do array ${name.v} é um número inteiro, como ${name.v}[10]`, n.pos);
        p.next();
        len = n.v;
        if (len <= 0) throw new CError('o tamanho do array precisa ser maior que zero', n.pos);
        if (len > MAX_ARRAY) throw new CError(`use arrays de até ${MAX_ARRAY} posições, para caber na tela`, n.pos);
        p.expect(']', "faltou fechar o [ com ']'");
        if (p.accept('[')) {
          // uma matriz: int notas[3][4], guardada como as 12 células seguidas, linha por linha
          const c = p.peek();
          if (c.k !== 'num' || c.isFloat) throw new CError(`o número de colunas da matriz ${name.v} é um inteiro, como ${name.v}[3][4]`, c.pos);
          p.next();
          if (c.v <= 0) throw new CError('o número de colunas da matriz precisa ser maior que zero', c.pos);
          if (c.v > MAX_ARRAY) throw new CError(`use matrizes de até ${MAX_ARRAY} colunas, para caber na tela`, c.pos);
          p.expect(']', "faltou fechar o [ com ']'");
          if (p.is('[')) throw new CError('só há matrizes de duas dimensões, como m[3][4]: três ou mais dimensões não são suportadas', p.peek().pos);
          cols = c.v;
        }
      }
      if (p.is('=')) throw new CError('os campos de uma struct não têm valor inicial: o valor vem quando uma variável é declarada', p.peek().pos);
      if (p.is('(')) throw new CError('uma struct guarda dados, e não funções', p.peek().pos);
      def.fields.push({ name: name.v, type, isArray, len: len * (cols || 1), ...(cols && { cols }) });
    } while (p.accept(','));
    p.expect(';', "faltou o ';' no fim do campo");
  }

  /** O } que termina a struct: }; ou, num typedef, } Nome; Devolve a definição pronta. */
  function closeStruct(p, def, state) {
    const close = p.next();
    if (!def.fields.length) throw new CError('a struct precisa de pelo menos um campo antes do }', close.pos);
    let alias = null;
    if (def.typedef) {
      const t = p.peek();
      if (t.k !== 'id') throw new CError(`num typedef, o nome do tipo vem depois do }, como } ${def.tag || 'Ponto'};`, t.pos);
      if (KEYWORDS.has(t.v)) throw new CError(`'${t.v}' é uma palavra reservada e não pode ser nome de tipo`, t.pos);
      if (Object.hasOwn(state.types, t.v)) throw new CError(`o tipo ${t.v} já existe`, t.pos);
      if (state.funcs[t.v]) throw new CError(`${t.v} já é o nome de uma função`, t.pos);
      p.next();
      alias = t.v;
    } else if (p.peek().k === 'id') {
      throw new CError(`declarar variáveis junto com a struct ainda não é suportado: termine com }; e declare depois, como struct ${def.tag} ${p.peek().v};`, p.peek().pos);
    }
    p.expect(';', alias ? `faltou o ';' depois de ${alias}` : "faltou o ';' depois do }: a definição de uma struct termina com };");
    if (p.peek().k !== 'eof') throw new CError('a struct terminou: continue na próxima linha', p.peek().pos);
    // os endereços dos campos, com o alinhamento do C
    const key = def.tag ? `struct ${def.tag}` : alias;
    const types = { ...state.types, [key]: { size: POINTER_SIZE, align: POINTER_SIZE } }; // só para medir ponteiros para ela
    let offset = 0;
    let align = 1;
    const fields = def.fields.map((f) => {
      const a = alignOf(f.type, { types });
      offset = Math.ceil(offset / a) * a;
      const field = { ...f, offset };
      // struct No *prox; dentro do typedef: o nome do tipo só ficou conhecido agora
      if (alias && f.type.struct === key) field.type = { ...f.type, sname: alias };
      offset += sizeOf(f.type, { types }) * f.len;
      align = Math.max(align, a);
      return field;
    });
    return { key, tag: def.tag, alias, fields, size: Math.ceil(offset / align) * align, align, line: def.line };
  }

  /** Para a tela: a struct sendo definida, { name, typedef, fields }, ou null. */
  function structOpen(state) {
    const d = state.structDef;
    return d && { name: d.tag, typedef: d.typedef, fields: d.fields.length };
  }

  /** Linha com #: só #include de uma das bibliotecas permitidas. Sucesso traz included: 'math.h'. */
  function include(state, line) {
    const col = line.indexOf('#');
    const fail = (error) => ({ ok: false, error, col });
    const trimmed = line.trim();
    if (/^#\s*define\b/.test(trimmed)) return define(state, line);
    if (!/^#\s*include\b/.test(trimmed)) return fail('das linhas com #, só o #include e o #define são suportados');
    const m = /^#\s*include\s*(?:<\s*([\w./]+)\s*>|"\s*([\w./]+)\s*")\s*(?:\/\/.*)?$/.exec(trimmed);
    if (!m) return fail('escreva o #include assim: #include <math.h>');
    const lib = m[1] || m[2];
    if (lib === 'stdio.h') return fail('a stdio.h já está incluída: é a primeira linha do programa');
    if (state.libs.includes(lib)) return fail(`a ${lib} já foi incluída`);
    if (!EXTRA_LIBS.includes(lib)) {
      return fail(`a biblioteca ${lib} não é suportada; dá para incluir ${EXTRA_LIBS.slice(0, -1).join(', ')} e ${EXTRA_LIBS.at(-1)}`);
    }
    const next = cloneState(state);
    next.libs.push(lib);
    next.lines++;
    return { ok: true, state: next, created: [], changed: [], printed: '', included: lib };
  }

  const withoutRowExpr = ({ rowExpr, ...t }) => t;

  /** Os nomes de variáveis que o programa já declarou, em qualquer função: um #define não pode repeti-los. */
  function declaredNames(state) {
    const names = new Set();
    state.vars.forEach((v) => { if (!v.parent && !v.heap) names.add(v.name); });
    state.dead.forEach((v) => { if (!v.freed) names.add(v.name); });
    state.ctl.forEach((f) => (f.names || []).forEach((v) => names.add(v.name)));
    (state.exit ? state.exit.names : []).forEach((v) => names.add(v.name));
    for (const f of Object.values(state.funcs)) {
      f.params.forEach((p) => names.add(p.name));
      for (const { st } of f.code) {
        const decl = st.k === 'decl' ? st : st.k === 'for' && st.init && st.init.k === 'decl' ? st.init : null;
        if (decl) decl.decls.forEach((d) => names.add(d.name));
      }
    }
    return names;
  }

  /**
   * #define NOME valor: só constantes, como #define MAX 100 ou #define PI2 (2 * M_PI). O valor é calculado aqui,
   * e NOME passa a valer como ele (Exec.define). Sucesso traz defined: 'MAX'.
   */
  function define(state, line) {
    const col = line.indexOf('#');
    const fail = (error, at = col) => ({ ok: false, error, col: at });
    const body = line.slice(col).replace(/^#\s*define\b/, '');
    const m = /^\s*([A-Za-z_]\w*)/.exec(body);
    if (!m) return fail('escreva o #define assim: #define MAX 100');
    const name = m[1];
    const rest = body.slice(m[0].length);
    if (rest.startsWith('(')) {
      return fail(`por enquanto, o #define só define constantes, como #define ${name} 100: macros com parâmetros, como ${name}(x), não são suportadas`);
    }
    const src = rest.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
    if (!src) return fail(`falta o valor da constante: #define ${name} 100`);
    if (KEYWORDS.has(name) || TYPE_WORDS.has(name) || name === 'main' || name === 'NULL') return fail(`'${name}' é uma palavra reservada e não pode ser o nome de uma constante`);
    if (Object.hasOwn(state.defines, name)) return fail(`a constante ${name} já foi definida (#define ${name} ${state.defines[name].src})`);
    if (name in CONSTS) return fail(`${name} já é uma constante da biblioteca ${CONSTS[name].lib}`);
    if (Object.hasOwn(state.types, name)) return fail(`'${name}' já é o nome de um tipo`);
    if (Object.hasOwn(state.funcs, name) || FUNC_LIB[name]) return fail(`'${name}' já é o nome de uma função`);
    if (declaredNames(state).has(name)) return fail(`já existe uma variável chamada '${name}': a constante precisa de outro nome`);
    // o valor: números, caracteres, outras constantes e contas entre eles
    const at = line.length - line.trimStart().length + line.trimStart().indexOf(src);
    let e;
    try {
      const p = new Parser(src, state.libs, state.types);
      e = p.parseExpr();
      if (p.peek().k !== 'eof') throw new CError(`o valor de ${name} precisa ser uma constante, como 100 ou (2 * MAX)`, p.peek().pos);
      const check = (n) => {
        if (!n || typeof n !== 'object') return;
        if (n.k === 'var') {
          if (Object.hasOwn(state.defines, n.name) || (n.name in CONSTS)) return;
          throw new CError(`o valor de ${name} precisa ser uma constante: '${n.name}' não é uma constante definida antes`, n.pos);
        }
        if (!['num', 'bin', 'unary', 'cast'].includes(n.k) || (n.k === 'unary' && '*&'.includes(n.op))) {
          throw new CError(`o valor de ${name} precisa ser uma constante, como 100 ou (2 * MAX): só números, caracteres, outras constantes e contas`, n.pos);
        }
        [n.l, n.r, n.e].forEach(check);
      };
      check(e);
      const r = new Exec(state).eval(e);
      if (isPtr(r.t)) throw new CError(`o valor de ${name} precisa ser um número`, 0);
      const next = cloneState(state);
      next.defines = { ...state.defines, [name]: { v: r.v, t: r.t, src } };
      next.lines++;
      return { ok: true, state: next, created: [], changed: [], printed: '', defined: name };
    } catch (err) {
      if (err instanceof CError) return fail(err.message, at + (err.col || 0));
      throw err;
    }
  }

  const CHAR_NAMES = { 0: '\\0', 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 39: "\\'", 92: '\\\\' };

  function charLiteral(v) {
    const code = v & 255;
    if (code in CHAR_NAMES) return `'${CHAR_NAMES[code]}'`;
    if (code >= 32 && code < 127) return `'${String.fromCharCode(code)}'`;
    return null;
  }

  function formatFloat(v, base) {
    if (Number.isNaN(v)) return 'nan';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    const s = String(+v.toPrecision(base === 'float' ? 7 : 15));
    return /[.e]/.test(s) ? s : s + '.0';
  }

  /** Número real (já sem sinal) como o printf mostraria com %f, %e ou %g. */
  function formatReal(v, conv, prec, alt) {
    const upper = conv === conv.toUpperCase();
    const up = (s) => (upper ? s.toUpperCase() : s);
    if (Number.isNaN(v)) return up('nan');
    if (!Number.isFinite(v)) return up('inf');
    const exp = (x, p) => {
      const [m, e] = x.toExponential(p).split('e');
      const n = Number(e);
      return up(m + (alt && p === 0 ? '.' : '') + 'e' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0'));
    };
    const fixed = (x, p) => {
      const s = p > 100 ? x.toFixed(100) + '0'.repeat(p - 100) : x.toFixed(p);
      return alt && p === 0 ? s + '.' : s;
    };
    const c = conv.toLowerCase();
    if (c === 'f') return fixed(v, prec);
    if (c === 'e') return exp(v, prec);
    // %g: escolhe entre %f e %e, e tira os zeros do fim
    const P = prec === 0 ? 1 : prec;
    const X = v === 0 ? 0 : Number(v.toExponential(P - 1).split('e')[1]);
    let s = P > X && X >= -4 ? fixed(v, P - 1 - X) : exp(v, P - 1);
    if (!alt) {
      const [m, e = ''] = s.split(/(?=[eE])/);
      s = (m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m) + e;
    }
    return s;
  }

  /** Como mostrar um valor na tela: { text, sub?, target?, garbage? } */
  function formatValue(state, v, type) {
    if (v === undefined) return { text: '?', garbage: true };
    if (isStruct(type)) {
      // um valor struct inteiro, como o argumento de uma chamada: {1, 2}
      const types = leafTypes(state, type);
      return { text: `{${v.map((x, i) => formatValue(state, x, types[i]).text).join(', ')}}` };
    }
    if (type.ptr > 0) {
      if (v === 0) return { text: 'NULL' };
      const rec = type.ptr === 1 && type.base === 'struct' && recordAt(state, v, type.struct);
      // no heap, o nome é o próprio endereço: a seta diz só que é o heap
      const shown = (x, name) => (x.heap ? name.replace(/^0x[0-9a-f]+/, 'heap') : name);
      if (rec) return { text: hex(v), target: shown(rec, rec.name) };
      const c = cellAt(state, v);
      if (!c && state.dead.some((d) => d.freed && v >= d.addr && v < d.end)) return { text: hex(v), target: 'liberado' };
      return { text: hex(v), target: c ? shown(c.v, cellName(c)) : null };
    }
    if (type.base === 'bool') return { text: v ? 'true' : 'false', sub: String(v) };
    if (type.base === 'char') {
      const lit = charLiteral(v);
      return lit ? { text: lit, sub: String(v) } : { text: String(v) };
    }
    if (BASE[type.base].float) return { text: formatFloat(v, type.base) };
    return { text: String(v) };
  }

  const api = { createState, runLine, indentOf, writing, structOpen, isConstant, formatValue, cellAt, arrayFrom, bytesOf, typeName, sizeOf, hex, termOf, callsOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CMem = api;
})(typeof window !== 'undefined' ? window : globalThis);
