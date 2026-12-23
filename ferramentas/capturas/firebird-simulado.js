/**
 * firebird-simulado.js
 *
 * @author Ruda Gabriel
 * @version 1.0.1
 * @changelog
 *   1.0.1 - 2026-12-23 - Responde à contagem da coluna de inativos.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * Carregado com "node -r": troca o módulo node-firebird por um banco de exemplo, com
 * produtos genéricos (PRODUTO A, PRODUTO B...) e preços fictícios, no mesmo formato de
 * resposta do Firebird. Não abre conexão nenhuma e nunca grava nada. Só serve para
 * mostrar a tela com dados neutros; não faz parte do sistema da loja.
 */
'use strict';
const Module = require('node:module');

const linha = (codigo, estoque, preco, custo, descricao) => ({
    CODIGO: codigo, DESCRICAO: descricao, ESTOQUE: estoque, PRECO: preco,
    CUSTO: custo, CUSTOCOMPR: custo, CODBARRAS: '', ULTIMAVENDA: null, ATIVO: null
});
// Atenção: o capturas.js só aceita descrições no formato "PRODUTO [A-H] NNNN" (barreira que impede capturar dados reais).
// Se mudar o padrão aqui, ajuste a expressão regular de conferirDadosDeExemplo() lá.
const DESCR = ['PRODUTO A', 'PRODUTO B', 'PRODUTO C', 'PRODUTO D', 'PRODUTO E', 'PRODUTO F', 'PRODUTO G', 'PRODUTO H'];
const base = [
    ['2770', 20, 12.00, 8.90], ['2994', 20, 40.00, 31.47], ['8702', 20, 210.00, 186.90], ['8051', 20, 3.00, 2.08],
    ['9250', 20, 4.50, 3.38], ['1234', 20, 12.00, 9.09], ['5678', 20, 6.00, 5.00], ['3301', 14, 25.00, 18.20],
    ['4410', 9, 55.00, 40.10], ['6120', 31, 9.90, 7.00], ['7745', 6, 89.90, 64.00], ['1502', 48, 2.50, 1.60],
    ['2088', 12, 18.00, 13.40], ['3977', 5, 120.00, 88.00], ['5231', 27, 7.50, 5.40], ['6604', 18, 33.00, 24.30],
];
const linhas = base.map((b, i) => linha(b[0], b[1], b[2], b[3], DESCR[i % DESCR.length] + ' ' + b[0]));
const semZeros = c => String(c == null ? '' : c).replace(/^0+(?=.)/, '');

const firebirdFalso = {
    ISOLATION_READ_UNCOMMITTED: 1,
    ISOLATION_READ_COMMITTED: 2,
    attach(opts, cb) {
        const db = {
            detach() {},
            transaction(iso, cbTx) {
                cbTx(null, {
                    rollback(cbR) { if (cbR) cbR(); },
                    query(sql, params, cbQ) {
                        setImmediate(() => {
                            if (sql.includes('RDB$RELATIONS')) return cbQ(null, [{ T: 'ESTOQUE' }]);
                            if (sql.includes('RDB$RELATION_FIELDS')) {
                                return cbQ(null, ['CODIGO', 'DESCRICAO', 'QTD_ATUAL', 'PRECO', 'CUSTOCOMPR', 'ATIVO'].map(c => ({ C: c })));
                            }
                            if (sql.includes('GROUP BY')) return cbQ(null, [{ V: null, N: linhas.length }]);
                            if (sql.includes('SELECT FIRST')) {
                                return cbQ(null, linhas.filter(l => l.ESTOQUE > 0));
                            }
                            if (sql.includes(' IN (')) {
                                const pedidos = (params || []).map(semZeros);
                                return cbQ(null, linhas.filter(l => pedidos.includes(semZeros(l.CODIGO))));
                            }
                            cbQ(new Error('SQL inesperado na validação: ' + sql));
                        });
                    }
                });
            }
        };
        setImmediate(() => cb(null, db));
    }
};

const requireOriginal = Module.prototype.require;
Module.prototype.require = function (id) {
    if (id === 'node-firebird') return firebirdFalso;
    return requireOriginal.apply(this, arguments);
};
