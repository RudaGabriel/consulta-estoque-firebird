"use strict";

/**
 * consulta-estoque_test.js
 *
 * @author Ruda Gabriel
 *
 * @version 2.34.0
 * @changelog
 *   2.34.0 - 2026-12-30 - Testes do aviso de código não lido na leitura por foto.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * EXECUÇÃO:
 *   node --test consulta-estoque_test.js
 *   (Node.js >= 18, sem dependências externas)
 *
 * MANUTENÇÃO FUTURA:
 *   - Nova constante no engine   → não precisa mexer aqui (é re-exportada)
 *   - Novo algoritmo no engine   → adicione um describe() abaixo
 *   - Mudança de comportamento   → atualize os asserts do describe correspondente
 *   - Mudança de assinatura      → o teste vai falhar e indicar exatamente onde
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

// Importação direta — mesma fonte usada pelo servidor no HTML.
// Nenhum stub necessário: o engine é puro (sem DOM, sem globais obrigatórios).
const engine = require("./estoque-engine.js");
const {
    FLOAT_EPS, FAIXA_COMBINAR, FAIXA_EXCEDENTE_LP, PRECO_SENTINEL_ZERADO, MAX_COMBINAR_RESULTADOS,
    _qtdMaximaDisponivel, _grupoRespeitaLimites,
    _autoEncontrarMelhor, _autoEncontrarMelhorComRepeticao,
    _ehProibidoCliente, _validarResultadoPadrao, _validarResultadoLista,
    _formatarCodigosCompactado, _diffTermosFaltantes, _itemBateAlgumTermo, _termosSemMatch,
    encontrarGruposAsync, encontrarCombinacoesComRepeticaoAsync,
    _normalizarListaProibidos
} = engine;

// ── Helpers ───────────────────────────────────────────────────────────────────
function item(codigo, preco, estoque, descricao) {
    return {
        codigo,
        preco,
        estoque,
        descricao: descricao || "PRODUTO " + codigo,
        _codUp:    String(codigo).toUpperCase(),
        _descUp:   (descricao || "PRODUTO " + codigo).toUpperCase(),
        _barUp:    "",
        usado:     false
    };
}

// Proibidos reais do sistema (passados explicitamente — sem ler globais)
const PROIBIDOS = ["CARTAO", "CREDITO", "DEBITO", "CHEQUE", "DINHEIRO"];

// ── 1. Constantes exportadas ──────────────────────────────────────────────────
describe("constantes exportadas", () => {
    test("FLOAT_EPS é 0.005", () => { assert.equal(FLOAT_EPS, 0.005); });
    test("FAIXA_COMBINAR é 40", () => { assert.equal(FAIXA_COMBINAR, 40); });
    test("FAIXA_EXCEDENTE_LP é 99999", () => { assert.equal(FAIXA_EXCEDENTE_LP, 99999); });
    test("PRECO_SENTINEL_ZERADO é 0.01", () => { assert.equal(PRECO_SENTINEL_ZERADO, 0.01); });
    test("MAX_COMBINAR_RESULTADOS é 20", () => { assert.equal(MAX_COMBINAR_RESULTADOS, 20); });
});

// ── 2. _qtdMaximaDisponivel ───────────────────────────────────────────────────
describe("_qtdMaximaDisponivel", () => {
    test("sem usos e sem parada retorna estoque inteiro", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {}, {}), 20));

    test("desconta usos acumulados", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {A:5}, {}), 15));

    test("respeita estoque de parada", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {}, {A:8}), 12));

    test("respeita pisoPadrao quando não há parada específica", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {}, {}, 5), 15));

    test("0 absoluto: parada negativa não libera mais que o restante real", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {A:18}, {A:-50}), 2));

    test("0 absoluto: pisoPadrao negativo não libera mais que o restante real", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,20), {A:18}, {}, -100), 2));

    test("0 absoluto: estoque bruto negativo retorna 0", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,-3), {}, {}), 0));

    test("retorna 0 quando usos esgotam o estoque", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,10), {A:10}, {}), 0));

    test("retorna 0 (não negativo) quando usos ultrapassam o estoque", () =>
        assert.equal(_qtdMaximaDisponivel(item("A",10,10), {A:15}, {}), 0));

    test("item null retorna 0", () =>
        assert.equal(_qtdMaximaDisponivel(null, {}, {}), 0));
});

// ── 3. _grupoRespeitaLimites ──────────────────────────────────────────────────
describe("_grupoRespeitaLimites", () => {
    test("grupo vazio passa", () =>
        assert.ok(_grupoRespeitaLimites([], {}, {})));

    test("2 usos de item com estoque 5 passa", () => {
        const it = item("A",10,5);
        assert.ok(_grupoRespeitaLimites([it,it], {}, {}));
    });

    test("6 usos de item com estoque 5 não passa", () => {
        const it = item("A",10,5);
        assert.ok(!_grupoRespeitaLimites([it,it,it,it,it,it], {}, {}));
    });

    test("respeita usos acumulados externos", () => {
        const it = item("A",10,5);
        assert.ok(!_grupoRespeitaLimites([it,it,it], {A:3}, {}));
    });
});

// ── 4. _autoEncontrarMelhor (sem repetição) ───────────────────────────────────
describe("_autoEncontrarMelhor (sem repetição)", () => {
    test("encontra item exato", () => {
        const r = _autoEncontrarMelhor([item("A",50,10), item("B",100,5)], 50, 0);
        assert.ok(r && r.itens[0].codigo === "A" && r.diff === 0);
    });

    test("retorna null quando nada cabe na faixa", () =>
        assert.equal(_autoEncontrarMelhor([item("A",200,10)], 50, 0), null));

    test("retorna null para pool vazio", () =>
        assert.equal(_autoEncontrarMelhor([], 50, 0), null));

    test("encontra par exato", () => {
        const r = _autoEncontrarMelhor([item("A",30,10), item("B",20,10)], 50, 0);
        assert.ok(r && Math.abs(r.soma - 50) < 0.01);
    });
});

// ── 5. _autoEncontrarMelhorComRepeticao ──────────────────────────────────────
describe("_autoEncontrarMelhorComRepeticao", () => {
    test("3×16,90 ≈ 50,70 (cobre valor 50 com repetição)", () => {
        const r = _autoEncontrarMelhorComRepeticao([item("A",16.90,20)], 50, 0, {}, null, 5);
        assert.ok(r && r.itens.length === 3 && r.soma > 49.99);
    });

    test("respeita pisoPadrao — sem unidade disponível retorna null", () => {
        // estoque=6, piso=5 → só 1 disponível; 1×16,90 não cobre 50
        const r = _autoEncontrarMelhorComRepeticao([item("A",16.90,6)], 50, 0, {}, null, 5);
        assert.equal(r, null);
    });

    test("menor excedente com faixa generosa (2×71=142, diff=42)", () => {
        const r = _autoEncontrarMelhorComRepeticao([item("P71",71,100)], 100, 99999, {}, {});
        assert.ok(r && r.soma === 142 && r.diff === 42);
    });

    test("pool vazio retorna null", () =>
        assert.equal(_autoEncontrarMelhorComRepeticao([], 50, 40, {}, {}), null));

    test("valor zero retorna null", () =>
        assert.equal(_autoEncontrarMelhorComRepeticao([item("A",10,5)], 0, 0, {}, {}), null));
});

// ── 6. _ehProibidoCliente ────────────────────────────────────────────────────
describe("_ehProibidoCliente", () => {
    test("detecta termo proibido embutido", () =>
        assert.ok(_ehProibidoCliente("VALE CARTAO PRESENTE", PROIBIDOS)));

    test("descrição normal não é proibida", () =>
        assert.ok(!_ehProibidoCliente("ARROZ TIPO 1 5KG", PROIBIDOS)));

    test("descricao null retorna false", () =>
        assert.ok(!_ehProibidoCliente(null, PROIBIDOS)));

    test("detecção case-insensitive (sem acento — dado real do ERP)", () =>
        assert.ok(_ehProibidoCliente("vale cartao credito", PROIBIDOS)));

    test("acento diferente NÃO bate (Firebird Win1252 não normaliza) — comportamento documentado", () =>
        assert.ok(!_ehProibidoCliente("vale cartão crédito", PROIBIDOS)));

    test("proibido extra passado explicitamente", () =>
        assert.ok(_ehProibidoCliente("PAGUE MENOS", [], ["PAGUE"])));
});

// ── 7. _validarResultadoPadrao ────────────────────────────────────────────────
describe("_validarResultadoPadrao", () => {
    test("passa resultado válido", () => {
        const r = { itens: [item("A",10,20,"PRODUTO NORMAL")] };
        assert.ok(_validarResultadoPadrao(r, 5, null, null, PROIBIDOS));
    });

    test("rejeita item abaixo do estoque mínimo", () => {
        const r = { itens: [item("A",10,3,"PRODUTO NORMAL")] };
        assert.equal(_validarResultadoPadrao(r, 5, null, null, PROIBIDOS), null);
    });

    test("rejeita item proibido", () => {
        const r = { itens: [item("A",10,20,"CARTAO DE CREDITO")] };
        assert.equal(_validarResultadoPadrao(r, 0, null, null, PROIBIDOS), null);
    });

    test("código 'constructor' não causa prototype collision", () => {
        const r = { itens: [item("constructor",10,20,"NORMAL")] };
        assert.ok(_validarResultadoPadrao(r, 0, null, null, []));
    });

    test("rejeita duplicata sem permissão de repetição", () => {
        const it = item("A",10,20,"NORMAL");
        assert.equal(_validarResultadoPadrao({ itens:[it,it] }, 0, null, null, []), null);
    });

    test("aceita duplicata quando usosAcumulados é fornecido (modo reaproveitamento)", () => {
        const it = item("A",10,20,"NORMAL");
        assert.ok(_validarResultadoPadrao({ itens:[it,it] }, 0, {}, 0, []));
    });
});

// ── 8. _validarResultadoLista ─────────────────────────────────────────────────
describe("_validarResultadoLista", () => {
    test("passa combinação que respeita os limites", () => {
        const it = item("A",10,20);
        assert.ok(_validarResultadoLista({ itens:[it,it] }, {}, {}));
    });

    test("rejeita quando usos esgotam o estoque de parada", () => {
        const it = item("A",10,5);
        assert.equal(_validarResultadoLista({ itens:[it] }, {A:5}, {}), null);
    });

    test("resultado null retorna null", () =>
        assert.equal(_validarResultadoLista(null, {}, {}), null));
});

// ── 9. _formatarCodigosCompactado ─────────────────────────────────────────────
describe("_formatarCodigosCompactado", () => {
    test("item único sem repetição retorna só o código", () =>
        assert.equal(_formatarCodigosCompactado([item("08395",10,5)]), "08395"));

    test("dois itens distintos separados por espaço", () => {
        const r = _formatarCodigosCompactado([item("A",10,5), item("B",20,5)]);
        assert.ok(r.includes("A") && r.includes("B"));
    });

    test("item repetido compactado com multiplicador", () => {
        const it = item("A",10,5);
        const r  = _formatarCodigosCompactado([it,it,it]);
        assert.ok(r.startsWith("3*"), "esperado '3*A', recebido: " + r);
    });
});

// ── 10. Busca personalizada (multi-termo) ─────────────────────────────────────
describe("busca personalizada — _itemBateAlgumTermo, _termosSemMatch, _diffTermosFaltantes", () => {
    const catalogo = [
        item("08395", 10, 5, "ARROZ TIPO 1 5KG"),
        item("00123", 20, 3, "FEIJAO PRETO 1KG"),
        item("99999", 30, 2, "ACUCAR CRISTAL")
    ];

    test("bate por código exato", () =>
        assert.ok(_itemBateAlgumTermo(catalogo[0], ["08395"])));

    test("bate por parte da descrição (case-insensitive — _descUp já em caixa alta)", () =>
        assert.ok(_itemBateAlgumTermo(catalogo[0], ["ARROZ"])));

    test("não bate com termo inexistente", () =>
        assert.ok(!_itemBateAlgumTermo(catalogo[0], ["NAOEXISTE"])));

    test("_termosSemMatch com catálogo explícito retorna só os faltantes", () => {
        const faltam = _termosSemMatch(["08395","FEIJAO","NAOEXISTE"], catalogo);
        assert.deepEqual(faltam, ["NAOEXISTE"]);
    });

    test("_termosSemMatch sem catálogo (array vazio) retorna todos os termos", () => {
        const faltam = _termosSemMatch(["08395"], []);
        assert.deepEqual(faltam, ["08395"]);
    });

    test("_diffTermosFaltantes reusa Set sem re-varrer o catálogo", () => {
        const encontrados = new Set(["08395","FEIJAO"]);
        const faltam = _diffTermosFaltantes(["08395","FEIJAO","NAOEXISTE"], encontrados);
        assert.deepEqual(faltam, ["NAOEXISTE"]);
    });

    test("_diffTermosFaltantes sem Set retorna todos os termos (fallback)", () => {
        const faltam = _diffTermosFaltantes(["A","B"], null);
        assert.deepEqual(faltam, ["A","B"]);
    });
});

// ── 11. encontrarGruposAsync ──────────────────────────────────────────────────
describe("encontrarGruposAsync", () => {
    test("encontra par que soma ao valor-alvo", (_, done) => {
        const pool = [item("A",30,10), item("B",20,10)];
        encontrarGruposAsync(pool, 50, function(grupos) {
            try {
                assert.ok(grupos.length > 0);
                const par = grupos.find(g => g.itens.length === 2);
                assert.ok(par && Math.abs(par.soma - 50) < 0.01);
                done();
            } catch(e) { done(e); }
        });
    });

    test("retorna array vazio para pool vazio", (_, done) => {
        encontrarGruposAsync([], 50, function(grupos) {
            try { assert.deepEqual(grupos, []); done(); }
            catch(e) { done(e); }
        });
    });

    test("guard de geração descarta resultado de busca obsoleta", (_, done) => {
        const gen  = { valor: 0 };
        const pool = [item("A",25,10), item("B",25,10)];
        let chamado = false;
        encontrarGruposAsync(pool, 50, function() { chamado = true; }, gen);
        // Incrementa imediatamente — simula nova busca iniciada antes da anterior terminar
        gen.valor++;
        setTimeout(function() {
            try { assert.ok(!chamado, "onDone não deveria ser chamado quando geração foi invalidada"); done(); }
            catch(e) { done(e); }
        }, 200);
    });
});

// ── 12. encontrarCombinacoesComRepeticaoAsync ─────────────────────────────────
describe("encontrarCombinacoesComRepeticaoAsync", () => {
    test("soma EXATA aparece primeiro mesmo com o par exato no fim da lista", (_, done) => {
        // Bug real: a busca só enxergava os 30 primeiros itens da lista.
        const itens = [];
        for (let i = 0; i < 40; i++) itens.push(item("A" + i, 50.5, 100 - i));
        itens.push(item("X", 60, 5), item("Y", 40, 5));
        encontrarCombinacoesComRepeticaoAsync(itens, 100, function(combos) {
            try {
                assert.equal(combos[0].diff, 0);
                assert.deepEqual(combos[0].itens.map(i => i.codigo).sort(), ["X", "Y"]);
                done();
            } catch (e) { done(e); }
        }, {});
    });

    test("não repete o mesmo card (combinação idêntica)", (_, done) => {
        const itens = [];
        for (let i = 0; i < 40; i++) itens.push(item("A" + i, 50.5, 100 - i));
        encontrarCombinacoesComRepeticaoAsync(itens, 100, function(combos) {
            try {
                const assin = combos.map(c => c.itens.map(i => i.codigo).sort().join("|"));
                assert.equal(new Set(assin).size, assin.length, "há cards repetidos");
                done();
            } catch (e) { done(e); }
        }, {});
    });

    test("encontra combinações com repetição", (_, done) => {
        const pool = [item("A",50,10), item("B",33,10)];
        encontrarCombinacoesComRepeticaoAsync(pool, 100, function(combos) {
            try {
                assert.ok(combos.length > 0);
                combos.forEach(c => assert.ok(c.soma >= 100 - 0.01 && c.soma <= 140));
                done();
            } catch(e) { done(e); }
        }, { estoqueMinimo: 0 });
    });

    test("retorna array vazio para pool vazio", (_, done) => {
        encontrarCombinacoesComRepeticaoAsync([], 100, function(combos) {
            try { assert.deepEqual(combos, []); done(); }
            catch(e) { done(e); }
        });
    });

    test("respeita estoqueMinimo — sem unidade disponível retorna zero combinações", (_, done) => {
        const it = item("A",16.90,6); // estoque=6, piso=5 → só 1 disponível
        encontrarCombinacoesComRepeticaoAsync([it], 50, function(combos) {
            try {
                // 1×16,90 não cobre 50 → nenhuma combinação
                assert.equal(combos.length, 0);
                done();
            } catch(e) { done(e); }
        }, { estoqueMinimo: 5 });
    });

    test("nenhuma combinação passa de valor + FAIXA_COMBINAR (antes chegava a +R$80)", (_, done) => {
        // Poucos produtos e nenhuma soma exata: antes apareciam cards acima de +R$40.
        const precos = [26.25, 38.22, 52.5, 65.94, 84, 100.59, 115.5, 132.93, 147, 171.78, 189, 209.79, 252, 284.55, 120, 60];
        const pool = precos.map((p, i) => item("P" + i, p, 50));
        encontrarCombinacoesComRepeticaoAsync(pool, 200, function(combos) {
            try {
                assert.ok(combos.length > 0, "deveria achar ao menos 1 combinação");
                combos.forEach(c => {
                    assert.ok(c.soma >= 200 - 0.01, "abaixo do valor: " + c.soma);
                    assert.ok(c.soma <= 200 + FAIXA_COMBINAR + 0.01, "acima da faixa: " + c.soma);
                });
                done();
            } catch (e) { done(e); }
        }, { estoqueMinimo: 0 });
    });

    test("callback onStatus é chamado durante o cálculo", (_, done) => {
        const pool = [item("A",50,5)];
        const mensagens = [];
        encontrarCombinacoesComRepeticaoAsync(pool, 50, function() {
            try { assert.ok(mensagens.length > 0); done(); }
            catch(e) { done(e); }
        }, { estoqueMinimo: 0, onStatus: function(msg) { mensagens.push(msg); } });
    });
});

// ── 13b. Modo Automático: linhas já preenchidas e vários pedidos ───────────────
describe("Modo Automático — conferência de linhas já preenchidas", () => {
    const eng = require("./estoque-engine.js");
    const TAB = "\t";
    test("_lerTokenCodigo lê quantidade, código e preço", () => {
        assert.deepEqual(eng._lerTokenCodigo("3*08395(R$29,70)"), { cod: "08395", qtd: 3, preco: 29.7 });
        assert.deepEqual(eng._lerTokenCodigo("08395"), { cod: "08395", qtd: 1, preco: null });
        assert.equal(eng._lerTokenCodigo("CREDITO"), null);
        assert.equal(eng._lerTokenCodigo("222,00"), null);
    });
    // ── Separadores, quebra de linha e formato da saída ────────────────────────────
    const P = "▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒";   // entre pedidos do mesmo vendedor (36 caracteres)
    const V = "↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓";   // fecha o bloco de cada vendedor (36 caracteres)
    const T = "\t";
    test("separadores têm 36 caracteres cada um e são reconhecidos como separador", () => {
        // os dois têm o mesmo tamanho, igual à largura da quebra
        assert.equal(P.length, 36);
        assert.equal(V.length, 36);
        assert.equal(eng._larguraVisual(P), eng._larguraVisual(V));
        assert.equal(eng._larguraVisual(P), eng.LARGURA_SAIDA_PADRAO);
        assert.equal(eng.SEPARADOR_PEDIDOS, P);
        assert.equal(eng.SEPARADOR_VENDEDOR, V);
        assert.equal(eng.LARGURA_SAIDA_PADRAO, 36);
        assert.ok(eng._ehLinhaSeparadora(P));
        assert.ok(eng._ehLinhaSeparadora(V));
    });
    test("_ehLinhaSeparadora reconhece linhas só de símbolos (traços, ▒, ↑↓ e outros)", () => {
        ["-----", "=====", "- - - -", "______", "———", "  ───  ", "***", "...", "▒▒▒", "↑↓↑", "↑ ↓ ↑", P, V].forEach(l => assert.equal(eng._ehLinhaSeparadora(l), true, l));
        ["", "--", "▒▒", "↑↓", "#1", "10,00 PIX", "CLIENTE A:", "-- a --", "1---", "% 10", "+ 1234", "↑ 10", null, undefined].forEach(l => assert.equal(eng._ehLinhaSeparadora(l), false, String(l)));
    });
    test("_larguraVisual: o TAB avança até a próxima coluna múltipla de 8", () => {
        assert.equal(eng._larguraVisual(""), 0);
        assert.equal(eng._larguraVisual(null), 0);
        assert.equal(eng._larguraVisual("abc"), 3);
        assert.equal(eng._larguraVisual("\t"), 8);
        assert.equal(eng._larguraVisual("12345678\t"), 16);
        assert.equal(eng._larguraVisual("250,00\tCREDITO\t2770(R$9,79)"), 28);
    });
    test("_quebrarLinhaPedido: continuação com '+ ', código com preço nunca é partido", () => {
        assert.deepEqual(eng._quebrarLinhaPedido("250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", 36),
            ["250,00\tCREDITO\t2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)"]);
        // linha que cabe fica exatamente como está
        assert.deepEqual(eng._quebrarLinhaPedido("10,00\tPIX\t1234(R$10,00)", 36), ["10,00\tPIX\t1234(R$10,00)"]);
        // código sem preço: preenche a linha e o resto vai para a continuação
        assert.deepEqual(eng._quebrarLinhaPedido("1500,00\tCREDITO\t1234 5678 9999 4444 5555 6666", 36),
            ["1500,00\tCREDITO\t1234 5678 9999 4444", "+ 5555 6666"]);
        // sem TAB: a base e o primeiro código continuam separados por espaço
        assert.deepEqual(eng._quebrarLinhaPedido("250,00 CREDITO 2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", 36),
            ["250,00 CREDITO 2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)"]);
        // sempre ao menos um código na primeira linha, mesmo que passe da largura
        assert.deepEqual(eng._quebrarLinhaPedido("250,00\tCREDITO\t123456789012(R$1.234,56) 7(R$1,00)", 20),
            ["250,00\tCREDITO\t123456789012(R$1.234,56)", "+ 7(R$1,00)"]);
        // várias continuações
        assert.deepEqual(eng._quebrarLinhaPedido("5,00\tPIX\t111(R$1,00) 222(R$2,00) 333(R$3,00) 444(R$4,00) 555(R$5,00)", 30),
            ["5,00\tPIX\t111(R$1,00)", "+ 222(R$2,00) 333(R$3,00)", "+ 444(R$4,00) 555(R$5,00)"]);
    });
    test("_quebrarLinhaPedido: 'A | B' quebra cada parte e deixa o ' |' no fim da parte", () => {
        assert.deepEqual(eng._quebrarLinhaPedido("177,00\tCREDITO\t8415(R$33,00) 2*1234(R$20,00) | 23,00\tPIX\t5678(R$5,50)", 36),
            ["177,00\tCREDITO\t8415(R$33,00)", "+ 2*1234(R$20,00) |", "23,00\tPIX\t5678(R$5,50)"]);
        // cabe inteiro: fica em uma linha só
        assert.deepEqual(eng._quebrarLinhaPedido("177,00 CREDITO | 23,00 PIX", 36), ["177,00 CREDITO | 23,00 PIX"]);
        // cada parte cabe, mas a linha toda não: uma parte por linha
        assert.deepEqual(eng._quebrarLinhaPedido("177,00\tCREDITO\t8415(R$33,00) | 23,00\tPIX\t5678(R$5,50)", 36),
            ["177,00\tCREDITO\t8415(R$33,00) |", "23,00\tPIX\t5678(R$5,50)"]);
    });
    test("_quebrarLinhaPedido: não mexe em título, texto, pedido sem código, [NAO ENCONTRADO], vários grupos nem largura 0", () => {
        const longos = [
            "CLIENTE COM NOME MUITO LONGO PARA CABER NA LINHA:",
            "Entregar amanhã na loja do centro, falar com o gerente",
            "1234567890,00 PIX descrição muito longa do pedido sem nenhum código",
            "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)\t[NAO ENCONTRADO]",
            "222,00\tCREDITO\t2080(R$15,32) 2*11149(R$33,97)\t472(R$74,00)",
            "",
        ];
        longos.forEach(l => assert.deepEqual(eng._quebrarLinhaPedido(l, 36), [l], l));
        assert.deepEqual(eng._quebrarLinhaPedido("250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", 0),
            ["250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)"]);
        assert.deepEqual(eng._quebrarLinhaPedido(null, 36), [""]);
    });
    test("_juntarLinhasQuebradas desfaz a quebra e informa a linha de origem", () => {
        assert.deepEqual(eng._juntarLinhasQuebradas([
            "250,00\tCREDITO\t2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)", "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)"
        ]), {
            linhas: ["250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)"],
            origem: [0, 2, 3],
        });
        // várias continuações seguidas
        assert.deepEqual(eng._juntarLinhasQuebradas(["5,00\tPIX\t111", "+ 222 333", "+ 444"]).linhas, ["5,00\tPIX\t111 222 333 444"]);
        // "|" no fim da parte: junta com o pedido seguinte
        assert.deepEqual(eng._juntarLinhasQuebradas([
            "177,00\tCREDITO\t8415(R$33,00)", "+ 2*1234(R$20,00) |", "23,00\tPIX\t5678(R$5,50)"
        ]), { linhas: ["177,00\tCREDITO\t8415(R$33,00) 2*1234(R$20,00) | 23,00\tPIX\t5678(R$5,50)"], origem: [0] });
        assert.deepEqual(eng._juntarLinhasQuebradas(null), { linhas: [], origem: [] });
        assert.deepEqual(eng._juntarLinhasQuebradas([null, undefined]), { linhas: ["", ""], origem: [0, 1] });
    });
    test("_juntarLinhasQuebradas só junta o que é claramente continuação", () => {
        const sem = (entrada) => assert.deepEqual(eng._juntarLinhasQuebradas(entrada).linhas, entrada, JSON.stringify(entrada));
        sem(["250,00 CREDITO", "+ 2994"]);                       // pedido sem código antes
        sem(["Entregar amanhã", "+ 2994"]);                      // anterior não é pedido
        sem(["250,00\tPIX\t1234", "+ observação"]);              // resto não são códigos
        sem(["250,00\tPIX\t1234", "2994"]);                      // sem o marcador "+ "
        sem(["250,00\tPIX\t1234", "+2994"]);                     // marcador sem espaço
        sem(["+ 2994", "250,00\tPIX\t1234"]);                    // continuação no início
        sem(["Cliente |", "10,00 PIX"]);                         // "|" depois de texto
        sem(["10,00 PIX |", "Entregar amanhã"]);                 // "|" seguido de texto
        sem(["10,00 PIX |", "VENDEDOR A:"]);                     // "|" seguido de cabeçalho
        sem(["10,00\tPIX\t1234 |", "+ 5678"]);                   // continuação depois de "|"
        sem(["250,00\tPIX\t1234", "", "+ 2994"]);                // linha em branco no meio
    });
    test("exemplo do Modo Automático: cabeçalho, quebra, linha de ▒ entre pedidos e de ↑↓ no fim de cada vendedor", () => {
        // saída completa: cabeçalho, quebra, ▒ entre pedidos e ↑↓ no fim de cada vendedor
        assert.equal(eng._comSeparadoresDePedidos([
            "6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)",
            "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)", "5,00\tPIX\t5678(R$5,50)"
        ]).join("\n"), [
            "6 - VENDEDOR A:",
            "250,00\tCREDITO\t2770(R$9,79)",
            "+ 2994(R$34,62) 8702(R$205,59)",
            "↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓",
            "7 - VENDEDOR B:",
            "10,00\tPIX\t1234(R$10,00)",
            "▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒",
            "5,00\tPIX\t5678(R$5,50)",
            "↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓↑↓"
        ].join("\n"));
        assert.deepEqual(eng._comSeparadoresDePedidos([
            "6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)",
            "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)", "5,00\tPIX\t5678(R$5,50)"
        ]), [
            "6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)", V,
            "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)", P, "5,00\tPIX\t5678(R$5,50)", V
        ]);
        // nenhuma linha passa de 36 colunas
        eng._comSeparadoresDePedidos(["6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)"])
            .forEach(l => assert.ok(eng._larguraVisual(l) <= 36, l));
    });
    test("largura 0 não quebra as linhas (os separadores não mudam)", () => {
        assert.deepEqual(eng._comSeparadoresDePedidos([
            "6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", "5,00 PIX"
        ], 0), [
            "6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", P, "5,00 PIX", V
        ]);
        // largura inválida equivale a "sem quebra"
        assert.deepEqual(eng._comSeparadoresDePedidos(["1,00 PIX"], -5), ["1,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["1,00 PIX"], "abc"), ["1,00 PIX", V]);
        // outra largura muda só a quebra; os separadores são sempre os mesmos
        assert.deepEqual(eng._comSeparadoresDePedidos(["1,00 PIX", "2,00 PIX"], 20), ["1,00 PIX", P, "2,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["5,00\tPIX\t111(R$1,00) 222(R$2,00)"], 20), ["5,00\tPIX\t111(R$1,00)", "+ 222(R$2,00)", V]);
    });
    test("saída de 'Vendedor N:' e de 'A | B': a linha de ↑↓ fecha cada bloco", () => {
        assert.deepEqual(eng._comSeparadoresDePedidos(["Vendedor 1:", "139,00 CREDITO", "Vendedor 2:", "177,00 CREDITO | 23,00 PIX"]),
            ["Vendedor 1:", "139,00 CREDITO", V, "Vendedor 2:", "177,00 CREDITO | 23,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos([
            "CLIENTE A:", "333,00\tCREDITO\t8415(R$33,00)", "381,42 PIX [NAO ENCONTRADO]", "", "CLIENTE B:", "50,00 PIX | 20,00 CREDITO"
        ]), ["CLIENTE A:", "333,00\tCREDITO\t8415(R$33,00)", P, "381,42 PIX [NAO ENCONTRADO]", V, "CLIENTE B:", "50,00 PIX | 20,00 CREDITO", V]);
    });
    test("saída antiga (traços e linha em branco) converge para o formato novo", () => {
        const S = "─".repeat(20);
        assert.deepEqual(eng._comSeparadoresDePedidos([
            "6 - VENDEDOR A:", "1,00 PIX", S, "2,00 PIX", "", "7 - VENDEDOR B:", "3,00 PIX"
        ]), ["6 - VENDEDOR A:", "1,00 PIX", P, "2,00 PIX", V, "7 - VENDEDOR B:", "3,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["10,00 PIX", "-----", "=====", "20,00 PIX"]), ["10,00 PIX", P, "20,00 PIX", V]);
    });
    test("casos de borda: sem cabeçalho, pedido único, cabeçalho sozinho, texto, brancos", () => {
        assert.deepEqual(eng._comSeparadoresDePedidos(["10,00 PIX", "20,00 PIX"]), ["10,00 PIX", P, "20,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["10,00 PIX"]), ["10,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["VENDEDOR A:"]), ["VENDEDOR A:"]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["Observação geral"]), ["Observação geral"]);
        assert.deepEqual(eng._comSeparadoresDePedidos([]), []);
        assert.deepEqual(eng._comSeparadoresDePedidos(null), []);
        assert.deepEqual(eng._comSeparadoresDePedidos(undefined), []);
        assert.deepEqual(eng._comSeparadoresDePedidos(["", ""]), ["", ""]);
        // vendedor sem pedidos não ganha a linha de ↑↓; o seguinte ganha
        assert.deepEqual(eng._comSeparadoresDePedidos(["VENDEDOR A:", "VENDEDOR B:", "10,00 PIX"]), ["VENDEDOR A:", "VENDEDOR B:", "10,00 PIX", V]);
        // texto depois do último pedido: a linha de ↑↓ vem depois do texto
        assert.deepEqual(eng._comSeparadoresDePedidos(["VENDEDOR A:", "1,00 PIX", "Entregar amanhã", "VENDEDOR B:", "2,00 PIX"]),
            ["VENDEDOR A:", "1,00 PIX", "Entregar amanhã", V, "VENDEDOR B:", "2,00 PIX", V]);
        // texto entre dois pedidos: sem a linha de ▒ (o próximo não é pedido)
        assert.deepEqual(eng._comSeparadoresDePedidos(["1,00 PIX", "Entregar amanhã", "2,00 PIX"]), ["1,00 PIX", "Entregar amanhã", "2,00 PIX", V]);
        // linha em branco entre pedidos é mantida; a do fim da lista fica depois da linha de ↑↓; a antes do cabeçalho some
        assert.deepEqual(eng._comSeparadoresDePedidos(["1,00 PIX", "", "2,00 PIX", ""]), ["1,00 PIX", P, "", "2,00 PIX", V, ""]);
        assert.deepEqual(eng._comSeparadoresDePedidos(["VENDEDOR A:", "1,00 PIX", "", "VENDEDOR B:", "2,00 PIX"]),
            ["VENDEDOR A:", "1,00 PIX", V, "VENDEDOR B:", "2,00 PIX", V]);
        // linha em branco no começo é mantida
        assert.deepEqual(eng._comSeparadoresDePedidos(["", "VENDEDOR A:", "1,00 PIX"]), ["", "VENDEDOR A:", "1,00 PIX", V]);
    });
    test("saída colada de volta: formatar de novo não muda nada (com e sem quebra, com preços e com '|')", () => {
        const listas = [
            ["CLIENTE A:", "10,00 PIX", "20,00 PIX"],
            ["6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", "7 - VENDEDOR B:", "10,00\tPIX\t1234(R$10,00)", "5,00\tPIX\t5678(R$5,50)"],
            ["177,00\tCREDITO\t8415(R$33,00) 2*1234(R$20,00) | 23,00\tPIX\t5678(R$5,50) 9999(R$1,00) 8888(R$2,00) 7777(R$3,00)"],
            ["1500,00\tCREDITO\t1234 5678 9999 4444 5555 6666", "", "Vendedor 2:", "1,00 PIX", "Entregar amanhã", "", ""],
            ["250,00 CREDITO 2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", "197,00 PIX [NAO ENCONTRADO]"],
            [],
        ];
        listas.forEach(lista => [undefined, 0, 36, 20, 60].forEach(larg => {
            const uma = eng._comSeparadoresDePedidos(lista, larg);
            assert.deepEqual(eng._comSeparadoresDePedidos(uma, larg), uma, JSON.stringify([lista, larg]));
            if (larg === 36 || larg === undefined) {
                // ligar e desligar a quebra: o resultado é o mesmo que formatar direto
                assert.deepEqual(eng._comSeparadoresDePedidos(uma, 0), eng._comSeparadoresDePedidos(lista, 0), "36→0 " + JSON.stringify(lista));
                assert.deepEqual(eng._comSeparadoresDePedidos(eng._comSeparadoresDePedidos(lista, 0), 36), uma, "0→36 " + JSON.stringify(lista));
            }
        }));
    });
    test("saída quebrada colada de volta volta a ser lida como as linhas de origem", () => {
        const lista = ["6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)"];
        const saida = eng._comSeparadoresDePedidos(lista);
        assert.ok(saida.length > lista.length);
        assert.deepEqual(eng._juntarLinhasQuebradas(saida).linhas.filter(l => !eng._ehLinhaSeparadora(l)), lista);
    });
    test("quebra: limite exato de 36 colunas (36 cabe, 37 quebra)", () => {
        const base = "250,00\tCREDITO\t";   // 16 colunas
        assert.equal(eng._larguraVisual(base + "11111 2222 3333 4444"), 36);
        assert.deepEqual(eng._quebrarLinhaPedido(base + "11111 2222 3333 4444", 36), [base + "11111 2222 3333 4444"]);
        assert.equal(eng._larguraVisual(base + "11111 2222 3333 44444"), 37);
        assert.deepEqual(eng._quebrarLinhaPedido(base + "11111 2222 3333 44444", 36), [base + "11111 2222 3333", "+ 44444"]);
    });
    test("pedido com mais de 30 códigos: nenhuma linha passa de 36 e juntar de volta devolve o pedido", () => {
        const cods = Array.from({ length: 35 }, (_, i) => String(10000 + i * 7) + "(R$" + (i + 1) + ",50)");
        const pedido = "5000,00\tCREDITO\t" + cods.join(" ");
        const saida = eng._comSeparadoresDePedidos(["VENDEDOR A:", pedido]);
        saida.forEach(l => assert.ok(eng._larguraVisual(l) <= 36, l));
        assert.ok(saida.length > 5);
        const volta = eng._juntarLinhasQuebradas(saida.filter(l => !eng._ehLinhaSeparadora(l))).linhas;
        assert.deepEqual(volta, ["VENDEDOR A:", pedido]);
        // os mesmos códigos, na mesma ordem, nas linhas quebradas
        const lidos = saida.filter(l => l.charAt(0) === "+" || /^\d/.test(l)).join(" ").match(/\d+\(R\$\d+,50\)/g);
        assert.deepEqual(lidos, cods);
    });
    test("os separadores são ignorados ao desfazer a quebra (a saída formatada de novo não muda)", () => {
        // "+ ..." logo depois da linha de ↑↓ é continuação do pedido anterior, como se o separador não existisse
        const a = eng._comSeparadoresDePedidos(["1,00\tPIX\t111", V, "+ 222"]);
        assert.deepEqual(a, ["1,00\tPIX\t111 222", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(a), a);
        // pedido terminado em "|" e separador no meio: junta com o pedido seguinte
        const b = eng._comSeparadoresDePedidos(["10,00 PIX |", P, "20,00 PIX"]);
        assert.deepEqual(b, ["10,00 PIX | 20,00 PIX", V]);
        assert.deepEqual(eng._comSeparadoresDePedidos(b), b);
        // um cabeçalho no meio impede a junção
        const c = eng._comSeparadoresDePedidos(["VENDEDOR A:", "1,00\tPIX\t111", V, "VENDEDOR B:", "+ 222"]);
        assert.deepEqual(c, ["VENDEDOR A:", "1,00\tPIX\t111", V, "VENDEDOR B:", "+ 222"]);
        assert.deepEqual(eng._comSeparadoresDePedidos(c), c);
    });
    test("_juntarLinhasDaEntrada: descarta os separadores e desfaz a quebra, nessa ordem (entrada e formatação usam a mesma função)", () => {
        assert.deepEqual(eng._juntarLinhasDaEntrada(["1,00\tPIX\t111", V, "+ 222"]), ["1,00\tPIX\t111 222"]);
        assert.deepEqual(eng._juntarLinhasDaEntrada(["10,00 PIX |", P, "20,00 PIX"]), ["10,00 PIX | 20,00 PIX"]);
        // um título no meio impede a junção
        assert.deepEqual(eng._juntarLinhasDaEntrada(["VENDEDOR A:", "1,00\tPIX\t111", V, "VENDEDOR B:", "+ 222"]),
            ["VENDEDOR A:", "1,00\tPIX\t111", "VENDEDOR B:", "+ 222"]);
        // sem separadores, é igual a _juntarLinhasQuebradas
        const lista = ["250,00\tCREDITO\t2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)", "7 - VENDEDOR B:", "10,00 PIX |", "5,00 PIX"];
        assert.deepEqual(eng._juntarLinhasDaEntrada(lista), eng._juntarLinhasQuebradas(lista).linhas);
        // entradas inválidas
        assert.deepEqual(eng._juntarLinhasDaEntrada(null), []);
        assert.deepEqual(eng._juntarLinhasDaEntrada([null, undefined, "-----"]), ["", ""]);
        // a formatação parte da mesma leitura: nenhuma linha "+ ..." sobra solta depois de um separador
        const f = eng._comSeparadoresDePedidos(["1,00\tPIX\t111", V, "+ 222"]);
        assert.deepEqual(f.filter(l => !eng._ehLinhaSeparadora(l)), eng._juntarLinhasDaEntrada(["1,00\tPIX\t111", V, "+ 222"]));
    });
    test("'A | B' com [NAO ENCONTRADO] em uma parte e 'A | B | C': quebra por parte e junta de volta", () => {
        const um = "177,00\tCREDITO\t8415(R$33,00) 2*1234(R$20,00) | 23,00\tPIX\t5678(R$5,50)\t[NAO ENCONTRADO]";
        const s1 = eng._comSeparadoresDePedidos([um]);
        assert.deepEqual(s1, ["177,00\tCREDITO\t8415(R$33,00)", "+ 2*1234(R$20,00) |", "23,00\tPIX\t5678(R$5,50)\t[NAO ENCONTRADO]", V]);
        assert.deepEqual(eng._juntarLinhasQuebradas(s1.slice(0, 3)).linhas, [um]);
        assert.deepEqual(eng._comSeparadoresDePedidos(s1), s1);
        const tres = "10,00\tPIX\t111(R$1,00) 222(R$2,00) | 20,00\tPIX\t333(R$3,00) 444(R$4,00) | 30,00\tPIX\t555(R$5,00) 666(R$6,00)";
        const s3 = eng._comSeparadoresDePedidos([tres]);
        assert.deepEqual(s3, [
            "10,00\tPIX\t111(R$1,00)", "+ 222(R$2,00) |", "20,00\tPIX\t333(R$3,00)", "+ 444(R$4,00) |",
            "30,00\tPIX\t555(R$5,00)", "+ 666(R$6,00)", V
        ]);
        assert.deepEqual(eng._juntarLinhasQuebradas(s3.slice(0, 6)).linhas, [tres]);
        assert.deepEqual(eng._comSeparadoresDePedidos(s3), s3);
    });
    test("pedido que não volta igual depois de quebrado fica numa linha só (espaços irregulares, texto depois dos códigos)", () => {
        const irregular = "250,00  CREDITO  2770(R$9,79)   2994(R$34,62)   8702(R$205,59)";
        assert.deepEqual(eng._comSeparadoresDePedidos([irregular]), [irregular, V]);
        const comCampo = "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)\tOBS";
        assert.deepEqual(eng._comSeparadoresDePedidos([comCampo]), [comCampo, V]);
        // CR residual de arquivo do Windows: o fim da linha é descartado e a quebra segue normal
        assert.deepEqual(eng._comSeparadoresDePedidos(["250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)\r"]),
            ["250,00\tCREDITO\t2770(R$9,79)", "+ 2994(R$34,62) 8702(R$205,59)", V]);
        [irregular, comCampo].forEach(l => {
            const s = eng._comSeparadoresDePedidos([l]);
            assert.deepEqual(eng._comSeparadoresDePedidos(s), s);
        });
    });
    test("largura muito grande é limitada a 200 colunas (500, Infinity e 1e9 dão o mesmo que 200)", () => {
        const longo = "9,00\tPIX\t" + Array.from({ length: 60 }, (_, i) => String(10000 + i)).join(" ");
        const a200 = eng._comSeparadoresDePedidos([longo], 200);
        assert.ok(a200.length > 2);
        a200.forEach(l => assert.ok(eng._larguraVisual(l) <= 200, l));
        [500, Infinity, 1e9, "500"].forEach(w => assert.deepEqual(eng._comSeparadoresDePedidos([longo], w), a200, String(w)));
    });
    test("trocar a largura (36 → 20 → 36) não perde nem duplica nada", () => {
        const lista = ["6 - VENDEDOR A:", "250,00\tCREDITO\t2770(R$9,79) 2994(R$34,62) 8702(R$205,59)", "7 - VENDEDOR B:", "10,00 PIX | 5,00 PIX"];
        const x36 = eng._comSeparadoresDePedidos(lista, 36);
        const x20 = eng._comSeparadoresDePedidos(x36, 20);
        assert.notDeepEqual(x20, x36);
        assert.deepEqual(eng._comSeparadoresDePedidos(x20, 36), x36);
        assert.deepEqual(eng._comSeparadoresDePedidos(x20, 0), eng._comSeparadoresDePedidos(lista, 0));
    });
    test("teste aleatório (fixo): idempotente, sem perder conteúdo, e voltar a 0 colunas dá a saída sem quebra", () => {
        let semente = 20261216;
        const rnd = () => (semente = (semente * 1664525 + 1013904223) >>> 0) / 4294967296;
        const pick = a => a[Math.floor(rnd() * a.length)];
        const tok = () => (rnd() < 0.2 ? (2 + Math.floor(rnd() * 3)) + "*" : "") + String(Math.floor(rnd() * 99999)) + (rnd() < 0.7 ? "(R$" + Math.floor(rnd() * 900) + ",50)" : "");
        const grupo = () => Array.from({ length: 1 + Math.floor(rnd() * 9) }, tok).join(pick([" ", " ", " ", "  "]));
        const pedido = () => {
            const sep = pick(["\t", " "]);
            let l = (1 + Math.floor(rnd() * 999)) + ",00" + sep + pick(["CREDITO", "PIX"]) + sep + grupo();
            const k = rnd();
            if (k < 0.2) l += pick(["\tOBS", " OBS", "\t"]);
            else if (k < 0.45) l += " | " + (5 + Math.floor(rnd() * 99)) + ",00\tPIX\t" + grupo();
            else if (k < 0.5) l += "\t[NAO ENCONTRADO]";
            return l;
        };
        const linha = () => {
            const k = rnd();
            if (k < 0.6) return pedido();
            if (k < 0.72) return pick(["6 - VENDEDOR A:", "Vendedor 2:"]);
            if (k < 0.82) return "";
            if (k < 0.9) return pick(["+ 5", "+ observação", "texto livre", "10,00 PIX |"]);
            return pick(["-----", V, P]);
        };
        const semFim = ls => ls.map(l => l.replace(/\s+$/, ""));
        for (let i = 0; i < 400; i++) {
            const lista = Array.from({ length: Math.floor(rnd() * 12) }, linha);
            [undefined, 0, 20, 36, 60].forEach(w => {
                const a = eng._comSeparadoresDePedidos(lista, w);
                assert.deepEqual(eng._comSeparadoresDePedidos(a, w), a, "idempotência " + JSON.stringify([lista, w]));
                assert.deepEqual(semFim(eng._comSeparadoresDePedidos(a, 0)), semFim(eng._comSeparadoresDePedidos(lista, 0)), "→0 " + JSON.stringify([lista, w]));
            });
        }
    });
    test("_ehCabecalhoSecao: termina com ':', mesmo começando com número", () => {
        ["Vendedor 1:", "CLIENTE A:", "6 - VENDEDOR A:", "  7 - VENDEDOR B:  "].forEach(l => assert.equal(eng._ehCabecalhoSecao(l), true, l));
        ["", "   ", "250,00 CREDITO", "6 - VENDEDOR A", "Entregar amanhã", null].forEach(l => assert.equal(eng._ehCabecalhoSecao(l), false, String(l)));
    });
    test("_valorMonetario: ponto de milhar, vírgula decimal e ponto decimal", () => {
        const casos = [["1.027,65", 1027.65], ["1027,65", 1027.65], ["1027.65", 1027.65], ["1.027", 1027],
                       ["1.234.567,89", 1234567.89], ["13,71", 13.71], ["13.71", 13.71], ["0.500", 0.5],
                       ["1,027.65", 1027.65], ["1.027.65", 1027.65], ["1,027,65", 1027.65],
                       ["1.234.567", 1234567], ["1027,65.", 1027.65], ["1.027,65R", 1027.65], ["0,00", 0]];
        for (const [texto, valor] of casos) assert.equal(engine._valorMonetario(texto), valor, texto);
        for (const vazio of ["", "abc", null, undefined]) assert.equal(engine._valorMonetario(vazio), null);
    });

    test("_ehLinhaPedido: começa com valor e não é cabeçalho", () => {
        ["250,00\tCREDITO", "  139,00  CREDITO  ", "23,00 PIX"].forEach(l => assert.equal(eng._ehLinhaPedido(l), true, l));
        ["6 - VENDEDOR A:", "Vendedor 1:", "10,00 PIX:", "CLIENTE A:", "+ 2994(R$34,62)", "", null].forEach(l => assert.equal(eng._ehLinhaPedido(l), false, String(l)));
    });
    test("_dividirPedidosDaLinha separa por | só quando cada parte começa com valor", () => {
        assert.deepEqual(eng._dividirPedidosDaLinha("177,00  CREDITO | 23,00 PIX"), ["177,00  CREDITO", "23,00 PIX"]);
        assert.deepEqual(eng._dividirPedidosDaLinha("139,00 CREDITO"), ["139,00 CREDITO"]);
        assert.deepEqual(eng._dividirPedidosDaLinha("Cliente | Loja:"), ["Cliente | Loja:"]);
    });
    test("_separarResultadoDaLinha separa base e grupos (com TAB)", () => {
        const r = eng._separarResultadoDaLinha("222,00" + TAB + "CREDITO" + TAB + "2080(R$15,32) 2*11149(R$33,97)" + TAB + "472(R$74,00)");
        assert.equal(r.base, "222,00" + TAB + "CREDITO");
        assert.equal(r.grupos.length, 2);
        assert.deepEqual(r.grupos[0].itens[1], { cod: "11149", qtd: 2, preco: 33.97 });
    });
    test("_separarResultadoDaLinha sem TAB não confunde número da descrição com código", () => {
        assert.equal(eng._separarResultadoDaLinha("150,00 CREDITO 3").grupos.length, 0);
        assert.equal(eng._separarResultadoDaLinha("150,00 CREDITO 3*08395 00123").base, "150,00 CREDITO");
        const m = eng._separarResultadoDaLinha("197,00  PIX  [NAO ENCONTRADO]");
        assert.equal(m.marcador, true);
        assert.equal(m.base, "197,00  PIX");
    });
    const banco = { "11962": { codigo: "11962", estoque: 7 }, "02080": { codigo: "02080", estoque: 10 } };
    const buscar = cod => banco[cod] || banco[String(cod).padStart(5, "0")] || null;
    test("_conferirGrupoNoEstoque aceita quando o estoque cobre (até zerar, sem negativar)", () => {
        const usos = {};
        const r = eng._conferirGrupoNoEstoque([{ cod: "11962", qtd: 7, preco: null }], buscar, usos, null, 0);
        assert.equal(r.ok, true);
        assert.equal(r.consumo[0].qtd, 7);
    });
    test("_conferirGrupoNoEstoque soma o que as linhas anteriores usaram", () => {
        const r = eng._conferirGrupoNoEstoque([{ cod: "11962", qtd: 6, preco: null }], buscar, { "11962": 2 }, null, 0);
        assert.equal(r.ok, false);
        assert.equal(r.motivo, "estoque");
    });
    test("_conferirGrupoNoEstoque recusa código inexistente e soma abaixo do valor", () => {
        assert.equal(eng._conferirGrupoNoEstoque([{ cod: "472", qtd: 1, preco: 74 }], buscar, {}, null, 0).motivo, "inexistente");
        assert.equal(eng._conferirGrupoNoEstoque([{ cod: "2080", qtd: 1, preco: 15.32 }], buscar, {}, null, 0, 20).motivo, "soma");
        assert.equal(eng._conferirGrupoNoEstoque([{ cod: "2080", qtd: 2, preco: 15.32 }], buscar, {}, null, 0, 30).ok, true);
    });
    test("_conferirGrupoNoEstoque respeita o estoque de parada da lista personalizada", () => {
        const r = eng._conferirGrupoNoEstoque([{ cod: "02080", qtd: 8, preco: null }], buscar, {}, { "02080": 3 }, 0);
        assert.equal(r.ok, false);
    });
    test("_paradaParaConferencia: o estoque de parada vale pelo código do item, mesmo com zeros à esquerda diferentes", () => {
        // a lista diz "2080", mas o item do banco é "02080": a chave tem de ser a do item
        const lista = [{ codigo: "2080", estoqueParada: 3 }];
        const parada = eng._paradaParaConferencia(lista, buscar);
        assert.equal(parada["02080"], 3);
        assert.equal(parada["2080"], undefined);
        const r = eng._conferirGrupoNoEstoque([{ cod: "2080", qtd: 8, preco: null }], buscar, {}, parada, 0);
        assert.equal(r.ok, false);
        assert.equal(r.motivo, "estoque");
        assert.equal(eng._conferirGrupoNoEstoque([{ cod: "2080", qtd: 7, preco: null }], buscar, {}, parada, 0).ok, true);
        // sem o mapa pelo código do item (chave da lista), a parada era ignorada: 8 unidades passavam
        assert.equal(eng._conferirGrupoNoEstoque([{ cod: "2080", qtd: 8, preco: null }], buscar, {}, { "2080": 3 }, 0).ok, true);
    });
    test("_paradaParaConferencia: primeira ocorrência do produto vale; inexistente e valor inválido são ignorados", () => {
        // a 1ª ocorrência não tem parada: o produto fica sem parada, como no pool da busca
        assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "2080", estoqueParada: null }, { codigo: "02080", estoqueParada: 3 }], buscar) }, {});
        assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "02080", estoqueParada: 3 }, { codigo: "2080", estoqueParada: 5 }], buscar) }, { "02080": 3 });
        assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "472", estoqueParada: 3 }], buscar) }, {});                  // não existe
        ["", null, undefined, -1, "x", NaN, Infinity].forEach(p => assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "02080", estoqueParada: p }], buscar) }, {}, String(p)));
        assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "11962", estoqueParada: 0 }, { codigo: "02080", estoqueParada: "4" }], buscar) }, { "11962": 0, "02080": 4 });
        // entradas inesperadas não quebram
        [undefined, null, {}, "x", 5, [null, undefined, 7]].forEach(l => assert.deepEqual({ ...eng._paradaParaConferencia(l, buscar) }, {}, JSON.stringify(l)));
        assert.deepEqual({ ...eng._paradaParaConferencia([{ codigo: "11962", estoqueParada: 1 }], null) }, {});
        // código com nome de propriedade do objeto não confunde o mapa
        const b2 = c => ({ codigo: c, estoque: 5 });
        const p2 = eng._paradaParaConferencia([{ codigo: "constructor", estoqueParada: 2 }, { codigo: "__proto__", estoqueParada: 1 }], b2);
        assert.equal(Object.getPrototypeOf({ ...p2 }), Object.prototype);
        assert.equal(p2["constructor"], 2);
        assert.equal(eng._qtdMaximaDisponivel(b2("x"), {}, p2, 0), 5);
    });
});

// ── 13c. Modo Automático: separadores configuráveis ──────────────────────────
// Modelo, texto e quantidade de cada separador; reconhecimento e contagem por
// símbolo visível (emoji, tons de pele e invisíveis incluídos).
describe("Modo Automático — separadores configuráveis", () => {
    const eng = require("./estoque-engine.js");
    const T = "\t";
    const P = "▒".repeat(36), V = "↑↓".repeat(18);
    const ENTRADA = [
        "6 - VENDEDOR A:",
        "250,00" + T + "CREDITO" + T + "2770(R$9,79) 2994(R$34,62) 8702(R$205,59)",
        "30,00" + T + "PIX" + T + "1234(R$10,00)",
        "",
        "7 - VENDEDOR B:",
        "10,00" + T + "PIX" + T + "1234(R$10,00)",
        "5,00" + T + "PIX" + T + "5678(R$5,50)",
        "",
        ""
    ];
    const f = (l, c) => eng._comSeparadoresDePedidos(l, 36, eng._linhasSeparadoras(c));

    test("o padrão da configuração gera os mesmos separadores de antes", () => {
        const ls = eng._linhasSeparadoras(null);
        assert.equal(ls.pedidos, P);
        assert.equal(ls.vendedor, V);
        assert.equal(ls.pedidos, eng.SEPARADOR_PEDIDOS);
        assert.equal(ls.vendedor, eng.SEPARADOR_VENDEDOR);
        assert.deepEqual(eng._normalizarSeparadores(null), eng.SEPARADORES_PADRAO);
        // sem o 3º parâmetro, a saída é igual à do padrão
        assert.deepEqual(eng._comSeparadoresDePedidos(ENTRADA), eng._comSeparadoresDePedidos(ENTRADA, 36, ls));
    });
    test("_unidadeSeparadorValida: só símbolos, de 1 a 10 caracteres", () => {
        ["▒", "↑↓", "#", "%", "-", "=", "*", "•", "+", "~", "- ", " -", "░", "█", "─", "━", "═", "$", "@", "!", "?", "<>", "(", "⭐"].forEach(u => assert.equal(eng._unidadeSeparadorValida(u), true, JSON.stringify(u)));
        ["", " ", "   ", "a", "A", "1", "x#", "#1", "ab", "R$", "|", "::", ":", "|-|", "\t", "-\t-", "\n", "\r", "-\u200b", "\u00a0", "###########", "çã", "٣", null, undefined, 5, {}, []]
            .forEach(u => assert.equal(eng._unidadeSeparadorValida(u), false, JSON.stringify(u)));
        assert.equal(eng.SEPARADOR_UNIDADE_MAXIMA, 10);
        assert.equal(eng._unidadeSeparadorValida("#".repeat(10)), true);
        assert.equal(eng._unidadeSeparadorValida("#".repeat(11)), false);
    });
    test("todos os modelos prontos são válidos, únicos e reconhecidos como separador", () => {
        const ids = new Set(), unidades = new Set();
        assert.ok(eng.SEPARADORES_MODELOS.length >= 10);
        eng.SEPARADORES_MODELOS.forEach(m => {
            assert.equal(eng._unidadeSeparadorValida(m.unidade), true, m.id);
            assert.ok(m.rotulo && /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(m.rotulo), "rótulo: " + m.id);
            ids.add(m.id); unidades.add(m.unidade);
            const linha = eng._montarSeparador(m.unidade, Math.ceil(36 / m.unidade.length));
            assert.equal(eng._ehLinhaSeparadora(linha), true, m.id);
            assert.equal(eng._larguraVisual(linha), 36, m.id);
        });
        assert.equal(ids.size, eng.SEPARADORES_MODELOS.length);
        assert.equal(unidades.size, eng.SEPARADORES_MODELOS.length);
        // os modelos mais comuns (#, %, ▒ e ↑↓) estão entre os prontos
        assert.ok(unidades.has("#") && unidades.has("%") && unidades.has("▒") && unidades.has("↑↓"));
    });
    test("_montarSeparador: repete o texto e ajusta a quantidade à faixa válida", () => {
        assert.equal(eng._montarSeparador("#", 5), "#####");
        assert.equal(eng._montarSeparador("#", 1), "###");                          // mínimo de 3 símbolos visíveis
        assert.equal(eng._montarSeparador("↑↓", 1), "↑↓↑↓");                       // 2 por repetição → 2 repetições
        assert.equal(eng._montarSeparador("#", 999).length, eng.LARGURA_SAIDA_MAXIMA);
        assert.equal(eng._montarSeparador("↑↓", 999).length, eng.LARGURA_SAIDA_MAXIMA);
        assert.equal(eng._montarSeparador("#", 3.9), "###");
        assert.equal(eng._montarSeparador("#", NaN).length, 36);                    // inválida: usa 36
        assert.equal(eng._montarSeparador("#", -4).length, 36);
        assert.equal(eng._montarSeparador("#", "7"), "#######");
        assert.equal(eng._montarSeparador("- ", 5), "- - - - -");                   // sem espaço na ponta
        assert.equal(eng._montarSeparador(" -", 4), "- - - -");
        ["", "a", "x|", "1", null, undefined].forEach(u => assert.equal(eng._montarSeparador(u, 10), "", String(u)));
        assert.deepEqual(eng._limitesQuantidadeSeparador("#"), { min: 3, max: 200 });
        assert.deepEqual(eng._limitesQuantidadeSeparador("↑↓"), { min: 2, max: 100 });
        assert.deepEqual(eng._limitesQuantidadeSeparador("- "), { min: 3, max: 100 });
    });
    test("_normalizarSeparadores: o que faltar ou estiver errado volta ao padrão", () => {
        const pad = eng.SEPARADORES_PADRAO;
        [undefined, null, "", "x", 7, [], true, {}, { pedidos: 5, vendedor: "x" }].forEach(c => assert.deepEqual(eng._normalizarSeparadores(c), pad, JSON.stringify(c)));
        const n = eng._normalizarSeparadores({ ativo: false, pedidos: { ligado: false, unidade: "#", quantidade: 20 }, vendedor: { unidade: "abc", quantidade: "x" } });
        assert.deepEqual(n, {
            ativo: false,
            pedidos: { ligado: false, unidade: "#", quantidade: 20 },
            vendedor: { ligado: true, unidade: "↑↓", quantidade: 18 }
        });
        // quantidade fora da faixa é ajustada; "ligado" que não é booleano volta ao padrão
        const m = eng._normalizarSeparadores({ pedidos: { ligado: "sim", unidade: "#", quantidade: 5000 }, vendedor: { unidade: "↑↓", quantidade: 0 } });
        assert.equal(m.pedidos.ligado, true);
        assert.equal(m.pedidos.quantidade, 200);
        assert.equal(m.vendedor.quantidade, 18);
        // não altera o objeto recebido nem o padrão
        const entrada = { pedidos: { unidade: "#", quantidade: 2 } };
        const copia = JSON.stringify(entrada);
        const r = eng._normalizarSeparadores(entrada);
        assert.equal(JSON.stringify(entrada), copia);
        assert.equal(r.pedidos.quantidade, 3);
        r.pedidos.unidade = "X";
        assert.equal(eng.SEPARADORES_PADRAO.pedidos.unidade, "▒");
    });
    test("_contarVisiveis e _ehLinhaSeparadora contam símbolos, não unidades UTF-16 (emoji)", () => {
        const eh = l => eng._ehLinhaSeparadora(l);
        // um emoji vale 1 símbolo, qualquer que seja o tamanho em UTF-16
        assert.equal(eng._contarVisiveis("\u{1F44D}"), 1);
        assert.equal(eng._contarVisiveis("\u{1F44D}\u{1F3FD}"), 1);                         // com tom de pele
        assert.equal(eng._contarVisiveis("\u26A0\uFE0F"), 1);                               // com seletor de variação
        assert.equal(eng._contarVisiveis("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"), 1);       // família (ZWJ)
        assert.equal(eng._contarVisiveis("\u{1F468}\u{1F3FD}\u200D\u2695\uFE0F"), 1);      // profissional com tom de pele
        assert.equal(eng._contarVisiveis("- - -"), 3);
        assert.equal(eng._contarVisiveis("\u3000\u200B\u00AD\u2800\uFEFF \t"), 0);       // só invisíveis e espaços
        assert.equal(eng._contarVisiveis("\u061C\u180E\u1680\u202A\u202B\u202C\u202D\u202E\uFFF9\uFFFA\uFFFB"), 0); // direção e anotação
        assert.equal(eng._contarVisiveis("\u{1F1E7}\u{1F1F7}"), 2);                         // bandeira de país = 2 indicadores regionais
        // letra, número, "|" e ":" (inclusive fora do plano básico) invalidam
        ["a", "1", "|", ":", "\u{1D7CE}", "\u00B2", "\u0663", "\u{1D400}"].forEach(t => assert.equal(eng._contarVisiveis(t), -1, JSON.stringify(t)));
        // linhas só de emojis: duas não são separador, três são
        assert.equal(eh("\u{1F525}\u{1F525}"), false);
        assert.equal(eh("\u{1F525}\u{1F525}\u{1F525}"), true);
        assert.equal(eh("\u{1F44D}\u{1F3FD}"), false);
        assert.equal(eh("\u{1F44D}\u{1F3FD}\u{1F44D}\u{1F3FD}\u{1F44D}\u{1F3FD}"), true);
        assert.equal(eh("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"), false);
        assert.equal(eh("\u26A0\uFE0F\u26A0\uFE0F"), false);
        assert.equal(eh("\u26A0\uFE0F\u26A0\uFE0F\u26A0\uFE0F"), true);
        assert.equal(eh("\u3000\u3000\u3000\u3000"), false);
        assert.equal(eh("\u200B\u200B\u200B"), false);
        assert.equal(eh("\u{1D7CE}\u{1D7CE}\u{1D7CE}"), false);                            // dígitos matemáticos
        // metade solta de um emoji não quebra nada
        assert.doesNotThrow(() => eh("\uD83D"));
        assert.doesNotThrow(() => eh("\uDC4D\uD83D"));
    });
    test("_unidadeSeparadorValida: emoji, invisíveis e metades soltas de emoji", () => {
        ["\u{1F44D}", "\u{1F44D}\u{1F3FD}", "\u26A0\uFE0F", "\u26A0", "\u2605\u0301", "\u{1F525}\u{1F525}"].forEach(u => assert.equal(eng._unidadeSeparadorValida(u), true, JSON.stringify(u)));
        ["\u{1D7CE}", "\u{1D400}", "\uFE0F", "\u{1F3FD}", "\u3000", "\u2000", "\u202F", "\u205F", "\u00AD", "\u2800", "\u200D",
         "\u{1F468}\u200D\u{1F469}", "\uD83D", "\uDC4D", "x\uDC4D", "\u0301",
         "\u061C", "\u1680", "\u180E", "\u202A", "\u202E", "\uFFF9", "\uFFFB", "#\uD83D", "\uD83D#", "#\uDC4D", "\uDC4D#"]
            .forEach(u => assert.equal(eng._unidadeSeparadorValida(u), false, JSON.stringify(u)));
        // o limite de 10 continua em unidades UTF-16 (é o que o campo de texto conta)
        assert.equal(eng._unidadeSeparadorValida("\u{1F525}".repeat(5)), true);
        assert.equal(eng._unidadeSeparadorValida("\u{1F525}".repeat(6)), false);
        assert.deepEqual(eng._limitesQuantidadeSeparador("\u{1F44D}\u{1F3FD}"), { min: 3, max: 50 });
        assert.deepEqual(eng._limitesQuantidadeSeparador("\u{1F525}"), { min: 3, max: 100 });
        assert.deepEqual(eng._limitesQuantidadeSeparador("\u26A0\uFE0F"), { min: 3, max: 100 });
    });
    test("_motivoUnidadeInvalida: diz por que o texto não serve de separador", () => {
        const m = eng._motivoUnidadeInvalida;
        assert.equal(m("#"), "");
        assert.equal(m("\u26A0\uFE0F"), "");
        [["", "vazia"], [null, "vazia"], [undefined, "vazia"], [5, "vazia"], ["   ", "branco"], ["\u0301", "branco"],
         ["a", "letra"], ["x|", "letra"], ["\u{1D7CE}", "letra"], ["#".repeat(11), "tamanho"],
         ["-\t-", "invisivel"], ["\u3000", "invisivel"], ["\u00A0", "invisivel"], ["\u200B", "invisivel"], ["\uD83D", "invisivel"], ["\uFE0F", "branco"],
         ["\u061C", "invisivel"], ["\u1680", "invisivel"], ["#\uD83D", "invisivel"], ["\u202E", "invisivel"]
        ].forEach(([u, esperado]) => assert.equal(m(u), esperado, JSON.stringify(u)));
        // coerente com _unidadeSeparadorValida
        ["#", "a", "", "\u{1F525}", "\uFE0F", "- ", "\t"].forEach(u => assert.equal(eng._unidadeSeparadorValida(u), m(u) === "", JSON.stringify(u)));
    });
    test("a linha montada é sempre reconhecida como separador (qualquer unidade válida e quantidade)", () => {
        const unidades = eng.SEPARADORES_MODELOS.map(m => m.unidade).concat([
            "#", "- ", " -", "+ ", "<>", "\u{1F525}", "\u{1F44D}\u{1F3FD}", "\u26A0\uFE0F", "\u2605\u0301", "\u{1F525}\u{1F44D}", "\u2022 "
        ]);
        let n = 0;
        unidades.forEach(u => {
            assert.equal(eng._unidadeSeparadorValida(u), true, JSON.stringify(u));
            const lim = eng._limitesQuantidadeSeparador(u);
            [0, 1, 2, 3, 7, 18, 36, lim.min, lim.max, lim.max + 5, 5000].forEach(q => {
                const linha = eng._montarSeparador(u, q);
                assert.ok(linha.length > 0, JSON.stringify([u, q]));
                assert.equal(eng._ehLinhaSeparadora(linha), true, JSON.stringify([u, q, linha]));
                assert.ok(!/^ | $/.test(linha), "sem espaço comum nas pontas");
                n++;
            });
        });
        assert.ok(n > 100);
    });
    test("teste aleatório com semente fixa: unidade válida sempre gera linha reconhecida, e o motivo é coerente", () => {
        const alfabeto = ["#", "-", " ", "\u{1F525}", "\u{1F44D}", "\u{1F3FD}", "\uFE0F", "\u0301", "\u200D", "\u00A0", "\u1680",
            "\u{1F1E7}", "a", "|", "\uD83D", "\uDC4D", "\u061C", "\u202E", "\u2592", "\u2191"];
        let semente = 20261217;
        const prox = n => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente % n; };
        let validas = 0, invalidas = 0;
        for (let i = 0; i < 4000; i++) {
            let u = "";
            for (let k = 1 + prox(5); k > 0; k--) u += alfabeto[prox(alfabeto.length)];
            const motivo = eng._motivoUnidadeInvalida(u);
            assert.equal(eng._unidadeSeparadorValida(u), motivo === "", JSON.stringify(u));
            if (motivo !== "") { invalidas++; assert.equal(eng._montarSeparador(u, 36), "", JSON.stringify(u)); continue; }
            validas++;
            [1, 3, 18, 36, 5000].forEach(q => {
                const linha = eng._montarSeparador(u, q);
                assert.ok(linha.length > 0 && linha.length <= eng.LARGURA_SAIDA_MAXIMA, JSON.stringify([u, q]));
                assert.equal(eng._ehLinhaSeparadora(linha), true, JSON.stringify([u, q, linha]));
                assert.ok(!/^ | $/.test(linha), JSON.stringify([u, q]));
            });
        }
        assert.ok(validas > 200 && invalidas > 200, "o alfabeto precisa gerar os dois tipos de unidade");
    });
    test("linha só de emoji no meio da lista continua sendo conteúdo (não vira separador nem some)", () => {
        const l = ["6 - VENDEDOR A:", "250,00" + T + "CREDITO" + T + "2770(R$9,79)", "\u{1F525}\u{1F525}", "30,00" + T + "PIX" + T + "1234(R$10,00)", "", ""];
        const a = eng._comSeparadoresDePedidos(l, 36);
        assert.ok(a.includes("\u{1F525}\u{1F525}"));
        assert.equal(a.indexOf("\u{1F525}\u{1F525}"), 2);
        assert.deepEqual(eng._comSeparadoresDePedidos(a, 36), a);
        assert.deepEqual(eng._juntarLinhasDaEntrada(l).filter(x => x === "\u{1F525}\u{1F525}"), ["\u{1F525}\u{1F525}"]);
        // três emojis seguidos já são um separador (como "***") e saem da lista
        assert.ok(!eng._comSeparadoresDePedidos(l.map(x => x === "\u{1F525}\u{1F525}" ? "\u{1F525}\u{1F525}\u{1F525}" : x), 36).includes("\u{1F525}\u{1F525}\u{1F525}"));
    });
    test("_normalizarSeparadores: unidade nova sem quantidade válida usa a menor quantidade que chega a 36 caracteres ou mais", () => {
        const n = eng._normalizarSeparadores({ pedidos: { unidade: "#" }, vendedor: { unidade: "-=", quantidade: "x" } });
        assert.equal(n.pedidos.quantidade, 36);
        assert.equal(n.vendedor.quantidade, 18);
        assert.equal(eng._montarSeparador(n.pedidos.unidade, n.pedidos.quantidade).length, 36);
        assert.equal(eng._montarSeparador(n.vendedor.unidade, n.vendedor.quantidade).length, 36);
        // a unidade do padrão mantém a quantidade do padrão
        assert.equal(eng._normalizarSeparadores({ vendedor: { unidade: "\u2191\u2193" } }).vendedor.quantidade, 18);
        assert.equal(eng._normalizarSeparadores({ pedidos: { unidade: "\u2592" } }).pedidos.quantidade, 36);
    });
    test("_linhasSeparadoras: chave geral e liga/desliga de cada posição", () => {
        assert.deepEqual(eng._linhasSeparadoras({ ativo: false }), { pedidos: "", vendedor: "" });
        assert.deepEqual(eng._linhasSeparadoras({ pedidos: { ligado: false } }), { pedidos: "", vendedor: V });
        assert.deepEqual(eng._linhasSeparadoras({ vendedor: { ligado: false } }), { pedidos: P, vendedor: "" });
        assert.deepEqual(eng._linhasSeparadoras({ pedidos: { unidade: "#", quantidade: 4 }, vendedor: { unidade: "%", quantidade: 5 } }), { pedidos: "####", vendedor: "%%%%%" });
    });
    test("_ehLinhaSeparadora: qualquer linha de 3 ou mais símbolos, sem letras, números, | ou :", () => {
        ["###", "%%%%", "$$$", "+ + +", "~~~~", "░░░", "██████", "⭐⭐⭐", "<<<>>>", "@@@", "# # #", "----", "- - -"].forEach(l => assert.equal(eng._ehLinhaSeparadora(l), true, l));
        ["##", "#", "#1", "A:", "###:", "|||", ":::", "R$ 10", "+ 1234", "##a", "10,00 PIX", "", "   ", null, undefined].forEach(l => assert.equal(eng._ehLinhaSeparadora(l), false, String(l)));
    });
    test("exemplo com ### e %%%: formato, colar de volta e estabilidade", () => {
        const cfg = { pedidos: { unidade: "#", quantidade: 36 }, vendedor: { unidade: "%", quantidade: 36 } };
        const H = "#".repeat(36), Q = "%".repeat(36);
        const esperado = [
            "6 - VENDEDOR A:",
            "250,00" + T + "CREDITO" + T + "2770(R$9,79)",
            "+ 2994(R$34,62) 8702(R$205,59)",
            H,
            "30,00" + T + "PIX" + T + "1234(R$10,00)",
            Q,
            "7 - VENDEDOR B:",
            "10,00" + T + "PIX" + T + "1234(R$10,00)",
            H,
            "5,00" + T + "PIX" + T + "5678(R$5,50)",
            Q, "", ""
        ];
        const a = f(ENTRADA, cfg);
        assert.deepEqual(a, esperado);
        assert.deepEqual(f(a, cfg), a);                         // colar de volta
        assert.deepEqual(f(f(a, cfg), cfg), a);
    });
    test("trocar de configuração sobre uma saída já formatada converge para a formatação direta", () => {
        const cfgs = [
            null,
            { pedidos: { unidade: "#", quantidade: 36 }, vendedor: { unidade: "%", quantidade: 36 } },
            { pedidos: { unidade: "=-", quantidade: 10 }, vendedor: { ligado: false } },
            { pedidos: { ligado: false }, vendedor: { unidade: "━", quantidade: 30 } },
            { pedidos: { ligado: false }, vendedor: { ligado: false } },
            { ativo: false },
            { pedidos: { unidade: "+ ", quantidade: 6 }, vendedor: { unidade: "~", quantidade: 3 } },
            { pedidos: { unidade: "•", quantidade: 200 }, vendedor: { unidade: "█", quantidade: 1 } }
        ];
        cfgs.forEach((c1, i) => cfgs.forEach((c2, j) => {
            const direto = f(ENTRADA, c2);
            assert.deepEqual(f(f(ENTRADA, c1), c2), direto, "de " + i + " para " + j);
            assert.deepEqual(f(direto, c2), direto, "estável " + j);
        }));
    });
    test("separador do vendedor desligado: uma linha em branco entre os vendedores", () => {
        const a = f(ENTRADA, { vendedor: { ligado: false } });
        assert.deepEqual(a, [
            "6 - VENDEDOR A:",
            "250,00" + T + "CREDITO" + T + "2770(R$9,79)",
            "+ 2994(R$34,62) 8702(R$205,59)",
            P,
            "30,00" + T + "PIX" + T + "1234(R$10,00)",
            "",
            "7 - VENDEDOR B:",
            "10,00" + T + "PIX" + T + "1234(R$10,00)",
            P,
            "5,00" + T + "PIX" + T + "5678(R$5,50)",
            "", ""
        ]);
        assert.deepEqual(f(a, { vendedor: { ligado: false } }), a);
        // várias linhas em branco entre os vendedores viram uma só
        const mais = ["A:", "10,00" + T + "PIX", "", "", "", "B:", "5,00" + T + "PIX"];
        assert.deepEqual(f(mais, { vendedor: { ligado: false } }), ["A:", "10,00" + T + "PIX", "", "B:", "5,00" + T + "PIX"]);
        // sem linha em branco na entrada, passa a haver uma
        assert.deepEqual(f(["A:", "10,00" + T + "PIX", "B:", "5,00" + T + "PIX"], { vendedor: { ligado: false } }), ["A:", "10,00" + T + "PIX", "", "B:", "5,00" + T + "PIX"]);
    });
    test("separador de pedidos desligado: nada entre os pedidos; o do vendedor continua", () => {
        const a = f(ENTRADA, { pedidos: { ligado: false } });
        assert.equal(a.filter(l => l === P).length, 0);
        assert.equal(a.filter(l => l === V).length, 2);
        assert.deepEqual(f(a, { pedidos: { ligado: false } }), a);
    });
    test("chave geral desligada: sem separadores e com uma linha em branco entre os vendedores", () => {
        const a = f(ENTRADA, { ativo: false });
        assert.deepEqual(a, [
            "6 - VENDEDOR A:",
            "250,00" + T + "CREDITO" + T + "2770(R$9,79)",
            "+ 2994(R$34,62) 8702(R$205,59)",
            "30,00" + T + "PIX" + T + "1234(R$10,00)",
            "",
            "7 - VENDEDOR B:",
            "10,00" + T + "PIX" + T + "1234(R$10,00)",
            "5,00" + T + "PIX" + T + "5678(R$5,50)",
            "", ""
        ]);
        assert.deepEqual(f(a, { ativo: false }), a);
        // a saída com separadores, colada de volta com a chave desligada, perde as linhas separadoras
        assert.deepEqual(f(f(ENTRADA, null), { ativo: false }), a);
    });
    test("separadores recebidos de fora que não valem como separador voltam ao padrão", () => {
        const base = eng._comSeparadoresDePedidos(ENTRADA, 36);
        [{ pedidos: "123", vendedor: "ab" }, { pedidos: "A:", vendedor: "10,00 PIX" }, { pedidos: "##", vendedor: "|||" }, {}, null, undefined, 5, "x"]
            .forEach(sp => assert.deepEqual(eng._comSeparadoresDePedidos(ENTRADA, 36, sp), base, JSON.stringify(sp)));
        // "" desliga; texto válido é usado (sem espaços nas pontas)
        assert.equal(eng._comSeparadoresDePedidos(ENTRADA, 36, { pedidos: "" }).filter(l => l === P).length, 0);
        assert.ok(eng._comSeparadoresDePedidos(ENTRADA, 36, { pedidos: "  ====  " }).includes("===="));
    });
    test("pedido com texto livre e títulos: a configuração não mexe no que não é pedido", () => {
        const l = ["Vendedor 1:", "10,00" + T + "PIX", "OBS: entregar hoje", "20,00" + T + "PIX", "Vendedor 2:", "5,00" + T + "PIX"];
        const cfg = { pedidos: { unidade: "#", quantidade: 5 }, vendedor: { unidade: "%", quantidade: 5 } };
        const a = f(l, cfg);
        assert.deepEqual(a, ["Vendedor 1:", "10,00" + T + "PIX", "OBS: entregar hoje", "20,00" + T + "PIX", "%%%%%", "Vendedor 2:", "5,00" + T + "PIX", "%%%%%"]);
        assert.deepEqual(f(a, cfg), a);
    });
    test("aleatório: idempotência, convergência e conteúdo preservado com configurações válidas", () => {
        let semente = 20261216;
        const rnd = () => { semente = (semente + 0x6D2B79F5) | 0; let t = Math.imul(semente ^ (semente >>> 15), 1 | semente); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const pick = a => a[Math.floor(rnd() * a.length)];
        const simbolos = ["#", "%", "▒", "↑↓", "-", "=", "*", "•", "~", "+ ", "<>", "░", "$", "@@"];
        const cfgAleatoria = () => ({
            ativo: rnd() < 0.85,
            pedidos: { ligado: rnd() < 0.8, unidade: pick(simbolos), quantidade: 1 + Math.floor(rnd() * 60) },
            vendedor: { ligado: rnd() < 0.8, unidade: pick(simbolos), quantidade: 1 + Math.floor(rnd() * 60) }
        });
        const linhaAleatoria = () => {
            const r = rnd();
            if (r < 0.15) return pick(["Vendedor 1:", "6 - VENDEDOR A:", "CLIENTE B:"]);
            if (r < 0.30) return "";
            if (r < 0.38) return pick(["OBS: entregar hoje", "texto livre", "- - -"]);
            const base = (1 + Math.floor(rnd() * 900)) + ",00" + T + pick(["PIX", "CREDITO"]);
            if (rnd() < 0.5) return base;
            const n = 1 + Math.floor(rnd() * 9), cods = [];
            for (let i = 0; i < n; i++) cods.push((1000 + Math.floor(rnd() * 8000)) + "(R$" + (1 + Math.floor(rnd() * 99)) + ",50)");
            return base + T + cods.join(" ");
        };
        const util = l => l.filter(x => x.trim() && !eng._ehLinhaSeparadora(x));
        for (let it = 0; it < 1500; it++) {
            const n = Math.floor(rnd() * 14), x = [];
            for (let i = 0; i < n; i++) x.push(linhaAleatoria());
            const c1 = cfgAleatoria(), c2 = cfgAleatoria();
            const a = f(x, c1);
            assert.deepEqual(f(a, c1), a, "idempotência " + it);
            assert.deepEqual(f(a, c2), f(x, c2), "convergência " + it);
            // as linhas de conteúdo (sem separadores e sem brancos) são as mesmas, na mesma ordem, depois de juntar as quebras
            const junta = l => util(eng._juntarLinhasQuebradas(l).linhas);
            assert.deepEqual(junta(a), junta(x), "conteúdo " + it);
        }
    });
});

// ── 14. Regressão — Combinar não achava valores altos (DP_MAX_CENTS) ─────────
// Bug relatado: "valores altos nunca são achados" no modo Combinar. Causa:
// DP_MAX_CENTS era 60000 (R$600) — qualquer alvo acima disso pulava o DP
// inteiro e caía num força-bruta de no máximo 4 itens, que quase nunca fecha
// somas grandes. Corrigido: teto do DP subiu pra R$1200 + fallback guloso
// para valores ainda maiores (soma vários itens até fechar a faixa).
describe("regressão — Combinar em valores altos (acima do antigo teto de R$600)", () => {
    test("valor de R$800 (acima do teto antigo, dentro do novo teto do DP) encontra combinação exata", () => {
        const pool = [item("A", 50, 20), item("B", 33.5, 20), item("C", 16.5, 20)];
        const r = _autoEncontrarMelhorComRepeticao(pool, 800, 40, {}, {}, 0);
        assert.ok(r, "deveria encontrar uma combinação para R$800");
        assert.ok(r.soma >= 800 - 0.01 && r.soma <= 840 + 0.01,
            "soma " + r.soma + " deveria estar em [800, 840]");
    });

    test("valor de R$3200 (acima do novo teto do DP) ainda encontra combinação via fallback guloso", () => {
        const pool = [];
        for (let i = 0; i < 40; i++) pool.push(item("C" + i, 5 + (i % 13) * 7.35, 20));
        const r = _autoEncontrarMelhorComRepeticao(pool, 3200, 40, {}, {}, 0);
        assert.ok(r, "deveria encontrar uma combinação para R$3200 (fallback guloso)");
        assert.ok(r.soma >= 3200 - 0.01, "soma " + r.soma + " deveria ser >= 3200");
        assert.ok(r.soma <= 3200 + 40 + 40 + 0.01, "soma " + r.soma + " deveria respeitar a faixa de tolerância");
    });

    test("encontrarCombinacoesComRepeticaoAsync entrega ao menos 1 combinação para valor alto", (_, done) => {
        const pool = [];
        for (let i = 0; i < 30; i++) pool.push(item("D" + i, 8 + (i % 11) * 6.2, 15));
        encontrarCombinacoesComRepeticaoAsync(pool, 1500, function(combos) {
            try {
                assert.ok(combos.length > 0, "deveria achar ao menos 1 combinação para R$1500");
                combos.forEach(c => assert.ok(c.soma >= 1500 - 0.01));
                done();
            } catch (e) { done(e); }
        }, { estoqueMinimo: 0 });
    });

    test("fallback guloso nunca ultrapassa o teto da faixa (valor + faixaExtra + 40)", () => {
        const pool = [item("X", 999, 50)];
        const r = _autoEncontrarMelhorComRepeticao(pool, 5000, 40, {}, {}, 0);
        if (r) {
            const alvoMax = 5000 + 40 + 40;
            assert.ok(r.soma <= alvoMax + 0.01, "soma " + r.soma + " não deveria ultrapassar " + alvoMax);
        }
    });
});
describe("regressão — reaproveitamento com piso de estoque", () => {
    test("5 linhas corretas + 6ª nula (piso=5, estoque=20)", () => {
        const it   = item("08395", 16.90, 20);
        const usos = {};
        function rodar(val) {
            const pool = [it].filter(i => _qtdMaximaDisponivel(i, usos, null, 5) > 0);
            let r = _autoEncontrarMelhorComRepeticao(pool, val, 0, usos, null, 5);
            r = _validarResultadoPadrao(r, 5, usos, 5, []);
            if (r) r.itens.forEach(i => { usos[i.codigo] = (usos[i.codigo]||0)+1; });
            return r;
        }
        const linhas = [1,2,3,4,5].map(() => rodar(50));
        assert.ok(linhas.every(Boolean), "5 combinações devem ser encontradas");
        assert.equal(usos["08395"], 15, "3 unidades×5 linhas = 15 usos acumulados");
        assert.equal(rodar(50), null, "6ª linha retorna null — estoque atingiu o piso");
    });
});
// ─────────────────────────────────────────────────────────────────────────────
// REGRESSÃO — encontrarGruposAsync (modo Agrupar) não deve duplicar combinações
// ─────────────────────────────────────────────────────────────────────────────
// Bug original: os laços de pares/triplas varriam o array de candidatos
// inteiro (0..n) em vez de índices estritamente crescentes, gerando o MESMO
// conjunto de itens várias vezes (par {A,B} contado como (A,B) e (B,A); tripla
// {A,B,C} gerada a partir de cada âncora separadamente). Isso inflava o
// resultado com cards duplicados na UI. Fix: índices crescentes (a<b / a<b<c)
// + deduplicação final por assinatura de códigos ordenados.
describe("regressão — Agrupar não duplica combinações (pares/triplas)", () => {
    test("par simples {A,B}: aparece uma única vez, não (A,B)+(B,A)", (_, done) => {
        const itens = [item("A", 10, 5), item("B", 10, 5)];
        encontrarGruposAsync(itens, 20, function(grupos) {
            try {
                assert.equal(grupos.length, 1, "deveria haver exatamente 1 grupo para {A,B}");
                assert.deepEqual(grupos[0].itens.map(i => i.codigo).sort(), ["A", "B"]);
                done();
            } catch (e) { done(e); }
        }, null, null, {});
    });

    test("catálogo pequeno (A,B,C): nenhuma assinatura de combinação se repete", (_, done) => {
        const itens = [item("A", 10, 5), item("B", 10, 5), item("C", 20, 5)];
        encontrarGruposAsync(itens, 20, function(grupos) {
            try {
                const assinaturas = grupos.map(g => g.itens.map(i => i.codigo).slice().sort().join("|"));
                const unicas = new Set(assinaturas);
                assert.equal(assinaturas.length, unicas.size,
                    "cada combinação de itens deve aparecer no máximo 1 vez — encontrado: " + JSON.stringify(assinaturas));
                done();
            } catch (e) { done(e); }
        }, null, null, {});
    });

    test("tripla {A,B,C}: soma correta e um único card (não 3, um por âncora)", (_, done) => {
        const itens = [item("A", 10, 5), item("B", 10, 5), item("C", 10, 5)];
        encontrarGruposAsync(itens, 30, function(grupos) {
            try {
                const triplas = grupos.filter(g => g.itens.length === 3);
                assert.equal(triplas.length, 1, "deveria haver exatamente 1 tripla para {A,B,C} somando 30");
                assert.deepEqual(triplas[0].itens.map(i => i.codigo).sort(), ["A", "B", "C"]);
                done();
            } catch (e) { done(e); }
        }, null, null, {});
    });

    test("catálogo maior (10 itens): nenhuma duplicata de assinatura em nenhum grupo retornado", (_, done) => {
        const itens = [];
        for (let i = 0; i < 10; i++) itens.push(item("P" + i, 5 + i * 3.7, 10));
        encontrarGruposAsync(itens, 50, function(grupos) {
            try {
                const assinaturas = grupos.map(g => g.itens.map(i => i.codigo).slice().sort().join("|"));
                const unicas = new Set(assinaturas);
                assert.equal(assinaturas.length, unicas.size, "não deve haver combinações duplicadas");
                // cada grupo deve realmente somar dentro da faixa [valor, valor+40]
                grupos.forEach(g => {
                    assert.ok(g.soma >= 50 - 0.01 && g.soma <= 90 + 0.01,
                        "soma " + g.soma + " fora da faixa [50,90]");
                });
                done();
            } catch (e) { done(e); }
        }, null, null, { maxResultados: 50 });
    });

    test("soma EXATA aparece primeiro mesmo com dezenas de pares +R$1 antes dela na lista", (_, done) => {
        // Bug real: 40 itens de R$50,50 (mais estoque, vêm primeiro) formam 780
        // pares de R$101,00; o par exato R$60+R$40 está no fim da lista. A busca
        // antiga parava nos 30 primeiros pares e mostrava "+R$1,00".
        const itens = [];
        for (let i = 0; i < 40; i++) itens.push(item("A" + i, 50.5, 100 - i));
        itens.push(item("X", 60, 5), item("Y", 40, 5));
        encontrarGruposAsync(itens, 100, function(grupos) {
            try {
                assert.equal(grupos[0].diff, 0);
                assert.deepEqual(grupos[0].itens.map(i => i.codigo).sort(), ["X", "Y"]);
                grupos.forEach((g, i) => { if (i) assert.ok(grupos[i - 1].diff <= g.diff, "fora de ordem"); });
                done();
            } catch (e) { done(e); }
        }, null, null, {});
    });

    test("tripla exata é encontrada mesmo havendo muitos pares acima do alvo", (_, done) => {
        const itens = [];
        for (let i = 0; i < 40; i++) itens.push(item("B" + i, 50.5, 100 - i));
        itens.push(item("T1", 30, 5), item("T2", 30, 5), item("T3", 40, 5));
        encontrarGruposAsync(itens, 100, function(grupos) {
            try {
                assert.equal(grupos[0].diff, 0);
                assert.deepEqual(grupos[0].itens.map(i => i.codigo).sort(), ["T1", "T2", "T3"]);
                done();
            } catch (e) { done(e); }
        }, null, null, {});
    });

    test("nenhum grupo tem mais de 3 itens (fase de subset-sum/DP removida — só pares e triplas)", (_, done) => {
        const itens = [];
        for (let i = 0; i < 12; i++) itens.push(item("Q" + i, 3 + i * 2.5, 10));
        encontrarGruposAsync(itens, 60, function(grupos) {
            try {
                grupos.forEach(g => {
                    assert.ok(g.itens.length === 2 || g.itens.length === 3,
                        "grupo com " + g.itens.length + " itens — esperado apenas pares ou triplas");
                });
                done();
            } catch (e) { done(e); }
        }, null, null, { maxResultados: 50 });
    });
});
// ── Palavras proibidas: detecção e ajuste automático do formato ─────────────
describe("_normalizarListaProibidos", () => {
    const n = _normalizarListaProibidos;
    test("formato aceito (um por linha, maiúsculas) não é alterado", () => {
        const r = n("FARO\nBIOFRESH");
        assert.deepEqual(r.termos, ["FARO", "BIOFRESH"]);
        assert.equal(r.alterado, false);
    });
    test("CRLF e linha final vazia contam como formato aceito", () => {
        assert.equal(n("FARO\r\nBIOFRESH\n").alterado, false);
    });
    test("vírgula, ponto e vírgula, | e tab viram um por linha", () => {
        const r = n("faro, biofresh;golden | pipicat\tsyntec");
        assert.equal(r.texto, "FARO\nBIOFRESH\nGOLDEN\nPIPICAT\nSYNTEC");
        assert.equal(r.alterado, true);
    });
    test("vírgula entre dígitos é decimal e não separa", () => {
        assert.deepEqual(n("RACAO 1,5KG, PETISCO").termos, ["RACAO 1,5KG", "PETISCO"]);
    });
    test("lista JSON colada é aceita", () => {
        assert.deepEqual(n('["faro", "Biofresh"]').termos, ["FARO", "BIOFRESH"]);
    });
    test("remove aspas, espaços extras, vazios e repetidos (conta repetidos)", () => {
        const r = n('  "faro"  \n\n  nd   caes \nFARO');
        assert.deepEqual(r.termos, ["FARO", "ND CAES"]);
        assert.equal(r.duplicados, 1);
    });
    test("array e entrada vazia/nula", () => {
        assert.deepEqual(n([" faro", "FARO", null]).termos, ["FARO"]);
        assert.deepEqual(n("").termos, []);
        assert.deepEqual(n(null).termos, []);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// SERVIDOR (consulta-estoque.js) — carregado com um node-firebird FALSO
// ═════════════════════════════════════════════════════════════════════════════
const Module = require("node:module");
const fs     = require("node:fs");
const path   = require("node:path");

// Pasta temporária de um teste, removida ao final dele (a suíte não deixa arquivos para trás).
// O sufixo aleatório do sistema pode, por acaso, formar um termo de cópia (ex.: "tmp1"):
// nesse caso a pasta é apagada e sorteada de novo, para não afetar os testes da ordem.
function pastaTemp(t, prefixo) {
    const srv = require("./consulta-estoque.js");
    let dir = null;
    for (let i = 0; i < 20; i++) {
        dir = fs.mkdtempSync(path.join(require("os").tmpdir(), prefixo));
        if (!srv._pareceCopia(path.join(dir, "BANCO.FDB"))) break;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
    t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
    return dir;
}

// Banco falso, configurável por teste.
const bancoFalso = {
    linhas: [],          // linhas da tabela ESTOQUE
    falharLp: false,     // consulta da lista personalizada devolve erro
    attachs: 0,
    sqls: []
};

function linhaBanco(codigo, descricao, estoque, preco, ativo) {
    return { CODIGO: codigo, DESCRICAO: descricao, ESTOQUE: estoque, PRECO: preco,
             CODBARRAS: "", ULTIMAVENDA: null, ATIVO: ativo == null ? null : ativo };
}

const firebirdFalso = {
    ISOLATION_READ_UNCOMMITTED: 1,
    ISOLATION_READ_COMMITTED: 2,
    attach(opts, cb) {
        bancoFalso.attachs++;
        const db = {
            detach() {},
            transaction(iso, cbTx) {
                cbTx(null, {
                    rollback(cbR) { if (cbR) cbR(); },
                    query(sql, params, cbQ) {
                        bancoFalso.sqls.push(sql);
                        setImmediate(() => {
                            if (sql.includes("RDB$RELATIONS")) return cbQ(null, [{ T: "ESTOQUE" }]);
                            if (sql.includes("RDB$RELATION_FIELDS")) {
                                return cbQ(null, ["CODIGO", "DESCRICAO", "QTD_ATUAL", "PRECO", "ATIVO"].map(c => ({ C: c })));
                            }
                            if (sql.includes("GROUP BY")) {
                                if (bancoFalso.falharContagem) return cbQ(new Error("falha simulada"));
                                const porValor = new Map();
                                bancoFalso.linhas.forEach(l => porValor.set(l.ATIVO, (porValor.get(l.ATIVO) || 0) + 1));
                                return cbQ(null, [...porValor].map(([V, N]) => ({ V, N })));
                            }
                            if (sql.includes("SELECT FIRST")) {
                                const fora = (sql.match(/NOT IN \(([^)]*)\)/) || [, ""])[1].split(", ").map(v => v.slice(1, -1));
                                return cbQ(null, bancoFalso.linhas.filter(l => l.ESTOQUE > 0)
                                    .filter(l => !fora.includes(l.ATIVO)));
                            }
                            if (sql.includes(" IN (")) {
                                if (bancoFalso.falharLp) return cbQ(new Error("falha simulada"));
                                return cbQ(null, bancoFalso.linhas.filter(l => params.includes(l.CODIGO)));
                            }
                            cbQ(new Error("SQL inesperado no teste: " + sql));
                        });
                    }
                });
            }
        };
        setImmediate(() => cb(null, db));
    }
};

function carregarServidorComFirebirdFalso() {
    const requireOriginal = Module.prototype.require;
    Module.prototype.require = function(id) {
        if (id === "node-firebird") return firebirdFalso;
        return requireOriginal.apply(this, arguments);
    };
    try {
        return require("./consulta-estoque.js");
    } finally {
        Module.prototype.require = requireOriginal;
    }
}

const srv = carregarServidorComFirebirdFalso();

describe("leitura de códigos por foto (ocr-digitos.js)", () => {
    const OCR = require("./ocr-digitos.js");
    const fsT = require("fs");
    const srcModelos = fsT.readFileSync(require("path").join(__dirname, "ocr-digitos-modelos.js"), "utf8");
    OCR.MODELOS = new Function(srcModelos + "; return OCR_DIGITOS_MODELOS;")();
    // probabilidades "quase certas" para montar casos de decisão
    const certo = d => { const p = new Float32Array(11).fill(0.001); p[d] = 0.99; return p; };
    const meio = (a, b) => { const p = new Float32Array(11).fill(0.001); p[a] = 0.55; p[b] = 0.44; return p; };
    test("_chave ignora zeros à esquerda", () => {
        assert.equal(OCR._chave("02990"), "2990");
        assert.equal(OCR._chave("0"), "0");
    });
    test("arquivo de modelos traz duas redes completas", () => {
        assert.equal(OCR.MODELOS.length, 2);
        const m = OCR._carregarModelo(OCR.MODELOS[0]);
        assert.equal(m.c1w.length, 16 * 9);
        assert.equal(m.d2w.length, 64 * 11);
    });
    test("rede reconhece um traço vertical como 1 e um anel como 0", () => {
        const m = OCR._carregarModelo(OCR.MODELOS[0]);
        const um = new Float32Array(784), zero = new Float32Array(784);
        for (let y = 4; y < 24; y++) { um[y * 28 + 13] = 1; um[y * 28 + 14] = 1; }
        for (let a = 0; a < 360; a += 2) {
            const x = Math.round(14 + 6 * Math.cos(a * Math.PI / 180)), y = Math.round(14 + 9 * Math.sin(a * Math.PI / 180));
            zero[y * 28 + x] = 1; zero[y * 28 + x + 1] = 1;
        }
        const pu = OCR._classificar(m, um), pz = OCR._classificar(m, zero);
        assert.equal(pu.indexOf(Math.max(...pu)), 1);
        assert.equal(pz.indexOf(Math.max(...pz)), 0);
    });
    test("_decidirCodigo: leitura segura que existe no banco sai como ok", () => {
        const r = OCR._decidirCodigo([certo(2), certo(9), certo(9), certo(0)], t => t === "2990");
        assert.equal(r.status, "ok");
        assert.equal(r.texto, "2990");
    });
    test("_decidirCodigo: sem lista do banco, leitura segura nunca sai como ok", () => {
        const r = OCR._decidirCodigo([certo(2), certo(9), certo(9), certo(0)], null);
        assert.equal(r.texto, "2990");
        assert.equal(r.status, "duvida");
    });
    test("_decidirHipoteses: sem lista do banco, duas divisões plausíveis também não saem como ok", () => {
        const r = OCR._decidirHipoteses([
            { probs: [certo(1), certo(0), certo(3), certo(2)], pen: 0 },
            { probs: [certo(1), certo(0), certo(1), certo(3), certo(2)], pen: 0.2 }
        ], null);
        assert.equal(r.texto, "1032");
        assert.equal(r.status, "duvida");
    });
    test("_decidirCodigo: dígito em dúvida é resolvido pelo banco", () => {
        // 2?90 com o 2º dígito 9 (55%) ou 4 (44%): só 2490 existe → corrigido/dúvida, nunca ok
        const r = OCR._decidirCodigo([certo(2), meio(9, 4), certo(9), certo(0)], t => t === "2490");
        assert.equal(r.texto, "2490");
        assert.notEqual(r.status, "ok");
    });
    test("_decidirCodigo: \"1\" perdido no começo vira sugestão para conferir", () => {
        const r = OCR._decidirCodigo([certo(0), certo(9), certo(3), certo(0)], t => t === "10930");
        assert.equal(r.texto, "10930");
        assert.equal(r.status, "duvida");
    });
    test("_decidirHipoteses: divisão alternativa que existe no banco vence a que não existe", () => {
        // "00" encostado: lido inteiro como "6" (156 não existe) ou dividido em "0","0" (1500 existe)
        const r = OCR._decidirHipoteses([
            { probs: [certo(1), certo(5), certo(6)], pen: 0 },
            { probs: [certo(1), certo(5), certo(0), certo(0)], pen: 0.3 }
        ], t => t === "1500");
        assert.equal(r.texto, "1500");
    });
    test("_decidirHipoteses: duas leituras plausíveis que existem → confira, nunca ok", () => {
        const r = OCR._decidirHipoteses([
            { probs: [certo(1), certo(0), certo(3), certo(2)], pen: 0 },
            { probs: [certo(1), certo(0), certo(1), certo(3), certo(2)], pen: 0.2 }
        ], t => t === "1032" || t === "10132");
        assert.equal(r.status, "duvida");
    });
    test("_decidirCodigo: leitura segura de código fora do estoque → confira (não some como ilegível)", () => {
        const r = OCR._decidirCodigo([certo(7), certo(0), certo(6), certo(9)], () => false);
        assert.equal(r.status, "duvida");
        assert.equal(r.foraDoEstoque, true);
        assert.equal(r.texto, "7069");
    });
    test("_decidirCodigo: leitura fraca e nada parecido no banco → ilegível", () => {
        const fraco = d => { const p = new Float32Array(11).fill(0.05); p[d] = 0.5; return p; };
        const r = OCR._decidirCodigo([fraco(7), fraco(7), fraco(7)], () => false);
        assert.equal(r.status, "ilegivel");
    });
    test("rede: letra (H deitado) não é lida como número", () => {
        const m = OCR._carregarModelo(OCR.MODELOS[0]);
        const h = new Float32Array(784);
        // "H" deitado: duas barras horizontais ligadas por uma vertical
        for (let x = 4; x < 24; x++) { h[8 * 28 + x] = 1; h[9 * 28 + x] = 1; h[19 * 28 + x] = 1; h[20 * 28 + x] = 1; }
        for (let y = 8; y < 21; y++) { h[y * 28 + 13] = 1; h[y * 28 + 14] = 1; }
        const p = OCR._classificar(m, h);
        assert.equal(p.indexOf(Math.max(...p)), 10);
    });
    test("segmentação: dígito cortado pela borda da foto volta para o código vizinho", () => {
        const W = 320, H = 240, t = new Float32Array(W * H);
        const ret = (x0, y0, w, h, cheio) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++)
            if (cheio || x < x0 + 3 || x >= x0 + w - 3 || y < y0 + 3 || y >= y0 + h - 3) t[y * W + x] = 1; };
        ret(0, 100, 4, 30, true);                                  // "1" rente à borda esquerda
        [12, 36, 60, 84].forEach(x => ret(x, 100, 18, 30, false));  // "0000"
        ret(W - 4, 100, 4, 30, true);                              // traço na borda direita, longe de tudo
        const seg = OCR._segmentar({ W, H }, t);
        assert.equal(seg.palavras.length, 1);
        const p = seg.palavras[0];
        assert.equal(p.cortado, true);
        assert.equal(p.glifos.length, 5);
        assert.equal(p.glifosSemCorte.length, 4);
        assert.equal(p.x, 0);
    });
    test("tela: \"Adicionar à lista\" avisa quando há caixas desmarcadas", () => {
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const i = src.indexOf("function _ocrAdicionar()"), f = src.indexOf("function _ocrAdicionarExecutar()");
        assert.ok(i > 0 && f > i);
        const corpo = src.slice(i, f);
        assert.match(corpo, /_modalConfirm\(/);
        assert.match(corpo, /caixas desmarcadas/);
        assert.match(corpo, /Prosseguir/);
    });
    // Coluna de três códigos lidos; a altura do dígito usada é 36.
    const cx = (x, y, w, h) => ({ x, y, w, h });
    const colunaLida = x => [cx(x, 90, 100, 45), cx(x, 330, 100, 45), cx(x, 420, 100, 45)];

    test("_avisosPerdidos: número partido em dois vira um único aviso, na ordem da folha", () => {
        const r = OCR._avisosPerdidos([cx(247, 226, 49, 47), cx(355, 229, 72, 39)], colunaLida(270), 36);
        assert.deepEqual(r, [{ x: 247, y: 226, w: 180, h: 47, indice: 1 }]);
    });

    test("_avisosPerdidos: pedaço largo descartado é avisado, inclusive no fim da coluna", () => {
        const r = OCR._avisosPerdidos([cx(285, 719, 109, 49)], colunaLida(280), 36);
        assert.deepEqual(r, [{ x: 285, y: 719, w: 109, h: 49, indice: 3 }]);
    });

    test("_avisosPerdidos: sujeira, borda, mancha larga e coluna curta não geram aviso", () => {
        const col = colunaLida(280);
        assert.equal(OCR._avisosPerdidos([cx(298, 227, 20, 20)], col, 36).length, 0);
        assert.equal(OCR._avisosPerdidos([cx(300, 227, 40, 40)], col, 36).length, 0);
        assert.equal(OCR._avisosPerdidos([Object.assign(cx(285, 227, 90, 45), { naBorda: true })], col, 36).length, 0);
        assert.equal(OCR._avisosPerdidos([cx(150, 227, 400, 45)], col, 36).length, 0);
        assert.equal(OCR._avisosPerdidos([cx(285, 227, 90, 45)], col.slice(0, 2), 36).length, 0);
        assert.equal(OCR._avisosPerdidos([cx(700, 227, 90, 45)], col, 36).length, 0);
    });

    test("_avisosPerdidos: pedaço ao lado de um código já lido não gera aviso", () => {
        assert.equal(OCR._avisosPerdidos([cx(385, 332, 60, 40)], colunaLida(280), 36).length, 0);
    });

    test("_avisosPerdidos: coluna vizinha não esconde o aviso, e a ordem é a da folha", () => {
        // Colunas apertadas: 280..380 e 440..540 (vão de 60, menor que o dobro de 36).
        const duas = colunaLida(280).concat([cx(440, 90, 100, 45), cx(440, 227, 100, 45), cx(440, 420, 100, 45)]);
        assert.deepEqual(OCR._avisosPerdidos([cx(285, 227, 90, 45)], duas, 36), [{ x: 285, y: 227, w: 90, h: 45, indice: 1 }]);
        const r = OCR._avisosPerdidos([cx(285, 560, 90, 45), cx(285, 500, 90, 45)], colunaLida(280), 36);
        assert.deepEqual(r.map(a => [a.y, a.indice]), [[500, 3], [560, 3]]);
    });

    test("_qualidade: o aviso de não lido não baixa a média", () => {
        assert.equal(OCR._qualidade([{ texto: "1234", status: "ok", confianca: 1 }, { texto: "", status: "ilegivel", confianca: 0, perdido: true }]), 1);
    });

    test("_girar: 90, 180 e 270 graus no sentido horário", () => {
        // imagem 3x2: pontos 1 2 3 na primeira linha e 4 5 6 na segunda
        const data = new Uint8ClampedArray(24);
        [1, 2, 3, 4, 5, 6].forEach((v, i) => { data[i * 4] = v; });
        const ver = g => { const r = OCR._girar({ width: 3, height: 2, data }, g); return [r.width, r.height, Array.from(r.data).filter((_, i) => i % 4 === 0)]; };
        assert.deepEqual(ver(90), [2, 3, [4, 1, 5, 2, 6, 3]]);
        assert.deepEqual(ver(180), [3, 2, [6, 5, 4, 3, 2, 1]]);
        assert.deepEqual(ver(270), [2, 3, [3, 6, 2, 5, 1, 4]]);
    });
    test("_qualidade: ilegível e leitura curta contam como zero", () => {
        const c = (texto, status, confianca) => ({ texto, status, confianca });
        assert.equal(OCR._qualidade([]), 0);
        assert.equal(OCR._qualidade([c("1234", "ok", 1), c("11", "duvida", 1), c("1234", "ilegivel", 1), c("567", "duvida", 0.5)]), 0.375);
    });

    test("lerImagem: folha em branco não tem códigos; imagem inválida é recusada", async () => {
        const W = 200, H = 150, d = new Uint8ClampedArray(W * H * 4).fill(235);
        const r = await OCR.lerImagem({ width: W, height: H, data: d }, {});
        assert.equal(r.codigos.length, 0);
        await assert.rejects(OCR.lerImagem(null, {}));
    });
    test("lerImagem: se aoProgredir lançar erro (cancelar), a leitura é recusada e para", async () => {
        const W = 200, H = 150, d = new Uint8ClampedArray(W * H * 4).fill(235);
        let chamadas = 0;
        await assert.rejects(
            OCR.lerImagem({ width: W, height: H, data: d }, { aoProgredir() { chamadas++; throw new Error("Leitura cancelada."); } }),
            /Leitura cancelada\./);
        assert.equal(chamadas, 1, "depois do erro não há mais avisos de progresso");
    });
});

describe("registro dos códigos digitados na leitura por foto (ocr-manual.log)", () => {
    const fsT = require("node:fs");
    const base = (extra) => Object.assign({ tipo: "manual", codigo: "4417" }, extra || {});

    test("_higienizarEventosOcr: o que não é lista vira lista vazia", () => {
        [undefined, null, "x", 5, {}, { 0: base() }].forEach(v => {
            const h = srv._higienizarEventosOcr(v);
            assert.deepEqual(h.eventos, []);
            assert.equal(h.descartados, 0);
        });
    });
    test("_higienizarEventosOcr: guarda só os campos conhecidos (imagem e extras são descartados)", () => {
        const h = srv._higienizarEventosOcr([base({
            imagem: "data:image/png;base64,AAAA", pixels: [1, 2, 3], extra: { a: 1 },
            foto: { nome: "folha.jpg", tamanho: 1234, imagem: "data:image/png;base64,BBBB" }
        })]);
        assert.equal(h.eventos.length, 1);
        const json = JSON.stringify(h.eventos);
        assert.ok(!json.includes("data:image"));
        assert.ok(!json.includes("pixels") && !json.includes("extra"));
        assert.deepEqual(Object.keys(h.eventos[0]).sort(),
            ["alternativas", "codigo", "confianca", "foto", "lido", "noEstoque", "origemPosicao", "posicao", "status", "tipo"]);
        assert.deepEqual(Object.keys(h.eventos[0].foto).sort(),
            ["altura", "alturaOriginal", "detectados", "indice", "largura", "larguraOriginal", "nome", "rotacao", "tamanho", "total"]);
    });
    test("_higienizarEventosOcr: tipo desconhecido, item inválido e código sem dígitos são descartados e contados", () => {
        const h = srv._higienizarEventosOcr([
            base(), base({ tipo: "apagar" }), base({ codigo: "abc" }), base({ codigo: "" }), null, 7, [], "x", base({ codigo: 4418 })
        ]);
        assert.deepEqual(h.eventos.map(e => e.codigo), ["4417", "4418"]);
        assert.equal(h.descartados, 7);
    });
    test("_higienizarEventosOcr: códigos só com dígitos (até 20) e alternativas limitadas", () => {
        const h = srv._higienizarEventosOcr([base({
            codigo: "12a34-5", lido: "9 9", alternativas: ["1", "2x", "", "3", "4", "5", "6", 7, null]
        }), base({ codigo: "1234567890123456789012345" })]);
        assert.equal(h.eventos[0].codigo, "12345");
        assert.equal(h.eventos[0].lido, "99");
        assert.deepEqual(h.eventos[0].alternativas, ["1", "2", "3", "4"]);   // 5 primeiras, sem vazios
        assert.equal(h.eventos[1].codigo.length, 20);
    });
    test("_higienizarEventosOcr: nome da foto sem quebras de linha nem controles, até 80 caracteres", () => {
        const h = srv._higienizarEventosOcr([base({ foto: { nome: "a\nb\r\tc\u0000d" + "x".repeat(200) } })]);
        const nome = h.eventos[0].foto.nome;
        assert.ok(nome.length <= 80);
        assert.ok(!/[\u0000-\u001f]/.test(nome));
        assert.ok(nome.startsWith("a b c d"));
    });
    test("_higienizarEventosOcr: posição, confiança, status e noEstoque conferidos", () => {
        const a = srv._higienizarEventosOcr([base({ posicao: { x: 10.6, y: 20, w: 30, h: 40 }, origemPosicao: "clique",
            confianca: 0.123456, status: "duvida", noEstoque: false })]).eventos[0];
        assert.deepEqual(a.posicao, { x: 11, y: 20, w: 30, h: 40 });
        assert.equal(a.origemPosicao, "clique");
        assert.equal(a.confianca, 0.123);
        assert.equal(a.status, "duvida");
        assert.equal(a.noEstoque, false);
        const b = srv._higienizarEventosOcr([base({ posicao: { x: -1, y: 2, w: 3, h: 4 }, origemPosicao: "clique",
            confianca: 7, status: "qualquer", noEstoque: "sim" })]).eventos[0];
        assert.equal(b.posicao, null);
        assert.equal(b.origemPosicao, "sem");                // sem posição válida, a origem não vale
        assert.equal(b.confianca, null);
        assert.equal(b.status, "");
        assert.equal(b.noEstoque, null);
        const c = srv._higienizarEventosOcr([base({ posicao: { x: 1, y: 2, w: 3 }, confianca: NaN, origemPosicao: "outra" })]).eventos[0];
        assert.equal(c.posicao, null);
        assert.equal(c.confianca, null);
    });
    test("_higienizarEventosOcr: no máximo 100 ocorrências por envio", () => {
        const h = srv._higienizarEventosOcr(Array.from({ length: 130 }, (_, i) => base({ codigo: String(1000 + i) })));
        assert.equal(h.eventos.length, 100);
        assert.equal(h.descartados, 30);
    });

    test("_higienizarEventosOcr: chaves como __proto__ e constructor não passam nem contaminam objetos", () => {
        const lixo = JSON.parse('{"tipo":"manual","codigo":"4417","__proto__":{"admin":true},"constructor":{"x":1},"foto":{"__proto__":{"y":1},"nome":"a"}}');
        const h = srv._higienizarEventosOcr([lixo]);
        assert.equal(h.eventos.length, 1);
        assert.equal(Object.prototype.hasOwnProperty.call(h.eventos[0], "constructor"), false);
        assert.equal(({}).admin, undefined);
        assert.equal(({}).y, undefined);
        assert.ok(!JSON.stringify(h.eventos[0]).includes("admin"));
        // o protótipo dos próprios objetos devolvidos também não foi trocado
        assert.equal(Object.getPrototypeOf(h.eventos[0]), Object.prototype);
        assert.equal(Object.getPrototypeOf(h.eventos[0].foto), Object.prototype);
        assert.equal(h.eventos[0].admin, undefined);
        assert.equal(h.eventos[0].foto.y, undefined);
    });

    // fsp falso: guarda as chamadas e simula um arquivo com um tamanho
    const fspFalso = (tamanho, opc) => {
        opc = opc || {};
        const chamadas = [];
        return {
            chamadas,
            async stat(c) { chamadas.push(["stat", c]); if (tamanho == null) throw new Error("ENOENT"); return { size: tamanho }; },
            async unlink(c) { chamadas.push(["unlink", c]); if (opc.semAnterior) throw new Error("ENOENT"); },
            async rename(a, b) { chamadas.push(["rename", a, b]); },
            simultaneas: 0, maximoSimultaneas: 0,
            async appendFile(c, txt) {
                this.simultaneas++;
                this.maximoSimultaneas = Math.max(this.maximoSimultaneas, this.simultaneas);
                try {
                    const atraso = opc.atrasoPor ? opc.atrasoPor(txt) : (opc.atraso || 0);
                    if (atraso) await new Promise(r => setTimeout(r, atraso));
                    if (opc.falhaAppend) throw new Error("disco cheio");
                    chamadas.push(["append", c, txt]);
                } finally { this.simultaneas--; }
            },
            async readFile(c) { chamadas.push(["read", c]); return "/**\n * @version 9.8.7\n */"; }
        };
    };
    const deps = (fsp, extra) => Object.assign({ fsp, agora: () => new Date("2026-12-17T10:00:00Z"), caminho: "/x/ocr-manual.log", anterior: "/x/ocr-manual.anterior.log", limite: 1000 }, extra || {});
    const ev = (cod) => srv._higienizarEventosOcr([base({ codigo: cod })]).eventos[0];

    test("_registrarEventosOcr: uma linha JSON por ocorrência, com data e versões do leitor (sem endereço da máquina)", async () => {
        const fsp = fspFalso(10);
        const n = await srv._registrarEventosOcr([ev("111"), ev("222")], deps(fsp));
        assert.equal(n, 2);
        const ap = fsp.chamadas.filter(c => c[0] === "append");
        assert.equal(ap.length, 1);
        const linhas = ap[0][2].split("\n");
        assert.equal(linhas.pop(), "");                      // termina com quebra de linha
        assert.equal(linhas.length, 2);
        const o = JSON.parse(linhas[0]);
        assert.equal(o.quando, "2026-12-17T10:00:00.000Z");
        assert.ok(!("origem" in o));                          // nenhum dado da máquina que enviou
        assert.deepEqual(Object.keys(o).slice(0, 3), ["quando", "leitor", "modelos"]);
        assert.equal(o.leitor, "9.8.7");
        assert.equal(o.modelos, "9.8.7");
        assert.equal(o.codigo, "111");
        assert.equal(JSON.parse(linhas[1]).codigo, "222");
    });
    test("_registrarEventosOcr: passou do limite, o arquivo antigo vai para .anterior antes de gravar", async () => {
        const fsp = fspFalso(5000);
        await srv._registrarEventosOcr([ev("111")], deps(fsp));
        const ordem = fsp.chamadas.map(c => c[0]).filter(n => n !== "read");
        assert.deepEqual(ordem, ["stat", "unlink", "rename", "append"]);
        assert.deepEqual(fsp.chamadas.find(c => c[0] === "rename"), ["rename", "/x/ocr-manual.log", "/x/ocr-manual.anterior.log"]);
    });
    test("_registrarEventosOcr: sem arquivo anterior ou sem o arquivo atual, grava normalmente", async () => {
        const a = fspFalso(5000, { semAnterior: true });
        await srv._registrarEventosOcr([ev("111")], deps(a));
        assert.ok(a.chamadas.some(c => c[0] === "append"));
        const b = fspFalso(null);
        await srv._registrarEventosOcr([ev("111")], deps(b));
        assert.ok(!b.chamadas.some(c => c[0] === "rename"));
        assert.ok(b.chamadas.some(c => c[0] === "append"));
    });
    test("_registrarEventosOcr: dentro do limite não gira o arquivo", async () => {
        const fsp = fspFalso(1000);
        await srv._registrarEventosOcr([ev("111")], deps(fsp));
        assert.ok(!fsp.chamadas.some(c => c[0] === "rename" || c[0] === "unlink"));
    });
    test("_registrarEventosOcr: gravações seguidas saem na ordem, sem se misturar", async () => {
        // A primeira gravação é a mais lenta: sem a fila, a última terminaria antes.
        const atraso = { "111": 60, "222": 30, "333": 5 };
        const fsp = fspFalso(10, { atrasoPor: txt => atraso[JSON.parse(txt.trim()).codigo] });
        const ps = ["111", "222", "333"].map(c => srv._registrarEventosOcr([ev(c)], deps(fsp)));
        await Promise.all(ps);
        const cods = fsp.chamadas.filter(c => c[0] === "append").map(c => JSON.parse(c[2].trim()).codigo);
        assert.deepEqual(cods, ["111", "222", "333"]);
        assert.equal(fsp.maximoSimultaneas, 1);               // nunca duas gravações ao mesmo tempo
    });
    test("_registrarEventosOcr: falha ao gravar rejeita, mas a fila continua funcionando", async () => {
        const ruim = fspFalso(10, { falhaAppend: true });
        await assert.rejects(srv._registrarEventosOcr([ev("111")], deps(ruim)), /disco cheio/);
        const bom = fspFalso(10);
        await srv._registrarEventosOcr([ev("222")], deps(bom));
        assert.ok(bom.chamadas.some(c => c[0] === "append"));
    });
    test("_versoesLeitorOcr: sem os arquivos, as versões ficam como \"?\" (nunca quebra)", async () => {
        const fsp = { readFile: async () => { throw new Error("ENOENT"); } };
        assert.deepEqual(await srv._versoesLeitorOcr(fsp), { leitor: "?", modelos: "?" });
    });

    // requisição falsa: um fluxo de leitura com o corpo
    const { Readable } = require("node:stream");
    const chamarRota = async (corpo) => {
        const req = Readable.from([Buffer.from(corpo)]);
        const r = {};
        await srv.handlePostOcrLog(req, {}, o => { r.json = o; }, (m, s) => { r.erro = [m, s]; });
        return r;
    };
    test("POST /api/ocr-log: corpo inválido ou sem lista é recusado com 400", async () => {
        assert.equal((await chamarRota("não é json")).erro[1], 400);
        assert.equal((await chamarRota("{}")).erro[1], 400);
        assert.equal((await chamarRota(JSON.stringify({ eventos: "x" }))).erro[1], 400);
        assert.equal((await chamarRota("x".repeat(1024 * 49))).erro[1], 400);   // passa de 48 KB
    });
    test("POST /api/ocr-log: lista só com lixo não grava nada e informa quantos foram descartados", async () => {
        const r = await chamarRota(JSON.stringify({ eventos: [{ tipo: "apagar", codigo: "1" }, null, { tipo: "manual", codigo: "xx" }] }));
        assert.deepEqual(r.json, { ok: true, gravados: 0, descartados: 3 });
    });
    test("rota registrada, arquivos de dados ignorados pelo git e leitura só por POST", () => {
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        assert.match(src, /"POST \/api\/ocr-log":\s+handlePostOcrLog/);
        assert.ok(!/"GET \/api\/ocr-log"/.test(src));
        // Numa cópia da pasta sem o .gitignore (instalação manual), só esta conferência é pulada.
        const caminhoGi = require("path").join(__dirname, ".gitignore");
        if (fsT.existsSync(caminhoGi)) assert.match(fsT.readFileSync(caminhoGi, "utf8"), /^\*\.log$/m);
    });
    // Roda o código REAL da tela que monta o registro, com um item cheio de dados
    // que nunca podem sair (imagem, canvas) e de textos longos demais.
    const montarEventoDaTela = () => {
        const vm = require("node:vm");
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const trecho = (ini, fim) => {
            const a = src.indexOf(ini), b = src.indexOf(fim, a);
            assert.ok(a > 0 && b > a, ini);
            return src.slice(a, b);
        };
        const codigo = trecho("function _ocrSemZeros(", "function _ocrNomeFoto(") + trecho("function _ocrMontarEvento(", "function _ocrPostarLog(");
        // O código vive dentro de um template literal: sem barra invertida, o texto bruto é igual ao que o navegador recebe.
        assert.ok(!codigo.includes("\\"), "o trecho da tela não pode ter barra invertida");
        const ctx = { _ocr: { bancoSet: { "4417": true }, fotos: [{}, {}] } };
        vm.createContext(ctx);
        vm.runInContext(codigo, ctx);
        // O objeto nasce em outro contexto do vm; passar por JSON o traz para este (e confere que é serializável).
        ctx.montar = (it, cod) => { const r = ctx._ocrMontarEvento(it, cod); return r === null ? null : JSON.parse(JSON.stringify(r)); };
        return ctx;
    };
    test("tela: categorias e ordem da lista da leitura por foto", () => {
        const vm = require("node:vm");
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const i = src.indexOf("function _ocrCategoria("), f = src.indexOf("function _ocrPlural(", i);
        assert.ok(i > 0 && f > i);
        const ctx = {};
        vm.createContext(ctx);
        vm.runInContext(src.slice(i, f), ctx);
        const itens = [
            { status: "ok" }, { status: "corrigido" }, { status: "duvida", foraDoEstoque: true },
            { status: "duvida" }, { status: "ilegivel" }, { status: "ilegivel", manual: true },
        ];
        const ordem = itens.sort((x, y) => ctx._ocrPeso(x) - ctx._ocrPeso(y)).map((c) => ctx._ocrCategoria(c));
        assert.deepEqual(ordem, ["manual", "ilegivel", "duvida", "lido", "corrigido", "ok"]);
    });
    test("tela: cores da leitura por foto (salvas, inválidas e avisos)", () => {
        const vm = require("node:vm");
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const i = src.indexOf("var OCR_CORES_PADRAO = "), f = src.indexOf("var OCR_CORES = (function", i);
        assert.ok(i > 0 && f > i);
        const ctx = {};
        vm.createContext(ctx);
        vm.runInContext(src.slice(i, f), ctx);
        const ler = (t) => JSON.parse(JSON.stringify(ctx._ocrLerCores(t)));
        const padrao = ler(null);
        for (const ruim of ["{", "[1]", "null", '"x"', '{"ok":"red","lido":"#12","outra":"#000000"}', '{"ok":"#fff\"><img>"}']) {
            assert.deepEqual(ler(ruim), padrao, ruim);
        }
        assert.equal(ler('{"lido":"#00BCD4"}').lido, "#00bcd4");
        const avisos = (troca) => ctx._ocrAvisosCores(Object.assign({}, padrao, troca)).join(" ");
        assert.equal(avisos({}), "");
        assert.match(avisos({ lido: "#00bcd4" }), /Lido fora do estoque.*Ajustado pelo estoque.*parecidas/);
        assert.match(avisos({ lido: "#ff4fa3" }), /Não lido.*Lido fora do estoque.*parecidas/);
        assert.match(avisos({ lido: "#000000" }), /fundo escuro/);
        for (const c of ["#ffffff", "#ffd740", "#2bee2b", "#71f471"]) assert.ok(ctx._ocrCorClara(c), c);
        for (const c of ["#000000", "#4caf50", "#4ea8de", "#ef5350", "#ab47bc"]) assert.ok(!ctx._ocrCorClara(c), c);
        const paleta = ctx._ocrPaleta();
        assert.equal(paleta.length, 72);
        assert.ok(paleta.every((c) => ctx._ocrCorValida(c)));
        assert.equal(paleta[0], "#ffffff");
        assert.equal(paleta[11], "#000000");
    });
    test("servidor: sem o estoque carregado, a leitura por foto não recebe lista parcial", async () => {
        const vm = require("node:vm");
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const i = src.indexOf("async function handleGetCodigos("), f = src.indexOf("async function handleGetFavicon(", i);
        assert.ok(i > 0 && f > i);
        const ctx = { _catalogoCompleto: [], _lpEstoquesReais: { "08395": {} } };
        vm.createContext(ctx);
        vm.runInContext(src.slice(i, f), ctx);
        const pedir = async () => { let r; await ctx.handleGetCodigos(null, null, (x) => { r = JSON.parse(JSON.stringify(x)); }); return r; };
        assert.deepEqual(await pedir(), { codigos: [] });
        ctx._catalogoCompleto = [{ codigo: "1175" }];
        assert.deepEqual(await pedir(), { codigos: ["1175", "08395"] });
    });
    test("tela: o registro monta só os campos permitidos, sem imagem, e corta textos longos", () => {
        const ctx = montarEventoDaTela();
        const longo = "9".repeat(60);
        const it = {
            fi: 1,
            f: { nome: "á".repeat(200), tamanho: 123456, largAnalise: 2400, altAnalise: 1800, largura: 4000, altura: 3000,
                 detectados: 12, imagem: "DADOS-DA-IMAGEM", dataUrl: "data:image/png;base64,AAAA", arquivo: { x: 1 } },
            c: { manual: false, status: "ilegivel", _lido: longo, alternativas: [longo, "1x2", "", "55", "66", "77", "88"],
                 caixa: { x: 10.4, y: 20.6, w: 30, h: 40 }, confianca: 0.42,
                 imagem: "DADOS-DA-IMAGEM", recorte: "DADOS-DO-RECORTE", canvas: { toDataURL() { return "DADOS"; } } }
        };
        const e = ctx.montar(it, longo);
        const json = JSON.stringify(e);
        assert.ok(!/DADOS|data:image|base64/.test(json));
        assert.equal(e.tipo, "ilegivel_digitado");
        assert.equal(e.codigo.length, 20);
        assert.equal(e.lido.length, 20);
        assert.equal(e.foto.nome.length, 80);
        assert.deepEqual(e.alternativas.map(a => a.length), [20, 2, 2, 2]);        // só as 5 primeiras, só dígitos, até 20 (a vazia some)
        assert.deepEqual(e.posicao, { x: 10, y: 21, w: 30, h: 40 });
        assert.equal(e.origemPosicao, "leitor");
        assert.deepEqual(Object.keys(e.foto).sort(),
            ["altura", "alturaOriginal", "detectados", "indice", "largura", "larguraOriginal", "nome", "rotacao", "tamanho", "total"]);
        // o servidor aceita exatamente o que a tela monta
        const h = srv._higienizarEventosOcr([e]);
        assert.equal(h.eventos.length, 1);
        assert.equal(h.eventos[0].foto.nome.length, 80);
    });
    test("tela: lido certo e confirmado não gera registro; correção e código digitado geram", () => {
        const ctx = montarEventoDaTela();
        const f = { nome: "a.jpg", tamanho: 1, largAnalise: 10, altAnalise: 10, largura: 10, altura: 10, detectados: 1 };
        const base = { fi: 0, f };
        assert.equal(ctx.montar(Object.assign({ c: { manual: false, status: "ok", _lido: "4417", alternativas: [], caixa: null } }, base), "4417"), null);
        assert.equal(ctx.montar(Object.assign({ c: { manual: false, status: "duvida", _lido: "4417", alternativas: [], caixa: null } }, base), "4471").tipo, "correcao");
        const m = ctx.montar(Object.assign({ c: { manual: true, status: "manual", _lido: "", alternativas: [], caixa: { x: 1, y: 2, w: 3, h: 4 } } }, base), "99");
        assert.equal(m.tipo, "manual");
        assert.equal(m.origemPosicao, "clique");
    });
    test("tela: um lote de registros, no pior caso, cabe no limite de 48 KB do servidor", () => {
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        const lote = Number(/var OCR_LOTE_LOG = (\d+);/.exec(src)[1]);
        assert.ok(lote >= 1 && lote <= 100);                   // o servidor aceita até 100 por envio
        const ctx = montarEventoDaTela();
        const longo = "9".repeat(60);
        const e = ctx.montar({
            fi: 18,
            f: { nome: "\u4e2d".repeat(100), tamanho: 2147483647, largAnalise: 99999, altAnalise: 99999, largura: 99999, altura: 99999, detectados: 99999 },
            c: { manual: false, status: "ilegivel", _lido: longo, alternativas: [longo, longo, longo, longo, longo],
                 caixa: { x: 99999, y: 99999, w: 99999, h: 99999 }, confianca: 0.123456789 }
        }, longo);
        // sem isto o teste media um lote de nulos e passava sempre
        assert.ok(e && e.tipo === "ilegivel_digitado", "o item do pior caso precisa gerar um registro");
        assert.equal(e.foto.nome.length, 80);
        const bytes = Buffer.byteLength(JSON.stringify({ eventos: Array.from({ length: lote }, () => e) }), "utf8");
        assert.ok(bytes < 1024 * 48 * 0.8, "lote de " + lote + " registros ocupa " + bytes + " bytes");
    });
    test("tela: várias fotos, zoom e código manual estão ligados no cliente", () => {
        const src = fsT.readFileSync(require("path").join(__dirname, "consulta-estoque.js"), "utf8");
        assert.match(src, /id="ocrArquivo" accept="image\/\*" multiple/);
        ["ocrNav", "ocrFotoSel", "ocrManualBtn", "ocrMaisBtn", "ocrZoomMenos", "ocrZoomMais", "ocrZoomAjustar", "ocrZoomTxt"]
            .forEach(id => assert.ok(src.includes('id="' + id + '"'), id));
        assert.match(src, /OCR_ZOOMS = \[1, 1\.5, 2, 3, 4\]/);
        assert.match(src, /OCR_MAX_FOTOS = 20/);
        assert.match(src, /className = c\.manual \? 'ocr-inp ocr-manual' : 'ocr-inp'/);
        assert.match(src, /apiFetch\('\/api\/ocr-log'/);
        // o registro só sai ao adicionar à lista, nunca com a imagem
        const i = src.indexOf("function _ocrEnviarLog("), f = src.indexOf("function _ocrAdicionarExecutar()");
        assert.ok(i > 0 && f > i);
        const corpoExec = src.slice(f, src.indexOf("function _ocrLigarEntradaDeFotos("));
        assert.match(corpoExec, /_ocrEnviarLog\(eventos\)/);
        // a correção de um código que já estava na lista também é registrada: o evento nasce antes da checagem de repetido
        const iEv = corpoExec.indexOf("_ocrMontarEvento(it, cod)"), iRep = corpoExec.indexOf("if (existentes[k]) { repetidos++");
        assert.ok(iEv > 0 && iRep > iEv, "o registro é montado antes de descartar o repetido");
        assert.ok(!/toDataURL|toBlob|FormData/.test(src.slice(src.indexOf("function _ocrMontarEvento("), f)));
    });
});

describe("favicon direto da pasta (_escolherFavicon)", () => {
    test("escolhe pela prioridade .ico, .png, .svg e informa o tipo", () => {
        assert.deepEqual(srv._escolherFavicon(["config.json", "favicon.svg", "favicon.png"]), { nome: "favicon.png", tipo: "image/png" });
        assert.deepEqual(srv._escolherFavicon(["FAVICON.ICO", "favicon.png"]), { nome: "FAVICON.ICO", tipo: "image/x-icon" });
        assert.deepEqual(srv._escolherFavicon(["favicon.svg"]), { nome: "favicon.svg", tipo: "image/svg+xml" });
    });
    test("ignora outros nomes e extensões desconhecidas", () => {
        assert.equal(srv._escolherFavicon(["favicon.exe", "meu-favicon.png", "favicon.png.bak", "logo.ico"]), null);
        assert.equal(srv._escolherFavicon([]), null);
        assert.equal(srv._escolherFavicon(null), null);
    });
});

describe("servidor — helpers puros", () => {
    test("_parseJsonTolerante não altera texto válido com ':0' dentro de string", () => {
        const cfg = srv._parseJsonTolerante('{"fbPassword":"abc:0123","fbPort":3050}');
        assert.equal(cfg.fbPassword, "abc:0123");
        assert.equal(cfg.fbPort, 3050);
    });

    test("_parseJsonTolerante corrige número com zero à esquerda (legado) e remove BOM", () => {
        const cfg = srv._parseJsonTolerante("\uFEFF{\"fbPort\": 03050}");
        assert.equal(cfg.fbPort, 3050);
    });

    test("_parseJsonTolerante lança em JSON realmente inválido", () => {
        assert.throws(() => srv._parseJsonTolerante("{nao e json"));
    });

    test("_sanitizarListaPersonalizada: dedup, limite e estoqueParada inválido", () => {
        const r = srv._sanitizarListaPersonalizada([
            { codigo: " 01 ", estoqueParada: "3" },
            { codigo: "01" },
            { codigo: "02", estoqueParada: -1 },
            null, { codigo: "" }, "lixo"
        ]);
        assert.deepEqual(r.itens, [{ codigo: "01", estoqueParada: 3 }, { codigo: "02", estoqueParada: null }]);
        assert.equal(r.duplicatas, 1);
        assert.equal(r.cortados, 0);
    });

    test("_sanitizarListaPersonalizada: excesso conta como 'cortados', não 'duplicatas'", () => {
        const lista = [];
        for (let i = 0; i < 1200; i++) lista.push({ codigo: "C" + i });
        const r = srv._sanitizarListaPersonalizada(lista);
        assert.equal(r.itens.length, 1000);
        assert.equal(r.cortados, 200);
        assert.equal(r.duplicatas, 0);
    });

    test("normalização de código (sem zeros / 5 dígitos)", () => {
        assert.equal(srv._normalizarCodigoNumerico("00703"), "703");
        assert.equal(srv._normalizarCodigoNumerico("000"), "0");
        assert.equal(srv._normalizarCodigoNumerico("A1"), null);
        assert.equal(srv._codigoPadrao5Digitos("703"), "00703");
        assert.equal(srv._codigoPadrao5Digitos("123456"), "123456");
        assert.equal(srv._codigoPadrao5Digitos("X"), null);
    });

    test("_valorColunaIndicaInativo: só marcador exato da blacklist", () => {
        assert.equal(srv._valorColunaIndicaInativo("N"), true);
        assert.equal(srv._valorColunaIndicaInativo(" I "), true);
        assert.equal(srv._valorColunaIndicaInativo("INATIVO"), false);
        assert.equal(srv._valorColunaIndicaInativo(null), false);
        assert.equal(srv._valorColunaIndicaInativo("S"), false);
    });

    test("_marcadoresInativos: o 1 só é inativo quando a coluna mostra isso", () => {
        const c = (...pares) => pares.map(([V, N]) => ({ V, N }));
        const com1 = srv._marcadoresInativos("ATIVO", c(["0", 90], ["1", 8], ["1.00", 2], [null, 5]));
        assert.ok(com1.includes("1") && com1.includes("N"));
        // 1 é a maioria (banco em que 1 = ativo), só 1, ou valores de outro tipo: lista padrão
        for (const contagem of [c(["1", 10], ["0", 10]), c(["1", 90], ["0", 10]), c(["1", 5]), c(["0", 5]), c(["S", 9], ["1", 1], ["0", 20]), [], null]) {
            assert.ok(!srv._marcadoresInativos("ATIVO", contagem).includes("1"), JSON.stringify(contagem));
        }
        assert.ok(!srv._marcadoresInativos("SITUACAO", c(["0", 90], ["1", 10])).includes("1"));
        assert.equal(srv._valorColunaIndicaInativo("1.00", com1), true);
        assert.equal(srv._valorColunaIndicaInativo("0", com1), false);
        assert.equal(srv._valorColunaIndicaInativo("1"), false);
    });

    test("_reconciliarListaPersonalizada casa pelas 3 formas e indexa pelo código digitado", () => {
        const mapa = srv._reconciliarListaPersonalizada(
            [{ codigo: "04567" }, { codigo: "703" }, { codigo: "ZZ" }],
            [{ CODIGO: "4567", ESTOQUE: 2, PRECO: 9.999, DESCRICAO: "A", ATIVO: "N" },
             { CODIGO: "00703", ESTOQUE: -1, PRECO: 1, DESCRICAO: "B", ATIVO: null }],
            true
        );
        assert.deepEqual(Object.keys(mapa).sort(), ["04567", "703"]);
        assert.equal(mapa["04567"].ativo, false);
        assert.equal(mapa["04567"].preco, 10);
        assert.equal(mapa["703"].estoque, -1);
        assert.equal(mapa["703"].ativo, true);
    });

    test("_formasBuscaCodigos inclui exata, sem zeros e 5 dígitos, sem duplicar", () => {
        assert.deepEqual(srv._formasBuscaCodigos([{ codigo: "0703" }, { codigo: "703" }]).sort(),
                         ["00703", "0703", "703"]);
    });

    test("_montarSqlPrincipal: ATIVO sem CAST(VARCHAR(1)) e DESCRICAO via SUBSTRING", () => {
        const cols = srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL", "SITUACAO"]));
        assert.equal(cols.ativo, "SITUACAO");
        const sql = srv._montarSqlPrincipal("ESTOQUE", cols);
        assert.ok(!sql.includes("VARCHAR(1)"), sql);
        assert.ok(sql.includes("TRIM(CAST(p.SITUACAO AS VARCHAR(255))) NOT IN ('N', 'I', 'X', 'F')"), sql);
        assert.ok(sql.includes("SUBSTRING(p.DESCRICAO FROM 1 FOR 120)"), sql);
    });

    test("_montarSqlListaPersonalizada: sem FIRST e com um '?' por parâmetro", () => {
        const cols = srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL"]));
        const sql = srv._montarSqlListaPersonalizada("ESTOQUE", cols, 3);
        assert.ok(!sql.includes("FIRST"));
        assert.ok(sql.includes("IN (?,?,?)"));
        assert.ok(sql.includes("CAST(NULL AS VARCHAR(255)) AS ATIVO"));
    });

    test("padrão de fábrica: nenhum termo proibido embutido", () => {
        assert.equal(srv.ehProibido("RACAO QUALQUER MARCA"), false);
    });

    test("_processarLinhasPrincipais: filtros, arredondamento, dedup e corte em maxItens", () => {
        srv._refazerProibidos(["TERMO PROIBIDO"]); // como se viesse do config.json
        const rows = [
            { CODIGO: "1", DESCRICAO: "ITEM A", ESTOQUE: 10, PRECO: 1.005 },
            { CODIGO: "1", DESCRICAO: "ITEM A DUP", ESTOQUE: 9, PRECO: 1 },
            { CODIGO: "2", DESCRICAO: "ITEM TERMO PROIBIDO", ESTOQUE: 8, PRECO: 1 }, // proibido (config)
            { CODIGO: "3", DESCRICAO: "ITEM C", ESTOQUE: 0.0004, PRECO: 1 },    // vira 0 arredondado
            { CODIGO: "4", DESCRICAO: "ITEM D", ESTOQUE: 2, PRECO: 1 },
            { CODIGO: "5", DESCRICAO: "", ESTOQUE: 7, PRECO: 1 },
            { CODIGO: "6", DESCRICAO: "ITEM F", ESTOQUE: 1, PRECO: 1 }
        ];
        const r = srv._processarLinhasPrincipais(rows, 5, 2);
        srv._refazerProibidos([]); // restaura o padrão de fábrica
        assert.deepEqual(r.catalogo.map(i => i.codigo), ["1", "4", "6"]);
        assert.deepEqual(r.itens.map(i => i.codigo), ["1", "4"]);
        assert.equal(r.nAcima, 1);
        assert.equal(r.nAbaixo, 1);
    });

    test("_requisicaoLocal: só loopback, pelo endereço do socket", () => {
        const req = ip => ({ socket: { remoteAddress: ip } });
        assert.equal(srv._requisicaoLocal(req("127.0.0.1")), true);
        assert.equal(srv._requisicaoLocal(req("::1")), true);
        assert.equal(srv._requisicaoLocal(req("::ffff:127.0.0.1")), true);
        assert.equal(srv._requisicaoLocal(req("192.168.1.20")), false);
        assert.equal(srv._requisicaoLocal(req("::ffff:192.168.1.20")), false);
        assert.equal(srv._requisicaoLocal({}), false);
    });

    test("_portaValida", () => {
        assert.equal(srv._portaValida(65535, 1024), true);
        assert.equal(srv._portaValida(1023, 1024), false);
        assert.equal(srv._portaValida(3050.5, 1), false);
    });

    test("_normalizarMargemCusto: acréscimo sobre o custo de 0 a 100, com até 2 casas, aceitando vírgula", () => {
        const n = srv._normalizarMargemCusto;
        // válidos (o padrão de fábrica é 10)
        [[10, 10], [0, 0], [100, 100], [12.5, 12.5], ["10", 10], [" 7,5 ", 7.5], ["12.345", 12.35], ["0", 0], ["100", 100], [10.004, 10], [33.335, 33.34]]
            .forEach(([entrada, esperado]) => assert.equal(n(entrada), esperado, JSON.stringify(entrada)));
        // inválidos: vazio, letra, sinal, notação científica, hexadecimal, fora da faixa, não finitos e outros tipos
        ["", "  ", "abc", "10%", "-1", "+5", "1e1", "0x10", "100,01", "101", "1000", "10,", ",5", "1,2,3", "10 20", -0.5, -1, 100.01, 101, NaN, Infinity, -Infinity,
         null, undefined, true, false, {}, [], [10], () => 10]
            .forEach(entrada => assert.equal(n(entrada), null, String(typeof entrada === "function" ? "função" : JSON.stringify(entrada))));
    });

    // Código REAL da tela (extraído do arquivo, sem barra invertida) rodando num contexto isolado.
    const telaDoAcrescimo = () => {
        const vm = require("node:vm");
        const src = fs.readFileSync(path.join(__dirname, "consulta-estoque.js"), "utf8");
        const trecho = (ini, fim) => {
            const a = src.indexOf(ini), b = src.indexOf(fim, a);
            assert.ok(a > 0 && b > a, ini);
            return src.slice(a, b);
        };
        const codigo = trecho("function _margemCustoPct(", "function _aplicarMargemNaTela(") +
            trecho("function _valorCustoAuto(", "\n}\n") + "\n}\n" +
            trecho("function _aplicarDadosItensFrescos(", "\n}\n") + "\n}\n";
        assert.ok(!codigo.includes("\\"), "o trecho da tela não pode ter barra invertida");
        const ctx = { _S: { margemCusto: 10 }, _limiteItens: 2000, _lpEstoquesReais: null, _lpConfiavel: true, aplicadas: 0 };
        ctx._aplicarMargemNaTela = () => { ctx.aplicadas++; };
        vm.createContext(ctx);
        vm.runInContext(codigo, ctx);
        return ctx;
    };

    test("tela: valor pelo custo usa o acréscimo configurado (padrão 10%) e o inválido volta ao padrão", () => {
        const ctx = telaDoAcrescimo();
        const v = (c, m) => { ctx._S.margemCusto = m; return ctx._valorCustoAuto({ custo: c }); };
        assert.equal(v(8.90, 10), 9.79);
        assert.equal(v(31.47, 10), 34.62);
        assert.equal(v(8.90, 0), 8.9);
        assert.equal(v(8.90, 100), 17.8);
        assert.equal(v(8.90, 12.5), 10.01);
        assert.equal(v(8.90, "12,5"), 9.79);                        // texto com vírgula não vale: cai no padrão
        [undefined, null, "", "abc", -1, 101, NaN, Infinity].forEach(m => assert.equal(v(8.90, m), 9.79, String(m)));
        // item sem custo válido
        ctx._S.margemCusto = 10;
        [0, -1, "x", null, undefined].forEach(c => assert.equal(ctx._valorCustoAuto({ custo: c }), null, String(c)));
        assert.equal(ctx._valorCustoAuto(null), null);
        // o texto do rótulo usa vírgula
        ctx._S.margemCusto = 12.5; assert.equal(ctx._margemCustoTxt(), "12,5");
        ctx._S.margemCusto = 10;   assert.equal(ctx._margemCustoTxt(), "10");
    });

    test("tela: ao receber os dados, o acréscimo novo é aplicado antes de qualquer outra coisa (outras telas e Modo Automático)", () => {
        const ctx = telaDoAcrescimo();
        ctx._aplicarDadosItensFrescos({ itens: [], margemCusto: 15 });
        assert.equal(ctx._S.margemCusto, 15);
        assert.equal(ctx.aplicadas, 1);
        ctx._aplicarDadosItensFrescos({ itens: [], margemCusto: 15 });   // igual: não refaz a tela
        assert.equal(ctx.aplicadas, 1);
        ctx._aplicarDadosItensFrescos({ itens: [] });                    // servidor antigo, sem o campo: mantém
        ctx._aplicarDadosItensFrescos({ itens: [], margemCusto: null });
        assert.equal(ctx._S.margemCusto, 15);
        assert.equal(ctx.aplicadas, 1);
        ctx._aplicarDadosItensFrescos({ itens: [], margemCusto: 0 });    // zero é valor válido
        assert.equal(ctx._S.margemCusto, 0);
        assert.equal(ctx.aplicadas, 2);
    });

    test("POST /api/config: acréscimo inválido é recusado com 400; vírgula é aceita e a chave ausente mantém o atual", async () => {
        const { Readable } = require("node:stream");
        const chamar = async (corpo) => {
            const r = {};
            r.novo = await srv._lerEValidarPayloadConfig(Readable.from([Buffer.from(corpo)]), (m, s) => { r.erro = [m, s]; });
            return r;
        };
        for (const ruim of ["abc", "101", "-1", "", "1e1", "0x10", "10%"]) {
            const r = await chamar(JSON.stringify({ margemCusto: ruim }));
            assert.equal(r.novo, null, ruim);
            assert.equal(r.erro[1], 400, ruim);
            assert.match(r.erro[0], /Acr\u00e9scimo sobre o custo/, ruim);
        }
        assert.equal((await chamar(JSON.stringify({ margemCusto: 101 }))).erro[1], 400);   // número fora da faixa
        assert.equal((await chamar(JSON.stringify({ margemCusto: -1 }))).erro[1], 400);
        assert.equal((await chamar(JSON.stringify({ margemCusto: "12,5" }))).novo.margemCusto, 12.5);
        assert.equal((await chamar(JSON.stringify({ margemCusto: 0 }))).novo.margemCusto, 0);
        assert.equal((await chamar(JSON.stringify({ margemCusto: 100 }))).novo.margemCusto, 100);
        const ausente = (await chamar(JSON.stringify({}))).novo.margemCusto;              // sem a chave: fica o valor atual
        assert.ok(Number.isFinite(ausente) && ausente >= 0 && ausente <= 100);
    });

    test("engrenagem: gravar o acréscimo preserva as demais chaves e não sobrescreve config ilegível", () => {
        const pasta = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "margem-"));
        const cfg = path.join(pasta, "config.json");
        try {
            srv._gravarMargemCusto(cfg, 12.5);                              // sem arquivo: cria só com o valor
            assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")), { margemCusto: 12.5 });
            const base = { fbHost: "SERVIDOR", fbHostAuto: true, fbPort: 3051, proibidos: ["A"], margemCusto: 10 };
            fs.writeFileSync(cfg, JSON.stringify(base));
            srv._gravarMargemCusto(cfg, 7);
            assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")), { ...base, margemCusto: 7 });
            for (const ruim of ["{ quebrado", "[]", "null"]) {
                fs.writeFileSync(cfg, ruim);
                assert.throws(() => srv._gravarMargemCusto(cfg, 7), /ilegível/, ruim);
                assert.equal(fs.readFileSync(cfg, "utf8"), ruim);
            }
        } finally {
            fs.rmSync(pasta, { recursive: true, force: true });
        }
    });

    test("POST /api/margem-custo: rota registrada; valor inválido responde 400 sem gravar", async () => {
        const { Readable } = require("node:stream");
        assert.equal(srv.ROTAS["POST /api/margem-custo"], srv.handlePostMargemCusto);
        for (const ruim of ["{", "{}", "null", '{"margemCusto":101}', '{"margemCusto":"abc"}']) {
            let resposta = null, codigo = 0;
            await srv.handlePostMargemCusto(Readable.from([Buffer.from(ruim)]), null,
                (d) => { resposta = d; }, (m, c) => { codigo = c; });
            assert.equal(codigo, 400, ruim);
            assert.equal(resposta, null, ruim);
        }
    });

    test("tela: a porcentagem digitada aceita vírgula, vazio vale 10 e o inválido é recusado", () => {
        const src = fs.readFileSync(path.join(__dirname, "consulta-estoque.js"), "utf8");
        const a = src.indexOf("function _lerMargemDigitada("), b = src.indexOf("\n}", a);
        const vm = require("node:vm");
        assert.ok(a > 0 && b > a);
        const ctx = {};
        vm.createContext(ctx);
        vm.runInContext(src.slice(a, b + 2), ctx);
        [["", 10], [null, 10], ["0", 0], ["100", 100], ["12,5", 12.5], ["12.555", 12.56], [" 8 ", 8], ["12,", 12]]
            .forEach(([t, v]) => assert.equal(ctx._lerMargemDigitada(t), v, String(t)));
        ["101", "-1", "abc", "1e1", "0x10", "10%", "1 0", ",5"]
            .forEach(t => assert.equal(ctx._lerMargemDigitada(t), null, t));
    });

    test("cópia embutida do engine (_ENGINE_SRC) é idêntica a estoque-engine.js", () => {
        const arquivo = fs.readFileSync(path.join(__dirname, "estoque-engine.js"), "utf8");
        assert.equal(srv._ENGINE_SRC, arquivo,
            "estoque-engine.js mudou sem atualizar _ENGINE_SRC em consulta-estoque.js (ou vice-versa)");
    });
});

describe("servidor — carregarItens() com driver falso", () => {
    test("carrega itens e reconcilia a lista personalizada (lpConfiavel = true)", async () => {
        bancoFalso.linhas = [
            linhaBanco("04567", "ITEM A", 10, 5, "S"),
            linhaBanco("00703", "ITEM B", 0, 3, "S"),
            linhaBanco("888", "ITEM INATIVO", 4, 2, "N")
        ];
        bancoFalso.falharLp = false;
        srv._definirListaPersonalizadaParaTestes([{ codigo: "4567" }, { codigo: "703" }, { codigo: "888" }]);
        assert.equal(await srv.carregarItens(), true);
        const st = srv._estadoParaTestes();
        assert.equal(st.loadLock, false);
        assert.equal(st.erro, null);
        assert.deepEqual(st.itens.map(i => i.codigo), ["04567"]);
        assert.equal(st.lpConfiavel, true);
        assert.equal(st.lpEstoquesReais["4567"].estoque, 10);
        assert.equal(st.lpEstoquesReais["703"].estoque, 0);
        assert.equal(st.lpEstoquesReais["888"].ativo, false);
    });

    test("banco em que ATIVO = 1 é inativo: fora da lista principal e marcado na lista personalizada", async () => {
        const anteriores = bancoFalso.linhas;
        bancoFalso.linhas = [
            linhaBanco("01175", "ITEM INATIVO", 28, 1, "1"),
            linhaBanco("02000", "ITEM A", 10, 5, "0"),
            linhaBanco("03000", "ITEM B", 3, 5, null)
        ];
        srv._definirListaPersonalizadaParaTestes([{ codigo: "1175" }, { codigo: "2000" }]);
        assert.equal(await srv.carregarItens(), true);
        const st = srv._estadoParaTestes();
        assert.deepEqual(st.itens.map(i => i.codigo).sort(), ["02000", "03000"]);
        assert.equal(st.lpEstoquesReais["1175"].ativo, false);
        assert.equal(st.lpEstoquesReais["2000"].ativo, true);
        // Falha na contagem numa recarga: vale a última regra detectada.
        bancoFalso.falharContagem = true;
        assert.equal(await srv.carregarItens(), true);
        assert.equal(srv._estadoParaTestes().lpEstoquesReais["1175"].ativo, false);
        bancoFalso.falharContagem = false;
        bancoFalso.linhas = anteriores;
        srv._definirListaPersonalizadaParaTestes([{ codigo: "4567" }, { codigo: "703" }, { codigo: "888" }]);
        await srv.carregarItens();
    });

    test("falha na consulta da lista: mapa anterior preservado e lpConfiavel = false", async () => {
        bancoFalso.falharLp = true;
        srv._definirListaPersonalizadaParaTestes([{ codigo: "4567" }, { codigo: "NOVO" }]);
        assert.equal(await srv.carregarItens(), true);
        const st = srv._estadoParaTestes();
        assert.equal(st.lpConfiavel, false, "ausência não pode ser tratada como 'não existe mais'");
        assert.equal(st.lpEstoquesReais["4567"].estoque, 10, "mapa anterior deve ser preservado");
        bancoFalso.falharLp = false;
    });

    test("recarga pedida durante uma carga fica pendente e roda em seguida", async () => {
        const antes = bancoFalso.attachs;
        const primeira = srv.carregarItens();
        assert.equal(srv._estadoParaTestes().loadLock, true);
        assert.equal(await srv.carregarItens(), false, "carga concorrente direta é recusada");
        assert.equal(srv._solicitarRecarga("teste"), "agendada");
        assert.equal(await primeira, true);
        // A recarga pendente começou de forma síncrona ao fim da primeira.
        assert.equal(srv._estadoParaTestes().loadLock, true);
        await new Promise(resolve => {
            const t = setInterval(() => {
                if (!srv._estadoParaTestes().loadLock) { clearInterval(t); resolve(); }
            }, 5);
        });
        assert.equal(bancoFalso.attachs - antes, 2);
        assert.equal(srv._estadoParaTestes().lpConfiavel, true);
    });
});

describe("limites de estoque respeitados em toda combinação com repetição", () => {
    test("DP não usa o mesmo item além do estoque (bug da reconstrução por índice)", () => {
        // Antes: C1 (estoque 4) saía 5 vezes — o caminho reconstruído reutilizava
        // um bloco de unidades que o DP já tinha consumido.
        const pool = [
            { codigo: "C0", estoque: 5, preco: 12 },
            { codigo: "C1", estoque: 4, preco: 24 }
        ];
        const r = _autoEncontrarMelhorComRepeticao(pool, 127, 0, {}, {}, 0);
        if (r) assert.ok(_grupoRespeitaLimites(r.itens, {}, {}, 0), JSON.stringify(r.itens.map(i => i.codigo)));
    });

    test("estoque de parada, mínimo e zero: aleatório com consumo acumulado", () => {
        let seed = 99;
        const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
        for (let t = 0; t < 400; t++) {
            const pool = [];
            const n = ri(2, 8);
            for (let i = 0; i < n; i++) pool.push({ codigo: "K" + i, estoque: ri(0, 12), preco: ri(1, 40) });
            const parada = {};
            pool.forEach(it => { if (rnd() < 0.5) parada[it.codigo] = ri(0, 6); });
            const piso = ri(0, 4);
            const usos = {};
            for (let l = 0; l < 5; l++) {
                const r = _autoEncontrarMelhorComRepeticao(pool, ri(10, 300), 0, usos, parada, piso);
                if (!r) continue;
                assert.ok(_grupoRespeitaLimites(r.itens, usos, parada, piso), "combinação acima do permitido");
                r.itens.forEach(it => { usos[it.codigo] = (usos[it.codigo] || 0) + 1; });
            }
            pool.forEach(it => {
                const u = usos[it.codigo] || 0;
                const limite = parada[it.codigo] != null ? parada[it.codigo] : piso;
                if (u) assert.ok(it.estoque - u >= limite, it.codigo + " passou do limite");
            });
        }
    });

    test("mesmo código em duas posições do pool conta UM limite (busca de até 3 itens)", () => {
        const a = { codigo: "D1", estoque: 1, preco: 50 };
        const b = { codigo: "D1", estoque: 1, preco: 50 };
        const r = _autoEncontrarMelhorComRepeticao([a, b], 100, 0, {}, {}, 0);
        if (r) assert.ok(r.itens.filter(i => i.codigo === "D1").length <= 1);
    });

    test("Combinar respeita o estoque mínimo e ignora proibidos", async () => {
        const itens = [
            { codigo: "M1", descricao: "ITEM BOM",      estoque: 7, preco: 24 },
            { codigo: "M2", descricao: "MARCA VETADA",  estoque: 50, preco: 25 },
            { codigo: "M3", descricao: "OUTRO ITEM",    estoque: 6, preco: 12 }
        ];
        const combos = await new Promise(res => encontrarCombinacoesComRepeticaoAsync(itens, 96, res,
            { estoqueMinimo: 4, proibidosEmbutidos: [], proibidosExtra: ["VETADA"] }));
        for (const c of combos) {
            const cont = {};
            c.itens.forEach(it => { cont[it.codigo] = (cont[it.codigo] || 0) + 1; });
            assert.ok(!cont.M2, "item proibido não pode aparecer");
            for (const cod in cont) {
                const it = itens.find(x => x.codigo === cod);
                assert.ok(it.estoque - cont[cod] >= 4, cod + " ficou abaixo do mínimo");
            }
        }
    });
});

describe("estoque mínimo — regra única: depois do uso nunca fica abaixo do mínimo", () => {
    test("_validarResultadoPadrao: estoque = mínimo é recusado; mínimo + 1 passa", () => {
        assert.equal(_validarResultadoPadrao({ itens: [item("A", 10, 5, "X")] }, 5, null, null, []), null);
        assert.ok(_validarResultadoPadrao({ itens: [item("A", 10, 6, "X")] }, 5, null, null, []));
        // fracionado: 5,5 com mínimo 5 → usar 1 deixaria 4,5
        assert.equal(_validarResultadoPadrao({ itens: [item("A", 10, 5.5, "X")] }, 5, null, null, []), null);
    });

    test("_validarResultadoPadrao com repetição: conta as unidades do mesmo código", () => {
        const a = item("A", 10, 7, "X");
        assert.ok(_validarResultadoPadrao({ itens: [a, a] }, 5, {}, 5, []));
        assert.equal(_validarResultadoPadrao({ itens: [a, a, a] }, 5, {}, 5, []), null);
    });

    test("Agrupar: item com estoque igual ao mínimo não entra", (_, done) => {
        const itens = [item("A", 20, 5, "X"), item("B", 30, 9, "Y"), item("C", 20, 6, "Z")];
        encontrarGruposAsync(itens, 50, function(grupos) {
            for (const g of grupos) assert.ok(!g.itens.some(i => i.codigo === "A"), "A está no mínimo");
            assert.ok(grupos.some(g => g.itens.some(i => i.codigo === "C")), "C (mínimo + 1) deve poder entrar");
            done();
        }, null, null, { estoqueMinimo: 5, proibidosEmbutidos: [], proibidosExtra: [] });
    });
});

describe("correção automática do host (busca liberada por padrão)", () => {
    const srvMod = require("./consulta-estoque.js");

    test("_buscaAutomaticaLiberada: liberada por padrão, mesmo com host configurado", () => {
        assert.equal(srvMod._buscaAutomaticaLiberada({ fbHost: "192.168.1.3" }), true);
        assert.equal(srvMod._buscaAutomaticaLiberada({}), true);
        assert.equal(srvMod._buscaAutomaticaLiberada(null), true);
    });
    test("_buscaAutomaticaLiberada: bloqueada só com fbHostFixo = true", () => {
        assert.equal(srvMod._buscaAutomaticaLiberada({ fbHost: "192.168.1.3", fbHostFixo: true }), false);
        assert.equal(srvMod._buscaAutomaticaLiberada({ fbHostFixo: false }), true);
        assert.equal(srvMod._buscaAutomaticaLiberada({ fbHostFixo: 1 }), true); // só o booleano true trava
    });
    test("_hostEhDoUsuario: continua distinguindo host do usuário de host auto-detectado", () => {
        assert.equal(srvMod._hostEhDoUsuario({ fbHost: "192.168.1.3" }), true);
        assert.equal(srvMod._hostEhDoUsuario({ fbHost: "100.121.18.95", fbHostAuto: true }), false);
        assert.equal(srvMod._hostEhDoUsuario({ fbHost: "" }), false);
    });
});

describe("scan adota só um host onde o banco abre (_primeiroHostQueAbre)", () => {
    const srvMod = require("./consulta-estoque.js");
    test("devolve o primeiro host cujo banco abre", async () => {
        const r = await srvMod._primeiroHostQueAbre(["h1", "h2", "h3"], h => Promise.resolve(h === "h2"));
        assert.equal(r, "h2");
    });
    test("nenhum host abre o banco → null (não adota host errado)", async () => {
        assert.equal(await srvMod._primeiroHostQueAbre(["h1", "h2"], () => false), null);
        assert.equal(await srvMod._primeiroHostQueAbre([], () => true), null);
    });
    test("probe que falha em um host não interrompe a busca", async () => {
        const r = await srvMod._primeiroHostQueAbre(["ruim", "bom"], h => {
            if (h === "ruim") throw new Error("timeout");
            return h === "bom";
        });
        assert.equal(r, "bom");
    });
});

describe("descoberta automática do banco", () => {
    const srvMod = require("./consulta-estoque.js");

    test("_classificarRedes prefere a LAN e deixa link-local 169.254 (cabo direto) por último", () => {
        const ifaces = {
            "Ethernet 2": [{ family: "IPv4", address: "169.254.83.10", internal: false }],
            "Tailscale":  [{ family: "IPv4", address: "100.121.18.4",  internal: false }],
            "Wi-Fi":      [{ family: "IPv4", address: "192.168.1.50",  internal: false },
                           { family: "IPv6", address: "fe80::1",       internal: false }],
            "Loopback":   [{ family: "IPv4", address: "127.0.0.1",     internal: true }]
        };
        assert.deepEqual(srvMod._classificarRedes(ifaces), ["192.168.1", "100.121.18", "169.254.83"]);
    });

    test("_classificarRedes aceita family numérico e descarta endereços inválidos", () => {
        const ifaces = { a: [{ family: 4, address: "10.0.0.7", internal: false },
                             { family: "IPv4", address: "999.1.1.1", internal: false }] };
        assert.deepEqual(srvMod._classificarRedes(ifaces), ["10.0.0"]);
        assert.deepEqual(srvMod._classificarRedes({}), []);
        assert.deepEqual(srvMod._classificarRedes(null), []);
    });

    test("_buscarArquivosFdbLocais aceita qualquer nome de .fdb e ignora bancos do Firebird", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const mk = (rel) => { const f = path.join(raiz, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); return f; };
        mk("Firebird/security3.fdb");
        mk("Firebird/examples/employee.fdb");
        const velho = mk("Outros/backup/VELHO.FDB");
        const alvo = mk("Clientes/ERP/Dados/BANCO.FDB");
        const outro = mk("Clientes/qualquer nome.fdb");
        const achados = await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000 });
        assert.ok(achados.includes(alvo), "o banco com qualquer nome entra");
        assert.ok(achados.includes(outro), "nome com espaço também entra");
        assert.ok(achados.includes(velho), "5.77: nenhum .fdb é excluído pelo nome (só ordenado)");
        assert.ok(!achados.some(a => /security3|employee/i.test(a)), "bancos do próprio Firebird são ignorados");
    });

    test("_buscarArquivosFdbLocais ordena: .ini ao lado primeiro, depois o mais recente", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const mk = (rel, mtimeSeg) => {
            const f = path.join(raiz, rel);
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f, rel.endsWith(".ini") ? "Database=C:\\x\\BANCO.FDB" : "x");
            if (mtimeSeg) fs.utimesSync(f, mtimeSeg, mtimeSeg);
            return f;
        };
        const antigoComIni = mk("a/BANCO.FDB", 1000000);
        mk("a/erp.ini", 1000000);
        const recente = mk("b/OUTRO.FDB", 2000000);
        const meio = mk("c/TERCEIRO.FDB", 1500000);
        const achados = await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000 });
        assert.deepEqual(achados, [antigoComIni, recente, meio]);
    });

    test("_buscarArquivosFdbLocais anota em pastasIni só as pastas cujo .ini cita um .fdb", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const mk = (rel, txt) => { const f = path.join(raiz, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); return f; };
        mk("erp/BANCO.FDB", "x");
        mk("erp/config.ini", "[Banco]\nDatabase=C:\\ERP\\BANCO.FDB\n");
        mk("outro/leia.ini", "[Geral]\nNome=Loja\n");
        mk("sem/dado.txt", "x");
        const pastasIni = [];
        await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000, pastasIni });
        assert.deepEqual(pastasIni, [path.join(raiz, "erp")]);
    });

    test("_buscarArquivosFdbLocais respeita o teto de arquivos (padrão 60)", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        for (let i = 0; i < 70; i++) fs.writeFileSync(path.join(raiz, "b" + i + ".fdb"), "x");
        assert.equal((await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000 })).length, 60);
        assert.equal((await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000, maxArquivos: 5 })).length, 5);
    });

    test("_buscarArquivosFdbLocais: desktop.ini não conta como .ini ao lado e as cópias não ocupam o teto", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const mk = (rel, txt, mtimeSeg) => {
            const f = path.join(raiz, rel);
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f, txt);
            if (mtimeSeg) fs.utimesSync(f, mtimeSeg, mtimeSeg);
            return f;
        };
        // "a" tem só um desktop.ini; "b" tem um .ini de verdade (e é mais antigo): "b" vence.
        const a = mk("a/BANCO.FDB", "x", 2000000);
        mk("a/desktop.ini", "[.ShellClassInfo]", 2000000);
        const b = mk("b/OUTRO.FDB", "x", 1000000);
        mk("b/erp.ini", "Database=C:\\x\\BANCO.FDB", 1000000);
        const achados = await srvMod._buscarArquivosFdbLocais([raiz], { prazoMs: 5000 });
        assert.deepEqual(achados, [b, a]);
        // 40 cópias datadas não impedem de achar os bancos normais (no máximo 20 cópias são anotadas).
        const raiz2 = pastaTemp(t, "fdb-");
        fs.mkdirSync(path.join(raiz2, "Backup"));
        for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(raiz2, "Backup", "b" + i + ".fdb"), "x");
        fs.mkdirSync(path.join(raiz2, "Dados"));
        fs.writeFileSync(path.join(raiz2, "Dados", "BANCO.FDB"), "x");
        const r2 = await srvMod._buscarArquivosFdbLocais([raiz2], { prazoMs: 5000, maxArquivos: 25 });
        assert.equal(r2[0], path.join(raiz2, "Dados", "BANCO.FDB"), "o banco normal vem antes das cópias");
        assert.equal(r2.length, 21, "1 normal + 20 cópias");
    });

    test("_buscarArquivosFdbLocais tolera pasta inexistente e lista vazia", async () => {
        assert.deepEqual(await srvMod._buscarArquivosFdbLocais(["/nao/existe/mesmo"], { prazoMs: 2000 }), []);
        assert.deepEqual(await srvMod._buscarArquivosFdbLocais([], { prazoMs: 2000 }), []);
        assert.deepEqual(await srvMod._buscarArquivosFdbLocais(null, { prazoMs: 2000 }), []);
    });

    test("_buscarArquivosFdbLocais respeita a profundidade máxima", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const fundo = path.join(raiz, "a", "b", "c", "d");
        fs.mkdirSync(fundo, { recursive: true });
        fs.writeFileSync(path.join(fundo, "BANCO.FDB"), "x");
        assert.deepEqual(await srvMod._buscarArquivosFdbLocais([raiz], { maxProf: 2 }), []);
        assert.equal((await srvMod._buscarArquivosFdbLocais([raiz], { maxProf: 6 })).length, 1);
    });

    test("_primeiraCombinacaoQueAbre devolve o par host+caminho que abre", async () => {
        const combos = [
            { host: "127.0.0.1", caminho: "C:\\errado.FDB" },
            { host: "127.0.0.1", caminho: "D:\\Dados\\BANCO.FDB" },
            { host: "192.168.1.3", caminho: "E:\\Dados\\BANCO.FDB" }
        ];
        const r = await srvMod._primeiraCombinacaoQueAbre(combos,
            (h, c) => Promise.resolve(c === "D:\\Dados\\BANCO.FDB" ? { ok: true } : { ok: false, motivo: "I/O error" }));
        assert.deepEqual(r.combo, combos[1]);
        assert.equal(r.falhas.length, 1);
    });

    test("_primeiraCombinacaoQueAbre: servidor que recusa o usuário/senha não é testado de novo, e os outros seguem", async () => {
        const vistos = [];
        const sonda = (host, caminho) => {
            vistos.push(host + "|" + caminho);
            if (host === "PC-LOJA") return Promise.resolve({ ok: false, auth: true, motivo: "Your user name and password are not defined" });
            return Promise.resolve({ ok: caminho === "C:\\ERP\\BANCO.FDB" });
        };
        const combos = [
            { host: "PC-LOJA", caminho: "C:\\a.FDB" }, { host: "PC-LOJA", caminho: "C:\\b.FDB" }, { host: "PC-LOJA", caminho: "D:\\c.FDB" },
            { host: "SERVIDOR", caminho: "C:\\erro.FDB" }, { host: "SERVIDOR", caminho: "C:\\ERP\\BANCO.FDB" }
        ];
        const r = await srvMod._primeiraCombinacaoQueAbre(combos, sonda, 5000);
        assert.deepEqual(r.combo, { host: "SERVIDOR", caminho: "C:\\ERP\\BANCO.FDB" });
        assert.deepEqual(vistos, ["PC-LOJA|C:\\a.FDB", "SERVIDOR|C:\\erro.FDB", "SERVIDOR|C:\\ERP\\BANCO.FDB"], "só uma tentativa no PC que recusou a senha");
        assert.equal(r.falhas.filter(f => f.auth).length, 1);
    });

    test("_hostValidoParaRede só aceita nome de servidor seguro", () => {
        for (const bom of ["SERVIDOR", "srv-01", "srv_01.loja.local", "10.0.0.7", "A"]) assert.equal(srvMod._hostValidoParaRede(bom), true, bom);
        for (const ruim of ["a b", "a&calc", "-x", "x;y", "x\ny", "\\\\x", "", null, undefined, 7, ".x", "x|y", "x\"y"]) {
            assert.equal(srvMod._hostValidoParaRede(ruim), false, String(ruim));
        }
    });

    test("_primeiraCombinacaoQueAbre registra falha de senha (auth) e não adota nada", async () => {
        const r = await srvMod._primeiraCombinacaoQueAbre(
            [{ host: "h", caminho: "c" }],
            () => Promise.resolve({ ok: false, auth: true, motivo: "Your user name and password are not defined" }));
        assert.equal(r.combo, null);
        assert.equal(r.falhas[0].auth, true);
    });

    test("_caminhosConhecidos não repete caminhos e só tem arquivos .fdb (sem aliases)", () => {
        const lista = srvMod._caminhosConhecidos(["C:\\ERP\\padrao.fdb", "c:\\erp\\PADRAO.FDB", "ALIAS", "", null, "C:\\ERP\\LEIAME.txt"]);
        assert.equal(new Set(lista.map(c => c.toUpperCase())).size, lista.length, "sem repetidos (maiúsc./minúsc.)");
        assert.ok(!lista.includes("ALIAS"));
        assert.ok(lista.every(c => /\.fdb$/i.test(c)), "alias e arquivos de outro tipo ficam de fora");
        assert.ok(lista.includes("C:\\ERP\\padrao.fdb"), "qualquer nome de .fdb vale");
        assert.ok(lista.includes("D:\\ERP\\padrao.fdb"), "a unidade é replicada");
    });

    test("_caminhosConhecidos: sem extras devolve só o configurado; UNC não replica unidade", () => {
        const base = srvMod._caminhosConhecidos([]);
        assert.ok(base.length <= 1, "só o banco configurado");
        assert.deepEqual(srvMod._caminhosConhecidos(null), base);
        const unc = srvMod._caminhosConhecidos(["\\\\servidor\\ERP\\BANCO.FDB"]);
        assert.ok(unc.includes("\\\\servidor\\ERP\\BANCO.FDB"));
        assert.ok(!unc.some(c => /^[A-H]:\\ERP\\BANCO\.FDB$/i.test(c)), "UNC não ganha letra de unidade");
    });

    test("_caminhosConhecidos tem teto de 300 caminhos", () => {
        const muitos = [];
        for (let i = 0; i < 100; i++) muitos.push("C:\\p" + i + "\\BANCO.FDB");
        assert.equal(srvMod._caminhosConhecidos(muitos).length, 300);
    });
});

describe("descoberta: servidor fora do ar e cópias de backup", () => {
    const srvMod = require("./consulta-estoque.js");

    test("servidor que não responde: os outros caminhos dele são pulados", async () => {
        const chamadas = [];
        const combos = [
            { host: "192.168.1.50", caminho: "C:\\a.FDB" },
            { host: "192.168.1.50", caminho: "C:\\b.FDB" },
            { host: "192.168.1.50", caminho: "D:\\c.FDB" },
            { host: "192.168.1.60", caminho: "C:\\a.FDB" }
        ];
        const r = await srvMod._primeiraCombinacaoQueAbre(combos, (h, c) => {
            chamadas.push(h + "|" + c);
            if (h === "192.168.1.50") return Promise.resolve({ ok: false, inacessivel: true, motivo: "porta" });
            return Promise.resolve({ ok: true });
        });
        assert.deepEqual(r.combo, combos[3]);
        assert.equal(chamadas.filter(x => x.startsWith("192.168.1.50")).length, 1, "só 1 tentativa no servidor fora do ar");
        assert.equal(r.falhas[0].inacessivel, true);
    });

    test("_locaisEmUso: só cópias alteradas dentro da janela, da mais recente à mais antiga", () => {
        const agora = 1_000_000_000;
        const min = 60 * 1000;
        const det = [
            { caminho: "H:\\Antigo\\BANCO.FDB", mtime: agora - 300 * 24 * 60 * min },
            { caminho: "H:\\ERP\\BANCO.FDB", mtime: agora - 2 * min },
            { caminho: "H:\\Outros\\BANCO.FDB", mtime: agora - 5 * 60 * min },
            { caminho: "C:\\Dados\\BANCO.FDB", mtime: agora - 10 * min }
        ];
        const r = srvMod._locaisEmUso(det, agora, 30 * min);
        assert.deepEqual(r.map(d => d.caminho), ["H:\\ERP\\BANCO.FDB", "C:\\Dados\\BANCO.FDB"]);
        assert.deepEqual(srvMod._locaisEmUso([], agora, 30 * min), []);
        assert.deepEqual(srvMod._locaisEmUso(null, agora, 30 * min), []);
        assert.deepEqual(srvMod._locaisEmUso([{ caminho: "x", mtime: NaN }], agora, 30 * min), []);
    });

    test("_buscarArquivosFdbLocais com comDetalhes devolve caminho e data de alteração", async (t) => {
        const raiz = pastaTemp(t, "fdb-");
        const f = path.join(raiz, "BANCO.FDB");
        fs.writeFileSync(f, "x");
        const r = await srvMod._buscarArquivosFdbLocais([raiz], { comDetalhes: true });
        assert.equal(r.length, 1);
        assert.equal(r[0].caminho, f);
        assert.ok(Number.isFinite(r[0].mtime) && r[0].mtime > 0);
    });
});

describe("descoberta 5.51: .ini do ERP, pasta de instalação e caminhos", () => {
    const srvMod = require("./consulta-estoque.js");

    test("_extrairBancosDeIni lê caminho puro, host:caminho, host/porta:caminho e chave Servidor=", () => {
        const ini = [
            "[Banco]",
            "Database=C:\\Program Files (x86)\\ERP\\BANCO.FDB",
            "Remoto=192.168.0.10:H:\\ERP\\BANCO.FDB",
            "Outro=SERVIDOR-LOJA/3050:D:\\Dados\\BANCO.FDB",
            "Servidor=192.168.0.10",
            "Host = srv-caixa"
        ].join("\r\n");
        const r = srvMod._extrairBancosDeIni(ini);
        assert.deepEqual(r.bancos, [
            { host: null, caminho: "C:\\Program Files (x86)\\ERP\\BANCO.FDB" },
            { host: "192.168.0.10", caminho: "H:\\ERP\\BANCO.FDB" },
            { host: "SERVIDOR-LOJA", caminho: "D:\\Dados\\BANCO.FDB" }
        ]);
        assert.deepEqual(r.hosts, ["192.168.0.10", "srv-caixa"]);
    });

    test("_extrairBancosDeIni ignora linha gigante (imagem em hexadecimal) e responde na hora", () => {
        const gigante = "A".repeat(200000);
        const ini = "[Logo]\nImagem=" + gigante + "\n[Banco]\nDatabase=C:\\ERP\\BANCO.FDB\n";
        const t0 = Date.now();
        const r = srvMod._extrairBancosDeIni(ini);
        assert.ok(Date.now() - t0 < 2000, "não pode ficar lento");
        assert.deepEqual(r.bancos, [{ host: null, caminho: "C:\\ERP\\BANCO.FDB" }]);
        assert.deepEqual(srvMod._extrairBancosDeIni(gigante + ".fdb").bancos, []);
    });

    test("_extrairBancosDeIni tolera texto vazio, sem banco e repetido", () => {
        assert.deepEqual(srvMod._extrairBancosDeIni(""), { bancos: [], hosts: [] });
        assert.deepEqual(srvMod._extrairBancosDeIni(null), { bancos: [], hosts: [] });
        const r = srvMod._extrairBancosDeIni("A=C:\\x\\BANCO.FDB\nB=C:\\x\\banco.fdb");
        assert.equal(r.bancos.length, 1, "mesmo caminho (maiúsc./minúsc.) não repete");
    });

    test("_compararLocais: sem cara de cópia, depois com .ini, por fim o mais recente", () => {
        const lista = [
            { caminho: "H:\\Outros\\BANCO.FDB", mtime: 300 },
            { caminho: "H:\\Backup\\BANCO.FDB", mtime: 999, comIni: true },
            { caminho: "H:\\ERP\\BANCO.FDB", mtime: 100, comIni: true },
            { caminho: "H:\\Dados\\OUTRO.FDB", mtime: 200 }
        ];
        lista.sort(srvMod._compararLocais);
        assert.deepEqual(lista.map(d => d.caminho), [
            "H:\\ERP\\BANCO.FDB",
            "H:\\Outros\\BANCO.FDB",
            "H:\\Dados\\OUTRO.FDB",
            "H:\\Backup\\BANCO.FDB"
        ]);
    });

    test("_compararLocais tolera itens sem data e sem a marca de .ini", () => {
        const lista = [{ caminho: "C:\\a\\A.FDB" }, { caminho: "C:\\b\\B.FDB", mtime: 5 }, { caminho: "C:\\c\\C.FDB", mtime: NaN }];
        assert.doesNotThrow(() => lista.sort(srvMod._compararLocais));
        assert.equal(lista[0].caminho, "C:\\b\\B.FDB", "o que tem data vem antes dos sem data");
    });

    test("_caminhosConhecidos inclui os extras logo no início e as unidades C: a H:", () => {
        const lista = srvMod._caminhosConhecidos(["H:\\ERP\\BANCO.FDB"]);
        assert.ok(lista.indexOf("H:\\ERP\\BANCO.FDB") <= 1, "extra entre os primeiros");
        assert.ok(lista.includes("E:\\ERP\\BANCO.FDB"));
        assert.ok(lista.includes("C:\\ERP\\BANCO.FDB"));
        assert.equal(new Set(lista.map(c => c.toUpperCase())).size, lista.length, "sem repetidos");
    });
});

describe("descoberta 5.77: rede primeiro e qualquer arquivo .fdb", () => {
    const srvMod = require("./consulta-estoque.js");

    test("_ehArquivoFdb aceita qualquer nome de .fdb (qualquer caixa) e recusa aliases", () => {
        for (const ok of ["BANCO.FDB", "banco.fdb", "C:\\Dados\\padrao.fdb", "H:/x/Banco.Fdb", "SERVIDOR:C:\\Dados\\BANCO.FDB",
                          "\\\\servidor\\ERP\\qualquer nome.fdb", " C:\\Dados\\BANCO.FDB "]) {
            assert.equal(srvMod._ehArquivoFdb(ok), true, ok);
        }
        for (const nao of ["ALIAS", "C:\\Dados\\BANCO.FDB.bak", "C:\\Dados\\", "C:\\Dados\\banco.fbk", ".fdb", "", null, undefined, 123]) {
            assert.equal(srvMod._ehArquivoFdb(nao), false, String(nao));
        }
    });

    test("_pareceCopia só vale para a palavra inteira: não acerta Restaurante, Tempero, Copyright nem Contemporâneo", () => {
        for (const nao of ["D:\\Restaurante\\Dados\\BANCO.FDB", "C:\\Tempero Bom\\x.fdb", "C:\\Copyright\\x.fdb",
                           "C:\\Contempor\u00e2neo\\x.fdb", "C:\\Oldman\\x.fdb", "C:\\Atestado de Vendas\\x.fdb",
                           "C:\\Subcopyx\\x.fdb"]) {
            assert.equal(srvMod._pareceCopia(nao), false, nao);
        }
        for (const sim of ["D:\\Backups\\2026\\BANCO.FDB", "C:\\Dados\\BANCO_20261109_backup.fdb", "C:\\Dados\\C\u00f3pias\\x.fdb",
                           "C:\\Dados\\banco-restore.fdb", "C:\\Dados\\BANCO TESTE 2.fdb", "C:\\Dados\\banco.copy.fdb",
                           "C:\\Dados\\BANCO (copia).fdb", "C:\\Dados\\banco[old].fdb", "C:\\Testes\\x.fdb"]) {
            assert.equal(srvMod._pareceCopia(sim), true, sim);
        }
    });

    test("_pareceCopia não conta a pasta temporária do sistema como indício de cópia", () => {
        const tmp = require("os").tmpdir();
        assert.equal(srvMod._pareceCopia(path.join(tmp, "ce-abc", "BANCO.FDB")), false);
        assert.equal(srvMod._pareceCopia(path.join(tmp, "ce-abc", "backup", "BANCO.FDB")), true);
    });

    test("_pareceCopia reconhece backup, cópia, antigo, offline e teste (só ordena, não exclui)", () => {
        for (const sim of ["C:\\Backup\\BANCO.FDB", "C:\\Dados\\BANCO_COPIA.FDB", "C:\\Dados\\banco_cópia.fdb", "D:\\old\\x.fdb",
                           "C:\\Dados\\banco_offline_2026.fdb", "C:\\Dados\\BANCO_TESTE.FDB", "C:\\bkp\\x.fdb", "C:\\Dados\\banco - Copy.fdb"]) {
            assert.equal(srvMod._pareceCopia(sim), true, sim);
        }
        for (const nao of ["C:\\Dados\\BANCO.FDB", "C:\\ERP\\Dados\\banco.fdb", "C:\\Holder\\BANCO.FDB", "C:\\Gold\\x.fdb", "", null]) {
            assert.equal(srvMod._pareceCopia(nao), false, String(nao));
        }
    });

    test("_copiasPorUltimo: cópias vão para o fim, a ordem de cada grupo é mantida e nada é descartado", () => {
        const a = { host: "SERVIDOR", caminho: "C:\\Backup\\BANCO.FDB" };
        const b = { host: "SERVIDOR", caminho: "C:\\ERP\\BANCO.FDB" };
        const c = { host: "SERVIDOR", caminho: "D:\\Dados\\BANCO_COPIA.FDB" };
        const d = { host: "OUTRO", caminho: "C:\\Dados\\BANCO.FDB" };
        const entrada = [a, b, c, d];
        const saida = srvMod._copiasPorUltimo(entrada);
        assert.deepEqual(saida, [b, d, a, c]);
        assert.equal(saida.length, entrada.length);
        assert.deepEqual(entrada, [a, b, c, d], "a lista original não é alterada");
        assert.ok(saida[0] === b && saida[2] === a, "devolve os mesmos objetos");
        // Já em ordem, ou só cópias, ou só normais: nada muda.
        assert.deepEqual(srvMod._copiasPorUltimo([b, d]), [b, d]);
        assert.deepEqual(srvMod._copiasPorUltimo([a, c]), [a, c]);
        assert.deepEqual(srvMod._copiasPorUltimo([]), []);
    });

    test("_copiasPorUltimo tolera entradas inesperadas", () => {
        for (const ruim of [null, undefined, "x", 42, {}, { length: 2 }]) {
            assert.deepEqual(srvMod._copiasPorUltimo(ruim), [], String(ruim));
        }
        const bom = { host: "SERVIDOR", caminho: "C:\\ERP\\BANCO.FDB" };
        assert.deepEqual(srvMod._copiasPorUltimo([null, undefined, 7, {}, { host: "X" }, { caminho: "C:\\a.fdb" }, bom]), [bom]);
    });

    test("_copiasPorUltimo + _primeiraCombinacaoQueAbre: o banco normal vence a cópia; a cópia ainda vale se for a única", async () => {
        const copia = { host: "SERVIDOR", caminho: "C:\\Backup\\BANCO.FDB" };
        const real = { host: "SERVIDOR", caminho: "C:\\ERP\\BANCO.FDB" };
        const testadas = [];
        const sonda = abrem => async (host, caminho) => {
            testadas.push(caminho);
            return { ok: abrem.indexOf(caminho) >= 0 };
        };
        // As duas abrem: a cópia vem primeiro na lista, mas o banco normal é testado antes.
        let r = await srvMod._primeiraCombinacaoQueAbre(srvMod._copiasPorUltimo([copia, real]), sonda([copia.caminho, real.caminho]), 5000);
        assert.deepEqual(r.combo, real);
        assert.deepEqual(testadas, [real.caminho]);
        // Só a cópia abre: continua sendo adotada.
        testadas.length = 0;
        r = await srvMod._primeiraCombinacaoQueAbre(srvMod._copiasPorUltimo([copia, real]), sonda([copia.caminho]), 5000);
        assert.deepEqual(r.combo, copia);
        assert.deepEqual(testadas, [real.caminho, copia.caminho]);
    });

    test("_extrairCompartilhamentos ignora nome com caractere inválido (acento lido na página de código errada)", () => {
        const txt = ["Share name   Type", "----------------", "ERP          Disk", "Pre\uFFFDos      Disk", "Vendas       Disk"].join("\r\n");
        assert.deepEqual(srvMod._extrairCompartilhamentos(txt), ["ERP", "Vendas"]);
    });

    test("_extrairCompartilhamentos lê a saída do net view em inglês e em português", () => {
        const en = ["Shared resources at \\\\SERVIDOR", "", "Share name   Type  Used as  Comment", "",
                    "-------------------------------------------------------------------------------",
                    "ERP          Disk", "Dados        Disk             Dados do ERP", "Vendas e Caixa   Disk",
                    "Impressora   Print", "C$           Disk             Default share", "IPC$         IPC              Remote IPC",
                    "The command completed successfully."].join("\r\n");
        assert.deepEqual(srvMod._extrairCompartilhamentos(en), ["ERP", "Dados", "Vendas e Caixa"]);
        const pt = ["Recursos compartilhados em \\\\SERVIDOR", "", "Nome do compartilhamento  Tipo   Usado como  Comentário", "",
                    "ERP          Disco", "Backup       Disco", "ERP          Disco", "ADMIN$       Disco", "O comando foi concluído com êxito."].join("\n");
        assert.deepEqual(srvMod._extrairCompartilhamentos(pt), ["ERP", "Backup"], "sem repetidos e sem $");
        assert.deepEqual(srvMod._extrairCompartilhamentos(""), []);
        assert.deepEqual(srvMod._extrairCompartilhamentos(null), []);
        const muitos = []; for (let i = 0; i < 30; i++) muitos.push("Pasta" + i + "   Disk");
        assert.equal(srvMod._extrairCompartilhamentos(muitos.join("\n")).length, 20, "teto de 20");
    });

    test("_textoCitaBanco só aceita texto que cita um arquivo .fdb", () => {
        assert.equal(srvMod._textoCitaBanco("Database=C:\\x\\BANCO.FDB"), true);
        assert.equal(srvMod._textoCitaBanco("Caminho=servidor:/dados/banco.fdb\r\n"), true);
        assert.equal(srvMod._textoCitaBanco("[Geral]\nNome=Loja"), false);
        assert.equal(srvMod._textoCitaBanco("arquivo.fdbx"), false);
        assert.equal(srvMod._textoCitaBanco(""), false);
        assert.equal(srvMod._textoCitaBanco(null), false);
    });

    test("_ehFalhaDeAutenticacao reconhece a recusa de usuário/senha e não confunde erro de arquivo", () => {
        assert.equal(srvMod._ehFalhaDeAutenticacao("Your user name and password are not defined. Ask your database administrator to set up a Firebird login."), true);
        assert.equal(srvMod._ehFalhaDeAutenticacao("Falha de autentica\u00e7\u00e3o: senha inv\u00e1lida"), true);
        // O caminho citado na mensagem pode ter "senha" ou "login" no nome.
        assert.equal(srvMod._ehFalhaDeAutenticacao('I/O error during "CreateFile (open)" operation for file "C:\\senha\\BANCO.FDB"'), false);
        assert.equal(srvMod._ehFalhaDeAutenticacao('Error while trying to open file "C:\\login\\BANCO.FDB"'), false);
        assert.equal(srvMod._ehFalhaDeAutenticacao("connection refused"), false);
        assert.equal(srvMod._ehFalhaDeAutenticacao(""), false);
        assert.equal(srvMod._ehFalhaDeAutenticacao(null), false);
    });

    test("_lerInisDoErp só aceita servidores de arquivo que cita um .fdb e ignora o desktop.ini", async (t) => {
        const raiz = pastaTemp(t, "ini-");
        fs.writeFileSync(path.join(raiz, "erp.ini"), "[Geral]\nServidor=SERVIDOR1\nBanco=C:\\Dados\\BANCO.FDB\n");
        fs.writeFileSync(path.join(raiz, "outro.cfg"), "Host=NAO-ERP\nNome=Loja\n");
        fs.writeFileSync(path.join(raiz, "desktop.ini"), "Host=DESKTOP-X\nBanco=C:\\Outro\\X.FDB\n");
        fs.writeFileSync(path.join(raiz, "notas.txt"), "Host=TEXTO\nBanco=C:\\Texto\\X.FDB\n");
        const r = await srvMod._lerInisDoErp([raiz, raiz], () => "H1");
        assert.deepEqual(r.hosts, ["SERVIDOR1"]);
        assert.equal(r.bancos.length, 1);
        assert.equal(r.bancos[0].caminho, "C:\\Dados\\BANCO.FDB");
        assert.equal(r.bancos[0].origemHost, "H1");
        // Entradas vazias ou pasta inexistente não derrubam a leitura.
        const vazio = await srvMod._lerInisDoErp([path.join(raiz, "nao-existe"), null, ""], null);
        assert.deepEqual(vazio, { bancos: [], hosts: [] });
        assert.deepEqual(await srvMod._lerInisDoErp(null, null), { bancos: [], hosts: [] });
    });

    test("_expandirPastas lista a raiz e as subpastas até a profundidade, sem as pastas ignoradas", async (t) => {
        const raiz = pastaTemp(t, "pas-");
        fs.mkdirSync(path.join(raiz, "a", "b", "c"), { recursive: true });
        fs.mkdirSync(path.join(raiz, "node_modules", "x"), { recursive: true });
        fs.writeFileSync(path.join(raiz, "arquivo.txt"), "x");
        const a = path.join(raiz, "a");
        const b = path.join(a, "b");
        assert.deepEqual(await srvMod._expandirPastas([raiz], { maxProf: 1 }), [raiz, a]);
        assert.deepEqual(await srvMod._expandirPastas([raiz], { maxProf: 2 }), [raiz, a, b]);
        assert.deepEqual(await srvMod._expandirPastas([raiz, raiz], { maxProf: 0 }), [raiz], "raiz repetida entra uma vez");
    });

    test("_expandirPastas respeita o teto de pastas e tolera raiz inexistente ou vazia", async (t) => {
        const raiz = pastaTemp(t, "pas-");
        for (let i = 0; i < 6; i++) fs.mkdirSync(path.join(raiz, "p" + i));
        assert.equal((await srvMod._expandirPastas([raiz], { maxPastas: 3 })).length, 3);
        const r = await srvMod._expandirPastas(["/nao/existe/mesmo"], { maxProf: 2 });
        assert.deepEqual(r, ["/nao/existe/mesmo"], "a raiz entra e a leitura que falha é pulada");
        assert.deepEqual(await srvMod._expandirPastas([], {}), []);
        assert.deepEqual(await srvMod._expandirPastas(null), []);
    });

    test("_hostDeUnc tira o nome do servidor", () => {
        assert.equal(srvMod._hostDeUnc("\\\\servidor\\ERP\\Dados"), "servidor");
        assert.equal(srvMod._hostDeUnc("\\\\SRV-01"), "SRV-01");
        assert.equal(srvMod._hostDeUnc("C:\\Pasta"), null);
        assert.equal(srvMod._hostDeUnc(null), null);
    });

    test("_extrairUncDeAtalho acha qualquer servidor no atalho (ANSI e UTF-16)", () => {
        const alvo = "\\\\servidor\\ERP\\Programa\\erp.exe";
        const ansi = Buffer.concat([Buffer.from([0x4c, 0, 0, 0, 1, 2]), Buffer.from(alvo + "\0", "latin1"),
                                    Buffer.from("\\\\outro\\Fotos\\a.jpg\0", "latin1")]);
        const pad = Buffer.alloc(ansi.length % 2 === 0 ? 0 : 1); // alinha o trecho UTF-16 em posição par
        const buf = Buffer.concat([ansi, pad, Buffer.from("\\\\terceiro\\ERP\\erp.exe\0", "utf16le")]);
        const r = srvMod._extrairUncDeAtalho(buf);
        assert.deepEqual(r.hosts, ["servidor", "outro", "terceiro"], "sem filtro de nome: qualquer servidor vale");
        assert.deepEqual(r.pastas, ["\\\\servidor\\ERP\\Programa", "\\\\outro\\Fotos", "\\\\terceiro\\ERP"]);
        assert.deepEqual(srvMod._extrairUncDeAtalho(Buffer.alloc(0)), { hosts: [], pastas: [] });
        assert.deepEqual(srvMod._extrairUncDeAtalho(null), { hosts: [], pastas: [] });
    });

    test("_extrairUncDeAtalho limita a 10 servidores e 20 pastas", () => {
        let txt = "";
        for (let i = 0; i < 30; i++) txt += "\\\\srv" + i + "\\ERP\\Dados\0";
        const r = srvMod._extrairUncDeAtalho(Buffer.from(txt, "latin1"));
        assert.equal(r.hosts.length, 10);
        assert.equal(r.pastas.length, 20);
    });

    test("_bancoAutoSuspeito: adotado sozinho nesta máquina ou sem ser um .fdb → procura de novo", () => {
        const local = h => /^(127\.0\.0\.1|localhost)?$/.test(h || "");
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: true, fbHost: "127.0.0.1", fbPath: "C:\\x\\BANCO.FDB" }, local), true);
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: true, fbHost: "SERVIDOR", fbPath: "ALIAS" }, local), true, "alias não é arquivo .fdb");
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: true, fbHost: "SERVIDOR", fbPath: "C:\\x\\padrao.fdb" }, local), false, "qualquer nome de .fdb na rede vale");
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: true, fbHost: "SERVIDOR", fbPath: "C:\\x\\banco.fdb" }, local), false);
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: false, fbHost: "127.0.0.1", fbPath: "ALIAS" }, local), false, "escolha do usuário é respeitada");
        assert.equal(srvMod._bancoAutoSuspeito({ fbHostAuto: true, fbHostFixo: true, fbHost: "127.0.0.1", fbPath: "x" }, local), false);
        assert.equal(srvMod._bancoAutoSuspeito(null), false);
    });

    test("_comPrazo devolve o padrão quando a leitura de rede trava", async () => {
        assert.equal(await srvMod._comPrazo(new Promise(() => {}), 50, "padrao"), "padrao");
        assert.equal(await srvMod._comPrazo(Promise.resolve(1), 50, 0), 1);
        assert.equal(await srvMod._comPrazo(Promise.reject(new Error("x")), 50, "erro"), "erro");
    });
});

describe("5.54: custo de compra para o Modo Automático", () => {
    const srv = require("./consulta-estoque.js");

    test("_mapearColunas acha o custo de compra (coluna CUSTOCOMPR)", () => {
        const cols = srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL", "PRECO", "CUSTOCOMPR", "CUSTOMEDIO"]));
        assert.equal(cols.cst, "CUSTOCOMPR", "CUSTOCOMPR tem prioridade sobre o custo médio");
        assert.equal(srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL"])).cst, null);
    });

    test("SQL principal e da lista personalizada trazem CUSTO (NULL quando o banco não tem a coluna)", () => {
        const com = srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL", "PRECO", "CUSTOCOMPR"]));
        assert.match(srv._montarSqlPrincipal("ESTOQUE", com), /CAST\(p\.CUSTOCOMPR AS DOUBLE PRECISION\) AS CUSTO/);
        assert.match(srv._montarSqlListaPersonalizada("ESTOQUE", com, 2), /CAST\(p\.CUSTOCOMPR AS DOUBLE PRECISION\) AS CUSTO/);
        const sem = srv._mapearColunas(new Set(["CODIGO", "DESCRICAO", "QTD_ATUAL", "PRECO"]));
        assert.match(srv._montarSqlPrincipal("ESTOQUE", sem), /CAST\(NULL AS DOUBLE PRECISION\) AS CUSTO/);
    });

    test("_processarLinhasPrincipais: custo arredondado em centavos; vazio vira null", () => {
        const r = srv._processarLinhasPrincipais([
            { CODIGO: "1", DESCRICAO: "ITEM A", ESTOQUE: 10, PRECO: 20, CUSTO: 12.3456 },
            { CODIGO: "2", DESCRICAO: "ITEM B", ESTOQUE: 10, PRECO: 20, CUSTO: null },
            { CODIGO: "3", DESCRICAO: "ITEM C", ESTOQUE: 10, PRECO: 20 }
        ], 5, 100);
        const porCod = Object.fromEntries(r.itens.map(i => [i.codigo, i]));
        assert.equal(porCod["1"].custo, 12.35);
        assert.equal(porCod["2"].custo, null);
        assert.equal(porCod["3"].custo, null);
    });

    test("_reconciliarListaPersonalizada guarda o custo de cada código", () => {
        const mapa = srv._reconciliarListaPersonalizada(
            [{ codigo: "00703" }, { codigo: "9" }],
            [{ CODIGO: "703", DESCRICAO: "X", ESTOQUE: 4, PRECO: 10, CUSTO: 6.5, ATIVO: null },
             { CODIGO: "9", DESCRICAO: "Y", ESTOQUE: 4, PRECO: 10, CUSTO: null, ATIVO: null }], false);
        assert.equal(mapa["00703"].custo, 6.5);
        assert.equal(mapa["9"].custo, null);
    });
});
