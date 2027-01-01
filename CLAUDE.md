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
  - O estado é `{ vars, nextAddr, out, in, term, libs, rng, ctl, dead, lines, code }`: `out` é o que foi impresso, `in` é o
    buffer do stdin ainda não lido, `term` são os pedaços do terminal (`{ k: 'out' | 'in', s }`) em
    ordem, `libs` são as bibliotecas incluídas além da stdio.h, e `rng` é o estado do `rand()`.
  - `ctl` é a pilha de blocos, ifs e whiles abertos, que passa de uma linha para outra. O parser devolve uma
    lista plana de passos (`if`, `else`, `open`, `close`, instrução), e o `Exec.step` os junta com a
    pilha. `indentOf(state, line)` dá o recuo da linha.
  - `code` guarda os passos digitados enquanto há um `while` aberto. `Exec.run` anda por eles com um
    `pc`, e `Exec.loop` volta ao começo do corpo quando ele termina. `lines` conta as linhas
    executadas, e é o índice da próxima no `history`.
  - O resultado traz `trace`: uma visita por linha executada, com a memória de cada uma. Uma linha comum
    tem uma visita; a que fecha um `while` tem as de todas as voltas. `line` é a linha visitada, e
    `owner`, a que foi digitada.
  - `dead` são as variáveis de blocos terminados. Os endereços delas não são reaproveitados, para
    que um ponteiro que sobrou sempre dê erro explicado.
  - `v.id` identifica a variável na tela e em `created`/`changed`: é o nome, ou `x#2` se ela esconde
    outra `x` de um bloco de fora.
  - Cada função está ligada à sua biblioteca em `FUNC_LIB`, e cada constante (`M_PI`, `RAND_MAX`...)
    em `CONSTS`. O parser recusa funções de bibliotecas não incluídas.
  - O `rand()` segue o algoritmo da glibc, e o estado dele fica em `state.rng`: com isso, desfazer e
    repetir uma linha dá o mesmo número.
  - Quando o `scanf` precisa de entrada, devolve `{ ok: false, needInput: true, state: parcial }`.
    A interface pede o texto e roda a mesma linha de novo, com a entrada acumulada.
  - Funções do usuário: `funcs` (o código de cada uma), `pending` (a linha da main que chamou uma função
    ainda sendo escrita), `defs` (as funções sendo escritas, com uma pilha `ctl` só para conferir a sintaxe),
    `order` (a ordem no arquivo) e `stack` (as chamadas em andamento). Enquanto uma função é escrita, cada
    linha nova entra no `code` dela e a linha pendente roda de novo, desde `pending.base`, até onde a função
    já foi escrita (`Suspend`). Por isso as linhas desse grupo têm `group` no resultado, e só o `trace` da
    última vale na linha do tempo. A entrada do `scanf` de cada linha do grupo fica em `pending.inputs`, e a
    visita que a leu tem o `owner` da linha que a recebeu.
  - Numa chamada (`callUser`), as variáveis da função ganham `fn` e o id `soma.x` (`soma@2.x` no 2º nível da recursão), e `find` só enxerga as
    do quadro atual (`frameFrom`). O `return` lança `Return`, que `callUser` pega.
  - `calls` registra cada chamada, para o modo blocos: `{ id, fn, args, parent, at, ret, done, vars }`. `parent` é
    o id da chamada de dentro da qual ela foi feita (null na main), `at` é o `nextAddr` no início dela (para
    ordenar blocos e variáveis), e `vars` são as variáveis no fim. As variáveis de uma chamada têm `v.call`.
    Ao terminar, o registro muda uma vez só (`done`, `ret`, `vars` e `end`, o valor de `state.clock`, que conta
    as chamadas terminadas).
  - A memória de cada visita (`snapshot`) é só para a tela: nada roda a partir dela. Ela não copia as listas
    que só crescem (`calls`, `dead`, `term`): compartilha-as e guarda até onde iam (`callsLen`, `termLen`) e o
    `clock`. A tela lê `CMem.callsOf(st)` e `CMem.termOf(st)`, que dão as chamadas (uma que terminou depois
    aparece em execução) e o terminal daquela visita. Sem isso, uma recursão grande ocuparia centenas de MB.
- `js/app.js`: a interface. Guarda `history` (linhas) e `states` (memória depois de cada linha).
  As linhas de `#include` ficam no histórico como as outras (`h.include`), mas aparecem no cabeçalho.
  Desfazer só tira o último estado.
  `steps()` junta as visitas (`trace`) de todas as linhas: são os passos da linha do tempo.
  `step` é a posição nela (`null` = acompanha o fim, sem navegar). `viewed()` é o estado mostrado, e
  `current()` é sempre o do fim, onde as linhas novas rodam.
- `tests/index.html`: testes do interpretador, abertos no navegador. Em `run([...])`, uma linha
  pode ser `[código, entrada]` para dar entrada ao `scanf`.

## Decisões de comportamento

- O código começa dentro do `main`: `#include <stdio.h>`, `int main() {` e o `}` final são linhas
  fixas, que não podem ser apagadas. As linhas do usuário aparecem com 4 espaços de recuo.
- O usuário pode digitar `#include` de `math.h`, `string.h`, `stdlib.h` e `stdbool.h` a qualquer
  momento. A linha vai para o cabeçalho, abaixo das outras bibliotecas, e não conta como linha do
  `main`. Desfazer a tira de novo. Funções e constantes só existem depois do `#include` delas.
- `#define NOME valor` (a função `define`, a partir de `include`) só define constantes: números, caracteres, outras
  constantes e contas entre eles (`#define DOBRO (2 * MAX)`), calculados na hora e guardados em `state.defines`
  (`{ v, t, src }`). Macros com parâmetros dão erro. O nome não pode ser de uma variável que o programa já declarou,
  em qualquer função (`declaredNames`: vars, dead, nomes das linhas puladas, parâmetros e declarações das funções),
  nem de função, tipo, constante de biblioteca ou palavra reservada. Depois, nenhuma variável ou parâmetro pode ter
  o nome (`notDefine`), e atribuir a ela ou pegar o endereço dá erro (`find`). Como o `#include`, a linha pode ser
  digitada a qualquer momento (até enquanto uma função é escrita) e vai para o cabeçalho (`h.define`), depois dos
  `#include` e antes das structs e das funções; não conta como passo, e Desfazer a tira.
- `bool`, `true` e `false` só existem depois de `#include <stdbool.h>`. O `_Bool` é livre, como no C.
- Onde o C real teria comportamento indefinido, o interpretador dá um **erro explicado** em vez de
  imitar o comportamento: `%d` com `double` no printf, `%f` com `double*` no scanf, leitura de lixo,
  índice fora do array, `%s` maior que o array (estouro de buffer)...
- Linhas puladas por um `if` ficam no histórico, apagadas e com a nota "não executada", e contam como
  passo na navegação. Nelas, a sintaxe e os nomes das variáveis são conferidos, mas nada roda.
- A condição do `if`, do `while` e do `for` é estrita: só aceita um valor `bool` ou uma comparação, combinados com `&&`, `||`
  e `!`. `if (x = 5)`, `if (x)` com inteiro e `if (1)` dão erro, mesmo valendo em C. `and`, `or` e
  `not` também. `Exec.checkBool` confere pelo tipo, sem executar, inclusive nas linhas puladas.
- Comparações encadeadas (`1 < x < 10`) e o operador ternário (`? :`) são proibidos em qualquer
  expressão, dentro ou fora do `if`, mesmo valendo em C. Entre parênteses, uma comparação pode ser
  comparada: `(a > 0) == (b > 0)`.
- No `while`, as linhas do corpo rodam ao serem digitadas (a primeira volta), e as outras voltas rodam
  quando o corpo termina. Cada linha de cada volta é um passo do ◀ ▶. Um laço pode dar até 20
  voltas (`MAX_LAPS`), contadas de novo cada vez que o programa chega nele. Um array tem até `MAX_ARRAY` posições, que é
  igual a `MAX_LAPS`: assim, um laço sempre consegue percorrer o array todo. `MAX_VISITS` (5000 passos por
  linha digitada) só protege a página de laços aninhados ou recursões grandes demais. Um erro numa volta diz a linha e a volta, e a
  linha que fecha o laço não é aceita. `do`, `break` e `continue` ainda não existem.
- Matrizes: `int m[L][C]` (no máximo 2 dimensões, cada uma até `MAX_ARRAY`) é uma variável só (`declareMatrix`),
  com as `L * C` células em `values`, linha por linha, como na memória do C, e `v.cols = C`. `m[i][j]` é a célula
  `i * C + j` (`matrixCell`, que confere a linha e a coluna separadamente), e `m[i]` é um ponteiro para o começo da
  linha (`matrixRow`), como um array.
  Uma matriz de structs é um array de structs (`declareStruct`) com `cols` no registro, e os elementos se chamam
  `m[1][2]` (`structElements`); `matrixCell` devolve o elemento. Um campo matriz (`int notas[3][4];`) tem `cols` na
  definição e na variável do campo, e `len` é `L * C`; `a.notas[i][j]` passa por `memberMatrix`, que olha o tipo antes
  de executar. O valor inicial das três formas está em `initMatrix`. Na tela, uma matriz de structs é uma grade de
  elementos (`.struct-body.is-matrix`).
  O nome sozinho é um ponteiro para as linhas: o tipo ganha `row` (o número de colunas; `typeName` dá `int (*)[3]`,
  e `sameType` o compara), e serve para passar a matriz a um parâmetro `int m[][3]` (o número de colunas é
  obrigatório, pode usar `#define`, e é calculado no cabeçalho, de `rowExpr`). Dentro da função, `matrixBase` acha
  a matriz pelo endereço guardado no parâmetro, e `m[i][j]`/`m[i]` conferem os limites como na matriz. `*m` e
  contas com esse ponteiro dão erro explicado, e `pointee`/`pointerTo` tiram o `row`. Valor inicial com chaves por linha, tudo seguido
  (`{1, 2, 3, 4}`) ou um texto por linha numa matriz de char; `int m[][3] = {...}` tira as linhas dos valores.
  `cellName` dá `m[1][2]`, e os textos (`roomOf`) não passam do fim da linha. Na tela, a caixa é uma grade
  (`.is-matrix`), com os índices das colunas em cima e os das linhas à esquerda, e a seta de um ponteiro chega na
  própria célula.
- O `for` é um `while` (`k: 'while'`, `word: 'for'` na pilha) com início e passo. O início roda quando a linha
  do `for` é digitada; o passo roda no `Exec.loop`, na visita à linha do `for`, antes da condição. As
  variáveis do início têm escopo próprio (`from` e `names` no quadro, como num bloco) e somem quando o laço
  termina. A condição é obrigatória: `for (;;)` dá erro, porque ainda não há `break`.
- Quando um `while` ou `for` termina, a linha destacada (`at`, na visita) é a do `}` dele, ou a última do corpo sem
  chaves. Se o laço todo está numa linha, é a próxima: a caixa de digitação, se ela ainda não existe.
- A entrada do `scanf` vai para o buffer uma linha por vez, só quando ele precisa dela. Num laço, trocar
  a entrada de uma volta mantém as das outras.
- O `return` executado na main termina o programa, em qualquer lugar (num if ou num laço também): ele guarda
  `state.exit = { v, names }`, e daí em diante `isRunning` é falso, então as linhas seguintes são só conferidas,
  como as puladas, e ficam "não executada". As variáveis declaradas depois dele ficam em `exit.names`, para a
  conferência dos nomes. Um laço não dá mais voltas depois dele. A main devolve int: `return;` dá erro.
- Uma função só nasce de uma chamada: uma linha que chama uma função que não é de nenhuma biblioteca faz a
  caixa de digitação subir para logo acima de quem chamou (a main, ou a função sendo escrita), com o
  cabeçalho sugerido no placeholder. O cabeçalho precisa bater com a chamada (nome, número de argumentos,
  não ser void se o valor é usado, devolver bool se é condição). O tipo devolvido sugerido é o de quem recebe o
  valor (`No *l = f(v);`, `a = f();`, `return f();`, um cast; `wantType`), ou int; se for um ponteiro ou uma struct,
  o cabeçalho precisa devolver exatamente esse tipo. Digitar um cabeçalho solto dá erro.
- No painel do código, o cabeçalho de uma função já terminada tem uma setinha (`.fold`, `foldToggle`), à esquerda
  do número, que esconde as outras linhas dela (`folded`, pelo nome da função; `header` e `body` nos itens de
  `layout`) e põe `… }` depois do cabeçalho. A numeração não muda. Uma função sendo escrita (em `defs`) não tem
  a setinha, e sai de `folded` se voltar a ser escrita (desfazer o `}`). Se a linha destacada na navegação está
  escondida, o destaque vai para o cabeçalho. As funções escondidas vão para o arquivo salvo (`funcoesEscondidas`).
  As structs terminadas, com mais de uma linha, também têm a setinha na primeira linha: escondem as outras
  (`foldedStructs`, pelo nome da linha que fecha, como `struct Ponto` ou `T`) e mostram `… };` (o texto da linha que
  fecha). Uma struct desfeita sai de `foldedStructs`, e as escondidas vão para o arquivo (`structsEscondidas`).
- A função roda enquanto é escrita, com os valores da chamada; um `return` no meio dela termina a chamada,
  e as linhas seguintes ficam "não executada". Ao fechar a função com `}`, a linha pendente termina.
  Uma linha só pode chamar uma função nova. Desfazer tira uma linha por vez.
- Recursão (direta ou mútua) é permitida, até enquanto a função é escrita: a chamada recursiva roda o que já
  existe da função, e a execução para (`Suspend`) na chamada mais funda que chega ao fim do que foi escrito.
  Por isso o caso base precisa vir antes da chamada. `MAX_DEPTH` (10 chamadas em andamento) dá erro
  explicado para a recursão sem fim; esse erro traz `deepState`, a memória daquele momento, com as chamadas
  abertas, que a tela mostra (`deep`, nos dois modos) só enquanto o erro está na tela, com "..." no lugar do título
  da chamada mais funda, e sem o status dela: qualquer coisa que tire o
  erro (navegar, Esc, uma linha nova) volta à memória normal. Na recursão, o id das variáveis leva o nível: `fat.n`, `fat@2.n`...
  No modo pilha, os quadros são por chamada (`v.call`), e não por nome de função. O título de cada quadro,
  e também o de cada bloco no modo blocos, é a chamada com as caixas dos parâmetros entre os parênteses
  (`fat( [n] )`, `callHead`): os parâmetros são as primeiras variáveis da chamada, não são arrastados, têm o nome à
  esquerda da caixa (`n = [3]`), com a caixa na metade do tamanho, e não mostram a linha de baixo (tipo, endereço e tamanho).
  Um parâmetro ponteiro que aponta para um elemento de um array mostra, à direita da caixa, os elementos dali até
  o fim, como `[2,3]`, ou `[]` se aponta para logo depois do fim (`CMem.arrayFrom`). Ali pode começar outra
  variável, com o mesmo endereço: o que decide é `v.fromArray[idx]`, a origem do ponteiro guardado (o nome do
  array, `&v[i]` ou aritmética de ponteiros), que passa pelas atribuições e pelos parâmetros (`arr` no resultado
  do `eval`). Um ponteiro para uma variável simples, como em `troca(&a, &b)`, fica como era.
  No modo blocos, o retorno de uma chamada que terminou mostra a mesma lista depois do argumento:
  `soma(0x1000 [1,2,3], 3) = 6` (`arr` em cada argumento de `calls`).
  A caixa de qualquer ponteiro que veio de um array e aponta para logo depois do fim dele mostra `→ v[3]`, e a
  seta chega à direita da última célula do array (`data-past`), em vez de ir para a variável que começa ali.
  A seta de um ponteiro chega ao alvo por cima, por baixo ou pela esquerda (`sideArrow`), nunca pela direita. Pela
  esquerda, só quando esse lado é o mais perto, está livre (numa fileira de células, só o da primeira) e nenhuma
  outra caixa está no caminho; aí ela sai da direita da célula do ponteiro. De um ponteiro NULL (`is-null`) sai uma
  seta curta para a direita, até `//` (para cima, se houver outra célula à direita dele); na caixa de um parâmetro,
  não. A seta de um ponteiro de fora do heap para dentro dele é mais fina e tracejada (`to-heap`, ponta `head-sm`);
  a de um ponteiro do heap para o heap é como as outras.
  No modo pilha, depois do título vem o status: "em execução" no de cima, e "esperando fat"
  nos de baixo, a main inclusive.
- Na memória, com funções no programa, cada chamada em andamento tem um quadro, acima do da main, e as
  variáveis só são arrastadas dentro do quadro delas. Os endereços de um quadro que terminou não são
  reaproveitados, como os de um bloco.
- A memória tem dois modos, trocados pelo botão ao lado de "Reposicionar" (`#blocks`, com o desenho de uma pilha e o de um bloco; o do modo atual fica destacado; atalho Ctrl+B, de qualquer lugar da página): pilha (o padrão, os
  quadros acima) e blocos, como nos desenhos de aula. No modo blocos, cada chamada é um bloco com a chamada
  (`soma(2, 3)`), a execução e o retorno ("em execução", "esperando f", a chamada e o valor devolvido, como `fat(3) = 6`, ou "terminou"); a
  chamada feita de dentro de outra fica dentro do bloco dela, entre as variáveis, na ordem dos endereços. O
  bloco de uma chamada que terminou fica, apagado, com as variáveis do fim, sem setas nem destaques. Sem
  funções no programa, os dois modos são iguais. As posições arrastadas são separadas por modo e por chamada.
  A cada desenho, a rolagem desce sozinha até o fim do bloco em execução, ou o último item da main, ou, se houver
  heap, até o fim dele, para ele aparecer sempre (`followBlocks`); entre um desenho e outro, o usuário rola livremente.
  Uma chamada feita numa atribuição, numa declaração com valor ou num return (`Parser.tagCalls`) guarda em `calls[].expr`
  o texto da instrução e onde ela está nele (`from`, `to`; `run` junta as chamadas da mesma execução da instrução).
  O modo blocos (só ele) escreve a instrução com os blocos no lugar das chamadas (`exprLine`, `.call-expr`):
  `x = 2 + [bloco]`, e `[bloco] + fib(n - 2)` num return (a que ainda não aconteceu fica como texto), sempre sem o `;`.
  Numa declaração, sem o tipo (`int s = f(1);` vira `s = [bloco]`); num return, só a expressão, sem o `return`.
  As partes sem chamadas e sem efeito (`n`, `v[0]`, `2 * k`, `(k + 1)`, `*p`) aparecem pelo valor que tinham na
  primeira chamada da instrução: `n * fat(n - 1)` vira `3 * [bloco]` (`Exec.knownValues`, em `expr.values`). A
  maior parte possível vira um valor só (`v[0] + 2 * k + f()` vira `9 + [bloco]`); o lado esquerdo da atribuição, as
  constantes escritas e o que daria erro (lixo, índice fora) ficam como estão. Para isso, os nós das expressões têm
  `from` e `to` no texto (`Parser.span`), e `stmt`/`src` não são enumeráveis, para não criar ciclos na árvore. A chamada feita
  num argumento de outra, como g em `f(g(1))`, fica solta antes da linha. Os blocos crescem com a linha
  (`min-width: max-content`), e a memória rola para o lado.
  Um clique no título de um bloco (a chamada; a main não) o esconde: fica só o título (`is-collapsed`), e o que há
  dentro dele, blocos inclusive, não é desenhado. Outro clique o mostra. Os escondidos ficam em `hidden` (ids das
  chamadas, que são sempre os mesmos ao rodar de novo), e um id que passa do número de chamadas sai dele. Esconder
  ou mostrar não move a rolagem (`renderMemory(false)`).
  As variáveis entre dois blocos formam um trecho (`.call-seg`), e só são arrastadas dentro dele: a que
  nasceu depois de uma chamada nunca sobe acima do bloco dela, e a que nasceu antes nunca desce abaixo.
- Structs: uma linha que começa com `struct Nome {`, `typedef struct {` ou `typedef struct Nome {` (`STRUCT_OPEN`)
  abre a definição (`state.structDef`), de qualquer ponto do programa, até enquanto uma função é escrita. As
  linhas seguintes são os campos (`runStructLine`), até o `};` (ou `} Nome;` num typedef). Elas não executam nem
  são passos: têm `struct` no resultado e no histórico (`h.struct`), e a tela as mostra antes das funções, com a
  caixa de digitação junto enquanto a definição está aberta (`CMem.structOpen`). A definição pronta fica em
  `state.types` (pela chave `struct Nome`, e pelo nome do typedef), com os campos alinhados como no C
  (`offset`, `size`, `align`). O parser recebe `types` para reconhecer `Ponto p;` e `struct Ponto`.
  - O tipo é `{ base: 'struct', struct: chave, sname }`, e `sname`, o nome mostrado, é sempre o do typedef, se houver
    um, mesmo onde está escrito `struct No` (inclusive nos campos da própria struct, acertados no `closeStruct`). E `sizeOf`/`alignOf` precisam do estado (`this.size`).
  - Uma variável struct é um registro em `vars` (`struct: true`, `values: []`, `count`), seguido dos campos, que
    são variáveis comuns com `parent` (o id do registro), `label` (o nome do campo) e o nome do caminho (`p.x`,
    `v[1].nome`), que nunca se confunde com o de uma variável. Um array de structs tem um registro por elemento.
    Assim, endereços, ponteiros, `scanf`, `strcpy` e as setas funcionam nos campos sem nada especial.
    `cellAt` pula os registros; `recordAt` acha uma struct pelo endereço e pelo tipo (para `->` e `*q`).
  - Um valor struct (`valueOf`) é a lista das células dela, em ordem (`leavesOf`): é o que `=`, os parâmetros e o
    `return` copiam (`writeStruct`). Contas, comparações, casts e `printf` com structs dão erro explicado.
  - Na tela, as listas de variáveis pulam os campos (`!v.parent`), e `varBox` desenha a struct com os campos
    dentro (`structBox`, `is-field`). Arrastar um campo arrasta a struct. A seta de um ponteiro para struct vai
    até a moldura (`data-stype`).
- Heap: `malloc(bytes)`, `calloc(n, tam)` e `realloc(p, bytes)` (só com a stdlib.h) devolvem `{ t: void*, alloc }`,
  um pedido ainda sem bloco. O bloco nasce quando o endereço é guardado num ponteiro (`coerce`, ou um cast), em
  `Exec.allocate`: o tipo do ponteiro diz o que há nele (`n` elementos, um array se `n > 1`; uma struct). Em
  qualquer outro lugar (conta, printf, linha solta), o pedido dá erro explicado. O bloco é declarado como uma
  variável comum, com `heap: true` (nos campos também), sem `fn` nem `call`, com o endereço por nome (`0x8000`), a
  partir de `state.heapAddr` (`HEAP_START`, longe da pilha). `dropFrom` o mantém em vars quando um bloco ou uma
  função termina. O `free` marca o bloco e os campos com `freed: true` e põe o bloco em `dead` (`freed: true`): ele
  continua em vars para a tela, mas `cellAt`, `recordAt` e `arrayFrom` o pulam, e o acesso dá o erro do ponteiro
  pendurado. O `realloc` (em `allocate`, com `alloc.old`, o bloco antigo, achado por `heapBlock` com os mesmos erros
  do `free`) para um tamanho menor só diminui o bloco, no mesmo endereço (`shrink`), e o fim vai para `dead`
  (`freed: true`), então um ponteiro para lá fica pendurado. Os elementos de um array de structs que sobram se
  soltam (id com `~`, `parent` que não existe, `freed`), mas não saem de `vars`: tirá-los mudaria as posições que
  `frameFrom` e os `from` dos blocos guardam. Para um tamanho maior ou igual, fica no lugar (`grow`, o resto é lixo)
  com 70% de chance, e com 30% vai para um bloco novo (os dois primeiros sorteios sempre ficam no lugar, e o terceiro
  sempre muda, para a aula mostrar os dois casos logo): copia o que cabe, célula por célula, e libera o antigo
  (`release`). O sorteio é fixo pelo número do realloc (`reallocMoves(state.reallocs)`), e não usa o `rand()`, para
  não mudar os números do programa e para desfazer e abrir um arquivo darem o mesmo resultado. Só há sorteio se o
  bloco é o último do heap (logo depois dele está `heapAddr`) e não é uma struct sozinha que vira array; senão, ele
  muda sempre. Em todos os casos, o retorno precisa ir para um ponteiro, como no `malloc`. O tipo do ponteiro precisa ser o do bloco antigo, e `realloc(NULL, n)` é um `malloc(n)`.
  Na tela, a caixa de um ponteiro para o heap diz `→ heap` (ou `→ heap[2]`, `→ liberado`).
  - Na memória, `heapBand` desenha a faixa do heap acima dos quadros (no modo blocos, abaixo do bloco da main), só
    quando há algum bloco, com os blocos lado a lado, por endereço, sem título. Um bloco não tem nome (o endereço)
    nem linha de baixo: o tipo, o endereço e o tamanho ficam na dica (`title`). Uma struct no heap tem o estilo da
    struct de um parâmetro (`is-compact`): só os nomes dos campos e as caixas, menores. Depois de um arraste no
    heap, um bloco novo não vai para baixo dos arrastados, como nos quadros: nasce à direita do mais à direita, na
    altura dele, se couber (`placeRight`), e fica fixo ali. As listas de variáveis dos quadros pulam
    `v.heap`. Um bloco liberado fica apagado (`is-freed`), e as setas até ele, tracejadas (`dangling`). Um bloco
    que nenhum ponteiro alcança (`reachable`: das variáveis aos blocos, e dos ponteiros dos blocos a outros) vazou
    (`is-leak`, em vermelho).
- Na linha do tempo, ◀ ▶ entram na função (nota "chamada pela main" no cabeçalho) e voltam para quem
  chamou (nota "retorna 5 para a main" no return).
- `bool` é estrito: só aceita `true`, `false`, 0 ou 1. Converter outro valor exige cast explícito.
- O buffer do stdin funciona como no C (sobra o `'\n'` depois de um `%d`, por exemplo), e a
  interface mostra o que sobrou nele.
- O painel "Entrada/Saída" fica embaixo da memória e só aparece quando há algo nele. A saída
  aparece em branco, e a entrada em amarelo.
- Os botões ◀ ▶ (atalhos Ctrl+← e Ctrl+→, que valem até dentro dos campos de texto e repetem com a
  tecla segurada) navegam pelas linhas do `main` sem apagar nada, e mudam a memória e a
  "Entrada/Saída". Os `#include` não contam como passo. Começar a digitar volta para o fim. Dá para
  navegar com o `scanf` esperando: o campo some no passado e volta, com o texto, no fim.
  Ao navegar até uma linha com `scanf` (inclusive a última), um campo permite ler outro valor: `rerun()` executa de novo a
  linha e as seguintes, com as entradas já digitadas. Se uma linha
  seguinte precisar de entrada (um `scanf` que antes era pulado), o campo pede a entrada dela também.
  É tudo ou nada: se alguma linha falhar, nada
  muda e o erro diz qual foi. Navegar sem teclar Enter mantém os valores.
  Ao navegar até uma linha executada que atribui uma constante (`int a = 10;`, `a = 20;`, elementos de
  `{1, 2}` e textos), a constante vira um campo no próprio código, e trocá-la muda o código da linha e
  usa o mesmo `rerun()`. Não vale para variáveis, expressões, `+=` nem `NULL`, e o valor novo também
  precisa ser uma constante (`CMem.isConstant`). `runLine` diz onde elas estão em `consts`.
  A animação da variável nascendo só toca em linhas novas, nunca ao navegar.
- Ao lado de "Reposicionar", o select `#zoom` (25% a 200%, padrão 100%) aplica `zoom` do CSS em `#mem-inner`, nos dois
  modos. Ctrl + roda do mouse sobre `#memory` muda um nível (`ZOOMS`), com o ponto sob o mouse parado; o movimento é
  somado (`wheelSum`), para a pinça do touchpad não pular níveis. Fora da memória, é o zoom da página. O zoom (`zoom` no app.js) não vai para o arquivo, e volta a 100% ao abrir a página ou um arquivo (`setZoom(1)`).
  Dentro do zoom, as medidas são outras: `getBoundingClientRect` dá o tamanho na tela, então as setas usam `rect()`, que
  divide pelo zoom, e o arraste divide o movimento do mouse. As pontas das setas têm `markerUnits="userSpaceOnUse"`,
  porque, pela largura da linha, o Firefox aplicaria o zoom duas vezes nelas.
- O botão "Separar" (atalho Ctrl+I, só com o painel na tela) troca o painel único (padrão) por dois: "Entrada" à esquerda (40%) e "Saída" à
  direita (60%), juntos no mesmo espaço do único. Para isso, o único continua no lugar, invisível,
  e os dois ficam por cima dele.
- Com o campo de digitação vazio, → aceita a sugestão do placeholder (o cabeçalho sugerido de uma
  função, `int evair = 42;`...); das que começam por `}`, como "} fecha o bloco", entra só o `}`.
- Salvar (`#save`, Ctrl+S) pede o nome do arquivo: com a janela de salvar do sistema (`showSaveFilePicker`, no
  Chrome e no Edge), ou com um `prompt` nos outros, e aí o arquivo vai para os downloads. A sugestão é o nome do
  último arquivo salvo ou aberto (`fileName`, "programa" no começo). Salva um arquivo `.evair`, um JSON (`formato: 'evair'`, `versao`) com o que o usuário
  fez, e não a memória: as linhas (`codigo`, e em `entrada` o que o scanf dela leu, o `h.given`), o scanf esperando
  (`esperando`), o texto da caixa (`digitando`), o passo (`passo`, null no fim), o modo, o `separado`, as posições
  arrastadas os blocos escondidos (`escondidos`, desde a versão 2) e as funções escondidas no código (`funcoesEscondidas`,
  desde a versão 3) e as structs escondidas (`structsEscondidas`, desde a versão 4). Abrir (`#open`, Ctrl+O) roda as linhas de novo (`replay`, que não altera nada até dar certo) e a
  memória volta igual, porque o interpretador é determinístico, até o `rand()`. Se uma linha falhar, nada muda
  e o erro diz qual foi. Ao mudar o formato do arquivo, aumente `FILE_VERSION` e continue abrindo os antigos.
- A divisa entre o código e a memória (`#divider`) é arrastada com o mouse: ela muda `--code-w` na `.split`,
  com pelo menos 280px para cada painel, e a largura fica em `localStorage` (`evair-split`). Duplo clique volta
  à divisão padrão. Em tela estreita, com os painéis um sobre o outro, ela some.
- Há dois temas: o escuro (padrão) e o claro, escolhido no topo e guardado em
  `localStorage` (`evair-theme`). O botão mostra o tema para o qual muda: sol no escuro, lua no claro.
  Nos dois temas, o fundo do painel do código (`--panel`) é um pouco diferente do da memória (`--bg`):
  no claro, o código é branco, e a memória, cinza. Toda cor é uma variável no começo do `style.css`, definida nos dois
  temas: não use cores fixas no resto do arquivo. No claro, a saída é escura e a entrada, âmbar.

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
