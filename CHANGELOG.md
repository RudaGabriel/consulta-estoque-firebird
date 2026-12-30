# Changelog

> **Autor: Ruda Gabriel** — idealização, desenvolvimento e manutenção.

Histórico completo de versões de cada arquivo do projeto, da mais recente para a mais antiga.
Dentro dos arquivos, o cabeçalho traz **apenas o changelog da versão atual**; o histórico fica só aqui.

Versões anteriores às listadas não estão no histórico deste repositório.

## Arquivos

- [`consulta-estoque.js`](#consulta-estoquejs): Servidor e interface web. Versão atual **5.83.0**.
- [`estoque-engine.js`](#estoque-enginejs): Motor de cálculo (Agrupar, Combinar, Modo Automático). Versão atual **1.16.0**.
- [`consulta-estoque.bat`](#consulta-estoquebat): Inicializador para Windows. Versão atual **5.33.0**.
- [`consulta-estoque_test.js`](#consulta-estoque_testjs): Suíte de testes. Versão atual **2.34.0**.
- [`ocr-digitos.js`](#ocr-digitosjs): Leitor de códigos escritos à mão numa foto. Versão atual **1.5.0**.
- [`ocr-digitos-modelos.js`](#ocr-digitos-modelosjs): Redes neurais treinadas do leitor. Versão atual **1.3.0**.
- [`ferramentas/ocr/`](#ferramentasocr): Scripts de treino do leitor. Versão atual **1.2.0**.
- [`ferramentas/capturas/`](#ferramentascapturas): Scripts das capturas de tela e do banner do README. Versão atual **1.0.1**.
- [`validar-client.js`](#validar-clientjs): Validador do JavaScript da interface. Versão atual **1.0.1**.
- [`node-firebird.bat`](#node-firebirdbat): Instalador avulso do Node.js e do node-firebird. Versão atual **1.1.3**.
- [`.claude/agents/executor.md`](#claudeagentsexecutormd): Agente para tarefas pequenas (Haiku). Versão atual **1.0.0**.
- [`.claude/agents/revisor.md`](#claudeagentsrevisormd): Agente revisor, somente leitura (Sonnet). Versão atual **1.0.0**.
- [`.claude/skills/verificar/SKILL.md`](#claudeskillsverificarskillmd): Roteiro de verificação antes de entregar. Versão atual **1.0.0**.
- [`docs/branding/`](#docsbranding): Banner e ícone do README. Versão atual **1.0.0**.
- [`docs/screenshots/`](#docsscreenshots): Capturas de tela do README, com dados de exemplo. Versão atual **1.0.0**.
- [`executavel/construir.js`](#executavelconstruirjs): Gerador do executável único para Windows. **Removido**.
- [`executavel/gerar-executavel.bat`](#executavelgerar-executavelbat): Gera os executáveis com dois cliques. **Removido**.
- [`executavel/consola.js`](#executavelconsolajs): Painel do executável (menu e modo sempre ativo). **Removido**.

---

## consulta-estoque.js

_Servidor e interface web_

### 5.83.0 (2026-12-30)

```text
Leitura por foto: a folha deitada ou de cabeça para baixo aparece e é lida em pé.
O ocr-manual.log passa a registrar o giro aplicado.
```

### 5.82.0 (2026-12-30)

```text
Engrenagem ao lado de "Custo de compra", no Modo Automático, para mudar a
porcentagem sem abrir as Configurações (rota POST /api/margem-custo, que grava
somente esse valor).
```

### 5.81.0 (2026-12-23)

```text
Leitura por foto: o resumo informa com quantos códigos do estoque a foto foi
conferida. Sem o estoque carregado, o servidor não envia uma lista parcial e
nada é marcado como "fora do estoque".
```

### 5.80.0 (2026-12-23)

```text
Leitura por foto: botão "Cores" para escolher a cor de cada situação numa
paleta completa, com aviso de cores parecidas e o botão "Restaurar cores
padrão". A escolha fica salva no navegador. A lista, o resumo e a foto passam
a usar exatamente as mesmas cores.
```

### 5.79.0 (2026-12-23)

```text
Leitura por foto: duas situações separadas, "confira: leitura incerta" (amarelo)
e "confira: lido, mas não está no estoque" (branco). Nova ordem da lista:
digitados à mão, não lidos, leitura incerta, lidos fora do estoque, ajustados
pelo estoque e lidos com segurança. Ao trocar de foto, a lista volta ao começo.
```

### 5.78.0 (2026-12-23)

```text
Modo Automático: o valor com ponto de milhar ("1.027,65") é lido como mil e
tanto; antes podia valer 1,027 e sair com um código só.
Inativos: nas colunas ATIVO/ATIVADO, o 1 também marca o produto inativo quando
a coluna só tem vazio, 0 e 1 e os ativos são a maioria (contando os produtos
com estoque). Se a contagem falhar, vale a última regra detectada.
Alertas da lista personalizada em ordem: não existem, negativados, inativos,
zerados e no estoque de parada.
Mensagens da tela e do log sem "(s)", com o plural certo.
Comentário desatualizado da faixa de preço corrigido.
```

### 5.77.0 (2026-12-17)

```text
Banco: qualquer arquivo .fdb vale; os nomes fixos saíram do projeto.
- A busca automática não tem mais preferência de nome: qualquer arquivo ".fdb"
  pode ser o banco do ERP, e só o conteúdo decide (o banco precisa abrir e ter a
  tabela de produtos). Os bancos do próprio Firebird (security, employee, help
  etc.) são ignorados pelo nome na varredura do disco; os citados em .ini ainda
  são tentados e só caem na validação pelo conteúdo.
- Ordem entre vários arquivos .fdb do disco desta máquina: primeiro os que não
  parecem cópia (palavra inteira no caminho, entre separadores, parênteses,
  colchetes ou dígitos: backup, bkp, cópia, copy, old, antigo, offline, teste(s),
  temp, tmp, restaurado, restore; a pasta temporária do sistema não conta),
  depois os que têm um .ini/.cfg/.conf na mesma pasta (o desktop.ini do Windows
  não conta) e, por fim, o modificado mais recentemente. Nessa varredura, no
  máximo 20 arquivos com indício de cópia entram na lista. Nos candidatos vindos
  de .ini e de servidores, o caminho com indício de cópia é testado por último,
  mas ainda vale se for o único banco que abre.
- Sem caminhos fixos de instalação: a busca lê os .ini/.cfg/.conf que citam um
  arquivo .fdb (nesta máquina, nas unidades de rede mapeadas, nos compartilhamentos
  dos servidores conhecidos e nas pastas dos atalhos que apontam para a rede) e
  replica cada caminho achado nas unidades C: a H:. Os compartilhamentos de um
  servidor são listados com o "net view" (só Windows); o que já é uma unidade
  mapeada não é lido de novo. O desktop.ini não é lido, e os servidores citados
  (Servidor=, Host= etc.) só valem em arquivo que cita um .fdb.
- Servidores: primeiro o configurado e o de nome SERVIDOR, depois os achados nos
  .ini, nos atalhos e na varredura. Só se leem pastas e compartilhamentos de
  servidor que responde na porta de arquivos (445 ou 139). Em cada etapa da
  busca, o servidor que não responde na porta do Firebird, ou que recusa o
  usuário e a senha, não é testado de novo com outros caminhos. Erro de arquivo
  (I/O) nunca conta como senha recusada, mesmo que o caminho tenha "senha" ou
  "login" no nome. O banco não é lido por compartilhamento: só os .ini.
- Última opção (Firebird desta máquina): só caminhos do disco local (e suas
  réplicas em outras unidades), sem os que o .ini de outro servidor cita e sem
  unidades de rede.
- Busca nesta máquina: teto de 60 arquivos .fdb (antes, 15), visitando primeiro as
  pastas com "dados", "banco", "data", "fdb", "erp" ou "sistema" no nome; até 600
  arquivos .ini lidos, no máximo 10 por pasta; linhas de mais de 2000 caracteres
  são ignoradas, e a expressão de caminhos só roda nas linhas que citam .fdb.
- Quando a busca não acha, o aviso do log diz o motivo (servidor sem resposta,
  usuário ou senha recusados, ou banco não encontrado) e orienta a informar o
  servidor e o caminho em Configurações.
- O caminho padrão e o exemplo das Configurações passam a ser C:\Dados\BANCO.FDB.
  Com host informado e sem caminho, vale esse padrão; com "fbHostFixo": true, é
  preciso preencher o caminho.
- O banco adotado sozinho só volta a ser procurado se for desta máquina ou se o
  caminho não for um arquivo .fdb. Sem config.json, o primeiro início procura o
  banco (mais lento) e mostra "Falha de conexão" até a busca terminar.
- Comentário corrigido: com host configurado, a busca também roda e pode trocá-lo,
  salvo com "fbHostFixo": true.
- Retirado o nome do produto e das pastas de instalação de comentários, textos,
  log e testes.
```

### 5.76.0 (2026-12-17)

```text
Acréscimo sobre o custo configurável, conferência com estoque de parada e exemplos.
- O acréscimo sobre o custo de compra (padrão 10%) passa a ser configurável: novo
  campo "Acréscimo sobre o custo (%)" em Configurações (0 a 100, até 2 casas
  decimais, vírgula aceita) e chave "margemCusto" no config.json. Vale para todos
  os computadores e é aplicado na hora, sem reiniciar. O rótulo "(+10%)", a dica da
  opção "Custo de compra" e as mensagens do modo custo mostram o valor configurado.
  O servidor recusa valor inválido (erro 400) e usa 10 se o config.json estiver
  corrompido.
- Lista que já tem códigos (resultado anterior): a conferência também respeita o
  estoque de parada da lista personalizada (quando ligada e configurada), mesmo
  que o código da lista tenha zeros à esquerda diferentes do banco ("02770" x
  "2770") e para códigos que ficaram fora da busca (por exemplo, sem custo válido).
  O que a linha mantida usa sai do saldo das linhas refeitas. A mensagem da tela
  sobre listas já processadas cita o estoque de parada.
- O exemplo da tela usa "Vendedor 1:", "Vendedor 2:" etc.
- O acréscimo muda na hora em todas as telas abertas: o servidor avisa as telas e
  elas buscam os dados de novo, inclusive durante o Modo Automático.
- O campo "Acréscimo sobre o custo (%)" é de texto (aceita vírgula em qualquer
  navegador); letras como em "1e1" são recusadas com aviso, em vez de gravar o padrão.
- O cabeçalho do arquivo lista as chaves principais lidas do config.json.
```

### 5.75.0 (2026-12-17)

```text
Leitura por foto: várias fotos, zoom e código digitado com registro.
- Várias fotos de uma vez (até 20, até 30 MB cada), escolhendo, colando ou
  arrastando. São lidas em fila, uma por vez; navegação "Anterior"/"Próxima" e
  lista de fotos com a situação de cada uma; as edições de cada foto ficam
  guardadas ao trocar de foto; "+ Fotos" acrescenta mais com a janela aberta.
  Arquivos recusados (não é imagem, grande demais, repetido, acima do limite)
  são avisados. "Adicionar à lista" espera todas as leituras e junta os códigos
  de todas as fotos, sem repetir (limite de 1.000 códigos da lista, avisado).
- Zoom na revisão: 100%, 150%, 200%, 300% e 400% (botões, Ctrl + roda ou pinça,
  e arrastar a foto); a foto é redesenhada em resolução maior ao ampliar.
- "+ Código manual": linha nova (class "ocr-inp ocr-manual", data-origem "manual")
  para digitar um código que o leitor não achou; "Marcar" registra o lugar na foto.
- Registro dos códigos corrigidos, não lidos e digitados em "ocr-manual.log"
  (nova rota POST /api/ocr-log; só dados, nunca a imagem nem o endereço da
  máquina; código e nome cortados em 20 dígitos e 80 caracteres; troca de
  arquivo em 1 MB). Só é enviado ao clicar em "Adicionar à lista", em lotes de
  50 ocorrências (até 1.000), com prazo de 5 s, e nunca atrapalha a adição. A
  correção de um código que já estava na lista também é registrada.
- Prazos de rede: 20 s para carregar o leitor e 15 s para o catálogo de códigos.
- Soltar as fotos também vale no fundo escuro das janelas (antes o navegador
  abriria a foto e a pessoa sairia do sistema); cancelar interrompe a leitura em
  andamento; o foco volta ao campo da lista ao fechar; o arrasto da foto só
  começa no desenho; ao redimensionar a janela com zoom, a foto é redesenhada;
  a animação da marca para ao escolher um código sem marca; foto com erro
  desativa os botões de zoom; o botão do painel passou a se chamar "Ler códigos
  por foto".
- O aviso final conta as fotos que não puderam ser lidas ("1 foto não foi lida
  e ficou de fora"). Textos e dicas revisados: maiúscula no início das frases,
  "Ficou/Ficaram de fora da leitura" no singular e no plural, "1.000", e a dica
  dos botões começa pelo rótulo (que é cortado com reticências em janela estreita).
- Corrigido o plural dos avisos ("2 não lidos ficaram de fora").
- Na janela de revisão estreita, o conteúdo deixou de encolher por cima do
  rodapé: a janela rola.
```

### 5.74.0 (2026-12-17)

```text
Modo Automático: separadores configuráveis.
- Nova chave "Separadores" e botão "Configurar separadores" ao lado do título
  Resultado. O painel tem dois cartões, "Após cada item" (entre os pedidos do mesmo
  vendedor) e "Após cada vendedor"; cada um tem chave própria, modelo pronto (ou
  "Personalizado" para digitar o texto, de 1 a 10 caracteres), quantidade de
  repetições e prévia. Botão "Restaurar padrão".
- O padrão de fábrica continua igual ao anterior ("▒" x 36 entre os pedidos e
  "↑↓" x 18 no fim de cada vendedor).
- Vendedor desligado: fica uma linha em branco entre os vendedores. Item desligado:
  nada entre os pedidos. Chave geral desligada: a saída não leva separadores e fica
  uma linha em branco entre os vendedores. "Restaurar padrão" também liga a chave.
- O texto do separador aceita emojis (cada um vale um símbolo e ocupa 2 dos 10
  caracteres; a bandeira de país vale 2 símbolos). O motivo da
  recusa aparece na hora: letras e números, tabulação, espaços especiais e
  caracteres invisíveis, texto sem símbolo visível ou longo demais.
- A faixa do campo Quantidade acompanha o texto (mínimo e máximo) e o campo mostra
  o valor que realmente vale. Escolher "Personalizado" não move o foco. A mensagem
  do cartão mostra os caracteres e, quando diferem, as colunas (um emoji ocupa 2).
- Acessibilidade: as chaves (todas as da tela) são alcançadas pelo teclado, com anel
  de foco, e as janelas fechadas (Modo Automático, lista personalizada, leitura por
  foto e avisos) ficam fora do Tab e do leitor de tela; a janela de confirmação do
  custo só recebe o foco depois de visível; o foco volta ao botão "Configurar
  separadores" ao fechar o painel; os cartões são grupos rotulados e a mensagem de
  cada cartão é uma região viva (a prévia fica fora da leitura de tela). Os títulos (dicas) repetem o rótulo
  visível.
- A escolha fica guardada no navegador (chave "est-auto-sep", validada ao ler;
  dado corrompido ou navegador sem armazenamento volta ao padrão) e o resultado da
  tela é refeito na hora.
- Ao colar a saída de volta, qualquer linha só de símbolos (de qualquer modelo) é
  ignorada e recolocada.
Motor 1.14.0 embutido.
```

### 5.73.0 (2026-12-16)

```text
Modo Automático: novo formato da saída.
- Entre os pedidos do mesmo vendedor sai uma linha de "▒"; no fim de cada vendedor
  (inclusive o último da lista) sai uma linha de "↑↓". As duas têm 36 caracteres,
  a mesma largura da quebra de linha. A linha em branco antes do próximo vendedor
  (5.72.3) deixou de existir: a linha de "↑↓" ocupa o lugar dela.
- Pedido com muitos códigos é quebrado em linhas de até 36 colunas; a continuação
  começa com "+ " e um código com preço nunca é partido.
- Nova chave "Quebrar linhas (36 colunas)" ao lado do título Resultado: ligada por
  padrão, lembrada no navegador (chave "est-auto-quebra"); ao alternar, o resultado
  da tela é refeito na hora.
- Ao colar a saída de volta, os separadores (novos ou antigos) são descartados e,
  depois, as linhas quebradas voltam a formar uma só linha antes de a lista ser lida.
  A formatação da saída usa a mesma ordem e a mesma função, então formatar a saída
  de novo, com a mesma largura, não muda nada. Uma linha "+ ..." só com códigos é
  sempre lida como continuação do pedido anterior.
- A quebra só vale quando desfazê-la devolve exatamente o pedido original: pedido
  com espaços irregulares, campos vazios ou texto depois dos códigos fica numa
  linha só, em vez de ter o conteúdo reordenado.
- Exemplos da documentação e dos comentários sem nomes de pessoas.
Motor 1.13.0 embutido.
```

### 5.72.3 (2026-11-30)

```text
Modo Automático: antes de cada cabeçalho (vendedor ou "Pedido 2:") que vem depois
de um pedido ou de um texto, sai uma linha em branco, se ainda não houver uma.
Antes, a troca de vendedor saía colada ao último pedido. Motor 1.12.3 embutido.
```

### 5.72.2 (2026-11-30)

```text
Modo Automático: um cabeçalho de vendedor que começa com número (ex.: "6 - VENDEDOR A:")
deixou de ser lido como pedido. Antes, recebia códigos de R$ 6,00 e um separador
antes do próximo vendedor. Agora é só título, e o separador fica só entre os
pedidos do mesmo vendedor. Motor 1.12.2 embutido.
```

### 5.72.1 (2026-11-25)

```text
Modo Automático: a linha separadora fica só entre os pedidos do mesmo
vendedor. Não entra depois do último pedido de cada vendedor (antes do
nome do próximo) nem no fim da lista. Motor 1.12.1 embutido.
```

### 5.72.0 (2026-11-25)

```text
Modo Automático: uma linha separadora (────────────────────) depois de cada
pedido no resultado, para separar visualmente os pedidos. Ao colar o
resultado de volta na entrada, os separadores (e linhas só de traços, como
"-----" ou "=====") são ignorados e recolocados, sem se repetir. Motor
1.12.0 embutido.
```

### 5.71.0 (2026-11-19)

```text
Leitura de códigos por foto: ao clicar em "Adicionar à lista" com alguma
caixa desmarcada, o sistema avisa quantas são, mostra quais (número e
código) e pergunta se a pessoa quer prosseguir mesmo assim. "Voltar e
conferir" fecha o aviso e destaca na foto o primeiro código desmarcado;
"Prosseguir" adiciona só os marcados. Leitor 1.3.0.
```

### 5.70.0 (2026-11-17)

```text
Leitura de códigos por foto: clicar num código (ou no campo dele) destaca
esse código na foto por 3 segundos (o resto escurece e um anel pulsa em
volta); clicar em outro durante o destaque cancela o atual e destaca o novo.
Código lido com segurança mas fora do estoque aparece como "confira: lido,
mas não está no estoque". Leitor e redes 1.2.0 (só números; letras ignoradas).
```

### 5.69.0 (2026-11-17)

```text
Leitura de códigos por foto: a revisão vem na ordem do que precisa da pessoa
(primeiro os não lidos, depois "confira", os ajustados pelo estoque e por
último os lidos com segurança); a numeração na foto segue a mesma ordem.
Leitor 1.1.0 e redes 1.1.0 (mais precisão, nenhum código esquecido).
```

### 5.68.0 (2026-11-17)

```text
Lista personalizada: leitura de códigos escritos à mão numa foto (botão "Ler
códigos de uma foto", colar com Ctrl+V ou arrastar). A leitura roda no
navegador, grátis e sem internet (ocr-digitos.js + ocr-digitos-modelos.js),
e é conferida com os códigos do banco. Janela de revisão com a foto marcada:
caixa verde (lido com segurança), azul (ajustado pelo estoque), amarela
(confira) e círculo vermelho (não lido), cada uma com o mesmo número da
lista ao lado; dá para corrigir e digitar antes de adicionar, sem repetir
códigos que já estão na lista. Novas rotas: GET /api/codigos,
GET /ocr/ocr-digitos.js e GET /ocr/ocr-digitos-modelos.js.
```

### 5.67.0 (2026-11-16)

```text
Favicon direto da pasta: um arquivo "favicon" (.ico, .png, .svg, .webp,
.jpg, .jpeg ou .gif, até 1 MB) na mesma pasta do consulta-estoque.js vira o
ícone da aba do navegador, sem configurar nada e sem reiniciar (lido a cada
pedido, com ETag). Nova rota GET /favicon.ico; sem arquivo, responde 404 e o
navegador usa o ícone padrão. SVG é servido com Content-Security-Policy, para
não executar script se for aberto direto.
```

### 5.66.0 (2026-11-15)

```text
Modo Automático:
  - Lista que já traz códigos (resultado anterior): cada linha é só
    conferida, na ordem da lista, contra o estoque atual (código existe,
    está ativo e a quantidade cabe sem ficar negativa nem abaixo do estoque
    de parada da lista personalizada; com preços, a soma não fica abaixo do
    valor). Passou: a linha sai igual. Não passou: só ela é refeita. Com mais
    de um resultado na linha, fica o primeiro válido. O que as linhas
    mantidas usam sai do saldo das linhas refeitas.
  - Vários pedidos na mesma linha, separados por "|" ("177,00 CREDITO |
    23,00 PIX"); a saída volta junta com " | ". Novo exemplo na tela.
  - Mensagem final com pedidos mantidos e refeitos (e o motivo).
  - README: exemplo corrigido (o valor vem numa linha própria, abaixo do
    título "Pedido N:").
```

### 5.65.0 (2026-11-14)

```text
Combinar: com o Combinar ligado, a tabela ignorava o valor procurado e
listava todos os itens. Agora ela mostra só os itens com o preço exato, como
no modo normal e no Agrupar; as combinações continuam no painel acima. A
barra de status mostra "= R$ X (exato)" e "combinação ativa (até +R$40)"
(antes "±R$40"). Ortografia: plurais de
"item" montados no código ("1 iten", "2 items",
"2 itemns") agora saem "1 item" e
"2 itens"; no singular, "1 item ... foi incluído".
Motor 1.10.0: o Combinar aceitava combinações de até +R$80; agora fica no
máximo +R$40, como anunciado.
```

### 5.64.0 (2026-11-13)

```text
Barra de filtros: sem filtro, as áreas da caixa "Mostrando preços de" e do
botão "Limpar filtros" deixavam um espaço vazio entre "Combinar" e "Itens
exibidos". Agora elas somem junto com a caixa e o botão e só ocupam espaço
quando aparecem.
```

### 5.63.0 (2026-11-13)

```text
Nome formal do sistema: "Consulta de Estoque" (nome padrão da aplicação,
exemplo nas Configurações, rodapé da página e título do README). Quem já
definiu "appName" no config.json continua com o nome escolhido.
```

### 5.62.0 (2026-11-12)

```text
Textos e layout:
  - Combinar: "20 combinaçãoões encontradas" corrigido para "20 combinações
    encontradas" (motor 1.9.0).
  - "Limpar itens usados" não vai mais para uma linha sozinho: o botão ocupa
    o espaço que sobra na barra de filtros e, se faltar espaço, o texto
    encolhe com reticências (texto completo na dica). A caixa "Mostrando
    preços de" começa menor e cresce só se sobrar espaço; o rótulo não quebra
    mais em duas linhas.
  - Ortografia e linguagem formal: "Estoque Disponível" (título e aba),
    "códigos de barras", "Combinações que somam R$ ...", "ITEM ESPECÍFICO",
    "acrescido de 10%", "Usa o preço de venda (padrão)".
  - CLAUDE.md: novas regras de ortografia e linguagem formal e de textos que
    não podem quebrar o layout.
```

### 5.61.0 (2026-11-12)

```text
Revisão de informações desatualizadas:
  - Configurações: a tela aceitava portas só até 65534 e a do Firebird só a
    partir de 1024; agora bate com o servidor (Firebird 1–65535, HTTP
    1024–65535).
  - Comentário da detecção do banco atualizado (rede primeiro, Firebird desta
    máquina por último).
  - README: ordem de busca do banco (rede primeiro), "porta em uso" (o .bat
    encerra sozinho o servidor antigo), faixa da porta do Firebird e
    quantidade de testes (136).
  - Novo CLAUDE.md com as regras do projeto, incluindo conferir sempre as
    informações desatualizadas.
```

### 5.60.0 (2026-11-12)

```text
Projeto neutro: saem os nomes de terceiros (fabricante e produto do ERP) dos
textos da tela, do log, dos comentários, do README e do CHANGELOG — agora
"ERP". Exemplo do caminho do banco nas Configurações: C:\Dados\BANCO.FDB.
Ficam só os nomes de pasta e de arquivo que a busca automática do banco
precisa para funcionar.
```

### 5.59.0 (2026-11-12)

```text
Projeto autônomo: saem as menções a outros projetos (cabeçalho, comentários,
README e CHANGELOG). Créditos explícitos: rodapé da página com
"Consulta Estoque — desenvolvido por Ruda Gabriel" e seção de créditos do
README com autor, papel e perfil do GitHub.
```

### 5.58.0 (2026-11-12)

```text
Correção: "Reaproveitar código" ficava travado (apagado e sem responder) ao
reabrir o Modo Automático quando a lista personalizada tinha sido ativada
antes. Agora ele só fica travado enquanto a lista personalizada estiver
ligada.
```

### 5.57.0 (2026-11-11)

```text
Modo custo — nomes formais no aviso "Custo de compra superior ao preço de
venda":
  - Excluir o produto da composição: Somente nesta consulta, Até o fim do
    dia, Até a correção do preço (recomendado).
  - Manter o produto na composição: Somente nesta consulta, Até alteração
    de custo ou preço.
  - "Aplicar a mesma decisão aos demais produtos" nesta condição.
  - Área "Decisões registradas", com "Revogar" por produto e "Revogar
    todas".
```

### 5.56.0 (2026-11-11)

```text
Modo Automático, modo custo — novo aviso "Custo de compra maior que o preço
de venda":
  - Mostra custo de compra, valor usado (+10%), preço atual, diferença em R$
    e margem atual.
  - Deixar o produto de fora: Só nesta consulta, Hoje ou Até o preço ser
    corrigido (recomendado: volta sozinho quando o preço for acertado no
    ERP; substitui o antigo "daqui em diante").
  - Usar o produto mesmo assim: Só nesta consulta ou Sempre (não pergunta
    mais enquanto custo e preço forem os mesmos; se mudarem, volta a avisar).
  - Caixa "Fazer o mesmo com os outros produtos" na mesma situação.
  - Área "Decisões guardadas" no Modo Automático, com "Desfazer" por produto
    e "Desfazer todas" (substitui o botão "Restaurar"). As decisões da
    5.55.0 são migradas sozinhas.
  - O aviso não fecha clicando fora: a escolha é obrigatória.
```

### 5.55.0 (2026-11-11)

```text
Modo Automático, valor de referência "Custo de compra":
  - A soma nunca fica abaixo do valor pedido; até +R$3,00 de sobra é aceita
    sozinha; acima disso pede confirmação ("Usar combinação" ou "Deixar como
    não encontrado").
  - Produto com custo de compra MAIOR que o preço atual de venda: avisa com
    custo, custo +10%, preço atual e a diferença (R$ e %), e pergunta:
    Prosseguir com o item, Ignorar só nesta consulta, Ignorar hoje ou Ignorar
    daqui em diante. Os ignorados ficam guardados no navegador e aparecem no
    Modo Automático com o botão "Restaurar".
  - Saída sem espaço antes do valor: "10014(R$149,05) 10011(R$99,00)".
```

### 5.54.0 (2026-11-10)

```text
Modo Automático:
  - Novo "Valor de referência": Normal (preço de venda, como sempre) ou
    Custo de compra (custo de compra + 10%). No modo custo, cada código sai
    com o valor usado, ex.: "268,00 DEBITO  10014 (R$149,05) 10011 (R$99,00)
    10002 (R$20,02)". Itens sem custo ficam de fora; o motor de combinação
    (Agrupar/Combinar, estoque mínimo, lista personalizada, reaproveitamento)
    funciona igual. A escolha fica guardada no navegador.
  - O servidor lê o custo de compra (CUSTOCOMPR no ERP, ou
    CUSTO_COMPRA/PRECO_CUSTO/CUSTOMEDIO...) e o envia à tela.
  - Com resultado, a tela rola até o botão "Copiar resultado".
```

### 5.53.0 (2026-11-10)

```text
Modo executável (.exe) removido do projeto. Saem o painel/menu no console,
  o modo sempre ativo (guardião), a janela de aplicativo do Edge/Chrome, o
  log em arquivo do .exe e a detecção do Node SEA. O servidor continua igual
  pelo consulta-estoque.bat.
```

### 5.52.0 (2026-11-09)

```text
Busca automática do banco: REDE PRIMEIRO e só o arquivo do banco do ERP.
  - Só aceitava o arquivo do banco do ERP (antes adotava padrao.fdb,
    exemplo.fdb etc. desta máquina, que abrem mas não são o banco da loja).
  - O Firebird desta máquina (127.0.0.1) virou a ÚLTIMA opção; os IPs e o
    nome desta máquina nunca contam como "servidor da rede".
  - Novas pistas do servidor: unidades de rede mapeadas (ex.: H: →
    \\SERVIDOR\ERP), .ini/.cfg lidos nos compartilhamentos
    (\\SERVIDOR\ERP), atalhos do ERP na
    Área de Trabalho/Menu Iniciar e o nome "SERVIDOR". O servidor é gravado
    pelo NOME (não muda quando o IP muda).
  - Banco local adotado sozinho por versão anterior: ao iniciar, procura de
    novo o servidor da rede e troca a configuração se achar.
  - Leituras em pastas de rede com prazo (servidor fora do ar não trava).
```

### 5.51.0 (2026-11-09)

```text
A descoberta passa a SOBRESCREVER a configuração
  quando o banco configurado falha (antes mantinha um host errado, como um
  192.168.1.50 que não era o servidor). Ordem da busca:
  [1] A configuração do próprio ERP: lê os .ini das pastas de
      instalação (C: a H:) e das pastas do ERP achadas no disco, nos
      formatos "C:\pasta\BANCO.FDB", "servidor:C:\..." e chaves
      Servidor=/Host=/IP=.
  [2] O Firebird desta máquina: .FDB do disco, com a pasta de instalação
      do ERP antes de cópias soltas e, depois, o
      mais recente; e muitos caminhos típicos.
  [3] O servidor configurado e os servidores da rede — agora incluindo a
      rede 169.254 (PCs ligados direto por cabo), com prioridade mais
      baixa —, testando caminhos nas unidades C: a H: e os do disco local.
  Servidor que não responde segue descartado na hora.
```

### 5.50.0 (2026-11-09)

```text
Descoberta do banco mais segura e rápida:
  [1] Servidor fora do ar é descartado na hora: antes de testar caminhos,
      confere a porta; sem resposta, os demais caminhos dele são pulados
      (antes, ~15 s por caminho — vários minutos no total).
  [2] Nunca troca um SERVIDOR configurado por uma cópia de backup: um banco
      desta máquina só o substitui se estiver em uso agora (alterado nos
      últimos 30 min). Cópias paradas (ex.: H:\cd2024_, H:\outros) são
      ignoradas e listadas no log.
  [3] Com servidor configurado, procura-o primeiro em outro IP da rede
      (DHCP) e só depois nesta máquina.
  [4] Unidades de rede e de CD/DVD não entram na busca em disco (abrir um
      .FDB por compartilhamento pode corromper o banco).
  [5] Mensagem clara quando o servidor não responde; a configuração atual
      é mantida.
```

### 5.49.0 (2026-11-09)

```text
Descoberta automática do banco: o sistema acha
  sozinho ONDE está o banco do ERP (servidor + caminho do .FDB)
  e conecta, sem editar nada. Quando o banco configurado não abre:
  [1] Firebird desta máquina ativo: procura arquivos .FDB no disco (todas
      as unidades, com limite de profundidade e tempo; o arquivo do ERP
      primeiro, depois o modificado mais recentemente) e tenta caminhos conhecidos.
  [2] Servidor configurado (remoto): tenta outros caminhos conhecidos e
      aliases do Firebird do ERP.
  [3] Rede: varre TODAS as placas úteis (LAN, depois Tailscale), ignorando
      endereços link-local 169.254 (APIPA) — antes pegava a primeira placa.
  Só adota um banco que ABRE e tem a tabela de produtos do ERP
  (nunca security3.fdb, employee.fdb ou outro banco qualquer). Grava host
  e caminho no config.json. Se o banco existe mas a senha não confere,
  avisa. Para travar o host e desligar a correção, "fbHostFixo": true.
```

### 5.48.0 (2026-11-09)

```text
Interface em janela de aplicativo e busca de rede
  mais segura:
  [1] O executável abre a interface numa JANELA DE APLICATIVO (sem abas nem
      barra de endereço), com o Edge (já no Windows 10/11) ou o Chrome em
      modo --app; sem eles, cai para o navegador padrão. Desligável com
      "janelaApp": false no config.json ou com --navegador-comum.
  [2] A busca automática de host só adota um Firebird onde o banco
      configurado REALMENTE abre (attach real, com timeout) — antes bastava
      a porta 3050 estar aberta, o que podia adotar um servidor sem o
      arquivo do banco. Sem nenhum host válido, nada é alterado e a causa é
      registrada (caminho do .FDB ou usuário/senha).
```

### 5.47.0 (2026-11-09)

```text
A varredura de rede nunca mais troca um host definido
  pelo usuário. Antes, qualquer falha de conexão (ex.: servidor da loja
  fora do ar ou em outra rede) disparava a busca de Firebird na rede,
  adotava o PRIMEIRO host encontrado e gravava no config.json — podendo
  apontar para o banco errado. Agora a busca só roda quando NÃO há host
  configurado (1ª execução); um host definido nas Configurações é mantido
  e apenas re-tentado. Hosts adotados pela busca ganham a marca
  fbHostAuto para que uma nova busca possa atualizá-los (IP de DHCP), e
  salvar o host pela tela de Configurações limpa essa marca.
```

### 5.46.0 (2026-11-09)

```text
Painel do executável (menu no console) e modo
  sempre ativo (executavel/consola.js):
  [1] Menu interativo ao abrir o .exe: navegador, pasta de dados, atualizar,
      ver mensagens, alterar porta e o modo sempre ativo.
  [2] Modo sempre ativo, protegido por um código do usuário: inicia com o
      Windows (HKCU\...\Run, sem administrador), um guardião reabre o
      servidor se cair, e fechar a janela sem o código apenas a minimiza.
      Continua encerrável pelo Gerenciador de Tarefas e pelo código; o
      guardião nunca se reergue sozinho e para quando o código desliga o
      modo. Não bloqueia o sistema nem se esconde.
  [3] Registro em consulta-estoque.log e flags --sem-menu / --guardiao /
      --inicio-automatico. Fora do executável, nada muda.
```

### 5.45.0 (2026-11-09)

```text
Modo executável (.exe único, gerado por executavel/
  construir.js com o Node SEA — sem instalar Node.js nem npm):
  [1] Dados (config.json, usados, lista personalizada) gravados na pasta do
      próprio .exe, e não no conteúdo embutido, que é somente leitura.
  [2] Abre o navegador ao iniciar (desligável com "abrirNavegador": false
      no config.json ou com --sem-navegador) e põe a porta no título.
  [3] Desliga o QuickEdit do console (um clique congelava o servidor).
  [4] Porta ocupada por outra instância do servidor: apenas abre o
      navegador nela e fecha a nova. Erro fatal: a janela espera o Enter
      para fechar, para a mensagem poder ser lida.
  Fora do executável, o comportamento não muda.
```

### 5.44.0 (2026-11-05)

```text
Textos da interface revisados para português formal:
  rótulos, dicas (title), avisos (toasts), janelas de confirmação e
  mensagens de erro da API. Exemplos: "Resetar usados" → "Limpar itens
  usados"; "exige reiniciar" → "requer reinicialização"; "pergunto de
  novo"/"Vou lembrar você" → "o alerta será exibido novamente"; "Tentei
  todas as possibilidades" → "Todas as possibilidades foram testadas";
  "Body inválido"/"fbPort inválida" → "Corpo da requisição inválido"/
  "Porta do Firebird inválida". Corrigido "excluír" → "excluir" e a dica
  do Agrupar (pares e trios, não "sem limite de quantidade"). A dica do
  estoque mínimo reflete a regra única da 5.43.0. Sem mudança de
  comportamento.
```

### 5.43.0 (2026-10-09)

```text
Estoque mínimo com regra única (motor 1.8.0):
  um item só é sugerido se, depois do uso, o estoque continuar maior ou
  igual ao mínimo — em Agrupar, Combinar, Modo Automático (com ou sem
  "Reaproveitar código"). O aviso do botão "Usar" segue a mesma regra:
  avisa quando o uso DEIXARIA o estoque abaixo do mínimo, contando as
  repetições do mesmo código, e mostra com quanto o item ficaria.
```

### 5.42.0 (2026-10-08)

```text
Auditoria de estoque mínimo, estoque de parada e
  proibidos em todos os modos (motor 1.7.0):
  [1] Combinar e lista personalizada não passam mais do estoque permitido
      (bug da reconstrução do DP no motor — ver estoque-engine.js 1.7.0).
  [2] Combinar recebe a lista de proibidos (defesa caso a lista mude
      antes da próxima recarga dos itens).
  [3] Lista personalizada: o mesmo produto escrito de formas diferentes
      ("703" e "00703") entra uma vez só no pool — antes cada forma tinha
      o próprio contador e, somadas, passavam do estoque de parada/zero.
      O estoque de parada fica ligado ao código que de fato entrou no pool.
```

### 5.41.0 (2026-10-08)

```text
Configurações alinhadas: nas grades de 2 colunas
  os rótulos ficam em 1 linha (curtos; completo no title) e as
  explicações longas viraram dicas (.cfg-hint) abaixo das caixas — antes
  rótulos de 1 e 3 linhas lado a lado desalinhavam as caixas de "Servidor
  HTTP". Grade com colunas minmax(0,1fr) e caixas com largura automática
  (box-sizing/min-width:0), sem estourar a coluna. Corrigido também o
  bug de as caixas de texto/número ficarem com 150px: a regra global
  input[type=text|number]{width:150px} vencia .cfg-inp por
  especificidade; agora .cfg-field .cfg-inp força a largura total.
```

### 5.40.0 (2026-10-08)

```text
Modo Automático: clicar em "Iniciar"
  (#autoIniciarBtn) limpa a caixa de resultados (#autoOutput), esconde
  o resultado/botão de copiar e descarta os códigos pendentes de
  marcação do processamento anterior antes de começar o novo.
```

### 5.39.0 (2026-10-06 16:00)

```text
Dois ajustes pedidos:
  [1] Palavras Proibidas: contador no título ("N palavras"), atualizado
      ao digitar, colar, sair do campo e abrir as Configurações. Conta
      os termos válidos (sem repetidos nem linhas vazias) — o mesmo
      número que será salvo.
  [2] Cards Agrupar/Combinar: .grp-card-item .nm conforme definido pelo
      usuário — flex:1 0 100% com max-width:25% (nome na mesma linha do
      código, limitado a 1/4 da largura; descrição completa no title).
```

### 5.38.0 (2026-10-06 15:00)

```text
Configurações > Palavras Proibidas:
  [1] Removido "Ver termos embutidos" (HTML, CSS e preenchimento): a
      lista embutida é vazia no padrão de fábrica e não é mais usada.
  [2] Título renomeado para "Palavras Proibidas".
  [3] Detecção e ajuste automático do formato: o campo aceita um termo
      por linha (maiúsculas, sem repetidos); texto colado com vírgula,
      ponto e vírgula, "|", tab ou JSON é convertido ao sair do campo,
      ao colar e antes de salvar, com aviso do que foi ajustado. O
      servidor aplica a MESMA regra (engine._normalizarListaProibidos)
      no POST /api/config e ao ler "proibidos" do config.json (aceita
      texto ou array).
```

### 5.37.0 (2026-10-06 00:30)

```text
Cards do Agrupar/Combinar: código de barras
  sempre colado no preço. .grp-bar passou de largura fixa (110px) para
  "flex:1 1 0" alinhado à direita — ocupa o espaço livre da 1ª linha sem
  nunca forçar quebra; código/quantidade/preço com largura do conteúdo;
  EAN que não couber termina em "…" com title completo. Medido no
  Chromium em 9 larguras de tela (360 a 2560px, cards de 240 a 340px),
  Agrupar e Combinar: vão EAN-preço de 6px em todas, sempre 2 linhas,
  nome com >= 210px, nada transbordando. (Alternativa testada e
  descartada: nome em linha com max-width:34% + justify-content:
  space-between — vão EAN-preço variava de 30 a 130px e o preço caía
  de linha no Agrupar em cards largos.)
```

### 5.36.0 (2026-10-05 22:30)

```text
Dois defeitos relatados no uso:
  [1] Agrupar e Combinar não mostravam a soma exata (sempre "+R$ 1,00"
      ou mais) e o Combinar repetia o mesmo card: corrigido no
      estoque-engine.js 1.5.0, embutido aqui (_ENGINE_SRC).
  [2] Cards do Combinar/Agrupar: o nome do item ficava com ~30-60px (a
      linha tinha qtd, código, EAN e preço), invisível e sem onde passar
      o mouse. Agora o nome ocupa uma linha própria, com a largura toda
      do card, e o title mostra a descrição completa.
```

### 5.35.0 (2026-10-05 21:45)

```text
Padrão de fábrica: removidos do código todos
  os valores específicos de uma loja. Nada muda para quem já tem
  config.json, exceto o item [2]:
  [1] fbHost padrão: IP fixo de uma rede específica -> "127.0.0.1". Sem
      config.json e sem FDB local, o scan de rede continua descobrindo
      o servidor Firebird automaticamente.
  [2] PROIBIDOS_EMBUTIDOS agora vem VAZIO. A lista de marcas/termos
      proibidos é configuração de cada loja: cadastre-a em
      Configurações > Palavras Proibidas (ou "proibidos" no config.json).
  [3] Exemplos da interface sem nomes de pessoas nem marcas (Modo
      Automático, busca, placeholders de IP).
```

### 5.34.0 (2026-10-05 19:00)

```text
Encerramento sem perda de dados, integrado ao
  consulta-estoque.bat 5.30.0:
  [1] POST /api/encerrar: encerra o servidor de forma limpa (grava
      usados/lista pendentes antes de sair). Aceito SOMENTE de 127.0.0.1/::1
      e com o cabeçalho X-Requested-With (mesma proteção dos demais POST).
      O .bat usa esta rota na tecla 0 e ao substituir uma instância antiga;
      antes ele usava "taskkill /f", que mata o processo sem rodar nenhum
      handler e perdia a última marcação ainda no debounce de 600 ms.
  [2] SIGHUP (Windows: janela do console fechada no X) também grava os
      dados pendentes antes de sair.
  Mantém todas as correções da 5.33.0 (ver histórico do git).
```

### 5.33.0 (2026-10-05 17:30)

```text
Revisão de auditoria (correções de corretude,
  resiliência e testabilidade — sem mudança de layout/fluxo da interface):
  [1] carregarItens(): token de geração por carga. Uma carga que estoura
      CONEXAO_TIMEOUT_MS e termina depois NÃO libera mais o lock nem
      sobrescreve o estado de uma carga mais nova (antes: duas cargas em
      paralelo e lock liberado no meio da segunda). Carga atrasada só
      aplica dados se nenhuma mais nova estiver rodando/já aplicada.
  [2] Pedidos de recarga feitos durante uma carga (salvar lista
      personalizada, salvar config, scan de rede) eram descartados — agora
      ficam pendentes e rodam assim que a carga atual termina.
  [3] Falso "código não existe mais no banco": falha (total ou parcial)
      da consulta da lista personalizada, da query principal ou da
      conexão zerava _lpEstoquesReais e o cliente oferecia "Excluir
      todos". Agora o mapa anterior é preservado e /api/itens informa
      lpConfiavel=false; o cliente não acusa "não existe" sem confirmação.
  [4] Filtro ATIVO usava CAST(... AS VARCHAR(1)) — coluna SITUACAO/STATUS
      com texto ("ATIVO"/"INATIVO") gerava "string right truncation" e
      derrubava a carga inteira. DESCRICAO usa SUBSTRING (mesmo motivo).
  [5] Persistência atômica (arquivo temporário + rename) e serializada de
      usados/lista/config; JSON corrompido é preservado em
      *.corrompido-<timestamp> em vez de ser silenciosamente sobrescrito;
      gravações pendentes são descarregadas no SIGINT/SIGTERM.
  [6] config.json: a correção de "zero à esquerda" só é aplicada se o JSON
      original for inválido (antes corrompia strings como senhas).
  [7] Scan de rede: no máximo um por vez e com intervalo mínimo.
  [8] /api/status usa a config viva; /api/config não devolve mais a senha
      padrão em "defaults"; faixas de porta unificadas.
  [9] /api/itens serializa a lista uma única vez por mudança de estado.
  [10] Cliente: fingerprint inclui ultimaAtualiz (estoque mudava sem
       re-render), respostas fora de ordem descartadas, rajadas de SSE
       agrupadas, mensagem correta quando já há carga em andamento.
  [11] Testabilidade: o servidor só sobe quando executado diretamente
       (require.main === module); helpers puros exportados e cobertos
       por testes (consulta-estoque_test.js).
```

### 5.32.0 (2026-08-29)

```text
Dois pedidos: (1) lista personalizada nunca pode
  ter código duplicado; (2) código recém-adicionado + salvo aparecia
  como "não existe mais no banco" (falso — sumia sozinho ao reiniciar
  pelo .bat, sintoma de dado desatualizado, não de código ausente).

  [1] LISTA PERSONALIZADA — DUPLICATA NUNCA MAIS ENTRA
      _sanitizarListaPersonalizada() (servidor) agora deduplica por
      código, 1ª ocorrência vence — é o ÚNICO ponto de gravação
      (POST /api/lista-personalizada), então a garantia vale sempre,
      não importa a origem. Também retorna quantos foram removidos por
      duplicata vs quantos por exceder o limite de 1000 — motivos
      diferentes, nunca misturados numa mensagem só (testado: 1200
      códigos únicos sem duplicata nenhuma não deve acusar
      "duplicata", e sim "limite excedido"). _parseListaPersonalizadaDetalhada()
      (cliente) também deduplica ao ler o texto colado, mesma regra —
      defesa em dobro, não só no servidor.

  [2] FALSO "NÃO EXISTE MAIS NO BANCO" LOGO APÓS SALVAR — CORRIGIDO
      Causa: salvarListaPersonalizada() espera _sincronizarEstoqueTempoReal
      recalcular _lpEstoquesReais antes de checar alertas, mas o teto de
      espera (SYNC_ESTOQUE_TIMEOUT_MS) era 6s — curto demais no mesmo
      ambiente lento já identificado na v5.31.0 (carregarItens() levando
      15-20s+). Ao vencer o teto, o código antigo aplicava os dados
      (possivelmente ainda os de ANTES do save) e rodava o alerta do
      mesmo jeito — um código recém-salvo, ainda fora de
      _lpEstoquesReais, virava "não existe mais no banco" (falso).
      Corrigido em duas frentes: SYNC_ESTOQUE_TIMEOUT_MS 6s -> 30s
      (folga real sobre o ambiente observado); e _aguardarCargaFrescaConcluir
      agora informa onPronto(sucesso) — sucesso=true só quando o
      servidor confirmou !carregando de verdade. salvarListaPersonalizada()
      só roda o alerta quando sucesso=true; se não (banco ainda mais
      lento que o esperado), avisa que ainda está sincronizando e tenta
      de novo uma vez, 8s depois — nunca mais afirma "não existe" com
      base em dado sabidamente desatualizado.

  70/70 testes originais passando sem alteração (estoque-engine.js não
  foi tocado nesta versão); dedup testado isoladamente em 3 cenários
  (só duplicata, só limite, os dois juntos).
```

### 5.29.0 (2026-08-14 17:05)

```text
Revisão de auditoria de segurança/robustez
  (sem mudança de comportamento visível para o usuário final; 70/70
  testes originais continuam passando sem alteração):

  [1] SQL — VALIDAÇÃO DE IDENTIFICADOR (defesa em profundidade)
      Nomes de tabela/coluna descobertos por introspecção do schema
      (RDB$RELATIONS/RDB$RELATION_FIELDS) agora só são aceitos como
      candidatos se baterem no formato padrão de identificador Firebird
      (identificadorSqlValido()) antes de serem interpolados numa
      string SQL. Não muda a detecção em nenhum banco com nomes normais
      — só fecha a hipótese teórica de um identificador delimitado
      "exótico" (aspas, espaços) alterar a query.

  [2] LISTA DE USADOS — CAP DE TAMANHO NO CÓDIGO
      POST /api/marcar-usado agora limita "codigo" a 50 caracteres
      (mesmo limite já aplicado em _sanitizarListaPersonalizada),
      evitando gravar em usados-estoque.json uma chave de tamanho
      arbitrário vinda de um payload malformado.

  [3] CONFIG — AVISO QUANDO A SENHA PADRÃO DO FIREBIRD ESTÁ EM USO
      Se config.json não define fbPassword, o servidor já caía (como
      sempre) na credencial padrão de instalação do Firebird — agora
      isso fica visível no log de startup em vez de silencioso, para
      quem nunca trocou a senha do banco saber que deveria.

  [4] POST /api/config — MENSAGEM CORRIGIDA
      A resposta dizia "Dados recarregados do banco." mesmo quando o
      recarregamento era pulado por já haver um em andamento
      (_loadLock) — agora só afirma isso quando o recarregamento foi
      de fato dado início; caso contrário avisa que as novas
      configurações valem a partir do PRÓXIMO carregamento.

  [5] ENDURECIMENTO CONTRA POLUIÇÃO DE PROTÓTIPO
      _lpEstoquesReais (servidor e cliente) e os mapas de reconciliação
      de código (_mapaCods/_mapaCodsNorm/_mapaCodsPad5) passam a usar
      Object.create(null) em vez de {} — mesmo padrão já usado em
      _usados e em _precoMap (estoque-engine.js). Nenhum acesso a esses
      objetos dependia do protótipo de Object (já usavam colchetes ou
      Object.prototype.hasOwnProperty.call), então o comportamento é
      idêntico; só fecha a hipótese teórica de uma chave "__proto__".

  [6] SSE — LIMPEZA DE CLIENTE CENTRALIZADA
      emitirEventoSse(), o ping periódico e o evento "close" cada um
      repetia a mesma dupla remoção do Set + clearInterval — e o
      primeiro esquecia o clearInterval, deixando um timer órfão vivo
      por até 25s (autocorrigido no ping seguinte, mas inconsistente).
      Extraído para _removerClienteSse(), usado nos 3 pontos.

  [7] ENGINE EMBUTIDA RESSINCRONIZADA
      _ENGINE_SRC (cópia embutida usada no <script> do cliente) foi
      regenerada a partir de estoque-engine.js v1.4.0 — ver changelog
      desse arquivo para o que mudou (mutação de item corrigida em
      _autoEncontrarMelhor, número mágico 40 → FAIXA_COMBINAR, label
      morta removida). As duas cópias continuam byte-a-byte idênticas.

  [8] COMENTÁRIO DE MANUTENIBILIDADE
      Adicionado aviso explícito no topo do 2º <script> sobre a regra
      de barra invertida duplicada (regex client-side dentro da
      template literal do servidor) — closes a classe de bug em que um
      "\d" digitado sem dobrar vira "d" silenciosamente, sem erro de
      sintaxe em lugar nenhum. (Nota: a primeira tentativa de redigir
      este próprio aviso introduziu, por engano, a sequência literal
      "</script>" dentro do comentário — o que fecharia a tag
      prematuramente no navegador. Detectado por validar-client.js
      antes da entrega e corrigido; ver seção de achados.)
```

### 5.28.0 (2026-08-08)

```text
Coluna "Cód. Barras" também copia, e a lógica de
    cópia por coluna foi generalizada:

    [1] CÓD. BARRAS COPIÁVEL
        Clicar no cabeçalho copia todos os códigos de barras da busca atual,
        um por linha, com tooltip e ícone iguais aos da coluna "Código".

    [2] GENERALIZAÇÃO EM VEZ DE DUPLICAÇÃO
        Em vez de clonar a implementação da v5.27.0, ela virou genérica:
        _copiarColunaVisivel(campo, ...) e _thCopiarHtml(...) atendem as duas
        colunas, e o CSS passou da classe específica .th-cod-* para a
        genérica .th-copiar-*. Duplicar significaria que toda correção futura
        precisaria ser lembrada em dois lugares.

    [3] TRATAMENTO DE CÓDIGO DE BARRAS AUSENTE (diferença real entre as
        colunas, e o motivo de a generalização não ser trivial)
        Todo item tem código, mas nem todo item tem barras cadastrado.
        Portanto:
          - Itens sem valor são PULADOS, não viram linha em branco: uma
            linha vazia no meio da colagem quebraria importação em planilha
            ou no ERP.
          - O tooltip conta os valores REALMENTE preenchidos, não _vis.length
            — prometer "138 códigos de barras" e entregar 96 seria pior do
            que não informar número nenhum.
          - Após copiar, se algum item ficou de fora por não ter barras, o
            toast informa quantos foram. Sem isso o usuário poderia achar que
            levou a lista toda e só perceber a diferença depois de colar.
          - Se nenhum item da busca tiver barras, avisa e não mexe na área de
            transferência (não apaga o que já estava lá).

    [4] ALINHAMENTO PRESERVADO POR COLUNA
        O contêiner flex do cabeçalho poderia impor um alinhamento próprio e
        substituir o text-align de cada coluna. "Código" segue centralizado
        (pedido explícito da v5.24.0) e "Cód. Barras" segue à esquerda como
        sempre foi: o padrão é flex-start e só .th-cod recebe o centro, para
        nenhuma coluna mudar de aparência como efeito colateral de virar
        copiável.

    Continua lendo de _vis (lista completa do filtro) e não do DOM — ver
    comentário na função: com a renderização incremental, varrer as linhas
    copiaria apenas o lote já rolado.

  * Servidor de relatório de estoque disponível (Firebird + Node.js).
Projeto autônomo: não depende de nenhum outro programa ou projeto.
Lê config.json apenas para: fbHost, fdbPath, proibidos, appName.
Porta padrão: 7888 (configurável via config.json → portaEstoque)
```

### 5.17.0 (2026-07-25)

```text
BUG REAL corrigido: alerta "código não existe
  mais no banco" disparava para códigos que EXISTEM e têm estoque
  real, quando o código digitado na lista personalizada tinha MENOS
  de 5 dígitos (ex.: "8883" em vez de "08883"). Causa: as correções
  anteriores (v5.11.0/v5.12.0) só sabiam REMOVER zeros à esquerda pra
  comparar formas — nunca ACRESCENTAR. Como a regra de negócio deste
  catálogo é códigos sempre com exatamente 5 dígitos (7403 -> 07403,
  703 -> 00703, 8883 -> 08883), um código digitado mais curto nunca
  gerava a variante de busca preenchida, então a consulta dedicada
  nunca tentava "08883" — só "8883", que não existe no banco assim.
  Nova função _codigoPadrao5Digitos() (servidor) /
  _codigoPadrao5DigitosCliente() (cliente) preenche com zeros à
  esquerda até completar 5 dígitos; usada tanto na consulta dedicada
  quanto na reconciliação de resultado (servidor) e no fallback de
  matching do pool do Modo Automático (cliente). Mantidas as duas
  formas de normalização anteriores (sem-zeros) como buscas
  adicionais, para não regredir casos já cobertos antes.
```

---

## estoque-engine.js

_Motor de cálculo (Agrupar, Combinar, Modo Automático)_

### 1.16.0 (2026-12-23)

```text
_valorMonetario lê o ponto de milhar e o sinal repetido por engano
("1.027.65"), e é usada também pelo Modo Automático.
```

### 1.15.0 (2026-12-17)

```text
Estoque de parada na conferência de lista já processada.
- Novo _paradaParaConferencia(lista, buscarItem): o estoque de parada da lista
  personalizada, indexado pelo código do item como a conferência o enxerga (a lista
  pode dizer "2080" e o banco "02080"); a primeira ocorrência de cada produto vale;
  código inexistente e valor inválido são ignorados.
- Comentário do exemplo de cabeçalho com "Vendedor 1:".
```

### 1.14.0 (2026-12-17)

```text
Modo Automático: separadores configuráveis.
- Novos SEPARADORES_PADRAO (igual ao formato anterior) e SEPARADORES_MODELOS (14
  modelos prontos: sombreado, setas, sombreado claro, bloco, linha fina, grossa e
  dupla, hífen, igual, asterisco, cerquilha, porcentagem, pontos e til).
- Novos _unidadeSeparadorValida (1 a 10 caracteres, só símbolos e espaços: sem
  letras, números, "|", ":", tabulação, espaços especiais nem caracteres invisíveis)
  e _motivoUnidadeInvalida (diz o porquê da recusa),
  _limitesQuantidadeSeparador (a linha tem de 3 a 200 colunas), _montarSeparador,
  _normalizarSeparadores (qualquer entrada vira uma configuração válida) e
  _linhasSeparadoras.
- _ehLinhaSeparadora passa a reconhecer qualquer linha de 3 ou mais símbolos, sem
  letras, números, "|" nem ":" (antes: só uma lista fixa de traços e símbolos).
- _comSeparadoresDePedidos(linhas, largura, separadores): separador indefinido =
  padrão, "" = desligado; configuração inválida volta ao padrão. Vendedor desligado
  deixa uma linha em branco entre os vendedores (sem acumular); item desligado não
  põe nada entre os pedidos; "ativo: false" tira todos os separadores.
- Trocar a configuração e formatar a própria saída de novo converge sem duplicar
  linhas.
- Novo _contarVisiveis: os símbolos de uma linha ou de um texto são contados por
  caractere visível, não por unidade UTF-16. Um emoji vale 1 (também com tom de
  pele, seletor de variação ou ligado por U+200D, como o emoji de família); espaços,
  invisíveis e marcas combinantes não contam; letra, número, "|" ou ":" (inclusive
  fora do plano básico, como dígitos matemáticos) invalidam. É a única medida usada
  para reconhecer, validar e dimensionar separadores, então a linha montada é
  sempre reconhecida ao ser colada de volta. Uma linha só de 2 emojis não é
  separador (3 ou mais são). A bandeira de país vale 2 símbolos.
- O mesmo conjunto de caracteres invisíveis e de direção (U+061C, U+1680, U+180E,
  U+202A a U+202E, U+FFF9 a U+FFFB e os demais) é ignorado na contagem e recusado
  no texto do separador.
- Texto novo sem quantidade válida usa a menor quantidade que chega a 36 caracteres
  ou mais (a unidade padrão de cada posição mantém a sua).
```

### 1.13.0 (2026-12-16)

```text
Modo Automático: formato da saída com novos separadores e quebra de linha.
- Novos SEPARADOR_VENDEDOR ("↑↓" x 18) e LARGURA_SAIDA_PADRAO (36);
  SEPARADOR_PEDIDOS passa a ser "▒" x 36 (os dois com o mesmo tamanho, igual à
  largura da quebra). _ehLinhaSeparadora também reconhece linhas de "▒" e de "↑↓".
- _comSeparadoresDePedidos(linhas, largura): SEPARADOR_PEDIDOS entre os pedidos do
  mesmo vendedor, SEPARADOR_VENDEDOR no fim de cada vendedor que tenha pedido
  (inclusive no fim da lista); a linha em branco antes do cabeçalho (1.12.3) foi
  removida. Largura 0 = sem quebra; os separadores não dependem da largura.
- Novos _larguraVisual (TAB até a próxima coluna múltipla de 8), _quebrarLinhaPedido
  (continuação "+ ", código com preço nunca partido, "A | B" quebra cada parte) e
  _juntarLinhasQuebradas (desfaz a quebra ao colar a saída de volta).
- A quebra só vale quando _juntarLinhasQuebradas devolve exatamente o pedido
  original (espaços irregulares, campos vazios e texto depois dos códigos deixam o
  pedido numa linha só). Os separadores são descartados ANTES de desfazer a quebra,
  então uma linha "+ ..." ou um pedido terminado em "|" separado do vizinho por um
  separador é tratado como colado nele. A leitura da entrada e a formatação da saída
  usam a mesma função (_juntarLinhasDaEntrada). Largura limitada a 200 colunas.
- Formatar a própria saída de novo não muda nada, e a saída antiga (traços e linha
  em branco) converge para o formato novo.
```

### 1.12.3 (2026-11-30)

```text
Modo Automático: _comSeparadoresDePedidos também põe a linha em branco antes de cada
cabeçalho que vem depois de um pedido ou de um texto. Cabeçalho seguido de cabeçalho
não ganha linha em branco, e uma linha em branco já existente não é duplicada.
```

### 1.12.2 (2026-11-30)

```text
Modo Automático: uma linha que termina com ":" não é mais pedido, mesmo quando
começa com número ("6 - VENDEDOR A:"). Novo _ehCabecalhoSecao; _ehLinhaPedido usa essa
regra. O separador entre os pedidos também passa a usar a mesma regra.
```

### 1.12.1 (2026-11-25)

```text
Modo Automático: _comSeparadoresDePedidos põe o separador só entre pedidos
seguidos (o próximo pedido não vazio também é pedido). Não entra depois do
último pedido de cada vendedor nem no fim da lista.
```

### 1.12.0 (2026-11-25)

```text
Modo Automático: SEPARADOR_PEDIDOS (linha de traços);
_comSeparadoresDePedidos põe o separador depois de cada pedido (linha que
começa com o valor) e descarta separadores antigos; _ehLinhaSeparadora
reconhece linhas só de traços (─, -, —, =, _, *, ., ~), para serem ignoradas
na entrada.
```

### 1.11.0 (2026-11-15)

```text
Modo Automático:
  - _dividirPedidosDaLinha: vários pedidos na mesma linha, separados por "|".
  - _separarResultadoDaLinha, _lerGrupoCodigos e _lerTokenCodigo: leem uma
    linha que já traz o resultado de um processamento anterior (códigos
    "3*08395(R$29,70)", com ou sem preço).
  - _conferirGrupoNoEstoque: confere se esses códigos ainda existem e cabem
    no estoque (somando o que as linhas anteriores usaram), sem deixar nada
    negativo.
```

### 1.10.0 (2026-11-14)

```text
Combinar: a tolerância anunciada é "até +R$40", mas a faixa era somada duas
vezes e combinações de até +R$80 apareciam (com poucos produtos). Agora a
folga extra é só o que passar de FAIXA_COMBINAR e há uma trava final: toda
combinação fica entre o valor e o valor + R$40.
```

### 1.9.0 (2026-11-12)

```text
Correção de texto no Combinar: o contador mostrava "20 combinaçãoões
encontradas"; agora "1 combinação encontrada" ou "20 combinações
encontradas".
```

### 1.8.0 (2026-10-09)

```text
Estoque mínimo com regra única em todos os modos:
  depois do uso o estoque nunca fica abaixo do mínimo (mesma lógica do
  estoque de parada). Antes, Agrupar e o modo padrão aceitavam item com
  estoque IGUAL ao mínimo (que ficava 1 abaixo), enquanto Combinar e
  "Reaproveitar código" o recusavam. Ex.: mínimo 5 → estoque 5 não é
  usado, estoque 6 libera 1 unidade, estoque 5,5 não é usado.
  encontrarGruposAsync e _validarResultadoPadrao passam a usar
  _qtdMaximaDisponivel / _grupoRespeitaLimites com piso = mínimo.
```

### 1.7.0 (2026-10-08)

```text
Limites de estoque garantidos em toda combinação
  com repetição (lista personalizada, Combinar e "Reaproveitar código"):
  [1] DP: a reconstrução seguia o índice dp[v - custo], que era
      sobrescrito por moedas posteriores — o mesmo bloco de unidades
      entrava duas vezes e o item passava do estoque de parada, do
      mínimo ou do zero (ex.: estoque 4 usado 5 vezes). Agora cada
      estado guarda a referência imutável do anterior.
  [2] Busca de até 3 itens conta o limite por código, não por posição
      (pool com o mesmo código duas vezes).
  [3] _autoEncontrarMelhorComRepeticao só devolve combinação que passa
      em _grupoRespeitaLimites (antes a lista personalizada descartava a
      linha inteira na validação, mesmo havendo alternativa válida).
  [4] Combinar também filtra proibidos (cfg.proibidosEmbutidos/Extra).
```

### 1.6.0 (2026-10-06 15:00)

```text
Nova _normalizarListaProibidos(): detecta e
  converte para o formato aceito (um termo por linha, maiúsculas, sem
  vazios nem repetidos) qualquer lista colada — separada por vírgula,
  ponto e vírgula, "|", tab ou quebra de linha, ou como JSON. Vírgula
  entre dígitos é decimal e não separa. Mesma função usada no navegador
  e no servidor. Sem mudança nas demais funções.
```

### 1.5.0 (2026-10-05 22:30)

```text
Agrupar nunca mostrava a soma EXATA:
  encontrarGruposAsync parava de procurar ao juntar 30 grupos, guardando
  os primeiros pares na ordem da lista (por estoque) e não os mais
  próximos do valor. Um par exato fora desses primeiros nunca aparecia
  ("R$ 101,00 +R$ 1,00" com R$ 100,00 disponível). Agora todas as bases
  são examinadas com busca binária pelos parceiros mais próximos
  (PARCEIROS_POR_BASE), a coleção é podada pelos melhores e o resultado
  sai ordenado por menor diferença e, no empate, por menos itens.
  Teto de candidatos: 250 -> 600 (MAX_CANDIDATOS_GRUPOS). Validado contra
  força bruta em 300 cenários aleatórios.
  Combinar / Modo Automático (_autoEncontrarMelhorComRepeticao): mesmo
  defeito por outro caminho — só os 30 primeiros itens da lista entravam
  na busca. Nova busca ampla de 1 a 3 itens (com repetição, respeitando
  o estoque disponível de cada código) sobre até 600 candidatos; soma
  exata é devolvida na hora, senão vence o mais próximo entre ela e a
  busca original. Combinar não repete mais o mesmo card: combinação
  repetida tira seus itens das buscas seguintes.
```

### 1.4.0 (2026-08-14 15:40)

```text
Revisão de auditoria (sem mudança de
  comportamento observável — mesma API, mesmos resultados, 70/70 testes
  originais continuam passando):
    [1] _autoEncontrarMelhor mutava os objetos de entrada (`_item._p =
        _cp`), efeito colateral não documentado numa função descrita
        como pura — agora cada candidato é empacotado como {it, p}
        (item original + preço numérico já convertido), nunca mais
        escrito de volta no objeto do chamador.
    [2] Número mágico `40` (tolerância do modo Combinar) estava
        hardcoded em 4 pontos diferentes em vez de usar a constante
        FAIXA_COMBINAR já existente — agora todos os pontos referenciam
        a constante; mudar a tolerância no futuro exige editar 1 lugar,
        não 4.
    [3] Removida a label `outer3ex:` da Fase 3 de _autoEncontrarMelhor —
        não era referenciada por nenhum break/continue (resquício de
        uma versão anterior do algoritmo), apenas ruído para quem lê.
```

### 1.3.0 (2026-07-10)

```text
Modo Agrupar (encontrarGruposAsync) não funcionava
  corretamente com a fase extra de subset-sum (DP) introduzida na v1.1.0.
  Revertido para o algoritmo da versão anterior comprovadamente estável
  (mesma lógica testada e usada em produção antes da extração para este
  módulo): apenas pares e triplas, com índices estritamente crescentes
  (a<b / a<b<c — sem duplicar o mesmo conjunto de itens em ordens
  diferentes) e limite de candidatos/resultados para nunca travar o
  browser. Roda em um único setTimeout (sem chunking multi-fase, sem
  necessidade de guard de geração entre fases internas — só no início/
  fim, mais simples e com muito menos superfície para bugs). Continua
  filtrando por estoqueMinimo/proibidos ANTES de montar os candidatos
  (correção que a v1.1.0 trouxe e que continua válida) e mantém a
  deduplicação final por assinatura de códigos como trava de segurança.
  Efeito colateral aceito: combinações de 4+ itens deixam de ser
  buscadas (eram uma tentativa de melhoria que se mostrou não confiável)
  — o modo Agrupar volta a cobrir pares e triplas, como na versão que
  funcionava.
```

---

## consulta-estoque.bat

_Inicializador para Windows_

### 5.33.0 (2026-11-14)

```text
A Edição Rápida (QuickEdit) do console passa a ser desativada logo no
início. Antes só era desativada ao iniciar o servidor, e um clique na janela
durante as etapas anteriores (Node, porta, testes) congelava tudo até alguém
apertar uma tecla.
```

### 5.32.0 (2026-11-13)

```text
Nome formal do sistema na janela e nas mensagens: "Consulta de Estoque".
```

### 5.31.0 (2026-11-10)

```text
Nenhuma interação com a janela: verificação com falha segue sozinha em
  5 s; servidor antigo na mesma porta é encerrado e substituído sem
  perguntar; servidor que cai reinicia sozinho (até 5 vezes seguidas; a
  contagem zera após ~1 minuto de pé); se outra janela assumiu a porta, esta
  avisa e fecha; erros fatais mostram a mensagem e a janela fecha sozinha em
  60 s (sem "pressione uma tecla").
```

### 5.30.1 (2026-11-05)

```text
Mensagens do console revisadas para linguagem
  formal ("Execute:" no lugar de "Rode:", "muito antigo", "permaneceu
  aberta ou em execucao oculta" etc.). Sem mudanca de comportamento.
```

### 5.30.0 (2026-10-05 19:00)

```text
Revisao comparando a v5.29.3 com o
  consulta-estoque.js 5.34.0 e o node-firebird.bat:
  [1] Porta lida do config.json (portaEstoque/portaConsulta, mesma regra
      do servidor). Antes 7888 era fixo: com outra porta configurada, a
      checagem de porta ocupada, o link e o navegador apontavam errado.
  [2] Porta ocupada detectada tambem em Windows em portugues: o netstat
      mostra "OUVINDO" e nao "LISTENING" - a checagem nunca disparava.
  [3] Encerramento limpo: tecla 0 e "substituir servidor antigo" pedem
      POST /api/encerrar (so aceito de 127.0.0.1) e esperam ate ~8s; so
      entao usam taskkill /f. Antes o /f matava o Node sem gravar a
      ultima marcacao de "usado" ainda pendente.
  [4] Node.js minimo verificado (18+, exigido pelos testes). Instalador
      atualizado para o Node 22.22.0 LTS (o 20.x saiu de suporte em
      abril/2026).
  [5] Do node-firebird.bat: PATH do sistema relido do registro apos
      instalar o Node; npm tenta primeiro o cache local (--prefer-offline)
      e so depois baixa da internet, com verificacao pos-instalacao.
  [6] Arquivo de PID por porta (duas pastas/portas nao se atrapalham).
  Mantido da v5.29.3: QuickEdit desativado, auto-elevacao para instalar
  o Node, SHA256 do MSI, verificacoes de integridade com confirmacao,
  monitoramento do servidor e tecla 0 para encerrar.
```

### 5.29.3 (2026-09-21)

```text
Desativa o "Modo de Edicao Rapida" (QuickEdit) do
  console ao iniciar o servidor. Nesse modo, um simples clique na janela
  do cmd inicia uma selecao de texto que CONGELA a saida do Node (e o
  servidor trava, ex.: requisicoes da interface ficam "sincronizando")
  ate uma tecla ser pressionada. Sem o QuickEdit, clicar na janela nao
  trava mais nada. O efeito vale so para esta janela.
```

### 5.26.0 (2026-08-08)

```text
Passa a rodar as verificacoes de integridade
  (node -c, validar-client.js e node --test) automaticamente antes de
  iniciar o servidor; se alguma falhar, avisa e pede confirmacao em vez
  de abortar. estoque-engine.js deixou de ser tratado como obrigatorio
  (o motor vai embutido no consulta-estoque.js; o arquivo solto so e
  usado pela suite de testes). Corrigido o uso de errorlevel dentro de
  blocos ( ), onde a variavel era expandida antes do comando rodar e
  falhas de verificacao passavam despercebidas.
```

---

## consulta-estoque_test.js

_Suíte de testes_

### 2.34.0 (2026-12-30)

```text
Testes do aviso de código não lido na leitura por foto.
```

### 2.33.0 (2026-12-30)

```text
Testes do giro da folha na leitura por foto.
```

### 2.32.0 (2026-12-30)

```text
Testes da engrenagem da porcentagem sobre o custo.
```

### 2.31.0 (2026-12-23)

```text
Teste dos códigos enviados à leitura por foto.
```

### 2.30.0 (2026-12-23)

```text
Testes das cores escolhidas na leitura por foto.
```

### 2.29.0 (2026-12-23)

```text
Teste das categorias e da ordem da lista da leitura por foto.
```

### 2.28.0 (2026-12-23)

```text
Testes do valor com ponto de milhar e dos inativos marcados com ATIVO = 1.
```

### 2.27.0 (2026-12-17)

```text
Testes da descoberta do banco sem preferência de nome, com nomes neutros.
- _ehArquivoFdb (qualquer nome de .fdb, aliases e outras extensões recusados),
  _pareceCopia (palavra inteira, sem falsos positivos e sem contar a pasta
  temporária do sistema), _compararLocais (sem indício de cópia, .ini ao lado,
  mais recente), _copiasPorUltimo (partição estável, sem descartar caminhos),
  _textoCitaBanco e _ehFalhaDeAutenticacao (erro de arquivo não é senha recusada).
- _pareceCopia também reconhece parênteses, colchetes e "testes" no plural.
- _buscarArquivosFdbLocais: aceita qualquer nome, ignora os bancos do Firebird,
  ordena, anota as pastas cujo .ini cita um banco, respeita o teto de 60
  arquivos (o desktop.ini não ocupa o teto e só 20 cópias entram na lista) e
  tolera pasta inexistente.
- _caminhosConhecidos (unidade replicada, UNC sem unidade, teto de 300),
  _extrairCompartilhamentos (saída do "net view" em inglês e em português, sem
  caracteres inválidos), _expandirPastas, _extrairUncDeAtalho (qualquer
  servidor, limites), _extrairBancosDeIni (linha gigante ignorada),
  _lerInisDoErp (servidores só de arquivo que cita .fdb, desktop.ini ignorado),
  _hostValidoParaRede, _primeiraCombinacaoQueAbre (host que recusa a senha não é
  testado de novo) e _bancoAutoSuspeito.
- As pastas temporárias criadas pelos testes são apagadas ao final (e sorteadas de
  novo se o nome sorteado lembrar uma cópia). 265 testes.
```

### 2.26.0 (2026-12-17)

```text
Testes do estoque de parada na conferência e do acréscimo sobre o custo.
- _paradaParaConferencia: chave pelo código do item (zeros à esquerda), primeira
  ocorrência, valores inválidos, entradas inesperadas e nomes como "constructor".
- _normalizarMargemCusto: 0 a 100, até 2 casas, vírgula, e os valores inválidos.
- Cálculo do valor pelo custo (8,90 vira 9,79 com 10%; 0, 100 e 12,5 por cento;
  valor inválido volta ao padrão), sincronização do acréscimo ao receber os dados
  e rota de configuração (erro 400 para valor inválido, vírgula aceita).
- Exemplos com "Vendedor N:". 240 testes.
```

### 2.25.0 (2026-12-17)

```text
Leitura por foto: testes do registro dos códigos digitados. Higienização dos
eventos (só campos conhecidos, imagem descartada, código só com dígitos, nome da
foto sem quebra de linha, posição, confiança e limites), gravação com sistema de
arquivos falso (uma linha JSON por ocorrência, troca de arquivo em 1 MB, fila de
gravações, falha de gravação, versões do leitor), rota POST /api/ocr-log com
corpo inválido e verificação do que a tela envia. Também: o código real da tela
que monta o registro roda num ambiente isolado com dados que nunca podem sair
(imagem, recorte, canvas), tamanho do pior lote contra o limite de 48 KB (com
nome de 3 bytes por caractere), chaves como __proto__ (inclusive o protótipo dos
objetos devolvidos), a ordem das gravações com atrasos diferentes, o registro de
um código que já estava na lista e a leitura recusada quando o aviso de
progresso lança erro (cancelar). 234 testes.
```

### 2.24.0 (2026-12-17)

```text
Modo Automático: testes dos separadores configuráveis. O padrão é igual ao anterior;
unidades válidas e inválidas; modelos prontos; quantidade ajustada à faixa;
configuração corrompida volta ao padrão; vendedor desligado (linha em branco, sem
acumular), item desligado e chave geral desligada; títulos e textos livres
intactos; convergência entre 8 configurações; teste aleatório de 1.500 casos com
semente fixa; emojis (um símbolo cada, tom de pele, seletor de variação, família,
bandeira), invisíveis, metades soltas de um emoji e a linha montada sempre
reconhecida; teste aleatório de 4.000 unidades com semente fixa;
_motivoUnidadeInvalida. 211 testes.
```

### 2.23.0 (2026-12-16)

```text
Modo Automático: testes dos novos separadores (linha de "▒" entre os pedidos e linha
de "↑↓" no fim de cada vendedor), da quebra de linha em 36 colunas com continuação
"+ ", de desfazer a quebra ao colar a saída de volta, da largura 0 (sem quebra), da
convergência com a saída antiga e da estabilidade (formatar de novo não muda nada).
Também cobrem o limite exato de 36 colunas, pedido com mais de 30 códigos, "A | B"
e "A | B | C" (inclusive com [NAO ENCONTRADO]), espaços irregulares, CR residual,
texto depois dos códigos, largura acima de 200, troca de largura (36 → 20 → 36) e um
teste aleatório de 2.000 casos com semente fixa. Os testes da linha em branco antes
do cabeçalho foram substituídos pelos do fecho do vendedor. A função
_juntarLinhasDaEntrada também é testada. 189 testes.
```

### 2.22.4 (2026-11-30)

```text
Modo Automático: testes da linha em branco antes do próximo cabeçalho (estabilidade ao
colar a saída de volta, sem duplicar, sem início nem fim, cabeçalho após cabeçalho,
texto e "Pedido 2:"). Expectativas do separador atualizadas. 174 testes.
```

### 2.22.3 (2026-11-30)

```text
Modo Automático: testes do cabeçalho de vendedor com número e do separador antes do
próximo vendedor. 170 testes.
```

### 2.22.2 (2026-11-30)

```text
Leitor por foto: dois testes de regressão. Sem a lista do banco, a leitura
segura não sai como "ok", nem na decisão de um código nem entre divisões
plausíveis. 167 testes.
```

### 2.22.1 (2026-11-25)

```text
Modo Automático: testes do separador só entre os pedidos do mesmo vendedor.
165 testes.
```

### 2.22.0 (2026-11-25)

```text
Modo Automático: separador depois de cada pedido; separadores colados de
volta não se repetem; reconhecimento das linhas separadoras. 164 testes.
```

### 2.21.0 (2026-11-19)

```text
Leitor por foto: dígito cortado pela borda da foto volta para o código
vizinho (e a leitura sem ele continua disponível); "Adicionar à lista"
avisa quando há caixas desmarcadas. 161 testes.
```

### 2.20.0 (2026-11-17)

```text
Leitor por foto: código lido com segurança mas fora do estoque vira
"confira" (não "não lido"); letra (H deitado) não é lida como número.
159 testes.
```

### 2.19.0 (2026-11-17)

```text
Testes das hipóteses de divisão do leitor por foto: a divisão que existe no
banco vence; duas leituras plausíveis que existem → confira. 157 testes.
```

### 2.18.0 (2026-11-17)

```text
Testes da leitura de códigos por foto (ocr-digitos.js): modelos completos,
rede reconhece "1" e "0", decisão por banco (ok, corrigido, "1" perdido no
começo, ilegível) e imagem em branco/inválida. 155 testes.
```

### 2.17.0 (2026-11-16)

```text
Testes do favicon direto da pasta (_escolherFavicon): prioridade das
extensões, tipo e nomes ignorados. 147 testes.
```

### 2.16.0 (2026-11-15)

```text
Testes do Modo Automático com linhas já preenchidas e vários pedidos por
linha ("|"): leitura dos códigos, divisão dos pedidos e conferência de
estoque. 145 testes.
```

### 2.15.0 (2026-11-14)

```text
Novo teste: nenhuma combinação do Combinar passa de valor + FAIXA_COMBINAR
(antes chegava a +R$80). 137 testes.
```

### 2.14.0 (2026-11-12)

```text
Títulos de testes sem nomes de terceiros (agora "ERP"). Os caminhos usados
como dados de teste da busca automática continuam iguais. 136 testes.
```

### 2.13.0 (2026-11-10)

```text
Testes do custo de compra (5.54): coluna CUSTOCOMPR detectada, CUSTO nas
  duas consultas (NULL sem a coluna), custo arredondado no item e na lista
  personalizada. 136 testes.
```

### 2.12.0 (2026-11-10)

```text
Removidos os testes do painel do executável (executavel/consola.js), que
  saiu do projeto junto com o .exe. 132 testes.
```

### 2.11.0 (2026-11-09)

```text
Testes da descoberta 5.52: só o arquivo do banco do ERP (padrao.fdb,
  exemplo.fdb e cópias offline recusados), caminhos sem aliases, nome do servidor em
  caminho UNC e em atalho .lnk (ANSI e UTF-16), banco local adotado sozinho
  marcado para nova busca e leitura de rede com prazo. 135 testes.
```

### 2.10.0 (2026-10-09)

```text
Testes da regra única do estoque mínimo (motor
  1.8.0): estoque igual ao mínimo recusado, mínimo + 1 aceito, estoque
  fracionado, repetição do mesmo código e Agrupar no limite exato.
```

### 2.9.0 (2026-10-08)

```text
Testes de limites de estoque (motor 1.7.0): caso
  mínimo do bug do DP (estoque 4 usado 5 vezes), 400 cenários aleatórios
  com consumo acumulado, estoque de parada e mínimo, mesmo código em duas
  posições do pool, e Combinar com estoque mínimo e proibidos.
```

### 2.8.0 (2026-10-06 15:00)

```text
Testes de _normalizarListaProibidos
  (estoque-engine.js 1.6.0): formato aceito preservado; vírgula, ponto e
  vírgula, "|", tab e JSON convertidos; decimal "1,5" preservado; aspas,
  espaços, vazios e repetidos tratados. Suíte cobre engine + servidor
  sem banco, sem porta e sem gravar arquivos.
```

### 2.7.0 (2026-10-05 22:30)

```text
Regressões do Agrupar e do Combinar
  (estoque-engine.js 1.5.0): a soma exata (par ou tripla) precisa vir
  primeiro mesmo quando dezenas de combinações "+R$1,00" aparecem antes
  na lista; resultados em ordem crescente de diferença; o Combinar não
  pode repetir o mesmo card. Suíte cobre engine + servidor sem
  banco, sem porta e sem gravar arquivos.
```

### 2.6.0 (2026-10-05 21:45)

```text
Ajuste ao padrão de fábrica do servidor
  (consulta-estoque.js 5.35.0): o teste de proibidos não depende mais de
  uma marca embutida — usa um termo configurado via _refazerProibidos(),
  como viria do config.json; novo teste garante a lista embutida vazia.
  Suíte cobre engine + servidor sem banco, sem porta e sem gravar
  arquivos (seguro para o .bat rodar a cada inicialização).
```

### 2.5.0 (2026-10-05 19:00)

```text
Cobertura do servidor (consulta-estoque.js
  5.34.0): helpers puros (config tolerante, sanitização/reconciliação da
  lista personalizada, SQL gerado, processamento de linhas, porta e
  origem local do encerramento), cópia embutida do engine idêntica ao
  arquivo e a orquestração de carregarItens() com um driver Firebird
  falso (lpConfiavel, mapa preservado em falha, recarga pendente).
  Roda sem banco, sem abrir porta e sem gravar arquivos — seguro para o
  .bat executar a cada inicialização.
```

### 2.4.0 (2026-10-05 17:30)

```text
Cobertura do servidor (consulta-estoque.js
  v5.33.0): helpers puros (config tolerante, sanitização/reconciliação da
  lista personalizada, SQL gerado, processamento de linhas), cópia
  embutida do engine idêntica ao arquivo, e a orquestração de
  carregarItens() com um driver Firebird falso (lpConfiavel, mapa
  preservado em falha, recarga pendente).
```

### 2.3.0 (2026-07-10)

```text
Testes de regressão para o bug "Agrupar não
  funcionava": encontrarGruposAsync voltou ao algoritmo comprovadamente
  estável (apenas pares e triplas, sem a fase de subset-sum/DP que se
  mostrou não confiável). describe() de regressão atualizado para
  também garantir que nenhum grupo retornado tem mais de 3 itens.
```

---

## ocr-digitos.js

_Leitor de códigos escritos à mão numa foto_

### 1.5.0 (2026-12-30)

```text
Um trecho de uma coluna que ficou sem leitura, mas tem tamanho de número, passa a
aparecer circulado como "não lido", em vez de sumir.
```

### 1.4.0 (2026-12-30)

```text
Folha deitada ou de cabeça para baixo é reconhecida pela leitura ruim na posição
original; o leitor compara as outras três posições numa amostra e lê a melhor.
As folhas já em pé são lidas como antes.
```

### 1.3.2 (2026-12-23)

```text
Leitura cortada, suspeita ou ilegível não é mais marcada como lida fora do
estoque: fica como leitura incerta.
```

### 1.3.1 (2026-11-30)

```text
Sem a lista de códigos do banco, nenhuma leitura sai como "lido com
segurança" (ok): no máximo "confira". Antes, a leitura confiante saía verde
sem conferência com o estoque, por exemplo enquanto o banco ainda carregava
(lista vazia). Com a lista do banco, a leitura não muda: saída idêntica em
916 leituras comparadas (4 fotos de amostra, 3 listas de códigos).
```

### 1.3.0 (2026-11-19)

```text
Dígitos encostados (ex.: "00" de 9007, "06" de 7606): cada glifo largo é
dividido em três pontos de corte diferentes (menos tinta, menos traços
cruzados e partes iguais) e fica a leitura mais segura; antes, o corte caía
dentro de um "0". Glifo bem mais largo que alto deixa de ser lido como um
dígito só (ex.: "65" escrito sem tirar a caneta). Dígito cortado pela borda
da foto (ex.: o "1" de 13019) volta para o código; o código fica sempre como
"confira" e, se o estoque não confirmar a leitura com ele, vale a leitura
sem ele. Em 10 fotos (837 códigos): de 97,6% para 99,3% lidos sozinhos,
nenhum código errado marcado como lido com segurança.
```

### 1.2.0 (2026-11-17)

```text
Leitura muito segura de um código que não está no estoque carregado (ex.:
estoque zero ou inativo) vira "confira" com o aviso "fora do estoque", em
vez de "não lido". Texto solto (letras) sem confirmação no estoque não vira
código.
```

### 1.1.0 (2026-11-17)

```text
Mais precisão e nenhum código esquecido:
  - Linhas das colunas tortas também são apagadas (caminho de tinta que pode
    desviar 1 pixel por linha), e dígitos nunca são juntados através de uma
    linha apagada (códigos de colunas vizinhas ficavam colados e sumiam).
  - Decisão por hipóteses: cada glifo largo pode ser 1, 2 ou 3 dígitos;
    todas as combinações são lidas e vence a leitura mais provável que
    existe no banco. Duas leituras plausíveis que existem → "confira".
  - Códigos escritos sem tirar a caneta (um glifo só, largo) e perto da
    borda da foto não são mais descartados; palavras com mais de 6 glifos
    são divididas no maior vão; código de 1–2 dígitos nunca sai "certo".
Medido em 3 fotos reais (266 códigos), cada folha com redes que não a
viram: 97,5% a 100% lidos sozinho, nenhum erro entre os "certos".
```

### 1.0.0 (2026-11-17)

```text
Primeira versão. 100% local e gratuita: separa a tinta azul do papel
(corrigindo sombra e iluminação), remove as linhas das colunas, as áreas
hachuradas e os traços longos, agrupa os dígitos em códigos e separa dígitos
encostados testando as divisões possíveis pela confiança da leitura. Cada
dígito é lido por duas redes neurais próprias (média das duas) e cada código
é conferido com o banco: leitura que existe sai "ok"; dígito em dúvida é
ajustado pelo código existente; "1" perdido no começo vira sugestão para
conferir; código perto de risco/hachura vira "confira"; o resto é "ilegível",
com a posição para ser circulado na foto. Sobras fora do papel são ignoradas.
Na folha de teste (102 códigos à mão): cerca de 93% lidos sozinho, nenhum
erro entre os marcados como "ok".
```

---

## ocr-digitos-modelos.js

_Redes neurais treinadas do leitor_

### 1.3.0 (2026-12-23)

```text
Ajuste fino com a caligrafia de mais folhas reais (cerca de 3.300 dígitos).
Em folhas não vistas no treino (797 códigos): sem o estoque, de 762 para 770
códigos lidos certo e de 42 para 33 leituras erradas; com o estoque simulado,
de 782 para 783, com menos itens para conferir (43 para 36).
```

### 1.2.0 (2026-11-17)

```text
Só números: as redes aprenderam letras (em pé e deitadas, 16 mil exemplos
gerados com fontes e deformados como escrita à mão) como "não é número".
Letras parecidas com números (O, I, S, Z, B, G, J, q, g) ficam de fora.
```

### 1.1.0 (2026-11-17)

```text
Redes ajustadas com a caligrafia de 3 folhas reais (1.127 dígitos rotulados,
com aumento), além do MNIST e das amostras sintéticas.
```

### 1.0.0 (2026-11-17)

```text
Primeira versão. Duas redes (conv 3×3 16 → conv 3×3 32 → densa 64 → 11
classes: 0–9 e "não é dígito"), treinadas com o MNIST aumentado (rotação,
inclinação, escala, espessura), "1" sintético em forma de "J", riscos e
rabiscos, e ajustadas com a caligrafia das listas da loja. Pesos em int8
(cerca de 150 KB no total).
```

---

## ferramentas/ocr/

_Scripts de treino do leitor_

### 1.2.0 (2026-11-17)

```text
Novo gerar_letras.py: exemplos de letras como classe "não é número".
```

### 1.1.0 (2026-11-17)

```text
rotular.js lê cada palavra com os modelos atuais e a alinha ao gabarito da
coluna por distância de edição (números riscados e textos são pulados).
```

### 1.0.0 (2026-11-17)

```text
Primeira versão: gerar.py (conjunto de treino), treinar.py e treinar_rede.py
(rede do zero), rotular.js e gerar_reais.py (dígitos reais de uma foto com
gabarito) e ajustar.py (ajuste fino). Não são usados no dia a dia.
```

---

## ferramentas/capturas/

_Scripts que refazem as capturas de tela e o banner do README_

### 1.0.1 (2026-12-23)

```text
O banco de exemplo responde à contagem da coluna de inativos.
```

### 1.0.0 (2026-12-18)

```text
Primeira versão. capturas.js copia o sistema para uma pasta temporária, inicia o
servidor com o banco simulado, tira as capturas de docs/screenshots/ no navegador
(Playwright) e encerra o servidor que iniciou. firebird-simulado.js é o banco de
exemplo (somente leitura, produtos fictícios), gerar-folha.js desenha a folha de
exemplo com traços sintéticos e banner.js/banner.html geram o banner de
docs/branding/ com a saída real do Modo Automático. O capturas.js só roda com a
porta livre, confere que o servidor devolve apenas os produtos de exemplo e só
publica as imagens se o servidor dele continuar vivo até o fim. Não fazem parte do sistema da
loja e nunca usam fotos ou dados reais.
```

---

## validar-client.js

_Validador do JavaScript da interface_

### 1.0.1 (2026-12-23)

```text
Mensagens com o plural certo.
```

### 1.0.0 (2026-08-08)

```text
Primeira versão. Valida a sintaxe do JavaScript
  client-side embutido no HTML de consulta-estoque.js, que `node -c` e
  `node --test` não alcançam por estar dentro de um template literal.
```

---

## node-firebird.bat

_Instalador avulso do Node.js e do node-firebird_

### 1.1.3 (2026-11-13)

```text
Título padrão da janela: "Consulta de Estoque" (nome formal do sistema).
```

### 1.1.2 (2026-11-12)

```text
Título padrão da janela corrigido para "Consulta Estoque". Sem menções a
outros projetos no cabeçalho.
```

### 1.1.1 (2026-08-08 05:10)

```text
Quebras de linha convertidas para
 CRLF, a convencao correta do Windows. Estes arquivos estavam com LF
 puro; funcionavam porque so' usam "goto", mas "call :label" quebra
 nesse formato. Padronizado
 em todo o projeto para evitar a armadilha em edicoes futuras.
 Se for editar, use um editor que preserve CRLF.
```

---

## .claude/agents/executor.md

_Agente para tarefas pequenas (Haiku)_

### 1.0.0 (2026-11-30)

```text
Primeira versão. Faz só a tarefa pedida; se o pedido for ambíguo, para e pergunta
antes de alterar qualquer coisa; ao terminar, informa o que mudou e o que faltou.
```

---

## .claude/agents/revisor.md

_Agente revisor, somente leitura (Sonnet)_

### 1.0.0 (2026-11-30)

```text
Primeira versão. Revisa o trabalho feito por outros agentes apenas lendo os
arquivos: compara com o pedido original, procura bugs, casos de borda e testes
faltando, e informa caminho, linha e gravidade de cada problema.
```

---

## .claude/skills/verificar/SKILL.md

_Roteiro de verificação antes de entregar_

### 1.0.0 (2026-11-30)

```text
Primeira versão. Antes de dar uma tarefa por concluída: roda os testes e o lint
(ou diz que não há), relê cada arquivo alterado contra o pedido, corrige a causa
de qualquer falha e só então entrega, com o resumo do que foi conferido.
```

---

## docs/branding/

_Banner e ícone do README_

### 1.0.0 (2026-12-18)

```text
Primeira versão. O banner (banner.png) e o ícone (icon.svg) do topo do README,
com o cartão do banner montado a partir da saída real do Modo Automático (gerado
por ferramentas/capturas/banner.js). Não fazem parte do sistema da loja e não usam
nomes de pessoas, lojas ou marcas.
```

---

## docs/screenshots/

_Capturas de tela do README, com dados de exemplo_

### 1.0.0 (2026-12-18)

```text
Primeira versão. Capturas da tela principal, de Agrupar, de Combinar, do Modo
Automático (resultado e separadores), da lista personalizada, das Configurações,
da leitura por foto (revisão e zoom) e da tela estreita. Feitas no navegador com
um Firebird simulado (ferramentas/capturas/capturas.js): produtos e vendedores
fictícios e uma folha de exemplo desenhada só para o README (nenhuma foto real).
Não fazem parte do sistema da loja.
```

---

## executavel/construir.js

_Gerador do executável único para Windows_

### Removido (2026-11-10)

```text
Removido junto com o executável (fora do escopo deste projeto). Também saiu
  o workflow .github/workflows/gerar-executavel.yml.
```

### 1.0.0 (2026-11-09)

```text
Primeira versão. Gera o executável único do Consulta Estoque com o Node
SEA (Single Executable Application): consulta-estoque.js + node-firebird
empacotados com o esbuild num só script, injetado no node.exe oficial
(baixado do nodejs.org e conferido pelo SHA-256 publicado). Alvos:
Windows 64 bits e 32 bits; linux-x64 opcional, para teste. Propriedades
do arquivo (nome, versão, autor) gravadas com o resedit.
```

---

## executavel/gerar-executavel.bat

_Gera os executáveis com dois cliques_

### Removido (2026-11-10)

```text
Removido junto com o executável (fora do escopo deste projeto). Também saiu
  o workflow .github/workflows/gerar-executavel.yml.
```

### 1.0.0 (2026-11-09)

```text
Primeira versao. Gera os executaveis do Consulta Estoque com dois cliques,
sem comandos: baixa um Node.js portatil (so na primeira vez, dentro desta
pasta, sem instalar nada no Windows e sem administrador; SHA-256
conferido), instala as ferramentas de construcao, gera os .exe de 64 e 32
bits e abre a pasta com o resultado.
```

---

## executavel/consola.js

_Painel do executável (menu e modo sempre ativo)_

### Removido (2026-11-10)

```text
Removido junto com o executável (fora do escopo deste projeto). Também saiu
  o workflow .github/workflows/gerar-executavel.yml.
```

### 1.0.0 (2026-11-09)

```text
Primeira versão. Menu interativo no console do .exe (navegador, pasta de
dados, atualizar, ver mensagens, alterar porta) e o modo sempre ativo,
protegido por um código do usuário: inicia com o Windows, um guardião
reabre o servidor se cair, e fechar a janela sem o código apenas a
minimiza. Continua encerrável pelo Gerenciador de Tarefas e pelo código;
o guardião nunca se reergue sozinho e para quando o código desliga o
modo. Não bloqueia o sistema nem se esconde.
```
