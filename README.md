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
- erros explicados: variável não declarada, leitura de lixo, índice fora do array, ponteiro NULL...

Linhas como `#include`, `int main() {`, `}` e `return 0;` são aceitas, mas não mudam a memória.

## Estrutura

- `index.html`, `css/style.css`: a página
- `js/interpreter.js`: o interpretador do subconjunto de C (sem nenhuma dependência do DOM)
- `js/app.js`: a interface
- `tests/index.html`: testes do interpretador; abra no navegador
