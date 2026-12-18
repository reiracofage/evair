# movibes

Página web que mostra a memória de um programa em C enquanto ele é digitado, uma linha por vez.
É uma ferramenta para ensinar memória, ponteiros e entrada/saída em C.

## Idioma

O usuário escreve em português do Brasil. Responda em pt-BR, e escreva em pt-BR todo texto do
projeto: interface, mensagens de erro, README, comentários do código e mensagens de commit.

## Restrições

- HTML, CSS e JS puros, sem dependências e sem etapa de build. A página abre direto do arquivo.
- Esta máquina não tem Node.

## Estrutura

- `js/interpreter.js`: interpretador do subconjunto de C, sem nenhuma dependência do DOM. Exporta `window.CMem`.
  - `runLine(state, line, input)` nunca altera o estado recebido: devolve um estado novo ou um erro.
  - O estado é `{ vars, nextAddr, out, in, term }`: `out` é o que foi impresso, `in` é o buffer do
    stdin ainda não lido, e `term` são os pedaços do terminal (`{ k: 'out' | 'in', s }`) em ordem.
  - Quando o `scanf` precisa de entrada, devolve `{ ok: false, needInput: true, state: parcial }`.
    A interface pede o texto e roda a mesma linha de novo, com a entrada acumulada.
- `js/app.js`: a interface. Guarda `history` (linhas) e `states` (memória depois de cada linha).
  Desfazer só tira o último estado.
- `tests/index.html`: testes do interpretador, abertos no navegador. Em `run([...])`, uma linha
  pode ser `[código, entrada]` para dar entrada ao `scanf`.

## Decisões de comportamento

- O código começa dentro do `main`: `#include <stdio.h>`, `int main() {` e o `}` final são linhas
  fixas, que não podem ser apagadas. As linhas do usuário aparecem com 4 espaços de recuo.
- Onde o C real teria comportamento indefinido, o interpretador dá um **erro explicado** em vez de
  imitar o comportamento: `%d` com `double` no printf, `%f` com `double*` no scanf, leitura de lixo,
  índice fora do array, `%s` maior que o array (estouro de buffer)...
- `bool` é estrito: só aceita `true`, `false`, 0 ou 1. Converter outro valor exige cast explícito.
- O buffer do stdin funciona como no C (sobra o `'\n'` depois de um `%d`, por exemplo), e a
  interface mostra o que sobrou nele.
- O painel "Entrada/Saída" fica embaixo da memória e só aparece quando há algo nele. A saída
  aparece em branco, e a entrada em amarelo.

## Como testar

O Firefox é snap: ele não lê `/tmp`, então copie os arquivos para dentro de `~/snap/firefox/common/`.
Use um perfil separado, porque o Firefox do usuário costuma estar aberto:

```
P=~/snap/firefox/common; rm -rf $P/movibes-test; cp -r . $P/movibes-test; mkdir -p $P/prof
firefox --headless --no-remote --profile $P/prof --screenshot $P/shot.png \
  --window-size 1000,2000 "file://$P/movibes-test/tests/index.html"
```

O título e o topo da página dizem quantos testes passaram. Para conferir a interface, faça uma cópia
de `index.html` com um script que digita linhas (preenche `#input` e chama `requestSubmit()` em
`#entry`) e tire uma captura de tela.

## Commits

Só faça commit quando o usuário pedir, com a mensagem em pt-BR.
