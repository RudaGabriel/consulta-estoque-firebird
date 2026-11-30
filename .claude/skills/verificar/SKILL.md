---
name: verificar
description: Ciclo de verificação obrigatório antes de entregar qualquer tarefa
---

<!--
  @author Ruda Gabriel
  @version 1.0.0
  Histórico completo das versões: CHANGELOG.md no repositório.
-->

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
