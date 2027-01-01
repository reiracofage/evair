(function () {
  'use strict';

  const C = window.CMem;
  const $ = (s) => document.querySelector(s);
  const els = {
    lines: $('#lines'),
    form: $('#entry'),
    input: $('#input'),
    nextno: $('#nextno'),
    endno: $('#endno'),
    error: $('#error'),
    undo: $('#undo'),
    clear: $('#clear'),
    inner: $('#mem-inner'),
    cells: $('#cells'),
    arrows: $('#arrows'),
    arrange: $('#arrange'),
    zoom: $('#zoom'),
    io: $('#io'),
    ioJoint: $('#io-joint'),
    ioSplit: $('#io-split'),
    ioIn: $('#io-in'),
    ioOut: $('#io-out'),
    ioToggle: $('#io-toggle'),
    theme: $('#theme'),
    back: $('#back'),
    forward: $('#forward'),
    closing: $('#closing'),
    blocks: $('#blocks'),
    memory: $('#memory'),
    save: $('#save'),
    open: $('#open'),
    openFile: $('#open-file'),
  };

  // Campo onde se digita a entrada do scanf, dentro do terminal.
  function inputField(label) {
    const field = document.createElement('input');
    field.className = 'stdin';
    field.spellcheck = false;
    field.setAttribute('aria-label', label);
    return field;
  }
  const stdin = inputField('Entrada para o scanf');
  // Ao voltar para uma linha com scanf: campo para trocar o que foi digitado nela.
  const redoField = inputField('Outra entrada para o scanf desta linha');

  // history[i] é a i-ésima linha digitada; states[i + 1] é a memória depois dela.
  // h.res.trace são os passos que ela executou: um, ou vários se fechou um while.
  // As linhas de #include (h.include) e de #define (h.define) aparecem no cabeçalho, não dentro do main.
  const history = [];
  const states = [C.createState()];
  let last = null; // resultado da linha em exibição, para destacar o que mudou
  // Linha do tempo: quantos passos (veja steps) estão executados na tela, ou null para
  // acompanhar o último. Só muda o que é mostrado: linhas novas rodam sempre no fim.
  let step = null;
  let recall = null; // posição ao navegar no histórico com ↑ e ↓
  // Linha parada esperando entrada do scanf: { src, input já digitado, res: resultado parcial }
  let waiting = null;
  // Releitura que precisa de mais entrada: { i: a linha trocada, src: o código novo dela, ou null se
  // só a entrada mudou, inputs: Map(linha -> texto já digitado),
  // at: a linha que está pedindo, used: o que ela já recebeu, partial: estado parcial,
  // line: a linha do scanf, que num while pode ser anterior a at }
  let redo = null;
  let split = false; // entrada e saída em painéis separados?
  let zoom = 1; // o zoom da memória, de 0.25 a 2; não vai para o arquivo, e volta a 100% ao abrir um
  // Com o erro de recursão sem fim na tela: a memória do momento do erro, com as chamadas abertas.
  // Ela aparece só enquanto o erro está na tela.
  let deep = null;
  let blocks = false; // memória no modo blocos (true) ou no modo pilha, o padrão

  // Posições escolhidas pelo usuário ao arrastar: id da variável -> { x, y }.
  // Variáveis sem posição seguem o arranjo automático, abaixo das arrastadas.
  const positions = new Map();
  // No modo blocos, os ids das chamadas cujo bloco está escondido: só o título (a chamada) aparece.
  // Os ids são a ordem das chamadas, que é sempre a mesma: o interpretador é determinístico.
  const hidden = new Set();
  // No painel do código, as funções escondidas: só o cabeçalho delas aparece. Só uma função já terminada
  // de escrever pode ser escondida; a numeração das linhas não muda.
  const folded = new Set();
  // e as structs escondidas, pelo nome (o da linha que fecha a definição): só a primeira linha aparece
  const foldedStructs = new Set();

  const current = () => states[states.length - 1];

  /**
   * As linhas na ordem do arquivo: os #include, os #define, as structs, as funções (cada uma logo acima de quem a chamou),
   * a main e a caixa de digitação, que fica dentro da função sendo escrita.
   * Cada item é { kind: 'fixed' | 'line' | 'form' | 'end', n: número da linha, src?, h?, i? }.
   */
  function layout() {
    const st = current();
    const s = C.structOpen(st);
    const w = s ? null : C.writing(st); // com uma struct sendo definida, a caixa fica nela
    const items = [{ kind: 'fixed', src: '#include <stdio.h>' }];
    history.forEach((h) => { if (h.include) items.push({ kind: 'fixed', src: h.src.trim(), include: true }); });
    // as constantes, logo depois das bibliotecas
    items.push(...history.filter((h) => h.define).map((h) => ({ kind: 'fixed', src: h.src.trim(), define: true })));
    // as structs, antes das funções
    const structs = history.flatMap((h, i) => (h.struct ? [{ kind: 'struct', h, i }] : []));
    structs.forEach((it) => { if (it.h.struct.opens) it.starts = true; }); // um espaço antes de cada struct
    // cada definição terminada, da linha que abre à que fecha: a primeira ganha a setinha que esconde as outras
    let group = [];
    for (const it of structs) {
      if (it.h.struct.opens) group = [];
      group.push(it);
      if (it.h.struct.closes && group.length > 1) {
        const name = it.h.struct.name;
        group[0].header = name;
        group[0].closeSrc = it.h.src.trim();
        group.slice(1).forEach((g) => { g.body = name; });
      }
    }
    items.push(...structs);
    if (s) items.push({ kind: 'form' });
    const linesOf = (fn) => history.flatMap((h, i) => (!h.include && !h.define && !h.struct && h.res.fn === fn ? [{ kind: 'line', h, i }] : []));
    const form = { kind: 'form' };
    for (const fn of st.order) {
      if (w && w.need && w.caller === fn) items.push(form);
      const own = linesOf(fn);
      if (own.length) own[0].starts = true;
      if (own.length) own[0].header = fn; // o cabeçalho, com a setinha que esconde a função
      own.slice(1).forEach((it) => { it.body = fn; });
      items.push(...own);
      if (w && !w.need && w.fn === fn) items.push(form);
    }
    if (w && w.need && w.caller === 'main') items.push(form);
    items.push({ kind: 'fixed', src: 'int main() {', starts: st.order.length > 0 || structs.length > 0 }, ...linesOf(undefined));
    if (!w && !s) items.push(form);
    items.push({ kind: 'end', src: '}' });
    items.forEach((it, k) => { it.n = k + 1; });
    return items;
  }

  /**
   * Os passos da linha do tempo: cada visita do programa a uma linha. Num while, a mesma linha é
   * visitada uma vez por volta. Com o scanf esperando, inclui o que já rodou. Enquanto uma função
   * é escrita, cada linha executa de novo a linha que a chamou (as do mesmo group): só vale a última.
   */
  const steps = () => {
    const all = history.filter((h) => !h.include && !h.define && !h.struct).map((h) => h.res);
    if (waiting) all.push(waiting.res);
    const later = new Set();
    const kept = [];
    for (let k = all.length - 1; k >= 0; k--) {
      const r = all[k];
      if (r.group === undefined || !later.has(r.group)) kept.push(r.trace);
      if (r.group !== undefined) later.add(r.group);
    }
    return kept.reverse().flat();
  };
  const stepCount = () => (step === null ? steps().length : step);
  /** O passo do passado em exibição, ou null. */
  const viewedStep = () => (step ? steps()[step - 1] : null);
  /** A memória mostrada na tela, que pode ser a de um passo anterior. */
  const viewed = () => {
    if (deep && step === null) return deep;
    if (step === null) return waiting ? waiting.res.state : current();
    return step === 0 ? states[0] : viewedStep().state;
  };
  /** O scanf está esperando, e o campo dele está na tela? (Ao voltar no tempo, ele some.) */
  const asking = () => !!waiting && step === null;
  /** O passo em exibição, se o scanf dele leu algo digitado e pode ler de novo. */
  const redoStep = () => {
    const v = viewedStep();
    return v && v.typed.length && v.owner < history.length ? v : null;
  };
  // As linhas da main ficam dentro dela, com um recuo a mais; as das funções, não.
  const INDENT = '    ';
  const indentFor = (h) => INDENT.repeat((h.res.indent || 0) + (h.res.fn ? 0 : 1));

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const TOKEN_RE = /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|\b(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?[fFuUlL]*)\b|\b(bool|_Bool|true|false|int|char|short|long|float|double|unsigned|signed|const|void|return|if|else|while|for|sizeof|NULL|main|struct|typedef)\b|\b([A-Za-z_]\w*)\b(?=\s*\()/g;

  function highlight(src) {
    return escapeHtml(src).replace(TOKEN_RE, (m, com, str, num, kw) => {
      const cls = com ? 'com' : str ? 'str' : num ? 'num' : kw ? 'kw' : 'fn';
      return `<span class="t-${cls}">${m}</span>`;
    });
  }

  // ------------------------------------------------------------ ações

  const listNames = (names) => names.join(', ').replace(/, ([^,]*)$/, ' e $1');

  const fnLabel = (fn) => (fn === 'main' ? 'a main' : fn);

  /** O que aconteceu no controle de fluxo da linha, para mostrar ao lado dela. */
  function flowNote({ conds = [], lap, laps, skipped, elseRan, ended = [], calls, waits, calledBy, ret, backTo, exit, state }) {
    const notes = [];
    if (calledBy) notes.push(calledBy === 'main' ? 'chamada pela main' : `chamada por ${calledBy}`);
    if (ended.length) notes.push(`${listNames(ended)} ${ended.length > 1 ? 'deixam' : 'deixa'} de existir`);
    if (conds.length) notes.push(conds.map((c) => (c ? 'verdadeiro' : 'falso')).join(', '));
    else if (skipped) notes.push('não executada');
    else if (elseRan) notes.push('executa o else');
    if (laps) notes.push(laps === 1 ? 'fim após 1 volta' : `fim após ${laps} voltas`);
    if (lap) notes.push(`${lap}ª volta`);
    if (waits) notes.push(`${calls} ainda não existe: escreva-a acima`);
    else if (calls) notes.push(`chama ${calls}`);
    if (ret) notes.push(`retorna ${C.formatValue(state, ret.v, ret.t).text} para ${fnLabel(backTo)}`);
    else if (backTo) notes.push(`volta para ${fnLabel(backTo)}`);
    if (exit !== null && exit !== undefined) notes.push(`fim do programa: a main devolve ${exit}`);
    return notes.join(' · ');
  }

  function submit(src) {
    if (waiting) {
      goToEnd();
      stdin.focus();
      return;
    }
    if (src.trim()) goToEnd();
    const res = C.runLine(current(), src);
    if (res.needInput) {
      clearError();
      startWaiting(src, res);
      return;
    }
    if (!res.ok) {
      showError(res, src);
      return;
    }
    clearError();
    if (!src.trim()) return;
    commit(src, res);
  }

  /** Guarda uma linha executada, no fim dos históricos dados. */
  function record(hist, sts, src, res) {
    const { input } = res;
    // o texto que o scanf leu, que pode ter vindo da sobra de uma linha anterior
    const all = sts[sts.length - 1].in + (input || '');
    const used = all.slice(0, all.length - res.state.in.length);
    const read = used && (used.trimStart() || used).replace(/\n?$/, '\n');
    hist.push({ src, ignored: !!res.ignored, include: res.included || null, define: res.defined || null, struct: res.struct || null, res, given: input, read });
    sts.push(res.state);
  }

  function commit(src, res) {
    record(history, states, src, res);
    last = res;
    els.input.value = '';
    recall = null;
    render();
  }

  // ------------------------------------------------------------ linha do tempo

  /** Volta (-1) ou avança (+1) um passo. Os #include não são executados: ficam de fora. */
  function move(delta) {
    const all = steps();
    const n = stepCount() + delta;
    if (n < 0 || n > all.length) return;
    // Ao chegar no fim, continua navegando, para poder reler um scanf na última linha.
    // Com outro scanf esperando no fim, é o campo dele que precisa aparecer.
    step = n === all.length && waiting ? null : n;
    last = n ? { ...all[n - 1], replay: true } : null;
    clearError();
    resetRedo();
    render();
  }

  function goToEnd() {
    if (step === null) return;
    step = null;
    last = null;
    redo = null;
    render();
  }

  // ------------------------------------------------------------ reler um scanf do passado

  const shownInput = (v) => v.typed.join('').replace(/\n$/, '').replace(/\n/g, ' ');

  /** Descarta o que foi digitado na releitura e volta a mostrar a entrada que está valendo. */
  function resetRedo() {
    redo = null;
    const v = redoStep();
    redoField.value = v ? shownInput(v) : '';
  }

  /**
   * Executa de novo a linha i e todas as seguintes. `inputs` traz a entrada nova de cada
   * linha (posição no histórico -> texto). As outras leem do buffer, se sobrou algo; senão,
   * recebem o que o usuário já tinha digitado para elas. Se ainda faltar entrada (por
   * exemplo, num scanf que antes era pulado por um if, ou se um while der mais voltas), devolve { needInput, at, used, partial, line }.
   * Se `src` não for null, é o código novo da linha i.
   * Não altera nada: devolve os novos históricos, ou { error, line } se alguma linha falhar.
   */
  function rerun(i, inputs, src) {
    const hist = history.slice(0, i);
    const sts = states.slice(0, i + 1);
    for (const h of history.slice(i)) {
      const at = hist.length;
      const from = sts[at];
      const typed = inputs.get(at);
      const code = at === i && src !== null ? src : h.src;
      let used = '';
      let res = C.runLine(from, code, used);
      const texts = (typed === undefined ? [h.given, h.read] : [typed]).filter(Boolean);
      for (const text of texts) {
        if (!res.needInput) break;
        used = text;
        res = C.runLine(from, code, used);
      }
      if (res.needInput) {
        // nada bastou (um while pode dar mais voltas que antes): continua do que foi digitado
        [used = ''] = texts;
        res = C.runLine(from, code, used);
        return { needInput: true, at, used, partial: res.state, line: res.line };
      }
      if (!res.ok) return { line: res.line, error: res.error };
      record(hist, sts, code, res);
      // guarda o que o usuário digitou, mesmo que desta vez não tenha sido usado
      if (typed === undefined) Object.assign(hist[at], { given: h.given, read: h.read });
    }
    if (!waiting) return { hist, sts };
    // a linha que está esperando no fim também parte da memória nova
    const res = C.runLine(sts[sts.length - 1], waiting.src, waiting.input);
    if (res.needInput) return { hist, sts, res };
    if (!res.ok) return { line: res.line, error: res.error };
    record(hist, sts, waiting.src, res);
    return { hist, sts, finished: true };
  }

  /** O número, na tela, da i-ésima linha do histórico. */
  const lineNumber = (i) => layout().find((it) => it.i === i).n;

  function sendRedo() {
    const v = redoStep();
    if (!redo && redoField.value === shownInput(v)) return; // nada mudou
    const i = redo ? redo.i : v.owner;
    const inputs = new Map(redo ? redo.inputs : []);
    const text = redoField.value + '\n';
    if (redo) {
      inputs.set(redo.at, redo.used + text);
    } else {
      // a linha que fecha um while pode ter lido várias entradas, uma por volta: troca só a deste passo.
      // Enquanto uma função é escrita, a execução inclui o que outras linhas leram: ficam de fora.
      const all = history[i].res.trace.filter((x) => x.owner === i).flatMap((x) => x.typed);
      all.splice(v.typedAt, v.typed.length, text);
      inputs.set(i, all.join(''));
    }
    retry(i, inputs, redo ? redo.src : null);
  }

  /** Tenta refazer o programa a partir da linha i, com outras entradas ou outro código nela. */
  function retry(i, inputs, src) {
    const before = viewedStep();
    const r = rerun(i, inputs, src);
    clearError();
    if (r.needInput) {
      redo = { i, src, inputs, at: r.at, used: r.used, partial: r.partial, line: r.line };
      redoField.value = '';
      renderOutput();
      redoField.focus();
      return;
    }
    if (r.error) {
      const n = lineNumber(r.line);
      const why = src === null ? 'com essa entrada' : 'com esse valor';
      resetRedo();
      render();
      showError({ error: `${why}, a linha ${n} não funcionaria: ${r.error}. Os valores anteriores foram mantidos.` });
    } else {
      history.splice(0, history.length, ...r.hist);
      states.splice(0, states.length, ...r.sts);
      if (waiting && r.res) waiting.res = r.res;
      if (r.finished) {
        clearWaiting();
        els.input.value = '';
      }
      // continua no mesmo passo; se as voltas mudaram e ele virou outro, vai para a primeira visita à linha
      const all = steps();
      if (!all[step - 1] || all[step - 1].line !== before.line) step = all.findIndex((v) => v.line === before.line) + 1;
      last = { ...all[step - 1], replay: true };
      resetRedo();
      render();
    }
    focusField(src !== null);
  }

  /** Põe o cursor no campo da linha em exibição, se houver: o do scanf ou o de uma constante. */
  function focusField(preferConst) {
    const inCode = els.lines.querySelector('.const');
    const inTerm = redo || redoStep() ? redoField : null;
    const field = preferConst ? inCode || inTerm : inTerm || inCode;
    if (!field) return false;
    field.focus();
    field.select();
    return true;
  }

  function cancelRedo() {
    const inCode = !redoStep();
    resetRedo();
    clearError();
    render();
    focusField(inCode);
  }

  redoField.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendRedo();
    } else if (e.key === 'Escape') {
      cancelRedo();
    }
  });

  // ------------------------------------------------------------ trocar uma constante do passado

  /** As constantes atribuídas pela linha em exibição, ao navegar: int a = 10; ou a = 10; */
  const constsOf = (h, v = viewedStep()) => (v && h === history[v.line] && v.consts) || [];

  /** A linha em exibição, com um campo no lugar de cada constante. */
  function editableCode(h, shown) {
    const code = el('code');
    const add = (text) => code.insertAdjacentHTML('beforeend', highlight(text));
    let at = h.src.length - h.src.trimStart().length;
    add(indentFor(h));
    for (const { from, to } of constsOf(h, shown)) {
      add(h.src.slice(at, from));
      code.append(constField(h, h.src.slice(from, to)));
      at = to;
    }
    add(h.src.slice(at).trimEnd());
    return code;
  }

  function constField(h, value) {
    const field = inputField('Outro valor para esta constante');
    const fit = () => { field.style.width = `${field.value.length + 2}ch`; };
    field.className = 'const';
    field.title = 'Digite outro valor e tecle Enter: esta linha e as seguintes rodam de novo';
    field.value = value;
    fit();
    field.addEventListener('input', fit);
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendConsts(h, field);
      } else if (e.key === 'Escape') {
        resetRedo();
        clearError();
        render();
        focusField(true);
      }
    });
    return field;
  }

  function sendConsts(h, field) {
    const i = history.indexOf(h);
    const fields = [...els.lines.querySelectorAll('.const')];
    let src = '';
    let at = 0;
    for (const [k, { from, to }] of constsOf(h).entries()) {
      const text = fields[k].value.trim();
      if (!C.isConstant(states[i], text)) {
        showError({ error: "aqui só entra uma constante, como 20, -3.5, 'a' ou \"texto\": variáveis e expressões não valem" });
        fields[k].focus();
        fields[k].select();
        return;
      }
      src += h.src.slice(at, from) + text;
      at = to;
    }
    src += h.src.slice(at);
    if (src !== h.src) {
      retry(i, new Map(), src);
      return;
    }
    // voltou ao valor de antes: desiste do que estava pendente
    resetRedo();
    clearError();
    renderOutput();
    field.select();
  }

  // ------------------------------------------------------------ entrada (scanf)

  function startWaiting(src, res) {
    waiting = { src, input: '', res };
    last = { ...res.trace[res.trace.length - 1], replay: true };
    els.input.readOnly = true;
    els.form.classList.add('is-waiting');
    render();
    stdin.value = '';
    stdin.focus();
  }

  function clearWaiting() {
    waiting = null;
    els.input.readOnly = false;
    els.form.classList.remove('is-waiting');
  }

  function stopWaiting() {
    if (!waiting) return;
    clearWaiting();
    last = null;
    render();
    els.input.focus();
  }

  function sendInput() {
    const typed = stdin.value + '\n';
    const res = C.runLine(current(), waiting.src, waiting.input + typed);
    if (res.needInput) {
      waiting.input += typed;
      waiting.res = res;
      last = { ...res.trace[res.trace.length - 1], replay: true };
      stdin.value = '';
      render();
      stdin.focus();
      return;
    }
    const { src } = waiting;
    stopWaiting();
    if (!res.ok) {
      showError(res, src);
      return;
    }
    commit(src, res);
  }

  stdin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendInput();
    } else if (e.key === 'Escape') {
      stopWaiting();
    }
  });

  function undo() {
    goToEnd(); // desfaz sempre a última linha digitada
    if (waiting) {
      stopWaiting();
      return;
    }
    if (!history.length) return;
    const { src } = history.pop();
    states.pop();
    last = null;
    clearError();
    els.input.value = src;
    render();
    els.input.focus();
  }

  function clearAll() {
    if (waiting) stopWaiting();
    if (history.length > 3 && !confirm('Apagar todo o código e a memória?')) return;
    history.length = 0;
    states.length = 1;
    positions.clear();
    hidden.clear();
    folded.clear();
    foldedStructs.clear();
    last = null;
    step = null;
    redo = null;
    clearError();
    render();
    els.input.focus();
  }

  function showError(res, src) {
    els.error.hidden = false;
    if (res.deepState || deep) {
      deep = res.deepState || null;
      renderMemory();
    }
    els.error.innerHTML = '';
    let text = res.error;
    if (res.line < history.length) {
      // o erro apareceu numa linha anterior, repetida por um laço
      text = `na linha ${lineNumber(res.line)}${res.lap ? `, na ${res.lap}ª volta do laço` : ''}: ${text}`;
    }
    els.error.append(el('strong', null, 'Erro: '), document.createTextNode(text));
    if (typeof res.col === 'number') {
      const pre = el('pre');
      pre.textContent = (res.line < history.length ? history[res.line].src : src) + '\n' + ' '.repeat(res.col) + '^';
      els.error.append(pre);
    }
    if (src === undefined) return; // o erro não é da linha que está na caixa de digitação
    els.form.classList.remove('shake');
    void els.form.offsetWidth; // reinicia a animação
    els.form.classList.add('shake', 'has-error');
  }

  function clearError() {
    els.error.hidden = true;
    els.form.classList.remove('has-error', 'shake');
    if (deep) {
      deep = null;
      renderMemory();
    }
  }

  // ------------------------------------------------------------ desenho

  function render() {
    renderLines();
    renderMemory();
    renderOutput();
    indentInput();
    els.undo.disabled = history.length === 0;
    els.clear.disabled = history.length === 0;
    els.back.disabled = stepCount() === 0;
    els.forward.disabled = stepCount() === steps().length;
  }

  /** Recua a caixa de digitação conforme os blocos abertos. Um } já volta para fora. */
  function indentInput() {
    const st = current();
    const w = C.writing(st);
    const s = C.structOpen(st);
    els.input.style.paddingLeft = `${4 * (C.indentOf(st, els.input.value) + (w || s ? 0 : 1))}ch`;
    if (s) els.input.placeholder = !s.fields ? 'int x;' : s.typedef ? `} ${s.name || 'Nome'};` : '};';
    else if (w) els.input.placeholder = w.need ? w.hint : w.depth > 1 ? '} fecha o bloco' : `} termina ${w.fn}`;
    else els.input.placeholder = st.ctl.some((f) => f.k === 'block') ? '} fecha o bloco' : 'int evair = 42;';
  }

  function renderLines() {
    const scroll = els.lines.scrollTop;
    const focused = document.activeElement === els.input;
    els.lines.after(els.form); // a caixa volta para o lugar dela antes de redesenhar a lista
    els.lines.innerHTML = '';
    const items = layout();
    // a caixa fica entre as linhas enquanto uma função ou uma struct é escrita
    const writing = !!C.writing(current()) || !!C.structOpen(current());
    const newest = history[history.length - 1];
    const newestInclude = newest && (newest.include || newest.define) ? newest.src.trim() : null;
    const all = steps();
    const done = step === null ? all.length : step;
    const shown = step ? all[step - 1] : null; // passado adiante para não remontar os passos a cada linha
    let now = done ? all[done - 1].at : -1; // a linha destacada
    while (history[now] && (history[now].include || history[now].define || history[now].struct)) now++;
    // se é a próxima linha, ainda não digitada, o destaque vai para a caixa de digitação
    els.form.classList.toggle('is-current', now === history.length);
    // a última visita a cada linha até aqui, e a próxima, se houver
    const past = new Map(all.slice(0, done).map((v) => [v.line, v]));
    const next = new Map(all.slice(done).reverse().map((v) => [v.line, v]));
    let currentLine = null;
    let formSlot = null;
    // uma função sendo escrita não pode ficar escondida (desfazer o } dela a abre de novo)
    const writingFns = new Set(current().defs.map((d) => d.name));
    for (const fn of folded) if (writingFns.has(fn) || !current().order.includes(fn)) folded.delete(fn);
    // a linha destacada está dentro de uma função escondida: o destaque vai para o cabeçalho dela
    const structNames = new Set(items.filter((it) => it.kind === 'struct' && it.header).map((it) => it.header));
    for (const name of foldedStructs) if (!structNames.has(name)) foldedStructs.delete(name); // desfeita
    const nowItem = items.find((it) => it.kind === 'line' && it.i === now);
    const nowFolded = nowItem && nowItem.body && folded.has(nowItem.body) ? nowItem.body : null;
    for (const it of items) {
      if (it.kind === 'form') {
        els.nextno.textContent = it.n;
        if (!writing) continue; // fora da escrita de uma função, a caixa fica embaixo da lista
        formSlot = el('li', 'entry-slot');
        formSlot.append(els.form);
        els.lines.append(formSlot);
        continue;
      }
      if (it.kind === 'end') {
        els.endno.textContent = it.n;
        if (!writing) continue;
      }
      if (it.kind === 'struct') {
        // a definição de uma struct: não executa, só cria o tipo
        if (it.body && foldedStructs.has(it.body)) continue; // dentro de uma struct escondida
        const { h } = it;
        const li = el('li', 'user struct-line');
        if (it.starts) li.classList.add('starts');
        if (it.header) li.append(foldToggle(it.header, foldedStructs));
        li.append(el('span', 'lineno', String(it.n)));
        const code = el('code');
        code.innerHTML = highlight(INDENT.repeat(h.struct.indent) + h.src.trim());
        if (it.header && foldedStructs.has(it.header)) code.append(el('span', 'fold-rest', ` … ${it.closeSrc}`));
        li.append(code);
        if (h.struct.closes) li.append(el('span', 'note', `${h.struct.name} definida`));
        li.title = 'Definição de uma struct: cria um tipo, sem mudar a memória';
        els.lines.append(li);
        continue;
      }
      if (it.kind !== 'line') {
        const li = el('li', 'fixed');
        if (it.starts) li.classList.add('starts');
        li.title = it.src === newestInclude ? (it.define ? 'Constante definida: Desfazer a remove' : 'Biblioteca incluída: Desfazer a remove')
          : it.define ? 'Constante definida com #define' : 'Linha fixa: não pode ser alterada';
        li.append(el('span', 'lineno', String(it.n)));
        const code = el('code');
        const def = it.define && /^(#\s*define\s+)(\w+)(.*)$/.exec(it.src);
        // num #define, o nome não é uma chamada de função, mesmo com ( depois: #define DOBRO (2 * MAX)
        code.innerHTML = def ? `${escapeHtml(def[1])}<span class="t-def">${def[2]}</span>${highlight(def[3])}` : highlight(it.src);
        li.append(code);
        els.lines.append(li);
        continue;
      }
      if (it.body && folded.has(it.body)) continue; // dentro de uma função escondida
      const { h, i } = it;
      const li = el('li', h.ignored ? 'user ignored' : 'user');
      if (it.starts) li.classList.add('starts');
      if (it.header && !writingFns.has(it.header)) li.append(foldToggle(it.header));
      if (it.header && nowFolded === it.header) {
        li.classList.add('is-current');
        li.setAttribute('aria-current', 'step');
        currentLine = li;
      }
      // num while, as linhas abaixo da atual ainda vão rodar nesta volta
      const isFuture = !past.has(i) || (i > now && next.has(i));
      const v = (isFuture ? next : past).get(i);
      if (i === now) {
        li.classList.add('is-current'); // a última linha executada na memória mostrada
        li.setAttribute('aria-current', 'step');
        currentLine = li;
      }
      if (isFuture && i !== now && v) li.classList.add('is-future');
      li.append(el('span', 'lineno', String(it.n)));
      li.append(editableCode(h, shown));
      if (h.ignored) {
        li.title = 'Esta linha não muda a memória';
        li.append(el('span', 'note', 'sem efeito na memória'));
      }
      // uma linha de função que nunca rodou: a função terminou antes, ou nunca foi alcançada
      const never = !v && !/^\s*(\/\/|\/\*|\}\s*$|$)/.test(h.src);
      const note = v ? flowNote(v) : never ? 'não executada' : '';
      if ((v && v.skipped) || never) {
        li.classList.add('skipped');
        li.title = never ? 'Esta linha não foi executada'
          : v.state.exit ? 'Esta linha não foi executada: o programa já terminou no return da main'
            : 'Esta linha foi pulada: a condição não permitiu chegar nela';
      }
      if (it.header && folded.has(it.header)) li.querySelector('code').append(el('span', 'fold-rest', ' … }'));
      if (note) li.append(el('span', 'note', note));
      else if (constsOf(h, shown).length) li.append(el('span', 'note', 'Enter muda o valor'));
      els.lines.append(li);
    }
    els.closing.hidden = writing;
    if (focused) els.input.focus();
    const target = step === null && formSlot && !waiting ? formSlot : currentLine;
    if (step === null && !formSlot && !(waiting && currentLine)) {
      els.lines.scrollTop = els.lines.scrollHeight;
    } else if (!target) {
      els.lines.scrollTop = 0;
    } else {
      // mantém a rolagem, e só mexe nela se a linha destacada estiver fora da vista
      els.lines.scrollTop = scroll;
      const box = els.lines.getBoundingClientRect();
      const line = target.getBoundingClientRect();
      if (line.top < box.top) els.lines.scrollTop -= box.top - line.top + line.height;
      else if (line.bottom > box.bottom) els.lines.scrollTop += line.bottom - box.bottom + line.height;
    }
  }

  /**
   * A setinha ao lado do número do cabeçalho de uma função (ou da primeira linha de uma struct, com set =
   * foldedStructs): esconde o código dela, ou o mostra de novo.
   */
  function foldToggle(fn, set = folded) {
    const shut = set.has(fn);
    const b = el('button', shut ? 'fold is-folded' : 'fold');
    b.type = 'button';
    const what = set === folded ? 'o código' : 'os campos';
    b.title = shut ? `Mostrar ${what} de ${fn}` : `Esconder ${what} de ${fn}`;
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-expanded', String(!shut));
    b.innerHTML = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.5 5 6.5 7.5 3.5"/></svg>';
    b.addEventListener('mousedown', (e) => e.preventDefault()); // não tira o foco da caixa de digitação
    b.addEventListener('click', () => {
      if (shut) set.delete(fn);
      else set.add(fn);
      renderLines();
    });
    return b;
  }

  const visibleChar = (ch) => ({ '\n': "'\\n'", '\t': "'\\t'", ' ': "' '" }[ch] || `'${ch}'`);

  /**
   * O terminal: o que o programa imprimiu (em branco) e o que foi digitado
   * para o scanf (em amarelo). O painel só aparece quando há algo nele.
   *
   * No modo separado, o painel único continua no lugar, invisível, e os dois
   * painéis ficam por cima dele: assim ocupam exatamente o mesmo espaço.
   */
  function renderOutput() {
    const pending = asking() ? waiting : redo; // scanf parado, à espera de entrada
    const st = redo ? redo.partial : viewed();
    const field = asking() ? stdin : redoField;
    let segs = C.termOf(st);
    let status = asking() ? STATUS.asking : redo ? moreStatus() : null;
    const v = pending ? null : redoStep();
    if (v) {
      // o campo entra no lugar do que tinha sido digitado neste passo
      const from = v.termFrom;
      const at = segs.findIndex((seg, i) => i >= from && seg.k === 'in');
      segs = [...segs.slice(0, at), { k: 'in', field }, { k: 'in', s: '\n' }, ...segs.slice(at + 1).filter((seg) => seg.k !== 'in')];
      status = STATUS.redo;
    }

    els.io.hidden = !C.termOf(st).length && !pending && !st.in;
    els.io.classList.toggle('is-split', split);
    els.ioSplit.hidden = !split;
    els.ioToggle.setAttribute('aria-checked', String(split));

    // no painel único invisível, uma cópia do campo só guarda o espaço dele
    const spacer = split ? field.cloneNode() : field;
    const jointSegs = segs.map((seg) => (seg.field ? { ...seg, field: spacer } : seg));
    fillPanel(els.ioJoint, jointSegs, pending ? spacer : outCursor());
    fillStatus(els.ioJoint, status && status.long, !!pending);
    fillLeftover(els.ioJoint, pending ? '' : st.in, 'Ainda no buffer de entrada (o próximo scanf lê daqui):');
    if (split) {
      fillPanel(els.ioIn, segs.filter((seg) => seg.k === 'in'), pending ? field : null);
      fillStatus(els.ioIn, status && status.short, !!pending);
      fillLeftover(els.ioIn, pending ? '' : st.in, 'No buffer:');
      fillPanel(els.ioOut, segs.filter((seg) => seg.k === 'out'), outCursor());
    }
  }

  const STATUS = {
    asking: { long: 'o scanf está esperando: digite e tecle Enter · Esc cancela', short: 'digite e tecle Enter · Esc cancela' },
    redo: { long: 'para ler outro valor, digite e tecle Enter · ou continue navegando', short: 'Enter lê outro valor' },
    more: { long: 'o scanf precisa de mais: digite e tecle Enter · Esc mantém o anterior', short: 'falta entrada · Esc desiste' },
  };

  /** A releitura parou: falta entrada na própria linha ou num scanf mais adiante. */
  function moreStatus() {
    if (redo.line === viewedStep().line) return STATUS.more;
    const n = lineNumber(redo.line);
    return {
      long: `o scanf da linha ${n} precisa de entrada: digite e tecle Enter · Esc mantém o anterior`,
      short: `linha ${n}: falta entrada · Esc desiste`,
    };
  }

  function outCursor() {
    const cursor = el('span', 'out-cursor');
    cursor.title = 'Aqui entra o próximo texto impresso';
    return cursor;
  }

  /** Mostra pedaços do terminal num painel, com o campo de entrada ou o cursor no fim. */
  function fillPanel(panel, segs, end) {
    const out = panel.querySelector('.out');
    out.innerHTML = '';
    for (const seg of segs) out.append(seg.field || el('span', seg.k === 'in' ? 'out-in' : 'out-text', seg.s));
    if (end) out.append(end);
    out.scrollTop = out.scrollHeight;
  }

  function fillStatus(panel, text, isWaiting) {
    const status = panel.querySelector('.out-status');
    status.hidden = !text;
    status.textContent = text || '';
    status.title = text || '';
    panel.classList.toggle('is-waiting', isWaiting);
  }

  /** O que foi digitado e o scanf ainda não leu. */
  function fillLeftover(panel, buffer, label) {
    const box = panel.querySelector('.leftover');
    box.innerHTML = '';
    box.hidden = !buffer;
    if (box.hidden) return;
    const text = el('span', 'leftover-label', label);
    text.title = 'Digitado, mas ainda não lido: o próximo scanf lê daqui';
    box.append(text);
    for (const ch of buffer) box.append(el('code', 'leftover-char', visibleChar(ch)));
  }

  /** Alterna entre o painel único e os separados, sem perder o que está sendo digitado. */
  function toggleSplit() {
    split = !split;
    renderOutput();
    if (asking()) stdin.focus();
    else if (redo || redoStep()) redoField.focus();
  }

  function arrange() {
    positions.clear();
    last = null;
    renderMemory();
  }

  /** Alterna o painel da memória entre o modo pilha (padrão) e o modo blocos. */
  function toggleBlocks() {
    blocks = !blocks;
    els.blocks.setAttribute('aria-checked', String(blocks));
    els.blocks.title = blocks ? 'Modo Blocos: clique para o Modo Pilha (Ctrl+B)' : 'Modo Pilha: clique para o Modo Blocos (Ctrl+B)';
    last = null; // trocar de modo não é uma linha nova: nada nasce nem muda
    renderMemory();
  }

  /** follow: a rolagem do modo blocos acompanha o que acabou de acontecer (não ao esconder um bloco). */
  function renderMemory(follow = true) {
    const st = viewed();
    els.cells.innerHTML = '';
    // Sem funções no programa, os dois modos são iguais: as variáveis, sem quadro.
    const framed = current().order.length > 0;
    if (framed && blocks) renderBlocks(st);
    else renderStack(st, framed);
    applyPositions();
    if (framed && blocks && follow) followBlocks();

    els.arrange.disabled = positions.size === 0;
    drawArrows();
    // de novo depois que a animação de entrada termina e as caixas param de se mexer
    setTimeout(drawArrows, 400);
  }

  /**
   * Modo pilha: cada função em execução tem o seu quadro, como na pilha de chamadas: o da função
   * chamada por último fica em cima, e o da main, embaixo. Quando a função termina, o quadro some.
   */
  function renderStack(st, framed) {
    // um quadro por chamada em andamento: na recursão, a mesma função tem vários
    const live = C.callsOf(st).filter((c) => !c.done);
    const frames = [{ key: 'main', fn: 'main', call: null }, ...live.map((c) => ({ key: c.id, fn: c.fn, call: c }))];
    const params = new Set(); // as variáveis que ficam no título, e não no quadro
    const boxes = new Map(frames.map(({ key, fn, call }, k) => {
      const frame = el('section', framed ? 'frame' : 'frame bare');
      const top = k === frames.length - 1;
      if (top && frames.length > 1) frame.classList.add('is-running');
      const cells = el('div', 'frame-cells');
      if (framed) {
        const head = el('div', 'frame-head');
        // a função de cima roda; as de baixo esperam a que elas chamaram
        // na chamada "..." do erro de recursão sem fim, nenhum status
        const status = call && call.id === elidedCall(st, live) ? '' : top ? (fn === 'main' ? '' : 'em execução') : `esperando ${frames[k + 1].fn}`;
        if (call) {
          const own = paramsOf(st.vars.filter((v) => v.call === call.id && !v.parent), call);
          own.forEach((v) => params.add(v));
          head.append(call.id === elidedCall(st, live) ? elided() : callHead(st, call, own, (v) => v.id, true));
        } else {
          head.append(el('code', null, 'main'));
        }
        head.append(el('span', null, status));
        head.title = `Variáveis de ${fn === 'main' ? 'main' : `${fn}: somem quando ela termina`}`;
        frame.append(head);
      }
      frame.append(cells);
      els.cells.prepend(frame);
      return [key, cells];
    }));
    const keyOf = (v) => (v.call === undefined ? 'main' : v.call);
    for (const [key, cells] of boxes) {
      if (framed && !st.vars.some((v) => keyOf(v) === key && !params.has(v)) && !frames.find((f) => f.key === key).call?.args.length) cells.append(el('p', 'frame-empty', 'sem variáveis'));
    }
    for (const v of st.vars) if (!params.has(v) && !v.parent && !v.heap) (boxes.get(keyOf(v)) || boxes.get('main')).append(varBox(st, v, v.id, true));
    const heap = heapBand(st, (v) => v.id);
    if (heap) els.cells.prepend(heap);
  }

  /**
   * O heap: uma faixa acima dos quadros (no modo blocos, abaixo do bloco da main), que só aparece
   * depois do primeiro malloc. Os blocos ficam lado a lado, da esquerda para a direita, na ordem dos
   * endereços, como os nós de uma lista ligada. Um bloco liberado fica apagado; um que nenhum ponteiro
   * alcança mais vazou, e fica em vermelho.
   */
  function heapBand(st, keyFor) {
    const blocks = st.vars.filter((v) => v.heap && !v.parent).sort((a, b) => a.addr - b.addr);
    if (!blocks.length) return null;
    const reached = reachable(st, blocks);
    const frame = el('section', 'frame heap');
    frame.title = 'O heap: os blocos do malloc não pertencem a nenhuma função, e continuam aqui até o free';
    const cells = el('div', 'frame-cells');
    for (const v of blocks) {
      const leak = !v.freed && !reached.has(v);
      const box = varBox(st, v, keyFor(v), !v.freed, { pool: st.vars });
      if (v.struct) box.classList.add('is-compact'); // como a struct de um parâmetro: só os campos e as caixas
      // sem nome nem linha de baixo: o tipo, o endereço e o tamanho ficam na dica
      const count = v.struct ? v.count : v.values.length;
      const about = `${C.typeName(v.type)}${v.isArray ? `[${count}]` : ''} em ${C.hex(v.addr)}, ${C.bytesOf(st, v)} B, do ${v.by}`;
      box.title = `${about}. Arraste para mudar a posição`;
      if (v.freed) {
        box.classList.add('is-freed');
        box.title = `${about}, liberado com free: nenhum ponteiro pode mais usá-lo`;
      } else if (leak) {
        box.classList.add('is-leak');
        box.title = `${about}. Nenhum ponteiro aponta mais para este bloco: ele vazou, e não dá mais para liberá-lo com free`;
      }
      cells.append(box);
    }
    frame.append(cells);
    return frame;
  }

  /**
   * Os blocos do heap que algum ponteiro ainda alcança: os apontados por uma variável e, a partir deles,
   * os apontados pelos ponteiros de dentro dos blocos (o prox de uma lista ligada).
   */
  function reachable(st, blocks) {
    const byId = new Map(st.vars.map((v) => [v.id, v]));
    const rootOf = (v) => {
      while (v.parent) v = byId.get(v.parent);
      return v;
    };
    const blockAt = (a) => blocks.find((b) => !b.freed && a >= b.addr && a < b.addr + C.bytesOf(st, b));
    const reached = new Set();
    const todo = [];
    const follow = (v) => {
      if (v.struct || !v.type.ptr) return;
      for (const a of v.values) {
        const b = a && blockAt(a);
        if (b && !reached.has(b)) {
          reached.add(b);
          todo.push(b);
        }
      }
    };
    for (const v of st.vars) if (!v.heap) follow(v);
    while (todo.length) {
      const b = todo.pop();
      for (const v of st.vars) if (v.heap && !v.freed && rootOf(v) === b) follow(v);
    }
    return reached;
  }

  /**
   * Modo blocos, como no desenho das aulas: cada chamada é um bloco com três partes, a chamada,
   * a execução (as variáveis dela) e o retorno. A chamada feita de dentro de uma função fica dentro
   * do bloco dela, no ponto da execução onde aconteceu. Quando a função termina, o bloco fica, apagado,
   * com as variáveis como estavam no fim e o valor devolvido.
   */
  function renderBlocks(st) {
    const calls = C.callsOf(st); // como estavam neste passo
    // um id escondido que não existe mais (a chamada foi desfeita) não esconde a chamada nova que o receber
    const total = C.callsOf(current()).length;
    for (const id of hidden) if (id >= total) hidden.delete(id);
    const live = calls.filter((c) => !c.done);
    const running = live.length ? live[live.length - 1].id : null;
    const block = (c) => {
      const box = el('section', 'call');
      if (c && c.done) box.classList.add('is-done');
      if (c ? c.id === running : running === null) box.classList.add('is-running');
      const head = el('div', 'call-head');
      // as variáveis e as chamadas, na ordem em que apareceram: os endereços só crescem
      const pool = c && c.done ? c.vars : st.vars; // os campos das structs ficam aqui
      const all = (c && c.done ? c.vars : st.vars.filter((v) => (c ? v.call === c.id : v.call === undefined))).filter((v) => !v.parent && !v.heap);
      const own = c ? paramsOf(all, c) : [];
      const keyFor = (v) => `${c ? c.id : 'main'}:${v.id}`;
      if (c) {
        head.append(c.id === elidedCall(st, live) ? elided() : callHead(st, c, own, keyFor, !c.done, pool));
        const by = c.parent === null ? 'main' : calls[c.parent].fn;
        const shut = hidden.has(c.id);
        head.title = `Chamada por ${by}. Clique para ${shut ? 'mostrar' : 'esconder'} o bloco`;
        head.classList.add('is-toggle');
        // um clique no título esconde o bloco, com tudo o que há dentro dele, ou o mostra de novo
        head.addEventListener('click', () => {
          if (shut) hidden.delete(c.id);
          else hidden.add(c.id);
          if (last) last = { ...last, replay: true }; // nada nasce de novo
          renderMemory(false);
        });
        if (shut) {
          box.classList.add('is-collapsed');
          box.append(head);
          return box;
        }
      } else {
        head.append(el('code', null, 'main()'));
      }
      const body = el('div', 'call-body');
      const vars = all.slice(own.length);
      const items = [
        ...vars.map((v) => ({ at: v.addr, k: 1, node: () => varBox(st, v, keyFor(v), !(c && c.done), { pool }) })),
        ...calls.filter((d) => d.parent === (c ? c.id : null)).map((d) => ({ at: d.at, k: 0, call: d, node: () => block(d) })),
      ].sort((x, y) => x.at - y.at || x.k - y.k);
      if (!items.length && !own.length) body.append(el('p', 'frame-empty', 'sem variáveis'));
      // As variáveis entre duas chamadas formam um trecho, e só são arrastadas dentro dele: as que
      // nasceram antes de uma chamada ficam acima do bloco dela, e as que nasceram depois, abaixo.
      let seg = null;
      const shown = new Set(); // as chamadas já desenhadas na linha da instrução delas
      for (const it of items) {
        if (it.k === 0) {
          if (shown.has(it.call.id)) continue;
          seg = null;
          body.append(it.call.expr ? exprLine(it.call, items, shown) : it.node());
          continue;
        }
        if (!seg) body.append((seg = el('div', 'frame-cells call-seg')));
        seg.append(it.node());
      }
      box.append(head, body);
      if (c) {
        const ret = el('div', 'call-ret');
        if (c.done && c.ret) {
          // a chamada e o valor que ela devolveu: fat(3) = 6
          ret.append(el('code', 'call-ret-fn', callLabel(st, c)), el('code', null, ` = ${C.formatValue(st, c.ret.v, c.ret.t).text}`));
        }
        else if (c.done) ret.append(el('span', null, 'terminou'));
        else if (c.id === elidedCall(st, live)) { /* a chamada "..." do erro: sem status */ }
        else if (c.id === running) ret.append(el('span', null, 'em execução'));
        else ret.append(el('span', null, `esperando ${live[live.findIndex((d) => d.id === c.id) + 1].fn}`));
        ret.title = c.done ? 'O que a função devolveu' : 'A função ainda não terminou';
        box.append(ret);
      }
      return box;
    };
    /**
     * A instrução (atribuição, declaração ou return) de onde a chamada c foi feita, escrita como no
     * código, com os blocos das chamadas dela no lugar delas: x = 2 + [bloco], sem o ;. As chamadas da mesma
     * execução da instrução (expr.run) entram na mesma linha; a que ainda não aconteceu fica como texto.
     * A chamada feita num argumento de outra, como g em f(g(1)), fica antes da linha, solta, como as outras.
     */
    const exprLine = (c, items, shown) => {
      const group = items.filter((it) => it.k === 0 && it.call.expr && it.call.expr.run === c.expr.run).map((it) => it.call);
      group.forEach((d) => shown.add(d.id));
      const inner = (d) => group.some((o) => o !== d && o.expr.from <= d.expr.from && d.expr.to <= o.expr.to);
      const frag = document.createDocumentFragment();
      for (const d of group) if (inner(d)) frag.append(block(d));
      const line = el('div', 'call-expr');
      const { text, values = [] } = c.expr;
      // o texto de from até to, com os valores já conhecidos no lugar das partes: 3 * em vez de n *
      const piece = (from, to) => {
        let out = '';
        let i = from;
        for (const k of values.filter((x) => x.from >= from && x.to <= to).sort((x, y) => x.from - y.from)) {
          if (k.from < i) continue;
          out += text.slice(i, k.from) + k.text;
          i = k.to;
        }
        return (out + text.slice(i, to)).trim();
      };
      let at = 0;
      for (const d of group.filter((o) => !inner(o)).sort((x, y) => x.expr.from - y.expr.from)) {
        if (d.expr.from > at) line.append(el('code', 'call-expr-text', piece(at, d.expr.from)));
        line.append(block(d));
        at = d.expr.to;
      }
      if (at < text.length) line.append(el('code', 'call-expr-text', piece(at, text.length)));
      line.title = 'A instrução que fez a chamada, com o bloco dela no lugar';
      frag.append(line);
      return frag;
    };
    els.cells.append(block(null));
    // no modo blocos, o desenho cresce para baixo: o heap fica embaixo do bloco da main
    const heap = heapBand(st, (v) => `heap:${v.id}`);
    if (heap) els.cells.append(heap);
  }

  /**
   * No modo blocos, o desenho cresce para baixo: a rolagem desce sozinha até o que acabou de
   * acontecer, o fim do bloco em execução (na main, o último item dela), ou o heap, se houver. Só a cada desenho novo:
   * entre um e outro, o usuário rola para onde quiser.
   */
  function followBlocks() {
    const running = els.cells.querySelector('.call.is-running');
    if (!running) return;
    const isMain = !running.querySelector(':scope > .call-ret');
    // com o heap na tela, embaixo de tudo, a rolagem desce até ele, para ele aparecer sempre
    const target = els.cells.querySelector(':scope > .frame.heap')
      || (isMain ? running.querySelector(':scope > .call-body > :last-child') : running);
    if (!target) return;
    const PAD = 24;
    const r = target.getBoundingClientRect();
    const view = els.memory.getBoundingClientRect();
    if (r.bottom > view.bottom - PAD) els.memory.scrollTop += r.bottom - view.bottom + PAD;
    else if (r.bottom < view.top + PAD) els.memory.scrollTop -= view.top + PAD - r.bottom;
  }

  /**
   * Na memória do erro de recursão sem fim, a chamada mais funda não tem título, e sim "...": a recursão
   * continuaria dali. Devolve o id dela, ou null fora desse caso.
   */
  const elidedCall = (st, live) => (deep && st === deep && live.length ? live[live.length - 1].id : null);
  const elided = () => {
    const dots = el('code', 'call-elided', '...');
    dots.title = 'A recursão continuaria daqui, sem parar';
    return dots;
  };

  /** Os parâmetros da chamada c, entre as variáveis dela: são as primeiras declaradas. */
  const paramsOf = (vars, c) => vars.slice(0, c.args.length);

  /**
   * O título de uma chamada: o nome da função e, entre parênteses, as caixas dos parâmetros, no lugar
   * dos valores escritos: fat( [n] ). As caixas são as das variáveis, mas não são arrastadas.
   */
  function callHead(st, c, params, keyFor, live, pool) {
    const wrap = el('div', 'params');
    wrap.append(el('code', 'call-name', c.fn), el('span', 'paren', '('));
    params.forEach((v, i) => {
      if (i) wrap.append(el('span', 'paren', ','));
      const box = varBox(st, v, keyFor(v), live, { pool });
      box.classList.add('is-param');
      box.title = `Parâmetro de ${c.fn}`;
      wrap.append(box);
      // um ponteiro para um elemento de um array: o que há dali até o fim do array, como [1,2,3]
      const arr = C.arrayFrom(st, v.values[0], v.type, v.fromArray && v.fromArray[0]);
      if (arr) {
        const rest = el('code', 'param-rest', arrayRest(st, v.values[0], v.type, v.fromArray && v.fromArray[0]));
        rest.title = arr.values.length
          ? `${v.name} aponta para ${arr.v.name}[${arr.idx}]: os elementos dali até o fim de ${arr.v.name}`
          : `${v.name} aponta para logo depois do fim de ${arr.v.name}: não sobra nenhum elemento`;
        wrap.append(rest);
      }
    });
    wrap.append(el('span', 'paren', ')'));
    return wrap;
  }

  /** O que há no array apontado, do elemento apontado até o fim: [1,2,3]. Ou null, se não aponta para um array. */
  const arrayRest = (st, val, type, fromArray) => {
    const arr = C.arrayFrom(st, val, type, fromArray);
    return arr && `[${arr.values.map((x) => C.formatValue(st, x, arr.v.type).text).join(',')}]`;
  };

  /** A chamada, com os valores dos argumentos: soma(2, 3), ou soma(0x1000 [1,2,3], 3) com um ponteiro para um array. */
  const callLabel = (st, c) => `${c.fn}(${c.args.map((a) => {
    const text = C.formatValue(st, a.v, a.t).text;
    const rest = arrayRest(st, a.v, a.t, a.arr);
    return rest ? `${text} ${rest}` : text;
  }).join(', ')})`;

  /**
   * A caixa de uma variável. key identifica a caixa para o arraste; live diz se ela pode mostrar o
   * que nasceu ou mudou nesta linha (a de uma chamada que já terminou, não).
   */
  /**
   * Os campos de uma struct ficam dentro da caixa dela. opt.pool: onde estão os campos (st.vars, ou as
   * variáveis do fim de uma chamada que terminou); opt.field: a caixa é a de um campo; opt.born: a struct
   * acabou de nascer, e os campos não aparecem como alterados.
   */
  function varBox(st, v, key, live, opt = {}) {
    const lit = live && last && !deep; // a memória do erro não destaca o que a última linha mudou
    const created = new Set(lit ? last.created : []);
    const changed = new Set(lit ? last.changed : []);
    const box = el('div', 'var');
    box.dataset.name = key;
    box.title = opt.field ? `${v.name}, campo de ${v.name.slice(0, v.name.length - v.label.length - (v.label.startsWith('[') ? 0 : 1))}` : 'Arraste para mudar a posição';
    if (opt.field) box.classList.add('is-field');
    if (v.isArray) box.classList.add('is-array');
    // a animação de nascer é só para linhas novas, não ao navegar na linha do tempo
    const born = opt.born || created.has(v.id);
    if (created.has(v.id) && !last.replay) box.classList.add('is-new');
    // um bloco do heap não tem nome: só as caixas (o endereço está nos ponteiros que chegam a ele)
    if (!(v.heap && !v.parent)) box.append(el('div', 'var-name', opt.field ? v.label : v.name));
    if (v.struct) return structBox(st, v, key, live, { ...opt, born }, box);
    const es = C.sizeOf(v.type);
    const row = el('div', 'var-cells');
    v.values.forEach((val, i) => {
      const cell = el('div', 'cell');
      cell.dataset.addr = v.addr + i * es;
      const f = C.formatValue(st, val, v.type);
      cell.append(el('span', 'val', f.text));
      if (f.garbage) {
        cell.classList.add('is-garbage');
        cell.title = 'Ainda sem valor: contém lixo de memória';
      }
      if (f.sub) cell.append(el('span', 'sub', f.sub));
      if (v.type.ptr && val === 0 && live) cell.classList.add('is-null'); // dela sai a seta curta para //
      if (v.type.ptr && val) {
        cell.classList.add('is-ptr'); // a cor e o tamanho de ponteiro valem também num bloco que terminou
        if (live) cell.classList.add('is-pointer'); // só destas saem setas
        cell.dataset.target = val;
        if (v.type.ptr === 1 && v.type.base === 'struct') cell.dataset.stype = v.type.struct; // a seta vai até a caixa da struct
        // logo depois do fim de um array, de onde o ponteiro veio: é o fim dele, e não a variável que começa ali
        const arr = C.arrayFrom(st, val, v.type, v.fromArray && v.fromArray[i]);
        if (arr && !arr.values.length) {
          const end = `${arr.v.name}[${arr.idx}]`;
          cell.dataset.target = arr.v.addr + (arr.idx - 1) * C.sizeOf(arr.v.type); // a seta vai até depois da última célula
          cell.dataset.past = '1';
          cell.append(el('span', 'sub', '→ ' + end));
          cell.title = `${v.name} aponta para ${end}, logo depois do fim de ${arr.v.name}`;
        } else {
          cell.append(el('span', 'sub', f.target ? '→ ' + f.target : '→ ?'));
        }
      }
      if (v.cols) {
        // numa matriz, a célula fica na grade: os índices estão em cima (colunas) e à esquerda (linhas)
        const r = Math.floor(i / v.cols);
        const c = i % v.cols;
        const rows = v.values.length / v.cols;
        cell.style.gridRow = r + 2;
        cell.style.gridColumn = c + 2;
        if (r === 0) cell.classList.add('m-top');
        if (r === rows - 1) cell.classList.add('m-bottom');
        if (c === 0) cell.classList.add('m-left');
        if (c === v.cols - 1) cell.classList.add('m-right');
        cell.title = cell.title || `${v.name}[${r}][${c}] em ${C.hex(v.addr + i * es)}`;
      } else if (v.isArray) {
        cell.append(el('span', 'idx', `[${i}]`));
        cell.title = cell.title || `${v.name}[${i}] em ${C.hex(v.addr + i * es)}`;
      }
      const k = v.isArray ? `${v.id}[${i}]` : v.id;
      if (changed.has(k) && !born) cell.classList.add('is-changed');
      row.append(cell);
    });
    if (v.cols) {
      row.classList.add('is-matrix');
      row.style.gridTemplateColumns = `auto repeat(${v.cols}, auto)`;
      const rows = v.values.length / v.cols;
      for (let c = 0; c < v.cols; c++) {
        const lab = el('span', 'm-idx m-col', `[${c}]`);
        lab.style.gridRow = 1;
        lab.style.gridColumn = c + 2;
        row.append(lab);
      }
      for (let r = 0; r < rows; r++) {
        const lab = el('span', 'm-idx m-row', `[${r}]`);
        lab.style.gridRow = r + 2;
        lab.style.gridColumn = 1;
        row.append(lab);
      }
    }
    box.append(row);

    const dims = v.cols ? `[${v.values.length / v.cols}][${v.cols}]` : v.isArray ? `[${v.values.length}]` : '';
    if (!(v.heap && !v.parent)) box.append(varMeta(v, C.typeName(v.type) + dims, es * v.values.length));
    return box;
  }

  /** A linha de baixo da caixa: tipo, endereço e tamanho. Um bloco do heap não a tem (veja heapBand). */
  function varMeta(v, type, bytes) {
    const meta = el('div', 'var-meta');
    meta.append(el('span', 'type', type), el('span', 'addr', C.hex(v.addr)), el('span', 'size', `${bytes} B`));
    return meta;
  }

  /** A caixa de uma struct, ou de um array delas: os campos (ou os elementos) dentro de uma moldura. */
  function structBox(st, v, key, live, opt, box) {
    box.classList.add('is-struct');
    box.dataset.addr = v.addr;
    box.dataset.stype = v.type.struct;
    const pool = opt.pool || st.vars;
    const body = el('div', 'struct-body');
    if (v.cols) {
      // uma matriz de structs: os elementos numa grade, uma linha da matriz por fileira
      body.classList.add('is-matrix');
      body.style.gridTemplateColumns = `repeat(${v.cols}, auto)`;
    }
    for (const k of pool.filter((x) => x.parent === v.id)) {
      body.append(varBox(st, k, `${key}/${k.label}`, live, { pool, field: true, born: opt.born }));
    }
    box.append(body);
    const dims = v.cols ? `[${v.count / v.cols}][${v.cols}]` : v.isArray ? `[${v.count}]` : '';
    if (!opt.field && !v.heap) box.append(varMeta(v, C.typeName(v.type) + dims, C.bytesOf(st, v)));
    return box;
  }

  /** Setas dos ponteiros até a célula para onde apontam. */
  /**
   * O retângulo de um elemento da memória, nas medidas de dentro do zoom: getBoundingClientRect dá o tamanho
   * na tela, já com o zoom, e o desenho das setas (também dentro do zoom) precisa do tamanho sem ele.
   */
  function rect(node) {
    const r = node.getBoundingClientRect();
    return { left: r.left / zoom, right: r.right / zoom, top: r.top / zoom, bottom: r.bottom / zoom, width: r.width / zoom, height: r.height / zoom };
  }

  function drawArrows() {
    const inner = els.inner;
    const svg = els.arrows;
    const base = rect(inner);

    // o tamanho das pontas em unidades do desenho (userSpaceOnUse), e não na largura da linha: assim o zoom da
    // memória as aumenta uma vez só, junto com o resto (pela largura da linha, o Firefox as aumentaria duas vezes)
    let out = '<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker>'
      + '<marker id="head-sm" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="6.25" markerHeight="6.25" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>';
    inner.querySelectorAll('.cell.is-pointer').forEach((src) => {
      // um ponteiro para struct aponta para a caixa dela; os outros, para uma célula
      const dst = (src.dataset.stype && inner.querySelector(`.is-struct:not(.is-array)[data-addr="${src.dataset.target}"][data-stype="${src.dataset.stype}"]`))
        || inner.querySelector(`.cell[data-addr="${src.dataset.target}"]`);
      if (!dst) return;
      const a = rect(src);
      const b = rect(dst);
      const av = rect(src.closest('.var'));
      const bv = rect(dst.closest('.var'));
      // um ponteiro para um bloco liberado ficou pendurado: a seta fica tracejada
      // de fora do heap para dentro dele: uma seta mais fina e tracejada, para não pesar no desenho
      const toHeap = !src.closest('.frame.heap') && dst.closest('.frame.heap');
      const link = dst.closest('.is-freed') ? 'link dangling' : toHeap ? 'link to-heap' : 'link';
      const head = toHeap ? 'head-sm' : 'head';
      const side = sideArrow(src, dst, a, base);
      if (side) {
        out += side.replace('class="link"', `class="${link}"`).replace('url(#head)', `url(#${head})`).replace('r="3"', `r="${toHeap ? 2 : 3}"`);
        return;
      }
      const sx = a.left + a.width / 2 - base.left;
      // logo depois do fim de um array: a seta chega à direita da última célula
      const tx = (src.dataset.past ? b.right + 8 : b.left + b.width / 2) - base.left;
      let sy, ty, d;
      // numa matriz, a seta chega na própria célula, e não na borda da caixa, que pode estar longe dela
      const inGrid = !!dst.closest('.is-matrix');
      const tv = inGrid ? b : bv;
      // a célula de uma matriz na altura da origem, ou pouco abaixo: a seta chega por baixo, como na mesma fileira
      const sameRow = inGrid ? b.top < av.bottom + 40 && b.bottom > av.top : Math.abs(av.top - bv.top) < 24;
      if (sameRow) {
        // mesma fileira: a seta passa por baixo das caixas
        sy = av.bottom - base.top + 4;
        ty = tv.bottom - base.top + 4;
        const dip = 26 + Math.min(50, Math.abs(tx - sx) * 0.12);
        d = `M${sx},${sy} C${sx},${sy + dip} ${tx},${ty + dip} ${tx},${ty}`;
      } else if (tv.top > av.bottom) {
        sy = av.bottom - base.top + 4;
        ty = tv.top - base.top - 4;
        d = `M${sx},${sy} C${sx},${sy + 50} ${tx},${ty - 50} ${tx},${ty}`;
      } else {
        sy = a.top - base.top - 4;
        ty = tv.bottom - base.top + 4;
        d = `M${sx},${sy} C${sx},${sy - 50} ${tx},${ty + 50} ${tx},${ty}`;
      }
      out += `<circle cx="${sx}" cy="${sy}" r="${toHeap ? 2 : 3}" fill="currentColor"/><path class="${link}" d="${d}" marker-end="url(#${head})"/>`;
    });
    // um ponteiro NULL: uma seta curta, para a direita, até //. Numa fileira de células, com outra à direita,
    // a seta sobe; na caixa de um parâmetro, no título, não há espaço para ela
    inner.querySelectorAll('.cell.is-null').forEach((src) => {
      if (src.closest('.is-param')) return;
      const a = rect(src);
      const up = src.nextElementSibling && src.nextElementSibling.classList.contains('cell');
      const L = 26;
      let sx, sy, ex, ey, tx, ty, anchor;
      if (up) {
        sx = ex = tx = a.left + a.width / 2 - base.left;
        sy = a.top - base.top - 4;
        ey = sy - L;
        ty = ey - 6;
        anchor = 'middle';
      } else {
        sx = a.right - base.left + 4;
        sy = ey = ty = a.top + a.height / 2 - base.top;
        ex = sx + L;
        tx = ex + 3;
        anchor = 'start';
      }
      out += `<circle cx="${sx}" cy="${sy}" r="3" fill="currentColor"/><path class="link" d="M${sx},${sy} L${ex},${ey}" marker-end="url(#head)"/>`
        + `<text class="null-end" x="${tx}" y="${ty}" text-anchor="${anchor}" dominant-baseline="${up ? 'auto' : 'middle'}">//</text>`;
    });
    svg.innerHTML = out;
  }

  /**
   * A seta pela esquerda do alvo, quando esse lado é mais perto da origem que o de cima
   * e o de baixo, e nenhuma outra caixa está no caminho. Devolve o SVG da seta, ou null para a seta
   * de sempre, por cima ou por baixo.
   */
  function sideArrow(src, dst, a, base) {
    if (src.dataset.past) return null; // depois do fim do array: a seta já chega à direita dele
    const dv = dst.closest('.var');
    const srcVar = src.closest('.var');
    if (dv.contains(srcVar) || srcVar.contains(dv)) return null;
    // a caixa que se vê: a moldura da struct, ou a célula
    const body = dst.classList.contains('is-struct') ? dst.querySelector(':scope > .struct-body') : null;
    const t = rect(body || dst);
    const dvr = rect(dv);
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    const tx = t.left + t.width / 2;
    const ty = t.top + t.height / 2;
    // numa fileira de células, só a primeira tem o lado esquerdo livre
    const row = body ? [] : [...dst.parentElement.querySelectorAll(':scope > .cell')].map((c) => rect(c));
    if (row.some((r) => r.right <= t.left + 1) || a.right + 12 >= t.left) return null;
    const dist = (x, y) => Math.hypot(x - ax, y - ay);
    if (dist(t.left, ty) >= Math.min(dist(tx, dvr.top), dist(tx, dvr.bottom))) return null;
    const best = { sx: a.right + 4, tx: t.left - 4 }; // sai da direita da célula do ponteiro

    // outra caixa no caminho? então a seta vai por cima ou por baixo
    const x0 = Math.min(best.sx, best.tx);
    const x1 = Math.max(best.sx, best.tx);
    const y0 = Math.min(ay, ty) - 6;
    const y1 = Math.max(ay, ty) + 6;
    for (const box of els.inner.querySelectorAll('.var')) {
      if (box.classList.contains('is-field') || box.contains(srcVar) || box.contains(dv)
        || srcVar.contains(box) || dv.contains(box)) continue;
      const r = rect(box);
      if (r.right > x0 && r.left < x1 && r.bottom > y0 && r.top < y1) return null;
    }

    const sx = best.sx - base.left;
    const sy = ay - base.top;
    const ex = best.tx - base.left;
    const ey = ty - base.top;
    const k = (ex - sx) * 0.4; // perto, quase reta
    return `<circle cx="${sx}" cy="${sy}" r="3" fill="currentColor"/><path class="link" d="M${sx},${sy} C${sx + k},${sy} ${ex - k},${ey} ${ex},${ey}" marker-end="url(#head)"/>`;
  }

  // ------------------------------------------------------------ arrastar

  const FLOW_GAP = 64; // mesmo espaço vertical entre fileiras do arranjo automático

  /**
   * Coloca as caixas arrastadas nas suas posições e empurra as demais para baixo delas. Cada
   * quadro ou bloco de função é separado: uma variável só se move dentro do dela. No modo blocos, as
   * chamadas de dentro de um bloco ficam no fluxo, abaixo das variáveis arrastadas.
   */
  function applyPositions() {
    for (const frame of els.cells.querySelectorAll('.frame-cells')) {
      if (frame.parentElement.classList.contains('heap')) placeRight(frame);
      let bottom = 0;
      let flowing = false; // alguma caixa segue o arranjo automático, abaixo das arrastadas?
      for (const box of frame.querySelectorAll(':scope > .var')) {
        const pos = positions.get(box.dataset.name);
        box.classList.toggle('is-pinned', !!pos);
        if (!pos) {
          flowing = true;
          continue;
        }
        box.style.left = pos.x + 'px';
        box.style.top = pos.y + 'px';
        bottom = Math.max(bottom, pos.y + box.offsetHeight);
      }
      frame.style.paddingTop = bottom ? bottom + (flowing ? FLOW_GAP : 0) + 'px' : '';
    }
  }

  /**
   * No heap, um bloco novo nasce à direita dos que já foram arrastados (e não abaixo deles, como nos
   * quadros), na altura do mais à direita, se couber ali. Ele fica fixo nesse lugar, como se tivesse sido
   * arrastado para lá.
   */
  function placeRight(frame) {
    const boxes = [...frame.querySelectorAll(':scope > .var')];
    for (const box of boxes) {
      if (positions.has(box.dataset.name)) continue;
      let last = null; // a caixa fixa que chega mais à direita
      for (const b of boxes) {
        const p = positions.get(b.dataset.name);
        if (p && (!last || p.x + b.offsetWidth > last.right)) last = { right: p.x + b.offsetWidth, y: p.y };
      }
      if (!last) return; // nenhuma fixa: o arranjo automático já põe os blocos lado a lado
      const x = last.right + 36; // o mesmo espaço do arranjo automático
      if (x + box.offsetWidth > frame.clientWidth) continue; // não cabe: vai para baixo, como antes
      positions.set(box.dataset.name, { x, y: last.y });
    }
  }

  /** No primeiro arraste num quadro, fixa as caixas dele onde estão, para nenhuma pular de lugar. */
  function pinAll(frame) {
    const boxes = [...frame.querySelectorAll(':scope > .var')];
    const spots = boxes.map((box) => ({ name: box.dataset.name, x: box.offsetLeft, y: box.offsetTop }));
    for (const { name, x, y } of spots) if (!positions.has(name)) positions.set(name, { x, y });
    applyPositions();
  }

  let drag = null;

  els.cells.addEventListener('pointerdown', (e) => {
    let box = e.target.closest('.var');
    while (box && box.classList.contains('is-field')) box = box.parentElement.closest('.var'); // um campo arrasta a struct
    if (!box || e.button !== 0 || box.classList.contains('is-param')) return; // os parâmetros ficam no título
    e.preventDefault();
    if (!positions.has(box.dataset.name)) pinAll(box.parentElement);
    const pos = positions.get(box.dataset.name);
    drag = { box, pos, startX: e.clientX, startY: e.clientY, x0: pos.x, y0: pos.y };
    try {
      box.setPointerCapture(e.pointerId); // continua recebendo o movimento mesmo fora da caixa
    } catch (_) { /* ponteiro sintético: segue sem captura */ }
    box.classList.remove('is-new'); // a animação de entrada atrapalharia o movimento
    box.classList.add('is-dragging');
    els.arrange.disabled = false;
  });

  els.cells.addEventListener('pointermove', (e) => {
    if (!drag) return;
    // o mouse anda na tela; a caixa, dentro do zoom
    drag.pos.x = Math.max(0, drag.x0 + (e.clientX - drag.startX) / zoom);
    drag.pos.y = Math.max(0, drag.y0 + (e.clientY - drag.startY) / zoom);
    applyPositions();
    drawArrows();
  });

  function endDrag() {
    if (!drag) return;
    drag.box.classList.remove('is-dragging');
    drag = null;
    drawArrows();
  }
  els.cells.addEventListener('pointerup', endDrag);
  els.cells.addEventListener('pointercancel', endDrag);

  // ------------------------------------------------------------ eventos

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(els.input.value);
  });

  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (!history.length) return;
      e.preventDefault();
      if (recall === null) recall = history.length;
      recall += e.key === 'ArrowUp' ? -1 : 1;
      recall = Math.max(0, Math.min(history.length, recall));
      els.input.value = recall === history.length ? '' : history[recall].src;
      indentInput();
    } else if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey
      && els.input.value === '' && els.input.placeholder) {
      // com o campo vazio, → aceita a sugestão; de "} fecha o bloco", só o }
      e.preventDefault();
      const tip = els.input.placeholder;
      // o fim de uma struct (}; ou } Ponto;) entra inteiro; o de "} fecha o bloco", só o }
      els.input.value = tip.startsWith('}') && !/^\}\s*\w*;$/.test(tip) ? '}' : tip;
      els.form.classList.remove('has-error');
      indentInput();
      goToEnd();
    } else if (e.key === 'Escape') {
      clearError();
    } else if (e.key === 'z' && (e.ctrlKey || e.metaKey) && els.input.value === '') {
      e.preventDefault();
      undo();
    }
  });

  // A caixa treme uma vez só. Sem tirar a classe, ela tremeria de novo cada vez que a caixa muda de
  // lugar na página (enquanto uma função é escrita, ela fica entre as linhas, e volta a cada desenho).
  els.form.addEventListener('animationend', () => els.form.classList.remove('shake'));

  els.input.addEventListener('input', () => {
    els.form.classList.remove('has-error');
    indentInput();
    goToEnd(); // a linha nova continua de onde o programa está
  });
  for (const [btn, delta] of [[els.back, -1], [els.forward, 1]]) {
    btn.addEventListener('click', (e) => {
      move(delta);
      // com o mouse, o cursor de texto volta para a digitação; com o teclado, o foco fica no botão
      if (!e.detail) return;
      if (!focusField(false)) (asking() ? stdin : els.input).focus();
    });
  }

  // Ctrl+← e Ctrl+→ fazem o mesmo que ◀ e ▶, de qualquer lugar da página. Com a tecla segurada,
  // a repetição do teclado continua navegando.
  document.addEventListener('keydown', (e) => {
    // Ctrl+B troca o modo da memória, de qualquer lugar da página; segurar a tecla não fica trocando
    if (e.key.toLowerCase() === 'b' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) toggleBlocks();
      return;
    }
    // Ctrl+I separa ou junta a entrada e a saída, quando o painel delas está na tela
    if (e.key.toLowerCase() === 'i' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat && !els.io.hidden) toggleSplit();
      return;
    }
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!delta || !e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    e.preventDefault();
    move(delta);
    if (!focusField(false)) (asking() ? stdin : els.input).focus();
  }, true);
  els.undo.addEventListener('click', undo);
  els.clear.addEventListener('click', clearAll);
  els.arrange.addEventListener('click', arrange);

  /** Aplica o zoom na memória: tudo dentro dela (caixas, textos, setas) muda de tamanho junto. */
  function setZoom(z) {
    zoom = z;
    els.zoom.value = String(z);
    els.inner.style.zoom = z === 1 ? '' : String(z);
    drawArrows();
  }
  els.zoom.addEventListener('change', () => setZoom(Number(els.zoom.value)));

  /*
   * Ctrl + roda do mouse sobre a memória: um nível do zoom por vez, com o ponto sob o mouse parado no lugar. Fora da
   * memória, Ctrl + roda continua sendo o zoom da página. O movimento é somado, para a pinça do touchpad (que chega
   * como Ctrl + roda, em passos pequenos) não pular vários níveis de uma vez.
   */
  const ZOOMS = [...els.zoom.options].map((o) => Number(o.value));
  let wheelSum = 0;
  let wheelAt = 0;
  els.memory.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelAt > 250) wheelSum = 0; // uma pausa começa um movimento novo
    wheelAt = now;
    wheelSum += e.deltaMode === 0 ? e.deltaY : Math.sign(e.deltaY) * 50; // em linhas ou páginas: um nível por evento
    if (Math.abs(wheelSum) < 40) return;
    const dir = wheelSum < 0 ? 1 : -1; // rolar para cima aproxima
    wheelSum = 0;
    const i = ZOOMS.indexOf(zoom) + dir;
    if (i < 0 || i >= ZOOMS.length) return;
    const box = els.memory.getBoundingClientRect();
    const mx = e.clientX - box.left;
    const my = e.clientY - box.top;
    const x = (els.memory.scrollLeft + mx) / zoom;
    const y = (els.memory.scrollTop + my) / zoom;
    setZoom(ZOOMS[i]);
    els.memory.scrollLeft = x * zoom - mx;
    els.memory.scrollTop = y * zoom - my;
  }, { passive: false });
  setZoom(1); // o navegador pode lembrar a opção do select ao recarregar: a página sempre começa em 100%
  els.blocks.addEventListener('click', toggleBlocks);
  els.ioToggle.addEventListener('click', toggleSplit);

  // ------------------------------------------------------------ salvar e abrir

  // O arquivo guarda o que o usuário fez, não a memória: as linhas, com o que o scanf de cada uma leu,
  // e o que está na tela (o passo da linha do tempo, o modo, as posições arrastadas...). Ao abrir, as
  // linhas rodam de novo, e a memória volta igual: o interpretador é determinístico, até o rand().
  const FILE_FORMAT = 'evair';
  const FILE_VERSION = 4; // 2: escondidos; 3: funcoesEscondidas; 4: structsEscondidas

  let fileName = 'programa'; // o nome do último arquivo salvo ou aberto, sugerido ao salvar

  /** O nome escolhido, sem caracteres que os sistemas recusam, e com a extensão .evair. */
  const cleanName = (name) => {
    const base = name.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\.evair$/i, '').trim();
    return base ? `${base}.evair` : null;
  };

  async function saveFile() {
    const data = {
      formato: FILE_FORMAT,
      versao: FILE_VERSION,
      linhas: history.map((h) => ({ codigo: h.src, entrada: h.given || '' })),
      esperando: waiting && { codigo: waiting.src, entrada: waiting.input }, // um scanf esperando entrada
      digitando: waiting ? '' : els.input.value,
      passo: step, // null: no fim da linha do tempo
      modo: blocks ? 'blocos' : 'pilha',
      separado: split,
      posicoes: Object.fromEntries(positions),
      escondidos: [...hidden].sort((a, b) => a - b), // os blocos escondidos no modo blocos
      funcoesEscondidas: [...folded], // as funções escondidas no painel do código
      structsEscondidas: [...foldedStructs], // e as structs
    };
    const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    // Onde há a janela de salvar do sistema (Chrome, Edge), ela pede o nome e a pasta
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: `${fileName}.evair`,
          types: [{ description: 'Programa do evair', accept: { 'application/json': ['.evair'] } }],
        });
        const out = await handle.createWritable();
        await out.write(blob);
        await out.close();
        fileName = handle.name.replace(/\.evair$/i, '');
      } catch (e) {
        if (e.name !== 'AbortError') showError({ error: `não foi possível salvar o arquivo: ${e.message}` });
      }
      return;
    }
    // Nos outros navegadores, pergunta o nome; o arquivo vai para a pasta de downloads
    const typed = prompt('Nome do arquivo:', fileName);
    if (typed === null) return; // cancelou
    const name = cleanName(typed);
    if (!name) {
      showError({ error: 'não foi possível salvar o arquivo: o nome ficou vazio' });
      return;
    }
    fileName = name.replace(/\.evair$/, '');
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /** Roda de novo as linhas do arquivo. Não altera nada: devolve os novos históricos, ou lança o erro. */
  function replay(data) {
    if (!data || data.formato !== FILE_FORMAT || !Array.isArray(data.linhas)) throw new Error('não é um arquivo do evair');
    if (data.versao > FILE_VERSION) throw new Error('o arquivo é de uma versão mais nova do evair: atualize a página');
    const hist = [];
    const sts = [C.createState()];
    for (const [k, l] of data.linhas.entries()) {
      if (typeof l.codigo !== 'string') throw new Error(`a linha ${k + 1} do arquivo está estragada`);
      const res = C.runLine(sts[sts.length - 1], l.codigo, l.entrada || '');
      if (res.needInput) throw new Error(`faltou entrada para o scanf na linha "${l.codigo.trim()}"`);
      if (!res.ok) throw new Error(`a linha "${l.codigo.trim()}" não funcionou: ${res.error}`);
      record(hist, sts, l.codigo, res);
    }
    let wait = null;
    if (data.esperando) {
      const { codigo, entrada = '' } = data.esperando;
      const res = C.runLine(sts[sts.length - 1], codigo, entrada);
      if (!res.needInput) throw new Error(`a linha "${codigo.trim()}" deveria esperar entrada para o scanf`);
      wait = { src: codigo, input: entrada, res };
    }
    return { hist, sts, wait };
  }

  function openFile(text) {
    let r;
    let data;
    try {
      data = JSON.parse(text);
      r = replay(data);
    } catch (e) {
      showError({ error: `não foi possível abrir o arquivo: ${e instanceof SyntaxError ? 'não é um arquivo do evair' : e.message}` });
      return;
    }
    if (waiting) clearWaiting();
    history.splice(0, history.length, ...r.hist);
    states.splice(0, states.length, ...r.sts);
    positions.clear();
    for (const [id, p] of Object.entries(data.posicoes || {})) {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) positions.set(id, { x: p.x, y: p.y });
    }
    folded.clear(); // antes da versão 3, nenhuma função escondida; as que não existem mais, renderLines tira
    for (const fn of Array.isArray(data.funcoesEscondidas) ? data.funcoesEscondidas : []) if (typeof fn === 'string') folded.add(fn);
    foldedStructs.clear(); // antes da versão 4, nenhuma struct escondida
    for (const s of Array.isArray(data.structsEscondidas) ? data.structsEscondidas : []) if (typeof s === 'string') foldedStructs.add(s);
    hidden.clear(); // na versão 1 não há escondidos: tudo aparece
    for (const id of Array.isArray(data.escondidos) ? data.escondidos : []) if (Number.isInteger(id)) hidden.add(id);
    recall = null;
    redo = null;
    clearError();
    if (r.wait) {
      waiting = r.wait;
      els.input.readOnly = true;
      els.form.classList.add('is-waiting');
      els.input.value = r.wait.src;
    } else {
      els.input.value = typeof data.digitando === 'string' ? data.digitando : '';
    }
    split = !!data.separado;
    setZoom(1); // o zoom não vai no arquivo
    if ((data.modo === 'blocos') !== blocks) toggleBlocks();
    // o passo da linha do tempo; um que não existe mais vira o fim
    const all = steps();
    step = Number.isInteger(data.passo) && data.passo >= 0 && data.passo <= all.length ? data.passo : null;
    if (step === all.length && waiting) step = null;
    if (step !== null) last = step ? { ...all[step - 1], replay: true } : null;
    else last = waiting ? { ...waiting.res.trace[waiting.res.trace.length - 1], replay: true } : null;
    resetRedo();
    render();
    if (asking()) stdin.focus();
    else if (!focusField(false)) els.input.focus();
  }

  function chooseFile() {
    if ((history.length > 3 || waiting) && !confirm('Abrir outro programa? O que está na tela será substituído.')) return;
    els.openFile.value = '';
    els.openFile.click();
  }

  els.save.addEventListener('click', saveFile);
  els.open.addEventListener('click', chooseFile);
  els.openFile.addEventListener('change', () => {
    const [file] = els.openFile.files;
    if (!file) return;
    file.text().then((text) => {
      openFile(text);
      if (els.error.hidden) fileName = file.name.replace(/\.(evair|json)$/i, '');
    });
  });
  // Ctrl+S salva e Ctrl+O abre, de qualquer lugar da página, no lugar das ações do navegador
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.repeat) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      saveFile();
    } else if (key === 'o') {
      e.preventDefault();
      chooseFile();
    }
  }, true);

  // ------------------------------------------------------------ tema

  // O escuro é o padrão. O index.html aplica o tema guardado antes de desenhar a página.
  const root = document.documentElement;
  const showTheme = () => {
    const label = `Mudar para o tema ${root.dataset.theme === 'light' ? 'escuro' : 'claro'}`;
    els.theme.title = label;
    els.theme.setAttribute('aria-label', label);
  };

  els.theme.addEventListener('click', () => {
    const light = root.dataset.theme !== 'light';
    if (light) root.dataset.theme = 'light';
    else delete root.dataset.theme;
    showTheme();
    try {
      localStorage.setItem('evair-theme', light ? 'light' : 'dark');
    } catch (_) { /* sem armazenamento: vale só até fechar a página */ }
  });
  showTheme();

  // A divisa entre o código e a memória: arrastá-la muda a largura do painel do código, que fica guardada.
  // Duplo clique volta à divisão padrão.
  (function divider() {
    const bar = $('#divider');
    const split = $('.split');
    const MIN = 280; // a menor largura de cada painel, em px
    let wanted = null; // a largura escolhida; a mostrada pode ser menor, se a janela for estreita
    const fit = () => {
      if (wanted === null) split.style.removeProperty('--code-w');
      else split.style.setProperty('--code-w', `${Math.round(Math.max(Math.min(wanted, split.clientWidth - MIN), MIN))}px`);
    };
    const set = (w) => {
      wanted = w === null ? null : Math.round(Math.max(Math.min(w, split.clientWidth - MIN), MIN));
      fit();
    };
    const save = () => {
      try {
        if (wanted !== null) localStorage.setItem('evair-split', String(wanted));
        else localStorage.removeItem('evair-split');
      } catch (_) { /* sem armazenamento: vale só até fechar a página */ }
    };
    try {
      const w = parseFloat(localStorage.getItem('evair-split'));
      if (w) {
        wanted = w;
        fit();
      }
    } catch (_) { /* idem */ }
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('is-dragging');
      document.body.classList.add('is-resizing');
      const left = split.getBoundingClientRect().left;
      const move = (ev) => {
        set(ev.clientX - left);
        drawArrows();
      };
      const up = () => {
        bar.removeEventListener('pointermove', move);
        bar.classList.remove('is-dragging');
        document.body.classList.remove('is-resizing');
        save();
      };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up, { once: true });
      bar.addEventListener('pointercancel', up, { once: true });
    });
    bar.addEventListener('dblclick', () => {
      set(null);
      save();
      drawArrows();
    });
    // com a janela mais estreita, a largura guardada não pode espremer a memória
    window.addEventListener('resize', fit);
  })();

  new ResizeObserver(drawArrows).observe(els.inner);
  window.addEventListener('resize', drawArrows);

  render();
  els.input.focus();
})();
