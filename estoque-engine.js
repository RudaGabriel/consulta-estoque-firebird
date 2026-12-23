/**
 * estoque-engine.js
 *
 * @author Ruda Gabriel
 *
 * @version 1.16.0
 * @changelog
 *   1.16.0 - 2026-12-23 - _valorMonetario lê o ponto de milhar ("1.027,65" é
 *     1027,65, antes podia valer 1,027) e é usada também pelo Modo Automático.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * ARQUITETURA:
 *   - UMD wrapper: expõe via module.exports (Node) ou window globals (browser)
 *   - Funções puras: nenhuma lê/escreve globais — toda dependência é parâmetro
 *   - Os únicos "globals" usados são o fallback em _ehProibidoCliente e
 *     _termosSemMatch, que aceitam o valor explícito como 1º opção
 *   - encontrarGruposAsync / encontrarCombinacoesComRepeticaoAsync aceitam um
 *     objeto de geração externo e um callback de status opcionais
 *
 * USO NOS TESTES:
 *   const engine = require('./estoque-engine.js');
 *   const { _qtdMaximaDisponivel } = engine;
 *
 * USO NO BROWSER (via script inline pelo servidor):
 *   // Todas as funções ficam globais automaticamente via UMD
 *   _qtdMaximaDisponivel(item, usos, parada, piso);
 */

/* global window, _S, _itens */
(function (root, factory) {
    "use strict";
    if (typeof module !== "undefined" && module.exports) {
        // Node.js — require()
        module.exports = factory();
    } else {
        // Browser — expõe tudo como global (igual ao comportamento anterior)
        var api = factory();
        for (var k in api) {
            if (Object.prototype.hasOwnProperty.call(api, k)) root[k] = api[k];
        }
    }
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    // ── Constantes exportadas ─────────────────────────────────────────────────
    // Centralizadas aqui para que testes e servidor usem sempre os mesmos valores.
    var FLOAT_EPS              = 0.005;  // tolerância float (~meio centavo)
    var FAIXA_COMBINAR         = 40;     // tolerância acima do valor-alvo no modo Combinar
    var FAIXA_EXCEDENTE_LP     = 99999;  // sentinela "sem teto" para busca de excedente
    var PRECO_SENTINEL_ZERADO  = 0.01;   // preço sentinela de item "zerado" no ERP legado
    var MAX_COMBINAR_RESULTADOS = 20;    // máx. combinações retornadas pelo modo Combinar
    var MAX_CANDIDATOS_GRUPOS  = 600;   // teto de candidatos no Agrupar (antes 250)
    var PARCEIROS_POR_BASE     = 4;     // parceiros mais próximos avaliados por item-base no Agrupar

    // ── _qtdMaximaDisponivel ──────────────────────────────────────────────────
    // Quantas unidades de um item ainda podem ser usadas sem violar nenhum
    // dos três pisos de estoque (parada, mínimo ou zero absoluto).
    //
    // Três conceitos de piso, como camadas independentes:
    //   1. Estoque de parada (estoqueParadaPorCod[codigo]) — prevalece quando definido.
    //   2. Estoque mínimo (pisoPadrao) — usado quando não há parada específica.
    //   3. Zero absoluto — trava incondicional; nunca retorna valor que tornaria
    //      o estoque simulado negativo, mesmo que piso ou dados venham inválidos.
    function _qtdMaximaDisponivel(item, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {
        if (!item) return 0;
        var estoqueAtual = Number(item.estoque || 0);
        if (!Number.isFinite(estoqueAtual) || estoqueAtual < 0) return 0;
        var usados = (usosAcumulados && usosAcumulados[item.codigo]) || 0;
        if (!Number.isFinite(usados) || usados < 0) usados = 0;
        var limite   = estoqueParadaPorCod ? estoqueParadaPorCod[item.codigo] : null;
        var pisoBase = (typeof pisoPadrao === "number" && Number.isFinite(pisoPadrao)) ? pisoPadrao : 0;
        var piso     = (limite != null && !isNaN(limite)) ? Number(limite) : pisoBase;
        if (!Number.isFinite(piso) || piso < 0) piso = 0;
        var restante = estoqueAtual - usados - piso;
        return restante > 0 ? Math.floor(restante) : 0;
    }

    // ── _grupoRespeitaLimites ─────────────────────────────────────────────────
    // Trava final: verifica se um grupo de itens (podendo repetir códigos)
    // respeita, código a código, a quantidade máxima calculada por
    // _qtdMaximaDisponivel. Usado antes de aceitar uma combinação no fallback
    // de força bruta de _autoEncontrarMelhorComRepeticao.
    function _grupoRespeitaLimites(grupo, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {
        if (!grupo || !grupo.length) return true;
        var contagem = {};
        var refs     = {};
        for (var gi = 0; gi < grupo.length; gi++) {
            var cod = grupo[gi].codigo;
            contagem[cod] = (contagem[cod] || 0) + 1;
            refs[cod] = grupo[gi];
        }
        for (var cod2 in contagem) {
            if (!Object.prototype.hasOwnProperty.call(contagem, cod2)) continue;
            if (contagem[cod2] > _qtdMaximaDisponivel(refs[cod2], usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {
                return false;
            }
        }
        return true;
    }

    // ── _autoEncontrarMelhor (modo padrão — sem repetição de código) ──────────
    // Busca em 4 fases: item exato → par exato → tripla exata → melhor match
    // em [valor, valor+40]. Nunca usa o mesmo código mais de uma vez.
    function _autoEncontrarMelhor(disponiveis, valor, faixaExtra) {
        if (!valor || valor <= 0 || !disponiveis || !disponiveis.length) return null;
        var _extra  = (typeof faixaExtra === "number" && faixaExtra >= 0) ? faixaExtra : 0;
        var EPS     = FLOAT_EPS;
        var alvoMax = valor + FAIXA_COMBINAR + _extra;
        // Candidatos empacotados como {it, p}: o preço fica no wrapper, nunca
        // escrito de volta no objeto original — a função é pura de verdade,
        // não muta nenhum item do array recebido (achado de auditoria: a
        // versão anterior gravava "_item._p = _cp" direto no item do
        // chamador, poluindo silenciosamente objetos que também vivem em
        // _itens/_catalogoCompleto no servidor/cliente).
        var candsExatos = [];
        var candsFaixa  = [];
        for (var _ci = 0; _ci < disponiveis.length; _ci++) {
            var _item = disponiveis[_ci];
            var _cp   = Number(_item.preco || 0);
            if (_cp <= 0) continue;
            var _cand = { it: _item, p: _cp };
            if (_cp <= alvoMax + EPS) {
                candsFaixa.push(_cand);
                if (_cp <= valor + EPS) candsExatos.push(_cand);
            }
        }
        if (!candsFaixa.length) return null;

        // Fase 1: item único exato
        for (var _f1 = 0; _f1 < candsExatos.length; _f1++) {
            if (Math.abs(candsExatos[_f1].p - valor) <= EPS) {
                return { itens: [candsExatos[_f1].it], soma: +candsExatos[_f1].p.toFixed(2), diff: 0 };
            }
        }

        // Mapa preço→candidatos (centavos) para lookup O(1) de complemento
        var _precoMap = Object.create(null);
        for (var _pmi = 0; _pmi < candsExatos.length; _pmi++) {
            var _pKey = Math.round(candsExatos[_pmi].p * 100);
            if (!_precoMap[_pKey]) _precoMap[_pKey] = [];
            _precoMap[_pKey].push(candsExatos[_pmi]);
        }

        // Fase 2: par exato
        for (var _f2 = 0; _f2 < candsExatos.length; _f2++) {
            var _pa2  = candsExatos[_f2].p;
            var _pb2  = valor - _pa2;
            if (_pb2 <= EPS) continue;
            var _lista2 = _precoMap[Math.round(_pb2 * 100)];
            if (!_lista2) continue;
            for (var _li2 = 0; _li2 < _lista2.length; _li2++) {
                if (_lista2[_li2].it.codigo === candsExatos[_f2].it.codigo) continue;
                var _soma2 = _pa2 + _lista2[_li2].p;
                if (Math.abs(_soma2 - valor) <= EPS) {
                    return { itens: [candsExatos[_f2].it, _lista2[_li2].it], soma: +_soma2.toFixed(2), diff: 0 };
                }
            }
        }

        // Fase 3: tripla exata (O(n²) + hash para 3º)
        var _tripCands = candsExatos.filter(function(c) { return c.p < valor - EPS; });
        if (_tripCands.length > 200) _tripCands = _tripCands.slice(0, 200);
        for (var _a3 = 0; _a3 < _tripCands.length; _a3++) {
            var _pa3 = _tripCands[_a3].p;
            for (var _b3 = _a3 + 1; _b3 < _tripCands.length; _b3++) {
                var _ab3 = _pa3 + _tripCands[_b3].p;
                if (_ab3 >= valor - EPS) continue;
                var _lista3 = _precoMap[Math.round((valor - _ab3) * 100)];
                if (!_lista3) continue;
                for (var _li3 = 0; _li3 < _lista3.length; _li3++) {
                    var _c3 = _lista3[_li3];
                    if (_c3.it.codigo === _tripCands[_a3].it.codigo || _c3.it.codigo === _tripCands[_b3].it.codigo) continue;
                    var _soma3 = _ab3 + _c3.p;
                    if (Math.abs(_soma3 - valor) <= EPS) {
                        return { itens: [_tripCands[_a3].it, _tripCands[_b3].it, _c3.it], soma: +_soma3.toFixed(2), diff: 0 };
                    }
                }
            }
        }

        // Fase 4: melhor match em [valor, valor+FAIXA_COMBINAR]
        candsFaixa.sort(function(a, b) { return Math.abs(a.p - valor) - Math.abs(b.p - valor); });
        if (candsFaixa.length > 80) candsFaixa = candsFaixa.slice(0, 80);
        var _melhor = null;
        function _atualizar(grupoCands, soma) {
            var diff = +(soma - valor).toFixed(2);
            if (diff < -EPS || diff > FAIXA_COMBINAR + _extra + EPS) return;
            if (!_melhor || diff < _melhor.diff) {
                var _itensGrupo = [];
                for (var _gi = 0; _gi < grupoCands.length; _gi++) _itensGrupo.push(grupoCands[_gi].it);
                _melhor = { itens: _itensGrupo, soma: +soma.toFixed(2), diff: diff };
            }
        }
        for (var _s4 = 0; _s4 < candsFaixa.length; _s4++) {
            _atualizar([candsFaixa[_s4]], candsFaixa[_s4].p);
            if (_melhor && _melhor.diff < EPS) return _melhor;
        }
        outer2f:
        for (var _a4 = 0; _a4 < candsFaixa.length; _a4++) {
            for (var _b4 = _a4 + 1; _b4 < candsFaixa.length; _b4++) {
                var _s2f = candsFaixa[_a4].p + candsFaixa[_b4].p;
                if (_s2f > alvoMax + EPS) continue;
                _atualizar([candsFaixa[_a4], candsFaixa[_b4]], _s2f);
                if (_melhor && _melhor.diff < EPS) break outer2f;
            }
        }
        if (_melhor && _melhor.diff < EPS) return _melhor;
        outer3f:
        for (var _a5 = 0; _a5 < candsFaixa.length; _a5++) {
            var _pa5 = candsFaixa[_a5].p;
            for (var _b5 = _a5 + 1; _b5 < candsFaixa.length; _b5++) {
                var _ab5 = _pa5 + candsFaixa[_b5].p;
                if (_ab5 > alvoMax + EPS) continue;
                for (var _c5 = _b5 + 1; _c5 < candsFaixa.length; _c5++) {
                    var _s3f = _ab5 + candsFaixa[_c5].p;
                    if (_s3f > alvoMax + EPS) continue;
                    _atualizar([candsFaixa[_a5], candsFaixa[_b5], candsFaixa[_c5]], _s3f);
                    if (_melhor && _melhor.diff < EPS) break outer3f;
                }
            }
        }
        return _melhor;
    }

    // ── _autoEncontrarMelhorComRepeticao (lista personalizada / Combinar) ─────
    // DP bounded-knapsack via binary splitting + fallback de força bruta.
    // O mesmo item pode aparecer mais de uma vez, nunca ultrapassando
    // _qtdMaximaDisponivel(item, usosAcumulados, estoqueParadaPorCod, pisoPadrao).
    // Busca AMPLA (v1.5.0): melhor combinação de 1 a 3 itens, com repetição,
    // sobre até MAX_CANDIDATOS_GRUPOS candidatos (a busca principal abaixo só
    // enxerga os 30 primeiros da lista — por isso a soma exata com itens mais
    // ao fim da lista nunca aparecia). Preços ordenados + busca binária pelo
    // parceiro mais próximo; respeita a quantidade disponível de cada código
    // (_qtdMaximaDisponivel). Retorna o grupo de menor diferença (>= 0) dentro
    // da faixa — no empate, o de menos itens — ou null.
    function _melhorAteTresItensAmplo(pool, valor, alvoMax, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {
        var EPS = FLOAT_EPS;
        var cands = [];
        for (var i = 0; i < pool.length && cands.length < MAX_CANDIDATOS_GRUPOS; i++) {
            var p = Number(pool[i].preco || 0);
            if (!(p > 0) || p > alvoMax + EPS) continue;
            var q = _qtdMaximaDisponivel(pool[i], usosAcumulados, estoqueParadaPorCod, pisoPadrao);
            if (q > 0) cands.push({ it: pool[i], p: p, q: q });
        }
        if (!cands.length) return null;
        cands.sort(function(x, y) { return x.p - y.p; });
        var n = cands.length;
        function primeiroAPartir(inicio, minimo) {
            var lo = inicio, hi = n;
            while (lo < hi) { var mid = (lo + hi) >> 1; if (cands[mid].p < minimo - EPS) lo = mid + 1; else hi = mid; }
            return lo;
        }
        var melhor = null;
        function considerar(idx, soma) {
            var diff = +(soma - valor).toFixed(2);
            if (diff < -EPS || soma > alvoMax + EPS) return;
            if (melhor && (diff > melhor.diff || (diff === melhor.diff && idx.length >= melhor.idx.length))) return;
            // Quantidade por CÓDIGO dentro do disponível (repetição: a == b etc.).
            // Conta pelo código, não pela posição: o pool pode trazer o mesmo
            // código mais de uma vez, e o limite de estoque é do produto.
            var cont = {};
            for (var k = 0; k < idx.length; k++) {
                var _cod = String(cands[idx[k]].it.codigo);
                cont[_cod] = (cont[_cod] || 0) + 1;
                if (cont[_cod] > cands[idx[k]].q) return;
            }
            melhor = { idx: idx, soma: soma, diff: diff };
        }
        var PARC = PARCEIROS_POR_BASE;
        // 1 item
        var u = primeiroAPartir(0, valor);
        if (u < n) considerar([u], cands[u].p);
        // 2 itens (a <= b)
        for (var a = 0; a < n; a++) {
            if (melhor && melhor.diff < EPS && melhor.idx.length <= 2) break;
            var pa = cands[a].p;
            if (pa * 2 > alvoMax + EPS) break;
            var b = primeiroAPartir(a, valor - pa);
            for (var tb = 0; b < n && tb < PARC; b++, tb++) {
                if (pa + cands[b].p > alvoMax + EPS) break;
                considerar([a, b], pa + cands[b].p);
            }
        }
        // 3 itens (a <= b <= c)
        if (!(melhor && melhor.diff < EPS)) {
            for (var a3 = 0; a3 < n; a3++) {
                var p3a = cands[a3].p;
                if (p3a * 3 > alvoMax + EPS) break;
                for (var b3 = a3; b3 < n; b3++) {
                    var ab = p3a + cands[b3].p;
                    if (ab + cands[b3].p > alvoMax + EPS) break;
                    var c3 = primeiroAPartir(b3, valor - ab);
                    for (var tc = 0; c3 < n && tc < PARC; c3++, tc++) {
                        if (ab + cands[c3].p > alvoMax + EPS) break;
                        considerar([a3, b3, c3], ab + cands[c3].p);
                    }
                    if (melhor && melhor.diff < EPS) break;
                }
                if (melhor && melhor.diff < EPS) break;
            }
        }
        if (!melhor) return null;
        return {
            itens: melhor.idx.map(function(k) { return cands[k].it; }),
            soma: +melhor.soma.toFixed(2),
            diff: melhor.diff
        };
    }

    function _autoEncontrarMelhorComRepeticao(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {
        if (!valor || valor <= 0 || !pool || !pool.length) return null;
        var _extraAmplo = (typeof faixaExtra === "number" && faixaExtra >= 0) ? faixaExtra : 0;
        var _ok = function(r) {
            return r && r.itens && r.itens.length &&
                _grupoRespeitaLimites(r.itens, usosAcumulados, estoqueParadaPorCod, pisoPadrao) ? r : null;
        };
        var amplo = _ok(_melhorAteTresItensAmplo(pool, valor, valor + FAIXA_COMBINAR + _extraAmplo,
                                                 usosAcumulados || {}, estoqueParadaPorCod || {}, pisoPadrao));
        if (amplo && amplo.diff < FLOAT_EPS) return amplo; // soma exata: nada pode ser melhor
        var base = _ok(_melhorComRepeticaoBase(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao));
        if (!amplo) return base;
        if (!base) return amplo;
        // Fica com o mais próximo do alvo; no empate, o de menos itens.
        if (amplo.diff < base.diff - FLOAT_EPS) return amplo;
        if (Math.abs(amplo.diff - base.diff) <= FLOAT_EPS && amplo.itens.length < base.itens.length) return amplo;
        return base;
    }

    function _melhorComRepeticaoBase(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {
        usosAcumulados      = usosAcumulados      || {};
        estoqueParadaPorCod = estoqueParadaPorCod || {};
        if (!valor || valor <= 0 || !pool || !pool.length) return null;
        var _extra  = (typeof faixaExtra === "number" && faixaExtra >= 0) ? faixaExtra : 0;
        var EPS     = FLOAT_EPS;
        var alvoMax = valor + FAIXA_COMBINAR + _extra;

        var cands = [];
        for (var _ci = 0; _ci < pool.length; _ci++) {
            var _cp = Number(pool[_ci].preco || 0);
            if (_cp > 0 && _qtdMaximaDisponivel(pool[_ci], usosAcumulados, estoqueParadaPorCod, pisoPadrao) > 0) {
                cands.push(pool[_ci]);
            }
        }
        if (!cands.length) return null;
        if (cands.length > 30) cands = cands.slice(0, 30);

        // Teto do DP exato (bounded-knapsack). Acima disso o custo O(moedas×cents)
        // fica caro demais para rodar síncrono no meio de _buscarProxima — nesses
        // casos (valores altos) cai no fallback guloso logo abaixo, que sempre
        // consegue formar uma soma (ainda que não ótima) somando vários itens.
        var DP_MAX_CENTS = 120000; // R$1200 — antes 60000 (R$600), por isso valores
                                    // altos nunca eram encontrados: o DP nem rodava
                                    // e o força-bruta antigo (máx. 4 itens) raramente
                                    // alcança somas grandes.
        var alvoCents   = Math.round(valor * 100);
        var maxCents    = Math.round(alvoMax * 100);

        if (alvoCents > 0 && maxCents > 0 && maxCents <= DP_MAX_CENTS) {
            var moedas = [];
            for (var _pc = 0; _pc < cands.length; _pc++) {
                var _precoC  = Math.round(Number(cands[_pc].preco) * 100);
                if (_precoC <= 0 || _precoC > maxCents) continue;
                var _limQtd  = _qtdMaximaDisponivel(cands[_pc], usosAcumulados, estoqueParadaPorCod, pisoPadrao);
                if (_limQtd <= 0) continue;
                var _restQtd = _limQtd;
                var _bloco   = 1;
                while (_restQtd > 0) {
                    var _qtdBloco = Math.min(_bloco, _restQtd);
                    moedas.push({ item: cands[_pc], qtd: _qtdBloco, custo: _precoC * _qtdBloco });
                    _restQtd -= _qtdBloco;
                    _bloco   *= 2;
                }
            }
            if (moedas.length > 150) moedas = moedas.slice(0, 150);

            if (moedas.length) {
                var dp = new Array(maxCents + 1);
                for (var _zi = 0; _zi <= maxCents; _zi++) dp[_zi] = null;
                // Cada estado guarda a REFERÊNCIA do estado anterior (objeto nunca
                // alterado depois de criado), e não o índice dp[v - custo]: esse
                // índice é sobrescrito por moedas posteriores, e a reconstrução
                // seguia um caminho diferente do calculado — a mesma moeda entrava
                // duas vezes e o item passava do estoque permitido (mínimo,
                // parada ou zero).
                dp[0] = { count: 0, moeda: -1, prev: null };
                for (var mIdx = 0; mIdx < moedas.length; mIdx++) {
                    var moeda = moedas[mIdx];
                    for (var v = maxCents; v >= moeda.custo; v--) {
                        if (dp[v - moeda.custo]) {
                            var cnt = dp[v - moeda.custo].count + moeda.qtd;
                            if (!dp[v] || cnt < dp[v].count) {
                                dp[v] = { count: cnt, moeda: mIdx, prev: dp[v - moeda.custo] };
                            }
                        }
                    }
                }
                var melhorV = dp[alvoCents] ? alvoCents : -1;
                if (melhorV < 0) {
                    for (var v2 = alvoCents + 1; v2 <= maxCents; v2++) {
                        if (dp[v2]) { melhorV = v2; break; }
                    }
                }
                if (melhorV >= 0) {
                    var itensResult = [];
                    var _est = dp[melhorV];
                    var _guard = 0;
                    while (_est && _est.moeda >= 0 && _guard < 5000) {
                        var _mu = moedas[_est.moeda];
                        for (var _rep = 0; _rep < _mu.qtd; _rep++) itensResult.push(_mu.item);
                        _est = _est.prev;
                        _guard++;
                    }
                    if (itensResult.length && _grupoRespeitaLimites(itensResult, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {
                        var sf = melhorV / 100;
                        return { itens: itensResult, soma: +sf.toFixed(2), diff: +(sf - valor).toFixed(2) };
                    }
                }
            }
        }

        // ── Fallback guloso (valores acima do teto do DP, ex: DP_MAX_CENTS) ──────
        // Para valores altos o força-bruta abaixo (até 4 itens) quase nunca alcança
        // a soma-alvo — por isso "valores altos nunca eram achados". O guloso monta
        // a combinação item a item (maior preço que ainda cabe primeiro), respeitando
        // _qtdMaximaDisponivel a cada passo, até cair dentro de [valor, valor+faixa]
        // ou esgotar candidatos. Não é sempre a soma ótima, mas encontra uma
        // combinação válida onde o DP e o força-bruta de poucos itens falhavam.
        if (maxCents > DP_MAX_CENTS) {
            var _usosG = {};
            for (var _ug in usosAcumulados) if (Object.prototype.hasOwnProperty.call(usosAcumulados, _ug)) _usosG[_ug] = usosAcumulados[_ug];
            var _gulosos = cands.slice().sort(function(x, y) { return Number(y.preco) - Number(x.preco); });
            var _somaG = 0;
            var _itensG = [];
            var _guardG = 0;
            var _restanteCents = maxCents;
            while (_restanteCents > 0 && _guardG < 2000) {
                _guardG++;
                var _achouAlgum = false;
                for (var _gi = 0; _gi < _gulosos.length; _gi++) {
                    var _git = _gulosos[_gi];
                    var _gpc = Math.round(Number(_git.preco) * 100);
                    if (_gpc <= 0 || _gpc > _restanteCents) continue;
                    if (_qtdMaximaDisponivel(_git, _usosG, estoqueParadaPorCod, pisoPadrao) <= 0) continue;
                    _itensG.push(_git);
                    _usosG[_git.codigo] = (_usosG[_git.codigo] || 0) + 1;
                    _somaG += _gpc;
                    _restanteCents = maxCents - _somaG;
                    _achouAlgum = true;
                    if (_somaG >= alvoCents) break;
                    break; // reavalia do maior candidato novamente (limites de qtd mudam)
                }
                if (!_achouAlgum) break;
                if (_somaG >= alvoCents) break;
            }
            if (_itensG.length && _somaG >= alvoCents - EPS * 100 && _somaG <= maxCents + EPS * 100 &&
                _grupoRespeitaLimites(_itensG, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {
                var sfG = _somaG / 100;
                return { itens: _itensG, soma: +sfG.toFixed(2), diff: +(sfG - valor).toFixed(2) };
            }
            // Não fechou dentro da faixa com o guloso — cai para o força-bruta
            // abaixo, que ainda pode achar uma combinação pequena e exata.
        }

        // Fallback força bruta (até 4 itens, com repetição)
        var sorted = cands.slice().sort(function(x, y) { return Number(x.preco) - Number(y.preco); });
        var n = sorted.length;
        var precos = sorted.map(function(i) { return Number(i.preco); });
        var _melhorR = null;
        function _atualizarR(grupo, soma) {
            var diff = +(soma - valor).toFixed(2);
            if (diff < -EPS || diff > FAIXA_COMBINAR + _extra + EPS) return;
            if (!_grupoRespeitaLimites(grupo, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) return;
            if (!_melhorR || diff < _melhorR.diff) {
                _melhorR = { itens: grupo.slice(), soma: +soma.toFixed(2), diff: diff };
            }
        }
        for (var s1 = 0; s1 < n; s1++) {
            if (precos[s1] > alvoMax + EPS) break;
            _atualizarR([sorted[s1]], precos[s1]);
            if (_melhorR && _melhorR.diff < EPS) return _melhorR;
        }
        for (var a2 = 0; a2 < n; a2++) {
            if (precos[a2] > alvoMax + EPS) break;
            for (var b2 = a2; b2 < n; b2++) {
                var s2 = precos[a2] + precos[b2];
                if (s2 > alvoMax + EPS) break;
                _atualizarR([sorted[a2], sorted[b2]], s2);
                if (_melhorR && _melhorR.diff < EPS) return _melhorR;
            }
        }
        for (var a3 = 0; a3 < n; a3++) {
            if (precos[a3] > alvoMax + EPS) break;
            for (var b3 = a3; b3 < n; b3++) {
                var ab3 = precos[a3] + precos[b3];
                if (ab3 > alvoMax + EPS) break;
                for (var c3 = b3; c3 < n; c3++) {
                    var s3 = ab3 + precos[c3];
                    if (s3 > alvoMax + EPS) break;
                    _atualizarR([sorted[a3], sorted[b3], sorted[c3]], s3);
                    if (_melhorR && _melhorR.diff < EPS) return _melhorR;
                }
            }
        }
        for (var a4 = 0; a4 < n; a4++) {
            if (precos[a4] > alvoMax + EPS) break;
            for (var b4 = a4; b4 < n; b4++) {
                var ab4 = precos[a4] + precos[b4];
                if (ab4 > alvoMax + EPS) break;
                for (var c4 = b4; c4 < n; c4++) {
                    var abc4 = ab4 + precos[c4];
                    if (abc4 > alvoMax + EPS) break;
                    for (var d4 = c4; d4 < n; d4++) {
                        var s4 = abc4 + precos[d4];
                        if (s4 > alvoMax + EPS) break;
                        _atualizarR([sorted[a4], sorted[b4], sorted[c4], sorted[d4]], s4);
                        if (_melhorR && _melhorR.diff < EPS) return _melhorR;
                    }
                }
            }
        }
        return _melhorR;
    }

    // ── _ehProibidoCliente ────────────────────────────────────────────────────
    // Verifica se a descrição de um item contém termo da lista de proibidos.
    // Aceita as listas explicitamente (preferido nos testes); como fallback
    // em contexto browser lê window._S se as listas não forem fornecidas.
    function _ehProibidoCliente(descricao, proibidosEmbutidos, proibidosExtra) {
        if (!descricao) return false;
        var upper = String(descricao).toUpperCase();
        /* global window, _S */
        var lista  = proibidosEmbutidos != null ? proibidosEmbutidos
                   : (typeof _S !== "undefined" && _S.proibidosEmbutidos ? _S.proibidosEmbutidos : []);
        var extras = proibidosExtra != null ? proibidosExtra
                   : (typeof _S !== "undefined" && _S.proibidosExtra    ? _S.proibidosExtra    : []);
        for (var i = 0; i < lista.length; i++) {
            if (lista[i] && upper.indexOf(String(lista[i]).toUpperCase()) !== -1) return true;
        }
        for (var j = 0; j < extras.length; j++) {
            if (extras[j] && upper.indexOf(String(extras[j]).toUpperCase()) !== -1) return true;
        }
        return false;
    }

    // ── _validarResultadoPadrao ───────────────────────────────────────────────
    // Camada defensiva: rejeita resultado que viola código duplicado, estoque
    // mínimo ou itens proibidos. Aceita listas de proibidos explicitamente
    // (para testes determinísticos) com fallback para globais no browser.
    // Estoque mínimo (regra única, v1.8.0): depois do uso o estoque nunca fica
    // abaixo do mínimo — mesma lógica do estoque de parada. Ex.: mínimo 5,
    // estoque 5 → não pode usar; estoque 6 → 1 unidade. pisoPadrao é aceito
    // por compatibilidade; o piso efetivo é o maior entre ele e estoqueMinimo.
    function _validarResultadoPadrao(resultado, estoqueMinimo, usosAcumulados, pisoPadrao, proibidosEmbutidos, proibidosExtra) {
        if (!resultado || !resultado.itens || !resultado.itens.length) return null;
        var permiteRepeticao = !!usosAcumulados;
        var vistos = Object.create(null);
        for (var i = 0; i < resultado.itens.length; i++) {
            var it = resultado.itens[i];
            if (vistos[it.codigo] && !permiteRepeticao) return null;
            vistos[it.codigo] = true;
            if (_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra)) return null;
        }
        var _min  = Number(estoqueMinimo || 0);
        var _piso = (typeof pisoPadrao === "number" && pisoPadrao > _min) ? pisoPadrao : _min;
        if (!Number.isFinite(_piso) || _piso < 0) _piso = 0;
        if (!_grupoRespeitaLimites(resultado.itens, usosAcumulados || {}, null, _piso)) return null;
        return resultado;
    }

    // ── _validarResultadoLista ────────────────────────────────────────────────
    // Equivalente de _validarResultadoPadrao para a lista personalizada.
    // Não verifica proibidos/estoqueMinimo (by design — lista personalizada
    // é escolha manual do usuário). Só verifica piso de estoque/zero absoluto.
    function _validarResultadoLista(resultado, usosAcumulados, estoqueParadaPorCod) {
        if (!resultado || !resultado.itens || !resultado.itens.length) return null;
        if (!_grupoRespeitaLimites(resultado.itens, usosAcumulados, estoqueParadaPorCod)) {
            return null;
        }
        return resultado;
    }

    // ── _formatarCodigosCompactado ────────────────────────────────────────────
    // Agrupa itens repetidos: ["A","A","B"] → "2*A B"
    function _formatarCodigosCompactado(itens) {
        var contagem = {};
        var ordem    = [];
        itens.forEach(function(it) {
            if (!contagem[it.codigo]) { contagem[it.codigo] = 0; ordem.push(it.codigo); }
            contagem[it.codigo]++;
        });
        return ordem.map(function(cod) {
            return contagem[cod] > 1 ? (contagem[cod] + "*" + cod) : cod;
        }).join(" ");
    }

    // ── Modo Automático: vários pedidos numa linha e linhas já preenchidas ───
    // Um código na saída: "08395", "3*08395", "08395(R$29,70)" ou
    // "3*08395(R$29,70)". Só códigos numéricos (é o formato que o sistema gera).
    var _RE_TOKEN_CODIGO = /^(?:(\d+)\*)?(\d+)(?:\(R\$ ?([0-9][0-9.]*(?:,[0-9]{1,2})?)\))?$/;
    var _MARCADOR_NAO_ENCONTRADO = "[NAO ENCONTRADO]";

    // Lê um valor em dinheiro escrito à mão: "1.027,65", "1027,65", "1027.65" e
    // "1.027" valem mil e tanto. Com os dois sinais, o último é o decimal; só com
    // pontos, grupos de 3 algarismos são milhares. O que vier depois do número é
    // ignorado. Retorna null quando não há número.
    function _valorMonetario(txt) {
        var t = String(txt == null ? "" : txt).trim();
        var m = /^\d[\d.,]*/.exec(t);
        if (m) t = m[0].replace(/[.,]+$/, "");
        // Erro de digitação com o mesmo sinal repetido ("1.027.65", "1,027,65"):
        // um último grupo de 1 ou 2 algarismos é o decimal.
        var repetido = /^\d+(?:([.,])\d+)(?:\1\d+)+$/.exec(t);
        if (repetido) {
            var partes = t.split(repetido[1]);
            var fim = partes[partes.length - 1];
            if (fim.length <= 2) t = partes.slice(0, -1).join("") + "." + fim;
            else t = partes.join("");
            var n = parseFloat(t);
            return Number.isFinite(n) ? n : null;
        }
        var virgula = t.lastIndexOf(",");
        var ponto = t.lastIndexOf(".");
        if (virgula !== -1 && ponto !== -1) {
            if (virgula > ponto) t = t.split(".").join("").replace(",", ".");
            else t = t.split(",").join("");
        } else if (virgula !== -1) {
            t = t.replace(",", ".");
        } else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(t)) {
            t = t.split(".").join("");
        }
        var v = parseFloat(t);
        return Number.isFinite(v) ? v : null;
    }

    // Lê UM token de código. Retorna { cod, qtd, preco } ou null.
    function _lerTokenCodigo(tok) {
        var m = _RE_TOKEN_CODIGO.exec(String(tok || ""));
        if (!m) return null;
        var qtd = m[1] ? parseInt(m[1], 10) : 1;
        if (!Number.isFinite(qtd) || qtd < 1 || qtd > 100000) return null;
        return { cod: m[2], qtd: qtd, preco: m[3] != null ? _valorMonetario(m[3]) : null };
    }

    // Lê um grupo de códigos separados por espaço. Todos os tokens precisam ser
    // códigos; senão retorna null (o texto não é um resultado).
    function _lerGrupoCodigos(texto) {
        var toks = String(texto || "").trim().split(/\s+/).filter(function(t) { return t.length > 0; });
        if (!toks.length) return null;
        var itens = [];
        for (var i = 0; i < toks.length; i++) {
            var it = _lerTokenCodigo(toks[i]);
            if (!it) return null;
            itens.push(it);
        }
        return itens;
    }

    // "177,00 CREDITO | 23,00 PIX" → ["177,00 CREDITO", "23,00 PIX"]. Só divide
    // quando TODAS as partes começam com um número (o valor); senão devolve a
    // linha inteira, sem mexer (ex.: cabeçalho ou texto livre com "|").
    function _dividirPedidosDaLinha(linha) {
        var l = String(linha == null ? "" : linha);
        if (l.indexOf("|") === -1) return [l];
        var partes = l.split("|").map(function(p) { return p.trim(); })
                                  .filter(function(p) { return p.length > 0; });
        if (partes.length < 2) return [l];
        for (var i = 0; i < partes.length; i++) {
            var c = partes[i].charCodeAt(0);
            if (!(c >= 48 && c <= 57)) return [l];
        }
        return partes;
    }

    // ── Formatação da saída do Modo Automático ───────────────────────────────
    // As linhas de pedido são quebradas para caberem em 36 colunas (a largura é
    // um parâmetro; 0 = sem quebra). Os separadores são configuráveis (ver
    // "Separadores configuráveis" abaixo); por padrão têm o mesmo tamanho
    // (LARGURA_SAIDA_PADRAO caracteres, igual à largura da quebra):
    //   - linha de "▒" entre dois pedidos do mesmo vendedor;
    //   - linha de "↑↓↑↓..." no fim do bloco de cada vendedor (inclusive no fim da lista).
    // Na entrada, linhas separadoras (de qualquer modelo escolhido ou de outros
    // formatos, como "-----" ou "=====") são ignoradas, e as linhas quebradas são
    // juntadas de volta, para a saída poder ser colada de volta sem duplicar
    // separadores nem linhas.
    var LARGURA_SAIDA_PADRAO = 36;
    var LARGURA_SAIDA_MAXIMA = 200;
    function _repetir(txt, vezes) {
        var s = "";
        for (var i = 0; i < vezes; i++) s += txt;
        return s;
    }
    var SEPARADOR_PEDIDOS  = _repetir("\u2592", LARGURA_SAIDA_PADRAO);
    var SEPARADOR_VENDEDOR = _repetir("\u2191\u2193", Math.floor(LARGURA_SAIDA_PADRAO / 2));
    // Letra ou número em qualquer idioma (o separador nunca pode ter), com plano B
    // para um motor sem suporte a propriedades Unicode.
    var _RE_LETRA_OU_NUMERO = (function() {
        try { return new RegExp("[\\p{L}\\p{N}]", "u"); } catch (e) { return /[A-Za-z0-9\u00c0-\u024f]/; }
    })();
    // Marca combinante (acento solto etc.), com plano B para um motor sem suporte
    // a propriedades Unicode.
    var _RE_MARCA = (function() {
        try { return new RegExp("^\\p{M}$", "u"); }
        catch (e) { return /^[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]$/; }
    })();
    var _RE_ESPACO = /\s/;
    // Conta os símbolos visíveis de um texto, um por caractere que a pessoa enxerga
    // (por ponto de código, não por unidade UTF-16: um emoji vale 1, não 2).
    // Não contam: espaços, caracteres de controle e invisíveis, seletores de
    // variação (U+FE0F do "⚠️"), tons de pele, marcas combinantes e o que vem
    // depois de um U+200D (o emoji de família vale 1). Uma bandeira de país vale 2
    // (são dois indicadores regionais). Devolve -1 se houver letra, número, "|" ou
    // ":" (nunca fazem parte de um separador). É a única medida usada para
    // reconhecer, validar e dimensionar separadores, para a linha que o sistema
    // monta ser sempre reconhecida ao ser colada de volta.
    function _contarVisiveis(texto) {
        var t = String(texto == null ? "" : texto), n = 0, aposJuncao = false;
        for (var i = 0; i < t.length; i++) {
            var cp = t.charCodeAt(i), ch = t.charAt(i);
            if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < t.length) {
                var baixa = t.charCodeAt(i + 1);
                if (baixa >= 0xDC00 && baixa <= 0xDFFF) {
                    cp = ((cp - 0xD800) << 10) + (baixa - 0xDC00) + 0x10000;
                    ch = t.substr(i, 2);
                    i++;
                }
            }
            if (cp === 0x200D) { aposJuncao = true; continue; }
            if (cp <= 32 || (cp >= 0x7F && cp <= 0xA0) || _RE_ESPACO.test(ch)) { aposJuncao = false; continue; }
            if (ch === "|" || ch === ":" || _RE_LETRA_OU_NUMERO.test(ch)) return -1;
            if (cp === 0xAD || cp === 0x61C || cp === 0x180E || cp === 0x2800 || cp === 0xFEFF ||
                (cp >= 0x200B && cp <= 0x200F) || (cp >= 0x202A && cp <= 0x202E) ||
                (cp >= 0x2060 && cp <= 0x206F) || (cp >= 0xFFF9 && cp <= 0xFFFB) ||
                (cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0x1F3FB && cp <= 0x1F3FF) ||
                (cp >= 0xE0000 && cp <= 0xE007F) || _RE_MARCA.test(ch)) continue;
            if (aposJuncao) { aposJuncao = false; continue; }
            n++;
        }
        return n;
    }
    // Linha separadora: pelo menos 3 símbolos visíveis, todos símbolos (sem
    // letras, números, "|" ou ":"). Reconhece os separadores deste sistema, de
    // qualquer modelo escolhido pela pessoa, e os de outros formatos ("-----",
    // "=====", "###" etc.), para a saída poder ser colada de volta sem duplicar.
    function _ehLinhaSeparadora(linha) {
        return _contarVisiveis(linha) >= SEPARADOR_VISIVEIS_MINIMO;
    }

    // ── Separadores configuráveis ─────────────────────────────────────────────
    // Cada separador é um "modelo" (unidade) repetido uma quantidade de vezes. A
    // unidade só pode ter símbolos e espaços comuns (sem letras, números, "|", ":",
    // tabulação, espaços especiais, caracteres invisíveis ou metade de emoji), de 1
    // a 10 caracteres (unidades de texto: um emoji ocupa 2), para a linha nunca ser
    // confundida com um pedido, um código, um título ou uma continuação. A linha
    // montada tem no mínimo 3 símbolos visíveis e no máximo LARGURA_SAIDA_MAXIMA
    // caracteres. Emojis ligados por U+200D (como "família") não são aceitos na
    // unidade, mas, colados de volta numa linha, valem como um símbolo cada.
    var SEPARADOR_UNIDADE_MAXIMA = 10;
    var SEPARADOR_VISIVEIS_MINIMO = 3;
    var SEPARADORES_PADRAO = {
        ativo: true,
        pedidos:  { ligado: true, unidade: "\u2592",       quantidade: LARGURA_SAIDA_PADRAO },
        vendedor: { ligado: true, unidade: "\u2191\u2193", quantidade: Math.floor(LARGURA_SAIDA_PADRAO / 2) }
    };
    // Modelos prontos (a pessoa também pode digitar o próprio).
    var SEPARADORES_MODELOS = [
        { id: "sombreado",   rotulo: "Sombreado",       unidade: "\u2592" },
        { id: "setas",       rotulo: "Setas",           unidade: "\u2191\u2193" },
        { id: "claro",       rotulo: "Sombreado claro", unidade: "\u2591" },
        { id: "bloco",       rotulo: "Bloco",           unidade: "\u2588" },
        { id: "fina",        rotulo: "Linha fina",      unidade: "\u2500" },
        { id: "grossa",      rotulo: "Linha grossa",    unidade: "\u2501" },
        { id: "dupla",       rotulo: "Linha dupla",     unidade: "\u2550" },
        { id: "hifen",       rotulo: "Hífen",           unidade: "-" },
        { id: "igual",       rotulo: "Igual",           unidade: "=" },
        { id: "asterisco",   rotulo: "Asterisco",       unidade: "*" },
        { id: "cerquilha",   rotulo: "Cerquilha",       unidade: "#" },
        { id: "porcentagem", rotulo: "Porcentagem",     unidade: "%" },
        { id: "pontos",      rotulo: "Pontos",          unidade: "\u2022" },
        { id: "til",         rotulo: "Til",             unidade: "~" }
    ];
    // Proibidos na unidade: controle, espaços que não são o espaço comum (NBSP, finos,
    // ideográfico etc.), hífen invisível, invisíveis e de direção, anotação
    // intercalada, braille em branco e a marca de ordem de bytes (os mesmos que
    // _contarVisiveis ignora). U+FE0F (do "\u26a0\ufe0f") e os tons de pele podem fazer
    // parte de um símbolo; só não bastam sozinhos (_contarVisiveis não os conta).
    var _RE_UNIDADE_PROIBIDA = /[\u0000-\u001f\u007f-\u00a0\u00ad\u061c\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff\ufff9-\ufffb]/;
    // Metade solta de um par substituto (texto cortado no meio de um emoji).
    var _RE_SUBSTITUTO_SOLTO = /[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/;
    // Por que o texto não vale como unidade de separador ("" = vale): "vazia",
    // "tamanho" (mais de SEPARADOR_UNIDADE_MAXIMA), "invisivel" (tabulação, espaço
    // especial, caractere invisível ou metade solta de emoji), "letra" (letra,
    // número, "|" ou ":") ou "branco" (só espaços e marcas, sem símbolo visível).
    function _motivoUnidadeInvalida(unidade) {
        if (typeof unidade !== "string" || !unidade.length) return "vazia";
        if (unidade.length > SEPARADOR_UNIDADE_MAXIMA) return "tamanho";
        if (_RE_UNIDADE_PROIBIDA.test(unidade) || _RE_SUBSTITUTO_SOLTO.test(unidade)) return "invisivel";
        var visiveis = _contarVisiveis(unidade);
        if (visiveis < 0) return "letra";
        return visiveis > 0 ? "" : "branco";
    }
    function _unidadeSeparadorValida(unidade) { return _motivoUnidadeInvalida(unidade) === ""; }
    // Símbolos visíveis de uma unidade válida (no mínimo 1).
    function _visiveisDaUnidade(unidade) { return Math.max(1, _contarVisiveis(unidade)); }
    // Menor e maior quantidade de repetições que geram uma linha válida.
    function _limitesQuantidadeSeparador(unidade) {
        return {
            min: Math.max(1, Math.ceil(SEPARADOR_VISIVEIS_MINIMO / _visiveisDaUnidade(unidade))),
            max: Math.max(1, Math.floor(LARGURA_SAIDA_MAXIMA / unidade.length))
        };
    }
    function _quantidadeSeparadorValida(unidade, quantidade, padrao) {
        var lim = _limitesQuantidadeSeparador(unidade);
        var q = Math.floor(Number(quantidade));
        if (!(q >= 1)) q = padrao;
        if (q < lim.min) q = lim.min;
        if (q > lim.max) q = lim.max;
        return q;
    }
    // Linha do separador: a unidade repetida "quantidade" vezes, sem espaços nas
    // pontas. Devolve "" se a unidade for inválida. A quantidade é ajustada à faixa
    // que gera uma linha válida.
    function _montarSeparador(unidade, quantidade) {
        if (!_unidadeSeparadorValida(unidade)) return "";
        var q = _quantidadeSeparadorValida(unidade, quantidade, LARGURA_SAIDA_PADRAO);
        return _repetir(unidade, q).replace(/^ +| +$/g, "");
    }
    // Configuração completa e válida a partir de qualquer objeto (por exemplo, o
    // que veio do navegador): o que faltar ou estiver errado volta ao padrão.
    function _normalizarSeparadores(cfg) {
        var c = cfg && typeof cfg === "object" ? cfg : {};
        function posicao(p, pd) {
            var o = p && typeof p === "object" ? p : {};
            var unidade = _unidadeSeparadorValida(o.unidade) ? o.unidade : pd.unidade;
            // Sem quantidade válida: a do padrão, se a unidade for a do padrão; senão,
            // a que completa LARGURA_SAIDA_PADRAO caracteres com a unidade escolhida.
            var qtdPadrao = unidade === pd.unidade ? pd.quantidade
                : Math.ceil(LARGURA_SAIDA_PADRAO / unidade.length);
            return {
                ligado: typeof o.ligado === "boolean" ? o.ligado : pd.ligado,
                unidade: unidade,
                quantidade: _quantidadeSeparadorValida(unidade, o.quantidade, qtdPadrao)
            };
        }
        return {
            ativo: typeof c.ativo === "boolean" ? c.ativo : SEPARADORES_PADRAO.ativo,
            pedidos: posicao(c.pedidos, SEPARADORES_PADRAO.pedidos),
            vendedor: posicao(c.vendedor, SEPARADORES_PADRAO.vendedor)
        };
    }
    // As duas linhas prontas para usar na saída ("" = sem separador naquele lugar).
    function _linhasSeparadoras(cfg) {
        var n = _normalizarSeparadores(cfg);
        return {
            pedidos:  n.ativo && n.pedidos.ligado  ? _montarSeparador(n.pedidos.unidade,  n.pedidos.quantidade)  : "",
            vendedor: n.ativo && n.vendedor.ligado ? _montarSeparador(n.vendedor.unidade, n.vendedor.quantidade) : ""
        };
    }
    // Linha de separador recebida de fora: indefinida = padrão; "" = desligado;
    // texto que não vale como separador volta ao padrão.
    function _linhaSeparadoraOuPadrao(v, padrao) {
        if (v === undefined || v === null) return padrao;
        var t = String(v).replace(/^\s+|\s+$/g, "");
        if (t === "") return "";
        return _ehLinhaSeparadora(t) ? t : padrao;
    }
    // Cabeçalho de seção: termina com ":" ("Vendedor 1:", "CLIENTE A:" ou
    // "6 - VENDEDOR A:"). Vale mesmo quando começa com número: o número do
    // cabeçalho não é o valor de um pedido.
    function _ehCabecalhoSecao(linha) {
        var t = String(linha == null ? "" : linha).trim();
        return t.length > 0 && t.charAt(t.length - 1) === ":";
    }
    // Linha de pedido: começa com o valor (um dígito) e não é cabeçalho de seção.
    function _ehLinhaPedido(linha) {
        var t = String(linha == null ? "" : linha).trim();
        if (!t.length || _ehCabecalhoSecao(t)) return false;
        var c = t.charCodeAt(0);
        return c >= 48 && c <= 57;
    }
    // Largura de um texto em colunas, como a caixa de texto o mostra: o TAB avança
    // até a próxima coluna múltipla de 8; os demais caracteres ocupam uma coluna.
    function _larguraVisual(txt) {
        var t = String(txt == null ? "" : txt), col = 0;
        for (var i = 0; i < t.length; i++) {
            if (t.charAt(i) === "\t") col = col + 8 - (col % 8);
            else col++;
        }
        return col;
    }
    function _terminaComBarra(t) { return /\|\s*$/.test(String(t == null ? "" : t)); }

    // Quebra UM pedido que passa da largura: a primeira linha leva o valor, a
    // forma de pagamento e ao menos o primeiro código; os demais códigos seguem
    // enquanto couberem, e o resto vai para linhas de continuação iniciadas por
    // "+ ". Um código com preço ("2994(R$34,62)") nunca é partido. Pedido sem
    // códigos, com [NAO ENCONTRADO] ou com mais de um grupo de códigos não é quebrado.
    function _quebrarUmPedido(linha, largura) {
        if (_larguraVisual(linha) <= largura) return [linha];
        var sep = _separarResultadoDaLinha(linha);
        if (sep.marcador || sep.grupos.length !== 1 || !sep.base) return [linha];
        var toks = sep.grupos[0].texto.split(" ").filter(function(t) { return t.length > 0; });
        if (!toks.length) return [linha];
        var ligacao = linha.indexOf("\t") !== -1 ? "\t" : " ";
        var atual = sep.base + ligacao + toks[0];
        var larg = _larguraVisual(atual);
        var res = [];
        for (var i = 1; i < toks.length; i++) {
            var w = _larguraVisual(toks[i]);
            if (larg + 1 + w <= largura) {
                atual += " " + toks[i];
                larg += 1 + w;
            } else {
                res.push(atual);
                atual = "+ " + toks[i];
                larg = 2 + w;
            }
        }
        res.push(atual);
        return res;
    }
    // Quebra uma linha de pedido em várias linhas de, no máximo, "largura" colunas
    // (largura ≤ 0 = sem quebra). Para "A | B", cada parte é quebrada sozinha e o
    // " |" fica no fim da última linha da parte. Só pedidos são quebrados: títulos
    // e textos livres ficam como estão. A quebra só vale se juntar as linhas de
    // volta (_juntarLinhasQuebradas) reproduz exatamente o pedido: com espaços
    // irregulares, campos vazios ou texto depois dos códigos, o pedido fica numa
    // linha só, em vez de ter o conteúdo reordenado.
    function _quebrarLinhaPedido(linha, largura) {
        var txt = String(linha == null ? "" : linha);
        var lg = Math.floor(Number(largura));
        if (!(lg > 0) || !_ehLinhaPedido(txt) || _larguraVisual(txt) <= lg) return [txt];
        var partes = _dividirPedidosDaLinha(txt);
        var res = [];
        if (partes.length < 2) {
            res = _quebrarUmPedido(txt, lg);
        } else {
            partes.forEach(function(p, i) {
                var ultima = i === partes.length - 1;
                var sub = _quebrarUmPedido(p, ultima ? lg : lg - 2);
                if (!ultima) sub[sub.length - 1] += " |";
                sub.forEach(function(s) { res.push(s); });
            });
        }
        if (res.length < 2) return [txt];
        var volta = _juntarLinhasQuebradas(res).linhas;
        return (volta.length === 1 && volta[0] === txt.replace(/\s+$/, "")) ? res : [txt];
    }
    // Desfaz a quebra de _quebrarLinhaPedido (saída colada de volta):
    //   - linha iniciada por "+ " cujo resto são só códigos volta para o fim do
    //     pedido anterior (que precisa terminar com um código);
    //   - pedido terminado em "|" junta com o pedido da linha seguinte.
    // Qualquer outra linha fica como está. Devolve { linhas, origem }, onde
    // origem[i] é o índice, na lista recebida, da primeira linha de linhas[i].
    function _juntarLinhasQuebradas(linhas) {
        var res = [], origem = [];
        (linhas || []).forEach(function(l, i) {
            var txt = String(l == null ? "" : l);
            var n = res.length;
            if (n) {
                var ant = res[n - 1], t = txt.trim();
                if (t.indexOf("+ ") === 0 && _ehLinhaPedido(ant) && !_terminaComBarra(ant)) {
                    var resto = t.slice(2), barra = _terminaComBarra(resto);
                    if (barra) resto = resto.replace(/\s*\|\s*$/, "");
                    var toksAnt = ant.trim().split(/\s+/);
                    if (_lerGrupoCodigos(resto) && _lerTokenCodigo(toksAnt[toksAnt.length - 1])) {
                        res[n - 1] = ant.replace(/\s+$/, "") + " " + resto.trim() + (barra ? " |" : "");
                        return;
                    }
                }
                if (_ehLinhaPedido(ant) && _terminaComBarra(ant) && _ehLinhaPedido(t)) {
                    res[n - 1] = ant.replace(/\s+$/, "") + " " + t;
                    return;
                }
            }
            res.push(txt);
            origem.push(i);
        });
        return { linhas: res, origem: origem };
    }
    // Lê uma lista colada (a entrada do Modo Automático ou uma saída anterior):
    // primeiro descarta as linhas separadoras, depois desfaz a quebra de linhas.
    // Esta é a ÚNICA ordem usada em todo o sistema (leitura da entrada e
    // formatação da saída), para uma linha "+ ..." ou um pedido terminado em "|"
    // separado do vizinho por um separador ser tratado igual nos dois lados.
    function _juntarLinhasDaEntrada(linhas) {
        return _juntarLinhasQuebradas((linhas || []).filter(function(txt) {
            return !_ehLinhaSeparadora(txt);
        })).linhas;
    }
    // Formata a saída do Modo Automático. "largura" indefinida = 36 colunas;
    // 0 (ou inválida) = sem quebra de linha. Os separadores não dependem da largura.
    // "separadores" ({ pedidos, vendedor }, normalmente de _linhasSeparadoras)
    // traz as linhas a usar; indefinido = os separadores padrão, e "" em uma das
    // posições = sem separador ali.
    //   1. descarta os separadores antigos (de qualquer modelo: ver
    //      _ehLinhaSeparadora) e desfaz a quebra de linhas
    //      (_juntarLinhasDaEntrada, nesta ordem);
    //   2. entre dois pedidos do mesmo vendedor (a próxima linha não vazia também
    //      é pedido) põe a linha de "pedidos" (padrão "▒");
    //   3. no fim de cada vendedor que tenha pedido (última linha não vazia antes
    //      do próximo cabeçalho ou do fim da lista) põe a linha de "vendedor"
    //      (padrão "↑↓"); as linhas em branco que sobravam entre esse fecho e o
    //      próximo cabeçalho são descartadas, e as do fim da lista ficam depois
    //      dele. Sem a linha do vendedor, fica uma única linha em branco entre
    //      os vendedores;
    //   4. quebra os pedidos que passam da largura.
    // Textos livres, cabeçalhos e linhas em branco do meio ficam como estão. A
    // função é idempotente: aplicada à própria saída, devolve a mesma saída.
    function _comSeparadoresDePedidos(linhas, largura, separadores) {
        var larg = (largura === undefined || largura === null) ? LARGURA_SAIDA_PADRAO : Math.floor(Number(largura));
        if (!(larg > 0)) larg = 0;
        if (larg > LARGURA_SAIDA_MAXIMA) larg = LARGURA_SAIDA_MAXIMA;
        var seps = separadores && typeof separadores === "object" ? separadores : {};
        var sepPedidos  = _linhaSeparadoraOuPadrao(seps.pedidos,  SEPARADOR_PEDIDOS);
        var sepVendedor = _linhaSeparadoraOuPadrao(seps.vendedor, SEPARADOR_VENDEDOR);

        var out = _juntarLinhasDaEntrada(linhas);
        // b = em branco, h = cabeçalho, p = pedido, t = texto livre
        var tipo = out.map(function(txt) {
            if (!txt.trim()) return "b";
            if (_ehCabecalhoSecao(txt)) return "h";
            return _ehLinhaPedido(txt) ? "p" : "t";
        });
        var n = out.length, res = [], ini = 0;
        while (ini < n) {
            var fim = ini + 1;
            while (fim < n && tipo[fim] !== "h") fim++;
            var temPedido = false, ultimo = -1, k, m;
            for (k = ini; k < fim; k++) {
                if (tipo[k] === "p") temPedido = true;
                if (tipo[k] !== "b") ultimo = k;
            }
            for (k = ini; k < fim; k++) {
                res.push(out[k]);
                if (tipo[k] === "p") {
                    var j = k + 1;
                    while (j < fim && tipo[j] === "b") j++;
                    if (sepPedidos && j < fim && tipo[j] === "p") res.push(sepPedidos);
                }
                if (temPedido && k === ultimo) {
                    if (sepVendedor) res.push(sepVendedor);
                    else if (fim < n) res.push("");
                    if (fim === n) {
                        for (m = k + 1; m < fim; m++) res.push(out[m]);
                    }
                    break;
                }
            }
            ini = fim;
        }
        var final = [];
        res.forEach(function(txt) {
            _quebrarLinhaPedido(txt, larg).forEach(function(s) { final.push(s); });
        });
        return final;
    }

    // Separa uma linha (um pedido) em: base (valor + forma de pagamento), os
    // grupos de códigos de um resultado anterior e o marcador [NAO ENCONTRADO].
    // Com TAB (formato da saída do sistema): cada campo depois do primeiro que
    // só tenha códigos é um grupo. Sem TAB: os tokens finais só contam como
    // códigos se algum deles tiver "*" ou "(R$" (evita confundir "3" de uma
    // descrição com um código).
    function _separarResultadoDaLinha(linha) {
        var t = String(linha == null ? "" : linha).replace(/\s+$/, "");
        var marcador = false;
        var grupos = [];
        var base;
        if (t.indexOf("\t") !== -1) {
            var campos = t.split("\t");
            var baseCampos = [campos[0]];
            for (var i = 1; i < campos.length; i++) {
                var c = campos[i].trim();
                if (!c) continue;
                if (c.toUpperCase() === _MARCADOR_NAO_ENCONTRADO) { marcador = true; continue; }
                var g = _lerGrupoCodigos(c);
                if (g) grupos.push({ texto: c.split(/\s+/).join(" "), itens: g });
                else baseCampos.push(c);
            }
            base = baseCampos.join("\t");
        } else {
            if (t.toUpperCase().slice(-_MARCADOR_NAO_ENCONTRADO.length) === _MARCADOR_NAO_ENCONTRADO) {
                marcador = true;
                t = t.slice(0, -_MARCADOR_NAO_ENCONTRADO.length).replace(/\s+$/, "");
            }
            var re = /\S+/g, m, toks = [];
            while ((m = re.exec(t)) !== null) toks.push({ txt: m[0], pos: m.index });
            var inicio = toks.length;
            while (inicio > 1 && _lerTokenCodigo(toks[inicio - 1].txt)) inicio--;
            var comMarca = false;
            for (var k = inicio; k < toks.length; k++) {
                if (toks[k].txt.indexOf("*") !== -1 || toks[k].txt.indexOf("(R$") !== -1) { comMarca = true; break; }
            }
            if (inicio < toks.length && comMarca) {
                var finais = toks.slice(inicio).map(function(x) { return x.txt; });
                grupos.push({ texto: finais.join(" "), itens: finais.map(_lerTokenCodigo) });
                base = t.slice(0, toks[inicio].pos).replace(/\s+$/, "");
            } else {
                base = t;
            }
        }
        return { base: base, grupos: grupos, marcador: marcador };
    }

    // Confere se um grupo de códigos ainda cabe no estoque, somando o que as
    // linhas anteriores já usaram ("usos"). buscarItem(cod) devolve o item do
    // banco (com .codigo e .estoque) ou null. Piso: estoque de parada do código
    // (se houver) ou "pisoPadrao" (0 = nunca negativo). Com "valor", confere
    // também que a soma dos preços informados não ficou abaixo do pedido.
    // Retorna { ok:true, consumo:[{item, qtd}] } ou { ok:false, motivo, cod }.
    function _conferirGrupoNoEstoque(grupo, buscarItem, usos, estoqueParadaPorCod, pisoPadrao, valor) {
        if (!grupo || !grupo.length) return { ok: false, motivo: "vazio", cod: null };
        var porCod = {}, ordem = [], soma = 0, todosComPreco = true;
        for (var i = 0; i < grupo.length; i++) {
            var g = grupo[i];
            var item = buscarItem ? buscarItem(g.cod) : null;
            if (!item) return { ok: false, motivo: "inexistente", cod: g.cod };
            var k = String(item.codigo);
            if (!porCod[k]) { porCod[k] = { item: item, qtd: 0 }; ordem.push(k); }
            porCod[k].qtd += g.qtd;
            if (g.preco == null) todosComPreco = false; else soma += g.preco * g.qtd;
        }
        for (var j = 0; j < ordem.length; j++) {
            var p = porCod[ordem[j]];
            if (p.qtd > _qtdMaximaDisponivel(p.item, usos || {}, estoqueParadaPorCod || null, pisoPadrao)) {
                return { ok: false, motivo: "estoque", cod: ordem[j] };
            }
        }
        if (typeof valor === "number" && valor > 0 && todosComPreco && soma < valor - FLOAT_EPS) {
            return { ok: false, motivo: "soma", cod: null };
        }
        return { ok: true, consumo: ordem.map(function(k2) { return porCod[k2]; }) };
    }

    // ── _paradaParaConferencia ────────────────────────────────────────────────
    // Estoque de parada da lista personalizada indexado pelo código do item COMO
    // A CONFERÊNCIA O ENXERGA: buscarItem(codigo) devolve o item do catálogo ou do
    // pool, cujo código pode ter zeros à esquerda diferentes do digitado na lista
    // ("2080" x "02080"). _qtdMaximaDisponivel procura o limite pelo código do
    // item; com a chave errada o estoque de parada era ignorado. A primeira
    // ocorrência de cada produto vale, inclusive a que não tem estoque de parada
    // (mesma regra do pool da busca). Código que não existe é ignorado.
    function _paradaParaConferencia(lista, buscarItem) {
        var saida = Object.create(null), vistos = Object.create(null);
        if (!Array.isArray(lista) || typeof buscarItem !== "function") return saida;
        for (var i = 0; i < lista.length; i++) {
            var lp = lista[i];
            if (!lp) continue;
            var item = buscarItem(lp.codigo);
            if (!item) continue;
            var chave = String(item.codigo);
            if (vistos[chave]) continue;
            vistos[chave] = true;
            var p = lp.estoqueParada;
            if (p == null || p === "") continue;
            p = Number(p);
            if (Number.isFinite(p) && p >= 0) saida[chave] = p;
        }
        return saida;
    }

    // ── _diffTermosFaltantes ──────────────────────────────────────────────────
    // Subtração O(termos) usando um Set já calculado — evita re-varrer _itens.
    function _diffTermosFaltantes(termos, encontradosSet) {
        if (!encontradosSet) return termos;
        return termos.filter(function(t) { return !encontradosSet.has(t); });
    }

    // ── _itemBateAlgumTermo ───────────────────────────────────────────────────
    // Verdadeiro se o item bate com qualquer termo (union search).
    function _itemBateAlgumTermo(it, termos) {
        for (var i = 0; i < termos.length; i++) {
            var t = termos[i];
            if (it._descUp.indexOf(t) !== -1 || it._codUp.indexOf(t) !== -1 || it._barUp.indexOf(t) !== -1) {
                return true;
            }
        }
        return false;
    }

    // ── _termosSemMatch ───────────────────────────────────────────────────────
    // Quais termos não têm nenhum item correspondente em itensArr.
    // Aceita itensArr explícito (testes) ou faz fallback para o global _itens.
    function _termosSemMatch(termos, itensArr) {
        /* global _itens */
        var catalogo = itensArr != null ? itensArr
                     : (typeof _itens !== "undefined" ? _itens : []);
        return termos.filter(function(termo) {
            for (var i = 0; i < catalogo.length; i++) {
                var it = catalogo[i];
                if (it._descUp.indexOf(termo) !== -1 || it._codUp.indexOf(termo) !== -1 || it._barUp.indexOf(termo) !== -1) {
                    return false;
                }
            }
            return true;
        });
    }

    // ── encontrarGruposAsync ──────────────────────────────────────────────────
    // Combinações de 2-3 itens DISTINTOS que somam ao valor-alvo (modo Agrupar).
    // Algoritmo restaurado da versão anterior comprovadamente estável (ver
    // changelog v1.3.0): pares e triplas com índices estritamente crescentes
    // (a<b / a<b<c — nunca repete o mesmo conjunto de itens em ordem
    // diferente), rodando em UM ÚNICO setTimeout (sem chunking multi-fase).
    // gen: objeto { valor: number } — incrementar cancela resultado tardio.
    // onStatus: callback opcional (msg) para atualizar UI sem referência a DOM.
    // cfg (opcional, 6º parâmetro): { estoqueMinimo, proibidosEmbutidos, proibidosExtra, maxResultados }
    //   - estoqueMinimo: piso de estoque que cada item candidato deve respeitar (default 0)
    //   - proibidosEmbutidos/proibidosExtra: listas repassadas para _ehProibidoCliente
    //   - maxResultados: quantos grupos retornar no máximo (default 20)
    function encontrarGruposAsync(itens, valor, onDone, gen, onStatus, cfg) {
        if (!itens || !itens.length || !valor || valor <= 0) { if (onDone) onDone([]); return; }
        cfg = cfg || {};
        var estoqueMinimo      = typeof cfg.estoqueMinimo   === "number" ? cfg.estoqueMinimo   : 0;
        var proibidosEmbutidos = cfg.proibidosEmbutidos != null ? cfg.proibidosEmbutidos : null;
        var proibidosExtra     = cfg.proibidosExtra     != null ? cfg.proibidosExtra     : null;
        var maxResultados      = typeof cfg.maxResultados === "number" ? cfg.maxResultados : 20;
        var minhaGen = gen ? gen.valor++ : null; // guarda geração atual antes de incrementar

        var alvoMin = valor;
        var alvoMax = valor + FAIXA_COMBINAR;
        var EPS     = FLOAT_EPS;

        setTimeout(function() {
            // Descarta resultado obsoleto: uma busca mais nova já foi disparada
            // enquanto esta esperava o setTimeout (gen.valor mudou nesse meio-tempo).
            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) { return; }
            if (onStatus) onStatus("Calculando combinações...");

            // Candidatos: preço válido dentro da faixa, não usado, estoque mínimo
            // respeitado e não proibido — tudo filtrado ANTES de montar pares/triplas.
            var cands = itens.filter(function(it) {
                var p = Number(it.preco || 0);
                if (!(p > PRECO_SENTINEL_ZERADO && p <= alvoMax + EPS && !it.usado)) return false;
                // Cada item entra uma vez: precisa de 1 unidade ACIMA do mínimo.
                if (_qtdMaximaDisponivel(it, null, null, estoqueMinimo) < 1) return false;
                if (_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra)) return false;
                return true;
            });
            // Teto de candidatos (mantém a ordem de entrada como prioridade) e
            // ordenação por preço — permite achar por busca binária, para cada
            // item-base, os parceiros MAIS PRÓXIMOS do alvo, em vez de varrer
            // todas as combinações.
            if (cands.length > MAX_CANDIDATOS_GRUPOS) cands = cands.slice(0, MAX_CANDIDATOS_GRUPOS);
            cands.sort(function(x, y) { return Number(x.preco) - Number(y.preco); });
            var n = cands.length;
            var precos = new Array(n);
            for (var _pi = 0; _pi < n; _pi++) precos[_pi] = Number(cands[_pi].preco);

            // Primeiro índice >= inicio com preço >= minimo (precos é crescente).
            function _primeiroIndiceAPartir(inicio, minimo) {
                var lo = inicio, hi = n;
                while (lo < hi) {
                    var mid = (lo + hi) >> 1;
                    if (precos[mid] < minimo - EPS) lo = mid + 1; else hi = mid;
                }
                return lo;
            }

            // CORREÇÃO (v1.5.0): antes os laços PARAVAM ao juntar LIMITE grupos
            // — guardavam os primeiros pares encontrados na ordem da lista (por
            // estoque), não os mais próximos, e só depois ordenavam. Um par
            // exato que não estivesse entre os primeiros nunca era visto, e a
            // tela mostrava "+R$ 1,00" mesmo existindo soma exata. Agora todas
            // as bases são examinadas; para cada base entram só os
            // PARCEIROS_POR_BASE parceiros mais próximos (busca binária), e a
            // coleção é podada pelos melhores — custo O(n² log n) limitado.
            var LIMITE = Math.max(maxResultados, 30);
            var coletados = [];
            var piorAceito = Infinity; // diff do pior grupo mantido após uma poda
            function _registrar(indices, soma) {
                var diff = +(soma - valor).toFixed(2);
                if (diff > piorAceito) return;
                coletados.push({ indices: indices, soma: +soma.toFixed(2), diff: diff });
                if (coletados.length >= LIMITE * 8) _podar();
            }
            function _comparar(x, y) {
                return (x.diff - y.diff) || (x.indices.length - y.indices.length);
            }
            function _podar() {
                coletados.sort(_comparar);
                coletados.length = LIMITE * 2;
                piorAceito = coletados[coletados.length - 1].diff;
            }

            // ── Pares (a < b): cada conjunto {A,B} é gerado uma única vez. ──
            for (var a = 0; a + 1 < n; a++) {
                var pa = precos[a];
                if (pa + precos[a + 1] > alvoMax + EPS) break; // menor par possível já estoura
                var b = _primeiroIndiceAPartir(a + 1, alvoMin - pa);
                for (var tb = 0; b < n && tb < PARCEIROS_POR_BASE; b++, tb++) {
                    var soma2 = pa + precos[b];
                    if (soma2 > alvoMax + EPS) break;
                    _registrar([a, b], soma2);
                }
            }

            // ── Triplas (a < b < c), mesma estratégia. ──
            for (var a2 = 0; a2 + 2 < n; a2++) {
                var pa2 = precos[a2];
                if (pa2 + precos[a2 + 1] + precos[a2 + 2] > alvoMax + EPS) break;
                for (var b2 = a2 + 1; b2 + 1 < n; b2++) {
                    var ab2 = pa2 + precos[b2];
                    if (ab2 + precos[b2 + 1] > alvoMax + EPS) break;
                    var c2 = _primeiroIndiceAPartir(b2 + 1, alvoMin - ab2);
                    for (var tc = 0; c2 < n && tc < PARCEIROS_POR_BASE; c2++, tc++) {
                        var soma3 = ab2 + precos[c2];
                        if (soma3 > alvoMax + EPS) break;
                        _registrar([a2, b2, c2], soma3);
                    }
                }
            }

            // Melhores primeiro: menor diferença; empate -> menos itens.
            coletados.sort(_comparar);

            // ── Deduplicação por assinatura (códigos ordenados) ───────────────
            // Trava extra para itens repetidos na entrada com o mesmo código.
            var vistos       = Object.create(null);
            var gruposUnicos = [];
            for (var gi = 0; gi < coletados.length && gruposUnicos.length < maxResultados; gi++) {
                var grupoItens = coletados[gi].indices.map(function(i) { return cands[i]; });
                var cods = grupoItens.map(function(it) { return String(it.codigo); });
                if (new Set(cods).size !== cods.length) continue; // mesmo código duas vezes no grupo
                var assinatura = cods.slice().sort().join("|");
                if (vistos[assinatura]) continue;
                vistos[assinatura] = true;
                gruposUnicos.push({ itens: grupoItens, soma: coletados[gi].soma, diff: coletados[gi].diff });
            }

            if (onStatus) onStatus("");

            var resultado = gruposUnicos;
            if (onDone) onDone(resultado);
        }, 0);
    }

    // ── encontrarCombinacoesComRepeticaoAsync ─────────────────────────────────
    // Modo Combinar: mesmo item pode aparecer múltiplas vezes (qtd×item).
    // gen: objeto { valor: number } — incrementar cancela resultado tardio.
    // onStatus: callback opcional (msg) em vez de document.getElementById.
    function encontrarCombinacoesComRepeticaoAsync(itens, valor, onDone, cfg) {
        cfg = cfg || {};
        var estoqueMinimo   = typeof cfg.estoqueMinimo   === "number" ? cfg.estoqueMinimo   : 0;
        var proibidosEmbutidos = cfg.proibidosEmbutidos != null ? cfg.proibidosEmbutidos : null;
        var proibidosExtra     = cfg.proibidosExtra     != null ? cfg.proibidosExtra     : null;
        var maxResultados   = typeof cfg.maxResultados   === "number" ? cfg.maxResultados   : MAX_COMBINAR_RESULTADOS;
        var faixaCombinar   = typeof cfg.faixaCombinar   === "number" ? cfg.faixaCombinar   : FAIXA_COMBINAR;
        var precoSentinel   = typeof cfg.precoSentinel   === "number" ? cfg.precoSentinel   : PRECO_SENTINEL_ZERADO;
        var onStatus        = typeof cfg.onStatus        === "function" ? cfg.onStatus      : null;
        var gen             = cfg.gen || null;
        var minhaGen        = gen ? gen.valor++ : null;

        if (!itens || !itens.length || !valor || valor <= 0) { if (onDone) onDone([]); return; }
        if (onStatus) onStatus("Calculando...");

        var pool = itens.filter(function(it) {
            return Number(it.preco || 0) > precoSentinel && Number(it.estoque || 0) > 0 && !it.usado
                && !_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra);
        });

        var usosSimulados = {};
        var resultados    = [];
        var vistas        = Object.create(null); // assinaturas já exibidas
        var excluidos     = Object.create(null); // códigos retirados após repetir combinação
        var tentativas    = 0;

        function _buscarProxima() {
            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) return;
            if (resultados.length >= maxResultados) { _entregar(); return; }

            if (++tentativas > maxResultados * 3) { _entregar(); return; }
            var poolAtual = pool.filter(function(it) {
                if (excluidos[it.codigo]) return false;
                return (Number(it.estoque || 0) - (usosSimulados[it.codigo] || 0) - estoqueMinimo) > 0;
            });
            if (!poolAtual.length) { _entregar(); return; }

            // _autoEncontrarMelhorComRepeticao JÁ soma FAIXA_COMBINAR ao alvo; o 3º
            // parâmetro é só a folga EXTRA. Antes passávamos a faixa inteira aqui,
            // e o Combinar aceitava até +R$80 (40 + 40) em vez dos +R$40 prometidos.
            var folgaExtra = Math.max(0, faixaCombinar - FAIXA_COMBINAR);
            var resultado = _autoEncontrarMelhorComRepeticao(poolAtual, valor, folgaExtra, usosSimulados, null, estoqueMinimo);
            if (!resultado || !resultado.itens || !resultado.itens.length) { _entregar(); return; }
            // Trava final: nunca abaixo do valor nem acima de valor + faixa.
            var somaRes = Number(resultado.soma);
            if (!(somaRes >= valor - FLOAT_EPS && somaRes <= valor + faixaCombinar + FLOAT_EPS)) { _entregar(); return; }

            resultado.itens.forEach(function(it) {
                usosSimulados[it.codigo] = (usosSimulados[it.codigo] || 0) + 1;
            });
            // Mesma combinação de antes (o estoque permitia repetir): não vira
            // outro card idêntico — tira esses itens das próximas buscas para
            // aparecer uma alternativa diferente.
            var assinatura = resultado.itens.map(function(it) { return String(it.codigo); }).sort().join("|");
            if (vistas[assinatura]) {
                resultado.itens.forEach(function(it) { excluidos[it.codigo] = true; });
                setTimeout(_buscarProxima, 0);
                return;
            }
            vistas[assinatura] = true;
            resultados.push(resultado);
            setTimeout(_buscarProxima, 0);
        }

        function _entregar() {
            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) return;
            if (onStatus) {
                var n = resultados.length;
                onStatus(n === 1 ? "1 combinação encontrada" : (n > 1 ? n + " combinações encontradas" : ""));
            }
            if (onDone) onDone(resultados);
        }

        setTimeout(_buscarProxima, 0);
    }

    // ── _normalizarListaProibidos ────────────────────────────────────────────
    // Formato ACEITO da lista de palavras proibidas: um termo por linha, em
    // maiúsculas, sem espaços sobrando, sem vazios e sem repetidos. Aceita
    // qualquer coisa colada pelo usuário e converte para esse formato:
    //   - separadores: quebra de linha, vírgula, ponto e vírgula, "|", tab;
    //   - vírgula ENTRE DÍGITOS é decimal e não separa ("RACAO 1,5KG");
    //   - lista JSON colada (["A","B"]) ou array já pronto;
    //   - aspas/colchetes soltos nas pontas de cada termo são removidos;
    //   - espaços internos repetidos viram um só.
    // Retorna { termos, duplicados, texto, alterado }:
    //   texto    = termos.join("\n") (o formato aceito);
    //   alterado = a entrada (texto) não estava no formato aceito.
    // Usada pelo navegador (campo de Configurações) e pelo servidor
    // (POST /api/config e config.json), garantindo a mesma regra nos dois.
    function _normalizarListaProibidos(entrada) {
        var PROTEGE_DECIMAL = "@@VIRGULA_DECIMAL@@";
        var brutos = null;
        var original = "";
        if (Array.isArray(entrada)) {
            brutos = entrada.map(function(t) { return String(t == null ? "" : t); });
            original = null; // array não tem "formato de texto" a comparar
        } else {
            original = String(entrada == null ? "" : entrada);
            var txt = original;
            if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1);
            txt = txt.trim();
            if (txt.charAt(0) === "[") {
                try {
                    var arr = JSON.parse(txt);
                    if (Array.isArray(arr)) brutos = arr.map(function(t) { return String(t == null ? "" : t); });
                } catch (_) { /* não era JSON válido: segue como texto */ }
            }
            if (!brutos) {
                txt = txt.replace(/(\d),(\d)/g, "$1" + PROTEGE_DECIMAL + "$2");
                brutos = txt.split(/[\r\n;|\t,]+/).map(function(t) {
                    return t.split(PROTEGE_DECIMAL).join(",");
                });
            }
        }
        var termos = [];
        var vistos = Object.create(null);
        var duplicados = 0;
        for (var i = 0; i < brutos.length; i++) {
            var t = brutos[i]
                .replace(/^[\s"'`\[\]]+|[\s"'`\[\]]+$/g, "")
                .replace(/\s+/g, " ")
                .toUpperCase();
            if (!t) continue;
            if (vistos[t]) { duplicados++; continue; }
            vistos[t] = true;
            termos.push(t);
        }
        var texto = termos.join("\n");
        var alterado = original === null
            ? false
            : original.replace(/\r\n?/g, "\n").trim() !== texto;
        return { termos: termos, duplicados: duplicados, texto: texto, alterado: alterado };
    }

    // ── API pública ───────────────────────────────────────────────────────────
    return {
        // Constantes
        FLOAT_EPS              : FLOAT_EPS,
        FAIXA_COMBINAR         : FAIXA_COMBINAR,
        FAIXA_EXCEDENTE_LP     : FAIXA_EXCEDENTE_LP,
        PRECO_SENTINEL_ZERADO  : PRECO_SENTINEL_ZERADO,
        MAX_COMBINAR_RESULTADOS: MAX_COMBINAR_RESULTADOS,
        SEPARADOR_PEDIDOS      : SEPARADOR_PEDIDOS,
        SEPARADOR_VENDEDOR     : SEPARADOR_VENDEDOR,
        SEPARADORES_PADRAO     : SEPARADORES_PADRAO,
        SEPARADOR_UNIDADE_MAXIMA: SEPARADOR_UNIDADE_MAXIMA,
        LARGURA_SAIDA_MAXIMA   : LARGURA_SAIDA_MAXIMA,
        SEPARADORES_MODELOS    : SEPARADORES_MODELOS,
        _unidadeSeparadorValida: _unidadeSeparadorValida,
        _montarSeparador       : _montarSeparador,
        _normalizarSeparadores : _normalizarSeparadores,
        _linhasSeparadoras     : _linhasSeparadoras,
        _limitesQuantidadeSeparador: _limitesQuantidadeSeparador,
        LARGURA_SAIDA_PADRAO   : LARGURA_SAIDA_PADRAO,
        // Funções puras de estoque
        _qtdMaximaDisponivel               : _qtdMaximaDisponivel,
        _grupoRespeitaLimites              : _grupoRespeitaLimites,
        _autoEncontrarMelhor               : _autoEncontrarMelhor,
        _autoEncontrarMelhorComRepeticao   : _autoEncontrarMelhorComRepeticao,
        _ehProibidoCliente                 : _ehProibidoCliente,
        _validarResultadoPadrao            : _validarResultadoPadrao,
        _validarResultadoLista             : _validarResultadoLista,
        _formatarCodigosCompactado         : _formatarCodigosCompactado,
        _diffTermosFaltantes               : _diffTermosFaltantes,
        _itemBateAlgumTermo                : _itemBateAlgumTermo,
        _termosSemMatch                    : _termosSemMatch,
        _normalizarListaProibidos          : _normalizarListaProibidos,
        _valorMonetario                    : _valorMonetario,
        _lerTokenCodigo                    : _lerTokenCodigo,
        _lerGrupoCodigos                   : _lerGrupoCodigos,
        _dividirPedidosDaLinha             : _dividirPedidosDaLinha,
        _separarResultadoDaLinha           : _separarResultadoDaLinha,
        _ehLinhaSeparadora                 : _ehLinhaSeparadora,
        _contarVisiveis                    : _contarVisiveis,
        _motivoUnidadeInvalida             : _motivoUnidadeInvalida,
        _comSeparadoresDePedidos           : _comSeparadoresDePedidos,
        _larguraVisual                     : _larguraVisual,
        _quebrarLinhaPedido                : _quebrarLinhaPedido,
        _juntarLinhasQuebradas             : _juntarLinhasQuebradas,
        _juntarLinhasDaEntrada             : _juntarLinhasDaEntrada,
        _ehLinhaPedido                     : _ehLinhaPedido,
        _ehCabecalhoSecao                  : _ehCabecalhoSecao,
        _conferirGrupoNoEstoque            : _conferirGrupoNoEstoque,
        _paradaParaConferencia             : _paradaParaConferencia,
        // Funções assíncronas de busca
        encontrarGruposAsync                        : encontrarGruposAsync,
        encontrarCombinacoesComRepeticaoAsync        : encontrarCombinacoesComRepeticaoAsync
    };
}));