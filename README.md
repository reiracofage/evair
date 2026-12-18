# movibes

Página web para visualizar a memória de um programa em C enquanto ele é digitado.

À esquerda você escreve C, uma linha por vez. À direita aparecem as caixas da memória:
o nome da variável, o valor, o tipo, o endereço e o tamanho. Ponteiros ganham uma seta
até a variável para onde apontam.

## Como usar

Abra `index.html` no navegador. Não há dependências nem etapa de build.

- **Enter** executa a linha
- **↑ / ↓** navegam pelas linhas já digitadas
- **Desfazer** (ou Ctrl+Z com a entrada vazia) volta uma linha
- **Arraste** as caixas da memória com o mouse para reorganizar o desenho; as setas dos ponteiros acompanham. **Reposicionar** volta ao arranjo automático

## O que já funciona

- `char`, `short`, `int`, `long`, `float`, `double`, com `signed`/`unsigned`
- `bool` (ou `_Bool`), que só aceita `true`, `false`, 0 ou 1. Diferente do C, qualquer outro valor dá erro; a conversão só acontece com cast explícito, como `(bool)42`
- ponteiros (inclusive `int **pp`), `&`, `*`, `NULL` e aritmética de ponteiros
- arrays de uma dimensão (`int v[3] = {1, 2, 3};`, `char nome[] = "Ana";`)
- atribuições compostas, `++`/`--`, operadores aritméticos, lógicos e bit a bit, casts e `sizeof`
- estouro de inteiros (`char c = 200;` vira -56)
- saída com `printf`, `puts` e `putchar`, no painel "Entrada/Saída" abaixo da memória, que só aparece depois que algo é impresso ou lido. A saída aparece em branco, e um cursor mostra onde entra o próximo texto
  - `printf` aceita `%d %i %u %o %x %X %c %s %f %e %g %p %%`, com largura, precisão, flags (`-+ 0#`), `*` e os modificadores `hh h l ll z`
  - formato e argumentos de tipos diferentes dão erro explicado (por exemplo `%d` com um `double`), em vez do comportamento indefinido do C
- entrada com `scanf`. Quando a linha precisa de entrada, o painel "Entrada/Saída" mostra um campo para digitar, como num terminal (Enter envia, Esc cancela). O que foi digitado aparece em amarelo
  - aceita `%d %i %u %o %x %c %s %f %e %g`, com largura, `*` e os modificadores `hh h l ll z`, e texto fixo no formato, como `"%d/%d"`
  - o buffer de entrada funciona como no C: o que o `scanf` não leu fica para o próximo, e o painel mostra o que sobrou (por exemplo o `'\n'` que um `%c` seguinte leria)
  - erros explicados: faltou o `&`, tipo errado (`%f` com `double*` sugere `%lf`) e `%s` maior que o array (estouro de buffer)
- erros explicados: variável não declarada, leitura de lixo, índice fora do array, ponteiro NULL...

O código já começa dentro do `main`: `#include <stdio.h>`, `int main() {` e o `}` final são linhas fixas.
Linhas como `return 0;` são aceitas, mas não mudam a memória.

## Estrutura

- `index.html`, `css/style.css`: a página
- `js/interpreter.js`: o interpretador do subconjunto de C (sem nenhuma dependência do DOM)
- `js/app.js`: a interface
- `tests/index.html`: testes do interpretador; abra no navegador
