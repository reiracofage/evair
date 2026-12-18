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
  };

  // Campo onde se digita a entrada do scanf, dentro do terminal.
  const stdin = document.createElement('input');
  stdin.className = 'stdin';
  stdin.spellcheck = false;
  stdin.setAttribute('aria-label', 'Entrada para o scanf');

  // history[i] é a i-ésima linha digitada; states[i + 1] é a memória depois dela.
  // As linhas de #include (h.include) aparecem no cabeçalho, não dentro do main.
  const history = [];
  const states = [C.createState()];
  let last = null; // resultado da última linha, para destacar o que mudou
  let recall = null; // posição ao navegar no histórico com ↑ e ↓
  // Linha parada esperando entrada do scanf: { src, input já digitado, partial: estado parcial }
  let waiting = null;
  let split = false; // entrada e saída em painéis separados?

  // Posições escolhidas pelo usuário ao arrastar: nome da variável -> { x, y }.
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
  // As linhas do usuário ficam dentro do main: são mostradas com esta indentação.
  const INDENT = '    ';

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const TOKEN_RE = /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|\b(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?[fFuUlL]*)\b|\b(bool|_Bool|true|false|int|char|short|long|float|double|unsigned|signed|const|void|return|sizeof|NULL|main)\b|\b([A-Za-z_]\w*)\b(?=\s*\()/g;

  function highlight(src) {
    return escapeHtml(src).replace(TOKEN_RE, (m, com, str, num, kw) => {
      const cls = com ? 'com' : str ? 'str' : num ? 'num' : kw ? 'kw' : 'fn';
      return `<span class="t-${cls}">${m}</span>`;
    });
  }

  // ------------------------------------------------------------ ações

  function submit(src) {
    if (waiting) {
      stdin.focus();
      return;
    }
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

  function commit(src, res, input) {
    history.push({ src, ignored: !!res.ignored, input, include: res.included || null });
    states.push(res.state);
    last = res;
    els.input.value = '';
    recall = null;
    render();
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

  function stopWaiting() {
    if (!waiting) return;
    waiting = null;
    els.input.readOnly = false;
    els.form.classList.remove('is-waiting');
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
    const used = header().length + bodyLines().length;
    els.nextno.textContent = used + 1;
    els.endno.textContent = used + 2;
    els.undo.disabled = history.length === 0;
    els.clear.disabled = history.length === 0;
  }

  function renderLines() {
    els.lines.innerHTML = '';
    const head = header();
    const newest = history[history.length - 1]; // destacada, esteja no cabeçalho ou no main
    const newestInclude = newest && newest.include ? newest.src.trim() : null;
    head.forEach((src, i) => {
      const li = el('li', 'fixed');
      li.title = 'Linha fixa: não pode ser alterada';
      if (src === newestInclude) {
        li.classList.add('is-last');
        li.title = 'Biblioteca incluída: Desfazer a remove';
      }
      li.append(el('span', 'lineno', String(i + 1)));
      const code = el('code');
      code.innerHTML = highlight(src);
      li.append(code);
      els.lines.append(li);
    });
    bodyLines().forEach((h, i) => {
      const li = el('li', h.ignored ? 'user ignored' : 'user');
      if (h === newest) li.classList.add('is-last');
      li.append(el('span', 'lineno', String(head.length + i + 1)));
      const code = el('code');
      code.innerHTML = highlight(INDENT + h.src.trim());
      li.append(code);
      if (h.ignored) {
        li.title = 'Esta linha não muda a memória';
        li.append(el('span', 'note', 'sem efeito na memória'));
      }
      els.lines.append(li);
    });
    els.lines.scrollTop = els.lines.scrollHeight;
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
    const st = waiting ? waiting.partial : current();

    els.io.hidden = !st.term.length && !waiting && !st.in;
    els.io.classList.toggle('is-split', split);
    els.ioSplit.hidden = !split;
    els.ioToggle.setAttribute('aria-checked', String(split));

    // no painel único invisível, uma cópia do campo só guarda o espaço dele
    const field = split ? stdin.cloneNode() : stdin;
    fillPanel(els.ioJoint, st.term, waiting ? field : outCursor());
    fillLeftover(els.ioJoint, st, 'Ainda no buffer de entrada (o próximo scanf lê daqui):');
    if (split) {
      fillPanel(els.ioIn, st.term.filter((seg) => seg.k === 'in'), waiting ? stdin : null);
      fillLeftover(els.ioIn, st, 'No buffer:');
      fillPanel(els.ioOut, st.term.filter((seg) => seg.k === 'out'), outCursor());
    }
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
    for (const seg of segs) out.append(el('span', seg.k === 'in' ? 'out-in' : 'out-text', seg.s));
    if (end) out.append(end);
    out.scrollTop = out.scrollHeight;

    const status = panel.querySelector('.out-status');
    if (!status) return; // o painel só de saída não espera entrada
    status.hidden = !waiting;
    panel.classList.toggle('is-waiting', !!waiting);
  }

  /** O que foi digitado e o scanf ainda não leu. */
  function fillLeftover(panel, st, label) {
    const box = panel.querySelector('.leftover');
    box.innerHTML = '';
    box.hidden = !!waiting || !st.in;
    if (box.hidden) return;
    const text = el('span', 'leftover-label', label);
    text.title = 'Digitado, mas ainda não lido: o próximo scanf lê daqui';
    box.append(text);
    for (const ch of st.in) box.append(el('code', 'leftover-char', visibleChar(ch)));
  }

  /** Alterna entre o painel único e os separados, sem perder o que está sendo digitado. */
  function toggleSplit() {
    split = !split;
    renderOutput();
    if (waiting) stdin.focus();
  }

  function arrange() {
    positions.clear();
    last = null;
    renderMemory();
  }

  function renderMemory() {
    const st = current();
    const created = new Set(last ? last.created : []);
    const changed = new Set(last ? last.changed : []);
    els.cells.innerHTML = '';
    els.empty.hidden = st.vars.length > 0;

    for (const v of st.vars) {
      const es = C.sizeOf(v.type);
      const box = el('div', 'var');
      box.dataset.name = v.name;
      box.title = 'Arraste para mudar a posição';
      if (v.isArray) box.classList.add('is-array');
      if (created.has(v.name)) box.classList.add('is-new');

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
        const key = v.isArray ? `${v.name}[${i}]` : v.name;
        if (changed.has(key) && !created.has(v.name)) cell.classList.add('is-changed');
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
    } else if (e.key === 'Escape') {
      clearError();
    } else if (e.key === 'z' && (e.ctrlKey || e.metaKey) && els.input.value === '') {
      e.preventDefault();
      undo();
    }
  });

  els.input.addEventListener('input', () => els.form.classList.remove('has-error'));
  els.undo.addEventListener('click', undo);
  els.clear.addEventListener('click', clearAll);
  els.arrange.addEventListener('click', arrange);
  els.ioToggle.addEventListener('click', toggleSplit);

  new ResizeObserver(drawArrows).observe(els.inner);
  window.addEventListener('resize', drawArrows);

  render();
  els.input.focus();
})();
