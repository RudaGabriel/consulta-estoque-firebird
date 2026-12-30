<p align="center">
  <img src="docs/branding/banner.png" alt="Consulta de Estoque: estoque do ERP lido direto do banco, combinações que fecham o valor e leitura de listas escritas à mão por foto" width="100%">
</p>

<h1 align="center">
  <img src="docs/branding/icon.svg" alt="" width="40" height="40" align="top">
  Consulta de Estoque
</h1>

<p align="center">
  Estoque do ERP lido direto do banco e atualizado com um clique, combinações de produtos que fecham um valor em reais, Modo Automático para listas inteiras e leitura de códigos escritos à mão por foto.
</p>

<p align="center">
  <img alt="sistema: v5.83.0" src="https://img.shields.io/badge/sistema-v5.83.0-2563EB?style=flat">
  <img alt="Node.js: 18+" src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat&logo=nodedotjs&logoColor=white">
  <img alt="plataforma: Windows (inicializador) e qualquer navegador" src="https://img.shields.io/badge/plataforma-Windows%20%28inicializador%29%20%C2%B7%20qualquer%20navegador-0078D4?style=flat&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAyNCAyNCcgZmlsbD0nd2hpdGUnPjxyZWN0IHg9JzMnIHk9JzMnIHdpZHRoPSc4JyBoZWlnaHQ9JzgnLz48cmVjdCB4PScxMycgeT0nMycgd2lkdGg9JzgnIGhlaWdodD0nOCcvPjxyZWN0IHg9JzMnIHk9JzEzJyB3aWR0aD0nOCcgaGVpZ2h0PSc4Jy8%2BPHJlY3QgeD0nMTMnIHk9JzEzJyB3aWR0aD0nOCcgaGVpZ2h0PSc4Jy8%2BPC9zdmc%2B&logoColor=white">
  <img alt="banco: somente leitura" src="https://img.shields.io/badge/banco-somente%20leitura-DC2626?style=flat&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAyNCAyNCcgZmlsbD0nbm9uZScgc3Ryb2tlPSd3aGl0ZScgc3Ryb2tlLXdpZHRoPScyLjInIHN0cm9rZS1saW5lY2FwPSdyb3VuZCcgc3Ryb2tlLWxpbmVqb2luPSdyb3VuZCc%2BPHBhdGggZD0nTTEyIDIyczgtNCA4LTEwVjVsLTgtMy04IDN2N2MwIDYgOCAxMCA4IDEweicvPjxwYXRoIGQ9J205IDEyIDIgMiA0LTQnLz48L3N2Zz4%3D&logoColor=white">
  <img alt="funciona: sem internet" src="https://img.shields.io/badge/funciona-sem%20internet-0891B2?style=flat">
  <img alt="testes: 282 passando" src="https://img.shields.io/badge/testes-282%20passando-22C55E?style=flat&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAyNCAyNCcgZmlsbD0nbm9uZScgc3Ryb2tlPSd3aGl0ZScgc3Ryb2tlLXdpZHRoPScyLjInIHN0cm9rZS1saW5lY2FwPSdyb3VuZCcgc3Ryb2tlLWxpbmVqb2luPSdyb3VuZCc%2BPHBhdGggZD0nTTkgMnY2TDQgMTlhMiAyIDAgMCAwIDEuOCAzaDEyLjRhMiAyIDAgMCAwIDEuOC0zTDE1IDhWMicvPjxwYXRoIGQ9J004IDJoOCcvPjxwYXRoIGQ9J003IDE1aDEwJy8%2BPC9zdmc%2B&logoColor=white">
  <img alt="licença: proprietária" src="https://img.shields.io/badge/licen%C3%A7a-propriet%C3%A1ria-6B7280?style=flat">
</p>

<p align="center">
  <b>Autor: Ruda Gabriel</b> · idealização, desenvolvimento e manutenção
</p>

É um sistema web que roda **em um PC da loja** e é aberto **pelo navegador**, nesse computador ou em qualquer outro da mesma rede. Ele lê o estoque do banco Firebird do ERP, **sem nunca gravar nada nele**, e ajuda a **montar combinações de produtos que somam um valor em reais**, para fechar valores de cartão, crédito, PIX ou entregas com itens que realmente existem em estoque. Funciona sem internet e é gratuito.

![Tela principal do sistema, com a tabela de estoque disponível](docs/screenshots/principal.png)

<div align="center">

[Capturas](#capturas) · [Recursos](#recursos) · [Instalar](#instalacao) · [Usar](#uso) · [Modo Automático](#automatico) · [Lista personalizada](#lista) · [Leitura por foto](#foto) · [Banco](#banco) · [Configurar](#configuracao) · [Arquivos](#arquivos) · [API](#api) · [Tecnologias](#tecnologias) · [Testes](#testes) · [Privacidade e segurança](#seguranca) · [Limitações](#limitacoes) · [Problemas](#problemas) · [Contribuir](#contribuir) · [Créditos](#creditos) · [Licença](#licenca)

</div>

---

<a id="capturas"></a>

## Capturas de tela

Todas as imagens usam dados de exemplo (produtos e vendedores fictícios) e uma folha de exemplo desenhada só para este README.

**Agrupar e Combinar:** digite um valor em R$ e veja, acima da tabela, as combinações de itens que fecham esse valor (até R$ 40 acima do valor). O **Agrupar** junta itens diferentes; o **Combinar** pode repetir o mesmo item, quando o estoque permite.

| Agrupar | Combinar |
|---|---|
| ![Painéis de combinações de itens diferentes que somam R$ 15,00 ou até R$ 40 a mais](docs/screenshots/agrupar.png) | ![Painéis de combinações com repetição do mesmo item que somam R$ 40,00, com a linha do item exato na tabela](docs/screenshots/combinar.png) |

**Modo Automático:** cole a lista de pedidos de cada vendedor e o sistema escolhe os códigos de cada linha, descontando o que as linhas anteriores já usaram. O resultado sai em linhas de 36 colunas e os separadores entre pedidos e entre vendedores são configuráveis.

| Resultado com separadores | Configurar separadores |
|---|---|
| ![Janela do Modo Automático com a lista de entrada e o resultado, com valor de referência pelo custo de compra](docs/screenshots/automatico.png) | ![Painel Configurar separadores, com os cartões Após cada item e Após cada vendedor](docs/screenshots/separadores.png) |

**Lista personalizada e configurações:** a lista de códigos fixos (com estoque de parada) vale para todos os computadores; as configurações do banco, da porta, do estoque mínimo e do acréscimo sobre o custo ficam numa janela só.

| Lista personalizada | Configurações |
|---|---|
| ![Janela Lista Personalizada com um código por linha e o botão Ler códigos por foto](docs/screenshots/lista-personalizada.png) | ![Janela de Configurações com o banco de dados, o servidor HTTP e o acréscimo sobre o custo](docs/screenshots/configuracoes.png) |

**Leitura por foto:** fotografe uma ou várias folhas com códigos escritos à mão. Cada código aparece numerado na foto, com a situação da leitura (lido com segurança, ajustado pelo estoque, leitura incerta, lido fora do estoque ou não lido). É possível ampliar a foto, corrigir qualquer código e digitar à mão o que o leitor não encontrou.

| Revisão dos códigos lidos | Duas fotos, zoom de 200% e código manual |
|---|---|
| ![Janela de leitura por foto com a folha numerada e a lista de códigos lidos](docs/screenshots/foto-revisao.png) | ![Leitura de duas fotos com zoom de 200% e uma linha para código digitado à mão](docs/screenshots/foto-zoom.png) |

**Tela estreita:** o sistema se adapta a telas menores; os textos longos ganham reticências em vez de quebrar a barra.

<p align="center">
  <img src="docs/screenshots/estreita.png" alt="Tela principal em uma largura estreita, com os controles reorganizados em linhas" width="360">
</p>

---

<a id="recursos"></a>

## Recursos

- **Estoque disponível.** Só itens com estoque real (> 0), sem inativos e sem os termos **proibidos** que você configurar. Colunas de código, descrição, estoque, código de barras, preço e última venda detectadas automaticamente.
- **Agrupar e Combinar.** Pares e trios de itens diferentes, ou combinações repetindo o mesmo item, que somam o valor procurado (até R$ 40 acima do valor), respeitando o estoque mínimo.
- **Modo Automático.** Processa uma lista inteira de pedidos de uma vez, pelo preço de venda ou pelo **custo de compra + acréscimo** (10% por padrão, configurável), descontando o que cada linha já usou. Confere listas já preenchidas e só refaz o que mudou.
- **Resultado pronto para colar.** O Modo Automático escreve o resultado em linhas de 36 colunas, com separadores configuráveis entre os pedidos e entre os vendedores (modelos prontos ou texto livre).
- **Lista personalizada.** Códigos fixos com estoque de parada, guardados no servidor e iguais em todos os PCs, com alertas de código esgotado, inativo ou excluído.
- **Leitura por foto.** Fotografe uma ou várias folhas com códigos escritos à mão e a lista se preenche automaticamente, com revisão na foto numerada, zoom e campo para digitar o que o leitor não encontrou. É gratuita, funciona sem internet e nenhuma foto sai do computador.
- **Controle de usados.** Item usado vai para o fim da fila e não é sugerido de novo até a fila ser limpa; o estado é compartilhado entre todos os PCs.
- **Localiza o banco automaticamente.** Procura o servidor **pela rede primeiro** e só por último o Firebird desta máquina.
- **Abas sincronizadas em tempo real.** Todas as abas abertas se atualizam automaticamente (Server-Sent Events) quando os dados mudam.
- **Somente leitura.** Nunca grava nada no banco do ERP.

---

<a id="instalacao"></a>

## Instalação

> **Requisitos:** Windows (o inicializador `.bat` é para Windows; o servidor em si roda em qualquer sistema com Node.js) · **Node.js 18 ou mais novo** (o `.bat` instala uma versão LTS do Node.js se não houver nenhuma) · módulo **`node-firebird`** (também instalado pelo `.bat`) · acesso de rede ao servidor Firebird (porta **3050** por padrão).

1. Copie os arquivos do projeto para uma pasta do PC que vai rodar o servidor.
2. Dê dois cliques em **`consulta-estoque.bat`**. Ele:
   - instala o Node.js, se necessário (pede permissão de administrador);
   - instala o `node-firebird`, tentando primeiro o cache local e depois a internet;
   - lê a porta do `config.json` (padrão **7888**);
   - roda as verificações de integridade e os testes; se algo falhar, avisa e segue automaticamente em 5 segundos;
   - se já houver um servidor antigo na porta, encerra-o automaticamente, sem perder dados;
   - inicia o servidor e **abre o navegador** em `http://localhost:7888`;
   - se o servidor cair, **reinicia automaticamente** (até 5 vezes seguidas).

   **Não é preciso apertar nada na janela.** Em erro grave (Node.js ausente, porta ocupada por outro programa), a mensagem fica na tela e a janela fecha automaticamente em 60 segundos.
3. Nos outros PCs da rede, acesse `http://IP-DO-SERVIDOR:7888`.
4. Para encerrar, pressione **0** na janela do `.bat`. Os dados pendentes são gravados antes de sair. **Ctrl+C** e fechar a janela também gravam antes de sair.

Também é possível iniciar manualmente:

```bash
npm install node-firebird
node consulta-estoque.js
```

<details>
<summary><b>Ícone da aba (favicon)</b></summary>

Para trocar o ícone que aparece na aba do navegador, coloque um arquivo chamado **`favicon`** na mesma pasta do `consulta-estoque.js`. Formatos aceitos: `.ico`, `.png`, `.svg`, `.webp`, `.jpg`, `.jpeg` ou `.gif`, com até 1 MB. Não é preciso configurar nada nem reiniciar o servidor: basta recarregar a página. Se houver mais de um, vale o primeiro desta ordem: `.ico`, `.png`, `.svg`, `.webp`, `.jpg`, `.jpeg`, `.gif`. Sem o arquivo, o navegador usa o ícone padrão.

</details>

> O `node-firebird.bat` é um instalador avulso, só do Node.js e do módulo `node-firebird`, útil para preparar a máquina sem iniciar o servidor.

---

<a id="uso"></a>

## Uso no dia a dia

### Tarefas comuns

| Para… | Faça isto |
|---|---|
| Achar um produto | Digite parte da descrição, o código ou o código de barras em **Buscar**. Use `>200` ou `<10` para filtrar pelo estoque. |
| Ver só os itens de um preço | Digite o valor em **Busca por valor (R$)**. A tabela mostra os itens com esse preço exato. |
| Fechar um valor com mais de um produto | Com o valor digitado, ligue **Agrupar** (itens diferentes) ou **Combinar** (pode repetir o mesmo item). As combinações aparecem acima da tabela. |
| Marcar um item como usado | Clique em **Usar** na linha. O código é copiado e o item vai para o fim da fila. |
| Processar uma lista de pedidos | Clique em **Modo automático**, cole a lista e clique em **Iniciar**. Depois, clique em **Copiar resultado**. |
| Cadastrar códigos por foto | No **Modo automático**, abra **Configurar lista** e clique em **Ler códigos por foto** (ou cole ou arraste as fotos). |
| Mudar o banco, a porta ou o acréscimo sobre o custo | Clique no botão **Configurações** (ícone de ajustes, no canto superior direito) e depois em **Salvar**. O acréscimo também pode ser mudado pela engrenagem ao lado de **Custo de compra**, no Modo Automático. |
| Começar a fila de novo | Clique em **Limpar itens usados**. |

### Recursos da tela

| Recurso | Descrição |
|---|---|
| **Busca** | Por descrição, código ou código de barras (EAN). Aceita filtros de estoque (`>200` ou `<10`), isolados ou combinados com texto, como `produto>10`. |
| **Busca personalizada** | Vários termos de uma vez (um por linha ou separados por vírgula). Mostra quais termos não encontraram nenhum item. Se algum termo não tiver nenhum item entre os carregados, o sistema continua a busca automaticamente no restante do banco ("Buscando no restante do banco de dados...") e, no fim, informa os termos que continuam sem item. |
| **Busca por valor (R$)** | A tabela mostra só os itens com o **preço exato** informado, em todos os modos. Ligue o **Agrupar** ou o **Combinar** para ver também as combinações que somam o valor, em painéis acima da tabela. |
| **Agrupar** | Encontra **pares e trios de itens diferentes** cuja soma fica entre o valor e R$ 40 acima dele, respeitando o estoque mínimo. |
| **Combinar** | Encontra combinações **com repetição do mesmo item** (ex.: `3×08395`) cuja soma fica entre o valor e R$ 40 acima dele, respeitando o estoque disponível. Os itens só são marcados como usados depois que você confirma. |
| **Usar** | Copia o código para a área de transferência e marca o item como usado. Antes disso, avisa se o uso deixaria o estoque abaixo do mínimo. |
| **Ordenação** | Por estoque, preço ou data da última venda, crescente ou decrescente (a escolha fica salva no navegador). |
| **Copiar coluna** | Um clique no cabeçalho **Código** ou **Cód. Barras** copia todos os valores do filtro atual, não só as linhas visíveis. |
| **Itens exibidos** | Limite de linhas na tabela. A tabela é desenhada aos poucos, conforme a rolagem, para não congelar a tela com milhares de itens. |
| **Atualizar** | Recarrega o estoque do banco na hora. |
| **Limpar itens usados** | Devolve todos os itens usados para o início da fila. Em telas estreitas, o texto do botão encolhe com reticências em vez de quebrar a barra. |
| **Configurações** (ícone de ajustes, no canto superior direito) | Host, porta, caminho do `.FDB`, usuário e senha do Firebird, porta HTTP, nome da aplicação, estoque mínimo, acréscimo sobre o custo de compra, máximo de itens e palavras proibidas. Quase tudo é aplicado sem reiniciar o servidor. |

---

<a id="automatico"></a>

## Modo Automático

Processa uma **lista inteira de valores** de uma vez. Cole linhas no formato:

```
Vendedor 1:
139,00  CREDITO
Vendedor 2:
177,00  CREDITO | 23,00  PIX
Vendedor 3:
197,00  PIX  [NAO ENCONTRADO]
```

- Cada pedido começa com o **valor** no início da linha, com ou sem ponto de milhar (`1.027,65` e `1027,65` são o mesmo valor). Linhas que **terminam com `:`** (como `Vendedor 1:` ou `6 - VENDEDOR A:`) são títulos e ficam como estão, mesmo que comecem com número. As outras linhas que não começam com número também ficam como estão.
- Para **mais de uma forma de pagamento** no mesmo pedido, separe por `|` (ex.: `177,00 CREDITO | 23,00 PIX`). Cada valor recebe os seus códigos, e o resultado mantém o ` | ` entre eles (com a quebra de linha ligada, cada pagamento pode ocupar mais de uma linha; veja o formato abaixo).

**Lista que já tem códigos (resultado anterior):** se você colar de volta uma lista já processada, o sistema **não refaz** as linhas. Ele só **confere no estoque atual**, na ordem da lista, se cada código ainda existe e se a quantidade usada cabe sem deixar o estoque negativo nem abaixo do estoque de parada (com a lista personalizada ligada e o estoque de parada configurado), somando o que as linhas anteriores já usaram. A linha que passar sai igual. Só é refeita a linha com código que não existe mais, que está inativo, que está sem estoque suficiente ou cuja soma ficou abaixo do valor. Se a linha tiver mais de um resultado, fica o primeiro que passar. No fim, a mensagem mostra quantos pedidos foram mantidos e quantos foram refeitos, com o motivo.

Para cada linha nova (ou refeita), o sistema:

1. **Sincroniza o estoque** com o banco antes de começar, para nunca trabalhar com números velhos.
2. Procura **a combinação de itens que mais se aproxima do valor**: primeiro o valor exato, depois dentro da tolerância de até R$ 40 acima.
3. **Desconta o que já foi usado nas linhas anteriores** da mesma lista, para não sugerir mais unidades do que existem.
4. Se não achar nada, o sistema **pergunta** o que fazer: sem a lista personalizada, oferece **buscar mais itens no banco** (até 5 tentativas, de até 1.000 itens cada); com a lista personalizada, oferece usar uma combinação da lista que **ultrapasse a tolerância de R$ 40 acima do valor**, mostrando quanto excede (até 50 linhas por vez).
5. Escreve o resultado ao lado de cada linha (`[NAO ENCONTRADO]` é substituído pelos códigos encontrados) e **leva a tela até o botão "Copiar resultado"**. Depois de copiar, os códigos podem ser marcados como usados. A saída segue este formato (exemplo com o valor de referência **Custo de compra**; no valor **Normal**, os códigos saem sem o valor entre parênteses):

   ```
   6 - VENDEDOR A:
   250,00	CREDITO	2770(R$9,79)
   + 2994(R$34,62) 8702(R$205,59)
   ↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓
   7 - VENDEDOR B:
   10,00	PIX	1234(R$10,00)
   ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒
   5,00	PIX	9250(R$3,72)
   + 1502(R$1,76)
   ↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓
   ```

   - De fábrica, a linha de **`▒`** separa os pedidos do **mesmo vendedor**. A linha de **`↑↓`** fecha o bloco de cada vendedor, inclusive o último da lista, e separa um vendedor do próximo (no lugar da linha em branco). Cada título que termina com `:` (`6 - VENDEDOR A:` ou `Vendedor 2:`) abre um bloco, e o bloco que tem pedido ganha o seu `↑↓`. As duas linhas têm **36 caracteres**, a mesma largura da quebra de linha.
   - **Separadores configuráveis:** depois que o resultado aparece na tela, ao lado do título **Resultado** ficam a chave **"Separadores"** e o botão **"Configurar separadores"** (a chave, o botão e o painel só aparecem quando há um resultado na tela). O painel tem dois cartões, **"Após cada item"** (entre os pedidos do mesmo vendedor) e **"Após cada vendedor"**. Cada um tem a sua chave de ligar e desligar, o **modelo** (Sombreado, Setas, Sombreado claro, Bloco, Linha fina, Linha grossa, Linha dupla, Hífen, Igual, Asterisco, Cerquilha, Porcentagem, Pontos ou Til), o **texto** que se repete e a **quantidade** de repetições, com uma prévia da linha. Para usar o seu, digite no campo **Texto** (o modelo passa a **"Personalizado"**): de 1 a 10 caracteres (um emoji ocupa 2), só símbolos, sem letras, números, `|` ou `:`, sem tabulação nem espaços especiais. Cada emoji vale um símbolo; uma bandeira de país vale dois, e emojis ligados (como "família") não são aceitos no texto. O texto digitado mostra na hora o motivo, se não for aceito. A linha final tem de 3 símbolos a 200 caracteres; a quantidade é ajustada a essa faixa. **"Restaurar padrão"** volta aos separadores de fábrica (`▒` e `↑↓`, com 36 caracteres cada um) e também liga a chave **"Separadores"**. As chaves podem ser usadas pelo teclado (Tab e Espaço).
   - Com **"Após cada vendedor"** desligado, fica **uma linha em branco** entre um vendedor e o próximo. Com **"Após cada item"** desligado, não sai nada entre os pedidos. Com a chave **"Separadores"** desligada, a saída não leva separador nenhum e fica uma linha em branco entre os vendedores. A escolha fica guardada no navegador, e a lista que já está na tela é refeita na hora.
   - **Quebra de linha:** um pedido com muitos códigos continua nas linhas de baixo, que começam com `+ `, para caber em **36 colunas**. Um código com valor (como `2994(R$34,62)`, no modo Custo de compra) nunca é partido. Com mais de uma forma de pagamento (`|`), cada pagamento é quebrado separadamente, e o ` |` fica no fim de cada pagamento, exceto no último. Títulos e textos livres não são quebrados. Um pedido com espaços irregulares, campos vazios ou texto depois dos códigos fica numa linha só, para o conteúdo nunca mudar de lugar.
   - A chave **"Quebrar linhas (36 colunas)"**, ao lado do título **Resultado**, vem **ligada** e fica guardada no navegador. Ao desligar, cada pedido sai em uma linha só (os separadores não mudam); a lista que já está na tela é refeita na hora.
   - Se o resultado for colado de volta na entrada, as linhas quebradas voltam a ser lidas como uma só, e os separadores (qualquer linha de 3 ou mais símbolos, como `▒▒▒`, `↑↓↑↓↑↓`, `-----`, `=====` ou `%%%`, de qualquer modelo) são ignorados e recolocados, sem se repetir. Uma linha que começa com `+ ` e tem só códigos é sempre lida como continuação do pedido anterior, mesmo que você a tenha digitado. Uma anotação sua formada só por 3 ou mais símbolos (inclusive emojis) também é tratada como separador.

**Valor de referência** (escolha no topo do Modo Automático; fica guardada no navegador):

| Opção | O que soma para chegar ao valor pedido |
|---|---|
| **Normal** (padrão) | O **preço de venda** de cada produto. |
| **Custo de compra** | O **custo de compra + acréscimo** de cada produto (10% por padrão; altere pela **engrenagem** ao lado de **Custo de compra** ou em **Configurações > Acréscimo sobre o custo (%)**). Junta vários produtos (e repete o mesmo, se o estoque permitir) até chegar ao **valor exato ou acima** — nunca abaixo. Até **R$ 3,00 acima** é aceito automaticamente; mais que isso, o sistema **pergunta** se quer usar a combinação ou deixar a linha como não encontrada. Cada código sai com o valor usado: `268,00 DEBITO 10014(R$149,05) 10011(R$99,00) 10002(R$20,02)`. Produtos sem custo de compra no banco ficam de fora. |

**Custo de compra superior ao preço de venda:** no modo custo, se um produto escolhido tem o custo de compra maior que o preço de venda, aparece um aviso com o custo, o valor usado (com o acréscimo), o preço atual, a diferença e a margem. Você decide:

- **Excluir o produto da composição** — *Somente nesta consulta*, *Até o fim do dia* ou *Até a correção do preço* (recomendado: o produto volta automaticamente quando o preço for corrigido no ERP).
- **Manter o produto na composição** — *Somente nesta consulta* ou *Até alteração de custo ou preço* (não avisa de novo enquanto custo e preço forem os mesmos; se mudarem, o aviso volta).
- Marque **"Aplicar a mesma decisão aos demais N produtos com custo superior ao preço nesta consulta"** (com um único outro produto, o texto é "ao outro produto"; a opção só aparece quando há outros produtos nessa situação) para decidir de uma vez por todos eles.

As decisões ficam no Modo Automático em **Decisões registradas** (botão **Ver**), com **Revogar** em cada produto ou **Revogar todas**.

O custo de compra é lido da coluna `CUSTOCOMPR` do ERP (ou equivalente: `CUSTO_COMPRA`, `PRECO_CUSTO`, `CUSTOMEDIO`...). O log mostra qual coluna foi usada em `Colunas: ... CUSTO=...`.

Opções:

- **Reaproveitar código:** permite repetir o mesmo código em linhas diferentes, enquanto o saldo continuar igual ou acima do estoque mínimo. Fica desativado enquanto **Usar lista personalizada** estiver ligado, porque a lista já reaproveita os códigos dela.
- **Usar lista personalizada:** restringe a busca aos códigos que você cadastrou (veja abaixo).

---

<a id="lista"></a>

## Lista personalizada

É uma lista fixa de códigos (até **1.000**) que o Modo Automático usa **no lugar do estoque geral** quando **Usar lista personalizada** está ligado, **mesmo que os códigos estejam abaixo do estoque mínimo ou fora do limite de itens carregados**.

- Formato: um código por linha, com **estoque de parada** opcional: `00278, 30` significa "use o 00278 até sobrarem 30 unidades".
- Códigos duplicados são removidos automaticamente.
- Códigos digitados sem os zeros à esquerda (`703`) são reconhecidos como a forma completa do banco (`00703`).
- A lista fica gravada no servidor (`lista-personalizada.json`) e aparece igual em todos os PCs.
- **Alertas automáticos**, com as opções **Excluir** ou **Deixar para depois**, listados nesta ordem, quando um código:
  - não existe mais no banco;
  - está com estoque **negativado**;
  - está **inativo** no ERP;
  - está com estoque **zerado**;
  - atingiu o **estoque de parada** configurado.

  O alerta de "não existe mais no banco" só aparece quando o servidor **confirmou** a consulta de todos os códigos. Uma falha de rede ou de banco nunca gera esse alerta.

---

<a id="foto"></a>

## Leitura de códigos por foto

Em vez de digitar, você pode **fotografar uma folha com os códigos escritos à mão** (em colunas, como numa lista de papel) e o sistema preenche a lista automaticamente.

1. No painel da lista personalizada, clique em **Ler códigos por foto** e escolha **uma ou várias fotos de uma vez** (ou cole as imagens com **Ctrl+V**, ou arraste os arquivos para o painel).
2. Em poucos segundos abre a revisão: a foto com cada código marcado e **numerado**, e ao lado a lista com os mesmos números. A lista vem na ordem do que precisa de você: **os digitados à mão (quando houver), os não lidos, os de leitura incerta, os lidos fora do estoque, os ajustados pelo estoque e, por último, os lidos com segurança**.
   - **Verde:** lido com segurança e confirmado no estoque.
   - **Azul:** um dígito estava em dúvida e foi ajustado pelo código que existe no estoque.
   - **Amarelo:** confira, a leitura é incerta (dígito duvidoso, código cortado pela borda ou perto de um risco ou hachura, onde um dígito pode ter se perdido).
   - **Branco:** confira, o código foi lido com boa confiança, mas não está no estoque (zerado, inativo ou excluído). Como o estoque não confirma a leitura, vale olhar a foto. O resumo acima da foto informa com quantos códigos do estoque ela foi conferida: um número muito pequeno indica que o estoque não carregou por inteiro.
   - **Círculo vermelho:** não foi possível ler. Digite o código no campo ao lado, olhando o círculo na foto.

   Essas são as cores padrão (os códigos digitados à mão ficam em roxo). No botão **Cores**, acima da foto, você escolhe a cor de cada situação numa paleta completa (ou no seletor **Outra cor**); o sistema avisa quando duas cores ficam parecidas ou quando uma quase não aparece no fundo escuro. **Restaurar cores padrão** volta às cores originais. A escolha fica salva no navegador usado.
3. Clique num código da lista (ou no campo dele, ou no quadro dele na foto) e a foto **destaca esse código por 3 segundos**: o resto escurece e um anel pulsa em volta, para você achar na hora. Clicar em outro código durante o destaque passa para o novo. Corrija o que for preciso e clique em **Adicionar à lista**. Só entram os códigos com a caixa marcada; se alguma caixa estiver desmarcada, o sistema avisa quais são e pergunta se você quer **prosseguir mesmo assim** (ou **voltar e conferir**, o que leva direto ao primeiro deles na foto). Códigos que já estão na lista não são repetidos. Depois, clique em **Salvar lista**.

### Várias fotos de uma vez

- Escolha até **20 fotos** por vez. Elas são lidas **uma de cada vez**, em fila, e a barra de situação mostra o andamento ("Lendo a foto 2 de 5"). Você já pode conferir a primeira enquanto as outras são lidas.
- Com mais de uma foto aparecem os botões **‹ Anterior** e **Próxima ›** e uma lista para escolher a foto, com a situação de cada uma (na fila, lendo, quantos códigos, quantos para conferir e quantos fora do estoque). Ao trocar de foto, a lista volta ao começo. **O que você corrigiu numa foto não se perde ao trocar de foto.**
- **+ Fotos** acrescenta mais fotos à leitura em andamento. Também é possível colar (**Ctrl+V**) ou arrastar as fotos com a janela aberta, inclusive soltando-as sobre o fundo escuro ao redor dela.
- O que não entra é avisado: arquivo que não é imagem (ou está vazio), foto acima de 30 MB, foto repetida e fotos além do limite de 20. Uma foto que não pôde ser lida (por exemplo, um arquivo corrompido ou no formato HEIC do iPhone) mostra o motivo na revisão e, ao adicionar, o aviso final diz quantas ficaram de fora.
- **Cancelar** e o **×** encerram a leitura que estiver em andamento; nada fica preso para a próxima vez.
- **Adicionar à lista** só libera quando todas as fotos terminam de ser lidas e adiciona os códigos marcados **de todas as fotos**. Um mesmo código visto em mais de uma foto (ou que já está na lista) entra uma só vez. A lista personalizada aceita no máximo 1.000 códigos; se passar disso, o aviso diz quantos ficaram de fora.

### Zoom

- Os botões **−**, **+** e **Ajustar** na barra acima da foto mudam entre 100%, 150%, 200%, 300% e 400%. **Ajustar** volta ao tamanho que cabe na janela.
- **Ctrl + roda do mouse** (ou o gesto de pinça no touchpad) amplia ou reduz no ponto onde o cursor está.
- Com a foto ampliada, **arraste com o mouse** para movê-la (no toque, basta rolar). A foto é redesenhada em resolução maior, então os traços aparecem com nitidez, e não só esticados.

### Código digitado à mão

- **+ Código manual** acrescenta uma linha (roxa, por padrão) para você **digitar um código que o leitor nem encontrou**. Se quiser, clique em **Marcar** e depois no lugar da foto onde o código está: o quadro aparece na foto e a posição fica registrada. O **×** remove a linha. Linhas deixadas em branco são ignoradas.
- Ao clicar em **Adicionar à lista**, o sistema registra no arquivo **`ocr-manual.log`** (na pasta do sistema) uma linha para cada código que você **corrigiu**, digitou no lugar de um **não lido** ou **acrescentou**: data e hora (no horário universal, UTC), o que o leitor tinha lido (e as alternativas), o que você digitou, a situação e a confiança do leitor, se o código existe no estoque, a posição na foto (e se veio do leitor ou do seu clique), o nome do arquivo da foto (até 80 caracteres), o tamanho e as dimensões do arquivo (já na posição em que a folha foi lida), o giro aplicado, qual é a foto (por exemplo, 2 de 5), quantos códigos o leitor encontrou nela e as versões do leitor. Isso vale também quando o código corrigido já estava na lista (ele não é repetido na lista, mas o erro do leitor fica registrado). Serve para a manutenção entender, com dados, **por que aquele código precisou ser digitado**.
- **Nenhuma imagem é gravada ou enviada**, e o **endereço da máquina também não é gravado**: o registro leva só esses dados. Ele nunca atrapalha o uso (se não puder ser gravado, a lista é preenchida do mesmo jeito) e o arquivo é trocado por `ocr-manual.anterior.log` ao passar de 1 MB. Você pode apagá-lo quando quiser; ele não vai para o repositório.

### Sobre a leitura

A leitura é **gratuita e funciona sem internet**: roda no próprio navegador, com redes neurais de dígitos treinadas para este sistema (inclusive com o "1" escrito em forma de "J"). Nenhuma foto sai do computador. Para obter o melhor resultado, fotografe de frente, com boa luz e a folha inteira. Ao escrever, mantenha os dígitos do mesmo código juntos, sem encostar um no outro, e deixe um espaço entre o código e a linha da coluna. Só números são lidos: letras e palavras (como um título escrito na folha, mesmo de lado), números riscados, pontos e as linhas das colunas são ignorados. Se, numa coluna com pelo menos três números encontrados, um trecho com tamanho de número ficar sem leitura, ele é circulado em vermelho como **não lido**: digite o código ou deixe o item desmarcado. Às vezes uma palavra curta ou um número riscado é circulado dessa forma, e nem todo código perdido é percebido; por isso, confira a folha. Um código lido com segurança que não está no estoque carregado (por exemplo, com estoque zero) aparece em branco com o rótulo **"confira: lido, mas não está no estoque"**, para você decidir. Se a lista de códigos do banco ainda não tiver carregado (por exemplo, logo ao abrir o sistema), a leitura continua, mas nenhum código fica verde: os lidos aparecem em amarelo, para você conferir. Formatos aceitos: JPG e PNG (fotos HEIC do iPhone precisam ser convertidas). Se a folha estiver **deitada ou de cabeça para baixo** na foto, o sistema percebe, testa as outras posições e mostra a foto já em pé (essa leitura demora um pouco mais).

**Precisão medida** em 14 fotos de listas escritas à mão (797 códigos), sempre em folhas que a rede não tinha visto no treino, com um estoque simulado: **783 códigos (98,2%) foram lidos corretamente**. **3 leituras erradas apareceram como seguras** (em verde ou azul): acontece quando um dígito se perde ou é lido errado e o número que sobra também existe no estoque. Por isso, confira a lista antes de adicionar. O restante aparece em outra cor ou circulado, para você conferir. O resultado depende da caligrafia, da foto e da lista do banco; confira sempre a lista antes de adicionar. Cada código da folha recebe um número; confira se algum ficou sem círculo. Dígitos encostados (como um "00" escrito sem tirar a caneta) são separados, e um código escrito rente à borda da foto é lido inteiro, mas aparece em amarelo para conferir.

---

<a id="banco"></a>

## Como o estoque é lido do banco

- **Somente leitura:** as consultas usam transações `READ UNCOMMITTED`, que são sempre desfeitas (rollback) no final, sem bloquear o ERP.
- **Itens exibidos:** estoque **> 0** (arredondado em 3 casas), descrição preenchida, código único, sem proibidos e sem inativos.
- **Inativos:** a coluna `ATIVO`/`ATIVADO`/`SITUACAO`/`STATUS` é comparada com `N`, `I`, `X` e `F`. Nas colunas `ATIVO` e `ATIVADO`, o `1` também vale como inativo quando a coluna só tem vazio, `0` e `1` e os ativos (vazio ou `0`) são a maioria entre os produtos com estoque; o log informa os valores usados.
- **Banco encontrado automaticamente:** se o banco configurado não abrir, o sistema procura automaticamente onde ele está e **atualiza a configuração**. **O nome do arquivo não importa:** qualquer arquivo `.fdb` serve, e o sistema só conecta num banco que abre **e** tem a tabela de produtos do ERP (os bancos do próprio Firebird são ignorados na busca pelo disco). Para fixar o servidor e impedir que a busca o troque, use `"fbHostFixo": true` (preencha também o caminho do banco).
  - **Onde procura, nesta ordem (sempre pela rede primeiro):**
    1. a configuração do próprio ERP: os arquivos `.ini`, `.cfg` e `.conf` que citam um arquivo `.fdb`, lidos neste computador, nas unidades de rede mapeadas, nos compartilhamentos dos servidores conhecidos e nas pastas dos atalhos que apontam para a rede (Área de Trabalho e Menu Iniciar). O `desktop.ini` do Windows não conta;
    2. os servidores da rede, pelo nome (que não muda quando o IP muda): o configurado, o de nome `SERVIDOR`, os citados nesses arquivos e nos atalhos e os achados pela varredura da rede (rede local, Tailscale e cabo direto). Em cada um, testa os caminhos achados e os mesmos caminhos nas unidades `C:` a `H:`;
    3. **só por último**, o Firebird deste computador, apenas com caminhos do disco local.
  - **Havendo vários arquivos `.fdb` neste computador:** tenta primeiro os que não parecem cópia (palavra inteira no caminho, como backup, cópia, antigo, offline, teste ou temp), depois os que têm um `.ini` na mesma pasta e, por fim, o alterado mais recentemente. Os que parecem cópia são testados por último e ainda valem se forem o único banco que abre; na busca pelo disco, no máximo 20 deles entram na lista.
  - **Cuidados:** os compartilhamentos só são lidos nos servidores que respondem na porta de arquivos (445 ou 139). Em cada etapa da busca, o servidor que não responde na porta do Firebird ou que recusa o usuário e a senha não é testado de novo. O arquivo `.FDB` nunca é aberto por compartilhamento: só os arquivos de configuração e os nomes das pastas são lidos.
- **Estoque mínimo:** os itens acima do mínimo vêm primeiro. Se faltar item para completar a lista, entram os que estão abaixo do mínimo, mas nunca os zerados.
- **Proibidos:** no padrão de fábrica a lista vem **vazia**. Cadastre os termos da sua loja em **Configurações > Palavras Proibidas** (ou na chave `proibidos` do `config.json`). A comparação é por trecho da descrição, sem diferenciar maiúsculas e minúsculas. O campo aceita um termo por linha; se você colar a lista separada por vírgula, ponto e vírgula, `|` ou como JSON, ela é **convertida automaticamente** (maiúsculas, sem repetidos). Vírgula entre números, como em `1,5KG`, é mantida.
- **Proteções:** cada carga tem tempo máximo de 60 s. Duas cargas nunca rodam ao mesmo tempo. Alterações de configuração feitas durante uma carga ficam agendadas e rodam em seguida; o botão **Atualizar** avisa que já há um carregamento em andamento.

---

<a id="configuracao"></a>

## Configuração

O arquivo `config.json`, na pasta do sistema, é **opcional**: sem ele, o sistema detecta o banco automaticamente. Quase todos os campos também podem ser alterados pela tela **Configurações**.

```json
{
  "appName": "Consulta de Estoque",
  "fbHost": "192.168.0.10",
  "fbPort": 3050,
  "fdbPath": "C:\\Dados\\BANCO.FDB",
  "fbUser": "SYSDBA",
  "fbPassword": "sua-senha",
  "portaEstoque": 7888,
  "estoqueMinimo": 5,
  "margemCusto": 10,
  "maxItens": 2000,
  "proibidos": ["MARCA X", "PRODUTO Y"]
}
```

| Campo | Padrão | Descrição |
|---|---|---|
| `appName` | `Consulta de Estoque` | Nome exibido na interface (mudar exige reiniciar). |
| `fbHost` | detectado | IP ou nome do servidor Firebird. A busca automática procura **primeiro o servidor da rede** (pelas unidades mapeadas, pelos `.ini` do ERP e pelos atalhos que apontam para a rede, pelo nome `SERVIDOR` e pela varredura da rede) e só por último o Firebird desta máquina (`127.0.0.1`). |
| `fbPort` | `3050` | Porta do Firebird, de 1 a 65535. |
| `fdbPath` | detectado | Caminho do arquivo `.fdb` **no servidor do banco**, como o servidor o enxerga (por exemplo, `C:\Dados\BANCO.FDB`). O nome do arquivo é livre: a busca automática aceita qualquer `.fdb` que abra e tenha a tabela de produtos do ERP. Sem este campo, vale `C:\Dados\BANCO.FDB`. |
| `fbHostFixo` | `false` | `true` impede a busca automática de trocar o servidor e o caminho configurados. Com ele, preencha também o caminho do banco. |
| `fbHostAuto` | — | Gravado pelo próprio sistema quando a busca automática escolhe o servidor. Não é preciso editar. |
| `fbUser` / `fbPassword` | `SYSDBA` / padrão de instalação | Credenciais do Firebird. Sem senha configurada, o log mostra um aviso de segurança. |
| `portaEstoque` | `7888` | Porta HTTP da interface, de 1024 a 65535 (mudar exige reiniciar). |
| `portaConsulta` | — | Nome antigo de `portaEstoque`, ainda aceito quando `portaEstoque` não existe. |
| `estoqueMinimo` | `5` | De 0 a 9999. Itens abaixo desse valor só entram para completar a lista. Nas sugestões (Agrupar, Combinar e Modo Automático), um item só é usado se, depois do uso, o estoque continuar maior ou igual a esse valor. |
| `margemCusto` | `10` | Acréscimo, em %, somado ao custo de compra no Modo Automático com o valor de referência **Custo de compra**. De 0 a 100, com até 2 casas decimais (na tela, a vírgula também vale). Vale para todos os computadores e é aplicado na hora, inclusive nas telas que já estavam abertas. Também pode ser alterado pela engrenagem ao lado de **Custo de compra**, no Modo Automático. |
| `maxItens` | `2000` | Itens enviados à interface, de 100 a 20.000. |
| `proibidos` | `[]` | Termos a excluir das sugestões (a lista de fábrica é vazia). |

<details>
<summary><b>Padrão de fábrica</b></summary>

O código não traz nenhum dado de loja: nome da aplicação genérico (`Consulta de Estoque`), host `127.0.0.1` com detecção automática, lista de proibidos vazia e exemplos sem nomes reais. Tudo o que é específico de uma loja fica no `config.json`, nos arquivos gerados em uso e nunca no código. Para **voltar ao padrão de fábrica**, apague `config.json`, `usados-estoque.json` e `lista-personalizada.json` com o servidor parado.

Arquivos com BOM ou com números escritos com zero à esquerda (ex.: `03050`) são aceitos. Ao salvar, as chaves que a tela não edita (como `fbHostFixo`) são **preservadas**.

</details>

---

<a id="arquivos"></a>

## Arquivos

### Do projeto

| Arquivo | Função |
|---|---|
| `consulta-estoque.js` | Servidor HTTP, acesso ao Firebird e a interface completa (HTML/CSS/JS embutidos). |
| `estoque-engine.js` | Motor de cálculo do Agrupar, do Combinar e do Modo Automático. Uma cópia dele vai **embutida** no `consulta-estoque.js`; o arquivo solto serve para os testes. |
| `consulta-estoque.bat` | Inicializador para Windows: instalação, verificações, início, monitoramento e encerramento limpo. |
| `node-firebird.bat` | Instalador avulso do Node.js e do `node-firebird`. |
| `consulta-estoque_test.js` | Suíte de testes do motor e do servidor. |
| `README.md` / `CHANGELOG.md` | Este manual e o histórico completo de cada arquivo. |
| `.gitignore` | Impede que os arquivos gerados em uso (inclusive o `config.json`, com a senha) vão para o repositório. |
| `validar-client.js` | Valida a sintaxe do JavaScript da interface, que fica dentro de uma string do servidor. |
| `favicon.ico` / `.png` / `.svg`... | **Opcional.** Ícone da aba do navegador (veja "Ícone da aba"). |
| `ocr-digitos.js` | Leitor de códigos escritos à mão numa foto (lista personalizada). Roda no navegador; sem ele, só o botão "Ler códigos por foto" deixa de funcionar. |
| `ocr-digitos-modelos.js` | As redes neurais treinadas usadas pelo leitor (gerado pelos scripts de `ferramentas/ocr/`). |
| `ferramentas/ocr/` | Scripts para treinar de novo as redes do leitor (Python + PyTorch, mais o `rotular.js`, em Node.js). Não são usados no dia a dia. |
| `docs/branding/` | O banner e o ícone usados no topo deste README (`banner.png` e `icon.svg`). Não fazem parte do sistema da loja. |
| `docs/screenshots/` | As capturas de tela usadas neste README, feitas com dados de exemplo. Não fazem parte do sistema da loja. |
| `ferramentas/capturas/` | Scripts que refazem as capturas de tela e o banner deste README no navegador (Playwright), com um Firebird simulado e dados fictícios. Não são usados no dia a dia. |
| `CLAUDE.md` | Regras do projeto para manutenção com o Claude (idioma, créditos, neutralidade, conferência de informações desatualizadas). |
| `.claude/agents/executor.md` | Agente do Claude para tarefas pequenas e bem definidas. Não faz parte do sistema da loja. |
| `.claude/agents/revisor.md` | Agente do Claude que só lê e revisa o trabalho feito. Não faz parte do sistema da loja. |
| `.claude/skills/verificar/SKILL.md` | Roteiro de verificação (testes, lint e releitura do pedido) que o Claude segue antes de entregar uma tarefa. Não faz parte do sistema da loja. |

### Gerados em uso

Ficam na mesma pasta do servidor:

| Arquivo | Conteúdo |
|---|---|
| `config.json` | Configurações salvas pela interface ou descobertas pela varredura de rede. |
| `usados-estoque.json` | Códigos marcados como usados. |
| `lista-personalizada.json` | A lista personalizada do Modo Automático. |
| `ocr-manual.log` e `ocr-manual.anterior.log` | Registro dos códigos digitados na leitura por foto (uma linha por código, sem imagens). O arquivo é trocado ao passar de 1 MB. |
| `*.corrompido-<número>` | Cópia de segurança, criada só se o `config.json`, o `usados-estoque.json` ou o `lista-personalizada.json` estiver corrompido (ao iniciar ou ao salvar). |

Todos eles estão no `.gitignore` e nunca vão para o repositório (o `config.json` contém a senha do Firebird).

A gravação do `config.json`, do `usados-estoque.json` e do `lista-personalizada.json` é **atômica**: o arquivo é escrito por inteiro antes de substituir o anterior, então uma queda de energia não deixa o arquivo pela metade. O `ocr-manual.log` é diferente: recebe uma linha nova por ocorrência (cada linha é um registro independente) e, se uma queda de energia cortar a última linha, só ela se perde.

---

<a id="api"></a>

## API HTTP

<details>
<summary><b>Rotas do servidor</b></summary>

| Método | Rota | Descrição |
|---|---|---|
| GET | `/` e `/index.html` | Interface web. |
| GET | `/api/codigos` | Todos os códigos conhecidos do banco (usado para conferir a leitura por foto). Vem vazia enquanto o estoque não foi carregado. |
| GET | `/ocr/ocr-digitos.js` e `/ocr/ocr-digitos-modelos.js` | Leitor de códigos por foto e as redes treinadas (baixados só quando o recurso é usado). |
| GET | `/favicon.ico` | Ícone da aba: o arquivo `favicon.*` da pasta do sistema (404 quando não existe). |
| GET | `/api/itens` | Itens, situação da carga e estoque real dos códigos da lista personalizada. |
| GET | `/api/sse` | Eventos em tempo real (`dados`). |
| GET | `/api/status` | Situação do servidor e do banco. |
| GET | `/api/buscar-mais-itens?offset=N` | Próximo lote do catálogo completo (busca estendida). |
| GET / POST | `/api/lista-personalizada` | Lê ou grava a lista personalizada. |
| POST | `/api/ocr-log` | Grava no `ocr-manual.log` os códigos corrigidos ou digitados na leitura por foto (até 100 por envio, só dados, sem imagem). |
| POST | `/api/marcar-usado` | Marca um código como usado. |
| POST | `/api/resetar-usados` | Limpa os usados. |
| POST | `/api/atualizar` | Recarrega o estoque do banco. |
| GET / POST | `/api/config` | Lê ou grava as configurações (a senha nunca é devolvida). |
| POST | `/api/margem-custo` | Grava somente o acréscimo sobre o custo de compra (`margemCusto`). |
| POST | `/api/encerrar` | Encerra o servidor gravando os dados pendentes. **Só aceita pedidos desta própria máquina.** |

Todo `POST` exige o cabeçalho `X-Requested-With: XMLHttpRequest`, uma proteção contra sites externos que tentem enviar comandos pelo navegador.

</details>

---

<a id="tecnologias"></a>

## Tecnologias e bibliotecas

Uma única biblioteca no servidor (`node-firebird`); o resto é o próprio Node.js e o navegador.

| Parte | Tecnologia | Versão | Para quê |
|---|---|---|---|
| Servidor | [Node.js](https://nodejs.org) | 18 ou mais novo (o `.bat` instala uma versão LTS se não houver nenhuma) | Servidor HTTP, leitura do banco e arquivos de dados |
| Banco | [node-firebird](https://www.npmjs.com/package/node-firebird) | mais recente (instalado pelo `.bat`) | Driver Firebird em JavaScript puro, em transações somente leitura |
| Tela | HTML5, CSS e JavaScript sem framework | — | Leve, desenhada aos poucos para não congelar a tela com milhares de itens |
| Tempo real | Server-Sent Events | — | Atualiza todas as abas abertas quando os dados mudam |
| Motor de cálculo | `estoque-engine.js` | 1.16.0 | Agrupar, Combinar e Modo Automático (embutido no servidor) |
| Leitura por foto | `ocr-digitos.js` + redes próprias | 1.5.0 | Separação dos números na foto e leitura dos dígitos no navegador, sem internet |
| Treino das redes | [PyTorch](https://pytorch.org) + MNIST (conjunto público de dígitos manuscritos) | — | Scripts de `ferramentas/ocr/` (fora do uso diário) |
| Inicializador | `consulta-estoque.bat` (Windows) | 5.33.0 | Instala, verifica, inicia, reinicia automaticamente e encerra sem perder dados |
| Testes | `node:test` + `node:assert` | Node 18+ | 282 testes com Firebird simulado |
| Capturas da tela | Playwright | — | Geram as imagens deste README, com um Firebird simulado (scripts de `ferramentas/capturas/`) |

---

<a id="testes"></a>

## Testes

```bash
node -c consulta-estoque.js        # sintaxe do servidor
node validar-client.js             # sintaxe do JavaScript da interface
node --test consulta-estoque_test.js
```

- **282 testes**, sem banco real: motor de cálculo, servidor (configuração, lista personalizada, SQL gerado, processamento do estoque, carga com um **Firebird simulado** e o registro dos códigos digitados na leitura por foto) e leitor por foto (redes, decisão e conferência com o banco).
- A suíte **não conecta no banco, não abre porta e não grava nada na pasta do sistema** (só cria pastas temporárias do computador e as apaga ao final), por isso o `.bat` pode executá-la a cada inicialização.

---

<a id="seguranca"></a>

## Privacidade e segurança

- **Nada sai do computador.** O sistema funciona sem internet e não envia dados a nenhum serviço externo: a página não carrega fontes, imagens, scripts nem estatísticas de endereços da internet. A internet só é usada pelo `.bat` para instalar o Node.js e o `node-firebird`, na primeira vez.
- **As fotos ficam no navegador.** A leitura dos códigos acontece no próprio navegador; a imagem nunca é enviada ao servidor nem gravada. O registro `ocr-manual.log` guarda só texto (veja "Leitura de códigos por foto").
- **O banco é somente leitura.** O sistema só faz consultas (`SELECT`), sempre desfeitas no fim, e nunca grava no banco do ERP.
- O servidor fica acessível **na rede local** (`0.0.0.0`) de propósito, para os outros PCs da loja usarem. **Não exponha a porta na internet:** não há login.
- Na busca automática, o usuário e a senha do Firebird configurados são testados nos servidores que a busca encontra, e só nos que respondem na porta do Firebird. A busca lê apenas nomes de pastas e de compartilhamentos, os atalhos da Área de Trabalho e do Menu Iniciar e os arquivos `.ini`, `.cfg` e `.conf` (o `.FDB` nunca é aberto por compartilhamento) e nunca grava no ERP.
- A senha do Firebird fica em texto no `config.json`. Proteja a pasta do servidor e troque a senha padrão `masterkey`.
- A interface trata todo texto vindo do banco antes de exibir, para impedir a injeção de HTML (XSS). Os valores enviados ao banco usam parâmetros, e os nomes de tabela e coluna são validados.

---

<a id="limitacoes"></a>

## Limitações conhecidas

- O sistema **só lê** o banco: não faz baixas, pedidos nem alterações no estoque do ERP.
- O inicializador `consulta-estoque.bat` é para Windows. O servidor roda em qualquer sistema com Node.js 18 ou mais novo, mas a busca automática por unidades mapeadas, atalhos e compartilhamentos da rede só funciona no Windows.
- No primeiro início, sem `config.json`, a busca automática do banco demora mais; até ela terminar, a tela mostra "Falha de conexão".
- Não há login: quem alcança a porta do servidor na rede usa o sistema. Por isso, não exponha a porta na internet.
- O leitor de fotos funciona melhor com algarismos escritos de forma separada e legível. Fotos muito inclinadas, com sombra ou com algarismos grudados pedem mais conferência. Confira sempre a lista antes de adicionar.
- Em fontes proporcionais (como as da maioria dos programas de planilha e de mensagens), as linhas de 36 caracteres podem não ficar do mesmo tamanho na tela. Para colar numa planilha, desligue a chave **Quebrar linhas**.

---

<a id="problemas"></a>

## Solução de problemas

| Sintoma | O que verificar |
|---|---|
| Título "Falha de conexão" (a mensagem abaixo dele costuma começar com "Falha na conexão:") | `fbHost`, `fbPort`, `fdbPath`, usuário e senha nas Configurações; firewall liberando a porta 3050. |
| "Timeout ao carregar dados" | Banco ou rede lentos. O servidor tenta de novo quando você clica em **Atualizar**. |
| "Porta 7888 já está em uso" | Se for um servidor antigo deste sistema, o `.bat` o encerra automaticamente, sem perder dados. Se for outro programa, mude `portaEstoque`. |
| Nenhum item aparece | Veja no log a linha `Colunas:`, que mostra a tabela e as colunas detectadas. |
| O sistema não localiza o banco automaticamente | O aviso no log diz o motivo: servidor sem resposta, usuário ou senha do Firebird recusados, ou banco não encontrado. Informe o servidor e o caminho do banco em **Configurações** (ícone de ajustes, no canto superior direito). No primeiro início, sem `config.json`, a busca demora mais e a tela mostra "Falha de conexão" até ela terminar. |
| O sistema lê um banco parado (uma cópia) | Informe o servidor e o caminho certos em **Configurações** (ícone de ajustes, no canto superior direito) e marque `"fbHostFixo": true` no `config.json` para a busca não trocar. Apagar o `config.json` também força uma nova busca, mas apaga as outras configurações. |
| A leitura por foto mostra "Falha na leitura" | Confira se `ocr-digitos.js` e `ocr-digitos-modelos.js` estão na pasta do sistema. |
| Uma foto não é lida (arquivo HEIC ou corrompido) | A revisão mostra o motivo e a dica "Envie em JPG ou PNG (fotos HEIC do iPhone precisam ser convertidas)". |
| A janela do `.bat` congela ao ser clicada | Use o `.bat` na versão 5.33.0 ou mais nova, que desativa a "Edição Rápida" do console logo ao abrir. Não é preciso apertar nenhuma tecla. |

---

<a id="contribuir"></a>

## Como contribuir

Relatos de problemas e sugestões podem ser abertos como *issue* no repositório; mudanças de código dependem da aprovação do autor. Quem for propor uma mudança deve seguir as regras do projeto (`CLAUDE.md`):

- Escreva em português do Brasil, com linguagem formal: código, comentários, mensagens de commit e textos da tela.
- O banco do ERP é somente leitura: nada de `INSERT`, `UPDATE` ou `DELETE`.
- Exemplos, testes e documentação usam nomes neutros (como "PRODUTO A" ou "VENDEDOR A"), sem nomes de pessoas, clientes, lojas ou marcas.
- O JavaScript da tela fica dentro de um texto de modelo (*template literal*) em `consulta-estoque.js`: não use `${` nem crase nele.
- Toda mudança de código sobe a versão do arquivo, com entrada no `CHANGELOG.md`, e atualiza o `README.md` na mesma proposta de alteração (pull request).
- Quando a tela mudar, refaça as capturas de `docs/screenshots/` com `node ferramentas/capturas/capturas.js` e, se for o caso, o banner com `node ferramentas/capturas/banner.js` (os requisitos estão no cabeçalho de cada arquivo). Nunca use fotos ou dados reais.
- Antes de enviar, rode as três verificações abaixo, que precisam terminar sem erros:

```bash
node -c consulta-estoque.js
node validar-client.js
node --test consulta-estoque_test.js
```

---

<a id="creditos"></a>

## Créditos

**Desenvolvido por [Ruda Gabriel](https://github.com/RudaGabriel)**: idealização, desenvolvimento e manutenção.

O nome do autor aparece também no rodapé da página do sistema, no cabeçalho de cada arquivo (`@author Ruda Gabriel`) e no `CHANGELOG.md`. Projeto **autônomo**: não depende de nenhum outro projeto ou programa do autor e só lê o banco Firebird do ERP.

O histórico completo de cada arquivo está em [`CHANGELOG.md`](CHANGELOG.md). Dentro dos arquivos, o cabeçalho traz apenas o changelog da versão atual.

<a id="licenca"></a>

## Licença

Software proprietário. © 2026 Ruda Gabriel. Todos os direitos reservados.
