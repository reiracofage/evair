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
    empty: $('#empty'),
    arrange: $('#arrange'),
    io: $('#io'),
    ioJoint: $('#io-joint'),
    ioSplit: $('#io-split'),
    ioIn: $('#io-in'),
    ioOut: $('#io-out'),
    ioToggle: $('#io-toggle'),
    theme: $('#theme'),
    back: $('#back'),
    forward: $('#forward'),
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
  // As linhas de #include (h.include) aparecem no cabeçalho, não dentro do main.
  const history = [];
  const states = [C.createState()];
  let last = null; // resultado da linha em exibição, para destacar o que mudou
  // Linha do tempo: quantas linhas do main estão executadas na tela, ou null para
  // acompanhar a última. Só muda o que é mostrado: linhas novas rodam sempre no fim.
  let step = null;
  let recall = null; // posição ao navegar no histórico com ↑ e ↓
  // Linha parada esperando entrada do scanf: { src, input já digitado, partial: estado parcial }
  let waiting = null;
  // Releitura que precisa de mais entrada: { i: a linha trocada, src: o código novo dela, ou null se
  // só a entrada mudou, inputs: Map(linha -> texto já digitado),
  // at: a linha que está pedindo, used: o que ela já recebeu, partial: estado parcial }
  let redo = null;
  let split = false; // entrada e saída em painéis separados?

  // Posições escolhidas pelo usuário ao arrastar: id da variável -> { x, y }.
  // Variáveis sem posição seguem o arranjo automático, abaixo das arrastadas.
  const positions = new Map();

  const current = () => states[states.length - 1];

  // Cabeçalho fixo: a stdio.h, as bibliotecas incluídas pelo usuário e o início do main.
  const header = () => [
    '#include <stdio.h>',
    ...history.filter((h) => h.include).map((h) => h.src.trim()),
    'int main() {',
  ];
  const bodyLines = () => history.filter((h) => !h.include);

  const stepCount = () => (step === null ? bodyLines().length : step);
  /** A memória mostrada na tela, que pode ser a de uma linha anterior. */
  const viewed = () => {
    if (step === null) return current();
    return step === 0 ? states[0] : states[history.indexOf(bodyLines()[step - 1]) + 1];
  };
  /** O scanf está esperando, e o campo dele está na tela? (Ao voltar no tempo, ele some.) */
  const asking = () => !!waiting && step === null;
  /** A linha do passado em exibição, se o scanf dela leu algo digitado e pode ler de novo. */
  const redoLine = () => {
    const h = step ? bodyLines()[step - 1] : null;
    return h && h.input ? h : null;
  };
  // As linhas do usuário ficam dentro do main: são mostradas com esta indentação.
  const INDENT = '    ';
  const indentFor = (h) => INDENT.repeat((h.res.indent || 0) + 1);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const TOKEN_RE = /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|\b(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?[fFuUlL]*)\b|\b(bool|_Bool|true|false|int|char|short|long|float|double|unsigned|signed|const|void|return|if|else|sizeof|NULL|main)\b|\b([A-Za-z_]\w*)\b(?=\s*\()/g;

  function highlight(src) {
    return escapeHtml(src).replace(TOKEN_RE, (m, com, str, num, kw) => {
      const cls = com ? 'com' : str ? 'str' : num ? 'num' : kw ? 'kw' : 'fn';
      return `<span class="t-${cls}">${m}</span>`;
    });
  }

  // ------------------------------------------------------------ ações

  const listNames = (names) => names.join(', ').replace(/, ([^,]*)$/, ' e $1');

  /** O que aconteceu no controle de fluxo da linha, para mostrar ao lado dela. */
  function flowNote({ conds = [], skipped, elseRan, ended = [] }) {
    const notes = [];
    if (ended.length) notes.push(`${listNames(ended)} ${ended.length > 1 ? 'deixam' : 'deixa'} de existir`);
    if (conds.length) notes.push(conds.map((c) => (c ? 'verdadeiro' : 'falso')).join(', '));
    else if (skipped) notes.push('não executada');
    else if (elseRan) notes.push('executa o else');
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
    commit(src, res, '');
  }

  /** Guarda uma linha executada, no fim dos históricos dados. */
  function record(hist, sts, src, res, input) {
    // o texto que o scanf leu, que pode ter vindo da sobra de uma linha anterior
    const all = sts[sts.length - 1].in + input;
    const used = all.slice(0, all.length - res.state.in.length);
    const read = used && (used.trimStart() || used).replace(/\n?$/, '\n');
    hist.push({ src, ignored: !!res.ignored, include: res.included || null, res, input, given: input, read });
    sts.push(res.state);
  }

  function commit(src, res, input) {
    record(history, states, src, res, input);
    last = res;
    els.input.value = '';
    recall = null;
    render();
  }

  // ------------------------------------------------------------ linha do tempo

  /** Volta (-1) ou avança (+1) uma linha do main. Os #include não são executados: ficam de fora. */
  function move(delta) {
    const lines = bodyLines();
    const n = stepCount() + delta;
    if (n < 0 || n > lines.length) return;
    // Ao chegar no fim, continua navegando, para poder reler um scanf na última linha.
    // Com outro scanf esperando no fim, é o campo dele que precisa aparecer.
    step = n === lines.length && waiting ? null : n;
    last = n ? { ...lines[n - 1].res, replay: true } : null;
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

  const shownInput = (h) => h.input.replace(/\n$/, '').replace(/\n/g, ' ');

  /** Descarta o que foi digitado na releitura e volta a mostrar a entrada que está valendo. */
  function resetRedo() {
    redo = null;
    const h = redoLine();
    redoField.value = h ? shownInput(h) : '';
  }

  /**
   * Executa de novo a linha i e todas as seguintes. `inputs` traz a entrada nova de cada
   * linha (posição no histórico -> texto). As outras leem do buffer, se sobrou algo; senão,
   * recebem o que o usuário já tinha digitado para elas. Se ainda faltar entrada (por
   * exemplo, num scanf que antes era pulado por um if), devolve { needInput, at, used, partial }.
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
      for (const text of typed === undefined ? [h.given, h.read] : [typed]) {
        if (!res.needInput || !text) continue;
        used = text;
        res = C.runLine(from, code, used);
      }
      if (res.needInput) return { needInput: true, at, used, partial: res.state };
      if (!res.ok) return { line: at, error: res.error };
      record(hist, sts, code, res, used);
      // guarda o que o usuário digitou, mesmo que desta vez não tenha sido usado
      if (typed === undefined) Object.assign(hist[at], { given: h.given, read: h.read });
    }
    if (!waiting) return { hist, sts };
    // a linha que está esperando no fim também parte da memória nova
    const res = C.runLine(sts[sts.length - 1], waiting.src, waiting.input);
    if (res.needInput) return { hist, sts, partial: res.state };
    if (!res.ok) return { line: hist.length, error: res.error };
    record(hist, sts, waiting.src, res, waiting.input);
    return { hist, sts, finished: true };
  }

  /** O número, na tela, da i-ésima linha do histórico. */
  const lineNumber = (i) => header().length + history.slice(0, i).filter((h) => !h.include).length + 1;

  function sendRedo() {
    const h = redoLine();
    if (!redo && redoField.value === shownInput(h)) return; // nada mudou
    const i = redo ? redo.i : history.indexOf(h);
    const inputs = new Map(redo ? redo.inputs : []);
    inputs.set(redo ? redo.at : i, (redo ? redo.used : '') + redoField.value + '\n');
    retry(i, inputs, redo ? redo.src : null);
  }

  /** Tenta refazer o programa a partir da linha i, com outras entradas ou outro código nela. */
  function retry(i, inputs, src) {
    const r = rerun(i, inputs, src);
    clearError();
    if (r.needInput) {
      redo = { i, src, inputs, at: r.at, used: r.used, partial: r.partial };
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
      if (waiting && r.partial) waiting.partial = r.partial;
      if (r.finished) {
        clearWaiting();
        els.input.value = '';
      }
      last = { ...history[i].res, replay: true };
      resetRedo();
      render();
    }
    focusField(src !== null);
  }

  /** Põe o cursor no campo da linha em exibição, se houver: o do scanf ou o de uma constante. */
  function focusField(preferConst) {
    const inCode = els.lines.querySelector('.const');
    const inTerm = redo || redoLine() ? redoField : null;
    const field = preferConst ? inCode || inTerm : inTerm || inCode;
    if (!field) return false;
    field.focus();
    field.select();
    return true;
  }

  function cancelRedo() {
    const inCode = !redoLine();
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
  const constsOf = (h) => (step && h === bodyLines()[step - 1] && h.res.consts) || [];

  /** A linha em exibição, com um campo no lugar de cada constante. */
  function editableCode(h) {
    const code = el('code');
    const add = (text) => code.insertAdjacentHTML('beforeend', highlight(text));
    let at = h.src.length - h.src.trimStart().length;
    add(indentFor(h));
    for (const { from, to } of constsOf(h)) {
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
    waiting = { src, input: '', partial: res.state };
    els.input.readOnly = true;
    els.form.classList.add('is-waiting');
    renderOutput();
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
    renderOutput();
    els.input.focus();
  }

  function sendInput() {
    const typed = stdin.value + '\n';
    const res = C.runLine(current(), waiting.src, waiting.input + typed);
    if (res.needInput) {
      waiting.input += typed;
      waiting.partial = res.state;
      stdin.value = '';
      renderOutput();
      stdin.focus();
      return;
    }
    const { src, input } = waiting;
    stopWaiting();
    if (!res.ok) {
      showError(res, src);
      return;
    }
    commit(src, res, input + typed);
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
    last = null;
    step = null;
    redo = null;
    clearError();
    render();
    els.input.focus();
  }

  function showError(res, src) {
    els.error.hidden = false;
    els.error.innerHTML = '';
    els.error.append(el('strong', null, 'Erro: '), document.createTextNode(res.error));
    if (typeof res.col === 'number') {
      const pre = el('pre');
      pre.textContent = src + '\n' + ' '.repeat(res.col) + '^';
      els.error.append(pre);
    }
    if (src === undefined) return; // o erro não é da linha que está na caixa de digitação
    els.form.classList.remove('shake');
    void els.form.offsetWidth; // reinicia a animação
    els.form.classList.add('shake', 'has-error');
  }

  function clearError() {
    els.error.hidden = true;
    els.form.classList.remove('has-error');
  }

  // ------------------------------------------------------------ desenho

  function render() {
    renderLines();
    renderMemory();
    renderOutput();
    indentInput();
    const used = header().length + bodyLines().length;
    els.nextno.textContent = used + 1;
    els.endno.textContent = used + 2;
    els.undo.disabled = history.length === 0;
    els.clear.disabled = history.length === 0;
    els.back.disabled = stepCount() === 0;
    els.forward.disabled = stepCount() === bodyLines().length;
  }

  /** Recua a caixa de digitação conforme os blocos abertos. Um } já volta para fora. */
  function indentInput() {
    const st = current();
    els.input.style.paddingLeft = `${4 * (C.indentOf(st, els.input.value) + 1)}ch`;
    els.input.placeholder = st.ctl.some((f) => f.k === 'block') ? '} fecha o bloco' : 'int evair = 42;';
  }

  function renderLines() {
    const scroll = els.lines.scrollTop;
    els.lines.innerHTML = '';
    const head = header();
    const newest = history[history.length - 1];
    const newestInclude = newest && newest.include ? newest.src.trim() : null;
    head.forEach((src, i) => {
      const li = el('li', 'fixed');
      li.title = 'Linha fixa: não pode ser alterada';
      if (src === newestInclude) li.title = 'Biblioteca incluída: Desfazer a remove';
      li.append(el('span', 'lineno', String(i + 1)));
      const code = el('code');
      code.innerHTML = highlight(src);
      li.append(code);
      els.lines.append(li);
    });
    const done = stepCount();
    let currentLine = null;
    bodyLines().forEach((h, i) => {
      const li = el('li', h.ignored ? 'user ignored' : 'user');
      if (i === done - 1) {
        li.classList.add('is-current'); // a última linha executada na memória mostrada
        li.setAttribute('aria-current', 'step');
        currentLine = li;
      }
      if (i >= done) li.classList.add('is-future');
      li.append(el('span', 'lineno', String(head.length + i + 1)));
      li.append(editableCode(h));
      if (h.ignored) {
        li.title = 'Esta linha não muda a memória';
        li.append(el('span', 'note', 'sem efeito na memória'));
      }
      const note = flowNote(h.res);
      if (h.res.skipped) {
        li.classList.add('skipped');
        li.title = 'Esta linha foi pulada: a condição não permitiu chegar nela';
      }
      if (note) li.append(el('span', 'note', note));
      else if (constsOf(h).length) li.append(el('span', 'note', 'Enter muda o valor'));
      els.lines.append(li);
    });
    if (step === null) {
      els.lines.scrollTop = els.lines.scrollHeight;
    } else if (!currentLine) {
      els.lines.scrollTop = 0;
    } else {
      // mantém a rolagem, e só mexe nela se a linha destacada estiver fora da vista
      els.lines.scrollTop = scroll;
      const box = els.lines.getBoundingClientRect();
      const line = currentLine.getBoundingClientRect();
      if (line.top < box.top) els.lines.scrollTop -= box.top - line.top + line.height;
      else if (line.bottom > box.bottom) els.lines.scrollTop += line.bottom - box.bottom + line.height;
    }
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
    const st = pending ? pending.partial : viewed();
    const field = asking() ? stdin : redoField;
    let segs = st.term;
    let status = asking() ? STATUS.asking : redo ? moreStatus() : null;
    const h = pending ? null : redoLine();
    if (h) {
      // o campo entra no lugar do que tinha sido digitado nesta linha
      const from = states[history.indexOf(h)].term.length;
      const at = segs.findIndex((seg, i) => i >= from && seg.k === 'in');
      segs = [...segs.slice(0, at), { k: 'in', field }, { k: 'in', s: '\n' }, ...segs.slice(at + 1)];
      status = STATUS.redo;
    }

    els.io.hidden = !st.term.length && !pending && !st.in;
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
    if (history[redo.at] === redoLine()) return STATUS.more;
    const n = lineNumber(redo.at);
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
    else if (redo || redoLine()) redoField.focus();
  }

  function arrange() {
    positions.clear();
    last = null;
    renderMemory();
  }

  function renderMemory() {
    const st = viewed();
    const created = new Set(last ? last.created : []);
    const changed = new Set(last ? last.changed : []);
    els.cells.innerHTML = '';
    els.empty.hidden = st.vars.length > 0;

    for (const v of st.vars) {
      const es = C.sizeOf(v.type);
      const box = el('div', 'var');
      box.dataset.name = v.id;
      box.title = 'Arraste para mudar a posição';
      if (v.isArray) box.classList.add('is-array');
      // a animação de nascer é só para linhas novas, não ao navegar na linha do tempo
      if (created.has(v.id) && !last.replay) box.classList.add('is-new');

      box.append(el('div', 'var-name', v.name));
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
        if (v.type.ptr && val) {
          cell.classList.add('is-pointer');
          cell.dataset.target = val;
          cell.append(el('span', 'sub', f.target ? '→ ' + f.target : '→ ?'));
        }
        if (v.isArray) {
          cell.append(el('span', 'idx', `[${i}]`));
          cell.title = cell.title || `${v.name}[${i}] em ${C.hex(v.addr + i * es)}`;
        }
        const key = v.isArray ? `${v.id}[${i}]` : v.id;
        if (changed.has(key) && !created.has(v.id)) cell.classList.add('is-changed');
        row.append(cell);
      });
      box.append(row);

      const dims = v.isArray ? `[${v.values.length}]` : '';
      const meta = el('div', 'var-meta');
      meta.append(
        el('span', 'type', C.typeName(v.type) + dims),
        el('span', 'addr', C.hex(v.addr)),
        el('span', 'size', `${es * v.values.length} B`),
      );
      box.append(meta);
      els.cells.append(box);
    }
    applyPositions();

    els.arrange.disabled = positions.size === 0;
    drawArrows();
    // de novo depois que a animação de entrada termina e as caixas param de se mexer
    setTimeout(drawArrows, 400);
  }

  /** Setas dos ponteiros até a célula para onde apontam. */
  function drawArrows() {
    const inner = els.inner;
    const svg = els.arrows;
    const base = inner.getBoundingClientRect();

    let out = '<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>';
    inner.querySelectorAll('.cell.is-pointer').forEach((src) => {
      const dst = inner.querySelector(`.cell[data-addr="${src.dataset.target}"]`);
      if (!dst) return;
      const a = src.getBoundingClientRect();
      const b = dst.getBoundingClientRect();
      const av = src.closest('.var').getBoundingClientRect();
      const bv = dst.closest('.var').getBoundingClientRect();
      const sx = a.left + a.width / 2 - base.left;
      const tx = b.left + b.width / 2 - base.left;
      let sy, ty, d;
      if (Math.abs(av.top - bv.top) < 24) {
        // mesma fileira: a seta passa por baixo das caixas
        sy = av.bottom - base.top + 4;
        ty = bv.bottom - base.top + 4;
        const dip = 26 + Math.min(50, Math.abs(tx - sx) * 0.12);
        d = `M${sx},${sy} C${sx},${sy + dip} ${tx},${ty + dip} ${tx},${ty}`;
      } else if (bv.top > av.bottom) {
        sy = av.bottom - base.top + 4;
        ty = bv.top - base.top - 4;
        d = `M${sx},${sy} C${sx},${sy + 50} ${tx},${ty - 50} ${tx},${ty}`;
      } else {
        sy = a.top - base.top - 4;
        ty = bv.bottom - base.top + 4;
        d = `M${sx},${sy} C${sx},${sy - 50} ${tx},${ty + 50} ${tx},${ty}`;
      }
      out += `<circle cx="${sx}" cy="${sy}" r="3" fill="currentColor"/><path class="link" d="${d}" marker-end="url(#head)"/>`;
    });
    svg.innerHTML = out;
  }

  // ------------------------------------------------------------ arrastar

  const FLOW_GAP = 64; // mesmo espaço vertical entre fileiras do arranjo automático

  /** Coloca as caixas arrastadas nas suas posições e empurra as demais para baixo delas. */
  function applyPositions() {
    let bottom = 0;
    for (const box of els.cells.querySelectorAll('.var')) {
      const pos = positions.get(box.dataset.name);
      box.classList.toggle('is-pinned', !!pos);
      if (!pos) continue;
      box.style.left = pos.x + 'px';
      box.style.top = pos.y + 'px';
      bottom = Math.max(bottom, pos.y + box.offsetHeight);
    }
    els.cells.style.paddingTop = bottom ? bottom + FLOW_GAP + 'px' : '';
  }

  /** No primeiro arraste, fixa todas as caixas onde estão, para nenhuma pular de lugar. */
  function pinAll() {
    const boxes = [...els.cells.querySelectorAll('.var')];
    const spots = boxes.map((box) => ({ name: box.dataset.name, x: box.offsetLeft, y: box.offsetTop }));
    for (const { name, x, y } of spots) if (!positions.has(name)) positions.set(name, { x, y });
    applyPositions();
  }

  let drag = null;

  els.cells.addEventListener('pointerdown', (e) => {
    const box = e.target.closest('.var');
    if (!box || e.button !== 0) return;
    e.preventDefault();
    if (!positions.has(box.dataset.name)) pinAll();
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
    drag.pos.x = Math.max(0, drag.x0 + e.clientX - drag.startX);
    drag.pos.y = Math.max(0, drag.y0 + e.clientY - drag.startY);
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
    } else if (e.key === 'Escape') {
      clearError();
    } else if (e.key === 'z' && (e.ctrlKey || e.metaKey) && els.input.value === '') {
      e.preventDefault();
      undo();
    }
  });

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
  els.undo.addEventListener('click', undo);
  els.clear.addEventListener('click', clearAll);
  els.arrange.addEventListener('click', arrange);
  els.ioToggle.addEventListener('click', toggleSplit);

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

  new ResizeObserver(drawArrows).observe(els.inner);
  window.addEventListener('resize', drawArrows);

  render();
  els.input.focus();
})();
