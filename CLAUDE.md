# evair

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
  - O estado é `{ vars, nextAddr, out, in, term, libs, rng }`: `out` é o que foi impresso, `in` é o
    buffer do stdin ainda não lido, `term` são os pedaços do terminal (`{ k: 'out' | 'in', s }`) em
    ordem, `libs` são as bibliotecas incluídas além da stdio.h, e `rng` é o estado do `rand()`.
  - Cada função está ligada à sua biblioteca em `FUNC_LIB`, e cada constante (`M_PI`, `RAND_MAX`...)
    em `CONSTS`. O parser recusa funções de bibliotecas não incluídas.
  - O `rand()` segue o algoritmo da glibc, e o estado dele fica em `state.rng`: com isso, desfazer e
    repetir uma linha dá o mesmo número.
  - Quando o `scanf` precisa de entrada, devolve `{ ok: false, needInput: true, state: parcial }`.
    A interface pede o texto e roda a mesma linha de novo, com a entrada acumulada.
- `js/app.js`: a interface. Guarda `history` (linhas) e `states` (memória depois de cada linha).
  As linhas de `#include` ficam no histórico como as outras (`h.include`), mas aparecem no cabeçalho.
  Desfazer só tira o último estado.
  `step` é a posição na linha do tempo (`null` = acompanha o fim, sem navegar). `viewed()` é o estado mostrado, e
  `current()` é sempre o do fim, onde as linhas novas rodam.
- `tests/index.html`: testes do interpretador, abertos no navegador. Em `run([...])`, uma linha
  pode ser `[código, entrada]` para dar entrada ao `scanf`.

## Decisões de comportamento

- O código começa dentro do `main`: `#include <stdio.h>`, `int main() {` e o `}` final são linhas
  fixas, que não podem ser apagadas. As linhas do usuário aparecem com 4 espaços de recuo.
- O usuário pode digitar `#include` de `math.h`, `string.h`, `stdlib.h` e `stdbool.h` a qualquer
  momento. A linha vai para o cabeçalho, abaixo das outras bibliotecas, e não conta como linha do
  `main`. Desfazer a tira de novo. Funções e constantes só existem depois do `#include` delas.
- `bool`, `true` e `false` só existem depois de `#include <stdbool.h>`. O `_Bool` é livre, como no C.
- Onde o C real teria comportamento indefinido, o interpretador dá um **erro explicado** em vez de
  imitar o comportamento: `%d` com `double` no printf, `%f` com `double*` no scanf, leitura de lixo,
  índice fora do array, `%s` maior que o array (estouro de buffer)...
- `bool` é estrito: só aceita `true`, `false`, 0 ou 1. Converter outro valor exige cast explícito.
- O buffer do stdin funciona como no C (sobra o `'\n'` depois de um `%d`, por exemplo), e a
  interface mostra o que sobrou nele.
- O painel "Entrada/Saída" fica embaixo da memória e só aparece quando há algo nele. A saída
  aparece em branco, e a entrada em amarelo.
- Os botões ◀ ▶ navegam pelas linhas do `main` sem apagar nada, e mudam a memória e a
  "Entrada/Saída". Os `#include` não contam como passo. Começar a digitar volta para o fim. Dá para
  navegar com o `scanf` esperando: o campo some no passado e volta, com o texto, no fim.
  Ao navegar até uma linha com `scanf` (inclusive a última), um campo permite ler outro valor: `rerun()` executa de novo a
  linha e as seguintes, com as entradas já digitadas. É tudo ou nada: se alguma linha falhar, nada
  muda e o erro diz qual foi. Navegar sem teclar Enter mantém os valores.
  A animação da variável nascendo só toca em linhas novas, nunca ao navegar.
- O botão "Separar" troca o painel único (padrão) por dois: "Entrada" à esquerda (40%) e "Saída" à
  direita (60%), juntos no mesmo espaço do único. Para isso, o único continua no lugar, invisível,
  e os dois ficam por cima dele.

## Como testar

O Firefox é snap: ele não lê `/tmp`, então copie os arquivos para dentro de `~/snap/firefox/common/`.
Use um perfil separado, porque o Firefox do usuário costuma estar aberto:

```
P=~/snap/firefox/common; rm -rf $P/evair-test; cp -r . $P/evair-test; mkdir -p $P/prof
firefox --headless --no-remote --profile $P/prof --screenshot $P/shot.png \
  --window-size 1000,2000 "file://$P/evair-test/tests/index.html"
```

O título e o topo da página dizem quantos testes passaram. Para conferir a interface, faça uma cópia
de `index.html` com um script que digita linhas (preenche `#input` e chama `requestSubmit()` em
`#entry`) e tire uma captura de tela.

## Commits

Só faça commit quando o usuário pedir, com a mensagem em pt-BR.
