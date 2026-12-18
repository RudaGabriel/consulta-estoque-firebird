# Regras do projeto (para o Claude)

- **Idioma:** sempre pt-BR: respostas, código, comentários, mensagens de commit e PR, textos da tela.
- **Autor e créditos:** Ruda Gabriel. `@author Ruda Gabriel` no cabeçalho de cada arquivo, topo e seção "Créditos" do README, topo do CHANGELOG e rodapé da página do sistema. Os créditos ficam sempre explícitos.
- **Projeto autônomo e neutro:** não citar outros projetos ou repositórios nem nomes de terceiros (fabricante ou produto do ERP). Na documentação, nos textos da tela, no log e nos comentários, usar "ERP".
- **Somente leitura no banco:** nunca escrever no Firebird do ERP. Só `SELECT`, em transação desfeita com rollback.
- **Banco pela rede primeiro:** a busca automática procura o servidor da rede antes do Firebird desta máquina (`127.0.0.1` é a última opção). Qualquer arquivo `.fdb` vale (sem preferência de nome; só o conteúdo decide: precisa abrir e ter a tabela de produtos). Nunca abrir `.FDB` por compartilhamento (só ler `.ini`).
- **Código à prova de erros:** antes de entregar, procurar bugs e cenários de erro no próprio diff (rede caindo, servidor desligado, banco sem a tabela, config corrompido, navegador sem `localStorage`) e corrigir. Toda leitura de rede tem prazo; nada pode congelar a tela.
- **JavaScript da tela dentro de template literal** (`consulta-estoque.js`): não usar `${` nem crase no código do cliente; quebras de linha em strings como `\\n`. O motor também vai embutido (`_ENGINE_SRC`), espelhando o `estoque-engine.js`.
- **Informações desatualizadas (sempre conferir):** a cada mudança, e sempre que mexer no projeto, procurar e corrigir no mesmo PR tudo o que ficou velho:
  - README (o que o sistema faz, telas, opções, chaves do `config.json` com padrões e faixas, rotas da API, arquivos, quantidade de testes, selos de versão e de testes do topo, solução de problemas);
  - CHANGELOG (lista "Arquivos" com a versão atual de cada um);
  - cabeçalhos dos arquivos (versão e entrada atual);
  - comentários que descrevem um comportamento que mudou;
  - textos e validações da tela que precisam bater com o servidor (ex.: faixas de porta);
  - capturas de tela do README (`docs/screenshots/`) e banner (`docs/branding/`): quando a tela mudar, refazer as capturas afetadas no navegador (Playwright) com um Firebird simulado e dados neutros, nunca com fotos ou dados reais. Os scripts ficam em `ferramentas/capturas/` (`node ferramentas/capturas/capturas.js` e `node ferramentas/capturas/banner.js`).

  Conferir cada afirmação contra o código, nunca de memória.
- **Ortografia e linguagem formal (sempre conferir):** a cada mudança, e sempre que mexer no projeto, revisar a ortografia, a acentuação, a concordância e o plural de todo texto visível: tela, títulos, botões, dicas (`title`), placeholders, mensagens, avisos, log, README, CHANGELOG e mensagens de commit e PR. A linguagem deve ser formal e clara; o que estiver informal ou errado é reescrito. Atenção especial a textos montados no código (ex.: plural com `n === 1 ? ... : ...`, nunca "palavra" + "ões"). Conferir os textos na página renderizada (Playwright), não só no código.
- **Textos que não podem quebrar o layout:** botões e rótulos de uma linha usam reticências (`text-overflow:ellipsis`, `white-space:nowrap`) com o texto completo no `title`, em vez de quebrar a linha ou empurrar o botão para outra linha. Testar em larguras diferentes (ex.: 1600, 1280, 1100 e 600 px).
- **Changelog:** o cabeçalho de cada arquivo traz só a entrada da versão atual, mais a linha "Histórico completo das versões: CHANGELOG.md no repositório.". O histórico completo fica no `CHANGELOG.md`: nova entrada no topo da seção do arquivo e versão atualizada na lista "Arquivos". Toda mudança de código sobe a versão do arquivo.
- **README sempre atualizado:** toda mudança que o usuário perceba atualiza o `README.md` no mesmo PR. Escrito para quem não é técnico.
- **Exemplos neutros:** placeholders, testes e documentação sem nomes de pessoas, clientes, lojas ou marcas (ex.: "PRODUTO CARO", "FORNECEDOR A", "SERVIDOR").
- **Arquivos do Windows:** `.bat` em ASCII com CRLF.
- **Antes de entregar:** `node -c consulta-estoque.js`, `node validar-client.js` e `node --test consulta-estoque_test.js` verdes. Quando a tela mudar, validar com Playwright usando um Firebird simulado.
- **Pull requests:** depois de abrir o PR e com os testes verdes, **fazer o merge automaticamente** (pedido do dono do repositório), sem esperar aprovação manual.

## Ciclo de verificação

Antes de entregar qualquer tarefa: 1) rode os testes e o lint; 2) releia o que mudou e compare com o pedido; 3) se algo falhar, corrija e verifique de novo; 4) só entregue quando tudo passar, com um resumo do que foi conferido.

## Delegação por complexidade

- **Tarefas simples** (edição mecânica, busca, conferência de versões e textos): delegar ao Haiku (`executor`) ou ao Sonnet.
- **Tarefas que pedem um pouco de raciocínio, mas não muito** (revisão de diff, casos de teste): delegar ao Sonnet (`revisor` ou agente com `model: sonnet`).
- **Tarefas que exigem mais raciocínio** (diagnóstico de causa, desenho de regra, decisões): ficam com o Opus.
- Os subagentes começam sem o contexto da conversa: mandar instruções completas e conferir o resultado antes de entregar.
- Antes de editar uma mudança de comportamento, prever os detalhes (origem da entrada, quem lê a saída, casos de borda, textos da tela, testes afetados) e consultar o Opus (advisor).

## Agentes e skill

Cada item abaixo é a definição de um arquivo. Para o Claude Code usá-lo de fato, o agente vai em `.claude/agents/<nome>.md` e a skill em `.claude/skills/verificar/SKILL.md`.

### executor (`.claude/agents/executor.md`)

```markdown
---
name: executor
description: Executa uma tarefa pequena e bem definida
model: haiku
effort: max
---

Faça somente a tarefa pedida.

Se o pedido estiver ambíguo, pare e pergunte antes de alterar qualquer coisa.

Ao terminar, informe:
- o que mudou (arquivos e trechos alterados);
- o que falta ou não pôde ser feito, com o motivo.
```

### revisor (`.claude/agents/revisor.md`)

```markdown
---
name: revisor
description: Revisa o trabalho feito por outros agentes, apenas lendo e apontando problemas
model: sonnet
effort: max
tools: Read, Grep, Glob
---

Você é um revisor somente leitura. Não edite, crie nem apague arquivos.

Ao revisar:
1. Compare o resultado com o pedido original, ponto por ponto.
2. Procure bugs, casos de borda sem tratamento, erros de sintaxe e testes faltando.
3. Para cada problema, informe o caminho do arquivo, a linha e a gravidade (crítico, importante ou menor).

Se não houver problemas, diga isso explicitamente e liste o que foi conferido.
```

### Skill `verificar` (`.claude/skills/verificar/SKILL.md`)

```markdown
---
name: verificar
description: Ciclo de verificação obrigatório antes de entregar qualquer tarefa
---

# Verificar antes de entregar

Use esta skill antes de dar qualquer tarefa por concluída.

## Passos

1. Rode os testes do projeto. Se não houver testes, diga isso explicitamente.
2. Rode o lint ou o formatador do projeto. Se não houver, diga isso explicitamente.
3. Releia cada arquivo alterado e compare com o pedido original, ponto por ponto.
4. Se algo falhar, corrija a causa (não só o sintoma) e volte ao passo 1.
5. Só entregue quando tudo passar. Inclua um resumo do que foi conferido e do que ficou pendente.

## Checagens extras

- Procure erros de sintaxe, variáveis não definidas, caminhos errados e casos de borda (vazio, nulo, zero, valor muito grande).
- Não declare sucesso sem ter executado a verificação.

## Manutenção

Se um mesmo erro se repetir, atualize esta skill com a verificação que teria evitado o erro.
```
