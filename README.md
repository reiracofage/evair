# evair

Página web para visualizar a memória de um programa em C enquanto ele é digitado.

**Use agora: https://reiracofage.github.io/evair/**

À esquerda você escreve C, uma linha por vez. À direita aparecem as caixas da memória:
o nome da variável, o valor, o tipo, o endereço e o tamanho. Ponteiros ganham uma seta
até a variável para onde apontam.

## Como usar

Abra https://reiracofage.github.io/evair/ ou, com uma cópia do projeto, o `index.html` no navegador. Não há dependências nem etapa de build.

- **Enter** executa a linha
- **↑ / ↓** navegam pelas linhas já digitadas
- **◀ / ▶**, no topo do painel de código, voltam e avançam uma linha na execução, sem apagar nada. Os atalhos são **Ctrl+←** e **Ctrl+→**, de qualquer lugar da página; segurando a tecla, a navegação continua. A linha destacada é a última executada na memória mostrada, e as seguintes ficam apagadas. Ao digitar uma linha nova, a página volta para o fim do programa e continua dali
- **Ler outro valor**: ao navegar até uma linha com `scanf` (inclusive a última), o que você digitou vira um campo editável. Troque o valor e tecle Enter: a linha e todas as seguintes rodam de novo. Se o valor novo levar a um `scanf` que antes era pulado por um `if`, a página pede a entrada dele também. Se você só continuar navegando, valem os valores de antes
- **Trocar uma constante**: ao navegar até uma linha como `int a = 10;` ou `a = 20;`, a constante vira um campo editável no próprio código. Troque e tecle Enter: o código muda, e a linha e todas as seguintes rodam de novo (Esc volta ao valor de antes). Só vale para constantes: em `int a = b;`, `int a = 2 + 2;` ou `a += 5;` não há campo
- O **sol**, no canto direito do topo, muda para o tema claro, e a **lua**, para o escuro (o padrão). O navegador lembra a escolha
- **Desfazer** (ou Ctrl+Z com a entrada vazia) apaga a última linha
- **Salvar** (o disquete, ou Ctrl+S), no topo, pergunta o nome e salva um arquivo `.evair` com tudo o que está na tela: o código, o que foi digitado em cada `scanf`, o passo da linha do tempo, o modo da memória, as caixas arrastadas, os blocos escondidos e as funções e structs escondidas no código. **Abrir** (a pasta, ou Ctrl+O) carrega um arquivo salvo e deixa a tela como estava
- **Arraste a divisa** entre o código e a memória para dar mais espaço a um deles; duplo clique volta ao padrão
- com a entrada vazia, **→** preenche a entrada com a sugestão apagada que aparece nela, como o cabeçalho de uma função nova (de "} fecha o bloco", só o `}`)
- **Arraste** as caixas da memória com o mouse para reorganizar o desenho; as setas dos ponteiros acompanham. **Reposicionar** volta ao arranjo automático
- O **zoom** da memória, ao lado de Reposicionar, vai de 25% a 200%, nos dois modos. Com o mouse sobre a memória, Ctrl + roda do mouse também muda o zoom, um nível por vez, mantendo parado o ponto sob o mouse. Ele não vai para o arquivo salvo: a página e os arquivos abertos começam sempre em 100%

## O que já funciona

- `char`, `short`, `int`, `long`, `float`, `double`, com `signed`/`unsigned`
- `bool` (depois de `#include <stdbool.h>`; `_Bool` funciona sempre), que só aceita `true`, `false`, 0 ou 1. Diferente do C, qualquer outro valor dá erro; a conversão só acontece com cast explícito, como `(bool)42`
- ponteiros (inclusive `int **pp`), `&`, `*`, `NULL` e aritmética de ponteiros
- arrays de uma dimensão (`int v[3] = {1, 2, 3};`, `char nome[] = "Ana";`)
- matrizes, de duas dimensões (`int m[3][4];`, `int m[2][3] = {{1, 2, 3}, {4, 5, 6}};`, `char nomes[5][20] = {"Ana", "Bia"};`), com até 20 linhas e 20 colunas. Na memória, elas aparecem como uma grade, com os índices das colunas em cima e os das linhas à esquerda
  - `m[i][j]` é um elemento, e `m[i]`, o endereço da linha `i` (como em `scanf("%s", nomes[i])` e `strcpy(nomes[i], "Ana")`)
  - erros explicados: linha ou coluna fora dos limites (cada uma conferida separadamente), texto maior que a linha, três ou mais dimensões
  - matrizes de structs (`Ponto m[2][3];`, com `m[i][j].x`), e matrizes como campo de struct (`int notas[3][4];`, com `a.notas[i][j]`)
  - passadas para funções, com o número de colunas no parâmetro: `int soma(int m[][3], int linhas)`, chamada como `soma(m, 2)`. Dentro da função, `m[i][j]` e `m[i]` funcionam do mesmo jeito, com os mesmos limites, e o número de colunas precisa bater com o da matriz
- atribuições compostas, `++`/`--`, operadores aritméticos, lógicos e bit a bit, casts e `sizeof`
- `if`, `else if` e `else`, com ou sem chaves, em uma ou várias linhas, e aninhados
  - a condição precisa ser um booleano, mais estrito que o C: um valor `bool` ou uma comparação (`==`, `!=`, `<`, `<=`, `>`, `>=`), combinados com `&&`, `||` e `!`. `if (x = 5)` e `if (x)` com `x` inteiro dão erro explicado
  - comparações encadeadas, como `1 < x < 10`, dão erro em qualquer expressão, com a sugestão `1 < x && x < 10`. Com parênteses, como `(a > 0) == (b > 0)`, valem
  - o operador ternário (`? :`) não é permitido: use `if` e `else`
  - ao lado de cada `if` aparece se a condição deu **verdadeiro** ou **falso**; as linhas puladas ficam apagadas, com a nota "não executada"
  - variáveis declaradas dentro de `{ }` somem da memória no `}`, e podem repetir o nome de uma variável de fora. Usar um ponteiro que apontava para uma delas dá erro explicado
- `while`, com ou sem chaves, e aninhado. As linhas do corpo rodam enquanto você as digita: é a primeira volta. Ao fechar o bloco com `}`, as outras voltas rodam de uma vez
  - **◀ / ▶** passam por cada linha de cada volta, e a nota ao lado do `while` diz a volta em que se está ou quantas ele deu. Quando o laço termina, o destaque vai para o `}` dele ou, se ele tem uma linha só, para a próxima linha
  - um `scanf` dentro do laço pede entrada em cada volta, mostrando a memória daquele momento
  - a condição segue as mesmas regras do `if`. Cada laço pode dar até 20 voltas: passar disso dá erro explicado. Num laço dentro de outro, a conta recomeça cada vez que o programa chega nele
- `for`, que funciona igual ao `while`: `for (int i = 0; i < n; i++)`. O início roda uma vez, e o passo (`i++`), no fim de cada volta, na linha do `for`
  - uma variável declarada no início do `for` só existe dentro dele, e some da memória quando o laço termina
  - o início e o passo podem ficar vazios (`for (; i < n;)`), mas a condição não: sem ela, o laço nunca terminaria
- funções. Uma função nasce de uma chamada: escreva, na `main`, uma linha que chama uma função que ainda não existe, como `int c = soma(a, 3);`. A caixa de digitação sobe para cima da `main`, com uma sugestão de cabeçalho (`int soma(int a, int b) {`), e você escreve a função ali. Ao fechá-la com `}`, a digitação volta para a `main`
  - a função roda enquanto você a escreve, com os valores da chamada: os parâmetros já aparecem na memória, e cada linha do corpo roda ao ser digitada
  - uma função pode chamar outra que ainda não existe: a nova é escrita logo acima dela, e depois a digitação volta para a de antes
  - a setinha ao lado do número do cabeçalho de uma função já terminada esconde o código dela, deixando só o cabeçalho (`int soma(int a, int b) { … }`); outro clique o mostra de novo. A numeração das linhas não muda. A função que está sendo escrita não pode ser escondida
  - **◀ / ▶** entram na função e voltam para quem a chamou. A nota ao lado do cabeçalho diz quem chamou, e a do `return`, o valor devolvido
  - na memória, cada função em execução tem o seu quadro, acima do da `main`, como na pilha de chamadas. Quando ela termina, o quadro some. Uma função só enxerga as próprias variáveis: usar uma variável da `main` dá erro explicado
  - parâmetros de tipos simples, ponteiros (`void troca(int *p, int *q)`) e arrays (`int soma(int *v, int n)`, ou `int v[]`); funções `void` ou que devolvem um valor
  - um `return` no meio da função, como em `if (a > b) return a;`, termina a chamada: as linhas seguintes da função ficam como "não executada"
  - o botão ao lado de Reposicionar, com o desenho de uma pilha e o de um bloco de montar (o do modo atual fica destacado), ou Ctrl+B, troca a memória do modo pilha (o padrão) para o modo blocos, como nos desenhos de aula: cada chamada é um bloco com três partes, a chamada (`soma(2, 3)`), a execução (as variáveis dela) e o retorno (o valor devolvido). A chamada feita de dentro de uma função aparece dentro do bloco dela, e, quando termina, o bloco não some: fica apagado, com as variáveis como estavam no fim. Uma chamada feita numa atribuição ou num return aparece dentro da instrução, escrita como no código, com o bloco no lugar da chamada: `x = 2 + [bloco]`, ou só `n * [bloco]` num return. Um clique na chamada, no alto de um bloco, esconde o bloco, com tudo o que há dentro dele, e deixa só a chamada; outro clique o mostra de novo. Numa declaração, o tipo não aparece: `int s = f(1);` vira `s = [bloco]`. As variáveis e contas sem chamadas aparecem pelo valor: com `n` valendo 3, `return n * fat(n - 1);` vira `3 * [bloco]`
  - recursão: uma função pode chamar a si mesma (como `fat(n - 1)` dentro de `fat`), ou chamar outra que a chama de volta. A chamada recursiva roda o que já foi escrito da função, por isso o caso base precisa vir antes dela: sem ele, a recursão não para e dá erro ao passar de 10 chamadas em andamento. Cada chamada tem o seu quadro, ou o seu bloco, com as próprias variáveis
  - só se cria uma função chamando-a: digitar um cabeçalho solto dá erro. Uma linha pode chamar só uma função nova por vez
- structs. Digite, em qualquer ponto do programa, uma linha como `struct Ponto {`, `typedef struct {` ou `typedef struct Ponto {`: ela vai para o começo do programa, antes das funções, e a caixa de digitação vai junto. Escreva os campos (`int x;`, `char nome[20];`, `int x, y;`) e termine com `};` (ou `} Ponto;`, num typedef). A digitação volta para onde estava, e o tipo novo já pode ser usado. Como numa função, a setinha ao lado do número da primeira linha esconde os campos de uma struct terminada (`struct Ponto { … };`), e outro clique os mostra
  - variáveis (`struct Ponto p;` ou `Ponto p;`), com valor inicial (`Ponto p = {1, 2};`, e o que faltar começa com zero), arrays de structs (`Ponto v[3] = {{1, 2}, {3, 4}};`) e structs dentro de structs
  - os campos com `.` (`p.x = 5;`, `scanf("%d", &p.x);`, `strcpy(p.nome, "Ana");`) e, por um ponteiro, com `->` (`q->x`, ou `(*q).x`)
  - copiar uma struct inteira com `=`, passá-la para uma função (uma cópia) ou devolvê-la, e passar um ponteiro para ela (`void move(Ponto *p)`), para a função mudar a original
  - na memória, a struct é uma moldura com os campos dentro, cada um com o seu endereço. Os campos ficam alinhados como no C: em `struct { char c; int x; }`, o `x` começa 4 bytes depois do `c`, e `sizeof` dá 8. Um ponteiro para uma struct tem a seta até a moldura dela
  - erros explicados: campo que não existe, `.` num ponteiro (use `->`), comparar structs com `==`, imprimir uma struct inteira no `printf`...
- memória dinâmica, com `malloc`, `calloc`, `realloc` e `free` (depois de `#include <stdlib.h>`). O bloco ganha o tipo do ponteiro que recebe o endereço: `int *v = malloc(5 * sizeof(int));` é um array de 5 `int`, e `No *n = malloc(sizeof(No));` é uma struct
  - na memória, os blocos ficam numa faixa "heap", acima dos quadros (no modo blocos, abaixo do bloco da main), que aparece no primeiro `malloc`. Eles ficam lado a lado, da esquerda para a direita, como os nós de uma lista ligada, sem nome: só as caixas, e as setas dos ponteiros que chegam a eles. Os endereços começam em `0x8000`, longe da pilha
  - o `realloc` para um tamanho maior ou igual pode continuar no mesmo lugar (70% das vezes, se houver espaço logo depois do bloco) ou criar um bloco novo, à direita, com o que havia no antigo (30%, ou sempre, sem espaço). As posições novas são lixo, como no C. O bloco antigo é liberado e fica apagado: um ponteiro que ainda aponta para ele fica pendurado. O sorteio é sempre o mesmo para o mesmo programa: os dois primeiros ficam no lugar, o terceiro muda, e dali em diante é sorteado. Para um tamanho menor, o bloco só diminui, no mesmo lugar, e um ponteiro para o fim que sumiu fica pendurado. Nos dois casos, o endereço devolvido precisa ir para um ponteiro. `realloc(NULL, n)` é um `malloc(n)`
  - um bloco não pertence a nenhuma função: o que uma função cria com `malloc` continua lá depois que ela termina, até o `free`
  - depois do `free`, o bloco fica apagado, e um ponteiro que ainda aponta para ele tem a seta vermelha tracejada: usá-lo dá erro explicado (ponteiro pendurado). Um bloco que nenhum ponteiro alcança mais fica em vermelho: ele vazou
  - erros explicados: `free` duas vezes no mesmo bloco, `free` ou `realloc` de uma variável comum, do meio de um bloco ou de um bloco já liberado, `realloc` que muda o tipo do bloco, tamanho que não dá um número inteiro de elementos, endereço do `malloc` que se perde...
- estouro de inteiros (`char c = 200;` vira -56)
- saída com `printf`, `puts` e `putchar`, no painel "Entrada/Saída" abaixo da memória, que só aparece depois que algo é impresso ou lido. A saída aparece na cor do texto, e um cursor mostra onde entra o próximo texto
  - `printf` aceita `%d %i %u %o %x %X %c %s %f %e %g %p %%`, com largura, precisão, flags (`-+ 0#`), `*` e os modificadores `hh h l ll z`
  - formato e argumentos de tipos diferentes dão erro explicado (por exemplo `%d` com um `double`), em vez do comportamento indefinido do C
- entrada com `scanf`. Quando a linha precisa de entrada, o painel "Entrada/Saída" mostra um campo para digitar, como num terminal (Enter envia, Esc cancela). O que foi digitado aparece em amarelo (âmbar, no tema claro)
  - aceita `%d %i %u %o %x %c %s %f %e %g`, com largura, `*` e os modificadores `hh h l ll z`, e texto fixo no formato, como `"%d/%d"`
  - o buffer de entrada funciona como no C: o que o `scanf` não leu fica para o próximo, e o painel mostra o que sobrou (por exemplo o `'\n'` que um `%c` seguinte leria)
  - erros explicados: faltou o `&`, tipo errado (`%f` com `double*` sugere `%lf`) e `%s` maior que o array (estouro de buffer)
- o botão **Separar** (ou Ctrl+I), no canto do painel "Entrada/Saída", mostra a entrada (40%) e a saída (60%) em painéis lado a lado, no mesmo espaço. Dá para alternar a qualquer momento, até com o `scanf` esperando
- erros explicados: variável não declarada, leitura de lixo, índice fora do array, ponteiro NULL...

O código já começa dentro do `main`: `#include <stdio.h>`, `int main() {` e o `}` final são linhas fixas.
O `return` da `main`, como `return 0;`, termina o programa, até mesmo dentro de um `if` ou de um laço. As linhas digitadas depois dele são conferidas, mas ficam como "não executada".

## Bibliotecas

Digite `#include <math.h>` (ou `string.h`, `stdlib.h`, `stdbool.h`) a qualquer momento. A linha vai
para o cabeçalho do programa, abaixo da `stdio.h`, e libera as funções e constantes da biblioteca.
Usar uma delas sem o `#include` dá um erro dizendo qual biblioteca incluir.

- **math.h**: `sqrt cbrt pow exp exp2 log log2 log10 sin cos tan asin acos atan atan2 sinh cosh tanh fabs floor ceil round trunc fmod hypot fmin fmax`, e as constantes `M_PI M_PI_2 M_PI_4 M_1_PI M_2_PI M_E M_LN2 M_LN10 M_LOG2E M_LOG10E M_SQRT2 M_SQRT1_2 INFINITY NAN HUGE_VAL`
- **string.h**: `strlen strcpy strncpy strcat strncat strcmp strncmp strchr strrchr strstr memset memcpy`. Escrever além do fim do array dá erro explicado (estouro de buffer)
- **stdlib.h**: `abs labs atoi atol atof rand srand`, e as constantes `RAND_MAX EXIT_SUCCESS EXIT_FAILURE`. O `rand` dá os mesmos números que a glibc do Linux (`srand(1); rand()` dá 1804289383)
- **stdbool.h**: o tipo `bool` e os valores `true` e `false`

## Constantes

Digite `#define MAX 100` a qualquer momento, até no meio de uma função. A linha vai para o cabeçalho, depois dos
`#include`, e `MAX` passa a valer 100 em todo o programa, como em `int v[MAX];`. O valor pode ser um número, um
caractere, outra constante ou uma conta com eles, como `#define DOBRO (2 * MAX)`. O `#define` só define constantes:
macros com parâmetros, como `#define neg(x) (-x)`, dão erro. O nome não pode ser o de uma variável que já existe, em
qualquer função, e depois do `#define` nenhuma variável nova pode usá-lo. Atribuir à constante ou pegar o endereço
dela também dá erro. Desfazer tira a linha.

## Estrutura

- `index.html`, `css/style.css`: a página
- `js/interpreter.js`: o interpretador do subconjunto de C (sem nenhuma dependência do DOM)
- `js/app.js`: a interface
- `tests/index.html`: testes do interpretador; abra no navegador
