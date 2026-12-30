"use strict";

/**
 * consulta-estoque.js
 *
 * @author Ruda Gabriel
 *
 * @version 5.83.0
 * @changelog
 *   5.83.0 - 2026-12-30 - Leitura por foto: a folha deitada ou de cabeça para
 *     baixo aparece e é lida em pé.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * Servidor de relatório de estoque disponível (Firebird + Node.js).
 * Projeto autônomo: não depende de nenhum outro programa ou projeto.
 * Lê config.json (chaves principais): appName, fbHost, fbPort, fdbPath, fbUser,
 * fbPassword, portaEstoque, estoqueMinimo, margemCusto, maxItens e proibidos.
 * As demais chaves (fbHostFixo e outras) estão descritas no README.
 * Porta padrão: 7888 (configurável via config.json → portaEstoque)
 *
 * Para iniciar:
 *   node consulta-estoque.js
 *   Acesse: http://localhost:7888
 */

// ─────────────────────────────────────────────────────────────────────────────
// DEPENDÊNCIAS
// ─────────────────────────────────────────────────────────────────────────────
// Executado direto (node consulta-estoque.js) → sobe o servidor. Importado via
// require() (testes) → só expõe os helpers puros, sem abrir porta, sem
// conectar no banco e sem encerrar o processo por falta do node-firebird.
const EXECUCAO_DIRETA = require.main === module;

let Firebird = null;
try {
    Firebird = require("node-firebird");
} catch (e) {
    if (EXECUCAO_DIRETA) {
        process.stderr.write(
            "[ERRO FATAL] Módulo 'node-firebird' não instalado.\n" +
            "Execute no terminal: npm install node-firebird\n"
        );
        process.exit(1);
    }
}

const fs   = require("fs");
const path = require("path");
const http = require("http");

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTES
// ─────────────────────────────────────────────────────────────────────────────
// Pasta dos dados (config.json, usados, lista personalizada): a do script ou,
// no executável, a do próprio .exe — o conteúdo embutido é somente leitura.
const PASTA_DADOS = __dirname;
const CONFIG_PATH = path.join(PASTA_DADOS, "config.json");
const USADOS_PATH = path.join(PASTA_DADOS, "usados-estoque.json");
const LISTA_PERSONALIZADA_PATH = path.join(PASTA_DADOS, "lista-personalizada.json");
const ANO_ATUAL   = new Date().getFullYear();
const MAX_ITENS   = 2000;
const LIMITE_SESSAO_BUSCA = 1000; // itens por "sessão" de busca estendida (Modo Automático) — evita travar o navegador
// ── Teto configurável de itens carregados do banco ───────────────────────────
// Era 5000. Elevado para 20000 na v5.23.0 porque o gargalo que justificava o
// teto baixo foi removido: até então a tabela era montada inteira num único
// innerHTML, e o custo medido por linha é ~435 bytes de HTML e ~20 nós de DOM
// — ou seja, 5000 itens = ~2 MB de HTML e ~100.000 nós DE UMA VEZ, a cada
// filtro/ordenação, o que congela um PC de loja por vários segundos.
// Com a renderização incremental (ver _renderLote no client-side), o DOM passa
// a receber apenas o lote visível (120–300 linhas), então o custo de render
// deixou de crescer com maxItens.
//
// Por que 20000 e não "ilimitado": o que ainda cresce linearmente é a MEMÓRIA
// do array _itens no navegador (~1 KB/item ≈ 20 MB em 20000) e o custo O(n) de
// cada filtro/ordenação, que roda a cada busca. 20000 mantém o filtro na casa
// de poucas dezenas de ms mesmo em máquina fraca; acima disso a digitação
// começa a engasgar de novo, agora por um motivo diferente (CPU, não DOM), que
// só uma indexação server-side resolveria de verdade.
const MAX_ITENS_TETO      = 20000;
const SQL_LIMIT_BRUTO     = 200000; // teto do SELECT FIRST — muito acima do maxItens configurável (máx MAX_ITENS_TETO)
                                     // pra garantir que o banco devolva o catálogo inteiro de uma vez
// CONEXAO_TIMEOUT_MS — ACHADO (2026-08-29, caso real de produção): apesar do
// nome, este teto NUNCA cobriu só o Firebird.attach() — o Promise.race
// engloba o attach() E TUDO que roda dentro do callback dele (detecção de
// tabela, a query principal, a consulta dedicada da lista personalizada).
// Num ambiente real (Firebird remoto por rede local, tabela ESTOQUE com 93
// colunas), attach() + detecção + a query principal levaram ~15-16s juntos —
// bem em cima do teto antigo (15000ms), fazendo o race "vencer" por uma
// fração de segundo e declarar "Timeout ao conectar" mesmo com o banco
// respondendo normalmente, só que devagar. O carregamento REAL terminava
// ~1s depois em background (best-effort, ver comentário mais abaixo), mas o
// usuário via um erro de conexão falso e um scan de rede desnecessário.
// Subido para 60s — ainda finito (nunca trava _loadLock pra sempre num host
// genuinely inacessível), com folga real para bancos/redes lentos.
const CONEXAO_TIMEOUT_MS  = 60000;
// LP_QUERY_TIMEOUT_MS — teto de CADA lote da consulta dedicada da lista
// personalizada (ver carregarItens() → bloco da lista personalizada,
// abaixo). Antes era 15000ms fixo e inline — curto demais no mesmo ambiente
// lento acima: a consulta dedicada chegou a estourar esse teto sozinha
// (mesmo sendo uma busca por código, tipicamente rápida), derrubando TODA a
// reconciliação da lista personalizada numa única tacada (rLp.e setado =
// _lpEstoquesReais fica vazio = todo código aparece como "não existe mais
// no banco", mesmo existindo). Subido para 45s, com folga generosa sobre o
// que já foi observado necessário para a query principal (bem maior) nesse
// mesmo ambiente.
const LP_QUERY_TIMEOUT_MS = 45000;

// ─────────────────────────────────────────────────────────────────────────────
// UTILITÁRIOS
// ─────────────────────────────────────────────────────────────────────────────
function p2(n) { return String(n).padStart(2, "0"); }

// ── COLUNA ATIVO — FONTE ÚNICA DA REGRA DE "INATIVO" ────────────────────────
// Usada em dois lugares (carregarItens(): whereAtivo da query principal E
// reconciliação da consulta dedicada da lista personalizada, rLp) — mantida
// aqui, uma única vez, para as duas nunca divergirem silenciosamente se o
// critério for ajustado no futuro (bastaria editar esta lista).
// Blacklist (não whitelist) de propósito: exclui só quem bate EXATAMENTE com
// um destes marcadores comuns de ERP para produto cancelado/descontinuado —
// nunca perde item com ATIVO = 'T', 'A', '1', 'Y' ou qualquer outro valor
// válido que o banco use para "ativo".
// Exceção, decidida por banco: nas colunas ATIVO/ATIVADO há ERP em que 1 marca o
// produto INATIVO (0 ou nulo = ativo) e outro em que 1 marca o ativo. Por isso o
// "1" só entra na lista quando a própria coluna mostra isso
// (ver _marcadoresInativos).
const ATIVO_VALORES_INATIVOS = ["N", "I", "X", "F"];
const COLUNAS_ATIVO_COM_NUMERO = ["ATIVO", "ATIVADO"];
const PRAZO_CONTAGEM_ATIVO_MS = 10000;
// Última regra detectada com sucesso, por banco: se a contagem falhar numa
// recarga, o produto inativo não volta às sugestões.
const _marcadoresPorBanco = new Map();

// _valorColunaIndicaInativo: true SOMENTE quando o valor (já em texto, TRIM
// aplicado aqui de novo por segurança mesmo a query já fazendo TRIM) bate
// exatamente com um marcador da blacklist. NULL/undefined/qualquer outro
// valor => false (ativo) — nunca bloqueia por engano quando o dado é
// ausente ou desconhecido.
function _valorColunaIndicaInativo(valorRaw, marcadores) {
    if (valorRaw == null) return false;
    return (marcadores || ATIVO_VALORES_INATIVOS).indexOf(String(valorRaw).trim()) !== -1;
}

// _marcadoresInativos: recebe a contagem por valor da coluna de status
// ([{V, N}]) e devolve os marcadores de inativo deste banco. O "1" só é
// inativo se a coluna tiver apenas nulo, vazio, 0 e 1 E os ativos (nulo, vazio
// ou 0) forem maioria. Em qualquer dúvida, fica a lista padrão.
function _marcadoresInativos(coluna, contagem) {
    const padrao = ATIVO_VALORES_INATIVOS;
    if (COLUNAS_ATIVO_COM_NUMERO.indexOf(coluna) === -1 || !Array.isArray(contagem)) return padrao;
    let zeros = 0;
    let uns = 0;
    const textosDeUm = [];
    for (const linha of contagem) {
        const v = linha && linha.V != null ? String(linha.V).trim() : "";
        const n = Number(linha && linha.N);
        if (!Number.isFinite(n) || n < 0) return padrao;
        if (v === "" || /^0(\.0+)?$/.test(v)) zeros += n;
        else if (/^1(\.0+)?$/.test(v)) { uns += n; textosDeUm.push(v); }
        else return padrao;
    }
    return uns > 0 && zeros > uns ? padrao.concat(textosDeUm) : padrao;
}

function _montarSqlContagemAtivo(nomTabela, cols) {
    const ex = _expressoesSql(cols);
    // Só os produtos com estoque: cadastros antigos e zerados não pesam na regra.
    return "SELECT " + ex.ativo + " AS V, COUNT(*) AS N FROM " + nomTabela + " p WHERE " + ex.est + " > 0 GROUP BY 1";
}

// ─────────────────────────────────────────────────────────────────────────────
// VALIDAÇÃO DE IDENTIFICADOR SQL (defesa em profundidade)
// Nomes de tabela/coluna usados nas queries vêm de introspecção do schema
// (RDB$RELATIONS / RDB$RELATION_FIELDS, ver camposTabela()/listarTabelas()),
// nunca de entrada HTTP — não é injeção de SQL no sentido clássico. Ainda
// assim, o Firebird permite identificadores delimitados (aspas duplas) que
// podem conter praticamente qualquer caractere, incluindo aspas e operadores
// SQL. Um identificador "exótico" desses (legado, criado por outra ferramenta)
// interpolado sem filtro na string SQL poderia gerar uma query malformada ou,
// em tese, alterar sua semântica. Esta função restringe o que é aceito ao
// formato de identificador Firebird não-delimitado padrão — a imensa maioria
// dos bancos reais — e qualquer nome fora desse formato é tratado como
// "coluna/tabela não encontrada" em vez de ser interpolado cegamente.
const _IDENTIFICADOR_SQL_RE = /^[A-Z_][A-Z0-9_$]{0,62}$/;
function identificadorSqlValido(nome) {
    return typeof nome === "string" && _IDENTIFICADOR_SQL_RE.test(nome);
}

// nivel: 'info' (default, stdout) | 'erro' (stderr — convenção Unix, permite
// redirecionar/monitorar erros separadamente do log normal, ex:
// `node consulta-estoque.js 2>erros.log`). Retrocompatível: chamadas
// existentes sem o 2º argumento continuam indo para stdout como sempre.
// Importado como módulo (testes), o log fica mudo para não poluir a saída —
// CONSULTA_ESTOQUE_LOG=1 reativa quando for preciso depurar um teste.
const _LOG_SILENCIOSO = !EXECUCAO_DIRETA && process.env.CONSULTA_ESTOQUE_LOG !== "1";

// "1 item", "2 itens": quantidade com a palavra no singular ou no plural.
function _qtd(n, um, varios) { return n + " " + (n === 1 ? um : varios); }

function logTs(msg, nivel) {
    if (_LOG_SILENCIOSO) return;
    const d = new Date();
    const hora = "[" + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()) + "] ";
    const linha = hora + String(msg) + "\n";
    if (nivel === "erro") process.stderr.write(linha);
    else process.stdout.write(linha);
}
// Atalho semântico para logTs(msg, "erro") — usar ao logar falhas reais.
function logErro(msg) { logTs(msg, "erro"); }

// NOTA (achado #1 da revisão 2026-07-11): idêntica a esc() (linha ~2796, dentro
// do <script> client-side). Não são duplicação por descuido — escH() roda no
// processo Node (server-side) e esc() roda no browser; sem bundler/import entre
// os dois runtimes, cada lado precisa da própria cópia. Se corrigir um bug de
// escaping aqui, replicar em esc() também.
function escH(s) {
    return String(s == null ? "" : s)
        .replace(/&/g,  "&amp;")
        .replace(/</g,  "&lt;")
        .replace(/>/g,  "&gt;")
        .replace(/"/g,  "&quot;")
        .replace(/'/g,  "&#39;");
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────
// ── I/O de JSON persistido (config, usados, lista personalizada) ────────────
// Parse tolerante: tenta o JSON como está e só aplica a correção legada de
// "número com zero à esquerda" (ex.: "fbPort": 03050, inválido em JSON) se o
// original falhar. Aplicar a regex sempre corrompia valores de TEXTO válidos
// (ex.: senha "abc:0123" virava "abc: 123").
function _parseJsonTolerante(raw) {
    const semBom = String(raw).replace(/^\uFEFF/, "");
    try {
        return JSON.parse(semBom);
    } catch (errOriginal) {
        try {
            return JSON.parse(semBom.replace(/:\s*0+(\d)/g, ": $1"));
        } catch (_) {
            throw errOriginal; // reporta o erro do JSON original, não o da tentativa de correção
        }
    }
}

// Lê um JSON persistido. Retorna undefined se o arquivo não existe. Se existe
// mas está corrompido, preserva uma cópia (*.corrompido-<timestamp>) ANTES de
// devolver undefined — sem isso a próxima gravação sobrescreveria o arquivo e
// o dado original (ex.: todos os "usados") se perderia sem rastro.
function _lerJsonPersistido(caminho, rotulo) {
    let raw;
    try {
        raw = fs.readFileSync(caminho, "utf8");
    } catch (e) {
        if (e.code !== "ENOENT") logErro("ERRO ao ler " + rotulo + " (" + caminho + "): " + e.message);
        return undefined;
    }
    try {
        return _parseJsonTolerante(raw);
    } catch (e) {
        const copia = caminho + ".corrompido-" + Date.now();
        try { fs.copyFileSync(caminho, copia); } catch (_) { /* melhor esforço */ }
        logErro("ERRO: " + rotulo + " corrompido (" + e.message + ") — cópia preservada em " + copia +
                "; seguindo com valores vazios/padrão.");
        return undefined;
    }
}

// Gravação atômica síncrona: escreve num temporário e renomeia por cima, de
// modo que uma queda no meio nunca deixa o arquivo final pela metade. Se o
// rename falhar (Windows: arquivo travado por antivírus/indexador), cai para a
// gravação direta — pior que atômico, mas melhor que perder a alteração.
function _gravarJsonAtomicoSync(caminho, dados) {
    const conteudo = JSON.stringify(dados, null, 2);
    const tmp = caminho + ".tmp-sync";
    fs.writeFileSync(tmp, conteudo, "utf8");
    try {
        fs.renameSync(tmp, caminho);
    } catch (_) {
        fs.writeFileSync(caminho, conteudo, "utf8");
        try { fs.unlinkSync(tmp); } catch (__) { /* melhor esforço */ }
    }
}

// Gravador assíncrono com debounce e serializado: nunca há duas gravações do
// mesmo arquivo ao mesmo tempo (antes, dois fs.writeFile concorrentes podiam
// intercalar bytes). descarregarSync() garante a última alteração no
// encerramento do processo (antes, um Ctrl+C dentro da janela de debounce
// perdia a marcação de "usado" recém-feita).
function _criarGravadorJson(caminho, rotulo, obterDados, debounceMs) {
    let timer    = null;
    let gravando = false;
    let pendente = false;

    function concluir(e) {
        gravando = false;
        if (e) logErro("AVISO " + rotulo + ": falha ao gravar " + caminho + ": " + e.message);
        if (pendente) { pendente = false; gravarAgora(); }
    }

    function gravarAgora() {
        timer = null;
        if (gravando) { pendente = true; return; }
        let conteudo;
        try {
            conteudo = JSON.stringify(obterDados(), null, 2);
        } catch (e) {
            logErro("AVISO " + rotulo + ": falha ao serializar: " + e.message);
            return;
        }
        gravando = true;
        const tmp = caminho + ".tmp";
        fs.writeFile(tmp, conteudo, "utf8", errEscrita => {
            if (errEscrita) { concluir(errEscrita); return; }
            fs.rename(tmp, caminho, errRename => {
                if (!errRename) { concluir(null); return; }
                fs.writeFile(caminho, conteudo, "utf8", errDireto => {
                    fs.unlink(tmp, () => {});
                    concluir(errDireto);
                });
            });
        });
    }

    return {
        agendar() {
            clearTimeout(timer);
            timer = setTimeout(gravarAgora, debounceMs);
        },
        descarregarSync() {
            if (!timer && !gravando && !pendente) return;
            clearTimeout(timer);
            timer = null;
            pendente = false;
            try {
                _gravarJsonAtomicoSync(caminho, obterDados());
            } catch (e) {
                logErro("ERRO " + rotulo + ": falha na gravação final: " + e.message);
            }
        }
    };
}

// Lê config.json para MERGE na gravação (preserva campos de outros módulos).
// Antes, um config.json com zero à esquerda (aceito no boot, mas não aqui)
// virava {} e a gravação apagava todos os outros campos do arquivo.
function _lerConfigParaMerge() {
    const atual = _lerJsonPersistido(CONFIG_PATH, "config.json");
    return (atual && typeof atual === "object" && !Array.isArray(atual)) ? atual : {};
}

let cfg = {};
{
    const lido = _lerJsonPersistido(CONFIG_PATH, "config.json");
    if (lido && typeof lido === "object" && !Array.isArray(lido)) {
        cfg = lido;
    } else {
        logTs("AVISO: config.json inválido ou ausente — usando padrões.");
    }
}

const APP_NAME  = (cfg.appName && String(cfg.appName).trim())
    ? String(cfg.appName).trim()
    : "Consulta de Estoque";

// Proibidos embutidos: VAZIO no padrão de fábrica. Termos proibidos são
// configuração de cada loja e ficam em config.json ("proibidos"), editáveis
// em Configurações > Palavras Proibidas. Mantido como ponto de extensão para
// distribuições que queiram embutir uma lista fixa.
const PROIBIDOS_EMBUTIDOS = [];

const PROIBIDOS = (() => {
    // Merge: embutidos + os do config.json (se houver), sem duplicatas
    const base = new Set(PROIBIDOS_EMBUTIDOS.map(p => p.toUpperCase().trim()));
    if (Array.isArray(cfg.proibidos)) {
        cfg.proibidos.forEach(p => { const s = String(p).toUpperCase().trim(); if (s) base.add(s); });
    }
    return [...base];
})();

// ─── Regex pré-compilada dos proibidos (criada UMA vez no startup) ────────────
// Substitui o loop some()+indexOf() chamado em cada uma das ~200k linhas brutas.
// Cada termo é escapado para uso seguro como literal na expressão regular.
const _PROIBIDOS_RE = (() => {
    if (!PROIBIDOS.length) return null;
    try {
        const escaped = PROIBIDOS
            .filter(p => p && p.length > 0)
            .map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        return new RegExp(escaped.join("|"));
    } catch (e) {
        logTs("AVISO: falha ao compilar regex de proibidos — usando fallback indexOf. " + e.message);
        return null; // ehProibido() usará indexOf como fallback
    }
})();

// Faixas de porta — fonte única, usada no boot E na validação de POST /api/config
// (antes o boot aceitava 1025–65534 e a API 1024–65534; a porta do Firebird
// ainda exigia >= 1024 na API, recusando portas válidas configuradas no banco).
const PORTA_HTTP_MIN = 1024;
const PORTA_MAX      = 65535;
function _portaValida(p, minimo) {
    return Number.isInteger(p) && p >= minimo && p <= PORTA_MAX;
}

const PORTA = (() => {
    const p = parseInt(cfg.portaEstoque || cfg.portaConsulta || "0", 10);
    return _portaValida(p, PORTA_HTTP_MIN) ? p : 7888;
})();

// ─────────────────────────────────────────────────────────────────────────────
// VALORES-PADRÃO (fonte única) — achado #A da revisão 2026-08-06: antes os
// mesmos valores (host, porta, caminho do FDB, usuário, senha, estoqueMinimo,
// maxItens...) estavam duplicados em 3 pontos independentes do arquivo
// (detectarFdb(), inicialização de _cfgVivo e o bloco "defaults" devolvido por
// GET /api/config) — mudar um default exigia lembrar de editar os outros dois,
// e diferenças entre eles já causaram o placeholder da UI ("masterkey") ficar
// diferente do valor realmente aplicado em runtime. Centralizado aqui: qualquer
// mudança de default futura é feita em UM único lugar.
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULTS = Object.freeze({
    fbHost:        "127.0.0.1",
    fbPort:        3050,
    fdbPath:       "C:\\Dados\\BANCO.FDB",
    fbUser:        "SYSDBA",
    fbPassword:    "masterkey",
    portaEstoque:  7888,
    appName:       "Consulta de Estoque",
    estoqueMinimo: 5,
    margemCusto:   10,
    maxItens:      MAX_ITENS
});

// Acréscimo (%) sobre o custo de compra, usado no Modo Automático quando o valor de
// referência é o custo de compra. Número de 0 a 100 com até 2 casas decimais
// (o texto aceita vírgula). Devolve null se não for válido (vazio, letra, negativo,
// acima de 100, infinito ou "0x10").
const MARGEM_CUSTO_MAXIMA = 100;
function _normalizarMargemCusto(v) {
    let n;
    if (typeof v === "number") n = v;
    else if (typeof v === "string") {
        const t = v.trim();
        if (!/^\d{1,3}([.,]\d{1,6})?$/.test(t)) return null;
        n = Number(t.replace(",", "."));
    } else return null;
    if (!Number.isFinite(n) || n < 0 || n > MARGEM_CUSTO_MAXIMA) return null;
    return Math.round(n * 100) / 100;
}

// ─────────────────────────────────────────────────────────────────────────────
// DETECÇÃO DO FDB
// A rede vem primeiro: (1) configuração do próprio ERP (.ini e atalhos, desta
// máquina e da rede), (2) servidores da rede (nome, configurado, "SERVIDOR" e
// varredura pela porta 3050), (3) só por último o Firebird desta máquina.
// O resultado é salvo no config.json para o próximo início ser direto.
// Detalhes em autoDetectarBanco() mais abaixo.
// ─────────────────────────────────────────────────────────────────────────────
const net = require("net");

function detectarFdb() {
    // config.json prevalece: é a memória da última descoberta bem-sucedida.
    if (cfg.fbHost && String(cfg.fbHost).trim()) {
        const host   = String(cfg.fbHost).trim();
        const dbPath = cfg.fdbPath && String(cfg.fdbPath).trim()
            ? String(cfg.fdbPath).trim()
            : DEFAULTS.fdbPath;
        logTs("FDB via config.json: " + host + ":" + dbPath);
        return { host, dbPath };
    }

    // Nenhuma fonte definida: usa o padrão e deixa a busca automática (que roda
    // em segundo plano, sem travar o início) procurar o banco, primeiro na rede.
    // Ela atualiza _cfgVivo e grava o config.json quando encontra.
    const dbPath = DEFAULTS.fdbPath;
    const host   = DEFAULTS.fbHost;
    logTs("FDB sem config.json \u2014 usando padr\u00e3o: " + host + ":" + dbPath + " (se a conex\u00e3o falhar, a busca autom\u00e1tica procura o banco)");
    return { host, dbPath };
}

// Verifica se uma porta TCP está aberta num host, com timeout curto
function _portaAberta(host, porta, timeoutMs) {
    return new Promise(function(resolve) {
        const sock = new net.Socket();
        var done = false;
        const fim = function(ok) {
            if (done) return;
            done = true;
            sock.destroy();
            resolve(ok);
        };
        sock.setTimeout(timeoutMs || 400);
        sock.once("connect", function() { fim(true); });
        sock.once("timeout", function() { fim(false); });
        sock.once("error",   function() { fim(false); });
        sock.connect(porta, host);
    });
}

// ── Descoberta automática do banco ──────────────────────────────────────────
// Objetivo: achar sozinho ONDE está o banco do ERP (qual servidor e
// qual caminho do .FDB) e conectar, sem o usuário editar nada. Uma combinação
// host+caminho só é adotada quando o banco ABRE (attach real) E tem a tabela de
// produtos (detectarTabelaProduto) — nunca um Firebird que só tem a porta
// aberta, nem bancos do próprio Firebird (security3.fdb, employee.fdb...).

// Puro: bases /24 das interfaces IPv4 úteis, em ordem de preferência. Ignora
// interfaces internas e loopback. Ordem: LAN privada (192.168 > 10 >
// 172.16-31), Tailscale/CGNAT (100.64/10), outras e, por último, link-local
// 169.254.x.x — o endereço que o Windows usa quando dois PCs são ligados
// DIRETO por cabo, sem roteador (pode ser justamente o servidor).
function _classificarRedes(ifaces) {
    const vistas = new Set();
    const lista = [];
    for (const nome of Object.keys(ifaces || {})) {
        for (const iface of (ifaces[nome] || [])) {
            if (!iface || iface.internal) continue;
            if (!(iface.family === "IPv4" || iface.family === 4)) continue;
            const p = String(iface.address || "").split(".").map(Number);
            if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) continue;
            if (p[0] === 127 || p[0] === 0) continue;
            const base = p[0] + "." + p[1] + "." + p[2];
            if (vistas.has(base)) continue;
            vistas.add(base);
            let prio = 4;
            if (p[0] === 192 && p[1] === 168) prio = 0;
            else if (p[0] === 10) prio = 1;
            else if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) prio = 2;
            else if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) prio = 3;
            else if (p[0] === 169 && p[1] === 254) prio = 5;
            lista.push({ base, prio });
        }
    }
    lista.sort((a, b) => a.prio - b.prio);
    return lista.map(x => x.base);
}

// Varre uma subnet /24 pela porta do Firebird e devolve os hosts com a porta
// aberta (até `limite`), em lotes de 20 em paralelo (~4 s no pior caso).
async function _escanearSubnet(portaFirebird, base, limite) {
    if (!base) return [];
    limite = limite || 10;
    logTs("Scan de rede: procurando Firebird na subnet " + base + ".0/24 porta " + portaFirebird + "...");
    const LOTE = 20;
    const encontrados = [];
    for (let inicio = 1; inicio <= 254; inicio += LOTE) {
        const hosts = [];
        for (let i = inicio; i < Math.min(inicio + LOTE, 255); i++) hosts.push(base + "." + i);
        const resultados = await Promise.all(hosts.map(h => _portaAberta(h, portaFirebird)));
        for (let i = 0; i < hosts.length; i++) {
            if (resultados[i]) {
                logTs("Firebird encontrado: " + hosts[i] + ":" + portaFirebird);
                encontrados.push(hosts[i]);
                if (encontrados.length >= limite) return encontrados;
            }
        }
    }
    return encontrados;
}

// Puro e testável: devolve o primeiro host da lista em que `probe(host)` for
// verdadeiro (o banco abriu de fato), ou null.
async function _primeiroHostQueAbre(hosts, probe) {
    for (const h of (hosts || [])) {
        let ok = false;
        try { ok = await probe(h); } catch (_) { ok = false; }
        if (ok) return h;
    }
    return null;
}

// Puro e testável: tenta as combinações {host, caminho} em ordem e devolve a
// primeira em que `probe(host, caminho)` resolver { ok: true }, mais a lista
// de falhas (para o diagnóstico final). Respeita um prazo total.
async function _primeiraCombinacaoQueAbre(combos, probe, prazoMs) {
    const limite = Date.now() + (prazoMs || 90000);
    const falhas = [];
    const inacessiveis = new Set();
    for (const c of (combos || [])) {
        if (Date.now() > limite) break;
        // Servidor que não respondeu na porta ou que recusou o usuário/senha: o
        // usuário/senha não dependem do caminho, então nenhum outro vai funcionar.
        if (inacessiveis.has(c.host)) continue;
        let r = null;
        try { r = await probe(c.host, c.caminho); }
        catch (e) { r = { ok: false, motivo: String((e && e.message) || e) }; }
        if (r && r.ok) return { combo: c, falhas };
        if (r && (r.inacessivel || r.auth)) inacessiveis.add(c.host);
        falhas.push({ host: c.host, caminho: c.caminho, motivo: (r && r.motivo) || "",
                      auth: !!(r && r.auth), inacessivel: !!(r && r.inacessivel) });
    }
    return { combo: null, falhas };
}

// Puro: a mensagem do Firebird é recusa de usuário/senha? Erro de arquivo (I/O,
// CreateFile) nunca é: o caminho citado na mensagem pode ter "senha" ou "login"
// no nome. O que está entre aspas (o caminho) não conta.
function _ehFalhaDeAutenticacao(msg) {
    const m = String(msg == null ? "" : msg);
    if (/i\/o error|createfile/i.test(m)) return false;
    return /password|user name|login|autentica|senha/i.test(m.replace(/"[^"]*"/g, " "));
}

// Tenta abrir o banco `caminho` no `host` e confirma que é um banco do ERP
// (tem a tabela de produtos). Resolve { ok, auth, motivo }; auth=true
// quando o banco existe mas o usuário/senha do Firebird não conferem.
async function _bancoAbreEm(host, caminho) {
    const porta = _cfgVivo ? _cfgVivo.fbPort : 3050;
    let aberta = false;
    try { aberta = await _portaAberta(host, porta, 1500); } catch (_) {}
    if (!aberta) return { ok: false, inacessivel: true, motivo: "servidor n\u00e3o respondeu na porta " + porta };
    return _abrirBancoEValidar(host, caminho);
}

function _abrirBancoEValidar(host, caminho) {
    return new Promise(resolve => {
        const conf = Object.assign({}, _cfgVivo, { fbHost: host, fbPath: caminho });
        let feito = false;
        let dbAberto = null;
        const fim = (r) => {
            if (feito) return;
            feito = true;
            if (dbAberto) { try { dbAberto.detach(() => {}); } catch (_) {} }
            resolve(r);
        };
        const t = setTimeout(() => fim({ ok: false, motivo: "tempo esgotado" }), 15000);
        _conectarFirebird(conf).then(async con => {
            if (!con || con.e || !con.db) {
                clearTimeout(t);
                const msg = String((con && con.e && (con.e.message || con.e)) || "falha ao conectar");
                return fim({ ok: false, auth: _ehFalhaDeAutenticacao(msg), motivo: msg });
            }
            // O prazo já estourou (resultado dado): desfaz a conexão que acabou de abrir.
            if (feito) { try { con.db.detach(() => {}); } catch (_) {} return; }
            dbAberto = con.db;
            let detectado = null;
            try { detectado = await detectarTabelaProduto(con.db); } catch (_) { detectado = null; }
            clearTimeout(t);
            if (detectado) return fim({ ok: true });
            fim({ ok: false, motivo: "o banco abriu, mas n\u00e3o tem a tabela de produtos do ERP" });
        }).catch(e => { clearTimeout(t); fim({ ok: false, motivo: String((e && e.message) || e) }); });
    });
}

// Caminhos possíveis do banco no disco do SERVIDOR (que pode não ser esta
// máquina): o configurado e os `extras` (vindos do .ini do ERP e dos arquivos
// .fdb achados no disco local). Servidores costumam repetir a estrutura em outra
// unidade, então cada extra também é tentado de C: a H:. Não há nomes fixos:
// qualquer arquivo .fdb vale, e só o conteúdo decide (ver _abrirBancoEValidar).
// Tentar um caminho errado num servidor que responde custa milissegundos.
function _caminhosConhecidos(extras) {
    const unidades = ["C", "D", "E", "F", "G", "H"];
    const lista = [_cfgVivo && _cfgVivo.fbPath];
    const base = [];
    for (const e of (extras || [])) { lista.push(e); base.push(e); }
    for (const e of base) {
        const m = /^([A-Za-z]):(\\.+)$/.exec(String(e || "").trim());
        if (!m) continue;
        for (const u of unidades) if (u.toUpperCase() !== m[1].toUpperCase()) lista.push(u + ":" + m[2]);
    }
    // Sem aliases: o banco é sempre um arquivo .fdb.
    const vistos = new Set();
    const out = [];
    for (const c of lista) {
        if (!c || !_ehArquivoFdb(c)) continue;
        const k = String(c).trim().toUpperCase();
        if (!k || vistos.has(k)) continue;
        vistos.add(k);
        out.push(String(c).trim());
        if (out.length >= 300) break;
    }
    return out;
}

// Puro: extrai do texto de um .ini as referências a banco Firebird, no formato
// "C:\pasta\BANCO.FDB" ou "servidor:C:\pasta\BANCO.FDB" (também com porta,
// "servidor/3050:C:\..."), e os hosts declarados em chaves como Servidor=,
// Server=, Host= ou IP=. Independe do formato exato do .ini.
function _extrairBancosDeIni(texto) {
    const bancos = [];
    const hosts = [];
    const vistos = new Set();
    // Linhas gigantes (por exemplo, uma imagem em hexadecimal) não são lidas: a
    // expressão abaixo ficaria lenta nelas. A busca de bancos só roda nas linhas
    // que citam um arquivo .fdb (as demais não podem conter um caminho de banco).
    const linhas = String(texto || "").split(/\r?\n/).filter(l => l.length <= 2000);
    const txt = linhas.join("\n");
    const txtBancos = linhas.filter(l => /\.fdb\b/i.test(l)).join("\n");
    const reBanco = /(?:([A-Za-z0-9][\w.\-]*)(?:\/\d+)?:)?([A-Za-z]:\\[^\r\n"';=|<>]*?\.fdb)\b/gi;
    let m;
    while ((m = reBanco.exec(txtBancos)) !== null) {
        const host = m[1] && m[1].length > 1 ? m[1] : null; // "C" sozinho é unidade, não host
        const caminho = m[2];
        const k = (host || "") + "|" + caminho.toUpperCase();
        if (vistos.has(k)) continue;
        vistos.add(k);
        bancos.push({ host, caminho });
    }
    const reHost = /^\s*(?:servidor|server|host|ip|hostname|ipservidor)\s*=\s*([A-Za-z0-9][\w.\-]*)\s*$/gim;
    while ((m = reHost.exec(txt)) !== null) {
        if (hosts.indexOf(m[1]) === -1) hosts.push(m[1]);
    }
    return { bancos, hosts };
}

// Puro: o texto cita um arquivo de banco (.fdb)? Só esses .ini/.cfg interessam.
function _textoCitaBanco(texto) {
    return /\.fdb\b/i.test(String(texto || ""));
}

// Pasta de rede fora do ar não pode travar a busca: prazo em cada leitura.
async function _iniCitaBanco(arq) {
    try {
        const st = await _comPrazo(fs.promises.stat(arq), 2000, null);
        if (!st || st.size > 64 * 1024) return false;
        const texto = await _comPrazo(fs.promises.readFile(arq, "latin1"), 2000, null);
        return texto != null && _textoCitaBanco(texto);
    } catch (_) { return false; }
}

// Lista as pastas de `raizes` e as subpastas até `maxProf` níveis (padrão 2),
// com teto de pastas e de tempo. Serve para achar os .ini/.cfg do ERP em
// unidades mapeadas e compartilhamentos, sem depender do nome de nenhuma pasta.
// Só lê nomes de pastas: nunca abre nenhum arquivo .fdb.
async function _expandirPastas(raizes, opcoes) {
    opcoes = opcoes || {};
    const maxProf = opcoes.maxProf != null ? opcoes.maxProf : 2;
    const maxPastas = opcoes.maxPastas || 150;
    const prazo = Date.now() + (opcoes.prazoMs || 25000);
    const saida = [];
    const vistas = new Set();
    const fila = [];
    for (const r of (raizes || [])) {
        const k = String(r || "").toUpperCase();
        if (!k || vistas.has(k)) continue;
        vistas.add(k);
        fila.push({ dir: r, prof: 0 });
    }
    while (fila.length && saida.length < maxPastas && Date.now() < prazo) {
        const { dir, prof } = fila.shift();
        saida.push(dir);
        if (prof >= maxProf) continue;
        const ents = await _comPrazo(fs.promises.readdir(dir, { withFileTypes: true }), 4000, null);
        if (!ents) continue;
        for (const e of ents) {
            if (!e.isDirectory() || _PASTAS_IGNORADAS.has(e.name.toLowerCase())) continue;
            const sub = path.join(dir, e.name);
            const k = sub.toUpperCase();
            if (vistas.has(k)) continue;
            vistas.add(k);
            fila.push({ dir: sub, prof: prof + 1 });
        }
    }
    return saida;
}

// Puro: nomes dos compartilhamentos de disco na saída de "net view \\servidor"
// (Windows, em inglês "Disk" ou em português "Disco"). Ignora os administrativos
// (terminados em $), impressoras e a ponte IPC.
function _extrairCompartilhamentos(texto) {
    const nomes = [];
    String(texto || "").split(/\r?\n/).forEach(l => {
        const m = /^(\S.*?)\s{2,}(?:Disk|Disco)\b/i.exec(l);
        if (!m) return;
        const nome = m[1].trim();
        // Nome com caractere inválido (acento lido na página de código errada) fica de fora.
        if (!nome || /\$$/.test(nome) || /\uFFFD/.test(nome) || nomes.indexOf(nome) !== -1) return;
        nomes.push(nome);
    });
    return nomes.slice(0, 20);
}

// Puro: o nome do servidor é seguro para ir a um comando ou a um caminho de rede?
// Só letras, dígitos, ponto, hífen e sublinhado, começando por letra ou dígito.
function _hostValidoParaRede(host) {
    return typeof host === "string" && /^[A-Za-z0-9][\w.\-]*$/.test(host);
}

// Compartilhamentos de disco de um servidor da rede (só Windows; sem janela).
// Falhou ou demorou: lista vazia.
function _compartilhamentosDe(host) {
    return new Promise(resolve => {
        if (process.platform !== "win32" || !_hostValidoParaRede(host)) return resolve([]);
        try {
            const { execFile } = require("child_process");
            execFile("net", ["view", "\\\\" + host], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
                resolve(err ? [] : _extrairCompartilhamentos(stdout));
            });
        } catch (_) { resolve([]); }
    });
}

// Lê os .ini/.cfg/.conf das `pastas` (as achadas no disco local e as da rede,
// já expandidas): o próprio ERP sabe onde está o banco, e essa é a pista mais
// confiável. Só interessa o que cita um arquivo .fdb: os servidores (Host=,
// Servidor= etc.) de um .ini que não cita banco não valem, e o "desktop.ini" do
// Windows não é lido nem ocupa o teto. Há teto de arquivos e de tempo, e nada é
// aberto além de texto pequeno.
async function _lerInisDoErp(pastas, hostDaPasta) {
    const limiteArquivos = 80;
    const prazo = Date.now() + 60000;
    let lidos = 0;
    const vistas = new Set();
    const bancos = [];
    const hosts = [];
    for (const pasta of (pastas || [])) {
        if (Date.now() > prazo || lidos >= limiteArquivos) break;
        const kp = String(pasta).toUpperCase();
        if (vistas.has(kp)) continue;
        vistas.add(kp);
        // Pasta de rede fora do ar não pode travar a busca: prazo em cada leitura.
        const ents = await _comPrazo(fs.promises.readdir(pasta, { withFileTypes: true }), 4000, null);
        if (!ents) continue;
        const origemHost = typeof hostDaPasta === "function" ? hostDaPasta(pasta) : null;
        for (const e of ents) {
            if (!e.isFile() || !/\.(ini|cfg|conf)$/i.test(e.name) || /^desktop\.ini$/i.test(e.name)) continue;
            const arq = path.join(pasta, e.name);
            if (lidos >= limiteArquivos) break;
            lidos++;
            try {
                const st = await _comPrazo(fs.promises.stat(arq), 4000, null);
                if (!st || st.size > 512 * 1024) continue;
                const texto = await _comPrazo(fs.promises.readFile(arq, "latin1"), 4000, null);
                if (texto == null) continue;
                const r = _extrairBancosDeIni(texto);
                for (const b of r.bancos) bancos.push(Object.assign({}, b, { origemHost }));
                const citaBanco = _textoCitaBanco(texto);
                if (citaBanco) for (const h of r.hosts) if (hosts.indexOf(h) === -1) hosts.push(h);
                if (r.bancos.length || (citaBanco && r.hosts.length)) {
                    logTs("Busca: configura\u00e7\u00e3o do ERP lida em " + arq);
                }
            } catch (_) {}
        }
    }
    return { bancos, hosts };
}

// Unidades de disco do Windows que existem (C: a Z:). Fora do Windows, nenhuma.
function _unidadesLocais() {
    if (process.platform !== "win32") return [];
    const out = [];
    for (let c = 67; c <= 90; c++) {
        const raiz = String.fromCharCode(c) + ":\\";
        try { if (fs.existsSync(raiz)) out.push(raiz); } catch (_) {}
    }
    return out;
}

// Unidades onde é seguro procurar: exclui unidades de REDE (abrir um .FDB por
// compartilhamento pode corromper o banco) e de CD/DVD. Consulta o tipo de cada
// unidade uma vez, via PowerShell sem janela; se falhar, usa todas e conta com a
// proteção do próprio Firebird, que recusa abrir arquivos de rede.
function _unidadesLocaisSeguras() {
    return new Promise(resolve => {
        const todas = _unidadesLocais();
        if (process.platform !== "win32" || !todas.length) return resolve(todas);
        try {
            const { execFile } = require("child_process");
            const ps = "Get-CimInstance Win32_LogicalDisk | ForEach-Object { $_.DeviceID + '|' + $_.DriveType }";
            const cod = Buffer.from(ps, "utf16le").toString("base64");
            execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", cod],
                { windowsHide: true, timeout: 10000 }, (err, stdout) => {
                    if (err || !stdout) return resolve(todas);
                    const bloquear = new Set();
                    String(stdout).split(/\r?\n/).forEach(l => {
                        const m = /^([A-Z]):\|(\d+)/i.exec(l.trim());
                        if (m && (m[2] === "4" || m[2] === "5")) bloquear.add(m[1].toUpperCase());
                    });
                    if (bloquear.size) logTs("Busca: unidades de rede/CD ignoradas: " + Array.from(bloquear).join(": ") + ":");
                    resolve(todas.filter(r => !bloquear.has(r.charAt(0).toUpperCase())));
                });
        } catch (_) { resolve(todas); }
    });
}

// Puro: arquivos alterados dentro da janela, do mais recente ao mais antigo.
function _locaisEmUso(detalhes, agora, janelaMs) {
    return (detalhes || [])
        .filter(d => d && Number.isFinite(d.mtime) && agora - d.mtime <= janelaMs)
        .sort((a, b) => b.mtime - a.mtime);
}

// Pastas que nunca têm o banco do ERP (ou são do próprio sistema).
const _PASTAS_IGNORADAS = new Set([
    "windows", "$recycle.bin", "system volume information", "recovery", "perflogs",
    "$windows.~bt", "$windows.~ws", "msocache", "windowsapps", "winsxs",
    "node_modules", ".git", "appdata", "intel", "amd", "nvidia", "examples"
]);
// Bancos do próprio Firebird / de exemplo: nunca são o do ERP.
const _FDB_IGNORADOS = /^(security\d*|employee|help|isc4|mon\$.*)\.fdb$/i;
// Caminhos com indício de cópia ou arquivo morto: ficam por último na ordem de
// preferência (continuam valendo se forem o único banco que abre). Os termos só
// valem como palavra inteira (entre separadores de caminho, ponto, sublinhado,
// hífen, espaço, parênteses, colchetes ou dígitos), para não acertar
// "Restaurante", "Tempero" ou "Copyright".
const _RE_PARECE_COPIA = /(?:^|[\\\/._\s\d()\[\]-])(?:backups?|bkp|c[o\u00f3]pias?|copy|old|antigo|offline|testes?|temp|tmp|restaurad[oa]|restore)(?:$|[\\\/._\s\d()\[\]-])/i;

// Procura arquivos .fdb no disco local, com limites de profundidade,
// quantidade e tempo para não pesar no PC. Qualquer nome vale: não há
// preferência por nome, e quem decide se é o banco do ERP é o conteúdo (tabela
// de produtos, ver detectarTabelaProduto). Pastas com "dados", "banco", "data",
// "fdb", "erp" ou "sistema" no nome são visitadas primeiro. Com `opcoes.pastasIni` (array), anota também
// as pastas cujos .ini/.cfg citam um arquivo .fdb (a configuração do ERP).
// Ordena (ver _compararLocais): sem indício de cópia, com .ini ao lado (o
// "desktop.ini" do Windows não conta) e, por fim, o modificado mais recentemente
// (o banco em uso é alterado o tempo todo). Nesta busca no disco, no máximo 20
// arquivos com indício de cópia entram na lista (os demais são ignorados), para
// que uma pasta de cópias não ocupe o teto de arquivos; os bancos do próprio
// Firebird (security, employee etc.) também são ignorados pelo nome.
async function _buscarArquivosFdbLocais(raizes, opcoes) {
    opcoes = opcoes || {};
    const maxProf = opcoes.maxProf != null ? opcoes.maxProf : 6;
    const maxArq  = opcoes.maxArquivos || 60;
    const maxIni  = opcoes.maxIni != null ? opcoes.maxIni : 600;
    const prazo   = Date.now() + (opcoes.prazoMs || 25000);
    const pastasIni = Array.isArray(opcoes.pastasIni) ? opcoes.pastasIni : null;
    const achados = [];
    let inisLidos = 0;
    let copias = 0; // arquivos com indício de cópia anotados (no máximo 20, para não ocupar o teto)
    const fila = (raizes || []).map(r => ({ dir: r, prof: 0 }));
    const prioritaria = nome => /dados|banco|data|fdb|erp|sistema/i.test(nome);
    while (fila.length && achados.length < maxArq && Date.now() < prazo) {
        const { dir, prof } = fila.shift();
        let ents;
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
        const subPrio = [];
        const subNormal = [];
        const daqui = [];
        const inis = [];
        for (const e of ents) {
            const nome = e.name;
            const caminho = path.join(dir, nome);
            if (e.isFile() && /\.fdb$/i.test(nome)) {
                if (_FDB_IGNORADOS.test(nome)) continue;
                if (_pareceCopia(caminho)) { if (copias >= 20) continue; copias++; }
                let mtime = 0;
                try { mtime = (await fs.promises.stat(caminho)).mtimeMs; } catch (_) {}
                const a = { caminho, nome, mtime, comIni: false };
                achados.push(a);
                daqui.push(a);
                if (achados.length >= maxArq) break;
            } else if (e.isFile() && /\.(ini|cfg|conf)$/i.test(nome) && !/^desktop\.ini$/i.test(nome)) {
                inis.push(caminho);
            } else if (e.isDirectory() && prof < maxProf) {
                if (_PASTAS_IGNORADAS.has(nome.toLowerCase())) continue;
                (prioritaria(nome) ? subPrio : subNormal).push({ dir: caminho, prof: prof + 1 });
            }
        }
        if (inis.length) {
            daqui.forEach(a => { a.comIni = true; });
            if (pastasIni && pastasIni.indexOf(dir) === -1) {
                for (const arq of inis.slice(0, 10)) {
                    if (inisLidos >= maxIni) break;
                    inisLidos++;
                    if (await _iniCitaBanco(arq)) { pastasIni.push(dir); break; }
                }
            }
        }
        fila.unshift(...subPrio);
        fila.push(...subNormal);
    }
    achados.sort(_compararLocais);
    return opcoes.comDetalhes
        ? achados.map(a => ({ caminho: a.caminho, mtime: a.mtime }))
        : achados.map(a => a.caminho);
}

// Puro: o caminho tem indício de cópia ou arquivo morto (backup, cópia, antigo...)?
function _pareceCopia(caminho) {
    let s = String(caminho || "");
    // A pasta temporária do sistema não é indício de cópia: só vale o que vem depois dela.
    try {
        const tmp = String(require("os").tmpdir() || "");
        if (tmp.length > 3 && s.toLowerCase().startsWith(tmp.toLowerCase())) s = s.slice(tmp.length);
    } catch (_) {}
    return _RE_PARECE_COPIA.test(s);
}

// Puro: reordena as combinações { host, caminho } deixando por último as que
// têm indício de cópia ou arquivo morto (backup, cópia, antigo...). A ordem de cada
// grupo é mantida e nenhuma combinação válida é descartada: uma cópia ainda vale se
// for o único banco que abre. Entradas vazias ou inválidas são ignoradas.
function _copiasPorUltimo(combos) {
    if (!Array.isArray(combos)) return [];
    const normais = [], copias = [];
    for (const c of combos) {
        if (!c || !c.host || !c.caminho) continue;
        (_pareceCopia(c.caminho) ? copias : normais).push(c);
    }
    return normais.concat(copias);
}

// Puro: ordem de preferência entre arquivos .fdb locais. Primeiro os que não
// parecem cópia; depois os que têm um .ini/.cfg na mesma pasta (`comIni`); por
// fim o modificado mais recentemente.
function _compararLocais(a, b) {
    const copia = x => (_pareceCopia(x.caminho) ? 1 : 0);
    if (copia(a) !== copia(b)) return copia(a) - copia(b);
    const ini = x => (x.comIni ? 0 : 1);
    if (ini(a) !== ini(b)) return ini(a) - ini(b);
    return (b.mtime || 0) - (a.mtime || 0);
}

// Scan de rede: no máximo UM por vez e com intervalo mínimo entre scans. Antes,
// cada falha de conexão (e o boot sem config.json) disparava um scan de 254
// hosts — dois ou mais podiam rodar em paralelo e brigar pelo fbHost.
const SCAN_INTERVALO_MIN_MS = 5 * 60 * 1000;
let _scanEmAndamento = false;
let _ultimoScanMs    = 0;

// Correção automática do host: a varredura só roda quando o host atual FALHA
// em abrir o banco (ela é chamada a partir das falhas de conexão/carga) e só
// adota um host onde o banco REALMENTE abre (ver autoDetectarBanco). Assim, um
// host que funciona nunca é tocado (sem falha, sem varredura) e um host errado
// é corrigido sozinho. Para travar o host e desligar a correção automática,
// use "fbHostFixo": true no config.json.
function _buscaAutomaticaLiberada(conf) {
    return !(conf && conf.fbHostFixo === true);
}
function _agendarScanRedeSeAuto(motivo) {
    if (!_buscaAutomaticaLiberada(_cfgVivo)) {
        logTs("Host " + _cfgVivo.fbHost + " fixado (fbHostFixo) \u2014 corre\u00e7\u00e3o autom\u00e1tica desligada (" + motivo + ").");
        return;
    }
    _agendarScanRede();
}

function _agendarScanRede() {
    if (_scanEmAndamento) return;
    const agora = Date.now();
    if (_ultimoScanMs && agora - _ultimoScanMs < SCAN_INTERVALO_MIN_MS) return;
    _scanEmAndamento = true;
    _ultimoScanMs    = agora;
    setImmediate(() => {
        autoDetectarBanco()
            .catch(e => logErro("ERRO no scan de rede: " + String((e && e.message) || e)))
            .finally(() => { _scanEmAndamento = false; });
    });
}

// Puro: o caminho é um arquivo de banco Firebird (.fdb, em qualquer caixa e com
// qualquer nome)? Aliases (sem ".fdb") ficam de fora. Não decide se é o banco do
// ERP: isso é o conteúdo que diz (tabela de produtos), ver _abrirBancoEValidar.
function _ehArquivoFdb(caminho) {
    const s = String(caminho || "").trim().replace(/\//g, "\\");
    return /(?:^|[\\:])[^\\:]+\.fdb$/i.test(s);
}

// Puro: nome do servidor de um caminho UNC ("\\SERVIDOR\ERP" → "SERVIDOR").
function _hostDeUnc(unc) {
    const m = /^\\\\([A-Za-z0-9][\w.\-]*)\\/.exec(String(unc || "").trim() + "\\");
    return m ? m[1] : null;
}

// Puro: caminhos UNC citados num atalho (.lnk). O .lnk é
// binário, com os caminhos em ANSI e/ou UTF-16 — procura nos dois.
function _extrairUncDeAtalho(buf) {
    const hosts = [], pastas = [];
    if (!buf || !buf.length) return { hosts, pastas };
    const textos = [Buffer.from(buf).toString("latin1"), Buffer.from(buf).toString("utf16le")];
    const re = /\\\\[A-Za-z0-9][\w.\-]*(?:\\[^\\\x00-\x1f"<>|*?]+)+/g;
    for (const t of textos) {
        let m;
        while ((m = re.exec(t)) !== null) {
            let p = m[0].replace(/\\+$/, "");
            if (/\.[a-z0-9]{2,4}$/i.test(p)) p = p.replace(/\\[^\\]+$/, ""); // tira o .exe
            const h = _hostDeUnc(p);
            if (!h) continue;
            if (hosts.every(x => x.toLowerCase() !== h.toLowerCase())) hosts.push(h);
            if (pastas.every(x => x.toLowerCase() !== p.toLowerCase())) pastas.push(p);
        }
    }
    return { hosts: hosts.slice(0, 10), pastas: pastas.slice(0, 20) };
}

// IPs, nome e "localhost" desta máquina, em minúsculas: nenhum deles conta como
// servidor da rede (o Firebird local é só a última opção).
function _identidadesDestaMaquina() {
    const out = new Set(["127.0.0.1", "localhost", "::1"]);
    try {
        const os = require("os");
        out.add(String(os.hostname() || "").toLowerCase());
        const ifs = os.networkInterfaces();
        for (const n of Object.keys(ifs || {})) for (const i of (ifs[n] || [])) if (i && i.address) out.add(String(i.address).toLowerCase());
    } catch (_) {}
    if (process.env.COMPUTERNAME) out.add(String(process.env.COMPUTERNAME).toLowerCase());
    out.delete("");
    return out;
}

// Pura: o banco configurado foi adotado pela busca automática e é suspeito —
// desta máquina (a meta é a rede) ou um caminho que não é um arquivo .fdb. Nesse
// caso a busca roda de novo ao iniciar, procurando primeiro o servidor da rede.
function _bancoAutoSuspeito(conf, ehLocal) {
    if (!conf || conf.fbHostAuto !== true || conf.fbHostFixo === true) return false;
    const local = typeof ehLocal === "function" ? ehLocal(conf.fbHost)
        : /^(127\.0\.0\.1|localhost|::1)?$/i.test(String(conf.fbHost || "").trim());
    return local || !_ehArquivoFdb(conf.fbPath);
}

// Promessa com prazo (pasta de rede fora do ar não pode travar a busca).
function _comPrazo(promessa, ms, padrao) {
    return new Promise(resolve => {
        let feito = false;
        const t = setTimeout(() => { if (!feito) { feito = true; resolve(padrao); } }, ms);
        Promise.resolve(promessa).then(v => { if (!feito) { feito = true; clearTimeout(t); resolve(v); } },
                                       () => { if (!feito) { feito = true; clearTimeout(t); resolve(padrao); } });
    });
}

// Unidades de rede mapeadas: [{ letra: "H:", unc: "\\SERVIDOR\ERP" }].
function _unidadesDeRede() {
    return new Promise(resolve => {
        if (process.platform !== "win32") return resolve([]);
        try {
            const { execFile } = require("child_process");
            const ps = "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=4' | ForEach-Object { $_.DeviceID + '|' + $_.ProviderName }";
            const cod = Buffer.from(ps, "utf16le").toString("base64");
            execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", cod],
                { windowsHide: true, timeout: 10000 }, (err, stdout) => {
                    const out = [];
                    String(stdout || "").split(/\r?\n/).forEach(l => {
                        const m = /^([A-Z]:)\|(\\\\.+)$/i.exec(l.trim());
                        if (m) out.push({ letra: m[1].toUpperCase(), unc: m[2].trim() });
                    });
                    resolve(out);
                });
        } catch (_) { resolve([]); }
    });
}

// Atalhos (.lnk) da Área de Trabalho e do Menu Iniciar que apontam para
// pastas de compartilhamentos de rede.
async function _pistasDeAtalhos() {
    const pastas = [];
    const e = process.env;
    if (process.platform !== "win32") return { hosts: [], pastas: [] };
    [e.USERPROFILE && path.join(e.USERPROFILE, "Desktop"), e.USERPROFILE && path.join(e.USERPROFILE, "OneDrive", "Desktop"),
     e.PUBLIC && path.join(e.PUBLIC, "Desktop"), e.APPDATA && path.join(e.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"),
     e.ProgramData && path.join(e.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs")].forEach(p => { if (p) pastas.push(p); });
    const arquivos = [];
    const visitar = async (dir, prof) => {
        if (arquivos.length >= 300) return;
        const ents = await _comPrazo(fs.promises.readdir(dir, { withFileTypes: true }), 3000, []);
        for (const x of ents) {
            const p = path.join(dir, x.name);
            if (x.isFile() && /\.lnk$/i.test(x.name)) arquivos.push(p);
            else if (x.isDirectory() && prof < 2) await visitar(p, prof + 1);
        }
    };
    for (const p of pastas) await visitar(p, 0);
    const hosts = [], achadas = [];
    for (const a of arquivos) {
        const buf = await _comPrazo(fs.promises.readFile(a), 3000, null);
        if (!buf || buf.length > 256 * 1024) continue;
        const r = _extrairUncDeAtalho(buf);
        r.hosts.forEach(h => { if (hosts.every(x => x.toLowerCase() !== h.toLowerCase())) hosts.push(h); });
        r.pastas.forEach(q => { if (achadas.every(x => x.toLowerCase() !== q.toLowerCase())) achadas.push(q); });
    }
    return { hosts, pastas: achadas };
}

// Descobre sozinho onde está o banco (servidor + caminho do arquivo .fdb), conecta
// e SOBRESCREVE a configuração quando a atual falha. Só adota uma combinação em
// que o banco ABRE e tem a tabela de produtos do ERP. Não há preferência de nome:
// qualquer arquivo .fdb vale e quem decide é o conteúdo (bancos do próprio
// Firebird, como security3.fdb e employee.fdb, nem são tentados).
// A meta é ler o banco PELA REDE; o Firebird desta máquina é a ÚLTIMA opção.
// Ordem:
//   (1) a configuração do próprio ERP: .ini/.cfg que citam um arquivo .fdb, lidos
//       nesta máquina, nas unidades de rede mapeadas, nos compartilhamentos dos
//       servidores e nas pastas de rede dos atalhos da Área de Trabalho e do
//       Menu Iniciar — com o servidor citado neles;
//   (2) os servidores da rede: os citados no .ini, nas unidades mapeadas e nos
//       atalhos (pelo NOME, que não muda quando o IP muda), o configurado, o
//       nome "SERVIDOR" e os achados na varredura (LAN, Tailscale, cabo direto);
//   (3) por último, o Firebird desta máquina, com os arquivos .fdb do disco local.
// Entre vários arquivos .fdb, vale a ordem de _compararLocais: sem cara de
// cópia, com .ini ao lado e o modificado mais recentemente. Servidor que não
// responde na porta é descartado na hora. A própria máquina (seus IPs e seu
// nome) nunca conta como "servidor da rede". Nunca se abre um .fdb por
// compartilhamento: de lá só se leem nomes de pastas e textos pequenos (.ini).
// Use _agendarScanRede() em vez de chamar direto (controle de concorrência).
async function autoDetectarBanco() {
    const PORTA_FB = _cfgVivo ? _cfgVivo.fbPort : 3050;
    const hostAtual = _cfgVivo ? String(_cfgVivo.fbHost || "").trim() : "";
    const proprios = _identidadesDestaMaquina();
    const ehLocal = h => proprios.has(String(h || "").trim().toLowerCase());
    const vistos = new Set();
    const adicionar = (lista, host, caminho) => {
        if (!host || !caminho || !_ehArquivoFdb(caminho)) return;
        const k = String(host).toLowerCase() + "|" + String(caminho).toUpperCase();
        if (vistos.has(k)) return;
        vistos.add(k);
        lista.push({ host, caminho });
    };
    let falhas = [];
    let achado = null;
    const tentar = async (combos, prazoMs) => {
        if (achado || !combos.length) return;
        // Caminhos com indício de cópia (backup, antigo...) só são testados depois dos demais.
        const r = await _primeiraCombinacaoQueAbre(_copiasPorUltimo(combos), _bancoAbreEm, prazoMs);
        falhas = falhas.concat(r.falhas);
        if (r.combo) achado = r.combo;
    };

    let localAtivo = false;
    try { localAtivo = await _portaAberta("127.0.0.1", PORTA_FB, 800); } catch (_) {}

    // Pistas da rede: unidades mapeadas (ex.: H: → \\SERVIDOR\ERP) e
    // atalhos para pastas da rede (ex.: \\SERVIDOR\ERP\...).
    let unidRede = [];
    try { unidRede = await _unidadesDeRede(); } catch (_) {}
    let atalhos = { hosts: [], pastas: [] };
    try { atalhos = await _pistasDeAtalhos(); } catch (_) {}
    const hostsRede = [];
    const addHostRede = h => { if (h && !ehLocal(h) && !hostsRede.some(x => x.toLowerCase() === String(h).toLowerCase())) hostsRede.push(h); };
    unidRede.forEach(u => addHostRede(_hostDeUnc(u.unc)));
    atalhos.hosts.forEach(addHostRede);
    if (unidRede.length) logTs("Busca: unidades de rede: " + unidRede.map(u => u.letra + " = " + u.unc).join(" | "));
    if (atalhos.pastas.length) logTs("Busca: atalhos que apontam para pastas da rede: " + atalhos.pastas.join(" | "));
    // Pastas de rede onde procurar a configuração do ERP: raízes das unidades
    // mapeadas, pastas dos atalhos e compartilhamentos dos servidores conhecidos.
    // Servidor da pasta (letra mapeada ou caminho UNC), ou null.
    const hostDaPasta = p => {
        const s = String(p || "");
        if (s.startsWith("\\\\")) return _hostDeUnc(s);
        const u = unidRede.find(x => s.toUpperCase().startsWith(x.letra));
        return u ? _hostDeUnc(u.unc) : null;
    };
    // Primeiro o servidor configurado e "SERVIDOR", depois os vindos de atalhos e .ini.
    const hostsCompart = [];
    (hostAtual && !ehLocal(hostAtual) ? [hostAtual] : []).concat(["SERVIDOR"], hostsRede).forEach(h => {
        if (h && hostsCompart.every(x => x.toLowerCase() !== String(h).toLowerCase())) hostsCompart.push(h);
    });
    // Um compartilhamento fora do ar pode travar a leitura por dezenas de segundos:
    // só se lê as pastas de servidores que respondem na porta de arquivos (445 ou 139).
    const respArquivos = new Map();
    const hostsDePastas = unidRede.map(u => _hostDeUnc(u.unc)).concat(atalhos.pastas.map(_hostDeUnc)).filter(Boolean);
    await Promise.all(hostsCompart.concat(hostsDePastas).map(async h => {
        const k = String(h).toLowerCase();
        if (respArquivos.has(k)) return;
        respArquivos.set(k, false);
        let ok = false;
        try { ok = (await _portaAberta(h, 445, 1500)) || (await _portaAberta(h, 139, 1500)); } catch (_) {}
        respArquivos.set(k, ok);
    }));
    const compartilhaArquivos = h => !h || respArquivos.get(String(h).toLowerCase()) === true;
    const pastasRede = [];
    // Unidade mapeada: só a letra (o mesmo lugar do caminho UNC, sem ler duas vezes).
    unidRede.forEach(u => { if (compartilhaArquivos(_hostDeUnc(u.unc))) pastasRede.push(u.letra + "\\"); });
    atalhos.pastas.forEach(p => { if (compartilhaArquivos(_hostDeUnc(p))) pastasRede.push(p); });
    {
        const vivos = hostsCompart.filter(h => compartilhaArquivos(h)).slice(0, 4);
        const listas = await Promise.all(vivos.map(h => _comPrazo(_compartilhamentosDe(h), 10000, [])));
        const semBarraFinal = x => String(x || "").replace(/\\+$/, "").toLowerCase();
        const mapeados = new Set(unidRede.map(u => semBarraFinal(u.unc)));
        listas.forEach((nomes, i) => (nomes || []).forEach(n => {
            const unc = "\\\\" + vivos[i] + "\\" + n;
            if (!mapeados.has(semBarraFinal(unc))) pastasRede.push(unc); // o mesmo lugar de uma unidade mapeada não é lido duas vezes
        }));
    }

    // Disco desta máquina (uma vez): arquivos .fdb + pastas cujo .ini cita um banco.
    const pastasIni = [];
    let noDisco = [];
    try {
        logTs("Busca: procurando a configura\u00e7\u00e3o do ERP nesta m\u00e1quina e na rede...");
        noDisco = await _buscarArquivosFdbLocais(await _unidadesLocaisSeguras(), { comDetalhes: true, pastasIni });
        if (noDisco.length) {
            logTs("Busca: arquivos .fdb nesta m\u00e1quina (do preferido ao menos prov\u00e1vel): " +
                  noDisco.slice(0, 5).map(d => d.caminho).join(" | ") + (noDisco.length > 5 ? " ..." : ""));
        }
    } catch (_) {}

    // (1) Configuração do próprio ERP.
    let ini = { bancos: [], hosts: [], deHost: [] };
    try { ini = await _lerInisDoErp(pastasIni.concat(await _expandirPastas(pastasRede)), hostDaPasta); } catch (_) {}
    ini.hosts.forEach(addHostRede);
    {
        const combos = [];
        for (const b of ini.bancos) {
            if (b.host && !ehLocal(b.host)) { adicionar(combos, b.host, b.caminho); continue; }
            if (b.host) continue; // aponta para esta máquina: fica para o fim
            // Caminho sem servidor num .ini lido do compartilhamento de um
            // servidor é um caminho no disco DELE.
            if (b.origemHost && !ehLocal(b.origemHost)) adicionar(combos, b.origemHost, b.caminho);
            for (const h of hostsRede) adicionar(combos, h, b.caminho);
        }
        if (combos.length) {
            logTs("Busca: testando o banco indicado pela configura\u00e7\u00e3o do ERP: " +
                  combos.slice(0, 3).map(c => c.host + ":" + c.caminho).join(" | ") + (combos.length > 3 ? " ..." : ""));
            await tentar(combos, 90000);
        }
    }

    const extras = ini.bancos.map(b => b.caminho).concat(noDisco.map(d => d.caminho));
    const caminhos = _caminhosConhecidos(extras);

    // (2) Servidores da rede.
    if (!achado) {
        const hosts = [];
        const add = h => { if (h && !ehLocal(h) && !hosts.some(x => x.toLowerCase() === String(h).toLowerCase())) hosts.push(h); };
        add(hostAtual);
        add("SERVIDOR");
        hostsRede.forEach(add);
        const { networkInterfaces } = require("os");
        for (const base of _classificarRedes(networkInterfaces()).slice(0, 4)) {
            const achadosRede = await _escanearSubnet(PORTA_FB, base, 10);
            achadosRede.forEach(add);
        }
        const combos = [];
        for (const h of hosts) for (const c of caminhos) adicionar(combos, h, c);
        if (combos.length) {
            logTs("Busca: testando o banco nos servidores da rede: " + hosts.join(", ") + "...");
            await tentar(combos, 240000);
        }
    }

    // (3) Última opção: o Firebird desta máquina.
    if (!achado && localAtivo) {
        const combos = [];
        // Só caminhos do disco desta máquina: nem o que o .ini de OUTRO servidor cita
        // (é o disco dele) nem unidades de rede mapeadas.
        const emRede = c => unidRede.some(u => String(c || "").toUpperCase().startsWith(u.letra));
        const iniLocais = ini.bancos.filter(b => {
            if (b.host && !ehLocal(b.host)) return false;
            if (!b.host && b.origemHost && !ehLocal(b.origemHost)) return false;
            return !emRede(b.caminho);
        });
        for (const b of iniLocais) adicionar(combos, "127.0.0.1", b.caminho);
        for (const d of noDisco) if (!emRede(d.caminho)) adicionar(combos, "127.0.0.1", d.caminho);
        // Réplicas em outras unidades (C: a H:) só dos caminhos que valem para esta máquina.
        const caminhosLocais = _caminhosConhecidos(iniLocais.map(b => b.caminho).concat(noDisco.map(d => d.caminho)));
        for (const c of caminhosLocais) if (!emRede(c)) adicionar(combos, "127.0.0.1", c);
        if (combos.length) {
            logTs("Busca: nenhum servidor da rede tem o banco \u2014 \u00faltima op\u00e7\u00e3o: o banco desta m\u00e1quina...");
            await tentar(combos, 90000);
        }
    }

    if (!achado) {
        const comAuth = falhas.find(f => f.auth);
        const servidorFora = hostAtual && !ehLocal(hostAtual) &&
            falhas.some(f => f.host === hostAtual && f.inacessivel);
        if (comAuth) {
            logTs("AVISO busca: o servidor Firebird de " + comAuth.host + " respondeu, mas o " +
                  "usu\u00e1rio/senha do Firebird n\u00e3o conferem. Ajuste em Configura\u00e7\u00f5es.");
        } else if (servidorFora) {
            logTs("AVISO busca: o servidor " + hostAtual + " n\u00e3o respondeu na porta " + PORTA_FB +
                  " e o banco n\u00e3o foi encontrado em outro servidor da rede nem nesta m\u00e1quina. Verifique se o " +
                  "servidor do ERP est\u00e1 ligado e acess\u00edvel por esta m\u00e1quina (mesma rede, cabo ou VPN) ou " +
                  "informe o servidor e o caminho do banco em Configura\u00e7\u00f5es.");
        } else {
            logTs("AVISO busca: n\u00e3o encontrei o banco do ERP na rede nem nesta m\u00e1quina. " +
                  "Verifique se o servidor do ERP est\u00e1 ligado e acess\u00edvel por esta m\u00e1quina ou informe " +
                  "o servidor e o caminho do banco em Configura\u00e7\u00f5es.");
        }
        return;
    }

    const host = achado.host;
    const caminho = achado.caminho;
    if (_cfgVivo.fbHost === host && _cfgVivo.fbPath === caminho) {
        logTs("Busca: banco j\u00e1 configurado (" + host + ":" + caminho + ") \u2014 sem mudan\u00e7a.");
        return;
    }
    logTs("Busca: banco encontrado em " + host + ":" + caminho +
          (host === "127.0.0.1" ? " (nesta m\u00e1quina \u2014 nenhum servidor da rede respondeu)" : "") +
          " \u2014 conectando e atualizando a configura\u00e7\u00e3o.");
    _cfgVivo.fbHost = host;
    _cfgVivo.fbPath = caminho;
    _cfgVivo.fbHostAuto = true;
    try {
        _gravarJsonAtomicoSync(CONFIG_PATH, Object.assign(_lerConfigParaMerge(),
            { fbHost: host, fdbPath: caminho, fbHostAuto: true }));
        logTs("config.json atualizado automaticamente: fbHost=" + host + ", fdbPath=" + caminho);
    } catch (e) {
        logErro("AVISO: falha ao salvar config.json ap\u00f3s a busca: " + e.message);
    }
    _solicitarRecarga("banco encontrado automaticamente");
}

const { host: FDB_HOST, dbPath: FDB_PATH } = detectarFdb();

// ─────────────────────────────────────────────────────────────────────────────
// ESTADO GLOBAL
// ─────────────────────────────────────────────────────────────────────────────
let _itensBrutos    = [];               // Itens filtrados e carregados do banco
let _lpEstoquesReais = Object.create(null); // {codigo: {estoque, preco, descricao, ativo}}
                                         // — SOMENTE códigos da lista personalizada,
                                         // capturados direto da consulta dedicada rLp (ver
                                         // carregarItens()), sem o corte de maxItens/
                                         // estoqueMinimo/proibidos. ativo é true/false
                                         // quando o banco tem coluna ATIVO detectável, ou
                                         // null quando não tem (não dá pra verificar).
let _itensOrdenados = [];               // Fila de exibição: não-usados + usados
let _usados         = Object.create(null); // { "CODIGO": true }
let _usadosCount    = 0;               // Contador explícito — evita Object.keys(_usados).length
let _codigosSet     = new Set();        // Lookup O(1) de códigos válidos no banco
let _carregando     = false;
let _erroConexao    = null;
let _ultimaAtualiz  = null;
let _camposLog      = "";
let _loadLock       = false;            // Previne carregamentos simultâneos
let _htmlCache      = null;             // Cache do HTML estático — gerado apenas 1 vez
// ── Controle de concorrência das cargas (ver carregarItens) ──────────────────
let _cargaGen        = 0;      // geração da carga mais recente INICIADA
let _genAplicada     = 0;      // geração da última carga cujos dados foram aplicados
let _recargaPendente = false;  // pedido de recarga recebido durante uma carga
// ── Confiabilidade de _lpEstoquesReais ───────────────────────────────────────
// true somente quando a última carga aplicada consultou TODOS os códigos da
// lista personalizada ATUAL com sucesso. Quando false, um código ausente do
// mapa significa "não deu pra confirmar", nunca "não existe mais no banco".
let _lpConfiavel = false;
let _lpVersao    = 0;          // incrementa a cada gravação da lista personalizada
// Cache do array "itens" de /api/itens já serializado — invalidado sempre que
// a fila muda (reordenarFila). Evita refazer map()+stringify de até 20k itens
// a cada requisição (cada marcação via SSE faz TODAS as abas buscarem a lista).
let _itensJsonCache = null;
// ── ESTOQUE ENGINE (embutido) ─────────────────────────────────────────────
// Antes era lido de estoque-engine.js em runtime via fs.readFileSync — se esse
// arquivo não fosse copiado junto pro servidor, TODO o Agrupar e o Combinar
// paravam de funcionar silenciosamente (engine ausente = funções undefined).
// Essa era a causa real do bug "Agrupar não funciona mais": em qualquer
// deploy que copiasse só consulta-estoque.js, o require/readFileSync do
// engine falhava e _engineSrc virava um comentário vazio.
// Agora o código do engine vive embutido aqui como string, injetado direto
// no HTML — um único arquivo, zero dependência externa para rodar.
const _ENGINE_SRC = "/**\n * estoque-engine.js\n *\n * @author Ruda Gabriel\n *\n * @version 1.16.0\n * @changelog\n *   1.16.0 - 2026-12-23 - _valorMonetario lê o ponto de milhar (\"1.027,65\" é\n *     1027,65, antes podia valer 1,027) e é usada também pelo Modo Automático.\n * Histórico completo das versões: CHANGELOG.md no repositório.\n *\n * ARQUITETURA:\n *   - UMD wrapper: expõe via module.exports (Node) ou window globals (browser)\n *   - Funções puras: nenhuma lê/escreve globais — toda dependência é parâmetro\n *   - Os únicos \"globals\" usados são o fallback em _ehProibidoCliente e\n *     _termosSemMatch, que aceitam o valor explícito como 1º opção\n *   - encontrarGruposAsync / encontrarCombinacoesComRepeticaoAsync aceitam um\n *     objeto de geração externo e um callback de status opcionais\n *\n * USO NOS TESTES:\n *   const engine = require('./estoque-engine.js');\n *   const { _qtdMaximaDisponivel } = engine;\n *\n * USO NO BROWSER (via script inline pelo servidor):\n *   // Todas as funções ficam globais automaticamente via UMD\n *   _qtdMaximaDisponivel(item, usos, parada, piso);\n */\n\n/* global window, _S, _itens */\n(function (root, factory) {\n    \"use strict\";\n    if (typeof module !== \"undefined\" && module.exports) {\n        // Node.js — require()\n        module.exports = factory();\n    } else {\n        // Browser — expõe tudo como global (igual ao comportamento anterior)\n        var api = factory();\n        for (var k in api) {\n            if (Object.prototype.hasOwnProperty.call(api, k)) root[k] = api[k];\n        }\n    }\n}(typeof globalThis !== \"undefined\" ? globalThis : this, function () {\n    \"use strict\";\n\n    // ── Constantes exportadas ─────────────────────────────────────────────────\n    // Centralizadas aqui para que testes e servidor usem sempre os mesmos valores.\n    var FLOAT_EPS              = 0.005;  // tolerância float (~meio centavo)\n    var FAIXA_COMBINAR         = 40;     // tolerância acima do valor-alvo no modo Combinar\n    var FAIXA_EXCEDENTE_LP     = 99999;  // sentinela \"sem teto\" para busca de excedente\n    var PRECO_SENTINEL_ZERADO  = 0.01;   // preço sentinela de item \"zerado\" no ERP legado\n    var MAX_COMBINAR_RESULTADOS = 20;    // máx. combinações retornadas pelo modo Combinar\n    var MAX_CANDIDATOS_GRUPOS  = 600;   // teto de candidatos no Agrupar (antes 250)\n    var PARCEIROS_POR_BASE     = 4;     // parceiros mais próximos avaliados por item-base no Agrupar\n\n    // ── _qtdMaximaDisponivel ──────────────────────────────────────────────────\n    // Quantas unidades de um item ainda podem ser usadas sem violar nenhum\n    // dos três pisos de estoque (parada, mínimo ou zero absoluto).\n    //\n    // Três conceitos de piso, como camadas independentes:\n    //   1. Estoque de parada (estoqueParadaPorCod[codigo]) — prevalece quando definido.\n    //   2. Estoque mínimo (pisoPadrao) — usado quando não há parada específica.\n    //   3. Zero absoluto — trava incondicional; nunca retorna valor que tornaria\n    //      o estoque simulado negativo, mesmo que piso ou dados venham inválidos.\n    function _qtdMaximaDisponivel(item, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {\n        if (!item) return 0;\n        var estoqueAtual = Number(item.estoque || 0);\n        if (!Number.isFinite(estoqueAtual) || estoqueAtual < 0) return 0;\n        var usados = (usosAcumulados && usosAcumulados[item.codigo]) || 0;\n        if (!Number.isFinite(usados) || usados < 0) usados = 0;\n        var limite   = estoqueParadaPorCod ? estoqueParadaPorCod[item.codigo] : null;\n        var pisoBase = (typeof pisoPadrao === \"number\" && Number.isFinite(pisoPadrao)) ? pisoPadrao : 0;\n        var piso     = (limite != null && !isNaN(limite)) ? Number(limite) : pisoBase;\n        if (!Number.isFinite(piso) || piso < 0) piso = 0;\n        var restante = estoqueAtual - usados - piso;\n        return restante > 0 ? Math.floor(restante) : 0;\n    }\n\n    // ── _grupoRespeitaLimites ─────────────────────────────────────────────────\n    // Trava final: verifica se um grupo de itens (podendo repetir códigos)\n    // respeita, código a código, a quantidade máxima calculada por\n    // _qtdMaximaDisponivel. Usado antes de aceitar uma combinação no fallback\n    // de força bruta de _autoEncontrarMelhorComRepeticao.\n    function _grupoRespeitaLimites(grupo, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {\n        if (!grupo || !grupo.length) return true;\n        var contagem = {};\n        var refs     = {};\n        for (var gi = 0; gi < grupo.length; gi++) {\n            var cod = grupo[gi].codigo;\n            contagem[cod] = (contagem[cod] || 0) + 1;\n            refs[cod] = grupo[gi];\n        }\n        for (var cod2 in contagem) {\n            if (!Object.prototype.hasOwnProperty.call(contagem, cod2)) continue;\n            if (contagem[cod2] > _qtdMaximaDisponivel(refs[cod2], usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {\n                return false;\n            }\n        }\n        return true;\n    }\n\n    // ── _autoEncontrarMelhor (modo padrão — sem repetição de código) ──────────\n    // Busca em 4 fases: item exato → par exato → tripla exata → melhor match\n    // em [valor, valor+40]. Nunca usa o mesmo código mais de uma vez.\n    function _autoEncontrarMelhor(disponiveis, valor, faixaExtra) {\n        if (!valor || valor <= 0 || !disponiveis || !disponiveis.length) return null;\n        var _extra  = (typeof faixaExtra === \"number\" && faixaExtra >= 0) ? faixaExtra : 0;\n        var EPS     = FLOAT_EPS;\n        var alvoMax = valor + FAIXA_COMBINAR + _extra;\n        // Candidatos empacotados como {it, p}: o preço fica no wrapper, nunca\n        // escrito de volta no objeto original — a função é pura de verdade,\n        // não muta nenhum item do array recebido (achado de auditoria: a\n        // versão anterior gravava \"_item._p = _cp\" direto no item do\n        // chamador, poluindo silenciosamente objetos que também vivem em\n        // _itens/_catalogoCompleto no servidor/cliente).\n        var candsExatos = [];\n        var candsFaixa  = [];\n        for (var _ci = 0; _ci < disponiveis.length; _ci++) {\n            var _item = disponiveis[_ci];\n            var _cp   = Number(_item.preco || 0);\n            if (_cp <= 0) continue;\n            var _cand = { it: _item, p: _cp };\n            if (_cp <= alvoMax + EPS) {\n                candsFaixa.push(_cand);\n                if (_cp <= valor + EPS) candsExatos.push(_cand);\n            }\n        }\n        if (!candsFaixa.length) return null;\n\n        // Fase 1: item único exato\n        for (var _f1 = 0; _f1 < candsExatos.length; _f1++) {\n            if (Math.abs(candsExatos[_f1].p - valor) <= EPS) {\n                return { itens: [candsExatos[_f1].it], soma: +candsExatos[_f1].p.toFixed(2), diff: 0 };\n            }\n        }\n\n        // Mapa preço→candidatos (centavos) para lookup O(1) de complemento\n        var _precoMap = Object.create(null);\n        for (var _pmi = 0; _pmi < candsExatos.length; _pmi++) {\n            var _pKey = Math.round(candsExatos[_pmi].p * 100);\n            if (!_precoMap[_pKey]) _precoMap[_pKey] = [];\n            _precoMap[_pKey].push(candsExatos[_pmi]);\n        }\n\n        // Fase 2: par exato\n        for (var _f2 = 0; _f2 < candsExatos.length; _f2++) {\n            var _pa2  = candsExatos[_f2].p;\n            var _pb2  = valor - _pa2;\n            if (_pb2 <= EPS) continue;\n            var _lista2 = _precoMap[Math.round(_pb2 * 100)];\n            if (!_lista2) continue;\n            for (var _li2 = 0; _li2 < _lista2.length; _li2++) {\n                if (_lista2[_li2].it.codigo === candsExatos[_f2].it.codigo) continue;\n                var _soma2 = _pa2 + _lista2[_li2].p;\n                if (Math.abs(_soma2 - valor) <= EPS) {\n                    return { itens: [candsExatos[_f2].it, _lista2[_li2].it], soma: +_soma2.toFixed(2), diff: 0 };\n                }\n            }\n        }\n\n        // Fase 3: tripla exata (O(n²) + hash para 3º)\n        var _tripCands = candsExatos.filter(function(c) { return c.p < valor - EPS; });\n        if (_tripCands.length > 200) _tripCands = _tripCands.slice(0, 200);\n        for (var _a3 = 0; _a3 < _tripCands.length; _a3++) {\n            var _pa3 = _tripCands[_a3].p;\n            for (var _b3 = _a3 + 1; _b3 < _tripCands.length; _b3++) {\n                var _ab3 = _pa3 + _tripCands[_b3].p;\n                if (_ab3 >= valor - EPS) continue;\n                var _lista3 = _precoMap[Math.round((valor - _ab3) * 100)];\n                if (!_lista3) continue;\n                for (var _li3 = 0; _li3 < _lista3.length; _li3++) {\n                    var _c3 = _lista3[_li3];\n                    if (_c3.it.codigo === _tripCands[_a3].it.codigo || _c3.it.codigo === _tripCands[_b3].it.codigo) continue;\n                    var _soma3 = _ab3 + _c3.p;\n                    if (Math.abs(_soma3 - valor) <= EPS) {\n                        return { itens: [_tripCands[_a3].it, _tripCands[_b3].it, _c3.it], soma: +_soma3.toFixed(2), diff: 0 };\n                    }\n                }\n            }\n        }\n\n        // Fase 4: melhor match em [valor, valor+FAIXA_COMBINAR]\n        candsFaixa.sort(function(a, b) { return Math.abs(a.p - valor) - Math.abs(b.p - valor); });\n        if (candsFaixa.length > 80) candsFaixa = candsFaixa.slice(0, 80);\n        var _melhor = null;\n        function _atualizar(grupoCands, soma) {\n            var diff = +(soma - valor).toFixed(2);\n            if (diff < -EPS || diff > FAIXA_COMBINAR + _extra + EPS) return;\n            if (!_melhor || diff < _melhor.diff) {\n                var _itensGrupo = [];\n                for (var _gi = 0; _gi < grupoCands.length; _gi++) _itensGrupo.push(grupoCands[_gi].it);\n                _melhor = { itens: _itensGrupo, soma: +soma.toFixed(2), diff: diff };\n            }\n        }\n        for (var _s4 = 0; _s4 < candsFaixa.length; _s4++) {\n            _atualizar([candsFaixa[_s4]], candsFaixa[_s4].p);\n            if (_melhor && _melhor.diff < EPS) return _melhor;\n        }\n        outer2f:\n        for (var _a4 = 0; _a4 < candsFaixa.length; _a4++) {\n            for (var _b4 = _a4 + 1; _b4 < candsFaixa.length; _b4++) {\n                var _s2f = candsFaixa[_a4].p + candsFaixa[_b4].p;\n                if (_s2f > alvoMax + EPS) continue;\n                _atualizar([candsFaixa[_a4], candsFaixa[_b4]], _s2f);\n                if (_melhor && _melhor.diff < EPS) break outer2f;\n            }\n        }\n        if (_melhor && _melhor.diff < EPS) return _melhor;\n        outer3f:\n        for (var _a5 = 0; _a5 < candsFaixa.length; _a5++) {\n            var _pa5 = candsFaixa[_a5].p;\n            for (var _b5 = _a5 + 1; _b5 < candsFaixa.length; _b5++) {\n                var _ab5 = _pa5 + candsFaixa[_b5].p;\n                if (_ab5 > alvoMax + EPS) continue;\n                for (var _c5 = _b5 + 1; _c5 < candsFaixa.length; _c5++) {\n                    var _s3f = _ab5 + candsFaixa[_c5].p;\n                    if (_s3f > alvoMax + EPS) continue;\n                    _atualizar([candsFaixa[_a5], candsFaixa[_b5], candsFaixa[_c5]], _s3f);\n                    if (_melhor && _melhor.diff < EPS) break outer3f;\n                }\n            }\n        }\n        return _melhor;\n    }\n\n    // ── _autoEncontrarMelhorComRepeticao (lista personalizada / Combinar) ─────\n    // DP bounded-knapsack via binary splitting + fallback de força bruta.\n    // O mesmo item pode aparecer mais de uma vez, nunca ultrapassando\n    // _qtdMaximaDisponivel(item, usosAcumulados, estoqueParadaPorCod, pisoPadrao).\n    // Busca AMPLA (v1.5.0): melhor combinação de 1 a 3 itens, com repetição,\n    // sobre até MAX_CANDIDATOS_GRUPOS candidatos (a busca principal abaixo só\n    // enxerga os 30 primeiros da lista — por isso a soma exata com itens mais\n    // ao fim da lista nunca aparecia). Preços ordenados + busca binária pelo\n    // parceiro mais próximo; respeita a quantidade disponível de cada código\n    // (_qtdMaximaDisponivel). Retorna o grupo de menor diferença (>= 0) dentro\n    // da faixa — no empate, o de menos itens — ou null.\n    function _melhorAteTresItensAmplo(pool, valor, alvoMax, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {\n        var EPS = FLOAT_EPS;\n        var cands = [];\n        for (var i = 0; i < pool.length && cands.length < MAX_CANDIDATOS_GRUPOS; i++) {\n            var p = Number(pool[i].preco || 0);\n            if (!(p > 0) || p > alvoMax + EPS) continue;\n            var q = _qtdMaximaDisponivel(pool[i], usosAcumulados, estoqueParadaPorCod, pisoPadrao);\n            if (q > 0) cands.push({ it: pool[i], p: p, q: q });\n        }\n        if (!cands.length) return null;\n        cands.sort(function(x, y) { return x.p - y.p; });\n        var n = cands.length;\n        function primeiroAPartir(inicio, minimo) {\n            var lo = inicio, hi = n;\n            while (lo < hi) { var mid = (lo + hi) >> 1; if (cands[mid].p < minimo - EPS) lo = mid + 1; else hi = mid; }\n            return lo;\n        }\n        var melhor = null;\n        function considerar(idx, soma) {\n            var diff = +(soma - valor).toFixed(2);\n            if (diff < -EPS || soma > alvoMax + EPS) return;\n            if (melhor && (diff > melhor.diff || (diff === melhor.diff && idx.length >= melhor.idx.length))) return;\n            // Quantidade por CÓDIGO dentro do disponível (repetição: a == b etc.).\n            // Conta pelo código, não pela posição: o pool pode trazer o mesmo\n            // código mais de uma vez, e o limite de estoque é do produto.\n            var cont = {};\n            for (var k = 0; k < idx.length; k++) {\n                var _cod = String(cands[idx[k]].it.codigo);\n                cont[_cod] = (cont[_cod] || 0) + 1;\n                if (cont[_cod] > cands[idx[k]].q) return;\n            }\n            melhor = { idx: idx, soma: soma, diff: diff };\n        }\n        var PARC = PARCEIROS_POR_BASE;\n        // 1 item\n        var u = primeiroAPartir(0, valor);\n        if (u < n) considerar([u], cands[u].p);\n        // 2 itens (a <= b)\n        for (var a = 0; a < n; a++) {\n            if (melhor && melhor.diff < EPS && melhor.idx.length <= 2) break;\n            var pa = cands[a].p;\n            if (pa * 2 > alvoMax + EPS) break;\n            var b = primeiroAPartir(a, valor - pa);\n            for (var tb = 0; b < n && tb < PARC; b++, tb++) {\n                if (pa + cands[b].p > alvoMax + EPS) break;\n                considerar([a, b], pa + cands[b].p);\n            }\n        }\n        // 3 itens (a <= b <= c)\n        if (!(melhor && melhor.diff < EPS)) {\n            for (var a3 = 0; a3 < n; a3++) {\n                var p3a = cands[a3].p;\n                if (p3a * 3 > alvoMax + EPS) break;\n                for (var b3 = a3; b3 < n; b3++) {\n                    var ab = p3a + cands[b3].p;\n                    if (ab + cands[b3].p > alvoMax + EPS) break;\n                    var c3 = primeiroAPartir(b3, valor - ab);\n                    for (var tc = 0; c3 < n && tc < PARC; c3++, tc++) {\n                        if (ab + cands[c3].p > alvoMax + EPS) break;\n                        considerar([a3, b3, c3], ab + cands[c3].p);\n                    }\n                    if (melhor && melhor.diff < EPS) break;\n                }\n                if (melhor && melhor.diff < EPS) break;\n            }\n        }\n        if (!melhor) return null;\n        return {\n            itens: melhor.idx.map(function(k) { return cands[k].it; }),\n            soma: +melhor.soma.toFixed(2),\n            diff: melhor.diff\n        };\n    }\n\n    function _autoEncontrarMelhorComRepeticao(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {\n        if (!valor || valor <= 0 || !pool || !pool.length) return null;\n        var _extraAmplo = (typeof faixaExtra === \"number\" && faixaExtra >= 0) ? faixaExtra : 0;\n        var _ok = function(r) {\n            return r && r.itens && r.itens.length &&\n                _grupoRespeitaLimites(r.itens, usosAcumulados, estoqueParadaPorCod, pisoPadrao) ? r : null;\n        };\n        var amplo = _ok(_melhorAteTresItensAmplo(pool, valor, valor + FAIXA_COMBINAR + _extraAmplo,\n                                                 usosAcumulados || {}, estoqueParadaPorCod || {}, pisoPadrao));\n        if (amplo && amplo.diff < FLOAT_EPS) return amplo; // soma exata: nada pode ser melhor\n        var base = _ok(_melhorComRepeticaoBase(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao));\n        if (!amplo) return base;\n        if (!base) return amplo;\n        // Fica com o mais próximo do alvo; no empate, o de menos itens.\n        if (amplo.diff < base.diff - FLOAT_EPS) return amplo;\n        if (Math.abs(amplo.diff - base.diff) <= FLOAT_EPS && amplo.itens.length < base.itens.length) return amplo;\n        return base;\n    }\n\n    function _melhorComRepeticaoBase(pool, valor, faixaExtra, usosAcumulados, estoqueParadaPorCod, pisoPadrao) {\n        usosAcumulados      = usosAcumulados      || {};\n        estoqueParadaPorCod = estoqueParadaPorCod || {};\n        if (!valor || valor <= 0 || !pool || !pool.length) return null;\n        var _extra  = (typeof faixaExtra === \"number\" && faixaExtra >= 0) ? faixaExtra : 0;\n        var EPS     = FLOAT_EPS;\n        var alvoMax = valor + FAIXA_COMBINAR + _extra;\n\n        var cands = [];\n        for (var _ci = 0; _ci < pool.length; _ci++) {\n            var _cp = Number(pool[_ci].preco || 0);\n            if (_cp > 0 && _qtdMaximaDisponivel(pool[_ci], usosAcumulados, estoqueParadaPorCod, pisoPadrao) > 0) {\n                cands.push(pool[_ci]);\n            }\n        }\n        if (!cands.length) return null;\n        if (cands.length > 30) cands = cands.slice(0, 30);\n\n        // Teto do DP exato (bounded-knapsack). Acima disso o custo O(moedas×cents)\n        // fica caro demais para rodar síncrono no meio de _buscarProxima — nesses\n        // casos (valores altos) cai no fallback guloso logo abaixo, que sempre\n        // consegue formar uma soma (ainda que não ótima) somando vários itens.\n        var DP_MAX_CENTS = 120000; // R$1200 — antes 60000 (R$600), por isso valores\n                                    // altos nunca eram encontrados: o DP nem rodava\n                                    // e o força-bruta antigo (máx. 4 itens) raramente\n                                    // alcança somas grandes.\n        var alvoCents   = Math.round(valor * 100);\n        var maxCents    = Math.round(alvoMax * 100);\n\n        if (alvoCents > 0 && maxCents > 0 && maxCents <= DP_MAX_CENTS) {\n            var moedas = [];\n            for (var _pc = 0; _pc < cands.length; _pc++) {\n                var _precoC  = Math.round(Number(cands[_pc].preco) * 100);\n                if (_precoC <= 0 || _precoC > maxCents) continue;\n                var _limQtd  = _qtdMaximaDisponivel(cands[_pc], usosAcumulados, estoqueParadaPorCod, pisoPadrao);\n                if (_limQtd <= 0) continue;\n                var _restQtd = _limQtd;\n                var _bloco   = 1;\n                while (_restQtd > 0) {\n                    var _qtdBloco = Math.min(_bloco, _restQtd);\n                    moedas.push({ item: cands[_pc], qtd: _qtdBloco, custo: _precoC * _qtdBloco });\n                    _restQtd -= _qtdBloco;\n                    _bloco   *= 2;\n                }\n            }\n            if (moedas.length > 150) moedas = moedas.slice(0, 150);\n\n            if (moedas.length) {\n                var dp = new Array(maxCents + 1);\n                for (var _zi = 0; _zi <= maxCents; _zi++) dp[_zi] = null;\n                // Cada estado guarda a REFERÊNCIA do estado anterior (objeto nunca\n                // alterado depois de criado), e não o índice dp[v - custo]: esse\n                // índice é sobrescrito por moedas posteriores, e a reconstrução\n                // seguia um caminho diferente do calculado — a mesma moeda entrava\n                // duas vezes e o item passava do estoque permitido (mínimo,\n                // parada ou zero).\n                dp[0] = { count: 0, moeda: -1, prev: null };\n                for (var mIdx = 0; mIdx < moedas.length; mIdx++) {\n                    var moeda = moedas[mIdx];\n                    for (var v = maxCents; v >= moeda.custo; v--) {\n                        if (dp[v - moeda.custo]) {\n                            var cnt = dp[v - moeda.custo].count + moeda.qtd;\n                            if (!dp[v] || cnt < dp[v].count) {\n                                dp[v] = { count: cnt, moeda: mIdx, prev: dp[v - moeda.custo] };\n                            }\n                        }\n                    }\n                }\n                var melhorV = dp[alvoCents] ? alvoCents : -1;\n                if (melhorV < 0) {\n                    for (var v2 = alvoCents + 1; v2 <= maxCents; v2++) {\n                        if (dp[v2]) { melhorV = v2; break; }\n                    }\n                }\n                if (melhorV >= 0) {\n                    var itensResult = [];\n                    var _est = dp[melhorV];\n                    var _guard = 0;\n                    while (_est && _est.moeda >= 0 && _guard < 5000) {\n                        var _mu = moedas[_est.moeda];\n                        for (var _rep = 0; _rep < _mu.qtd; _rep++) itensResult.push(_mu.item);\n                        _est = _est.prev;\n                        _guard++;\n                    }\n                    if (itensResult.length && _grupoRespeitaLimites(itensResult, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {\n                        var sf = melhorV / 100;\n                        return { itens: itensResult, soma: +sf.toFixed(2), diff: +(sf - valor).toFixed(2) };\n                    }\n                }\n            }\n        }\n\n        // ── Fallback guloso (valores acima do teto do DP, ex: DP_MAX_CENTS) ──────\n        // Para valores altos o força-bruta abaixo (até 4 itens) quase nunca alcança\n        // a soma-alvo — por isso \"valores altos nunca eram achados\". O guloso monta\n        // a combinação item a item (maior preço que ainda cabe primeiro), respeitando\n        // _qtdMaximaDisponivel a cada passo, até cair dentro de [valor, valor+faixa]\n        // ou esgotar candidatos. Não é sempre a soma ótima, mas encontra uma\n        // combinação válida onde o DP e o força-bruta de poucos itens falhavam.\n        if (maxCents > DP_MAX_CENTS) {\n            var _usosG = {};\n            for (var _ug in usosAcumulados) if (Object.prototype.hasOwnProperty.call(usosAcumulados, _ug)) _usosG[_ug] = usosAcumulados[_ug];\n            var _gulosos = cands.slice().sort(function(x, y) { return Number(y.preco) - Number(x.preco); });\n            var _somaG = 0;\n            var _itensG = [];\n            var _guardG = 0;\n            var _restanteCents = maxCents;\n            while (_restanteCents > 0 && _guardG < 2000) {\n                _guardG++;\n                var _achouAlgum = false;\n                for (var _gi = 0; _gi < _gulosos.length; _gi++) {\n                    var _git = _gulosos[_gi];\n                    var _gpc = Math.round(Number(_git.preco) * 100);\n                    if (_gpc <= 0 || _gpc > _restanteCents) continue;\n                    if (_qtdMaximaDisponivel(_git, _usosG, estoqueParadaPorCod, pisoPadrao) <= 0) continue;\n                    _itensG.push(_git);\n                    _usosG[_git.codigo] = (_usosG[_git.codigo] || 0) + 1;\n                    _somaG += _gpc;\n                    _restanteCents = maxCents - _somaG;\n                    _achouAlgum = true;\n                    if (_somaG >= alvoCents) break;\n                    break; // reavalia do maior candidato novamente (limites de qtd mudam)\n                }\n                if (!_achouAlgum) break;\n                if (_somaG >= alvoCents) break;\n            }\n            if (_itensG.length && _somaG >= alvoCents - EPS * 100 && _somaG <= maxCents + EPS * 100 &&\n                _grupoRespeitaLimites(_itensG, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) {\n                var sfG = _somaG / 100;\n                return { itens: _itensG, soma: +sfG.toFixed(2), diff: +(sfG - valor).toFixed(2) };\n            }\n            // Não fechou dentro da faixa com o guloso — cai para o força-bruta\n            // abaixo, que ainda pode achar uma combinação pequena e exata.\n        }\n\n        // Fallback força bruta (até 4 itens, com repetição)\n        var sorted = cands.slice().sort(function(x, y) { return Number(x.preco) - Number(y.preco); });\n        var n = sorted.length;\n        var precos = sorted.map(function(i) { return Number(i.preco); });\n        var _melhorR = null;\n        function _atualizarR(grupo, soma) {\n            var diff = +(soma - valor).toFixed(2);\n            if (diff < -EPS || diff > FAIXA_COMBINAR + _extra + EPS) return;\n            if (!_grupoRespeitaLimites(grupo, usosAcumulados, estoqueParadaPorCod, pisoPadrao)) return;\n            if (!_melhorR || diff < _melhorR.diff) {\n                _melhorR = { itens: grupo.slice(), soma: +soma.toFixed(2), diff: diff };\n            }\n        }\n        for (var s1 = 0; s1 < n; s1++) {\n            if (precos[s1] > alvoMax + EPS) break;\n            _atualizarR([sorted[s1]], precos[s1]);\n            if (_melhorR && _melhorR.diff < EPS) return _melhorR;\n        }\n        for (var a2 = 0; a2 < n; a2++) {\n            if (precos[a2] > alvoMax + EPS) break;\n            for (var b2 = a2; b2 < n; b2++) {\n                var s2 = precos[a2] + precos[b2];\n                if (s2 > alvoMax + EPS) break;\n                _atualizarR([sorted[a2], sorted[b2]], s2);\n                if (_melhorR && _melhorR.diff < EPS) return _melhorR;\n            }\n        }\n        for (var a3 = 0; a3 < n; a3++) {\n            if (precos[a3] > alvoMax + EPS) break;\n            for (var b3 = a3; b3 < n; b3++) {\n                var ab3 = precos[a3] + precos[b3];\n                if (ab3 > alvoMax + EPS) break;\n                for (var c3 = b3; c3 < n; c3++) {\n                    var s3 = ab3 + precos[c3];\n                    if (s3 > alvoMax + EPS) break;\n                    _atualizarR([sorted[a3], sorted[b3], sorted[c3]], s3);\n                    if (_melhorR && _melhorR.diff < EPS) return _melhorR;\n                }\n            }\n        }\n        for (var a4 = 0; a4 < n; a4++) {\n            if (precos[a4] > alvoMax + EPS) break;\n            for (var b4 = a4; b4 < n; b4++) {\n                var ab4 = precos[a4] + precos[b4];\n                if (ab4 > alvoMax + EPS) break;\n                for (var c4 = b4; c4 < n; c4++) {\n                    var abc4 = ab4 + precos[c4];\n                    if (abc4 > alvoMax + EPS) break;\n                    for (var d4 = c4; d4 < n; d4++) {\n                        var s4 = abc4 + precos[d4];\n                        if (s4 > alvoMax + EPS) break;\n                        _atualizarR([sorted[a4], sorted[b4], sorted[c4], sorted[d4]], s4);\n                        if (_melhorR && _melhorR.diff < EPS) return _melhorR;\n                    }\n                }\n            }\n        }\n        return _melhorR;\n    }\n\n    // ── _ehProibidoCliente ────────────────────────────────────────────────────\n    // Verifica se a descrição de um item contém termo da lista de proibidos.\n    // Aceita as listas explicitamente (preferido nos testes); como fallback\n    // em contexto browser lê window._S se as listas não forem fornecidas.\n    function _ehProibidoCliente(descricao, proibidosEmbutidos, proibidosExtra) {\n        if (!descricao) return false;\n        var upper = String(descricao).toUpperCase();\n        /* global window, _S */\n        var lista  = proibidosEmbutidos != null ? proibidosEmbutidos\n                   : (typeof _S !== \"undefined\" && _S.proibidosEmbutidos ? _S.proibidosEmbutidos : []);\n        var extras = proibidosExtra != null ? proibidosExtra\n                   : (typeof _S !== \"undefined\" && _S.proibidosExtra    ? _S.proibidosExtra    : []);\n        for (var i = 0; i < lista.length; i++) {\n            if (lista[i] && upper.indexOf(String(lista[i]).toUpperCase()) !== -1) return true;\n        }\n        for (var j = 0; j < extras.length; j++) {\n            if (extras[j] && upper.indexOf(String(extras[j]).toUpperCase()) !== -1) return true;\n        }\n        return false;\n    }\n\n    // ── _validarResultadoPadrao ───────────────────────────────────────────────\n    // Camada defensiva: rejeita resultado que viola código duplicado, estoque\n    // mínimo ou itens proibidos. Aceita listas de proibidos explicitamente\n    // (para testes determinísticos) com fallback para globais no browser.\n    // Estoque mínimo (regra única, v1.8.0): depois do uso o estoque nunca fica\n    // abaixo do mínimo — mesma lógica do estoque de parada. Ex.: mínimo 5,\n    // estoque 5 → não pode usar; estoque 6 → 1 unidade. pisoPadrao é aceito\n    // por compatibilidade; o piso efetivo é o maior entre ele e estoqueMinimo.\n    function _validarResultadoPadrao(resultado, estoqueMinimo, usosAcumulados, pisoPadrao, proibidosEmbutidos, proibidosExtra) {\n        if (!resultado || !resultado.itens || !resultado.itens.length) return null;\n        var permiteRepeticao = !!usosAcumulados;\n        var vistos = Object.create(null);\n        for (var i = 0; i < resultado.itens.length; i++) {\n            var it = resultado.itens[i];\n            if (vistos[it.codigo] && !permiteRepeticao) return null;\n            vistos[it.codigo] = true;\n            if (_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra)) return null;\n        }\n        var _min  = Number(estoqueMinimo || 0);\n        var _piso = (typeof pisoPadrao === \"number\" && pisoPadrao > _min) ? pisoPadrao : _min;\n        if (!Number.isFinite(_piso) || _piso < 0) _piso = 0;\n        if (!_grupoRespeitaLimites(resultado.itens, usosAcumulados || {}, null, _piso)) return null;\n        return resultado;\n    }\n\n    // ── _validarResultadoLista ────────────────────────────────────────────────\n    // Equivalente de _validarResultadoPadrao para a lista personalizada.\n    // Não verifica proibidos/estoqueMinimo (by design — lista personalizada\n    // é escolha manual do usuário). Só verifica piso de estoque/zero absoluto.\n    function _validarResultadoLista(resultado, usosAcumulados, estoqueParadaPorCod) {\n        if (!resultado || !resultado.itens || !resultado.itens.length) return null;\n        if (!_grupoRespeitaLimites(resultado.itens, usosAcumulados, estoqueParadaPorCod)) {\n            return null;\n        }\n        return resultado;\n    }\n\n    // ── _formatarCodigosCompactado ────────────────────────────────────────────\n    // Agrupa itens repetidos: [\"A\",\"A\",\"B\"] → \"2*A B\"\n    function _formatarCodigosCompactado(itens) {\n        var contagem = {};\n        var ordem    = [];\n        itens.forEach(function(it) {\n            if (!contagem[it.codigo]) { contagem[it.codigo] = 0; ordem.push(it.codigo); }\n            contagem[it.codigo]++;\n        });\n        return ordem.map(function(cod) {\n            return contagem[cod] > 1 ? (contagem[cod] + \"*\" + cod) : cod;\n        }).join(\" \");\n    }\n\n    // ── Modo Automático: vários pedidos numa linha e linhas já preenchidas ───\n    // Um código na saída: \"08395\", \"3*08395\", \"08395(R$29,70)\" ou\n    // \"3*08395(R$29,70)\". Só códigos numéricos (é o formato que o sistema gera).\n    var _RE_TOKEN_CODIGO = /^(?:(\\d+)\\*)?(\\d+)(?:\\(R\\$ ?([0-9][0-9.]*(?:,[0-9]{1,2})?)\\))?$/;\n    var _MARCADOR_NAO_ENCONTRADO = \"[NAO ENCONTRADO]\";\n\n    // Lê um valor em dinheiro escrito à mão: \"1.027,65\", \"1027,65\", \"1027.65\" e\n    // \"1.027\" valem mil e tanto. Com os dois sinais, o último é o decimal; só com\n    // pontos, grupos de 3 algarismos são milhares. O que vier depois do número é\n    // ignorado. Retorna null quando não há número.\n    function _valorMonetario(txt) {\n        var t = String(txt == null ? \"\" : txt).trim();\n        var m = /^\\d[\\d.,]*/.exec(t);\n        if (m) t = m[0].replace(/[.,]+$/, \"\");\n        // Erro de digitação com o mesmo sinal repetido (\"1.027.65\", \"1,027,65\"):\n        // um último grupo de 1 ou 2 algarismos é o decimal.\n        var repetido = /^\\d+(?:([.,])\\d+)(?:\\1\\d+)+$/.exec(t);\n        if (repetido) {\n            var partes = t.split(repetido[1]);\n            var fim = partes[partes.length - 1];\n            if (fim.length <= 2) t = partes.slice(0, -1).join(\"\") + \".\" + fim;\n            else t = partes.join(\"\");\n            var n = parseFloat(t);\n            return Number.isFinite(n) ? n : null;\n        }\n        var virgula = t.lastIndexOf(\",\");\n        var ponto = t.lastIndexOf(\".\");\n        if (virgula !== -1 && ponto !== -1) {\n            if (virgula > ponto) t = t.split(\".\").join(\"\").replace(\",\", \".\");\n            else t = t.split(\",\").join(\"\");\n        } else if (virgula !== -1) {\n            t = t.replace(\",\", \".\");\n        } else if (/^[1-9]\\d{0,2}(\\.\\d{3})+$/.test(t)) {\n            t = t.split(\".\").join(\"\");\n        }\n        var v = parseFloat(t);\n        return Number.isFinite(v) ? v : null;\n    }\n\n    // Lê UM token de código. Retorna { cod, qtd, preco } ou null.\n    function _lerTokenCodigo(tok) {\n        var m = _RE_TOKEN_CODIGO.exec(String(tok || \"\"));\n        if (!m) return null;\n        var qtd = m[1] ? parseInt(m[1], 10) : 1;\n        if (!Number.isFinite(qtd) || qtd < 1 || qtd > 100000) return null;\n        return { cod: m[2], qtd: qtd, preco: m[3] != null ? _valorMonetario(m[3]) : null };\n    }\n\n    // Lê um grupo de códigos separados por espaço. Todos os tokens precisam ser\n    // códigos; senão retorna null (o texto não é um resultado).\n    function _lerGrupoCodigos(texto) {\n        var toks = String(texto || \"\").trim().split(/\\s+/).filter(function(t) { return t.length > 0; });\n        if (!toks.length) return null;\n        var itens = [];\n        for (var i = 0; i < toks.length; i++) {\n            var it = _lerTokenCodigo(toks[i]);\n            if (!it) return null;\n            itens.push(it);\n        }\n        return itens;\n    }\n\n    // \"177,00 CREDITO | 23,00 PIX\" → [\"177,00 CREDITO\", \"23,00 PIX\"]. Só divide\n    // quando TODAS as partes começam com um número (o valor); senão devolve a\n    // linha inteira, sem mexer (ex.: cabeçalho ou texto livre com \"|\").\n    function _dividirPedidosDaLinha(linha) {\n        var l = String(linha == null ? \"\" : linha);\n        if (l.indexOf(\"|\") === -1) return [l];\n        var partes = l.split(\"|\").map(function(p) { return p.trim(); })\n                                  .filter(function(p) { return p.length > 0; });\n        if (partes.length < 2) return [l];\n        for (var i = 0; i < partes.length; i++) {\n            var c = partes[i].charCodeAt(0);\n            if (!(c >= 48 && c <= 57)) return [l];\n        }\n        return partes;\n    }\n\n    // ── Formatação da saída do Modo Automático ───────────────────────────────\n    // As linhas de pedido são quebradas para caberem em 36 colunas (a largura é\n    // um parâmetro; 0 = sem quebra). Os separadores são configuráveis (ver\n    // \"Separadores configuráveis\" abaixo); por padrão têm o mesmo tamanho\n    // (LARGURA_SAIDA_PADRAO caracteres, igual à largura da quebra):\n    //   - linha de \"▒\" entre dois pedidos do mesmo vendedor;\n    //   - linha de \"↑↓↑↓...\" no fim do bloco de cada vendedor (inclusive no fim da lista).\n    // Na entrada, linhas separadoras (de qualquer modelo escolhido ou de outros\n    // formatos, como \"-----\" ou \"=====\") são ignoradas, e as linhas quebradas são\n    // juntadas de volta, para a saída poder ser colada de volta sem duplicar\n    // separadores nem linhas.\n    var LARGURA_SAIDA_PADRAO = 36;\n    var LARGURA_SAIDA_MAXIMA = 200;\n    function _repetir(txt, vezes) {\n        var s = \"\";\n        for (var i = 0; i < vezes; i++) s += txt;\n        return s;\n    }\n    var SEPARADOR_PEDIDOS  = _repetir(\"\\u2592\", LARGURA_SAIDA_PADRAO);\n    var SEPARADOR_VENDEDOR = _repetir(\"\\u2191\\u2193\", Math.floor(LARGURA_SAIDA_PADRAO / 2));\n    // Letra ou número em qualquer idioma (o separador nunca pode ter), com plano B\n    // para um motor sem suporte a propriedades Unicode.\n    var _RE_LETRA_OU_NUMERO = (function() {\n        try { return new RegExp(\"[\\\\p{L}\\\\p{N}]\", \"u\"); } catch (e) { return /[A-Za-z0-9\\u00c0-\\u024f]/; }\n    })();\n    // Marca combinante (acento solto etc.), com plano B para um motor sem suporte\n    // a propriedades Unicode.\n    var _RE_MARCA = (function() {\n        try { return new RegExp(\"^\\\\p{M}$\", \"u\"); }\n        catch (e) { return /^[\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f]$/; }\n    })();\n    var _RE_ESPACO = /\\s/;\n    // Conta os símbolos visíveis de um texto, um por caractere que a pessoa enxerga\n    // (por ponto de código, não por unidade UTF-16: um emoji vale 1, não 2).\n    // Não contam: espaços, caracteres de controle e invisíveis, seletores de\n    // variação (U+FE0F do \"⚠️\"), tons de pele, marcas combinantes e o que vem\n    // depois de um U+200D (o emoji de família vale 1). Uma bandeira de país vale 2\n    // (são dois indicadores regionais). Devolve -1 se houver letra, número, \"|\" ou\n    // \":\" (nunca fazem parte de um separador). É a única medida usada para\n    // reconhecer, validar e dimensionar separadores, para a linha que o sistema\n    // monta ser sempre reconhecida ao ser colada de volta.\n    function _contarVisiveis(texto) {\n        var t = String(texto == null ? \"\" : texto), n = 0, aposJuncao = false;\n        for (var i = 0; i < t.length; i++) {\n            var cp = t.charCodeAt(i), ch = t.charAt(i);\n            if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < t.length) {\n                var baixa = t.charCodeAt(i + 1);\n                if (baixa >= 0xDC00 && baixa <= 0xDFFF) {\n                    cp = ((cp - 0xD800) << 10) + (baixa - 0xDC00) + 0x10000;\n                    ch = t.substr(i, 2);\n                    i++;\n                }\n            }\n            if (cp === 0x200D) { aposJuncao = true; continue; }\n            if (cp <= 32 || (cp >= 0x7F && cp <= 0xA0) || _RE_ESPACO.test(ch)) { aposJuncao = false; continue; }\n            if (ch === \"|\" || ch === \":\" || _RE_LETRA_OU_NUMERO.test(ch)) return -1;\n            if (cp === 0xAD || cp === 0x61C || cp === 0x180E || cp === 0x2800 || cp === 0xFEFF ||\n                (cp >= 0x200B && cp <= 0x200F) || (cp >= 0x202A && cp <= 0x202E) ||\n                (cp >= 0x2060 && cp <= 0x206F) || (cp >= 0xFFF9 && cp <= 0xFFFB) ||\n                (cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0x1F3FB && cp <= 0x1F3FF) ||\n                (cp >= 0xE0000 && cp <= 0xE007F) || _RE_MARCA.test(ch)) continue;\n            if (aposJuncao) { aposJuncao = false; continue; }\n            n++;\n        }\n        return n;\n    }\n    // Linha separadora: pelo menos 3 símbolos visíveis, todos símbolos (sem\n    // letras, números, \"|\" ou \":\"). Reconhece os separadores deste sistema, de\n    // qualquer modelo escolhido pela pessoa, e os de outros formatos (\"-----\",\n    // \"=====\", \"###\" etc.), para a saída poder ser colada de volta sem duplicar.\n    function _ehLinhaSeparadora(linha) {\n        return _contarVisiveis(linha) >= SEPARADOR_VISIVEIS_MINIMO;\n    }\n\n    // ── Separadores configuráveis ─────────────────────────────────────────────\n    // Cada separador é um \"modelo\" (unidade) repetido uma quantidade de vezes. A\n    // unidade só pode ter símbolos e espaços comuns (sem letras, números, \"|\", \":\",\n    // tabulação, espaços especiais, caracteres invisíveis ou metade de emoji), de 1\n    // a 10 caracteres (unidades de texto: um emoji ocupa 2), para a linha nunca ser\n    // confundida com um pedido, um código, um título ou uma continuação. A linha\n    // montada tem no mínimo 3 símbolos visíveis e no máximo LARGURA_SAIDA_MAXIMA\n    // caracteres. Emojis ligados por U+200D (como \"família\") não são aceitos na\n    // unidade, mas, colados de volta numa linha, valem como um símbolo cada.\n    var SEPARADOR_UNIDADE_MAXIMA = 10;\n    var SEPARADOR_VISIVEIS_MINIMO = 3;\n    var SEPARADORES_PADRAO = {\n        ativo: true,\n        pedidos:  { ligado: true, unidade: \"\\u2592\",       quantidade: LARGURA_SAIDA_PADRAO },\n        vendedor: { ligado: true, unidade: \"\\u2191\\u2193\", quantidade: Math.floor(LARGURA_SAIDA_PADRAO / 2) }\n    };\n    // Modelos prontos (a pessoa também pode digitar o próprio).\n    var SEPARADORES_MODELOS = [\n        { id: \"sombreado\",   rotulo: \"Sombreado\",       unidade: \"\\u2592\" },\n        { id: \"setas\",       rotulo: \"Setas\",           unidade: \"\\u2191\\u2193\" },\n        { id: \"claro\",       rotulo: \"Sombreado claro\", unidade: \"\\u2591\" },\n        { id: \"bloco\",       rotulo: \"Bloco\",           unidade: \"\\u2588\" },\n        { id: \"fina\",        rotulo: \"Linha fina\",      unidade: \"\\u2500\" },\n        { id: \"grossa\",      rotulo: \"Linha grossa\",    unidade: \"\\u2501\" },\n        { id: \"dupla\",       rotulo: \"Linha dupla\",     unidade: \"\\u2550\" },\n        { id: \"hifen\",       rotulo: \"Hífen\",           unidade: \"-\" },\n        { id: \"igual\",       rotulo: \"Igual\",           unidade: \"=\" },\n        { id: \"asterisco\",   rotulo: \"Asterisco\",       unidade: \"*\" },\n        { id: \"cerquilha\",   rotulo: \"Cerquilha\",       unidade: \"#\" },\n        { id: \"porcentagem\", rotulo: \"Porcentagem\",     unidade: \"%\" },\n        { id: \"pontos\",      rotulo: \"Pontos\",          unidade: \"\\u2022\" },\n        { id: \"til\",         rotulo: \"Til\",             unidade: \"~\" }\n    ];\n    // Proibidos na unidade: controle, espaços que não são o espaço comum (NBSP, finos,\n    // ideográfico etc.), hífen invisível, invisíveis e de direção, anotação\n    // intercalada, braille em branco e a marca de ordem de bytes (os mesmos que\n    // _contarVisiveis ignora). U+FE0F (do \"\\u26a0\\ufe0f\") e os tons de pele podem fazer\n    // parte de um símbolo; só não bastam sozinhos (_contarVisiveis não os conta).\n    var _RE_UNIDADE_PROIBIDA = /[\\u0000-\\u001f\\u007f-\\u00a0\\u00ad\\u061c\\u1680\\u180e\\u2000-\\u200f\\u2028-\\u202f\\u205f-\\u206f\\u2800\\u3000\\ufeff\\ufff9-\\ufffb]/;\n    // Metade solta de um par substituto (texto cortado no meio de um emoji).\n    var _RE_SUBSTITUTO_SOLTO = /[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?:^|[^\\ud800-\\udbff])[\\udc00-\\udfff]/;\n    // Por que o texto não vale como unidade de separador (\"\" = vale): \"vazia\",\n    // \"tamanho\" (mais de SEPARADOR_UNIDADE_MAXIMA), \"invisivel\" (tabulação, espaço\n    // especial, caractere invisível ou metade solta de emoji), \"letra\" (letra,\n    // número, \"|\" ou \":\") ou \"branco\" (só espaços e marcas, sem símbolo visível).\n    function _motivoUnidadeInvalida(unidade) {\n        if (typeof unidade !== \"string\" || !unidade.length) return \"vazia\";\n        if (unidade.length > SEPARADOR_UNIDADE_MAXIMA) return \"tamanho\";\n        if (_RE_UNIDADE_PROIBIDA.test(unidade) || _RE_SUBSTITUTO_SOLTO.test(unidade)) return \"invisivel\";\n        var visiveis = _contarVisiveis(unidade);\n        if (visiveis < 0) return \"letra\";\n        return visiveis > 0 ? \"\" : \"branco\";\n    }\n    function _unidadeSeparadorValida(unidade) { return _motivoUnidadeInvalida(unidade) === \"\"; }\n    // Símbolos visíveis de uma unidade válida (no mínimo 1).\n    function _visiveisDaUnidade(unidade) { return Math.max(1, _contarVisiveis(unidade)); }\n    // Menor e maior quantidade de repetições que geram uma linha válida.\n    function _limitesQuantidadeSeparador(unidade) {\n        return {\n            min: Math.max(1, Math.ceil(SEPARADOR_VISIVEIS_MINIMO / _visiveisDaUnidade(unidade))),\n            max: Math.max(1, Math.floor(LARGURA_SAIDA_MAXIMA / unidade.length))\n        };\n    }\n    function _quantidadeSeparadorValida(unidade, quantidade, padrao) {\n        var lim = _limitesQuantidadeSeparador(unidade);\n        var q = Math.floor(Number(quantidade));\n        if (!(q >= 1)) q = padrao;\n        if (q < lim.min) q = lim.min;\n        if (q > lim.max) q = lim.max;\n        return q;\n    }\n    // Linha do separador: a unidade repetida \"quantidade\" vezes, sem espaços nas\n    // pontas. Devolve \"\" se a unidade for inválida. A quantidade é ajustada à faixa\n    // que gera uma linha válida.\n    function _montarSeparador(unidade, quantidade) {\n        if (!_unidadeSeparadorValida(unidade)) return \"\";\n        var q = _quantidadeSeparadorValida(unidade, quantidade, LARGURA_SAIDA_PADRAO);\n        return _repetir(unidade, q).replace(/^ +| +$/g, \"\");\n    }\n    // Configuração completa e válida a partir de qualquer objeto (por exemplo, o\n    // que veio do navegador): o que faltar ou estiver errado volta ao padrão.\n    function _normalizarSeparadores(cfg) {\n        var c = cfg && typeof cfg === \"object\" ? cfg : {};\n        function posicao(p, pd) {\n            var o = p && typeof p === \"object\" ? p : {};\n            var unidade = _unidadeSeparadorValida(o.unidade) ? o.unidade : pd.unidade;\n            // Sem quantidade válida: a do padrão, se a unidade for a do padrão; senão,\n            // a que completa LARGURA_SAIDA_PADRAO caracteres com a unidade escolhida.\n            var qtdPadrao = unidade === pd.unidade ? pd.quantidade\n                : Math.ceil(LARGURA_SAIDA_PADRAO / unidade.length);\n            return {\n                ligado: typeof o.ligado === \"boolean\" ? o.ligado : pd.ligado,\n                unidade: unidade,\n                quantidade: _quantidadeSeparadorValida(unidade, o.quantidade, qtdPadrao)\n            };\n        }\n        return {\n            ativo: typeof c.ativo === \"boolean\" ? c.ativo : SEPARADORES_PADRAO.ativo,\n            pedidos: posicao(c.pedidos, SEPARADORES_PADRAO.pedidos),\n            vendedor: posicao(c.vendedor, SEPARADORES_PADRAO.vendedor)\n        };\n    }\n    // As duas linhas prontas para usar na saída (\"\" = sem separador naquele lugar).\n    function _linhasSeparadoras(cfg) {\n        var n = _normalizarSeparadores(cfg);\n        return {\n            pedidos:  n.ativo && n.pedidos.ligado  ? _montarSeparador(n.pedidos.unidade,  n.pedidos.quantidade)  : \"\",\n            vendedor: n.ativo && n.vendedor.ligado ? _montarSeparador(n.vendedor.unidade, n.vendedor.quantidade) : \"\"\n        };\n    }\n    // Linha de separador recebida de fora: indefinida = padrão; \"\" = desligado;\n    // texto que não vale como separador volta ao padrão.\n    function _linhaSeparadoraOuPadrao(v, padrao) {\n        if (v === undefined || v === null) return padrao;\n        var t = String(v).replace(/^\\s+|\\s+$/g, \"\");\n        if (t === \"\") return \"\";\n        return _ehLinhaSeparadora(t) ? t : padrao;\n    }\n    // Cabeçalho de seção: termina com \":\" (\"Vendedor 1:\", \"CLIENTE A:\" ou\n    // \"6 - VENDEDOR A:\"). Vale mesmo quando começa com número: o número do\n    // cabeçalho não é o valor de um pedido.\n    function _ehCabecalhoSecao(linha) {\n        var t = String(linha == null ? \"\" : linha).trim();\n        return t.length > 0 && t.charAt(t.length - 1) === \":\";\n    }\n    // Linha de pedido: começa com o valor (um dígito) e não é cabeçalho de seção.\n    function _ehLinhaPedido(linha) {\n        var t = String(linha == null ? \"\" : linha).trim();\n        if (!t.length || _ehCabecalhoSecao(t)) return false;\n        var c = t.charCodeAt(0);\n        return c >= 48 && c <= 57;\n    }\n    // Largura de um texto em colunas, como a caixa de texto o mostra: o TAB avança\n    // até a próxima coluna múltipla de 8; os demais caracteres ocupam uma coluna.\n    function _larguraVisual(txt) {\n        var t = String(txt == null ? \"\" : txt), col = 0;\n        for (var i = 0; i < t.length; i++) {\n            if (t.charAt(i) === \"\\t\") col = col + 8 - (col % 8);\n            else col++;\n        }\n        return col;\n    }\n    function _terminaComBarra(t) { return /\\|\\s*$/.test(String(t == null ? \"\" : t)); }\n\n    // Quebra UM pedido que passa da largura: a primeira linha leva o valor, a\n    // forma de pagamento e ao menos o primeiro código; os demais códigos seguem\n    // enquanto couberem, e o resto vai para linhas de continuação iniciadas por\n    // \"+ \". Um código com preço (\"2994(R$34,62)\") nunca é partido. Pedido sem\n    // códigos, com [NAO ENCONTRADO] ou com mais de um grupo de códigos não é quebrado.\n    function _quebrarUmPedido(linha, largura) {\n        if (_larguraVisual(linha) <= largura) return [linha];\n        var sep = _separarResultadoDaLinha(linha);\n        if (sep.marcador || sep.grupos.length !== 1 || !sep.base) return [linha];\n        var toks = sep.grupos[0].texto.split(\" \").filter(function(t) { return t.length > 0; });\n        if (!toks.length) return [linha];\n        var ligacao = linha.indexOf(\"\\t\") !== -1 ? \"\\t\" : \" \";\n        var atual = sep.base + ligacao + toks[0];\n        var larg = _larguraVisual(atual);\n        var res = [];\n        for (var i = 1; i < toks.length; i++) {\n            var w = _larguraVisual(toks[i]);\n            if (larg + 1 + w <= largura) {\n                atual += \" \" + toks[i];\n                larg += 1 + w;\n            } else {\n                res.push(atual);\n                atual = \"+ \" + toks[i];\n                larg = 2 + w;\n            }\n        }\n        res.push(atual);\n        return res;\n    }\n    // Quebra uma linha de pedido em várias linhas de, no máximo, \"largura\" colunas\n    // (largura ≤ 0 = sem quebra). Para \"A | B\", cada parte é quebrada sozinha e o\n    // \" |\" fica no fim da última linha da parte. Só pedidos são quebrados: títulos\n    // e textos livres ficam como estão. A quebra só vale se juntar as linhas de\n    // volta (_juntarLinhasQuebradas) reproduz exatamente o pedido: com espaços\n    // irregulares, campos vazios ou texto depois dos códigos, o pedido fica numa\n    // linha só, em vez de ter o conteúdo reordenado.\n    function _quebrarLinhaPedido(linha, largura) {\n        var txt = String(linha == null ? \"\" : linha);\n        var lg = Math.floor(Number(largura));\n        if (!(lg > 0) || !_ehLinhaPedido(txt) || _larguraVisual(txt) <= lg) return [txt];\n        var partes = _dividirPedidosDaLinha(txt);\n        var res = [];\n        if (partes.length < 2) {\n            res = _quebrarUmPedido(txt, lg);\n        } else {\n            partes.forEach(function(p, i) {\n                var ultima = i === partes.length - 1;\n                var sub = _quebrarUmPedido(p, ultima ? lg : lg - 2);\n                if (!ultima) sub[sub.length - 1] += \" |\";\n                sub.forEach(function(s) { res.push(s); });\n            });\n        }\n        if (res.length < 2) return [txt];\n        var volta = _juntarLinhasQuebradas(res).linhas;\n        return (volta.length === 1 && volta[0] === txt.replace(/\\s+$/, \"\")) ? res : [txt];\n    }\n    // Desfaz a quebra de _quebrarLinhaPedido (saída colada de volta):\n    //   - linha iniciada por \"+ \" cujo resto são só códigos volta para o fim do\n    //     pedido anterior (que precisa terminar com um código);\n    //   - pedido terminado em \"|\" junta com o pedido da linha seguinte.\n    // Qualquer outra linha fica como está. Devolve { linhas, origem }, onde\n    // origem[i] é o índice, na lista recebida, da primeira linha de linhas[i].\n    function _juntarLinhasQuebradas(linhas) {\n        var res = [], origem = [];\n        (linhas || []).forEach(function(l, i) {\n            var txt = String(l == null ? \"\" : l);\n            var n = res.length;\n            if (n) {\n                var ant = res[n - 1], t = txt.trim();\n                if (t.indexOf(\"+ \") === 0 && _ehLinhaPedido(ant) && !_terminaComBarra(ant)) {\n                    var resto = t.slice(2), barra = _terminaComBarra(resto);\n                    if (barra) resto = resto.replace(/\\s*\\|\\s*$/, \"\");\n                    var toksAnt = ant.trim().split(/\\s+/);\n                    if (_lerGrupoCodigos(resto) && _lerTokenCodigo(toksAnt[toksAnt.length - 1])) {\n                        res[n - 1] = ant.replace(/\\s+$/, \"\") + \" \" + resto.trim() + (barra ? \" |\" : \"\");\n                        return;\n                    }\n                }\n                if (_ehLinhaPedido(ant) && _terminaComBarra(ant) && _ehLinhaPedido(t)) {\n                    res[n - 1] = ant.replace(/\\s+$/, \"\") + \" \" + t;\n                    return;\n                }\n            }\n            res.push(txt);\n            origem.push(i);\n        });\n        return { linhas: res, origem: origem };\n    }\n    // Lê uma lista colada (a entrada do Modo Automático ou uma saída anterior):\n    // primeiro descarta as linhas separadoras, depois desfaz a quebra de linhas.\n    // Esta é a ÚNICA ordem usada em todo o sistema (leitura da entrada e\n    // formatação da saída), para uma linha \"+ ...\" ou um pedido terminado em \"|\"\n    // separado do vizinho por um separador ser tratado igual nos dois lados.\n    function _juntarLinhasDaEntrada(linhas) {\n        return _juntarLinhasQuebradas((linhas || []).filter(function(txt) {\n            return !_ehLinhaSeparadora(txt);\n        })).linhas;\n    }\n    // Formata a saída do Modo Automático. \"largura\" indefinida = 36 colunas;\n    // 0 (ou inválida) = sem quebra de linha. Os separadores não dependem da largura.\n    // \"separadores\" ({ pedidos, vendedor }, normalmente de _linhasSeparadoras)\n    // traz as linhas a usar; indefinido = os separadores padrão, e \"\" em uma das\n    // posições = sem separador ali.\n    //   1. descarta os separadores antigos (de qualquer modelo: ver\n    //      _ehLinhaSeparadora) e desfaz a quebra de linhas\n    //      (_juntarLinhasDaEntrada, nesta ordem);\n    //   2. entre dois pedidos do mesmo vendedor (a próxima linha não vazia também\n    //      é pedido) põe a linha de \"pedidos\" (padrão \"▒\");\n    //   3. no fim de cada vendedor que tenha pedido (última linha não vazia antes\n    //      do próximo cabeçalho ou do fim da lista) põe a linha de \"vendedor\"\n    //      (padrão \"↑↓\"); as linhas em branco que sobravam entre esse fecho e o\n    //      próximo cabeçalho são descartadas, e as do fim da lista ficam depois\n    //      dele. Sem a linha do vendedor, fica uma única linha em branco entre\n    //      os vendedores;\n    //   4. quebra os pedidos que passam da largura.\n    // Textos livres, cabeçalhos e linhas em branco do meio ficam como estão. A\n    // função é idempotente: aplicada à própria saída, devolve a mesma saída.\n    function _comSeparadoresDePedidos(linhas, largura, separadores) {\n        var larg = (largura === undefined || largura === null) ? LARGURA_SAIDA_PADRAO : Math.floor(Number(largura));\n        if (!(larg > 0)) larg = 0;\n        if (larg > LARGURA_SAIDA_MAXIMA) larg = LARGURA_SAIDA_MAXIMA;\n        var seps = separadores && typeof separadores === \"object\" ? separadores : {};\n        var sepPedidos  = _linhaSeparadoraOuPadrao(seps.pedidos,  SEPARADOR_PEDIDOS);\n        var sepVendedor = _linhaSeparadoraOuPadrao(seps.vendedor, SEPARADOR_VENDEDOR);\n\n        var out = _juntarLinhasDaEntrada(linhas);\n        // b = em branco, h = cabeçalho, p = pedido, t = texto livre\n        var tipo = out.map(function(txt) {\n            if (!txt.trim()) return \"b\";\n            if (_ehCabecalhoSecao(txt)) return \"h\";\n            return _ehLinhaPedido(txt) ? \"p\" : \"t\";\n        });\n        var n = out.length, res = [], ini = 0;\n        while (ini < n) {\n            var fim = ini + 1;\n            while (fim < n && tipo[fim] !== \"h\") fim++;\n            var temPedido = false, ultimo = -1, k, m;\n            for (k = ini; k < fim; k++) {\n                if (tipo[k] === \"p\") temPedido = true;\n                if (tipo[k] !== \"b\") ultimo = k;\n            }\n            for (k = ini; k < fim; k++) {\n                res.push(out[k]);\n                if (tipo[k] === \"p\") {\n                    var j = k + 1;\n                    while (j < fim && tipo[j] === \"b\") j++;\n                    if (sepPedidos && j < fim && tipo[j] === \"p\") res.push(sepPedidos);\n                }\n                if (temPedido && k === ultimo) {\n                    if (sepVendedor) res.push(sepVendedor);\n                    else if (fim < n) res.push(\"\");\n                    if (fim === n) {\n                        for (m = k + 1; m < fim; m++) res.push(out[m]);\n                    }\n                    break;\n                }\n            }\n            ini = fim;\n        }\n        var final = [];\n        res.forEach(function(txt) {\n            _quebrarLinhaPedido(txt, larg).forEach(function(s) { final.push(s); });\n        });\n        return final;\n    }\n\n    // Separa uma linha (um pedido) em: base (valor + forma de pagamento), os\n    // grupos de códigos de um resultado anterior e o marcador [NAO ENCONTRADO].\n    // Com TAB (formato da saída do sistema): cada campo depois do primeiro que\n    // só tenha códigos é um grupo. Sem TAB: os tokens finais só contam como\n    // códigos se algum deles tiver \"*\" ou \"(R$\" (evita confundir \"3\" de uma\n    // descrição com um código).\n    function _separarResultadoDaLinha(linha) {\n        var t = String(linha == null ? \"\" : linha).replace(/\\s+$/, \"\");\n        var marcador = false;\n        var grupos = [];\n        var base;\n        if (t.indexOf(\"\\t\") !== -1) {\n            var campos = t.split(\"\\t\");\n            var baseCampos = [campos[0]];\n            for (var i = 1; i < campos.length; i++) {\n                var c = campos[i].trim();\n                if (!c) continue;\n                if (c.toUpperCase() === _MARCADOR_NAO_ENCONTRADO) { marcador = true; continue; }\n                var g = _lerGrupoCodigos(c);\n                if (g) grupos.push({ texto: c.split(/\\s+/).join(\" \"), itens: g });\n                else baseCampos.push(c);\n            }\n            base = baseCampos.join(\"\\t\");\n        } else {\n            if (t.toUpperCase().slice(-_MARCADOR_NAO_ENCONTRADO.length) === _MARCADOR_NAO_ENCONTRADO) {\n                marcador = true;\n                t = t.slice(0, -_MARCADOR_NAO_ENCONTRADO.length).replace(/\\s+$/, \"\");\n            }\n            var re = /\\S+/g, m, toks = [];\n            while ((m = re.exec(t)) !== null) toks.push({ txt: m[0], pos: m.index });\n            var inicio = toks.length;\n            while (inicio > 1 && _lerTokenCodigo(toks[inicio - 1].txt)) inicio--;\n            var comMarca = false;\n            for (var k = inicio; k < toks.length; k++) {\n                if (toks[k].txt.indexOf(\"*\") !== -1 || toks[k].txt.indexOf(\"(R$\") !== -1) { comMarca = true; break; }\n            }\n            if (inicio < toks.length && comMarca) {\n                var finais = toks.slice(inicio).map(function(x) { return x.txt; });\n                grupos.push({ texto: finais.join(\" \"), itens: finais.map(_lerTokenCodigo) });\n                base = t.slice(0, toks[inicio].pos).replace(/\\s+$/, \"\");\n            } else {\n                base = t;\n            }\n        }\n        return { base: base, grupos: grupos, marcador: marcador };\n    }\n\n    // Confere se um grupo de códigos ainda cabe no estoque, somando o que as\n    // linhas anteriores já usaram (\"usos\"). buscarItem(cod) devolve o item do\n    // banco (com .codigo e .estoque) ou null. Piso: estoque de parada do código\n    // (se houver) ou \"pisoPadrao\" (0 = nunca negativo). Com \"valor\", confere\n    // também que a soma dos preços informados não ficou abaixo do pedido.\n    // Retorna { ok:true, consumo:[{item, qtd}] } ou { ok:false, motivo, cod }.\n    function _conferirGrupoNoEstoque(grupo, buscarItem, usos, estoqueParadaPorCod, pisoPadrao, valor) {\n        if (!grupo || !grupo.length) return { ok: false, motivo: \"vazio\", cod: null };\n        var porCod = {}, ordem = [], soma = 0, todosComPreco = true;\n        for (var i = 0; i < grupo.length; i++) {\n            var g = grupo[i];\n            var item = buscarItem ? buscarItem(g.cod) : null;\n            if (!item) return { ok: false, motivo: \"inexistente\", cod: g.cod };\n            var k = String(item.codigo);\n            if (!porCod[k]) { porCod[k] = { item: item, qtd: 0 }; ordem.push(k); }\n            porCod[k].qtd += g.qtd;\n            if (g.preco == null) todosComPreco = false; else soma += g.preco * g.qtd;\n        }\n        for (var j = 0; j < ordem.length; j++) {\n            var p = porCod[ordem[j]];\n            if (p.qtd > _qtdMaximaDisponivel(p.item, usos || {}, estoqueParadaPorCod || null, pisoPadrao)) {\n                return { ok: false, motivo: \"estoque\", cod: ordem[j] };\n            }\n        }\n        if (typeof valor === \"number\" && valor > 0 && todosComPreco && soma < valor - FLOAT_EPS) {\n            return { ok: false, motivo: \"soma\", cod: null };\n        }\n        return { ok: true, consumo: ordem.map(function(k2) { return porCod[k2]; }) };\n    }\n\n    // ── _paradaParaConferencia ────────────────────────────────────────────────\n    // Estoque de parada da lista personalizada indexado pelo código do item COMO\n    // A CONFERÊNCIA O ENXERGA: buscarItem(codigo) devolve o item do catálogo ou do\n    // pool, cujo código pode ter zeros à esquerda diferentes do digitado na lista\n    // (\"2080\" x \"02080\"). _qtdMaximaDisponivel procura o limite pelo código do\n    // item; com a chave errada o estoque de parada era ignorado. A primeira\n    // ocorrência de cada produto vale, inclusive a que não tem estoque de parada\n    // (mesma regra do pool da busca). Código que não existe é ignorado.\n    function _paradaParaConferencia(lista, buscarItem) {\n        var saida = Object.create(null), vistos = Object.create(null);\n        if (!Array.isArray(lista) || typeof buscarItem !== \"function\") return saida;\n        for (var i = 0; i < lista.length; i++) {\n            var lp = lista[i];\n            if (!lp) continue;\n            var item = buscarItem(lp.codigo);\n            if (!item) continue;\n            var chave = String(item.codigo);\n            if (vistos[chave]) continue;\n            vistos[chave] = true;\n            var p = lp.estoqueParada;\n            if (p == null || p === \"\") continue;\n            p = Number(p);\n            if (Number.isFinite(p) && p >= 0) saida[chave] = p;\n        }\n        return saida;\n    }\n\n    // ── _diffTermosFaltantes ──────────────────────────────────────────────────\n    // Subtração O(termos) usando um Set já calculado — evita re-varrer _itens.\n    function _diffTermosFaltantes(termos, encontradosSet) {\n        if (!encontradosSet) return termos;\n        return termos.filter(function(t) { return !encontradosSet.has(t); });\n    }\n\n    // ── _itemBateAlgumTermo ───────────────────────────────────────────────────\n    // Verdadeiro se o item bate com qualquer termo (union search).\n    function _itemBateAlgumTermo(it, termos) {\n        for (var i = 0; i < termos.length; i++) {\n            var t = termos[i];\n            if (it._descUp.indexOf(t) !== -1 || it._codUp.indexOf(t) !== -1 || it._barUp.indexOf(t) !== -1) {\n                return true;\n            }\n        }\n        return false;\n    }\n\n    // ── _termosSemMatch ───────────────────────────────────────────────────────\n    // Quais termos não têm nenhum item correspondente em itensArr.\n    // Aceita itensArr explícito (testes) ou faz fallback para o global _itens.\n    function _termosSemMatch(termos, itensArr) {\n        /* global _itens */\n        var catalogo = itensArr != null ? itensArr\n                     : (typeof _itens !== \"undefined\" ? _itens : []);\n        return termos.filter(function(termo) {\n            for (var i = 0; i < catalogo.length; i++) {\n                var it = catalogo[i];\n                if (it._descUp.indexOf(termo) !== -1 || it._codUp.indexOf(termo) !== -1 || it._barUp.indexOf(termo) !== -1) {\n                    return false;\n                }\n            }\n            return true;\n        });\n    }\n\n    // ── encontrarGruposAsync ──────────────────────────────────────────────────\n    // Combinações de 2-3 itens DISTINTOS que somam ao valor-alvo (modo Agrupar).\n    // Algoritmo restaurado da versão anterior comprovadamente estável (ver\n    // changelog v1.3.0): pares e triplas com índices estritamente crescentes\n    // (a<b / a<b<c — nunca repete o mesmo conjunto de itens em ordem\n    // diferente), rodando em UM ÚNICO setTimeout (sem chunking multi-fase).\n    // gen: objeto { valor: number } — incrementar cancela resultado tardio.\n    // onStatus: callback opcional (msg) para atualizar UI sem referência a DOM.\n    // cfg (opcional, 6º parâmetro): { estoqueMinimo, proibidosEmbutidos, proibidosExtra, maxResultados }\n    //   - estoqueMinimo: piso de estoque que cada item candidato deve respeitar (default 0)\n    //   - proibidosEmbutidos/proibidosExtra: listas repassadas para _ehProibidoCliente\n    //   - maxResultados: quantos grupos retornar no máximo (default 20)\n    function encontrarGruposAsync(itens, valor, onDone, gen, onStatus, cfg) {\n        if (!itens || !itens.length || !valor || valor <= 0) { if (onDone) onDone([]); return; }\n        cfg = cfg || {};\n        var estoqueMinimo      = typeof cfg.estoqueMinimo   === \"number\" ? cfg.estoqueMinimo   : 0;\n        var proibidosEmbutidos = cfg.proibidosEmbutidos != null ? cfg.proibidosEmbutidos : null;\n        var proibidosExtra     = cfg.proibidosExtra     != null ? cfg.proibidosExtra     : null;\n        var maxResultados      = typeof cfg.maxResultados === \"number\" ? cfg.maxResultados : 20;\n        var minhaGen = gen ? gen.valor++ : null; // guarda geração atual antes de incrementar\n\n        var alvoMin = valor;\n        var alvoMax = valor + FAIXA_COMBINAR;\n        var EPS     = FLOAT_EPS;\n\n        setTimeout(function() {\n            // Descarta resultado obsoleto: uma busca mais nova já foi disparada\n            // enquanto esta esperava o setTimeout (gen.valor mudou nesse meio-tempo).\n            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) { return; }\n            if (onStatus) onStatus(\"Calculando combinações...\");\n\n            // Candidatos: preço válido dentro da faixa, não usado, estoque mínimo\n            // respeitado e não proibido — tudo filtrado ANTES de montar pares/triplas.\n            var cands = itens.filter(function(it) {\n                var p = Number(it.preco || 0);\n                if (!(p > PRECO_SENTINEL_ZERADO && p <= alvoMax + EPS && !it.usado)) return false;\n                // Cada item entra uma vez: precisa de 1 unidade ACIMA do mínimo.\n                if (_qtdMaximaDisponivel(it, null, null, estoqueMinimo) < 1) return false;\n                if (_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra)) return false;\n                return true;\n            });\n            // Teto de candidatos (mantém a ordem de entrada como prioridade) e\n            // ordenação por preço — permite achar por busca binária, para cada\n            // item-base, os parceiros MAIS PRÓXIMOS do alvo, em vez de varrer\n            // todas as combinações.\n            if (cands.length > MAX_CANDIDATOS_GRUPOS) cands = cands.slice(0, MAX_CANDIDATOS_GRUPOS);\n            cands.sort(function(x, y) { return Number(x.preco) - Number(y.preco); });\n            var n = cands.length;\n            var precos = new Array(n);\n            for (var _pi = 0; _pi < n; _pi++) precos[_pi] = Number(cands[_pi].preco);\n\n            // Primeiro índice >= inicio com preço >= minimo (precos é crescente).\n            function _primeiroIndiceAPartir(inicio, minimo) {\n                var lo = inicio, hi = n;\n                while (lo < hi) {\n                    var mid = (lo + hi) >> 1;\n                    if (precos[mid] < minimo - EPS) lo = mid + 1; else hi = mid;\n                }\n                return lo;\n            }\n\n            // CORREÇÃO (v1.5.0): antes os laços PARAVAM ao juntar LIMITE grupos\n            // — guardavam os primeiros pares encontrados na ordem da lista (por\n            // estoque), não os mais próximos, e só depois ordenavam. Um par\n            // exato que não estivesse entre os primeiros nunca era visto, e a\n            // tela mostrava \"+R$ 1,00\" mesmo existindo soma exata. Agora todas\n            // as bases são examinadas; para cada base entram só os\n            // PARCEIROS_POR_BASE parceiros mais próximos (busca binária), e a\n            // coleção é podada pelos melhores — custo O(n² log n) limitado.\n            var LIMITE = Math.max(maxResultados, 30);\n            var coletados = [];\n            var piorAceito = Infinity; // diff do pior grupo mantido após uma poda\n            function _registrar(indices, soma) {\n                var diff = +(soma - valor).toFixed(2);\n                if (diff > piorAceito) return;\n                coletados.push({ indices: indices, soma: +soma.toFixed(2), diff: diff });\n                if (coletados.length >= LIMITE * 8) _podar();\n            }\n            function _comparar(x, y) {\n                return (x.diff - y.diff) || (x.indices.length - y.indices.length);\n            }\n            function _podar() {\n                coletados.sort(_comparar);\n                coletados.length = LIMITE * 2;\n                piorAceito = coletados[coletados.length - 1].diff;\n            }\n\n            // ── Pares (a < b): cada conjunto {A,B} é gerado uma única vez. ──\n            for (var a = 0; a + 1 < n; a++) {\n                var pa = precos[a];\n                if (pa + precos[a + 1] > alvoMax + EPS) break; // menor par possível já estoura\n                var b = _primeiroIndiceAPartir(a + 1, alvoMin - pa);\n                for (var tb = 0; b < n && tb < PARCEIROS_POR_BASE; b++, tb++) {\n                    var soma2 = pa + precos[b];\n                    if (soma2 > alvoMax + EPS) break;\n                    _registrar([a, b], soma2);\n                }\n            }\n\n            // ── Triplas (a < b < c), mesma estratégia. ──\n            for (var a2 = 0; a2 + 2 < n; a2++) {\n                var pa2 = precos[a2];\n                if (pa2 + precos[a2 + 1] + precos[a2 + 2] > alvoMax + EPS) break;\n                for (var b2 = a2 + 1; b2 + 1 < n; b2++) {\n                    var ab2 = pa2 + precos[b2];\n                    if (ab2 + precos[b2 + 1] > alvoMax + EPS) break;\n                    var c2 = _primeiroIndiceAPartir(b2 + 1, alvoMin - ab2);\n                    for (var tc = 0; c2 < n && tc < PARCEIROS_POR_BASE; c2++, tc++) {\n                        var soma3 = ab2 + precos[c2];\n                        if (soma3 > alvoMax + EPS) break;\n                        _registrar([a2, b2, c2], soma3);\n                    }\n                }\n            }\n\n            // Melhores primeiro: menor diferença; empate -> menos itens.\n            coletados.sort(_comparar);\n\n            // ── Deduplicação por assinatura (códigos ordenados) ───────────────\n            // Trava extra para itens repetidos na entrada com o mesmo código.\n            var vistos       = Object.create(null);\n            var gruposUnicos = [];\n            for (var gi = 0; gi < coletados.length && gruposUnicos.length < maxResultados; gi++) {\n                var grupoItens = coletados[gi].indices.map(function(i) { return cands[i]; });\n                var cods = grupoItens.map(function(it) { return String(it.codigo); });\n                if (new Set(cods).size !== cods.length) continue; // mesmo código duas vezes no grupo\n                var assinatura = cods.slice().sort().join(\"|\");\n                if (vistos[assinatura]) continue;\n                vistos[assinatura] = true;\n                gruposUnicos.push({ itens: grupoItens, soma: coletados[gi].soma, diff: coletados[gi].diff });\n            }\n\n            if (onStatus) onStatus(\"\");\n\n            var resultado = gruposUnicos;\n            if (onDone) onDone(resultado);\n        }, 0);\n    }\n\n    // ── encontrarCombinacoesComRepeticaoAsync ─────────────────────────────────\n    // Modo Combinar: mesmo item pode aparecer múltiplas vezes (qtd×item).\n    // gen: objeto { valor: number } — incrementar cancela resultado tardio.\n    // onStatus: callback opcional (msg) em vez de document.getElementById.\n    function encontrarCombinacoesComRepeticaoAsync(itens, valor, onDone, cfg) {\n        cfg = cfg || {};\n        var estoqueMinimo   = typeof cfg.estoqueMinimo   === \"number\" ? cfg.estoqueMinimo   : 0;\n        var proibidosEmbutidos = cfg.proibidosEmbutidos != null ? cfg.proibidosEmbutidos : null;\n        var proibidosExtra     = cfg.proibidosExtra     != null ? cfg.proibidosExtra     : null;\n        var maxResultados   = typeof cfg.maxResultados   === \"number\" ? cfg.maxResultados   : MAX_COMBINAR_RESULTADOS;\n        var faixaCombinar   = typeof cfg.faixaCombinar   === \"number\" ? cfg.faixaCombinar   : FAIXA_COMBINAR;\n        var precoSentinel   = typeof cfg.precoSentinel   === \"number\" ? cfg.precoSentinel   : PRECO_SENTINEL_ZERADO;\n        var onStatus        = typeof cfg.onStatus        === \"function\" ? cfg.onStatus      : null;\n        var gen             = cfg.gen || null;\n        var minhaGen        = gen ? gen.valor++ : null;\n\n        if (!itens || !itens.length || !valor || valor <= 0) { if (onDone) onDone([]); return; }\n        if (onStatus) onStatus(\"Calculando...\");\n\n        var pool = itens.filter(function(it) {\n            return Number(it.preco || 0) > precoSentinel && Number(it.estoque || 0) > 0 && !it.usado\n                && !_ehProibidoCliente(it.descricao, proibidosEmbutidos, proibidosExtra);\n        });\n\n        var usosSimulados = {};\n        var resultados    = [];\n        var vistas        = Object.create(null); // assinaturas já exibidas\n        var excluidos     = Object.create(null); // códigos retirados após repetir combinação\n        var tentativas    = 0;\n\n        function _buscarProxima() {\n            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) return;\n            if (resultados.length >= maxResultados) { _entregar(); return; }\n\n            if (++tentativas > maxResultados * 3) { _entregar(); return; }\n            var poolAtual = pool.filter(function(it) {\n                if (excluidos[it.codigo]) return false;\n                return (Number(it.estoque || 0) - (usosSimulados[it.codigo] || 0) - estoqueMinimo) > 0;\n            });\n            if (!poolAtual.length) { _entregar(); return; }\n\n            // _autoEncontrarMelhorComRepeticao JÁ soma FAIXA_COMBINAR ao alvo; o 3º\n            // parâmetro é só a folga EXTRA. Antes passávamos a faixa inteira aqui,\n            // e o Combinar aceitava até +R$80 (40 + 40) em vez dos +R$40 prometidos.\n            var folgaExtra = Math.max(0, faixaCombinar - FAIXA_COMBINAR);\n            var resultado = _autoEncontrarMelhorComRepeticao(poolAtual, valor, folgaExtra, usosSimulados, null, estoqueMinimo);\n            if (!resultado || !resultado.itens || !resultado.itens.length) { _entregar(); return; }\n            // Trava final: nunca abaixo do valor nem acima de valor + faixa.\n            var somaRes = Number(resultado.soma);\n            if (!(somaRes >= valor - FLOAT_EPS && somaRes <= valor + faixaCombinar + FLOAT_EPS)) { _entregar(); return; }\n\n            resultado.itens.forEach(function(it) {\n                usosSimulados[it.codigo] = (usosSimulados[it.codigo] || 0) + 1;\n            });\n            // Mesma combinação de antes (o estoque permitia repetir): não vira\n            // outro card idêntico — tira esses itens das próximas buscas para\n            // aparecer uma alternativa diferente.\n            var assinatura = resultado.itens.map(function(it) { return String(it.codigo); }).sort().join(\"|\");\n            if (vistas[assinatura]) {\n                resultado.itens.forEach(function(it) { excluidos[it.codigo] = true; });\n                setTimeout(_buscarProxima, 0);\n                return;\n            }\n            vistas[assinatura] = true;\n            resultados.push(resultado);\n            setTimeout(_buscarProxima, 0);\n        }\n\n        function _entregar() {\n            if (gen && minhaGen !== null && gen.valor - 1 !== minhaGen) return;\n            if (onStatus) {\n                var n = resultados.length;\n                onStatus(n === 1 ? \"1 combinação encontrada\" : (n > 1 ? n + \" combinações encontradas\" : \"\"));\n            }\n            if (onDone) onDone(resultados);\n        }\n\n        setTimeout(_buscarProxima, 0);\n    }\n\n    // ── _normalizarListaProibidos ────────────────────────────────────────────\n    // Formato ACEITO da lista de palavras proibidas: um termo por linha, em\n    // maiúsculas, sem espaços sobrando, sem vazios e sem repetidos. Aceita\n    // qualquer coisa colada pelo usuário e converte para esse formato:\n    //   - separadores: quebra de linha, vírgula, ponto e vírgula, \"|\", tab;\n    //   - vírgula ENTRE DÍGITOS é decimal e não separa (\"RACAO 1,5KG\");\n    //   - lista JSON colada ([\"A\",\"B\"]) ou array já pronto;\n    //   - aspas/colchetes soltos nas pontas de cada termo são removidos;\n    //   - espaços internos repetidos viram um só.\n    // Retorna { termos, duplicados, texto, alterado }:\n    //   texto    = termos.join(\"\\n\") (o formato aceito);\n    //   alterado = a entrada (texto) não estava no formato aceito.\n    // Usada pelo navegador (campo de Configurações) e pelo servidor\n    // (POST /api/config e config.json), garantindo a mesma regra nos dois.\n    function _normalizarListaProibidos(entrada) {\n        var PROTEGE_DECIMAL = \"@@VIRGULA_DECIMAL@@\";\n        var brutos = null;\n        var original = \"\";\n        if (Array.isArray(entrada)) {\n            brutos = entrada.map(function(t) { return String(t == null ? \"\" : t); });\n            original = null; // array não tem \"formato de texto\" a comparar\n        } else {\n            original = String(entrada == null ? \"\" : entrada);\n            var txt = original;\n            if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1);\n            txt = txt.trim();\n            if (txt.charAt(0) === \"[\") {\n                try {\n                    var arr = JSON.parse(txt);\n                    if (Array.isArray(arr)) brutos = arr.map(function(t) { return String(t == null ? \"\" : t); });\n                } catch (_) { /* não era JSON válido: segue como texto */ }\n            }\n            if (!brutos) {\n                txt = txt.replace(/(\\d),(\\d)/g, \"$1\" + PROTEGE_DECIMAL + \"$2\");\n                brutos = txt.split(/[\\r\\n;|\\t,]+/).map(function(t) {\n                    return t.split(PROTEGE_DECIMAL).join(\",\");\n                });\n            }\n        }\n        var termos = [];\n        var vistos = Object.create(null);\n        var duplicados = 0;\n        for (var i = 0; i < brutos.length; i++) {\n            var t = brutos[i]\n                .replace(/^[\\s\"'`\\[\\]]+|[\\s\"'`\\[\\]]+$/g, \"\")\n                .replace(/\\s+/g, \" \")\n                .toUpperCase();\n            if (!t) continue;\n            if (vistos[t]) { duplicados++; continue; }\n            vistos[t] = true;\n            termos.push(t);\n        }\n        var texto = termos.join(\"\\n\");\n        var alterado = original === null\n            ? false\n            : original.replace(/\\r\\n?/g, \"\\n\").trim() !== texto;\n        return { termos: termos, duplicados: duplicados, texto: texto, alterado: alterado };\n    }\n\n    // ── API pública ───────────────────────────────────────────────────────────\n    return {\n        // Constantes\n        FLOAT_EPS              : FLOAT_EPS,\n        FAIXA_COMBINAR         : FAIXA_COMBINAR,\n        FAIXA_EXCEDENTE_LP     : FAIXA_EXCEDENTE_LP,\n        PRECO_SENTINEL_ZERADO  : PRECO_SENTINEL_ZERADO,\n        MAX_COMBINAR_RESULTADOS: MAX_COMBINAR_RESULTADOS,\n        SEPARADOR_PEDIDOS      : SEPARADOR_PEDIDOS,\n        SEPARADOR_VENDEDOR     : SEPARADOR_VENDEDOR,\n        SEPARADORES_PADRAO     : SEPARADORES_PADRAO,\n        SEPARADOR_UNIDADE_MAXIMA: SEPARADOR_UNIDADE_MAXIMA,\n        LARGURA_SAIDA_MAXIMA   : LARGURA_SAIDA_MAXIMA,\n        SEPARADORES_MODELOS    : SEPARADORES_MODELOS,\n        _unidadeSeparadorValida: _unidadeSeparadorValida,\n        _montarSeparador       : _montarSeparador,\n        _normalizarSeparadores : _normalizarSeparadores,\n        _linhasSeparadoras     : _linhasSeparadoras,\n        _limitesQuantidadeSeparador: _limitesQuantidadeSeparador,\n        LARGURA_SAIDA_PADRAO   : LARGURA_SAIDA_PADRAO,\n        // Funções puras de estoque\n        _qtdMaximaDisponivel               : _qtdMaximaDisponivel,\n        _grupoRespeitaLimites              : _grupoRespeitaLimites,\n        _autoEncontrarMelhor               : _autoEncontrarMelhor,\n        _autoEncontrarMelhorComRepeticao   : _autoEncontrarMelhorComRepeticao,\n        _ehProibidoCliente                 : _ehProibidoCliente,\n        _validarResultadoPadrao            : _validarResultadoPadrao,\n        _validarResultadoLista             : _validarResultadoLista,\n        _formatarCodigosCompactado         : _formatarCodigosCompactado,\n        _diffTermosFaltantes               : _diffTermosFaltantes,\n        _itemBateAlgumTermo                : _itemBateAlgumTermo,\n        _termosSemMatch                    : _termosSemMatch,\n        _normalizarListaProibidos          : _normalizarListaProibidos,\n        _valorMonetario                    : _valorMonetario,\n        _lerTokenCodigo                    : _lerTokenCodigo,\n        _lerGrupoCodigos                   : _lerGrupoCodigos,\n        _dividirPedidosDaLinha             : _dividirPedidosDaLinha,\n        _separarResultadoDaLinha           : _separarResultadoDaLinha,\n        _ehLinhaSeparadora                 : _ehLinhaSeparadora,\n        _contarVisiveis                    : _contarVisiveis,\n        _motivoUnidadeInvalida             : _motivoUnidadeInvalida,\n        _comSeparadoresDePedidos           : _comSeparadoresDePedidos,\n        _larguraVisual                     : _larguraVisual,\n        _quebrarLinhaPedido                : _quebrarLinhaPedido,\n        _juntarLinhasQuebradas             : _juntarLinhasQuebradas,\n        _juntarLinhasDaEntrada             : _juntarLinhasDaEntrada,\n        _ehLinhaPedido                     : _ehLinhaPedido,\n        _ehCabecalhoSecao                  : _ehCabecalhoSecao,\n        _conferirGrupoNoEstoque            : _conferirGrupoNoEstoque,\n        _paradaParaConferencia             : _paradaParaConferencia,\n        // Funções assíncronas de busca\n        encontrarGruposAsync                        : encontrarGruposAsync,\n        encontrarCombinacoesComRepeticaoAsync        : encontrarCombinacoesComRepeticaoAsync\n    };\n}));";
// API do engine também no servidor (mesmas regras do navegador, ex.:
// _normalizarListaProibidos). O wrapper UMD do engine detecta "module".
const _engine = (() => {
    const m = { exports: {} };
    new Function("module", "exports", _ENGINE_SRC)(m, m.exports);
    return m.exports;
})();
let _itensAbaixoMin = 0;               // Itens abaixo do estoqueMinimo incluídos p/ completar a lista
let _catalogoCompleto = [];            // TODOS os itens válidos do banco (sem o corte de maxItens) —
                                        // populado a cada carregarItens(), usado pela busca estendida.
                                        // achado #F da revisão 2026-08-06: NÃO existe mais um cursor
                                        // global aqui (_catalogoCursor foi removido) — cada cliente
                                        // informa seu próprio offset a cada chamada de
                                        // /api/buscar-mais-itens, tornando a rota stateless e segura
                                        // para múltiplos clientes concorrentes (ver handleBuscarMaisItens).

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG MUTÁVEL EM RUNTIME (/api/config aplica sem reiniciar, exceto porta e nome)
// ─────────────────────────────────────────────────────────────────────────────
let _cfgVivo = {
    fbHost:         FDB_HOST,
    fbPath:         FDB_PATH,
    fbPort:         (() => { const p = parseInt(cfg.fbPort  || String(DEFAULTS.fbPort), 10); return _portaValida(p, 1) ? p : DEFAULTS.fbPort; })(),
    fbUser:         (cfg.fbUser     && String(cfg.fbUser).trim())     ? String(cfg.fbUser).trim()     : DEFAULTS.fbUser,
    fbPassword:     (cfg.fbPassword && String(cfg.fbPassword).trim()) ? String(cfg.fbPassword).trim() : DEFAULTS.fbPassword,
    portaEstoque:   PORTA,
    appName:        APP_NAME,
    estoqueMinimo:  (() => { const v = parseFloat(cfg.estoqueMinimo); return (Number.isFinite(v) && v >= 0) ? v : DEFAULTS.estoqueMinimo; })(),
    margemCusto:    (() => { const v = _normalizarMargemCusto(cfg.margemCusto); return v !== null ? v : DEFAULTS.margemCusto; })(),
    maxItens:       (() => { const v = parseInt(cfg.maxItens || "0", 10); return (v >= 100 && v <= MAX_ITENS_TETO) ? v : DEFAULTS.maxItens; })(),
    // Aceita array ou texto (ex.: "A, B; C") no config.json — sempre normalizado.
    proibidosExtra: cfg.proibidos != null ? _engine._normalizarListaProibidos(cfg.proibidos).termos : [],
    // "fbHostFixo": true no config.json trava o host e desliga a correção
    // automática (o host nunca é trocado pela varredura de rede).
    fbHostFixo:     cfg.fbHostFixo === true,
    // true = fbHost/fdbPath foram gravados pela busca automática (não pelo usuário).
    fbHostAuto:     cfg.fbHostAuto === true
};

// Pura: um host conta como "do usuário" quando o config tem fbHost e NÃO está
// marcado com fbHostAuto (gravada pela própria varredura). Exportada para teste.
function _hostEhDoUsuario(conf) {
    return !!(conf && conf.fbHost && String(conf.fbHost).trim()) && conf.fbHostAuto !== true;
}

// ── AVISO DE SEGURANÇA: credencial padrão em uso ──────────────────────────────
// Achado de auditoria: DEFAULTS.fbPassword é o usuário/senha padrão de
// instalação do Firebird ("SYSDBA"/"masterkey"), embutido no código-fonte
// como fallback de conveniência para o primeiro start (sem isso, quem nunca
// configurou config.json nem trocou a senha do banco não conseguiria nem
// começar a usar o sistema). O fallback em si é um trade-off aceito para uma
// ferramenta de rede interna — mas ficar SILENCIOSO sobre estar usando uma
// credencial padrão publicamente conhecida é o problema real. Este aviso não
// muda nenhum comportamento (a conexão seguiria exatamente igual sem ele);
// só garante que quem olha o log sabe que deveria trocar a senha do Firebird
// e/ou preencher config.json, em vez de descobrir isso só quando for tarde.
if (!cfg.fbPassword && _cfgVivo.fbPassword === DEFAULTS.fbPassword) {
    logTs(
        "AVISO SEGURANÇA: nenhuma senha configurada em config.json — conectando com a " +
        "credencial padrão de instalação do Firebird (" + DEFAULTS.fbUser + "/" + DEFAULTS.fbPassword + "). " +
        "Configure fbUser/fbPassword em config.json (ou pelas Configurações na interface) assim que possível.",
        "erro"
    );
}

// Cópias mutáveis da lista e regex de proibidos — atualizadas por _refazerProibidos()
let _proibidosAtivos  = [...PROIBIDOS];
let _proibidosREAtivo = _PROIBIDOS_RE;

// Reconstrói a lista e regex de proibidos a partir dos embutidos + extras do config
function _refazerProibidos(extras) {
    const base = new Set(PROIBIDOS_EMBUTIDOS.map(p => p.toUpperCase().trim()));
    if (Array.isArray(extras)) {
        extras.forEach(p => { const s = String(p).toUpperCase().trim(); if (s) base.add(s); });
    }
    _proibidosAtivos = [...base];
    try {
        const esc = _proibidosAtivos
            .filter(p => p && p.length > 0)
            .map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        _proibidosREAtivo = esc.length ? new RegExp(esc.join("|")) : null;
        logTs("Proibidos atualizados: " + _proibidosAtivos.length + " termos.");
    } catch (e) {
        logTs("AVISO: falha ao recompilar regex de proibidos: " + e.message);
        _proibidosREAtivo = null;
    }
}
// Filtro inicial a partir da lista já normalizada (config.json pode trazer
// texto em vez de array, ou termos repetidos/minúsculos).
_refazerProibidos(_cfgVivo.proibidosExtra);

// ─────────────────────────────────────────────────────────────────────────────
// PERSISTÊNCIA DOS USADOS
// ─────────────────────────────────────────────────────────────────────────────
function carregarUsados() {
    const arr = _lerJsonPersistido(USADOS_PATH, "usados-estoque.json");
    if (arr === undefined) return; // ausente (1º uso) ou corrompido (já logado e preservado)
    if (!Array.isArray(arr)) {
        logErro("AVISO: usados-estoque.json n\u00e3o cont\u00e9m uma lista \u2014 ignorado.");
        return;
    }
    arr.forEach(c => {
        const cod = String(c == null ? "" : c).trim().slice(0, 50);
        if (cod) _usados[cod] = true;
    });
    _usadosCount = Object.keys(_usados).length;
    logTs("Usados carregados: " + _qtd(_usadosCount, "item", "itens") + ".");
}

const DEBOUNCE_GRAVACAO_MS = 600;
const _gravadorUsados = _criarGravadorJson(
    USADOS_PATH, "salvarUsados", () => Object.keys(_usados), DEBOUNCE_GRAVACAO_MS
);
function salvarUsados() { _gravadorUsados.agendar(); }

carregarUsados();

// ─────────────────────────────────────────────────────────────────────────────
// PERSISTÊNCIA DA LISTA PERSONALIZADA (modo automático)
// Mesmo esquema usado para usados-estoque.json: lida uma vez no startup e
// gravada (com pequeno debounce) a cada alteração feita pelo cliente via
// POST /api/lista-personalizada — assim ela sobrevive a reinicializações do
// servidor e a F5 na página, em vez de viver só na memória do navegador.
// ─────────────────────────────────────────────────────────────────────────────
let _listaPersonalizada = []; // [{codigo, estoqueParada}, ...] — estoqueParada pode ser null

// Nunca confia cegamente no que vem do disco ou do POST do cliente: valida e
// normaliza item a item, descartando qualquer entrada malformada em vez de
// deixar o resto do sistema (parser/HTML) quebrar com dado inesperado.
// Retorna { itens, duplicatas, cortados, limite } em vez de só o array —
// duplicatas/cortados existem pra quem chama poder logar/avisar a causa
// EXATA de qualquer código que não entrou (nunca misturar as duas: "removido
// por ser duplicata" e "removido por exceder o limite de MAX_ITENS_LP" são
// motivos diferentes, e uma mensagem genérica atribuindo tudo a "duplicata"
// seria falsa quando o motivo real é o limite).
function _sanitizarListaPersonalizada(arr) {
    const MAX_ITENS_LP = 1000;
    const out = [];
    // A lista personalizada NUNCA pode ter código duplicado — ponto único de
    // gravação (todo POST /api/lista-personalizada passa por aqui, sem
    // exceção), então é aqui que essa garantia vale de verdade, não importa
    // se o cliente já deduplicou ou não. 1ª ocorrência vence (mesmo critério
    // já usado na reconciliação de _lpEstoquesReais, ver carregarItens()).
    const vistos = new Set();
    let duplicatas = 0;
    let cortados = 0;
    if (!Array.isArray(arr)) return { itens: out, duplicatas, cortados, limite: MAX_ITENS_LP };
    for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (!it || typeof it !== "object") continue;
        const codigo = String(it.codigo == null ? "" : it.codigo).trim().slice(0, 50);
        if (!codigo) continue;
        if (vistos.has(codigo)) { duplicatas++; continue; } // duplicata — não conta pro limite
        if (out.length >= MAX_ITENS_LP) { cortados++; continue; } // único, mas excedeu o limite
        vistos.add(codigo);
        let estoqueParada = null;
        if (it.estoqueParada != null && it.estoqueParada !== "") {
            const n = Number(it.estoqueParada);
            if (Number.isFinite(n) && n >= 0) estoqueParada = n;
        }
        out.push({ codigo, estoqueParada });
    }
    return { itens: out, duplicatas, cortados, limite: MAX_ITENS_LP };
}

function carregarListaPersonalizada() {
    const arr = _lerJsonPersistido(LISTA_PERSONALIZADA_PATH, "lista-personalizada.json");
    if (arr === undefined) return; // ausente (1º uso) ou corrompido (já logado e preservado)
    const resultado = _sanitizarListaPersonalizada(arr);
    _listaPersonalizada = resultado.itens;
    logTs("Lista personalizada carregada: " + _qtd(_listaPersonalizada.length, "c\u00f3digo", "c\u00f3digos") + "." +
          (resultado.duplicatas ? " (" + _qtd(resultado.duplicatas, "duplicata ignorada", "duplicatas ignoradas") + " no arquivo)" : "") +
          (resultado.cortados   ? " (" + _qtd(resultado.cortados, "ignorado", "ignorados") + " por exceder o limite de " + resultado.limite + ")" : ""));
}

const _gravadorLista = _criarGravadorJson(
    LISTA_PERSONALIZADA_PATH, "salvarListaPersonalizadaDisco", () => _listaPersonalizada, DEBOUNCE_GRAVACAO_MS
);
function salvarListaPersonalizadaDisco() { _gravadorLista.agendar(); }

carregarListaPersonalizada();

// ─────────────────────────────────────────────────────────────────────────────
// DECODER WINDOWS-1252
// ─────────────────────────────────────────────────────────────────────────────
let _decoder = null;
try { _decoder = new TextDecoder("windows-1252"); } catch (_) {}

function decodRow(row) {
    if (!row) return {};
    const out  = {};
    const keys = Object.keys(row); // mais rápido que for...in: não percorre protótipo
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        out[k] = (Buffer.isBuffer(row[k]) && _decoder)
            ? _decoder.decode(row[k])
            : row[k];
    }
    return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// QUERY COM ISOLATION_READ_UNCOMMITTED (sempre desfeita com rollback)
// ─────────────────────────────────────────────────────────────────────────────
function query(db, sql, params, ms) {
    return new Promise(resolve => {
        const tms = Math.max(ms || 0, 10000);
        const _to = setTimeout(() => {
            resolve({ e: new Error("Timeout após " + Math.round(tms / 1000) + "s"), rows: [] });
        }, tms);
        db.transaction(Firebird.ISOLATION_READ_UNCOMMITTED, (errTx, tx) => {
            if (errTx) { clearTimeout(_to); return resolve({ e: errTx, rows: [] }); }
            tx.query(sql, params || [], (e, rows) => {
                clearTimeout(_to);
                tx.rollback(() => {});
                resolve({ e, rows: (rows || []).map(decodRow) });
            });
        });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// DETECTAR CAMPOS DE TABELA
// ─────────────────────────────────────────────────────────────────────────────
async function camposTabela(db, nome) {
    const r = await query(
        db,
        "SELECT TRIM(RF.RDB$FIELD_NAME) AS C FROM RDB$RELATION_FIELDS RF " +
        "WHERE TRIM(RF.RDB$RELATION_NAME) = ?",
        [String(nome).toUpperCase()],
        15000
    );
    const set = new Set();
    if (!r.e && r.rows) {
        r.rows.forEach(row => {
            const c = String(row.C || "").trim().toUpperCase();
            // Só aceita nomes de coluna no formato de identificador padrão —
            // ver comentário em identificadorSqlValido() no topo do arquivo.
            if (c && identificadorSqlValido(c)) set.add(c);
        });
    }
    return set;
}

// ─────────────────────────────────────────────────────────────────────────────
// LISTAR TODAS AS TABELAS DO USUÁRIO NO BANCO
// ─────────────────────────────────────────────────────────────────────────────
async function listarTabelas(db) {
    const r = await query(
        db,
        "SELECT TRIM(RDB$RELATION_NAME) AS T FROM RDB$RELATIONS " +
        "WHERE RDB$SYSTEM_FLAG = 0 AND RDB$VIEW_BLR IS NULL " +
        "ORDER BY RDB$RELATION_NAME",
        [], 15000
    );
    const tabelas = [];
    if (!r.e && r.rows) {
        r.rows.forEach(row => {
            const t = String(row.T || "").trim().toUpperCase();
            // Mesma validação de camposTabela() — só aceita nomes de tabela
            // no formato de identificador padrão antes de virarem candidatos
            // a entrar cru numa string SQL.
            if (t && identificadorSqlValido(t)) tabelas.push(t);
        });
    }
    return tabelas;
}

// ─────────────────────────────────────────────────────────────────────────────
// DETECTAR TABELA DE PRODUTOS AUTOMATICAMENTE
// Tenta candidatos por prioridade; valida pelas colunas ESTOQUE e DESCRICAO.
// ─────────────────────────────────────────────────────────────────────────────
async function detectarTabelaProduto(db) {
    const tabelasUsuario = await listarTabelas(db);
    logTs("Tabelas no banco (" + tabelasUsuario.length + "): " + tabelasUsuario.join(", "));

    // Candidatos em ordem de prioridade (nomes comuns no ERP)
    // ESTOQUE é o nome padrão da tabela de produtos no ERP
    const candidatos = [
        "ESTOQUE", "PRODUTO", "PRODUTOS", "CADPRODUTO", "CADPROD", "CADASTROPRODUTO",
        "CADESTOQUE", "CADEST",
        "ITEM", "ITENS", "CADITEM",
        "MERCADORIA", "MERCADORIAS",
        "PROD", "PRODS"
    ];

    // Filtra apenas os que realmente existem no banco
    const existentes = candidatos.filter(c => tabelasUsuario.includes(c));

    // Adiciona qualquer tabela do banco que contenha "PROD" ou "ESTOQUE" no nome
    for (const t of tabelasUsuario) {
        if ((t.includes("PROD") || t.includes("ESTOQUE") || t.includes("ITEM") || t.includes("MERC"))
            && !existentes.includes(t)) {
            existentes.push(t);
        }
    }

    logTs("Candidatas a tabela de produtos: " + (existentes.length ? existentes.join(", ") : "nenhuma"));

    // Valida cada candidata: precisa ter coluna de estoque E de descrição.
    // Mesmas listas usadas por _mapearColunas() — antes eram cópias separadas
    // e divergentes (QTDATUAL2/QTATU2 só existiam aqui): a tabela era aceita na
    // detecção e depois a carga falhava com "colunas essenciais não encontradas".
    const colsEstoque = COLUNAS_CANDIDATAS.est;
    const colsDesc    = COLUNAS_CANDIDATAS.desc;
    const colsCod     = COLUNAS_CANDIDATAS.cod;

    for (const tabela of existentes) {
        const campos = await camposTabela(db, tabela);
        if (campos.size === 0) continue;
        const temEst  = colsEstoque.some(c => campos.has(c));
        const temDesc = colsDesc.some(c => campos.has(c));
        const temCod  = colsCod.some(c => campos.has(c));
        logTs("  " + tabela + ": " + campos.size + " campos | estoque=" + temEst + " | desc=" + temDesc + " | cod=" + temCod);
        if (!temEst && temDesc && temCod) {
            // Loga colunas para ajudar a identificar o campo de estoque
            logTs("    Colunas de " + tabela + ": " + [...campos].join(", "));
        }
        if (temEst && temDesc && temCod) {
            logTs("Tabela de produtos selecionada: " + tabela);
            return { nomTabela: tabela, campos };
        }
    }

    // Última tentativa: qualquer tabela com ESTOQUE
    for (const tabela of tabelasUsuario) {
        if (existentes.includes(tabela)) continue;
        const campos = await camposTabela(db, tabela);
        if (campos.size === 0) continue;
        if (colsEstoque.some(c => campos.has(c)) && colsDesc.some(c => campos.has(c))) {
            logTs("Tabela com ESTOQUE encontrada (fallback): " + tabela);
            return { nomTabela: tabela, campos };
        }
    }

    return null; // não encontrou
}

// ─────────────────────────────────────────────────────────────────────────────
// toISO — normaliza campo de data do Firebird para YYYY-MM-DD
// ─────────────────────────────────────────────────────────────────────────────
function toISO(val) {
    if (!val) return null;
    if (val instanceof Date) {
        return val.getUTCFullYear() + "-" + p2(val.getUTCMonth() + 1) + "-" + p2(val.getUTCDate());
    }
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s))  return s;
    if (/^\d{4}-\d{2}-\d{2}T/.test(s))  return s.substring(0, 10);
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
        return d.getUTCFullYear() + "-" + p2(d.getUTCMonth() + 1) + "-" + p2(d.getUTCDate());
    }
    return s.length >= 10 ? s.substring(0, 10) : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// NORMALIZAR CÓDIGO NUMÉRICO
// ─────────────────────────────────────────────────────────────────────────────
// Alguns bancos guardam o código de produto como coluna NUMÉRICA (INTEGER/
// BIGINT), não texto. Nesse caso, CAST(colCod AS VARCHAR) perde qualquer zero
// à esquerda que o usuário tenha digitado ao cadastrar na lista personalizada
// (ex.: "04567" no cadastro vira "4567" ao vir do banco) — uma comparação de
// string exata (WHERE ... IN ('04567')) nunca bate contra "4567", fazendo um
// código que existe e tem estoque parecer "excluído do banco". Esta função
// normaliza um código puramente numérico removendo os zeros à esquerda, pra
// permitir comparar as duas formas como equivalentes. Retorna null se o
// código não é só dígitos (ex.: contém letras) — nesse caso não há
// ambiguidade de zero à esquerda a resolver.
function _normalizarCodigoNumerico(codigo) {
    const s = String(codigo == null ? "" : codigo).trim();
    if (!/^\d+$/.test(s)) return null;
    const semZeros = s.replace(/^0+/, "");
    return semZeros === "" ? "0" : semZeros; // "000" -> "0", nunca string vazia
}

// ─────────────────────────────────────────────────────────────────────────────
// CÓDIGO PADRÃO DE 5 DÍGITOS
// ─────────────────────────────────────────────────────────────────────────────
// Regra de negócio confirmada: todo código deste catálogo tem exatamente 5
// dígitos (ex.: 7403 -> 07403, 703 -> 00703, 8883 -> 08883). Diferente de
// _normalizarCodigoNumerico() acima (que só REMOVE zeros à esquerda — útil
// quando o banco tem MENOS dígitos que o digitado), esta função ACRESCENTA
// zeros à esquerda até completar 5 dígitos — necessária quando o usuário
// digita o código "encurtado" (sem os zeros de preenchimento) na lista
// personalizada, mas o banco guarda a forma completa de 5 dígitos. Sem isso,
// a busca só tentava a forma exata e a mais curta, nunca a preenchida —
// "8883" nunca virava "08883" na tentativa de busca, gerando falso "código
// não existe mais no banco" para itens que existem e têm estoque normal.
// Códigos com 5+ dígitos voltam inalterados (nada a preencher). Retorna null
// se não é só dígitos (mesma regra de _normalizarCodigoNumerico).
function _codigoPadrao5Digitos(codigo) {
    const s = String(codigo == null ? "" : codigo).trim();
    if (!/^\d+$/.test(s)) return null;
    if (s.length >= 5) return s;
    return "0".repeat(5 - s.length) + s;
}

// ─────────────────────────────────────────────────────────────────────────────
// VERIFICAR PROIBIDOS
// ─────────────────────────────────────────────────────────────────────────────
function ehProibido(descricao) {
    if (!descricao) return false;
    const upper = String(descricao).toUpperCase();
    // Usa a cópia mutável — pode ser reconstruída via /api/config sem reiniciar
    if (_proibidosREAtivo) return _proibidosREAtivo.test(upper);
    if (!_proibidosAtivos.length) return false;
    return _proibidosAtivos.some(p => p && upper.indexOf(p) !== -1);
}

// ─────────────────────────────────────────────────────────────────────────────
// REORDENAR FILA: não-usados (por estoque desc) → usados (por estoque desc)
// ─────────────────────────────────────────────────────────────────────────────
function reordenarFila() {
    // Passagem única: particiona em não-usados e usados, sem percorrer o array duas vezes
    const a = [];
    const b = [];
    for (let i = 0; i < _itensBrutos.length; i++) {
        const item = _itensBrutos[i];
        (_usados[item.codigo] ? b : a).push(item);
    }
    _itensOrdenados = a.concat(b);
    _itensJsonCache = null; // fila (ou flag "usado") mudou — /api/itens re-serializa
}

// ─────────────────────────────────────────────────────────────────────────────
// CARREGAR ITENS DO BANCO
// Dividido em etapas puras (testáveis sem banco) + um orquestrador:
//   _mapearColunas → _montarSqlPrincipal / _montarSqlListaPersonalizada →
//   _processarLinhasPrincipais / _reconciliarListaPersonalizada →
//   _aplicarResultadoCarga.
// ─────────────────────────────────────────────────────────────────────────────

// Candidatos por papel, em ordem de prioridade (ERP primeiro).
const COLUNAS_CANDIDATAS = Object.freeze({
    cod:   ["CODIGO", "CODPRODUTO", "ID", "COD"],
    desc:  ["DESCRICAO", "DESCR", "NOME"],
    est:   ["QTD_ATUAL", "QTDATUAL", "QTD_ATU",
            "QTATU", "QTATUAL", "QTDISPONIVEL", "QTESTATU", "SALDOATU", "SALDOATUAL", "ESTOQUEATU",
            "ESTOQUE", "QT_ESTOQUE", "QTESTOQUE", "SALDO", "QTDESTOQUE", "QTD_ESTOQUE",
            "QT", "QUANTIDADE", "QUANTIDADEATU", "QTREAL", "ESTOQUEREAL", "ESTOQUEEFETIVO"],
    bar:   ["CODBARRAS", "EAN", "BARRAS", "CODBARRA", "CODEAN", "BARCODE", "EAN13", "REFERENCIA"],
    prc:   ["PRECO", "PRECO1", "PVENDA", "PRECOVENDA", "PRECO_VENDA", "VAL_VEND", "PRECOUNIT", "PRECOUNITARIO"],
    // Custo de compra (Modo Automático "Custo de compra"): no ERP é CUSTOCOMPR.
    cst:   ["CUSTOCOMPR", "CUSTO_COMPRA", "CUSTOCOMPRA", "PRECO_CUSTO", "PRECOCUSTO", "PCUSTO", "VALORCUSTO", "CUSTOMEDIO", "CUSTO_MEDIO", "CUSTO"],
    ultV:  ["ULT_VENDA", "ULTVENDA", "ULTIMAVENDA", "ULTIMA_VENDA", "DTVENDA", "DT_VENDA", "ULTIMOSAIDA", "ULTIMA_SAIDA"],
    ativo: ["ATIVO", "ATIVADO", "SITUACAO", "STATUS"]
});

const SQL_QUERY_PRINCIPAL_TIMEOUT_MS = 120000;
const LOTE_LP = 400; // tamanho de cada IN(...) da consulta da lista personalizada

function _mapearColunas(campos) {
    const pick = candidatos => candidatos.find(c => campos.has(c)) || null;
    const cols = {};
    for (const papel of Object.keys(COLUNAS_CANDIDATAS)) cols[papel] = pick(COLUNAS_CANDIDATAS[papel]);
    return cols;
}

// Expressões SQL compartilhadas pelas duas consultas. Os nomes de coluna vêm
// de introspecção do schema e já passaram por identificadorSqlValido() — não
// são entrada HTTP; identificadores não são parametrizáveis no Firebird.
//
// DESCRICAO usa SUBSTRING antes do CAST: CAST(col AS VARCHAR(120)) de um texto
// MAIOR que 120 lança "string right truncation" no Firebird e derruba a carga
// inteira; SUBSTRING corta sem erro (também funciona com BLOB SUB_TYPE TEXT).
function _expressoesSql(cols) {
    return {
        cod:  "TRIM(CAST(p." + cols.cod + " AS VARCHAR(30)))",
        desc: "TRIM(CAST(SUBSTRING(p." + cols.desc + " FROM 1 FOR 120) AS VARCHAR(120)))",
        est:  "CAST(p." + cols.est + " AS DOUBLE PRECISION)",
        bar:  cols.bar  ? "TRIM(CAST(p." + cols.bar + " AS VARCHAR(60)))" : "CAST('' AS VARCHAR(60))",
        prc:  cols.prc  ? "CAST(p." + cols.prc + " AS DOUBLE PRECISION)" : "CAST(0.00 AS DOUBLE PRECISION)",
        cst:  cols.cst  ? "CAST(p." + cols.cst + " AS DOUBLE PRECISION)" : "CAST(NULL AS DOUBLE PRECISION)",
        ultV: cols.ultV ? "CAST(p." + cols.ultV + " AS DATE)"            : "CAST(NULL AS DATE)",
        // ATIVO em VARCHAR(255), não VARCHAR(1): colunas SITUACAO/STATUS com
        // texto ("ATIVO", "INATIVO") estouravam o CAST e a query inteira
        // falhava. A regra continua sendo igualdade EXATA com a blacklist
        // (mesma de _valorColunaIndicaInativo) — "INATIVO" não vira "I".
        ativo: cols.ativo ? "TRIM(CAST(p." + cols.ativo + " AS VARCHAR(255)))" : "CAST(NULL AS VARCHAR(255))"
    };
}

function _montarSqlPrincipal(nomTabela, cols, marcadores) {
    const ex = _expressoesSql(cols);
    // Filtro ATIVO por blacklist: exclui apenas marcadores explícitos de
    // inativo (ver _marcadoresInativos); os demais valores contam como ativo.
    const whereAtivo = cols.ativo
        ? "AND (p." + cols.ativo + " IS NULL OR " + ex.ativo + " NOT IN (" +
          (marcadores || ATIVO_VALORES_INATIVOS).map(v => "'" + v + "'").join(", ") + "))"
        : "";
    // Só estoque REAL (> 0): itens zerados nunca entram na lista de sugestões.
    // Zerado/negativado/excluído da lista personalizada é detectado pela
    // consulta dedicada (_montarSqlListaPersonalizada), que não tem esse filtro.
    return [
        "SELECT FIRST " + SQL_LIMIT_BRUTO,
        "  " + ex.cod  + " AS CODIGO,",
        "  " + ex.desc + " AS DESCRICAO,",
        "  " + ex.bar  + " AS CODBARRAS,",
        "  " + ex.est  + " AS ESTOQUE,",
        "  " + ex.prc  + " AS PRECO,",
        "  " + ex.cst  + " AS CUSTO,",
        "  " + ex.ultV + " AS ULTIMAVENDA",
        "FROM " + nomTabela + " p",
        "WHERE " + ex.est + " > 0",
        whereAtivo,
        "ORDER BY " + ex.est + " DESC"
    ].filter(Boolean).join("\n");
}

// Descobre os marcadores de inativo do banco (só leitura). Falha na contagem
// não derruba a carga: vale a lista padrão.
async function _detectarMarcadoresInativos(db, nomTabela, cols, banco) {
    if (!cols.ativo) return ATIVO_VALORES_INATIVOS;
    let marcadores = ATIVO_VALORES_INATIVOS;
    if (COLUNAS_ATIVO_COM_NUMERO.indexOf(cols.ativo) !== -1) {
        const chave = banco + "|" + nomTabela + "|" + cols.ativo;
        const r = await query(db, _montarSqlContagemAtivo(nomTabela, cols), [], PRAZO_CONTAGEM_ATIVO_MS);
        if (r.e) {
            logErro("ERRO contagem da coluna " + cols.ativo + " (não-fatal): " + _mensagemErro(r.e));
            marcadores = _marcadoresPorBanco.get(chave) || marcadores;
        } else {
            marcadores = _marcadoresInativos(cols.ativo, r.rows);
            _marcadoresPorBanco.set(chave, marcadores);
        }
    }
    logTs("Produtos inativos ficam de fora (coluna " + cols.ativo + ", valores " + marcadores.join("/") + ").");
    return marcadores;
}

// Sem "FIRST n": um mesmo código duplicado no ERP fazia o FIRST cortar linhas
// de OUTROS códigos do lote. O IN(...) já limita o resultado.
function _montarSqlListaPersonalizada(nomTabela, cols, qtdParametros) {
    const ex = _expressoesSql(cols);
    return [
        "SELECT",
        "  " + ex.cod   + " AS CODIGO,",
        "  " + ex.desc  + " AS DESCRICAO,",
        "  " + ex.est   + " AS ESTOQUE,",
        "  " + ex.prc   + " AS PRECO,",
        "  " + ex.cst   + " AS CUSTO,",
        "  " + ex.ativo + " AS ATIVO",
        "FROM " + nomTabela + " p",
        "WHERE " + ex.cod + " IN (" + new Array(qtdParametros).fill("?").join(",") + ")"
    ].join("\n");
}

// Todas as formas de busca de cada código (exata, sem zeros à esquerda,
// preenchida a 5 dígitos) — coluna numérica no banco perde zeros no CAST, e o
// usuário pode digitar o código "encurtado". Nada é descartado aqui.
function _formasBuscaCodigos(lista) {
    const formas = new Set();
    for (const lp of lista) {
        const cod = lp && lp.codigo;
        if (!cod) continue;
        formas.add(cod);
        const semZeros = _normalizarCodigoNumerico(cod);
        if (semZeros !== null) formas.add(semZeros);
        const pad5 = _codigoPadrao5Digitos(cod);
        if (pad5 !== null) formas.add(pad5);
    }
    return Array.from(formas);
}

// Reconcilia as linhas da consulta dedicada com a lista personalizada,
// indexando SEMPRE pelo código exatamente como está na lista (chave usada pelo
// cliente). Ordem de tentativa: exata → preenchida a 5 dígitos → sem zeros.
// Primeira ocorrência de cada código no banco vence.
function _reconciliarListaPersonalizada(lista, rows, temColunaAtivo, marcadores) {
    const porCodigoExato = new Map();
    const porNormalizado = new Map();
    const porPadrao5     = new Map();
    for (const row of rows) {
        const codDB = String(row.CODIGO || "").trim();
        if (!codDB || porCodigoExato.has(codDB)) continue;
        const est  = Number(row.ESTOQUE != null ? row.ESTOQUE : NaN);
        const prc  = Number(row.PRECO   != null ? row.PRECO   : NaN);
        const cst  = Number(row.CUSTO   != null ? row.CUSTO   : NaN);
        const desc = String(row.DESCRICAO || "").trim();
        const registro = {
            estoque:   Number.isFinite(est) ? Math.round(est * 1000) / 1000 : null,
            preco:     Number.isFinite(prc) ? Math.round(prc * 100)  / 100  : null,
            custo:     Number.isFinite(cst) ? Math.round(cst * 100)  / 100  : null,
            descricao: desc || null,
            // null = banco sem coluna de status ("não dá pra verificar"), nunca "inativo"
            ativo:     temColunaAtivo ? !_valorColunaIndicaInativo(row.ATIVO, marcadores) : null
        };
        porCodigoExato.set(codDB, registro);
        const norm = _normalizarCodigoNumerico(codDB);
        if (norm !== null && !porNormalizado.has(norm)) porNormalizado.set(norm, registro);
        const pad5 = _codigoPadrao5Digitos(codDB);
        if (pad5 !== null && !porPadrao5.has(pad5)) porPadrao5.set(pad5, registro);
    }
    const mapa = Object.create(null);
    for (const lp of lista) {
        const cod = lp.codigo;
        let registro = porCodigoExato.get(cod);
        if (!registro) {
            const pad5 = _codigoPadrao5Digitos(cod);
            if (pad5 !== null) registro = porPadrao5.get(pad5);
        }
        if (!registro) {
            const norm = _normalizarCodigoNumerico(cod);
            if (norm !== null) registro = porNormalizado.get(norm);
        }
        if (registro) mapa[cod] = registro;
    }
    return mapa;
}

// Consulta dedicada da lista personalizada, em lotes. Falha de lote NUNCA
// derruba a carga principal. Retorna { mapa, completo }:
//   mapa     — null se NENHUM lote funcionou (nada utilizável);
//   completo — true só se TODOS os lotes funcionaram (ausência = não existe).
async function _consultarListaPersonalizada(db, nomTabela, cols, lista, marcadores) {
    if (!lista.length) return { mapa: Object.create(null), completo: true };
    const formas = _formasBuscaCodigos(lista);
    const linhas = [];
    let lotes = 0;
    let lotesComErro = 0;
    for (let i = 0; i < formas.length; i += LOTE_LP) {
        const lote = formas.slice(i, i + LOTE_LP);
        lotes++;
        const r = await query(db, _montarSqlListaPersonalizada(nomTabela, cols, lote.length), lote, LP_QUERY_TIMEOUT_MS);
        if (r.e) {
            lotesComErro++;
            logErro("ERRO consulta lista personalizada, lote " + lotes + " (não-fatal): " + String(r.e.message || r.e));
        } else {
            for (const row of r.rows) linhas.push(row);
        }
    }
    logTs("Lista personalizada: " + _qtd(formas.length, "forma", "formas") + " de código em " + _qtd(lotes, "lote", "lotes") + ", " +
          _qtd(linhas.length, "linha encontrada", "linhas encontradas") +
          (lotesComErro ? " — " + _qtd(lotesComErro, "lote falhou", "lotes falharam") : "") + ".");
    if (lotesComErro === lotes) return { mapa: null, completo: false };
    const mapa = _reconciliarListaPersonalizada(lista, linhas, !!cols.ativo, marcadores);
    const naoReconciliados = lista.map(lp => lp.codigo).filter(cod => !(cod in mapa));
    if (naoReconciliados.length) {
        logTs("Lista personalizada: " + naoReconciliados.length + " de " + _qtd(lista.length, "código", "códigos") + " sem correspondência" +
              (lotesComErro ? " (resultado PARCIAL — não serão acusados como inexistentes)" : "") + ": " +
              naoReconciliados.slice(0, 20).join(", ") + (naoReconciliados.length > 20 ? "..." : ""));
    }
    return { mapa, completo: lotesComErro === 0 };
}

// Aplica filtros (descrição vazia, proibidos, estoque arredondado <= 0, código
// vazio/duplicado) e separa acima/abaixo do estoque mínimo. Varre TODAS as
// linhas para montar o catálogo completo (busca estendida); a lista enviada
// ao cliente é cortada em maxItens. A query já ordena por estoque DESC, então
// a concatenação acima+abaixo preserva a ordem.
function _processarLinhasPrincipais(rows, estoqueMinimo, maxItens) {
    const itensAcima  = [];
    const itensAbaixo = [];
    const codigosVistos = new Set();
    for (const row of rows) {
        const desc = String(row.DESCRICAO || "").trim();
        const cod  = String(row.CODIGO || "").trim();
        const est  = Number(row.ESTOQUE != null ? row.ESTOQUE : 0);
        if (!desc || !cod || ehProibido(desc)) continue;
        // Decide pelo valor JÁ ARREDONDADO (o que o cliente exibe): resíduo de
        // ponto flutuante (ex.: 0,0004) é "> 0" no SQL mas viraria estoque 0 na tela.
        if (!Number.isFinite(est)) continue;
        const estArredondado = Math.round(est * 1000) / 1000;
        if (estArredondado <= 0) continue;
        if (codigosVistos.has(cod)) continue;
        codigosVistos.add(cod);
        const preco = Number(row.PRECO || 0);
        const custo = row.CUSTO == null ? NaN : Number(row.CUSTO);
        const item = {
            codigo:      cod,
            descricao:   desc,
            codbarras:   String(row.CODBARRAS || "").trim(),
            estoque:     estArredondado,
            preco:       Number.isFinite(preco) ? Math.round(preco * 100) / 100 : 0,
            // null = banco sem coluna de custo (ou custo vazio)
            custo:       Number.isFinite(custo) ? Math.round(custo * 100) / 100 : null,
            ultimaVenda: row.ULTIMAVENDA ? toISO(row.ULTIMAVENDA) : null
        };
        (estArredondado >= estoqueMinimo ? itensAcima : itensAbaixo).push(item);
    }
    const catalogo = itensAcima.concat(itensAbaixo);
    const itens    = catalogo.slice(0, maxItens);
    const nAcima   = Math.min(itensAcima.length, maxItens);
    return { catalogo, itens, nAcima, nAbaixo: itens.length - nAcima };
}

function _conectarFirebird(conf) {
    return new Promise(resolve => {
        try {
            Firebird.attach({
                host:      conf.fbHost,
                port:      conf.fbPort,
                database:  conf.fbPath,
                user:      conf.fbUser,
                password:  conf.fbPassword,
                role:      null,
                pageSize:  4096,
                charset:   "UTF8",
                isolation: Firebird.ISOLATION_READ_COMMITTED
            }, (err, db) => resolve(err ? { e: err, sincrono: false } : { db }));
        } catch (e) {
            // attach() lançou antes do callback (config rejeitada pelo driver)
            resolve({ e, sincrono: true });
        }
    });
}

function _desconectar(db) {
    try { db.detach(); } catch (e) { logErro("AVISO detach: " + String((e && e.message) || e)); }
}

function _mensagemErro(e) { return String((e && e.message) || e); }

// Pede uma recarga: inicia agora se nada estiver carregando; senão marca como
// pendente e ela roda automaticamente quando a carga atual terminar (antes o
// pedido era descartado e a config/lista nova só valia no próximo "Atualizar").
function _solicitarRecarga(motivo) {
    if (_loadLock) {
        _recargaPendente = true;
        logTs("Recarga solicitada (" + motivo + ") durante uma carga — agendada para logo após.");
        return "agendada";
    }
    carregarItens().catch(e => logErro("ERRO recarga (" + motivo + "): " + _mensagemErro(e)));
    return "iniciada";
}

// Encerra a carga `gen`: só a carga ATUAL mexe no lock e no erro. Uma carga
// obsoleta (outra já começou depois dela) não toca em nada.
function _encerrarCarga(gen, erroMsg) {
    if (gen !== _cargaGen || !_loadLock) return;
    if (erroMsg) {
        _erroConexao = erroMsg;
        _lpConfiavel = false;
        logErro("ERRO: " + erroMsg);
    }
    _carregando = _loadLock = false;
    if (_recargaPendente) {
        _recargaPendente = false;
        // Síncrono de propósito: carregarItens() religa _carregando antes de
        // qualquer requisição ser atendida, então nenhum cliente enxerga um
        // "!carregando" com dados que ainda não refletem o pedido pendente.
        carregarItens().catch(e => logErro("ERRO recarga pendente: " + _mensagemErro(e)));
    }
}

// Carga atual sempre aplica. Carga atrasada (terminou depois do timeout) só
// aplica se nenhuma carga mais nova estiver rodando nem já tiver aplicado —
// melhor dado real atrasado do que só a mensagem de timeout.
function _podeAplicarCarga(gen) {
    if (gen === _cargaGen) return true;
    return !_loadLock && gen > _genAplicada;
}

async function _executarCarga(gen) {
    // Snapshot: /api/config pode alterar _cfgVivo no meio da carga.
    const conf = Object.assign({}, _cfgVivo);
    logTs("Conectando ao banco: " + conf.fbHost + ":" + conf.fbPath);

    const con = await _conectarFirebird(conf);
    if (con.e) {
        _encerrarCarga(gen, (con.sincrono ? "Erro ao iniciar conexão: " : "Falha na conexão: ") + _mensagemErro(con.e));
        if (!con.sincrono) _agendarScanRedeSeAuto("falha de conex\u00e3o");
        return false;
    }

    const db = con.db;
    let resultado = null;
    let erroMsg   = null;
    let nomTabela = "";
    let cols      = null;
    // Snapshot da lista personalizada: a reconciliação usa exatamente a lista
    // consultada, mesmo que um POST a substitua no meio da carga.
    const listaLp  = _listaPersonalizada;
    const versaoLp = _lpVersao;
    try {
        logTs("Conectado! Detectando tabela de produtos no banco...");
        const detectado = await detectarTabelaProduto(db);
        if (!detectado) {
            erroMsg = "Nenhuma tabela de produtos encontrada. Verifique o log acima para ver as tabelas disponíveis.";
        } else {
            nomTabela = detectado.nomTabela;
            cols = _mapearColunas(detectado.campos);
            const camposLog = [
                "tabela=" + nomTabela,
                "COD="    + (cols.cod   || "?"),
                "DESC="   + (cols.desc  || "?"),
                "EST="    + (cols.est   || "?"),
                "BAR="    + (cols.bar   || "-"),
                "PRECO="  + (cols.prc   || "-"),
                "CUSTO="  + (cols.cst   || "-"),
                "ULTV="   + (cols.ultV  || "-"),
                "ATIVO="  + (cols.ativo || "-")
            ].join(" | ");
            if (gen === _cargaGen) _camposLog = camposLog;
            logTs("Colunas: " + camposLog);

            if (!cols.cod || !cols.desc || !cols.est) {
                erroMsg = "Colunas essenciais (CODIGO, DESCRICAO, ESTOQUE) não encontradas em " + nomTabela +
                          ". Colunas disponíveis: " + [...detectado.campos].slice(0, 30).join(", ");
            } else {
                const marcadores = await _detectarMarcadoresInativos(db, nomTabela, cols, conf.fbHost + ":" + conf.fbPath);
                logTs("Executando consulta de estoque disponível...");
                const r = await query(db, _montarSqlPrincipal(nomTabela, cols, marcadores), [], SQL_QUERY_PRINCIPAL_TIMEOUT_MS);
                if (r.e) {
                    erroMsg = "Erro na consulta: " + _mensagemErro(r.e);
                } else {
                    const lp = await _consultarListaPersonalizada(db, nomTabela, cols, listaLp, marcadores);
                    logTs(_qtd(r.rows.length, "linha bruta", "linhas brutas") + ". Filtrando...");
                    resultado = {
                        proc: _processarLinhasPrincipais(r.rows, conf.estoqueMinimo, conf.maxItens),
                        lp
                    };
                }
            }
        }
    } catch (e) {
        erroMsg = "Erro inesperado: " + _mensagemErro(e);
    } finally {
        _desconectar(db);
    }

    if (erroMsg) {
        _encerrarCarga(gen, erroMsg);
        return false;
    }
    if (!_podeAplicarCarga(gen)) {
        logTs("Carga #" + gen + " terminou após uma mais nova — resultado descartado.");
        return false;
    }
    _aplicarResultadoCarga(gen, resultado, versaoLp, conf);
    _encerrarCarga(gen, null);
    emitirEventoSse("dados", { carregando: _carregando, total: _itensBrutos.length });
    return true;
}

function _aplicarResultadoCarga(gen, resultado, versaoLp, conf) {
    const { proc, lp } = resultado;
    _genAplicada      = gen;
    _erroConexao      = null;
    _catalogoCompleto = proc.catalogo;
    _itensBrutos      = proc.itens;
    _itensAbaixoMin   = proc.nAbaixo;
    _codigosSet       = new Set(proc.itens.map(i => i.codigo));
    _ultimaAtualiz    = new Date();
    // Nenhum lote da lista personalizada funcionou → mantém o mapa anterior
    // (dado real, só mais velho) em vez de zerá-lo.
    if (lp.mapa) _lpEstoquesReais = lp.mapa;
    _lpConfiavel = lp.completo && versaoLp === _lpVersao;
    reordenarFila();
    logTs(
        "OK: " + _qtd(_itensBrutos.length, "item carregado", "itens carregados") + " (estq≥" + conf.estoqueMinimo + ": " + proc.nAcima +
        (proc.nAbaixo > 0 ? ", abaixo do mínimo: " + proc.nAbaixo : "") +
        "). Usados na fila: " + _usadosCount + ". Catálogo completo: " + _qtd(_catalogoCompleto.length, "item", "itens") + " (" +
        Math.max(0, _catalogoCompleto.length - _itensBrutos.length) + " disponíveis para extensão)."
    );
}

// Teto de segurança: nenhuma carga segura o lock por mais que
// CONEXAO_TIMEOUT_MS (attach + detecção + query principal + lista
// personalizada, tudo junto — um host em "blackhole" pode nunca chamar o
// callback do driver). Sempre resolve (true/false), nunca rejeita.
async function carregarItens() {
    if (_loadLock) {
        logTs("Carregamento já em andamento, ignorando solicitação duplicada.");
        return false;
    }
    const gen = ++_cargaGen;
    _loadLock    = true;
    _carregando  = true;
    _erroConexao = null;

    let timer = null;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => {
            if (gen === _cargaGen && _loadLock) {
                _encerrarCarga(gen, "Timeout ao carregar dados do Firebird (" + Math.round(CONEXAO_TIMEOUT_MS / 1000) +
                    "s) — conexão, detecção de tabela e consultas juntas demoraram mais que isso; " +
                    "host/porta inacessível OU banco/rede muito lento.");
                _agendarScanRedeSeAuto("timeout de carga");
            }
            resolve(false);
        }, CONEXAO_TIMEOUT_MS);
    });
    const execucao = _executarCarga(gen).catch(e => {
        _encerrarCarga(gen, "Erro inesperado: " + _mensagemErro(e));
        return false;
    });
    try {
        return await Promise.race([execucao, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// GERAR HTML (página principal)
//
// Estratégia de template:
//   – A única interpolação server-side dentro de <script> é o objeto _S,
//     injetado como JSON literal. Isso evita conflitos entre ${} do Node.js
//     e qualquer expressão do JavaScript do cliente.
//   – O código cliente usa concatenação de strings (sem template literals)
//     para não precisar de escaping adicional dentro do template literal do Node.
// ─────────────────────────────────────────────────────────────────────────────
function gerarHTML() {
    // O HTML é gerado sob demanda e cacheado. O cache é invalidado automaticamente
    // quando configurações como appName, estoqueMinimo ou maxItens mudam em runtime.
    if (_htmlCache) return _htmlCache;

    // Objeto de configuração injetado no cliente como JSON.
    // Substitui </ por <\/ para evitar que um APP_NAME contendo
    // </script> encerre o bloco <script> prematuramente no browser.
    const serverCfg = JSON.stringify({
        appName:            APP_NAME,
        anoAtual:           ANO_ATUAL,
        maxItens:           _cfgVivo.maxItens,
        estoqueMinimo:      _cfgVivo.estoqueMinimo,
        margemCusto:        _cfgVivo.margemCusto,
        proibidosEmbutidos: PROIBIDOS_EMBUTIDOS,
        proibidosExtra:     _cfgVivo.proibidosExtra || []
    }).replace(/</g, "\\u003c"); // cobre "</script" e "<!--" (só ocorre dentro de strings JSON)

    // achado #E da revisão 2026-08-06: mesma proteção de serverCfg (acima),
    // agora também aplicada ao código do engine embutido. _ENGINE_SRC é
    // inserido bruto dentro de uma tag <script> — hoje o conteúdo de
    // estoque-engine.js não contém a sequência "</script", então funciona,
    // mas é uma dependência silenciosa e frágil: bastaria alguém adicionar um
    // comentário ou mensagem de erro contendo esse texto no futuro para
    // quebrar a página inteira (a tag fecharia prematuramente) sem nenhum
    // aviso em tempo de build. Escapar aqui custa nada e remove essa classe
    // inteira de regressão silenciosa.
    const engineSrcSeguro = _ENGINE_SRC.replace(/<\//g, "<\\/");

    _htmlCache = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escH(APP_NAME)} \u2014 Estoque Dispon\u00edvel</title>
<link rel="icon" href="/favicon.ico">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#111827;--bg2:#1a2236;--bg3:#1e2b44;
  --sur:#1c2435;--sur2:#232f47;--brd:#2c3d5e;
  --txt:#d4e2f0;--txt2:#7090b4;--txt3:#3d5578;
  --acc:#4ea8de;--acc2:#1a6fa8;
  --grn:#4caf50;--ylw:#ffd740;--red:#ef5350;--ora:#ffa726;
  --uso-bg:rgba(40,50,65,.5);--uso-txt:#4d6680;
  --hov:rgba(78,168,222,.06);
  --shadow:0 2px 18px rgba(0,0,0,.55);
  /* alturas das barras fixas — ajustadas via JS em ajustarStickyOffsets() */
  --hdr-h:57px;--ctrl-h:67px;--stats-h:28px
}
body{font-family:"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--txt);font-size:14px;min-height:100vh}

/* ─ USER CONFING ─────────────────────────────────────────────────────────────── */
th.th-est {padding: 0 5px;}
th.th-prc {padding: 0 22px;}
th.th-bar {padding: 0 14px;}
th.th-desc {padding: 0 11px;}

/* ─ HEADER ─────────────────────────────────────────────────────────────── */
.hdr{background:var(--bg2);border-bottom:1px solid var(--brd);padding:10px 20px;
     display:flex;align-items:center;gap:14px;
     position:sticky;top:0;z-index:100;box-shadow:var(--shadow)}
.hdr-title{font-size:15px;font-weight:700;color:var(--acc)}
.hdr-sub{font-size:11px;color:var(--txt2);margin-top:2px}
.credito{text-align:center;font-size:11px;color:var(--txt2);padding:14px 16px 18px}
.credito b{color:var(--txt)}
.hdr-r{margin-left:auto;display:flex;align-items:center;gap:8px;flex-shrink:0}

/* ─ BADGES ──────────────────────────────────────────────────────────────── */
.badge{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:600;white-space:nowrap}
.b-ok{background:rgba(76,175,80,.16);color:#81c784;border:1px solid rgba(76,175,80,.28)}
.b-ld{background:rgba(78,168,222,.13);color:#64b5f6;border:1px solid rgba(78,168,222,.28)}
.b-er{background:rgba(239,83,80,.16);color:#ef9a9a;border:1px solid rgba(239,83,80,.28)}

/* ─ CONTROLES ───────────────────────────────────────────────────────────── */
.ctrl{background:var(--sur);border-bottom:1px solid var(--brd);padding:10px 20px;
      display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;
      position:sticky;top:var(--hdr-h);z-index:90}
.cg{display:flex;flex-direction:column;gap:3px}
.cl{font-size:10px;color:var(--txt2);font-weight:700;text-transform:uppercase;letter-spacing:.6px}
input{background:var(--bg2);border:1px solid var(--brd);color:var(--txt);
      padding:6px 10px;border-radius:6px;font-size:13px;outline:none;transition:border-color .18s}
input:focus{border-color:var(--acc)}
input[type=number]{width:150px}
input[type=text]{width:150px}
textarea.busca-multi-ta{background:var(--bg2);border:1px solid var(--brd);color:var(--txt);
      padding:6px 10px;border-radius:6px;font-size:12px;outline:none;transition:border-color .18s;
      width:150px;height:62px;resize:vertical;font-family:inherit;line-height:1.4}
textarea.busca-multi-ta:focus{border-color:var(--acc)}
.lnk-toggle{background:none;border:none;color:var(--acc);cursor:pointer;padding:3px;
      margin-left:6px;font-family:inherit;vertical-align:middle;display:inline-flex;
      align-items:center;justify-content:center;border-radius:4px;flex-shrink:0;
      transition:color .15s,background-color .15s}
.lnk-toggle:hover{color:var(--acc2);background:var(--bg2)}
.lnk-toggle-ativo{color:var(--acc2);background:var(--bg2)}
.cl-busca{display:flex;align-items:center;max-width:150px;gap:0}
.cl-busca-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}

/* ─ BOTÕES ───────────────────────────────────────────────────────────────── */
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:6px;
     font-size:12px;font-weight:600;cursor:pointer;border:1px solid transparent;
     transition:all .15s;white-space:nowrap;line-height:1.4;font-family:inherit}
.btn:disabled{opacity:.38;cursor:not-allowed}
.btn-p{background:var(--acc2);color:#fff;border-color:var(--acc2)}
.btn-p:hover:not(:disabled){background:#1358a0}
.btn-s{background:var(--sur2);color:var(--txt);border-color:var(--brd)}
.btn-s:hover:not(:disabled){background:var(--bg3)}
.btn-d{background:rgba(239,83,80,.11);color:#ef9a9a;border-color:rgba(239,83,80,.22)}
.btn-d:hover:not(:disabled){background:rgba(239,83,80,.2)}
.btn-usar{background:rgba(78,168,222,.1);color:var(--acc);border-color:rgba(78,168,222,.22)}
.btn-usar:hover:not(:disabled){background:rgba(78,168,222,.2)}
.btn-w{background:rgba(217,119,6,.12);color:#d97706;border-color:rgba(217,119,6,.3)}
.btn-w:hover:not(:disabled){background:rgba(217,119,6,.22)}
.btn-sm{padding:6px 10px;font-size:11px}
/* Texto de botão que pode encolher com "..." em vez de quebrar a barra */
.btn-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.btn svg{flex-shrink:0}
/* "Limpar itens usados": ocupa o espaço que sobrar na linha dos filtros,
   alinhado à direita; quando falta espaço, o texto encolhe com "..." em vez
   de o botão ir para uma linha nova. */
.cg-reset{flex:2 1 0;min-width:96px;max-width:170px;margin-left:auto;align-items:flex-end}
.cg-reset .btn{max-width:100%;min-width:0}

/* ─ FAIXA DE PREÇO ──────────────────────────────────────────────────────── */
/* IMPORTANTE (fix 2026-07-09): antes o .prc-box inteiro tinha
   white-space:nowrap+overflow:hidden+text-overflow:ellipsis, o que truncava
   o BLOCO TODO como uma unidade só — na prática cortava também o prc-range
   (o valor em R$, que precisa estar sempre 100% legível). Agora só o
   prc-hint (texto complementar, ex: "(até +R$40 de tolerância)") pode
   truncar; prc-range nunca é cortado (flex-shrink:0). O texto completo do
   hint, mesmo truncado visualmente, fica disponível no atributo title
   (tooltip ao passar o mouse) — ver atualizarPrcBox(). */
.prc-box{background:rgba(76,175,80,.08);border:1px solid rgba(76,175,80,.2);
         border-radius:6px;padding:5px 12px;font-size:11px;color:var(--txt2);
         display:none;align-items:center;gap:6px;min-width:0;
         max-width:320px}
.prc-box.vis{display:flex}
/* Rótulo fixo da faixa: numa linha só; se faltar espaço, encolhe com "..." */
.prc-lbl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex-shrink:1}
/* A dica (tooltip com o texto todo) encolhe bem antes do rótulo */
#prcHint{flex-shrink:40}
/* Base de 170px (cresce até 320px se sobrar espaço): assim a quebra de linha
   da barra considera a caixa menor e o botão "Limpar itens usados" cabe. */
#prcBoxWrap{display:none}
/* Só ocupa espaço na barra quando a caixa está visível (com valor digitado);
   escondida, não deixa um vão entre "Combinar" e "Itens exibidos". */
#prcBoxWrap.vis{display:flex;flex:1 1 170px;min-width:0;max-width:320px}

/* ─ BOTÃO LIMPAR FILTROS — só aparece quando há filtro ativo ──────────────── */
#btnLimparFiltros{display:none}
#btnLimparFiltros.vis{display:inline-flex}
/* A área do botão também some, para não sobrar espaço vazio na barra */
#btnLimparFiltrosWrap{display:none}
#btnLimparFiltrosWrap.vis{display:flex}
.prc-range{color:var(--grn);font-weight:700;flex-shrink:0;white-space:nowrap}
.prc-hint{font-size:10px;color:var(--txt2);font-style:italic;
          flex-shrink:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
          cursor:default}

/* ─ STATS ────────────────────────────────────────────────────────────────── */
.stats{background:var(--sur);border-bottom:1px solid var(--brd);padding:5px 20px;
       display:flex;align-items:center;flex-wrap:wrap;gap:12px;
       font-size:11px;color:var(--txt2);min-height:28px;
       position:sticky;top:calc(var(--hdr-h) + var(--ctrl-h));z-index:80}
.stats strong{color:var(--txt);font-size:12px}

/* ─ TABELA ───────────────────────────────────────────────────────────────── */
.tw{overflow-x:auto;padding-bottom:80px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
thead th{
  background:var(--bg2);color:var(--txt2);font-size:10px;font-weight:700;
  text-transform:uppercase;letter-spacing:.5px;padding:8px 12px;
  border-bottom:2px solid var(--brd);text-align:left;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* thead sticky via JS (overflow-x:auto quebra position:sticky nativo) */
thead{position:relative;z-index:70;will-change:transform}
/* colunas fixas — table-layout:fixed garante uniformidade */
.th-n  {width:38px; text-align:center}
.th-cod{width:76px; text-align:center}
/* Cabecalhos que copiam a coluna inteira ("Codigo" e "Cod. Barras").
   Regras escritas UMA vez sobre a classe generica .th-copiar em vez de
   duplicadas por coluna: as duas se comportam igual, e duplicar significaria
   que qualquer ajuste futuro teria de ser lembrado nos dois lugares.
   Segue a mesma linguagem visual de .th-sort (cursor de mao, realce no hover)
   para o usuario reconhecer de imediato que a celula responde a clique.
   O icone usa flex:0 0 auto pelo mesmo motivo do indicador de ordenacao: o th
   e estreito e tem overflow:hidden, entao sem isso o icone seria a primeira
   coisa cortada pelo ellipsis, e o affordance desapareceria justamente nas
   telas menores, onde ele e mais necessario. */
th.th-copiar{cursor:pointer;user-select:none;transition:color .15s,background .15s}
th.th-copiar:hover{color:var(--acc);background:var(--sur2)}
th.th-copiar:active{background:var(--brd)}
/* O flex NAO pode impor um alinhamento proprio: justify-content substituiria o
   text-align de cada coluna. "Codigo" e centralizado (pedido explicito), mas
   "Cod. Barras" e alinhado a esquerda como sempre foi — o padrao aqui e
   flex-start e so .th-cod recebe o centro, para nenhuma coluna mudar de
   aparencia por efeito colateral de virar copiavel. */
.th-copiar-conteudo{display:flex;align-items:center;justify-content:flex-start;gap:4px;min-width:0}
.th-cod .th-copiar-conteudo{justify-content:center}
.th-copiar-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.th-copiar-ico{flex:0 0 auto;display:inline-flex;align-items:center;opacity:.5;line-height:0;
            transition:opacity .15s}
th.th-copiar:hover .th-copiar-ico{opacity:1}
.th-desc{/* preenche o espaço restante automaticamente */}
.th-bar{width:138px}
.th-est{width:84px; text-align:center}
.th-prc{width:94px; text-align:center}
.th-uv {width:90px; text-align:center}
.th-ac {width:80px; text-align:center}
tbody tr{border-bottom:1px solid var(--brd);transition:background .1s}
tbody tr:hover:not(.tr-uso){background:var(--hov)}
.tr-uso{background:var(--uso-bg);opacity:.62}
/* Destaque de match de preço */
.tr-pm{background:rgba(76,175,80,.07)!important;border-left:3px solid rgba(76,175,80,.55)!important}
.tr-pm:hover{background:rgba(76,175,80,.13)!important}
td{padding:7px 12px;vertical-align:middle;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-n  {text-align:center;color:var(--txt3);font-size:11px}
.td-cod{font-family:Consolas,monospace;font-size:12px;color:var(--txt2);text-align:center}
.td-desc{white-space:normal;line-height:1.4;word-break:break-word}
.td-bar{font-family:Consolas,monospace;font-size:11px;color:var(--txt2)}
.td-est{text-align:center;font-weight:700;color:var(--ylw)}
.td-prc{text-align:center;font-weight:600;color:var(--acc)}
.td-uv {text-align:center;font-size:11px;color:var(--txt2)}
.td-ac {text-align:center}
.tr-uso td{color:var(--uso-txt)}
.tr-uso .td-est,.tr-uso .td-prc{color:var(--uso-txt)}
/* Tags inline */
.tag{display:inline-block;font-size:9px;padding:1px 6px;border-radius:3px;margin-left:5px;vertical-align:middle;font-weight:600}
.tag-fila{background:rgba(77,102,128,.22);color:#5a7a96}
.tag-pm  {background:rgba(76,175,80,.2);color:#81c784}

/* ─ MENSAGENS ────────────────────────────────────────────────────────────── */
.msg{margin:44px auto;max-width:460px;background:var(--sur);border:1px solid var(--brd);border-radius:10px;padding:24px 28px;text-align:center}
.msg h3{font-size:15px;margin-bottom:8px}
.msg p{color:var(--txt2);font-size:13px;line-height:1.6}
.msg-er{border-color:rgba(239,83,80,.35)}
.msg-er h3{color:#ef9a9a}

/* ─ SPINNER SVG ──────────────────────────────────────────────────────────── */
@keyframes sp{to{transform:rotate(360deg)}}
.spin-svg{display:inline-block;animation:sp .7s linear infinite;vertical-align:middle;
          margin-right:5px;flex-shrink:0;overflow:visible}

/* ─ TOAST ────────────────────────────────────────────────────────────────── */
.toast{position:fixed;top:22px;left:22px;background:var(--sur2);border:1px solid var(--brd);
       color:var(--txt);padding:9px 10px 9px 16px;border-radius:8px;font-size:13px;
       box-shadow:var(--shadow);z-index:9999;opacity:0;transform:translateY(-8px);
       transition:opacity .22s,transform .22s;pointer-events:none;max-width:320px;
       display:flex;align-items:flex-start;gap:10px}
/* pointer-events volta a "auto" SO quando o toast esta visivel: enquanto
   invisivel ele nao pode capturar cliques destinados ao que esta embaixo
   (o elemento continua no DOM, ocupando a area do canto superior esquerdo). */
.toast.on{opacity:1;transform:translateY(0);pointer-events:auto}
.toast-msg{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
.toast-x{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;
         width:20px;height:20px;margin-top:-1px;padding:0;border:0;border-radius:5px;
         background:transparent;color:var(--txt3);cursor:pointer;line-height:0;
         transition:background .15s,color .15s}
.toast-x:hover{background:var(--brd);color:var(--txt)}

/* ─ MODAL CONFIRM ────────────────────────────────────────────────────────── */
/* z-index alto o suficiente para ficar SEMPRE acima de qualquer outro overlay
   da página (.auto-ov:9100, .cfg-ov:1200, .toast:9999, .btn-top:9000).
   Antes era 9000 — menor que .auto-ov (9100), por isso o modal de confirmação
   (ex.: "Itens não encontrados") aparecia ATRÁS do modal do Modo Automático. */
.modal-ov{position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:10000;
  display:flex;align-items:center;justify-content:center;
  opacity:0;transition:opacity .18s;pointer-events:none}
.modal-ov.on{opacity:1;pointer-events:auto}
.modal-bx{background:var(--sur);border:1px solid var(--brd);border-radius:10px;
  padding:22px 26px;max-width:380px;width:92%;box-shadow:var(--shadow);
  transform:translateY(-10px);transition:transform .18s;
  max-height:85vh;display:flex;flex-direction:column;overflow-y:auto}
.modal-ov.on .modal-bx{transform:translateY(0);}
.modal-ttl{font-size:14px;font-weight:700;color:var(--txt);margin-bottom:8px;flex-shrink:0}
.modal-msg{font-size:13px;color:var(--txt2);line-height:1.6;margin-bottom:18px;white-space:pre-line;flex-shrink:0}
.modal-msg-lista{font-size:12.5px;color:var(--txt2);line-height:1.6;margin-bottom:18px;white-space:pre-line;
  flex-shrink:0;max-height:220px;overflow-y:auto;
  background:var(--bg3);border:1px solid var(--brd);border-radius:6px;padding:8px 10px}
.modal-ftr{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;flex-shrink:0}
/* Modo custo: aviso de custo de compra maior que o preço de venda */
.modal-bx.cst-bx{max-width:460px}
.cst-prod{font-size:13px;color:var(--txt);font-weight:600;margin-bottom:10px;word-break:break-word}
.cst-grid{display:grid;grid-template-columns:1fr auto;gap:4px 14px;font-size:12.5px;color:var(--txt2);
  background:var(--bg3);border:1px solid var(--brd);border-radius:6px;padding:8px 12px;margin-bottom:8px}
.cst-grid b{color:var(--txt);text-align:right;font-variant-numeric:tabular-nums}
.cst-grid .cst-neg{color:var(--red)}
.cst-dica{font-size:11.5px;color:var(--txt2);line-height:1.5;margin-bottom:12px}
.cst-grupo{border:1px solid var(--brd);border-radius:8px;padding:8px 10px 10px;margin-bottom:10px}
.cst-grupo-ttl{font-size:12px;font-weight:700;color:var(--txt);margin-bottom:2px}
.cst-grupo-sub{font-size:11px;color:var(--txt2);margin-bottom:8px;line-height:1.4}
.cst-btns{display:flex;flex-wrap:wrap;gap:6px}
.cst-btns .btn{flex:1 1 120px}
.cst-todos{display:flex;align-items:flex-start;gap:8px;font-size:12px;color:var(--txt);margin:0 0 10px;cursor:pointer;line-height:1.4}
.cst-todos input{margin-top:2px;flex-shrink:0}
.cst-guardadas{font-size:11.5px;color:var(--txt2);line-height:1.6}
.cst-guardadas .btn{margin-left:6px;padding:2px 8px}
.cst-lista{margin-top:6px;max-height:160px;overflow-y:auto;background:var(--bg3);border:1px solid var(--brd);border-radius:6px;padding:4px 8px}
.cst-lista-it{display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--brd)}
.cst-lista-it:last-child{border-bottom:0}
.cst-lista-it span{flex:1;min-width:0;word-break:break-word}

/* ─ SCROLLBAR FINA ─────────────────────────────────────────────────────── */
::-webkit-scrollbar{width:5px;height:5px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:var(--brd);border-radius:6px}
::-webkit-scrollbar-thumb:hover{background:var(--txt2)}
*{scrollbar-width:thin;scrollbar-color:var(--brd) transparent}

/* ─ MODO AUTOMÁTICO ─────────────────────────────────────────────────────── */
.auto-ov{position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:9100;
  display:flex;align-items:center;justify-content:center;
  opacity:0;visibility:hidden;transition:opacity .18s,visibility 0s linear .18s;pointer-events:none}
.auto-ov.on{opacity:1;visibility:visible;transition:opacity .18s,visibility 0s;pointer-events:auto}
.auto-bx{background:var(--sur);border:1px solid var(--brd);border-radius:12px;
  padding:24px 26px;max-width:680px;width:95%;box-shadow:var(--shadow);
  transform:translateY(-12px);transition:transform .2s;display:flex;flex-direction:column;gap:14px;max-height:90vh;overflow-y:auto}
.auto-ov.on .auto-bx{transform:translateY(0)}
.auto-base{display:flex;align-items:center;flex-wrap:wrap;gap:6px 14px}
.auto-base .cl{margin:0}
.auto-base-op{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px;color:var(--txt);padding:5px 10px;border:1px solid var(--brd);border-radius:8px;user-select:none}
.auto-base-op small{color:var(--txt3);font-size:11px}
.auto-base-op input{accent-color:var(--acc);margin:0}
.auto-base-op:has(input:checked){border-color:var(--acc)}
.margem-eng{padding:6px 8px}
.margem-box{display:flex;flex-basis:100%;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--txt2)}
.margem-box[hidden]{display:none}
.margem-box .cfg-inp{width:90px}
.margem-aviso{font-size:11px;color:var(--txt3)}
.margem-aviso.er{color:#ef5350}
.auto-ttl{font-size:15px;font-weight:700;color:var(--acc);display:flex;align-items:center;justify-content:space-between}
.auto-close{background:none;border:none;color:var(--txt2);font-size:18px;cursor:pointer;padding:2px 6px;border-radius:4px;line-height:1}
.auto-close:hover{color:var(--txt);background:var(--bg3)}

/* ─ BOTÃO CONFIG (ícone no header) ──────────────────────────────────────── */
.btn-cfg{padding:5px 8px;background:transparent;border:1px solid var(--brd);color:var(--txt2);border-radius:6px}
.btn-cfg:hover{color:var(--txt);border-color:var(--acc);background:var(--bg3)}

/* ─ MODAL CONFIGURAÇÕES ──────────────────────────────────────────────────── */
.cfg-ov{position:fixed;inset:0;background:rgba(0,0,0,.62);backdrop-filter:blur(2px);
        z-index:1200;display:flex;align-items:center;justify-content:center;
        opacity:0;pointer-events:none;transition:opacity .2s}
.cfg-ov.on{opacity:1;pointer-events:all}
.cfg-bx{background:var(--bg2);border:1px solid var(--brd);border-radius:12px;
        width:min(560px,96vw);max-height:88vh;display:flex;flex-direction:column;
        box-shadow:0 24px 64px rgba(0,0,0,.65);
        transform:translateY(8px);transition:transform .22s}
.cfg-ov.on .cfg-bx{transform:translateY(0)}
.cfg-ttl{display:flex;align-items:center;justify-content:space-between;
         padding:14px 18px;border-bottom:1px solid var(--brd);flex-shrink:0}
.cfg-ttl-txt{font-size:13.5px;font-weight:700;color:var(--txt);display:flex;align-items:center;gap:8px}
.cfg-body{overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:12px;scroll-behavior:smooth}
.cfg-sec{background:var(--bg3);border:1px solid var(--brd);border-radius:8px;padding:14px;
         display:flex;flex-direction:column;gap:10px}
.cfg-sec-ttl{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.09em;
              color:var(--txt2);margin-bottom:2px;display:flex;align-items:center;gap:6px}
.cfg-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px;align-items:start}
.cfg-grid-1{display:grid;grid-template-columns:1fr;gap:8px}
.cfg-field{display:flex;flex-direction:column;gap:4px;min-width:0}
/* Nas grades de 2 colunas o rótulo tem sempre 1 linha: rótulos de alturas
   diferentes desalinhavam as caixas da mesma linha. Texto longo vai para
   a dica (.cfg-hint) abaixo da caixa; o rótulo completo fica no title. */
.cfg-grid .cfg-lbl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cfg-hint{font-size:10px;color:var(--txt3);line-height:1.35}
.cfg-lbl{font-size:11px;color:var(--txt2);font-weight:600}
.cfg-inp{box-sizing:border-box;min-width:0;background:var(--bg);border:1px solid var(--brd);color:var(--txt);
         padding:7px 10px;border-radius:6px;font-size:12.5px;outline:none;
         transition:border-color .15s;width:100%;font-family:Consolas,monospace}
.cfg-inp:focus{border-color:var(--acc)}
/* Especificidade (0,2,0) vence input[type=text|number]{width:150px} global (0,1,1) */
.cfg-field .cfg-inp{width:100%;max-width:100%;align-self:stretch}
.cfg-inp::placeholder{color:var(--txt3);opacity:1}
.cfg-ta{resize:vertical;min-height:88px;font-family:Consolas,monospace;line-height:1.65;font-size:12px}
.cfg-note{font-size:10.5px;color:var(--txt3);line-height:1.5;display:flex;align-items:flex-start;gap:5px}
.cfg-note-warn{color:#f6b048}
.cfg-proib-info{font-size:10.5px;color:var(--grn);min-height:14px;margin-top:4px}
.cfg-proib-count{margin-left:auto;font-size:10px;font-weight:700;letter-spacing:0;text-transform:none;color:var(--acc);background:var(--bg);border:1px solid var(--brd);border-radius:10px;padding:1px 8px}
.cfg-ftr{padding:12px 18px;border-top:1px solid var(--brd);
         display:flex;align-items:center;justify-content:space-between;
         gap:10px;flex-shrink:0;min-height:56px}
.cfg-status{font-size:12px;flex:1;line-height:1.45}
.cfg-status.ok{color:#81c784}
.cfg-status.er{color:#ef9a9a}
.cfg-status.warn{color:#f6b048}
.auto-desc{font-size:12px;color:var(--txt2);line-height:1.6}
.auto-ta{width:100%;min-height:160px;background:var(--bg2);border:1px solid var(--brd);color:var(--txt);
  padding:10px 12px;border-radius:8px;font-family:Consolas,monospace;font-size:12px;
  outline:none;resize:vertical;transition:border-color .18s;line-height:1.55}
.auto-ta:focus{border-color:var(--acc)}
.auto-res-cab{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 12px;margin-bottom:4px}
.auto-res-cab .cl{margin:0}
.auto-res-cab .tgl-wrap{max-width:100%;overflow:hidden}
.auto-res-cab .tgl-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.auto-res-ops{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px 8px;min-width:0;max-width:100%}
.auto-res-ops .btn{min-width:0;max-width:100%}
.sep-painel{display:none;margin:0 0 8px;padding:10px 12px;background:var(--bg2);border:1px solid var(--brd);border-radius:8px}
.sep-painel.on{display:block}
.sep-grade{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}
.sep-card{min-width:0;padding:8px 10px;background:var(--sur);border:1px solid var(--brd);border-radius:8px}
.sep-cmp{display:flex;flex-wrap:wrap;gap:6px 10px;margin-top:8px}
.sep-cp{display:flex;flex-direction:column;gap:3px;min-width:0}
.sep-cp select,.sep-cp input{background:var(--bg);border:1px solid var(--brd);color:var(--txt);padding:5px 8px;border-radius:6px;font-size:12px;outline:none}
.sep-cp select:focus,.sep-cp input:focus{border-color:var(--acc)}
.sep-cp select{width:150px;max-width:100%}
.sep-cp input[type=text]{width:86px;font-family:Consolas,monospace}
.sep-cp input[type=number]{width:78px}
.sep-cp input[aria-invalid=true]{border-color:var(--red)}
.sep-prev{margin:8px 0 2px;padding:6px 8px;min-height:28px;background:var(--bg);border:1px solid var(--brd);border-radius:6px;
  font-family:Consolas,monospace;font-size:12px;line-height:1.5;color:var(--txt);white-space:pre;overflow-x:auto}
.sep-msg{font-size:11px;color:var(--txt2);min-height:15px;line-height:1.4}
.sep-msg.er{color:var(--red)}
.sep-rod{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 10px;margin-top:8px}
.sep-dica{font-size:11px;color:var(--txt2);line-height:1.4;min-width:0;flex:1 1 220px}
.sep-painel.desl .sep-card{opacity:.5}
.auto-ta-out{width:100%;min-height:180px;background:rgba(76,175,80,.05);border:1px solid rgba(76,175,80,.25);
  color:var(--txt);padding:10px 12px;border-radius:8px;font-family:Consolas,monospace;font-size:12px;
  outline:none;resize:vertical;line-height:1.55;cursor:text}
/* ─ LISTA PERSONALIZADA (modo automático) ─────────────────────────────────── */
.auto-ta-lp{width:100%;min-height:70px;background:rgba(78,168,222,.05);border:1px solid rgba(78,168,222,.25);
  color:var(--txt);padding:9px 11px;border-radius:8px;font-family:Consolas,monospace;font-size:12px;
  outline:none;resize:vertical;transition:border-color .18s;line-height:1.55;margin-top:8px}
.auto-ta-lp:focus{border-color:var(--acc)}
.auto-lp-hint{font-size:10.5px;color:var(--txt3);margin-top:5px;line-height:1.5}
/* Leitura de códigos por foto */
.ocr-barra{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
.ocr-barra .auto-lp-hint{margin:0}
#lpBx.ocr-soltar,#ocrBx.ocr-soltar{outline:2px dashed var(--acc)!important;outline-offset:-6px}
#ocrBx>*{flex-shrink:0}
.ocr-nav,.ocr-ferr{display:flex;gap:6px;align-items:center;margin-bottom:6px}
.ocr-nav{flex-wrap:nowrap}
.ocr-ferr{flex-wrap:wrap}
.ocr-nav[hidden]{display:none}
.ocr-nav select{flex:1 1 220px;min-width:0;max-width:100%;padding:5px 8px;font-size:12px;background:var(--bg2);color:var(--txt);border:1px solid var(--brd);border-radius:6px}
.ocr-nav .btn,.ocr-ferr .btn{max-width:100%;min-width:0}
.ocr-nav .btn{flex:0 1 auto}
.ocr-zoom{display:inline-flex;gap:4px;align-items:center;margin-left:auto}
.ocr-zoom-txt{min-width:44px;text-align:center;color:var(--txt2);font-size:11px;font-variant-numeric:tabular-nums}
.ocr-corpo{display:flex;gap:12px;flex-wrap:wrap;min-height:0}
.ocr-img-wrap{flex:1 1 440px;min-width:0;max-height:62vh;overflow:auto;background:#0b0f18;border:1px solid var(--brd);border-radius:6px}
.ocr-img-wrap canvas{display:block;width:100%;height:auto}
.ocr-img-wrap.zoom{cursor:grab}
.ocr-img-wrap.arrastando{cursor:grabbing;user-select:none}
.ocr-img-wrap.marcando{cursor:crosshair}
.ocr-lista{flex:1 1 260px;max-width:360px;max-height:62vh;overflow-y:auto;display:flex;flex-direction:column;gap:3px}
.ocr-it{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:5px;border-left:4px solid var(--brd);background:var(--bg2);cursor:pointer;font-size:12px}
.ocr-it.sel{outline:1px solid var(--acc)}
.ocr-it.ok{border-left-color:var(--ocr-ok,#4caf50)}
.ocr-it.corrigido{border-left-color:var(--ocr-corrigido,#4ea8de)}
.ocr-it.duvida{border-left-color:var(--ocr-duvida,#ffd740)}
.ocr-it.lido{border-left-color:var(--ocr-lido,#fff)}
.ocr-it.ilegivel{border-left-color:var(--ocr-ilegivel,#ef5350);background:var(--ocr-fundo-ilegivel,rgba(239,83,80,.10))}
.ocr-it.manual{border-left-color:var(--ocr-manual,#ab47bc)}
.ocr-cores{border:1px solid var(--brd);border-radius:6px;padding:8px;margin-bottom:6px;background:var(--bg2)}
.ocr-cores[hidden]{display:none}
.ocr-cores-sit{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
.ocr-sit{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;padding:4px 8px;font-size:11px;background:var(--bg);color:var(--txt);border:1px solid var(--brd);border-radius:6px;cursor:pointer}
.ocr-sit span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ocr-sit i{flex:none;width:12px;height:12px;border-radius:3px;border:1px solid var(--txt3)}
.ocr-sit.on{border-color:var(--acc);outline:1px solid var(--acc)}
.ocr-cores-pal{display:grid;grid-template-columns:repeat(12,minmax(0,26px));gap:3px}
.ocr-am{height:20px;padding:0;border:1px solid var(--brd);border-radius:4px;cursor:pointer}
.ocr-am.on{outline:2px solid var(--txt);outline-offset:1px}
.ocr-cores-ac{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--txt2)}
.ocr-cores-ac input{width:44px;height:24px;padding:0;background:none;border:1px solid var(--brd);border-radius:4px;cursor:pointer;vertical-align:middle}
.ocr-cores-aviso{font-size:11px;color:var(--ylw);margin-top:6px}
.ocr-cores-aviso:empty{display:none}
.ocr-bt{flex:none;padding:2px 7px;font-size:11px;line-height:1.4;background:var(--sur2);color:var(--txt);border:1px solid var(--brd);border-radius:5px;cursor:pointer;white-space:nowrap}
.ocr-bt:hover{border-color:var(--acc)}
.ocr-bt.on{background:var(--acc);color:#fff;border-color:var(--acc)}
.ocr-it .ocr-n{color:var(--txt3);min-width:22px;text-align:right}
.ocr-it input[type=text]{width:92px;padding:3px 6px;font-size:12px;font-family:Consolas,monospace}
.ocr-it .ocr-st{flex:1;min-width:0;color:var(--txt2);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ocr-resumo b{color:var(--txt)}
.auto-ftr{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.auto-status{font-size:11px;color:var(--txt2);font-style:italic;flex:1}
.auto-status.ok{color:var(--grn)}
.auto-status.er{color:#ef9a9a}
.btn-auto{background:rgba(78,168,222,.13);color:var(--acc);border-color:rgba(78,168,222,.35)}
.btn-auto:hover:not(:disabled){background:rgba(78,168,222,.22)}

/* ─ TOGGLE SWITCH ──────────────────────────────────────────────────────── */
.tgl-wrap{position:relative;display:inline-flex;align-items:center;gap:7px;cursor:pointer;user-select:none;padding:6px 10px;background:var(--bg2);border:1px solid var(--brd);border-radius:6px;transition:border-color .18s;vertical-align:middle}
.tgl-wrap:hover{border-color:var(--acc)}
.tgl-wrap input{position:absolute;opacity:0;width:1px;height:1px;margin:0;padding:0;border:0}
.tgl-wrap input:focus-visible+.tgl{outline:2px solid var(--acc);outline-offset:2px}
.tgl{width:32px;height:17px;background:var(--brd);border-radius:9px;position:relative;transition:background .2s;flex-shrink:0}
.tgl::after{content:"";width:13px;height:13px;background:#fff;border-radius:50%;position:absolute;top:2px;left:2px;transition:left .18s;box-shadow:0 1px 3px rgba(0,0,0,.3)}
.tgl-wrap input:checked+.tgl{background:var(--acc2)}
.tgl-wrap input:checked+.tgl::after{left:17px}
.tgl-lbl{font-size:11px;font-weight:600;color:var(--txt2);white-space:nowrap}
.tgl-wrap input:checked~.tgl-lbl{color:var(--acc)}

/* ─ SEÇÃO DE GRUPOS ─────────────────────────────────────────────────────── */
.grp-hdr{padding:10px 20px 6px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--txt2);border-top:2px solid var(--brd);margin-top:8px;display:flex;align-items:center;gap:10px}
.grp-hdr span{color:var(--grn)}
.grp-grid{display:flex;flex-wrap:wrap;gap:10px;padding:6px 20px 20px}
.grp-card{background:var(--sur);border:1px solid var(--brd);border-radius:8px;padding:10px 14px;min-width:240px;max-width:340px;flex:1;transition:border-color .15s}
.grp-card:hover{border-color:var(--grn)}
.grp-card-item{display:flex;flex-wrap:wrap;align-items:center;padding:4px 0;font-size:11px;border-bottom:1px solid var(--brd);gap:2px 6px}
.grp-card-item:last-of-type{border-bottom:none}
.grp-cod{font-family:Consolas,monospace;font-size:10px;color:var(--txt2);min-width:30px;flex-shrink:0;text-align:right}
/* Código de barras: ocupa o espaço livre da 1ª linha (base 0 = nunca força
   quebra), alinhado à direita, colado no preço em qualquer largura de card.
   Se não couber inteiro, termina em "…" e o title mostra o valor completo. */
.grp-bar{font-family:Consolas,monospace;font-size:10px;color:var(--txt3);flex:1 1 0;min-width:0;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* Nome em linha própria, largura total: com qtd + código + EAN + preço na
   mesma linha sobravam ~30px (Combinar) / ~60px (Agrupar) para o nome. */
.grp-card-item .nm{color:var(--txt);flex:1 0 100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:help;max-width:25%}
.grp-card-item .pv{color:var(--acc);font-weight:700;flex-shrink:0;text-align:right;white-space:nowrap}
.grp-total{display:flex;justify-content:space-between;align-items:center;margin-top:7px;padding-top:7px;border-top:1px solid var(--brd)}
.grp-total .lbl{font-size:11px;color:var(--txt2)}
.grp-total .val{font-size:13px;font-weight:700;color:var(--grn)}
.grp-total .diff-pos{font-size:10px;color:var(--ora);margin-left:6px}
.grp-total .diff-neg{font-size:10px;color:var(--grn);margin-left:6px}
.grp-vazio{padding:16px 20px;color:var(--txt2);font-size:12px;font-style:italic}

/* ─ MODAL: ALERTA CONSOLIDADO DA LISTA PERSONALIZADA ──────────────────────── */
.lpa-lista{display:flex;flex-direction:column;gap:8px;max-height:50vh;overflow-y:auto;margin:2px 0}
.lpa-row{background:var(--bg3);border:1px solid var(--brd);border-radius:8px;
         padding:10px 12px;display:flex;align-items:center;justify-content:space-between;
         gap:10px;flex-wrap:wrap;transition:border-color .15s}
.lpa-row:hover{border-color:var(--ora)}
.lpa-info{flex:1;min-width:180px}
.lpa-nome{font-size:12.5px;font-weight:700;color:var(--txt);
          overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.lpa-item{font-size:11.5px;color:var(--txt);margin-top:2px;line-height:1.4;
          overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.lpa-motivo{font-size:11px;color:var(--txt2);margin-top:3px;line-height:1.4}
.lpa-btns{display:flex;gap:6px;flex-shrink:0}
.lpa-rodape{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;
            border-top:1px solid var(--brd);padding-top:12px;margin-top:2px}

/* ─ BOTÃO VOLTAR AO TOPO ─────────────────────────────────────────────────── */
.btn-top{
  position:fixed;left:50%;bottom:22px;width:38px;height:38px;border-radius:50%;
  background:var(--sur2);border:1px solid var(--brd);color:var(--txt2);
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  box-shadow:var(--shadow);opacity:0;transform:translate(-50%,10px) scale(.9);
  pointer-events:none;transition:opacity .2s,transform .2s,background .15s,color .15s,border-color .15s;
  z-index:9000}
.btn-top.on{opacity:1;transform:translate(-50%,0) scale(1);pointer-events:auto}
.btn-top:hover{background:var(--acc2);color:#fff;border-color:var(--acc2)}
/* O :active PRECISA repetir o translate(-50%,0). Escrever apenas
   "transform:scale(.92)" substituia a transform inteira, descartando a
   centralizacao horizontal — no mousedown o botao pulava ~19px para a direita
   (metade da propria largura), o ponteiro deixava de estar sobre ele e o
   mouseup caia fora, entao o evento de clique nunca era disparado e a pagina
   nao subia. transform e uma propriedade unica: nao existe "alterar so a
   escala". Seletor com .on para vencer .btn-top.on por especificidade
   (0,3,0 contra 0,2,0), sem depender da ordem das regras no arquivo. */
.btn-top.on:active{transform:translate(-50%,0) scale(.92)}

/* ─ SORT NOS TH ─────────────────────────────────────────────────────────── */
.th-sort{cursor:pointer;user-select:none;transition:color .15s,background .15s}
.th-sort:hover{color:var(--acc);background:rgba(78,168,222,.07)}
.th-sort-ativo{color:var(--acc)!important}
/* ── Ícone de ordenação ───────────────────────────────────────────────────────
   "Sempre visível" aqui exige DUAS coisas, não só opacidade:

   (1) Opacidade utilizável mesmo inativo. Antes o estado inativo usava
       opacity:.22, praticamente invisível no fundo escuro — o usuário não
       tinha como saber que a coluna era clicável. Agora inativo fica em .5
       (discreto, mas legível) e o ativo em 1.

   (2) Nao ser cortado. O seletor thead th usa overflow:hidden com
       text-overflow:ellipsis, e as colunas ordenáveis são estreitas (th-prc tem 94px com 22px de
       padding de cada lado = 50px úteis). Só aumentar a opacidade não bastaria:
       em "PREÇO" o rótulo sozinho já consome quase toda a largura e o ícone
       era o primeiro a ser cortado pelo ellipsis. Por isso o conteúdo do th
       vira flex: o ÍCONE é flex:0 0 auto (nunca encolhe, nunca some) e quem
       recebe o ellipsis é o RÓTULO. O texto abrevia; o indicador permanece. */
.th-sort-conteudo{display:flex;align-items:center;justify-content:center;gap:4px;min-width:0}
.th-sort-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sort-ico{flex:0 0 auto;display:inline-flex;align-items:center;opacity:1;line-height:0}
.sort-ico-inativo{opacity:.5}
.th-sort:hover .sort-ico-inativo{opacity:.85}

/* ─ RESPONSIVO ───────────────────────────────────────────────────────────── */
@media(max-width:720px){
  .th-bar,.td-bar,.th-uv,.td-uv{display:none}
  input[type=text]{width:160px}
  .hdr-sub{display:none}
}

/* ─ DESEMPENHO EM MÁQUINAS FRACAS ─────────────────────────────────────────
   1) contain:content nas linhas isola o layout de cada <tr>: ao inserir um
      novo bloco de linhas (render incremental), o navegador não precisa
      recalcular o layout das linhas já existentes — o custo de anexar deixa
      de crescer com o tamanho da tabela.
   2) content-visibility:auto no rodapé de carregamento evita pintar o que
      está fora da viewport.
   3) .perf-baixa (aplicada ao <html> quando detectamos hardware modesto ou o
      usuário pede menos movimento) desliga TODA transição/animação de uma vez.
      Feito por classe no elemento raiz — um único ponto de corte, sem precisar
      caçar cada regra de transition individualmente. */
tbody tr{contain:content}
.tw-sentinela{height:1px}
.tw-mais{padding:14px;text-align:center;color:var(--txt3);font-size:12px;content-visibility:auto}

html.perf-baixa *,
html.perf-baixa *::before,
html.perf-baixa *::after{
  transition:none!important;animation:none!important;scroll-behavior:auto!important}
/* O spinner é informação de estado, não enfeite: preservado mesmo no modo leve,
   só que mais lento (menos repaints por segundo). */
html.perf-baixa .spin-svg{animation:sp 1.6s linear infinite!important}

@media(prefers-reduced-motion:reduce){
  *,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}
  .spin-svg{animation:sp 1.6s linear infinite!important}
}
</style>
</head>
<body>

<!-- HEADER -->
<div class="hdr">
  <div>
    <div class="hdr-title">${escH(APP_NAME)} &mdash; Estoque Dispon&iacute;vel</div>
    <div class="hdr-sub">
      At&eacute; <span id="hdrMaxItens">${_cfgVivo.maxItens}</span> itens &nbsp;&bull;&nbsp;
      Estoque m&iacute;nimo <span id="hdrEstMin">${_cfgVivo.estoqueMinimo}</span> unid. &nbsp;&bull;&nbsp;
      Ordenando por <span id="hdrSortLabel">Estoque \u25bc</span>
    </div>
  </div>
  <div class="hdr-r">
    <span id="badge"><span class="badge b-ld"><svg class="spin-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="rgba(78,168,222,.18)" stroke-width="2.5"/><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="var(--acc)" stroke-width="2.5" stroke-linecap="round"/></svg>Carregando...</span></span>
    <button class="btn btn-auto btn-sm" onclick="abrirModoAuto()" id="btnAuto"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M9.5 1 3 9.5h5L6.5 15 13.5 6.5H8.5z"/></svg>Modo autom&aacute;tico</button>
    <button class="btn btn-s btn-sm" onclick="atualizarBanco()" id="btnAtual"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M13 8A5 5 0 1 1 9 3.1"/><polyline points="9 1 13 3.1 10.5 7"/></svg>Atualizar</button>
    <button class="btn btn-cfg btn-sm" onclick="abrirConfigs()" id="btnCfg" title="Configurações" aria-label="Configurações"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><line x1="2" y1="4" x2="14" y2="4"/><line x1="2" y1="8" x2="14" y2="8"/><line x1="2" y1="12" x2="14" y2="12"/><circle cx="5" cy="4" r="1.6" fill="var(--bg2)"/><circle cx="10" cy="8" r="1.6" fill="var(--bg2)"/><circle cx="6" cy="12" r="1.6" fill="var(--bg2)"/></svg></button>
  </div>
</div>

<!-- CONTROLES -->
<div class="ctrl">
  <div class="cg">
    <label class="cl cl-busca" for="txtBusca" title="Buscar (descri&ccedil;&atilde;o, c&oacute;digo, EAN, &gt;N, &lt;N)"><span class="cl-busca-txt">Buscar (descri&ccedil;&atilde;o, c&oacute;digo, EAN, &gt;N, &lt;N)</span><button type="button" class="lnk-toggle" id="btnBuscaMulti" onclick="toggleBuscaMulti()" title="Mudar para busca personalizada (v&aacute;rios c&oacute;digos, produtos e/ou c&oacute;digos de barras de uma vez, um por linha)" aria-label="Busca personalizada"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="4.5" x2="13" y2="4.5"/><line x1="3" y1="8" x2="13" y2="8"/><line x1="3" y1="11.5" x2="9" y2="11.5"/></svg></button></label>
    <input type="text" id="txtBusca" placeholder="Descri&ccedil;&atilde;o, c&oacute;digo, EAN, &gt;200, produto&gt;10..." title="Buscar por descri&ccedil;&atilde;o, c&oacute;digo ou EAN. Filtro de estoque: &gt;N (estoque m&iacute;nimo) ou &lt;N (estoque m&aacute;ximo), isolados ou combinados com o texto. Ex.: produto&gt;10 exibe os produtos com &quot;produto&quot; na descri&ccedil;&atilde;o e 10 ou mais unidades em estoque; produto&lt;10 exibe os que t&ecirc;m 10 ou menos." oninput="filtrarDebounced()">
    <textarea id="txtBuscaMulti" class="busca-multi-ta" style="display:none" title="Um c&oacute;digo, produto ou c&oacute;digo de barras por linha (ou separados por v&iacute;rgula)" placeholder="Um c&oacute;digo, produto ou c&oacute;digo de barras por linha (ou separados por v&iacute;rgula). Os tipos podem ser combinados livremente. Exemplo:&#10;08395&#10;7891234567890&#10;ARROZ" oninput="filtrarDebounced()"></textarea>
  </div>

  <div class="cg">
    <label class="cl" for="numPrc">Busca por valor (R$)</label>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:nowrap">
      <input type="number" id="numPrc" placeholder="Ex.: 250,00" step="0.01" min="0" oninput="onPrecoInput()">
      <label class="tgl-wrap" style="flex-shrink:0" title="Agrupa pares e trios de itens distintos cuja soma atinja o valor informado, respeitando o estoque m&iacute;nimo e a toler&acirc;ncia de at&eacute; R$ 40">
        <input type="checkbox" id="chkGrupar" onchange="filtrar()">
        <span class="tgl"></span>
        <span class="tgl-lbl">Agrupar</span>
      </label>
      <label class="tgl-wrap" style="flex-shrink:0" title="Busca combina&ccedil;&otilde;es que repetem o mesmo item (ex.: 3&times;08395). Os itens s&oacute; s&atilde;o marcados como usados ap&oacute;s a confirma&ccedil;&atilde;o.">
        <input type="checkbox" id="chkAcima" onchange="filtrar()">
        <span class="tgl"></span>
        <span class="tgl-lbl">Combinar</span>
      </label>
    </div>
  </div>

  <div class="cg" id="prcBoxWrap">
    <label class="cl">&nbsp;</label>
    <div class="prc-box" id="prcBox">
      <span class="prc-lbl">Mostrando pre&ccedil;os de</span><span class="prc-range" id="prcRange">&mdash;</span>
      <span class="prc-hint" id="prcHint"></span>
    </div>
  </div>

  <div class="cg" id="btnLimparFiltrosWrap">
    <label class="cl">&nbsp;</label>
    <button class="btn btn-s btn-sm" id="btnLimparFiltros" onclick="limparFiltros()"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M3 3l10 10M13 3 3 13"/></svg>Limpar filtros</button>
  </div>

  <div class="cg">
    <label class="cl" for="selLimite">Itens exibidos</label>
    <select id="selLimite" onchange="aplicarLimite()" style="background:var(--bg2);border:1px solid var(--brd);color:var(--txt);padding:6px 10px;border-radius:6px;font-size:13px;outline:none;cursor:pointer">
    </select>
  </div>

  <div class="cg cg-reset">
    <label class="cl">&nbsp;</label>
    <button class="btn btn-d btn-sm" onclick="resetarUsados()" id="btnReset" title="Limpar itens usados"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M2.5 4.5h11M6 4.5v-1a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5v1M5.5 4.5l.7 8h3.6l.7-8"/><path d="M7 7.5v3M9 7.5v3"/></svg><span class="btn-txt">Limpar itens usados</span></button>
  </div>
</div>

<!-- STATS BAR -->
<div class="stats" id="stats">Carregando dados...</div>

<!-- COMBINAR COM QUANTIDADE (visível quando "Combinar" está ativo e há valor) — fica ANTES da tabela -->
<div id="combinarWrap" style="display:none">
  <div class="grp-hdr">Combina&ccedil;&atilde;o com repeti&ccedil;&atilde;o para <span id="combinarValorLabel">-</span><span id="combinarStatus" style="font-size:11px;color:var(--txt3);margin-left:12px"></span></div>
  <div class="grp-grid" id="combinarGrid"></div>
</div>

<!-- GRUPOS (visível quando agrupar está ativo e há valor informado) -->
<div id="gruposWrap" style="display:none">
  <div class="grp-hdr">Combina&ccedil;&otilde;es que somam <span id="grpValorLabel">-</span></div>
  <div class="grp-grid" id="gruposGrid"></div>
</div>

<!-- TABELA -->
<div class="tw" id="tw">
  <div class="msg">
    <p><svg class="spin-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="rgba(78,168,222,.18)" stroke-width="2.5"/><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="var(--acc)" stroke-width="2.5" stroke-linecap="round"/></svg>Conectando ao banco de dados...</p>
  </div>
</div>

<!-- CONFIGURAÇÕES MODAL -->
<div class="cfg-ov" id="cfgOv" onclick="fecharConfigsSe(event)" role="dialog" aria-modal="true" aria-label="Configurações">
  <div class="cfg-bx" id="cfgBx">
    <div class="cfg-ttl">
      <span class="cfg-ttl-txt">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><line x1="2" y1="4" x2="14" y2="4"/><line x1="2" y1="8" x2="14" y2="8"/><line x1="2" y1="12" x2="14" y2="12"/><circle cx="5" cy="4" r="1.6" fill="var(--bg2)"/><circle cx="10" cy="8" r="1.6" fill="var(--bg2)"/><circle cx="6" cy="12" r="1.6" fill="var(--bg2)"/></svg>
        Configura&ccedil;&otilde;es
      </span>
      <button class="auto-close" onclick="fecharConfigs()" title="Fechar" aria-label="Fechar"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
    </div>

    <div class="cfg-body" id="cfgBody">

      <!-- ── Banco de Dados ── -->
      <div class="cfg-sec">
        <div class="cfg-sec-ttl">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="4" rx="5.5" ry="2"/><path d="M2.5 4v4c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V4"/><path d="M2.5 8v4c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V8"/></svg>
          Banco de Dados (Firebird)
        </div>
        <div class="cfg-grid">
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgFbHost">Host / IP</label>
            <input class="cfg-inp" id="cfgFbHost" type="text" placeholder="127.0.0.1" spellcheck="false" autocomplete="off">
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgFbPort">Porta Firebird</label>
            <input class="cfg-inp" id="cfgFbPort" type="number" placeholder="3050" min="1" max="65535" style="font-family:inherit">
          </div>
        </div>
        <div class="cfg-grid-1">
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgFdbPath">Caminho do arquivo .FDB no servidor</label>
            <input class="cfg-inp" id="cfgFdbPath" type="text" placeholder="C:\\Dados\\BANCO.FDB" spellcheck="false" autocomplete="off">
          </div>
        </div>
        <div class="cfg-grid">
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgFbUser">Usu&aacute;rio</label>
            <input class="cfg-inp" id="cfgFbUser" type="text" placeholder="SYSDBA" spellcheck="false" autocomplete="off">
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgFbPass">Senha</label>
            <input class="cfg-inp" id="cfgFbPass" type="password" placeholder="masterkey" autocomplete="new-password">
          </div>
        </div>
        <span class="cfg-note">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;margin-top:1px"><circle cx="8" cy="8" r="6"/><line x1="8" y1="7" x2="8" y2="11"/><circle cx="8" cy="5" r=".6" fill="currentColor" stroke="none"/></svg>
          Altera&ccedil;&otilde;es no banco recarregam os dados automaticamente sem reiniciar.
        </span>
      </div>

      <!-- ── Servidor HTTP ── -->
      <div class="cfg-sec">
        <div class="cfg-sec-ttl">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="4" rx="1"/><rect x="1.5" y="9.5" width="13" height="4" rx="1"/><circle cx="4.5" cy="4.5" r=".8" fill="currentColor" stroke="none"/><circle cx="4.5" cy="11.5" r=".8" fill="currentColor" stroke="none"/></svg>
          Servidor HTTP
        </div>
        <div class="cfg-grid">
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgPorta" title="Porta HTTP">Porta HTTP</label>
            <input class="cfg-inp" id="cfgPorta" type="number" placeholder="7888" min="1024" max="65535" style="font-family:inherit">
            <span class="cfg-hint">Padr&atilde;o: 7888 &middot; requer reinicializa&ccedil;&atilde;o</span>
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgEstMin" title="Estoque m&iacute;nimo">Estoque m&iacute;nimo</label>
            <input class="cfg-inp" id="cfgEstMin" type="number" placeholder="5" min="0" max="9999" step="1" style="font-family:inherit">
            <span class="cfg-hint">As sugest&otilde;es nunca deixam o estoque abaixo deste valor (padr&atilde;o: 5)</span>
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgMargem" title="Acr&eacute;scimo sobre o custo de compra (%)">Acr&eacute;scimo sobre o custo (%)</label>
            <input class="cfg-inp" id="cfgMargem" type="text" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="10" style="font-family:inherit">
            <span class="cfg-hint">0&ndash;100 (padr&atilde;o: 10) &middot; vale para o &ldquo;Custo de compra&rdquo; do Modo Autom&aacute;tico</span>
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgMaxItens" title="M&aacute;ximo de itens carregados do banco">M&aacute;x. itens do banco</label>
            <input class="cfg-inp" id="cfgMaxItens" type="number" placeholder="2000" min="100" max="20000" step="100" style="font-family:inherit">
            <span class="cfg-hint">100&ndash;20000 (padr&atilde;o: 2000) &middot; aplicado imediatamente</span>
          </div>
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgAppName" title="Nome da aplica&ccedil;&atilde;o">Nome da aplica&ccedil;&atilde;o</label>
            <input class="cfg-inp" id="cfgAppName" type="text" placeholder="Consulta de Estoque">
            <span class="cfg-hint">Requer reinicializa&ccedil;&atilde;o</span>
          </div>
        </div>
        <span class="cfg-note cfg-note-warn">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;margin-top:1px"><path d="M8 1.5 1.5 13.5h13z"/><line x1="8" y1="6" x2="8" y2="9.5"/><circle cx="8" cy="12" r=".7" fill="currentColor" stroke="none"/></svg>
          A altera&ccedil;&atilde;o da porta ou do nome requer a reinicializa&ccedil;&atilde;o do servidor.
        </span>
      </div>

      <!-- ── Palavras Proibidas ── -->
      <div class="cfg-sec">
        <div class="cfg-sec-ttl">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2 4h12M4 8h8M6 12h4"/></svg>
          Palavras Proibidas
          <span class="cfg-proib-count" id="cfgProibCount" title="Termos v&aacute;lidos que ser&atilde;o salvos (sem repetidos nem linhas vazias)">0 palavras</span>
        </div>
        <div class="cfg-grid-1">
          <div class="cfg-field">
            <label class="cfg-lbl" for="cfgProib">Um termo por linha &mdash; itens cuja descri&ccedil;&atilde;o contenha o termo n&atilde;o s&atilde;o sugeridos. Tamb&eacute;m &eacute; poss&iacute;vel colar termos separados por v&iacute;rgula ou ponto e v&iacute;rgula; o formato &eacute; ajustado automaticamente.</label>
            <textarea class="cfg-inp cfg-ta" id="cfgProib" placeholder="PRODUTO EXEMPLO&#10;OUTRA MARCA&#10;ITEM ESPEC&Iacute;FICO" oninput="_aoDigitarProibidos()" onblur="_formatarCampoProibidos()" onpaste="setTimeout(_formatarCampoProibidos, 0)"></textarea>
            <div class="cfg-proib-info" id="cfgProibInfo" aria-live="polite"></div>
          </div>
        </div>
        <span class="cfg-note">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;margin-top:1px"><circle cx="8" cy="8" r="6"/><line x1="8" y1="7" x2="8" y2="11"/><circle cx="8" cy="5" r=".6" fill="currentColor" stroke="none"/></svg>
          Altera&ccedil;&otilde;es na lista recarregam os dados e reconstroem o filtro automaticamente.
        </span>
      </div>

    </div><!-- /cfg-body -->

    <div class="cfg-ftr">
      <span class="cfg-status" id="cfgStatus" role="status" aria-live="polite"></span>
      <div style="display:flex;gap:8px;flex-shrink:0">
        <button class="btn btn-s btn-sm" onclick="fecharConfigs()">Cancelar</button>
        <button class="btn btn-p btn-sm" id="cfgSalvarBtn" onclick="salvarConfigs()">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M13.5 4.5l-9 9-4-4"/></svg>
          Salvar
        </button>
      </div>
    </div>

  </div>
</div>

<!-- MODO AUTOMÁTICO MODAL -->
<div class="auto-ov" id="autoOv">
  <div class="auto-bx" id="autoBx">
    <div class="auto-ttl">
      <span><svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style="vertical-align:middle;margin-right:6px"><path d="M9.5 1 3 9.5h5L6.5 15 13.5 6.5H8.5z"/></svg>Modo Autom&aacute;tico</span>
      <button class="auto-close" onclick="fecharModoAuto()" title="Fechar" aria-label="Fechar"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
    </div>
    <div class="auto-desc">
      Cole a lista no formato abaixo e clique em <strong>Iniciar</strong>.
      O sistema buscar&aacute; os c&oacute;digos automaticamente.<br>
      <span style="color:var(--acc);font-family:Consolas,monospace;font-size:11px">
        Vendedor 1:<br>139,00&nbsp;&nbsp;CREDITO<br>Vendedor 2:<br>177,00&nbsp;&nbsp;CREDITO&nbsp;|&nbsp;23,00&nbsp;&nbsp;PIX<br>Vendedor 3:<br>197,00&nbsp;&nbsp;PIX&nbsp;&nbsp;[NAO ENCONTRADO]
      </span>
      <span style="display:block;margin-top:4px;font-size:11px">
        O marcador "[NAO ENCONTRADO]" &eacute; opcional e &uacute;til ao reutilizar um resultado anterior;
        ele &eacute; sempre substitu&iacute;do pelos c&oacute;digos encontrados neste processamento.
        Use &quot;|&quot; para mais de uma forma de pagamento no mesmo pedido.
        Se a lista j&aacute; tiver c&oacute;digos (resultado anterior), cada linha &eacute; apenas conferida no
        estoque (inclusive o estoque de parada da lista personalizada, quando configurado) e mantida;
        s&oacute; s&atilde;o refeitas as linhas com c&oacute;digo inexistente, inativo ou sem estoque suficiente.
      </span>
    </div>
    <div class="auto-base" role="radiogroup" aria-label="Valor de refer&ecirc;ncia">
      <span class="cl">Valor de refer&ecirc;ncia</span>
      <label class="auto-base-op" title="Usa o pre&ccedil;o de venda de cada produto (padr&atilde;o)">
        <input type="radio" name="autoBase" id="autoBaseNormal" value="normal" onchange="_salvarPrefBaseAuto()" checked>
        <span>Normal <small>(pre&ccedil;o de venda)</small></span>
      </label>
      <label class="auto-base-op" id="autoBaseCustoLbl" title="Usa o custo de compra de cada produto acrescido de 10% para chegar ao valor pedido">
        <input type="radio" name="autoBase" id="autoBaseCusto" value="custo" onchange="_salvarPrefBaseAuto()">
        <span>Custo de compra <small>(+<span id="autoMargemTxt">10</span>%)</small></span>
      </label>
      <button class="btn btn-s btn-sm margem-eng" type="button" id="autoMargemBtn" onclick="_alternarMargemRapida()" title="Mudar a porcentagem sobre o custo de compra" aria-label="Mudar a porcentagem sobre o custo de compra" aria-expanded="false" aria-controls="autoMargemBox"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7.5 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3.5a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 7.2l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.3.9z"/></svg></button>
      <div class="margem-box" id="autoMargemBox" hidden>
        <label for="autoMargemInp">Acr&eacute;scimo sobre o custo (%)</label>
        <input class="cfg-inp" id="autoMargemInp" type="text" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="10" onkeydown="_teclaMargemRapida(event)">
        <button class="btn btn-p btn-sm" type="button" id="autoMargemSalvar" onclick="_salvarMargemRapida()">Salvar</button>
        <button class="btn btn-s btn-sm" type="button" onclick="_mostrarMargemRapida(false)">Cancelar</button>
        <span class="margem-aviso" id="autoMargemAviso" role="status">De 0 a 100 (vazio: 10). Vale para todos os computadores.</span>
      </div>
    </div>
    <div id="autoDecisoesCusto" class="cst-guardadas" style="display:none">
      <span id="autoDecisoesTxt"></span>
      <button class="btn btn-s btn-sm" type="button" id="autoDecisoesVer" onclick="_alternarListaDecisoesCusto()">Ver</button>
      <button class="btn btn-s btn-sm" type="button" onclick="_desfazerTodasDecisoesCusto()">Revogar todas</button>
      <div id="autoDecisoesLista" class="cst-lista" style="display:none"></div>
    </div>
    <div>
      <div class="cl" style="margin-bottom:4px">Lista de entrada</div>
      <textarea class="auto-ta" id="autoInput" placeholder="Cole aqui a lista..."></textarea>
    </div>
    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;/*overflow-x:auto*/">
      <label class="tgl-wrap" id="lpToggleWrap" title="Restringe a busca apenas aos c&oacute;digos configurados, permitindo repeti-los" style="width:fit-content;flex-shrink:0">
        <input type="checkbox" id="chkListaPersonalizada" onchange="toggleListaPersonalizada()">
        <span class="tgl"></span>
        <span class="tgl-lbl" id="lpToggleLbl">Usar lista personalizada</span>
      </label>
      <button class="btn btn-s btn-sm" type="button" onclick="abrirListaPersonalizadaModal()" style="vertical-align:middle;flex-shrink:0">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M3 4.5h10M3 8h10M3 11.5h6"/></svg>Configurar lista
      </button>
      <span id="lpResumo" style="font-size:11px;color:var(--txt3);flex-shrink:0;white-space:nowrap"></span>
      <label class="tgl-wrap" id="reaproveitarToggleWrap" title="Permite reutilizar o mesmo c&oacute;digo em v&aacute;rias linhas e combina&ccedil;&otilde;es, respeitando o estoque m&iacute;nimo configurado. O c&oacute;digo s&oacute; &eacute; marcado como usado quando n&atilde;o houver mais saldo acima do m&iacute;nimo. V&aacute;lido apenas no modo padr&atilde;o, sem lista personalizada." style="width:fit-content;flex-shrink:0">
        <input type="checkbox" id="chkReaproveitarPadrao" onchange="_salvarPrefReaproveitar()">
        <span class="tgl"></span>
        <span class="tgl-lbl">Reaproveitar c&oacute;digo</span>
      </label>
    </div>
    <div id="autoResultWrap" style="display:none">
      <div class="auto-res-cab">
        <div class="cl">Resultado</div>
        <div class="auto-res-ops">
          <label class="tgl-wrap" id="autoSepWrap" title="Separadores: coloca uma linha separadora ap&oacute;s cada item (entre os pedidos do mesmo vendedor) e ap&oacute;s cada vendedor. Desligada, a sa&iacute;da n&atilde;o leva separadores e fica uma linha em branco entre os vendedores.">
            <input type="checkbox" id="autoSep" onchange="_sepAlternarAtivo()" checked>
            <span class="tgl"></span>
            <span class="tgl-lbl">Separadores</span>
          </label>
          <button class="btn btn-s btn-sm" type="button" id="autoSepBtn" onclick="_sepAlternarPainel()" aria-expanded="false" aria-controls="autoSepPainel" title="Configurar separadores: escolha o modelo, o texto e a quantidade de cada separador">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" style="flex-shrink:0"><line x1="2" y1="4" x2="14" y2="4"/><line x1="2" y1="8" x2="14" y2="8"/><line x1="2" y1="12" x2="14" y2="12"/><circle cx="5" cy="4" r="1.6" fill="var(--bg2)"/><circle cx="10" cy="8" r="1.6" fill="var(--bg2)"/><circle cx="6" cy="12" r="1.6" fill="var(--bg2)"/></svg><span class="btn-txt">Configurar separadores</span>
          </button>
          <label class="tgl-wrap" id="autoQuebraWrap" title="Quebrar linhas (36 colunas): quebra as linhas de pedido em at&eacute; 36 colunas, com a continua&ccedil;&atilde;o iniciada por &quot;+&quot;. Desligada, cada pedido fica em uma linha s&oacute;.">
            <input type="checkbox" id="autoQuebra" onchange="_alternarQuebraAuto()" checked>
            <span class="tgl"></span>
            <span class="tgl-lbl">Quebrar linhas (36 colunas)</span>
          </label>
        </div>
      </div>
      <div class="sep-painel" id="autoSepPainel">
        <div class="sep-grade">
        <div class="sep-card" id="sepCardPed" role="group" aria-label="Separador após cada item">
          <label class="tgl-wrap" title="Ap&oacute;s cada item: linha colocada entre dois pedidos do mesmo vendedor (o item &eacute; o pedido)">
            <input type="checkbox" id="sepLigPed" onchange="_sepMudou('pedidos')" checked>
            <span class="tgl"></span>
            <span class="tgl-lbl">Ap&oacute;s cada item</span>
          </label>
          <div class="sep-cmp">
            <div class="sep-cp"><label class="cl" for="sepModPed">Modelo</label><select id="sepModPed" onchange="_sepMudouModelo('pedidos')" title="Modelo: modelos prontos; para usar o seu, digite no campo Texto"></select></div>
            <div class="sep-cp"><label class="cl" for="sepTxtPed">Texto</label><input type="text" id="sepTxtPed" maxlength="10" aria-describedby="sepMsgPed" autocomplete="off" spellcheck="false" oninput="_sepMudou('pedidos')" title="Texto: o que se repete na linha (at&eacute; 10 caracteres, um emoji ocupa 2; s&oacute; s&iacute;mbolos)"></div>
            <div class="sep-cp"><label class="cl" for="sepQtdPed">Quantidade</label><input type="number" id="sepQtdPed" min="1" max="200" step="1" oninput="_sepMudou('pedidos')" onchange="_sepFinalizarQtd('pedidos')" title="Quantidade: quantas vezes o texto se repete na linha"></div>
          </div>
          <pre class="sep-prev" id="sepPrevPed" aria-hidden="true"></pre>
          <div class="sep-msg" id="sepMsgPed" aria-live="polite"></div>
        </div>
        <div class="sep-card" id="sepCardVen" role="group" aria-label="Separador após cada vendedor">
          <label class="tgl-wrap" title="Ap&oacute;s cada vendedor: linha colocada no fim do bloco de cada vendedor, inclusive o &uacute;ltimo da lista. Desligada, fica uma linha em branco entre os vendedores.">
            <input type="checkbox" id="sepLigVen" onchange="_sepMudou('vendedor')" checked>
            <span class="tgl"></span>
            <span class="tgl-lbl">Ap&oacute;s cada vendedor</span>
          </label>
          <div class="sep-cmp">
            <div class="sep-cp"><label class="cl" for="sepModVen">Modelo</label><select id="sepModVen" onchange="_sepMudouModelo('vendedor')" title="Modelo: modelos prontos; para usar o seu, digite no campo Texto"></select></div>
            <div class="sep-cp"><label class="cl" for="sepTxtVen">Texto</label><input type="text" id="sepTxtVen" maxlength="10" aria-describedby="sepMsgVen" autocomplete="off" spellcheck="false" oninput="_sepMudou('vendedor')" title="Texto: o que se repete na linha (at&eacute; 10 caracteres, um emoji ocupa 2; s&oacute; s&iacute;mbolos)"></div>
            <div class="sep-cp"><label class="cl" for="sepQtdVen">Quantidade</label><input type="number" id="sepQtdVen" min="1" max="200" step="1" oninput="_sepMudou('vendedor')" onchange="_sepFinalizarQtd('vendedor')" title="Quantidade: quantas vezes o texto se repete na linha"></div>
          </div>
          <pre class="sep-prev" id="sepPrevVen" aria-hidden="true"></pre>
          <div class="sep-msg" id="sepMsgVen" aria-live="polite"></div>
        </div>
        </div>
        <div class="sep-rod">
          <span class="sep-dica">O texto aceita s&oacute; s&iacute;mbolos (sem letras, n&uacute;meros, &quot;|&quot; ou &quot;:&quot;). Ao colar o resultado de volta, as linhas separadoras de qualquer modelo s&atilde;o ignoradas e recolocadas.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-s btn-sm" type="button" onclick="_sepRestaurarPadrao()" title="Restaurar padr&atilde;o: volta aos separadores de f&aacute;brica (&#9618; ap&oacute;s cada item e &#8593;&#8595; ap&oacute;s cada vendedor, com 36 caracteres) e liga a chave Separadores"><span class="btn-txt">Restaurar padr&atilde;o</span></button>
            <button class="btn btn-s btn-sm" type="button" onclick="_sepAlternarPainel()" aria-label="Fechar a configura&ccedil;&atilde;o dos separadores" title="Fechar a configura&ccedil;&atilde;o dos separadores"><span class="btn-txt">Fechar</span></button>
          </div>
        </div>
      </div>
      <textarea class="auto-ta-out" id="autoOutput" readonly></textarea>
    </div>
    <div class="auto-ftr">
      <span class="auto-status" id="autoStatus">Aguardando lista...</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-s btn-sm" id="autoCopyBtn" style="display:none" onclick="copiarResultadoAuto()"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><rect x="5" y="4" width="8" height="10" rx="1.5"/><path d="M5 6H3.5A1.5 1.5 0 0 0 2 7.5v5A1.5 1.5 0 0 0 3.5 14H8a1.5 1.5 0 0 0 1.5-1.5V11"/><path d="M7.5 4a1.5 1.5 0 0 1 3 0"/></svg>Copiar resultado</button>
        <button class="btn btn-d btn-sm" onclick="fecharModoAuto()">Fechar</button>
        <button class="btn btn-p btn-sm" id="autoIniciarBtn" onclick="iniciarModoAuto()"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M4 2.5v11l9.5-5.5z"/></svg>Iniciar</button>
      </div>
    </div>
  </div>
</div>

<!-- MODAL: LISTA PERSONALIZADA -->
<div class="auto-ov" id="lpOv">
  <div class="auto-bx" id="lpBx">
    <div class="auto-ttl">
      <span><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:6px"><path d="M3 4.5h10M3 8h10M3 11.5h6"/></svg>Lista Personalizada</span>
      <button class="auto-close" onclick="fecharListaPersonalizadaModal()" title="Fechar" aria-label="Fechar"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
    </div>
    <div class="auto-desc">
      Um c&oacute;digo por linha. Formato: <strong>c&oacute;digo, estoque de parada (opcional)</strong>.
      Quando o estoque do produto atingir esse valor, o Modo Autom&aacute;tico deixa de utiliz&aacute;-lo.
      Sem o segundo valor, o c&oacute;digo &eacute; utilizado at&eacute; o estoque zerar.<br>
      <span style="color:var(--acc);font-family:Consolas,monospace;font-size:11px">
        Exemplo:<br>00278, 30<br>08395
      </span>
    </div>
    <div>
      <div class="cl" style="margin-bottom:4px">C&oacute;digos</div>
      <div class="ocr-barra">
        <button class="btn btn-s btn-sm" type="button" onclick="_ocrEscolherFoto()" title="Ler c&oacute;digos por foto: l&ecirc; os c&oacute;digos escritos &agrave; m&atilde;o em uma ou mais fotos e adiciona &agrave; lista (gratuito, funciona sem internet)">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:5px"><path d="M2 5.5h2.5L6 3.5h4l1.5 2H14v7.5H2z"/><circle cx="8" cy="9" r="2.4"/></svg><span class="btn-txt">Ler c&oacute;digos por foto</span>
        </button>
        <span class="auto-lp-hint">Tamb&eacute;m &eacute; poss&iacute;vel colar (Ctrl+V) ou arrastar uma ou mais fotos para este painel.</span>
        <input type="file" id="ocrArquivo" accept="image/*" multiple style="display:none" onchange="_ocrArquivoEscolhido(this)">
      </div>
      <textarea class="auto-ta-lp" id="lpTextarea" style="min-height:220px" placeholder="00278, 30&#10;08395"></textarea>
      <div class="auto-lp-hint">Os c&oacute;digos podem se repetir entre e dentro das combina&ccedil;&otilde;es para fechar o valor. Na sa&iacute;da, repeti&ccedil;&otilde;es aparecem como <strong>3*c&oacute;digo</strong>.</div>
    </div>
    <div class="auto-ftr">
      <span class="auto-status" id="lpStatus"></span>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-d btn-sm" onclick="fecharListaPersonalizadaModal()">Cancelar</button>
        <button class="btn btn-p btn-sm" id="lpSalvarBtn" onclick="salvarListaPersonalizada()">Salvar lista</button>
      </div>
    </div>
  </div>
</div>

<!-- MODAL: REVISÃO DA LEITURA DE CÓDIGOS POR FOTO -->
<div class="auto-ov" id="ocrOv">
  <div class="auto-bx" id="ocrBx" tabindex="-1" style="max-width:1020px;width:96%;outline:none">
    <div class="auto-ttl">
      <span>Leitura de c&oacute;digos por foto</span>
      <button class="auto-close" onclick="_ocrFechar()" title="Fechar" aria-label="Fechar"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
    </div>
    <div class="auto-desc ocr-resumo" id="ocrResumo">Preparando a leitura...</div>
    <div class="ocr-nav" id="ocrNav" hidden>
      <button class="btn btn-s btn-sm" type="button" id="ocrAntBtn" onclick="_ocrIrParaFoto(_ocr.atual - 1)" title="Anterior: volta para a foto anterior"><span class="btn-txt">&lsaquo; Anterior</span></button>
      <select id="ocrFotoSel" onchange="_ocrIrParaFoto(parseInt(this.value, 10))" title="Escolher a foto" aria-label="Escolher a foto"></select>
      <button class="btn btn-s btn-sm" type="button" id="ocrProxBtn" onclick="_ocrIrParaFoto(_ocr.atual + 1)" title="Pr&oacute;xima: avan&ccedil;a para a pr&oacute;xima foto"><span class="btn-txt">Pr&oacute;xima &rsaquo;</span></button>
    </div>
    <div class="ocr-ferr">
      <button class="btn btn-s btn-sm" type="button" id="ocrMaisBtn" onclick="_ocrEscolherFoto()" title="+ Fotos: acrescenta mais fotos a esta leitura (tamb&eacute;m &eacute; poss&iacute;vel colar ou arrastar)"><span class="btn-txt">+ Fotos</span></button>
      <button class="btn btn-s btn-sm" type="button" id="ocrManualBtn" onclick="_ocrAdicionarManual()" disabled title="+ C&oacute;digo manual: acrescenta uma linha para digitar um c&oacute;digo que o leitor n&atilde;o encontrou. O que for digitado fica registrado em ocr-manual.log, para melhorar a leitura no futuro."><span class="btn-txt">+ C&oacute;digo manual</span></button>
      <button class="btn btn-s btn-sm" type="button" id="ocrCoresBtn" onclick="_ocrMostrarCores(document.getElementById('ocrCores').hidden)" aria-expanded="false" title="Cores: escolher a cor de cada situa&ccedil;&atilde;o da leitura"><span class="btn-txt">Cores</span></button>
      <span class="ocr-zoom">
        <button class="btn btn-s btn-sm" type="button" id="ocrZoomMenos" onclick="_ocrZoomPasso(-1)" disabled title="Diminuir o zoom (tamb&eacute;m Ctrl + roda do mouse)" aria-label="Diminuir o zoom">&minus;</button>
        <span class="ocr-zoom-txt" id="ocrZoomTxt">100%</span>
        <button class="btn btn-s btn-sm" type="button" id="ocrZoomMais" onclick="_ocrZoomPasso(1)" disabled title="Aumentar o zoom (tamb&eacute;m Ctrl + roda do mouse). Com zoom, arraste a foto para mov&ecirc;-la." aria-label="Aumentar o zoom">+</button>
        <button class="btn btn-s btn-sm" type="button" id="ocrZoomAjustar" onclick="_ocrZoomPara(1)" disabled title="Ajustar: volta ao tamanho que cabe na janela"><span class="btn-txt">Ajustar</span></button>
      </span>
    </div>
    <div class="ocr-cores" id="ocrCores" hidden>
      <div class="ocr-cores-sit" id="ocrCoresSit" role="group" aria-label="Situa&ccedil;&atilde;o que ter&aacute; a cor alterada" onclick="_ocrCliqueCores(event)"></div>
      <div class="ocr-cores-pal" id="ocrCoresPal" role="group" aria-label="Paleta de cores" onclick="_ocrCliqueCores(event)"></div>
      <div class="ocr-cores-ac">
        <label>Outra cor: <input type="color" id="ocrCorOutra" oninput="_ocrEscolherCor(this.value, false)" onchange="_ocrEscolherCor(this.value, true)" title="Outra cor: abre o seletor completo do computador"></label>
        <button class="btn btn-s btn-sm" type="button" onclick="_ocrCoresPadrao()" title="Restaurar cores padr&atilde;o: volta &agrave;s cores originais de todas as situa&ccedil;&otilde;es">Restaurar cores padr&atilde;o</button>
      </div>
      <div class="ocr-cores-aviso" id="ocrCoresAviso" role="status"></div>
    </div>
    <div class="ocr-corpo">
      <div class="ocr-img-wrap" id="ocrImgWrap"><canvas id="ocrCanvas" width="10" height="10"></canvas></div>
      <div class="ocr-lista" id="ocrLista"></div>
    </div>
    <div class="auto-ftr">
      <span class="auto-status" id="ocrStatus"></span>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-d btn-sm" onclick="_ocrFechar()">Cancelar</button>
        <button class="btn btn-p btn-sm" id="ocrAdicionarBtn" onclick="_ocrAdicionar()" disabled>Adicionar &agrave; lista</button>
      </div>
    </div>
  </div>
</div>

<!-- MODAL: ALERTA CONSOLIDADO — CÓDIGOS DA LISTA PERSONALIZADA ESGOTADOS -->
<!-- Substitui o antigo fluxo de confirmação um-a-um: todos os códigos que
     precisam de decisão aparecem de uma vez, cada um com nome do produto,
     o motivo do alerta e botões individuais de "Excluir"/"Deixar para
     depois", além de botões no rodapé para resolver todos de uma só vez. -->
<div class="auto-ov" id="lpAlertaOv">
  <div class="auto-bx" id="lpAlertaBx" style="max-width:560px">
    <div class="auto-ttl">
      <span><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:6px"><path d="M8 5v4M8 11.2h.01"/><path d="M7.16 2.68 1.4 12.5A1.4 1.4 0 0 0 2.6 14.6h10.8a1.4 1.4 0 0 0 1.2-2.1L8.84 2.68a1.4 1.4 0 0 0-2.42-.01"/></svg>C&oacute;digos da lista personalizada esgotados</span>
      <button class="auto-close" onclick="_lpaResolverTodos('depois')" title="Fechar (adia todos; o alerta ser&aacute; exibido novamente nesta sess&atilde;o ou na pr&oacute;xima abertura do sistema)" aria-label="Fechar"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
    </div>
    <div class="auto-desc" id="lpAlertaCount">Os c&oacute;digos abaixo est&atilde;o na sua lista personalizada, mas cada um deles est&aacute; zerado, negativado, foi exclu&iacute;do do banco, est&aacute; INATIVO no sistema ou atingiu o estoque de parada configurado (o motivo est&aacute; indicado em cada linha). Para cada c&oacute;digo, escolha se deseja exclu&iacute;-lo da lista ou decidir depois (o alerta &eacute; exibido novamente a cada sess&atilde;o, at&eacute; que haja uma decis&atilde;o), ou resolva todos de uma vez pelos bot&otilde;es do rodap&eacute;.</div>
    <div class="lpa-lista" id="lpAlertaLista"></div>
    <div class="lpa-rodape">
      <button class="btn btn-s btn-sm" onclick="_lpaResolverTodos('depois')">Deixar todos para depois</button>
      <button class="btn btn-d btn-sm" onclick="_lpaResolverTodos('excluir')">Excluir todos</button>
    </div>
  </div>
</div>

<!-- CRÉDITOS -->
<footer class="credito">Consulta de Estoque &mdash; desenvolvido por <b>Ruda Gabriel</b></footer>

<!-- VOLTAR AO TOPO -->
<button class="btn-top" id="btnTopo" onclick="voltarAoTopo()" title="Voltar ao topo" aria-label="Voltar ao topo">
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 12.5V3.5"/><path d="M3.5 8 8 3.5 12.5 8"/></svg>
</button>

<!-- TOAST -->
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<!-- ESTOQUE ENGINE — mesmo módulo importado pelos testes unitários -->
<script>
${engineSrcSeguro}
</script>

<script>
"use strict";
// ── ATENÇÃO PARA QUEM FOR EDITAR ESTE BLOCO (achado de auditoria) ────────────
// TUDO daqui até o fechamento desta tag de script vive dentro de UMA ÚNICA
// template literal do Node.js (consulta-estoque.js, função gerarHTML()) — o
// parser do Node processa escapes de barra invertida ANTES deste texto virar
// HTML/JS de verdade no navegador. Qualquer regex client-side com \\d, \\s,
// \\w, \\n etc. PRECISA da barra DUPLICADA aqui (\\\\d vira \\d depois de o
// Node processar, e só ENTÃO o navegador entende como "dígito"). Escrever a
// barra simples (\\d) faz o Node descartá-la silenciosamente — vira só "d" no
// HTML final, o regex do browser passa a significar outra coisa TOTALMENTE
// diferente, sem nenhum erro de sintaxe em lugar nenhum (nem node -c, nem
// validar-client.js pegam isso, porque o resultado ainda é um regex
// sintaticamente válido — só semanticamente errado). Ao adicionar/editar
// qualquer regex aqui: teste manualmente com um valor que dependa do escape
// (ex.: o filtro ">10"/"<10" de busca por estoque) antes de confiar que
// "parece certo no código-fonte".
var _S = ${serverCfg};

// ── Estado do cliente ────────────────────────────────────────────────────────
var _itens   = [];   // Todos os itens recebidos do servidor
var _lpConfiavel = false; // espelha lpConfiavel do servidor (ver _verificarAlertasListaPersonalizada)
var _carregarSeq = 0;     // descarta respostas de /api/itens que chegam fora de ordem
var _lpEstoquesReais = Object.create(null); // {codigo: {estoque, descricao}} — dados REAIS dos códigos
                            // da lista personalizada, vindo do servidor sem o corte de
                            // maxItens/estoqueMinimo/proibidos (ver /api/itens → lpEstoquesReais).
                            // Usado por _verificarAlertasListaPersonalizada() em vez de
                            // checar presença em _itens (que é truncado/priorizado).
var _vis     = [];   // Itens visíveis após filtros
var _ldg     = false;
var _erroCli = null;
var _pollT   = null;
var _toastT  = null;
var _limiteItens    = _S.maxItens; // Limite de itens exibidos (controlado pelo select)
var _filtrarTimer   = null;        // Debounce do campo de busca
var _renderRAF      = null;        // Controle de rAF para renderTabela
var _dadosFingerprint = '';        // Fingerprint para evitar re-render sem mudança de dados
var _gruposTimer    = null;        // Async de encontrarGrupos
var _nUsadosVis     = 0;           // Contagem de usados nos itens visíveis (evita filter() extra)
var _ultimoTermosEncontrados = null; // Set de termos (busca personalizada) que bateram na última filtrar()

// ── PERFIL DE DESEMPENHO DA MÁQUINA ───────────────────────────────────────────
// Detectado UMA vez no carregamento. Serve para calibrar tamanho de lote de
// render e debounce: um PC de loja com 2 núcleos e 4 GB não pode receber a
// mesma carga que uma workstation. Toda propriedade usada aqui é opcional no
// padrão web (Safari/Firefox não expõem deviceMemory) — por isso cada leitura
// tem fallback e o resultado só "piora" o perfil quando há evidência concreta
// de hardware modesto; na ausência de dados, assume perfil normal (nunca
// degrada a experiência de quem tem máquina boa por falta de informação).
var _perfil = (function() {
    var nucleos = 0, memoria = 0;
    try { nucleos = Number(navigator.hardwareConcurrency) || 0; } catch (_) {}
    try { memoria = Number(navigator.deviceMemory)        || 0; } catch (_) {}
    var reduzirMovimento = false;
    try {
        reduzirMovimento = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {}
    // "Fraca" = evidência explícita de poucos núcleos OU pouca RAM.
    var fraca = (nucleos > 0 && nucleos <= 4) || (memoria > 0 && memoria <= 4);
    return {
        nucleos:          nucleos,
        memoria:          memoria,
        fraca:            fraca,
        reduzirMovimento: reduzirMovimento,
        // Linhas por lote de render. Lote menor = cada inserção no DOM custa
        // menos e a página responde antes; o resto entra conforme a rolagem.
        loteRender:       fraca ? 120 : 300,
        // Debounce da busca: em máquina fraca, esperar um pouco mais evita
        // disparar filtro+render no meio da digitação.
        debounceMs:       fraca ? 260 : 160
    };
})();

// ── ESTADO DA RENDERIZAÇÃO INCREMENTAL ────────────────────────────────────────
// _vis pode ter dezenas de milhares de itens, mas o DOM só recebe o que já foi
// efetivamente rolado até. _renderCursor marca quantas linhas de _vis já estão
// no DOM na renderização atual.
var _renderCursor   = 0;
var _renderObserver = null;  // IntersectionObserver da sentinela de "carregar mais"
// Objetos de geração: o engine incrementa .valor ao iniciar, caller usa o mesmo
// objeto para cancelar uma busca em andamento incrementando externamente.
var _gruposGenObj   = { valor: 0 };
var _combinarGenObj = { valor: 0 };

// ── Sort por coluna: persistido no localStorage ───────────────────────────────
// Valores válidos para _sortKey: 'estoque' | 'preco' | 'ultimaVenda'
// Valores válidos para _sortDir: 'asc' | 'desc'
// A lista de chaves aceitas é validada na leitura do localStorage: um valor
// desconhecido (versão antiga, edição manual, storage corrompido) cai no
// padrão 'estoque' em vez de deixar _sortKey inválido e a tabela sem ordem
// definida.
var _SORT_KEYS_VALIDAS = ['estoque', 'preco', 'ultimaVenda'];
var _sortKey = (function() {
    try {
        var v = localStorage.getItem('est-sort-key');
        return (_SORT_KEYS_VALIDAS.indexOf(v) !== -1) ? v : 'estoque';
    } catch(_) { return 'estoque'; }
})();
var _sortDir = (function() {
    try { var v = localStorage.getItem('est-sort-dir'); return (v === 'asc') ? 'asc' : 'desc'; } catch(_) { return 'desc'; }
})();

// ── Faixa "acima" (+R$40) — fixa ──────────────────────────────────────────────
// Antes era ampliável (+40, +80, +120...) via confirmação manual num toast.
// Agora a faixa é sempre +R$40; quando não há resultado, a busca continua
// automaticamente no restante do banco de dados (ver _buscarRestanteSeNecessario)
// em vez de pedir para ampliar a faixa de preço.
// Constantes FAIXA_COMBINAR, FAIXA_EXCEDENTE_LP, FLOAT_EPS, PRECO_SENTINEL_ZERADO
// e MAX_COMBINAR_RESULTADOS são expostas como globals pelo estoque-engine.js (UMD).
// Declaradas apenas no engine — fonte única de verdade.

// Intervalo de polling enquanto banco está carregando (ms) — exclusivo do UI
var POLL_INTERVALO_MS = 1800;

// ── Busca exaustiva no banco (substitui o antigo "ampliar +R$40") ────────────
// Geração por tipo de busca ('item' | 'grupo'): incrementar invalida qualquer
// busca anterior em andamento, evitando que um resultado tardio de uma busca
// já obsoleta (ex: usuário trocou o valor digitado) seja aplicado por engano.
var _buscaRestanteGen   = { item: 0, grupo: 0, multi: 0 };
var _buscaRestanteTimer = { item: null, grupo: null, multi: null };

// Referências DOM cacheadas em DOMContentLoaded (evita getElementById a cada keystroke)
var _elBusca = null, _elPrc = null, _elGrupar = null, _elAcima = null, _elBuscaMulti = null;

// ── Ícones SVG (definidos uma vez, reutilizados no HTML gerado dinamicamente) ─
var _icons = {
    ok:   '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:4px"><path d="M2 8.5 6 13l8-9"/></svg>',
    warn: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;margin-right:4px"><path d="M8 1.5 1.5 13.5h13z"/><line x1="8" y1="6" x2="8" y2="9.5"/><circle cx="8" cy="12" r=".7" fill="currentColor" stroke="none"/></svg>',
    spin: '<svg class="spin-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="rgba(78,168,222,.18)" stroke-width="2.5"/><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="var(--acc)" stroke-width="2.5" stroke-linecap="round"/></svg>',
    // Ícones de ordenação — mesmo padrão dos demais (viewBox 16x16, fill:none,
    // stroke:currentColor, pontas arredondadas, aria-hidden). Herdam a cor do
    // <th>, então acompanham automaticamente o realce de coluna ativa.
    sortAsc:    '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.75 8 5.75l4 4"/></svg>',
    sortDesc:   '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.25 8 10.25l4-4"/></svg>',
    copiar:     '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5A1.5 1.5 0 0 0 9 2H4a2 2 0 0 0-2 2v5a1.5 1.5 0 0 0 1.5 1.5"/></svg>',
    fechar:     '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
    sortNeutro: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.75 6.5 8 3.25l3.25 3.25"/><path d="M11.25 9.5 8 12.75 4.75 9.5"/></svg>'
};

// ── Modal confirm customizado (substitui confirm() nativo) ────────────────────
// opts.itensScroll (opcional): array de strings — quando presente, renderiza
// num bloco DEDICADO com scroll próprio (só ele rola), entre "msg" (fixo,
// sempre visível) e opts.msgApos (fixo, sempre visível, opcional). Sem
// itensScroll, comportamento igual a antes (um único bloco de texto).
function _modalConfirm(msg, onOk, onCancel, opts) {
    opts = opts || {};
    // Defensivo: se um modal anterior ainda estiver no DOM (ex: em transição de
    // saída de 220ms, ou um encadeamento rápido de confirmações), remove-o
    // imediatamente antes de criar o novo — evita dois overlays sobrepostos.
    document.querySelectorAll('.modal-ov').forEach(function(old) {
        if (old.parentNode) old.parentNode.removeChild(old);
    });
    var ov  = document.createElement('div');  ov.className  = 'modal-ov';
    var bx  = document.createElement('div');  bx.className  = 'modal-bx';
    var ttl = document.createElement('div');  ttl.className = 'modal-ttl';
    // tituloHtml permite SVG inline no título; textContent é o fallback seguro
    if (opts.tituloHtml) {
        ttl.innerHTML = opts.tituloHtml;
    } else {
        ttl.textContent = opts.titulo || 'Confirma\u00e7\u00e3o';
    }
    var txt = document.createElement('div');  txt.className = 'modal-msg';
    txt.textContent = msg;
    var ftr = document.createElement('div');  ftr.className = 'modal-ftr';
    var bNo = document.createElement('button'); bNo.className = 'btn btn-s btn-sm';
    bNo.textContent = opts.cancelLabel || 'Cancelar';
    var bOk = document.createElement('button'); bOk.className = opts.okClass || 'btn btn-d btn-sm';
    bOk.textContent = opts.okLabel || 'Confirmar';
    ftr.appendChild(bNo);
    // Botões extras entre "Cancelar" e o principal: [{ label, classe, acao }].
    (opts.botoesExtras || []).forEach(function(be) {
        var b = document.createElement('button');
        b.className = be.classe || 'btn btn-s btn-sm';
        b.textContent = be.label;
        b.addEventListener('click', function() { fechar(); if (be.acao) be.acao(); }, { once: true });
        ftr.appendChild(b);
    });
    ftr.appendChild(bOk);
    bx.appendChild(ttl); bx.appendChild(txt);
    if (opts.itensScroll && opts.itensScroll.length) {
        var lista = document.createElement('div'); lista.className = 'modal-msg-lista';
        lista.textContent = opts.itensScroll.join('\\n');
        bx.appendChild(lista);
        if (opts.msgApos) {
            var depois = document.createElement('div'); depois.className = 'modal-msg';
            depois.textContent = opts.msgApos;
            bx.appendChild(depois);
        }
    }
    bx.appendChild(ftr);
    ov.appendChild(bx);
    document.body.appendChild(ov);
    requestAnimationFrame(function() { ov.classList.add('on'); });
    function fechar() {
        ov.classList.remove('on');
        setTimeout(function() { if (ov.parentNode) ov.parentNode.removeChild(ov); }, 220);
    }
    bNo.addEventListener('click', function() { fechar(); if (onCancel) onCancel(); }, { once: true });
    bOk.addEventListener('click', function() { fechar(); if (onOk) onOk(); }, { once: true });
    // NOTA (achado #2 da revisão 2026-07-11, revertido): {once:true} foi
    // cogitado aqui por consistência com bNo/bOk, mas é incorreto — cliques
    // DENTRO do modal borbulham até "ov", então o listener seria removido no
    // primeiro clique (mesmo sem fechar nada), quebrando "fechar ao clicar
    // fora" nos cliques seguintes. Sem once mesmo: não é vazamento real,
    // porque "ov" é descartado do DOM (não reciclado) a cada chamada.
    ov.addEventListener('click',  function(e) { if (e.target === ov) { fechar(); if (onCancel) onCancel(); } });
}

// ── Copiar texto com fallback ─────────────────────────────────────────────────
function _copiarTexto(txt, onOk) {
    function fallback() {
        var ta = document.createElement('textarea');
        ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        try { document.execCommand('copy'); if (onOk) onOk(); }
        catch(e) { toast('N\u00e3o foi poss\u00edvel copiar.', 2500); }
        document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function() { if (onOk) onOk(); }).catch(fallback);
    } else { fallback(); }
}

// ── Copiar uma coluna inteira do resultado atual ──────────────────────────────
// Usada pelo clique nos cabeçalhos "Código" e "Cód. Barras". Genérica de
// propósito: as duas colunas se comportam igual, e duplicar a função faria
// qualquer correção futura precisar ser lembrada nos dois lugares.
//
// PONTO CRÍTICO: lê de _vis (todos os itens que passaram no filtro), NÃO do
// DOM. Desde a renderização incremental (v5.23.0) o <tbody> contém apenas o
// lote já rolado — varrer as linhas da tabela copiaria só os primeiros 120–300
// valores e o usuário não teria como perceber que faltou o resto, já que o
// número copiado pareceria plausível. _vis é a lista completa do filtro atual,
// independente de quanto foi rolado.
//
// A ordem segue exatamente a exibida na tela (mesma ordenação aplicada em
// filtrar()), então o que é colado corresponde, linha a linha, ao que se vê.
function _valoresColunaVisiveis(campo) {
    var valores = [];
    if (!_vis || !_vis.length) return valores;
    for (var i = 0; i < _vis.length; i++) {
        var v = _vis[i][campo];
        v = String(v == null ? '' : v).trim();
        // Itens sem valor são PULADOS, não viram linha em branco: nem todo
        // produto tem código de barras cadastrado, e uma linha vazia no meio
        // da colagem quebraria importação em planilha ou no ERP.
        if (v) valores.push(v);
    }
    return valores;
}

function _copiarColunaVisivel(campo, rotuloSingular, rotuloPlural) {
    if (!_vis || !_vis.length) {
        toast('Nenhum item na busca atual para copiar.', 2500);
        return;
    }
    var valores = _valoresColunaVisiveis(campo);
    if (!valores.length) {
        toast('Nenhum ' + rotuloSingular + ' preenchido nesta busca.', 2800);
        return;
    }

    // Um valor por linha. Usa quebra simples (LF) em vez de CRLF: navegadores
    // normalizam a quebra ao colar no Windows, e o retorno de carro extra
    // sujaria colagens em campos de sistemas que o tratam como caractere
    // literal. ATENCAO ao editar este bloco: por estar dentro de um template
    // literal, escrever a sequencia de escape de nova linha aqui no COMENTARIO
    // a transformaria numa quebra de verdade, partindo o comentario ao meio e
    // jogando o resto do texto como codigo.
    _copiarTexto(valores.join('\\n'), function() {
        var plural = valores.length > 1;
        var msg = valores.length + ' ' + (plural ? rotuloPlural : rotuloSingular) +
                  ' copiado' + (plural ? 's' : '') + ' para a \u00e1rea de transfer\u00eancia.';
        // Avisa quando parte dos itens ficou de fora por não ter valor
        // cadastrado — sem isso o usuário poderia achar que copiou a lista
        // toda e só descobrir a diferença depois de colar.
        var faltando = _vis.length - valores.length;
        if (faltando > 0) {
            msg += ' (' + faltando + ' ' + (faltando === 1 ? 'item' : 'itens') +
                   ' sem ' + rotuloSingular + ' ficou' + (faltando > 1 ? 'ram' : '') + ' de fora.)';
        }
        toast(msg, 3500);
    });
}

function copiarCodigosVisiveis() {
    _copiarColunaVisivel('codigo', 'c\u00f3digo', 'c\u00f3digos');
}

function copiarCodBarrasVisiveis() {
    _copiarColunaVisivel('codbarras', 'c\u00f3digo de barras', 'c\u00f3digos de barras');
}

// ── Marcar item único como usado (sem precisar de elemento button) ────────────
function marcarUsadoCodigo(cod) {
    if (!cod) return Promise.resolve(false);
    return apiFetch('/api/marcar-usado', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo: String(cod) })
    }).then(function(r) { return !!(r && r.ok); })
      .catch(function() { return false; });
}

// ── Marcar todos os itens de um grupo como usados ─────────────────────────────
function marcarGrupoUsado(grupoItens, onDone) {
    if (!grupoItens || !grupoItens.length) { if (onDone) onDone(0); return; }
    var pendentes = grupoItens.length;
    var ok        = 0;
    grupoItens.forEach(function(it) {
        marcarUsadoCodigo(it.codigo).then(function(res) {
            if (res) ok++;
            if (--pendentes === 0) {
                if (ok > 0) carregarItens();
                if (onDone) onDone(ok);
            }
        });
    });
}

var _autoCodsParaMarcar = []; // códigos prontos para marcar após o usuário copiar o resultado

// ── Toast simples ─────────────────────────────────────────────────────────────
function fecharToast() {
    var el = document.getElementById("toast");
    if (!el) return;
    clearTimeout(_toastT);
    el.classList.remove("on");
}

function toast(msg, ms) {
    var el = document.getElementById("toast");
    if (!el) return;

    // Conteudo montado por no, nao por innerHTML: a mensagem vem de varias
    // origens (inclusive nomes de produto vindos do banco) e textContent
    // neutraliza qualquer marcacao por construcao, sem depender de escape.
    el.textContent = "";

    var span = document.createElement("span");
    span.className = "toast-msg";
    span.textContent = msg;

    var btn = document.createElement("button");
    btn.className = "toast-x";
    btn.type      = "button";
    btn.title     = "Fechar";
    btn.setAttribute("aria-label", "Fechar aviso");
    btn.innerHTML = _icons.fechar;   // SVG estatico de _icons, sem dado dinamico
    btn.onclick   = fecharToast;

    el.appendChild(span);
    el.appendChild(btn);

    el.classList.add("on");
    clearTimeout(_toastT);
    // O X nao substitui o fechamento automatico: continua sumindo sozinho no
    // tempo de sempre, e o botao apenas antecipa isso para quem nao quer
    // esperar. Passar ms = 0 desliga o auto-fechamento (fica ate o clique) -
    // util para avisos que o usuario precisa ler com calma.
    if (ms !== 0) {
        _toastT = setTimeout(function() { el.classList.remove("on"); }, ms || 2500);
    }
}

// ── Fetch helper ──────────────────────────────────────────────────────────────
// X-Requested-With injetado em TODA requisição (inclusive GET, por
// simplicidade — o servidor só exige o cabeçalho em POST /api/*, ver
// dispatcher no server). Isso faz este mesmo header sair automaticamente em
// toda chamada do app real, sem precisar lembrar de adicioná-lo em cada
// callsite — condição para a proteção anti-CSRF do servidor funcionar sem
// quebrar nenhuma chamada legítima (ver comentário no dispatcher, server-side).
function apiFetch(url, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "X-Requested-With": "XMLHttpRequest" }, opts.headers || {});
    return fetch(url, opts)
        .then(function(r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
        })
        .catch(function(e) {
            console.error("apiFetch erro:", url, e);
            return null;
        });
}

// ── Carregar itens do servidor ─────────────────────────────────────────────
function carregarItens() {
    var seq = ++_carregarSeq;
    _ldg = true;
    renderTabela();
    apiFetch("/api/itens").then(function(dados) {
        if (seq !== _carregarSeq) return; // resposta obsoleta: uma chamada mais nova já assumiu
        _ldg = false;
        if (!dados) {
            _erroCli = "Sem resposta do servidor local.";
            renderTabela();
            return;
        }
        // Banco ainda carregando → poll
        if (dados.carregando) {
            atualizarBadge(dados);
            _ldg = true;
            renderTabela();
            clearTimeout(_pollT);
            _pollT = setTimeout(carregarItens, POLL_INTERVALO_MS);
            return;
        }
        _erroCli = dados.erro || null;

        // _aplicarDadosItensFrescos() é compartilhado com o fluxo de
        // sincronização forçada do Modo Automático (ver iniciarModoAuto) —
        // mesma lógica de mapeamento, uma única fonte de verdade.
        _aplicarDadosItensFrescos(dados);

        // Estoque real (sem o corte de maxItens/estoqueMinimo) dos códigos da
        // lista personalizada — roda ANTES do fingerprint/early-return abaixo
        // porque o estoque de um código específico pode mudar (ex.: de 3 pra
        // 2 unidades) sem alterar dados.total nem usadosCount, o que faria o
        // fingerprint bater igual e pular esse processamento indevidamente.
        _verificarAlertasListaPersonalizada();

        // Fingerprint: se total, usados e limite não mudaram, dados não mudaram — evita re-render
        var usadosCount = 0;
        if (Array.isArray(dados.itens)) {
            for (var _fi = 0; _fi < dados.itens.length; _fi++) {
                if (dados.itens[_fi].usado) usadosCount++;
            }
        }
        // ultimaAtualiz entra no fingerprint: após "Atualizar", o estoque de um
        // item pode mudar sem alterar total/usados — sem ela a tabela seguia
        // exibindo os números antigos.
        var fp = (dados.ultimaAtualiz || '') + '|' + (dados.total || 0) + '|' + usadosCount + '|' + _limiteItens;
        if (fp === _dadosFingerprint && _itens.length > 0) {
            return; // dados idênticos — nada a re-renderizar (a checagem da lista
                     // personalizada acima já rodou com os dados mais recentes)
        }
        _dadosFingerprint = fp;

        atualizarBadge(dados);
        filtrar();

        // ── Toast de aviso sobre estoque mínimo (só quando os dados mudam) ──────
        var _estMinResp = dados.estoqueMinimo != null ? dados.estoqueMinimo : _S.estoqueMinimo;
        var _nAbaixoResp = dados.itensAbaixoMin || 0;
        var _totalResp   = dados.total || 0;
        if (_estMinResp > 0) {
            if (_totalResp < _S.maxItens) {
                // Não conseguiu completar a lista mesmo com itens abaixo do mínimo
                var _msgIncompleta = 'Itens insuficientes no banco: apenas ' + _totalResp + ' ' +
                    (_totalResp === 1 ? 'item encontrado' : 'itens encontrados') +
                    ' (estoque mínimo: ' + _estMinResp + ')';
                if (_nAbaixoResp > 0) {
                    _msgIncompleta += ' — incluindo ' + _nAbaixoResp +
                        ' abaixo do mínimo para completar a lista';
                }
                _msgIncompleta += '. Para exibir mais itens, reduza o estoque mínimo nas Configurações.';
                toast(_msgIncompleta, 8000);
            } else if (_nAbaixoResp > 0) {
                // Completou a lista ampliando com itens abaixo do mínimo
                toast(_nAbaixoResp + ' ' + (_nAbaixoResp === 1 ? 'item' : 'itens') +
                    ' com estoque abaixo de ' + _estMinResp + ' unid. ' + (_nAbaixoResp === 1 ? 'foi inclu\u00eddo' : 'foram inclu\u00eddos') +
                    ' para completar a lista de ' + _S.maxItens + ' itens.', 6000);
            }
        }
    });
}

// ── Busca estendida (Modo Automático) ──────────────────────────────────────
// Pede ao servidor a próxima "sessão" de itens do catálogo completo (itens que
// não couberam no carregamento normal, limitado por maxItens) e funde os
// resultados em _itens — sem duplicar código já presente e sem afetar o
// _limiteItens normal da tabela principal (os itens extras só importam pro
// processamento do Modo Automático em andamento).
// achado #F da revisão 2026-08-06: o offset é informado explicitamente por
// ESTE cliente (quantos itens ele já tem em _itens) — o servidor não guarda
// mais nenhum cursor global compartilhado entre abas/PCs. Isso elimina a
// condição de corrida em que duas pessoas usando "Modo Automático" ao mesmo
// tempo avançavam o cursor uma da outra e recebiam lotes diferentes do que
// esperavam, sem nenhum aviso.
function _buscarMaisItensBanco(callback) {
    apiFetch('/api/buscar-mais-itens?offset=' + encodeURIComponent(_itens.length)).then(function(dados) {
        if (!dados || !dados.ok) { callback(false, 0, false); return; }
        var novos = Array.isArray(dados.itens) ? dados.itens : [];
        if (novos.length) {
            var _codsJaPresentes = {};
            for (var i = 0; i < _itens.length; i++) { _codsJaPresentes[_itens[i].codigo] = true; }
            novos.forEach(function(it) {
                if (_codsJaPresentes[it.codigo]) return; // já carregado — não duplica
                it._descUp = it.descricao ? it.descricao.toUpperCase()         : '';
                it._codUp  = it.codigo    ? String(it.codigo).toUpperCase()    : '';
                it._barUp  = it.codbarras ? String(it.codbarras).toUpperCase() : '';
                _itens.push(it);
            });
        }
        callback(true, novos.length, !!dados.temMais);
    }).catch(function() { callback(false, 0, false); });
}

// ── Busca exaustiva no restante do banco (filtro manual: item único e Agrupar) ─
// Substitui o antigo fluxo "ampliar para +R$40, +R$80...": em vez de pedir
// confirmação a cada +40, busca automaticamente — sessão por sessão, nunca
// repetindo — todo o restante do catálogo no banco de dados, até achar algo
// ou esgotar o catálogo por completo. Só avisa o usuário se, depois de
// esgotar TODO o banco, ainda não encontrou nada.
//
// tipo: 'item' (busca por valor único, faixa +R$40) ou 'grupo' (Modo Agrupar)
//
// Debounce de 700ms: evita disparar a busca a cada tecla digitada no campo de
// preço. A geração por tipo (_buscaRestanteGen) garante que, se o usuário
// mudar o valor ou desativar o modo antes do debounce (ou durante uma busca
// já em andamento), o resultado tardio da busca antiga é ignorado.
function _buscarRestanteSeNecessario(tipo, contexto) {
    clearTimeout(_buscaRestanteTimer[tipo]);
    var minhaGen = ++_buscaRestanteGen[tipo];
    _buscaRestanteTimer[tipo] = setTimeout(function() {
        if (minhaGen !== _buscaRestanteGen[tipo]) return; // substituída por uma busca mais nova

        if (tipo === 'multi') {
            // Revalida: a textarea ainda tem o mesmo conteúdo de quando a busca foi pedida?
            if (!buscaMultiAtiva() || !_elBuscaMulti || _elBuscaMulti.value !== contexto) return;
        } else {
            var prcAtual = _elPrc ? parseFloat(_elPrc.value) : NaN;
            // Revalida: o valor buscado e o modo ainda são os mesmos de quando a busca foi pedida?
            if (isNaN(prcAtual) || prcAtual <= 0 || Math.abs(prcAtual - contexto) > FLOAT_EPS) return;
            if (tipo === 'item'  && (!combinarAtivo()  || _vis.length > 0))  return;
            if (tipo === 'grupo' && !gruparAtivo()) return;
        }

        toast('Buscando no restante do banco de dados...', 60000);
        _buscarRestantePasso(tipo, contexto, minhaGen);
    }, 700);
}

function _esconderToastBuscando() {
    var el = document.getElementById('toast');
    if (el) el.classList.remove('on');
}

function _buscarRestantePasso(tipo, contexto, minhaGen) {
    // Revalida a cada passo (não só no disparo inicial): se o usuário desligou
    // o modo relevante (+R$40, Agrupar ou busca personalizada) enquanto a
    // busca corria, para aqui — não há mais critério válido para continuar.
    var modoDesligado = tipo === 'multi'
        ? !buscaMultiAtiva()
        : ((tipo === 'item' && !combinarAtivo()) || (tipo === 'grupo' && !gruparAtivo()));
    if (modoDesligado) {
        _esconderToastBuscando();
        return;
    }
    _buscarMaisItensBanco(function(ok, qtd, temMais) {
        if (minhaGen !== _buscaRestanteGen[tipo]) {
            _esconderToastBuscando(); // busca obsoleta (filtros limpos, etc.) — ignora resultado
            return;
        }
        if (!ok || qtd === 0) { _finalizarBuscaRestante(tipo, contexto, false); return; }
        var aoTentar = function(achou) {
            if (minhaGen !== _buscaRestanteGen[tipo]) { _esconderToastBuscando(); return; }
            if (achou) { _finalizarBuscaRestante(tipo, contexto, true); return; }
            if (!temMais) { _finalizarBuscaRestante(tipo, contexto, false); return; }
            _buscarRestantePasso(tipo, contexto, minhaGen); // ainda há mais no banco — continua
        };
        if (tipo === 'item') {
            filtrar();
            aoTentar(_vis.length > 0);
        } else if (tipo === 'grupo') {
            encontrarGruposAsync(_itens, contexto, function(grupos) {
                renderGrupos(grupos, contexto);
                aoTentar(!!(grupos && grupos.length > 0));
            }, _gruposGenObj, null, {
                estoqueMinimo:      _S.estoqueMinimo || 0,
                proibidosEmbutidos: _S.proibidosEmbutidos,
                proibidosExtra:     _S.proibidosExtra
            });
        } else {
            // multi: só "achou" quando TODOS os termos tiverem pelo menos 1 item —
            // um lote de códigos não está completo enquanto faltar algum.
            filtrar();
            aoTentar(_termosSemMatch(_termosBuscaMulti(), _itens).length === 0);
        }
    });
}

function _finalizarBuscaRestante(tipo, contexto, achou) {
    if (achou) { _esconderToastBuscando(); return; } // achou — UI já atualizada, só limpa o toast

    if (tipo === 'multi') {
        var faltantes = _termosSemMatch(_termosBuscaMulti(), _itens);
        if (!faltantes.length) { _esconderToastBuscando(); return; } // todos cobertos nesse meio-tempo
        var lista = faltantes.slice(0, 8).join(', ') +
            (faltantes.length > 8 ? ' e mais ' + (faltantes.length - 8) : '');
        toast(
            'Procurado em todo o banco de dados (' + _qtd(_itens.length, 'item', 'itens') + ') \u2014 ' +
            faltantes.length + ' termo' + (faltantes.length === 1 ? '' : 's') +
            ' n\u00e3o encontrado' + (faltantes.length === 1 ? '' : 's') + ': ' + lista,
            9000
        );
        return;
    }

    var valorFmt = contexto.toFixed(2).replace('.', ',');
    toast(
        'Procurado em todo o banco de dados (' + _qtd(_itens.length, 'item', 'itens') + ') \u2014 ' +
        (tipo === 'item'
            ? 'nenhum item encontrado na faixa de R$' + valorFmt + '.'
            : 'nenhuma combina\u00e7\u00e3o encontrada para R$' + valorFmt + '.'),
        7000
    );
}


// ── Badge de status ───────────────────────────────────────────────────────────
function atualizarBadge(dados) {
    var el = document.getElementById("badge");
    if (!el) return;
    if (dados.carregando) {
        el.innerHTML = '<span class="badge b-ld">' + _icons.spin + 'Carregando...</span>';
    } else if (dados.erro && !_itens.length) {
        el.innerHTML = '<span class="badge b-er">' + _icons.warn + 'Erro de conex\u00e3o</span>';
    } else {
        var n = dados.total || _itens.length;
        el.innerHTML = '<span class="badge b-ok">' + _icons.ok + n + ' ' + (n === 1 ? 'item' : 'itens') + '</span>';
    }
}

// ── Lógica de faixa de preço ──────────────────────────────────────────────────
// calcFaixa: filtra a tabela pelo preço exato (tolerância de 1 centavo), em
// todos os modos. Agrupar e Combinar mostram as combinações nos painéis
// próprios; a tabela continua só com os itens que custam exatamente o valor.
function calcFaixa(valor) {
    return { min: valor - FLOAT_EPS, max: valor + FLOAT_EPS };
}

function gruparAtivo()   { return !!(_elGrupar && _elGrupar.checked); }
function combinarAtivo() { return !!(_elAcima  && _elAcima.checked);  }

// ── Busca personalizada (múltiplos termos: códigos, produtos, códigos de barras) ─
// Alterna entre o campo de busca simples (1 termo) e a textarea de múltiplos
// termos (1 por linha, ou separados por vírgula). Os dois nunca ficam ativos
// ao mesmo tempo — só um existe visível por vez, e filtrar() lê qual está ativo.
function buscaMultiAtiva() {
    return !!(_elBuscaMulti && _elBuscaMulti.style.display !== 'none');
}
function toggleBuscaMulti() {
    var btn = document.getElementById('btnBuscaMulti');
    if (!_elBusca || !_elBuscaMulti || !btn) return;
    var vaiAtivar = !buscaMultiAtiva();
    if (vaiAtivar) {
        // Migra o termo único já digitado (se houver) pra primeira linha da textarea
        if (_elBusca.value.trim() && !_elBuscaMulti.value.trim()) {
            _elBuscaMulti.value = _elBusca.value.trim();
        }
        _elBusca.style.display      = 'none';
        _elBuscaMulti.style.display = '';
        btn.title = 'Voltar para busca simples';
        btn.setAttribute('aria-label', 'Busca simples');
        btn.classList.add('lnk-toggle-ativo');
        _elBuscaMulti.focus();
    } else {
        _elBuscaMulti.style.display = 'none';
        _elBusca.style.display      = '';
        btn.title = 'Mudar para busca personalizada (v\u00e1rios c\u00f3digos, produtos e/ou c\u00f3digos de barras de uma vez, um por linha)';
        btn.setAttribute('aria-label', 'Busca personalizada');
        btn.classList.remove('lnk-toggle-ativo');
        _elBusca.focus();
    }
    // Cancela qualquer busca exaustiva pendente do modo que está saindo de cena
    clearTimeout(_buscaRestanteTimer.multi);
    _buscaRestanteGen.multi++;
    filtrar();
}

// Extrai os termos da textarea: um por linha OU separados por vírgula,
// misturados livremente. Vazias são ignoradas; tudo em caixa alta (mesma
// convenção de _descUp/_codUp/_barUp, usados na comparação).
function _termosBuscaMulti() {
    var raw = _elBuscaMulti ? _elBuscaMulti.value : '';
    return raw.split(/[\\n,]+/)
        .map(function(t) { return t.trim().toUpperCase(); })
        .filter(function(t) { return t.length > 0; });
}




function onPrecoInput() {
    filtrar();
}

// Define texto do hint em rng/hint. O prc-hint pode truncar visualmente com
// reticências (CSS: overflow:hidden + text-overflow:ellipsis) quando o
// container não tem espaço — o atributo title garante que o texto COMPLETO
// sempre apareça no tooltip ao passar o mouse, mesmo truncado na tela.
// prc-range (valor em R$) NUNCA trunca (flex-shrink:0 no CSS) — não precisa
// de title porque já está sempre 100% visível.
function atualizarPrcBox(val) {
    var box  = document.getElementById('prcBox');
    var rng  = document.getElementById('prcRange');
    var hint = document.getElementById('prcHint');
    if (!box) return;
    var wrapBox = document.getElementById('prcBoxWrap');
    var mostrar = !!val && val > 0;
    box.classList.toggle('vis', mostrar);
    if (wrapBox) wrapBox.classList.toggle('vis', mostrar);
    if (!mostrar) return;
    var hintTexto;
    if (combinarAtivo()) {
        if (rng) rng.textContent = 'Combinar: R$ ' + val.toFixed(2).replace('.', ',');
        hintTexto = '(at\u00e9 +R$' + FAIXA_COMBINAR.toFixed(0) + ' de toler\u00e2ncia)';
    } else {
        if (rng) rng.textContent = 'R$ ' + val.toFixed(2).replace('.', ',');
        hintTexto = gruparAtivo() ? '(combina\u00e7\u00f5es de qualquer tamanho, at\u00e9 +R$' + FAIXA_COMBINAR.toFixed(0) + ')' : '(valor exato)';
    }
    if (hint) { hint.textContent = hintTexto; hint.title = hintTexto; }
}

// Mostra o botão "Limpar filtros" só quando há algo que limparFiltros()
// realmente vai resetar: busca preenchida, preço preenchido, ou busca
// personalizada (múltiplos termos) preenchida.
function _atualizarBtnLimparFiltros(busca, temPrc, temMulti) {
    var btn = document.getElementById('btnLimparFiltros');
    if (!btn) return;
    var temFiltro = !!busca || !!temPrc || !!temMulti;
    btn.classList.toggle('vis', temFiltro);
    var wrapBtn = document.getElementById('btnLimparFiltrosWrap');
    if (wrapBtn) wrapBtn.classList.toggle('vis', temFiltro);
}

// ── Filtrar ───────────────────────────────────────────────────────────────────
function filtrar() {
    var multiAtiva  = buscaMultiAtiva();
    var termosMulti = multiAtiva ? _termosBuscaMulti() : [];
    // Em modo multi, ignora o campo de busca simples mesmo que ainda tenha
    // texto antigo (ele só está escondido, não foi limpo) — evita que um
    // valor obsoleto do campo de 1 termo influencie o resultado.
    var busca = (!multiAtiva && _elBusca) ? _elBusca.value.trim() : "";
    var prcN  = _elPrc   ? parseFloat(_elPrc.value) : NaN;
    var temPrc = !isNaN(prcN) && prcN > 0;
    var fx = temPrc ? calcFaixa(prcN) : null;

    atualizarPrcBox(temPrc ? prcN : 0);
    _atualizarBtnLimparFiltros(busca, temPrc, termosMulti.length > 0);

    // ── Filtro de estoque combinado com texto ─────────────────────────────────
    // Sintaxe aceita (busca simples):
    //     >10              -> qualquer item com estoque >= 10
    //     <10              -> qualquer item com estoque <= 10
    //     produto>10       -> itens cuja descrição/código/barras contenha
    //                         "produto" E tenham estoque >= 10
    //     produto<10       -> o mesmo, com estoque <= 10
    //     produto > 10     -> espaços ao redor do operador são tolerados
    //
    // Antes as duas expressões eram ANCORADAS sozinhas (/^>(\\d+)$/), ou seja,
    // o filtro numérico só funcionava se fosse a ÚNICA coisa digitada:
    // "produto>10" não casava com nada e caía na busca textual literal por
    // "produto>10", que naturalmente não existe em nenhum produto — o
    // resultado era sempre vazio, sem explicação visível. Agora um único
    // regex captura, em qualquer combinação: texto antes (opcional, grupo 1),
    // operador (grupo 2) e o número (grupo 3).
    //
    // O texto é capturado de forma NÃO-GULOSA e o número fica ancorado no fim,
    // então uma descrição que por acaso contenha o próprio operador continua
    // sendo tratada corretamente: a divisão acontece no último "<" ou ">"
    // seguido apenas de número até o fim da string.
    //
    // (só faz sentido na busca simples — em modo multi cada linha é um termo
    // literal de código/produto/barras, não uma expressão de comparação)
    var estoqueMin = null;
    var estoqueMax = null;
    var buscaTexto = busca;
    var mEst = busca.match(/^(.*?)\\s*([<>])\\s*(\\d+(?:[.,]\\d*)?)\\s*$/);
    if (mEst) {
        var valorEstoque = parseFloat(mEst[3].replace(',', '.'));
        // Number.isFinite protege contra entradas degeneradas que o regex
        // aceita mas parseFloat não resolve (ex.: "5," -> NaN). Sem essa
        // checagem, um NaN aqui faria TODA comparação de estoque retornar
        // false e a tabela apareceria vazia sem motivo aparente.
        if (Number.isFinite(valorEstoque)) {
            if (mEst[2] === '>') estoqueMin = valorEstoque;
            else                 estoqueMax = valorEstoque;
            buscaTexto = mEst[1];   // texto antes do operador (pode ser vazio)
        }
    }
    var buscaUpper = buscaTexto.toUpperCase();

    // Coleta quais termos bateram em pelo menos 1 item DURANTE o filtro
    // principal (não num segundo passe sobre _itens) — evita duplicar o custo
    // O(itens × termos) que existiria se filtrássemos e depois chamássemos
    // _termosSemMatch separadamente.
    var termosEncontrados = multiAtiva ? new Set() : null;

    // Conta usados em uma única passagem (evita filter() adicional em renderTabela)
    var _tmpUsados = 0;
    _vis = _itens.filter(function(it) {
        // Filtro de estoque por faixa
        if (estoqueMin !== null && Number(it.estoque) < estoqueMin) return false;
        if (estoqueMax !== null && Number(it.estoque) > estoqueMax) return false;

        // Filtro de texto: busca personalizada (união de termos) OU busca simples
        if (multiAtiva) {
            if (termosMulti.length) {
                var bateu = false;
                for (var ti = 0; ti < termosMulti.length; ti++) {
                    var t = termosMulti[ti];
                    if (it._descUp.indexOf(t) !== -1 || it._codUp.indexOf(t) !== -1 || it._barUp.indexOf(t) !== -1) {
                        termosEncontrados.add(t);
                        bateu = true;
                    }
                }
                if (!bateu) return false;
            }
        } else if (buscaUpper) {
            var matchDesc = it._descUp.indexOf(buscaUpper) !== -1;
            var matchCod  = it._codUp.indexOf(buscaUpper)  !== -1;
            var matchBar  = it._barUp.indexOf(buscaUpper)  !== -1;
            if (!matchDesc && !matchCod && !matchBar) return false;
        }

        var p = Number(it.preco || 0);
        if (p === PRECO_SENTINEL_ZERADO) return false;
        // Com valor informado, a tabela mostra só os itens com o preço EXATO,
        // em todos os modos (normal, Agrupar e Combinar). As combinações que
        // somam o valor aparecem nos painéis próprios, acima da tabela.
        if (temPrc) {
            if (p <= 0) return false;
            if (p < fx.min || p > fx.max) return false;
        }
        if (it.usado) _tmpUsados++;
        return true;
    });
    _nUsadosVis = _tmpUsados; // salva para renderTabela sem re-iterar _vis
    _ultimoTermosEncontrados = termosEncontrados; // reuso por quem decide estender a busca (evita re-varredura)

    // ── Ordenação ─────────────────────────────────────────────────────────────
    // Ordenação padrão por coluna (usados por último).
    _vis.sort(function(a, b) {
        if (a.usado !== b.usado) return (a.usado ? 1 : 0) - (b.usado ? 1 : 0);
        var va = _chaveOrdenacao(a);
        var vb = _chaveOrdenacao(b);
        // Comparação por tipo: data vem como string ISO (comparável
        // lexicograficamente), estoque/preço vêm como número. Subtrair strings
        // daria NaN e deixaria a ordem indefinida — por isso o ramo explícito.
        var cmp = (typeof va === 'string')
            ? (va < vb ? -1 : (va > vb ? 1 : 0))
            : (va - vb);
        return _sortDir === 'desc' ? -cmp : cmp;
    });

    // Agenda renderTabela via requestAnimationFrame — nunca bloqueia o frame atual
    if (_renderRAF) cancelAnimationFrame(_renderRAF);
    _renderRAF = requestAnimationFrame(function() {
        _renderRAF = null;
        renderTabela();

        // ── Busca personalizada: algum termo ainda sem nenhum item correspondente? ──
        if (multiAtiva && termosMulti.length && _diffTermosFaltantes(termosMulti, _ultimoTermosEncontrados).length > 0) {
            _buscarRestanteSeNecessario('multi', _elBuscaMulti.value);
        }
        // ── Toast informativo: busca de texto sem resultado com agrupar ativo ──
        else if (buscaUpper && _vis.length === 0 && gruparAtivo()) {
            toast('Nenhum item encontrado para "' + buscaTexto + '" no modo Agrupar.', 3500);
        }
    });

    // ── Agrupar (itens distintos, pares e triplas) ─────────────────────────────
    // Respeita sempre: estoque mínimo configurado, tolerância +R$40 e itens
    // proibidos. Algoritmo restaurado da versão comprovadamente estável —
    // ver estoque-engine.js v1.3.0 para detalhes.
    clearTimeout(_gruposTimer);
    var gWrap = document.getElementById("gruposWrap");
    if (gruparAtivo() && temPrc) {
        _gruposTimer = setTimeout(function() {
            encontrarGruposAsync(_itens, prcN, function(grupos) {
                renderGrupos(grupos, prcN);
                if ((!grupos || grupos.length === 0) && gruparAtivo()) {
                    _buscarRestanteSeNecessario('grupo', prcN);
                }
            }, _gruposGenObj, null, {
                estoqueMinimo:      _S.estoqueMinimo || 0,
                proibidosEmbutidos: _S.proibidosEmbutidos,
                proibidosExtra:     _S.proibidosExtra
            });
        }, 0);
    } else if (gWrap) {
        gWrap.style.display = "none";
    }

    // ── Combinar (qtd×item com repetição, marcação via botão + confirmação) ───
    clearTimeout(_combinarTimer);
    var cWrap = document.getElementById("combinarWrap");
    if (combinarAtivo() && temPrc) {
        if (cWrap) cWrap.style.display = 'block';
        _combinarTimer = setTimeout(function() {
            var statusEl = document.getElementById('combinarStatus');
            encontrarCombinacoesComRepeticaoAsync(_itens, prcN, function(combos) {
                renderCombinar(combos, prcN);
            }, {
                estoqueMinimo:      _S.estoqueMinimo || 0,
                proibidosEmbutidos: _S.proibidosEmbutidos,
                proibidosExtra:     _S.proibidosExtra,
                gen: _combinarGenObj,
                onStatus: function(msg) { if (statusEl) statusEl.textContent = msg; }
            });
        }, 0);
    } else if (cWrap) {
        cWrap.style.display = "none";
        _combinarGenObj.valor++; // cancela qualquer cálculo em andamento ao desligar
    }
}

// ── Marcar item como usado (via data-attribute para evitar escaping de onclick) ─
// ── Verificação de estoque mínimo antes de "Usar" ────────────────────────────
// Verifica se algum dos itens está abaixo do estoqueMinimo configurado.
// • Se não houver problema → chama onOk() imediatamente.
// • Se houver → exibe modal de aviso (⚠) com lista dos itens e estoque de cada um.
//   Continuar: chama onOk()  |  Cancelar: restaura btnEl ao estado original.
// Parâmetros:
//   itens   : array de objetos item (precisa de .estoque, .descricao, .codigo)
//   onOk    : callback a chamar quando o usuário confirmar ou não houver problema
//   btnEl   : (opcional) botão que disparou a ação — desativado enquanto modal está aberto
function _usarComVerificacao(itens, onOk, btnEl) {
    var min = _S.estoqueMinimo != null ? Number(_S.estoqueMinimo) : 0;
    if (!min || min <= 0 || !itens || !itens.length) { onOk(); return; }

    // Regra única do mínimo: avisa quando o estoque FICARIA abaixo do mínimo
    // depois do uso (conta as repetições do mesmo código, ex.: 3x no Combinar).
    var qtdPorCod = {}, abaixo = [];
    for (var _vi = 0; _vi < itens.length; _vi++) {
        var _c = String(itens[_vi].codigo);
        if (!qtdPorCod[_c]) { qtdPorCod[_c] = 0; abaixo.push(itens[_vi]); }
        qtdPorCod[_c]++;
    }
    abaixo = abaixo.filter(function(it) {
        return Number(it.estoque || 0) - qtdPorCod[String(it.codigo)] < min;
    });
    if (!abaixo.length) { onOk(); return; }

    // Monta mensagem listando cada item e com quanto ficaria
    var linhas = abaixo.map(function(it) {
        var est = Number(it.estoque || 0);
        return '\u2022 ' + (it.descricao || it.codigo) +
               ' \u2014 ' + est + ' unid. em estoque, ficaria com ' + (est - qtdPorCod[String(it.codigo)]);
    });
    var msg = (abaixo.length === 1
            ? 'Usar este item deixa o estoque abaixo do m\u00ednimo:'
            : 'Usar estes itens deixa o estoque abaixo do m\u00ednimo:')
        + '\\n' + linhas.join('\\n')
        + '\\n\\nM\\u00ednimo configurado: ' + min + ' unid.'
        + '\\n\\nDeseja continuar mesmo assim?';

    // Desativa o botão imediatamente (evita clique duplo durante o modal)
    var origText = btnEl ? btnEl.textContent : '';
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = '...'; }

    _modalConfirm(msg,
        function() { onOk(); },
        function() {
            // Cancelar: restaura o botão ao estado original
            if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
        },
        {
            tituloHtml: _icons.warn + ' Estoque abaixo do m\u00ednimo',
            okLabel: 'Continuar',
            okClass: 'btn btn-w btn-sm'
        }
    );
}

// Executa a marcação de um único item como usado (chamado após passar pela verificação)
function _executarMarcarUsado(el, cod) {
    el.disabled    = true;
    el.textContent = '...';
    _copiarTexto(cod, function() {
        toast('\u2713 C\u00f3digo ' + cod + ' copiado!', 1800);
    });
    apiFetch("/api/marcar-usado", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ codigo: cod })
    }).then(function(r) {
        if (!r || !r.ok) {
            el.disabled    = false;
            el.textContent = "Usar";
            toast("Falha ao registrar.", 2000);
            return;
        }
        toast("\u2713 " + cod + " \u2014 movido para a fila de usados.", 2400);
        for (var _i = 0; _i < _itens.length; _i++) {
            if (_itens[_i].codigo === cod) { _itens[_i].usado = true; break; }
        }
        _itens.sort(function(a, b) { return (a.usado ? 1 : 0) - (b.usado ? 1 : 0); });
        _dadosFingerprint = '';
        filtrar();
    });
}

function marcarUsadoBtn(el) {
    var cod = el ? el.getAttribute("data-cod") : null;
    if (!cod) return;
    // Localiza o item para checar o estoque antes de prosseguir
    var item = null;
    for (var _fi = 0; _fi < _itens.length; _fi++) {
        if (_itens[_fi].codigo === cod) { item = _itens[_fi]; break; }
    }
    _usarComVerificacao(item ? [item] : [], function() {
        _executarMarcarUsado(el, cod);
    }, el);
}

// ── Resetar usados ────────────────────────────────────────────────────────────
function resetarUsados() {
    _modalConfirm(
        'Limpar todos os itens marcados como usados?\\nTodos voltam para o in\u00edcio da fila.',
        function() {
            apiFetch('/api/resetar-usados', { method: 'POST' }).then(function(r) {
                if (!r || !r.ok) { toast('Falha ao limpar a fila de itens usados.', 2500); return; }
                toast('A fila de itens usados foi limpa.', 2200);
                carregarItens();
            });
        }
    );
}

// ── Atualizar banco ───────────────────────────────────────────────────────────
function atualizarBanco() {
    var btn = document.getElementById("btnAtual");
    if (btn) btn.disabled = true;
    toast("Recarregando dados do banco...", 3500);
    apiFetch("/api/atualizar", { method: "POST" }).then(function(r) {
        if (!r || !r.ok) {
            toast((r && r.erro) ? r.erro : "Falha ao solicitar atualiza\u00e7\u00e3o.", 2500);
            if (btn) btn.disabled = false;
            return;
        }
        clearTimeout(_pollT);
        _pollT = setTimeout(function() {
            _itens = [];
            _vis   = [];
            carregarItens();
            if (btn) btn.disabled = false;
        }, 1500);
    });
}

// ── Limpar filtros ────────────────────────────────────────────────────────────
function limparFiltros() {
    var b  = document.getElementById("txtBusca");
    var bm = document.getElementById("txtBuscaMulti");
    var p  = document.getElementById("numPrc");
    var x  = document.getElementById("prcBox");
    if (b)  b.value  = "";
    if (bm) bm.value = "";
    if (p) p.value = "";
    if (x) x.classList.remove("vis");
    var xw = document.getElementById("prcBoxWrap");
    if (xw) xw.classList.remove("vis");
    // Cancela qualquer busca exaustiva pendente/em andamento (item, grupo ou multi)
    clearTimeout(_buscaRestanteTimer.item);
    clearTimeout(_buscaRestanteTimer.grupo);
    clearTimeout(_buscaRestanteTimer.multi);
    _buscaRestanteGen.item++;
    _buscaRestanteGen.grupo++;
    _buscaRestanteGen.multi++;
    filtrar();
}

// ── Toggle de ordenação por coluna ────────────────────────────────────────────
// Chamado pelo onclick dos TH de Estoque e Preço.
// • Mesma coluna → inverte direção (asc ↔ desc)
// • Outra coluna → muda coluna, direção padrão: estoque=desc, preço=asc
// ── Chave de ordenação de um item ─────────────────────────────────────────────
// Fonte única da verdade sobre COMO cada coluna ordena. Retorna número para
// colunas numéricas e string ISO para data — quem compara decide o operador
// (ver o sort em filtrar()).
//
// Itens nunca vendidos (ultimaVenda null/vazio) viram string vazia, que é
// menor que qualquer data ISO. Efeito prático, e é intencional:
//   - "mais recente primeiro" (desc) -> nunca vendidos aparecem por último;
//   - "mais antigo primeiro"  (asc)  -> nunca vendidos aparecem primeiro.
// Faz sentido nos dois casos: um item sem venda nenhuma é o extremo do
// "parado há mais tempo", que é justamente o que se procura ao ordenar por
// data crescente.
function _chaveOrdenacao(item) {
    if (_sortKey === 'preco')       return Number(item.preco || 0);
    if (_sortKey === 'ultimaVenda') return String(item.ultimaVenda || ''); // ISO YYYY-MM-DD: ordem lexicográfica == cronológica
    return Number(item.estoque || 0);
}

function toggleSort(key) {
    if (!key) return;
    if (_sortKey === key) {
        _sortDir = (_sortDir === 'desc') ? 'asc' : 'desc';
    } else {
        _sortKey = key;
        // Direção inicial por coluna, escolhida pelo que é útil ver primeiro:
        // preço -> ascendente (mais barato primeiro); estoque e última venda
        // -> descendente (maior estoque / venda mais recente primeiro).
        _sortDir = (key === 'preco') ? 'asc' : 'desc';
    }
    try {
        localStorage.setItem('est-sort-key', _sortKey);
        localStorage.setItem('est-sort-dir', _sortDir);
    } catch(_) {}
    // Atualiza label no header
    _atualizarHdrSortLabel();
    // Força re-render (fingerprint zerado para não pular a renderização)
    _dadosFingerprint = '';
    filtrar();
}

// Atualiza o texto "Ordenando por X ▼/▲" no hdr-sub
function _atualizarHdrSortLabel() {
    var el = document.getElementById('hdrSortLabel');
    if (!el) return;
    var nome = (_sortKey === 'preco')       ? 'Pre\u00e7o'
             : (_sortKey === 'ultimaVenda') ? '\u00dalt. Venda'
             : 'Estoque';
    var ico  = (_sortDir === 'desc') ? ' \u25bc' : ' \u25b2';
    el.textContent = nome + ico;
}

// ── Debounce para o campo de busca (evita filtrar() a cada tecla) ─────────────
// Debounce adaptativo: máquina fraca espera um pouco mais entre teclas, para
// não gastar CPU filtrando resultados intermediários que o usuário nem chegou a
// ver. Em máquina normal continua nos 160 ms de antes.
function filtrarDebounced() {
    clearTimeout(_filtrarTimer);
    _filtrarTimer = setTimeout(filtrar, _perfil.debounceMs);
}

// Gera e injeta 5 opções distribuídas em [max/5 … max] no select "selLimite".
// Algoritmo:
//   step = max / 5  →  arredonda para múltiplo de potência de 10 (mín. 10)
//   opções 1-4 = step×1 … step×4 (arredondadas, sem duplicatas e < max)
//   opção 5    = max (sempre exato)
// Seleciona automaticamente a maior opção ≤ _limiteItens atual.
function _atualizarSelLimite(max) {
    var sel = document.getElementById('selLimite');
    if (!sel || !max || max < 1) return;

    var rawStep = max / 5;
    // Magnitude de arredondamento: potência de 10 um nível abaixo do step (mín. 10)
    var logStep = Math.floor(Math.log10(Math.max(rawStep, 1)) - 0.5);
    var mag     = Math.pow(10, logStep < 1 ? 1 : logStep); // mínimo 10

    var opts = [];
    for (var i = 1; i <= 4; i++) {
        var v = Math.round(Math.round(rawStep * i) / mag) * mag;
        v = Math.min(Math.max(v, 1), max - 1); // garante sempre < max (evita duplicata com último)
        if (!opts.length || opts[opts.length - 1] !== v) opts.push(v);
    }
    opts.push(max); // quinta opção: máximo exato sempre presente

    // Reconstrói as <option>
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    var curLimite   = (typeof _limiteItens !== 'undefined' && _limiteItens > 0) ? _limiteItens : max;
    var selecionado = opts[opts.length - 1]; // fallback: última (maior)
    for (var j = 0; j < opts.length; j++) {
        var opt         = document.createElement('option');
        opt.value       = String(opts[j]);
        opt.textContent = String(opts[j]);
        sel.appendChild(opt);
        // Seleciona a maior opção que não supere o limite atual
        if (opts[j] <= curLimite) selecionado = opts[j];
    }
    sel.value    = String(selecionado);
    _limiteItens = selecionado;
}

function aplicarLimite() {
    var sel = document.getElementById('selLimite');
    var val = sel ? parseInt(sel.value, 10) : _S.maxItens;
    if (!val || val < 1) val = _S.maxItens;
    if (val > _S.maxItens) val = _S.maxItens;
    _limiteItens      = val;
    _dadosFingerprint = ''; // força re-render com novo limite
    carregarItens();
}

// ── Formatadores ──────────────────────────────────────────────────────────────
// ── Texto plano sem HTML para uso em textContent ──────────────────────────────
function fmtBRLt(v) {
    var n = Number(v || 0);
    return 'R$ ' + Math.abs(n).toFixed(2).replace('.',',');
}


// ── Modo Combinar (qtd×item) ──────────────────────────────────────────────────
var _combinarTimer = null;


function renderCombinar(combos, valor, usosSimulados) {
    var wrap  = document.getElementById('combinarWrap');
    var grid  = document.getElementById('combinarGrid');
    var label = document.getElementById('combinarValorLabel');
    if (!wrap || !grid) return;
    if (label) label.textContent = 'R$ ' + valor.toFixed(2).replace('.', ',');
    wrap.style.display = 'block';
    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (!combos || !combos.length) {
        var vazio = document.createElement('div');
        vazio.className = 'grp-vazio';
        vazio.textContent = 'Nenhuma combina\u00e7\u00e3o encontrada.';
        grid.appendChild(vazio);
        return;
    }

    combos.forEach(function(combo, idx) {
        var diff = +((combo.soma || 0) - valor).toFixed(2);
        var card = document.createElement('div');
        card.className = 'grp-card';

        // Agrupa itens repetidos em linhas de "Nx descricao"
        var contagemPorCod = {};
        var ordem = [];
        combo.itens.forEach(function(it) {
            if (!contagemPorCod[it.codigo]) { contagemPorCod[it.codigo] = { it: it, qtd: 0 }; ordem.push(it.codigo); }
            contagemPorCod[it.codigo].qtd++;
        });

        ordem.forEach(function(cod) {
            var c = contagemPorCod[cod];
            var row = document.createElement('div');
            row.className = 'grp-card-item';

            var qtdEl = document.createElement('span');
            qtdEl.style.cssText = 'color:var(--acc);font-weight:700;min-width:18px;flex-shrink:0';
            qtdEl.textContent = c.qtd + '\u00d7';

            var codEl = document.createElement('span');
            codEl.className = 'grp-cod';
            codEl.textContent = cod;

            var nm = document.createElement('span');
            nm.className = 'nm';
            nm.title = c.it.descricao;
            nm.textContent = c.it.descricao;

            var barEl = document.createElement('span');
            barEl.className = 'grp-bar';
            barEl.textContent = c.it.codbarras || '-';
            barEl.title = c.it.codbarras || '';

            var pvEl = document.createElement('span');
            pvEl.className = 'pv';
            pvEl.textContent = fmtBRLt(c.it.preco);

            row.appendChild(qtdEl);
            row.appendChild(codEl);
            row.appendChild(nm);
            row.appendChild(barEl);
            row.appendChild(pvEl);
            card.appendChild(row);
        });

        var foot = document.createElement('div');
        foot.className = 'grp-total';

        var lblEl = document.createElement('span');
        lblEl.className = 'lbl';
        lblEl.textContent = combo.itens.length + (combo.itens.length === 1 ? ' item' : ' itens');

        var rhs = document.createElement('span');
        rhs.style.cssText = 'display:flex;align-items:center;gap:8px';

        var valEl = document.createElement('span');
        valEl.className = 'val';
        valEl.textContent = fmtBRLt(combo.soma);
        rhs.appendChild(valEl);

        if (diff !== 0) {
            var diffEl = document.createElement('span');
            diffEl.className = diff > 0 ? 'diff-pos' : 'diff-neg';
            diffEl.textContent = (diff > 0 ? '+' : '-') + fmtBRLt(Math.abs(diff));
            rhs.appendChild(diffEl);
        }

        // Botão "Usar" — requer confirmação antes de marcar como usado
        var usarBtn = document.createElement('button');
        usarBtn.className = 'btn btn-usar btn-sm';
        usarBtn.textContent = 'Usar (' + (idx + 1) + ')';
        usarBtn.title = 'Confirmar e marcar itens como usados';

        (function(itensCombo, usarBtnRef) {
            usarBtnRef.addEventListener('click', function() {
                // Lista o que vai ser marcado (com quantidade)
                var linhasCod = ordem.map(function(cod) {
                    var c = contagemPorCod[cod];
                    return c.qtd + '\u00d7 ' + cod + ' (' + c.it.descricao + ')';
                });
                _modalConfirm(
                    'Confirmar uso dos seguintes itens?\\n\\n' + linhasCod.join('\\n') +
                    '\\n\\nTotal: ' + fmtBRLt(combo.soma),
                    function() {
                        _usarComVerificacao(itensCombo, function() {
                            marcarGrupoUsado(itensCombo, function(n) {
                                var codsTexto = ordem.map(function(cod) {
                                    return contagemPorCod[cod].qtd + '\u00d7' + cod;
                                }).join(' ');
                                _copiarTexto(codsTexto, function() {});
                                toast('\u2713 ' + n + ' ' + (n === 1 ? 'item' : 'itens') +
                                    ' marcado' + (n === 1 ? '' : 's') + ' como usado' + (n === 1 ? '' : 's') + '!', 3000);
                                // Re-executa a busca de combinações com o pool atualizado
                                filtrar();
                            });
                        }, usarBtnRef);
                    },
                    null,
                    { titulo: 'Usar combina\u00e7\u00e3o', okLabel: 'Confirmar uso', okClass: 'btn btn-usar btn-sm' }
                );
            });
        })(combo.itens, usarBtn);

        rhs.appendChild(usarBtn);
        foot.appendChild(lblEl);
        foot.appendChild(rhs);
        card.appendChild(foot);
        grid.appendChild(card);
    });
}

// ── Renderizar grupos — via DOM (sem innerHTML complexo) ──────────────────────
function renderGrupos(grupos, valor) {
    var wrap  = document.getElementById('gruposWrap');
    var grid  = document.getElementById('gruposGrid');
    var label = document.getElementById('grpValorLabel');
    if (!wrap || !grid) return;
    if (label) label.textContent = 'R$ ' + valor.toFixed(2).replace('.',',');
    wrap.style.display = 'block';
    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (!grupos || !grupos.length) {
        var vazio = document.createElement('div');
        vazio.className = 'grp-vazio';
        vazio.textContent = 'Nenhuma combina\u00e7\u00e3o encontrada.';
        grid.appendChild(vazio);
        return;
    }

    for (var g = 0; g < grupos.length; g++) {
        var gr   = grupos[g];
        var diff = +(gr.soma - valor).toFixed(2);
        var card = document.createElement('div');
        card.className = 'grp-card';

        for (var k = 0; k < gr.itens.length; k++) {
            var it  = gr.itens[k];
            var row = document.createElement('div');
            row.className = 'grp-card-item';

            var codEl = document.createElement('span');
            codEl.className = 'grp-cod';
            codEl.textContent = it.codigo || '-';

            var nm = document.createElement('span');
            nm.className = 'nm';
            nm.title = it.descricao;
            nm.textContent = it.descricao;

            var barEl = document.createElement('span');
            barEl.className = 'grp-bar';
            barEl.textContent = it.codbarras || '-';
            barEl.title = it.codbarras || '';

            var pv = document.createElement('span');
            pv.className = 'pv';
            pv.textContent = fmtBRLt(it.preco);

            row.appendChild(codEl);
            row.appendChild(nm);
            row.appendChild(barEl);
            row.appendChild(pv);
            card.appendChild(row);
        }

        var foot = document.createElement('div');
        foot.className = 'grp-total';

        var lblEl = document.createElement('span');
        lblEl.className = 'lbl';
        lblEl.textContent = gr.itens.length + (gr.itens.length === 1 ? ' item' : ' itens');

        var rhs = document.createElement('span');
        rhs.style.cssText = 'display:flex;align-items:center;gap:8px';

        var valEl = document.createElement('span');
        valEl.className = 'val';
        valEl.textContent = fmtBRLt(gr.soma);
        rhs.appendChild(valEl);

        if (diff !== 0) {
            var diffEl = document.createElement('span');
            diffEl.className = diff > 0 ? 'diff-pos' : 'diff-neg';
            diffEl.textContent = (diff > 0 ? '+' : '-') + fmtBRLt(Math.abs(diff));
            rhs.appendChild(diffEl);
        }

        var usarBtn = document.createElement('button');
        usarBtn.className = 'btn btn-s btn-sm';
        usarBtn.textContent = 'C\u00f3d.';
        usarBtn.title = 'Copiar c\u00f3digos e marcar como usados';

        var tudoBtn = document.createElement('button');
        tudoBtn.className = 'btn btn-usar btn-sm';
        tudoBtn.textContent = 'Tudo';
        tudoBtn.title = 'Copiar informa\u00e7\u00f5es completas e marcar como usados';

        (function(itens) {
            usarBtn.addEventListener('click', function() {
                _usarComVerificacao(itens, function() {
                    var txt = itens.map(function(it) { return it.codigo || '-'; }).join(' ');
                    _copiarTexto(txt, function() {
                        marcarGrupoUsado(itens, function(n) {
                            toast('\u2713 C\u00f3digos copiados! ' + n + ' ' + (n === 1 ? 'item' : 'itens') +
                                  ' marcado' + (n===1?'':'s') + ' como usado' + (n===1?'':'s') + '.', 3200);
                        });
                    });
                }, usarBtn);
            });
            tudoBtn.addEventListener('click', function() {
                _usarComVerificacao(itens, function() {
                    var linhas = itens.map(function(it) {
                        return 'COD:' + (it.codigo||'-') +
                               ' | EAN:' + (it.codbarras||'-') +
                               ' | ' + it.descricao +
                               ' | ' + fmtBRLt(it.preco);
                    });
                    _copiarTexto(linhas.join('\\n'), function() {
                        marcarGrupoUsado(itens, function(n) {
                            toast('\u2713 Informa\u00e7\u00f5es copiadas! ' + n + ' ' + (n === 1 ? 'item' : 'itens') +
                                  ' marcado' + (n===1?'':'s') + ' como usado' + (n===1?'':'s') + '.', 3200);
                        });
                    });
                }, tudoBtn);
            });
        })(gr.itens);
        rhs.appendChild(usarBtn);
        rhs.appendChild(tudoBtn);

        foot.appendChild(lblEl);
        foot.appendChild(rhs);
        card.appendChild(foot);
        grid.appendChild(card);
    }
}


function fmtBRL(v) {
    var n = Number(v || 0);
    if (!isFinite(n) || n <= 0) return "<span style='color:var(--txt3)'>-</span>";
    return "R$\u00a0" + n.toFixed(2).replace(".", ",");
}

function fmtEst(v) {
    var n = Number(v || 0);
    if (!isFinite(n)) return "0";
    var r = Math.round(n);
    return Math.abs(n - r) < 0.001 ? String(r) : n.toFixed(2).replace(".", ",");
}

function fmtData(iso) {
    if (!iso) return "<span style='color:var(--txt3)'>-</span>";
    var m = String(iso).match(/^(\\d{4})-(\\d{2})-(\\d{2})/);
    return m ? m[3] + "/" + m[2] + "/" + m[1] : String(iso);
}

// NOTA: idêntica a _normalizarCodigoNumerico() (servidor, topo do arquivo) —
// mesmo motivo de esc()/escH() acima: dois runtimes (Node vs browser) sem
// bundler entre eles. Resolve o mesmo problema aqui do lado do cliente: o
// Modo Automático com lista personalizada precisa casar o código digitado
// (ex.: "04567") contra o código que vem de _itens (ex.: "4567", se a
// coluna do banco for numérica e tiver perdido o zero à esquerda no CAST).
function _normalizarCodigoNumericoCliente(codigo) {
    var s = String(codigo == null ? '' : codigo).trim();
    if (!/^\\d+$/.test(s)) return null;
    var semZeros = s.replace(/^0+/, '');
    return semZeros === '' ? '0' : semZeros;
}

// NOTA: idêntica a _codigoPadrao5Digitos() (servidor) — mesmo motivo de
// esc()/escH() acima. Regra de negócio confirmada: todo código deste
// catálogo tem exatamente 5 dígitos (ex.: 7403 -> 07403, 8883 -> 08883).
function _codigoPadrao5DigitosCliente(codigo) {
    var s = String(codigo == null ? '' : codigo).trim();
    if (!/^\\d+$/.test(s)) return null;
    if (s.length >= 5) return s;
    var zeros = '';
    for (var _z = 0; _z < 5 - s.length; _z++) zeros += '0';
    return zeros + s;
}

// "1 item", "2 itens": quantidade com a palavra no singular ou no plural.
function _qtd(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }

// NOTA (achado #1 da revisão 2026-07-11): idêntica a escH() (topo do arquivo,
// server-side). Ver comentário lá para o porquê de existirem duas cópias.
function esc(s) {
    return String(s == null ? "" : s)
        .replace(/&/g,  "&amp;")
        .replace(/</g,  "&lt;")
        .replace(/>/g,  "&gt;")
        .replace(/"/g,  "&quot;")
        .replace(/'/g,  "&#39;");
}

// ── Renderizar tabela ─────────────────────────────────────────────────────────
function renderTabela() {
    var tw    = document.getElementById("tw");
    var stats = document.getElementById("stats");
    if (!tw) return;

    // Desarma a sentinela do render ANTERIOR logo na entrada. renderTabela tem
    // vários caminhos de saída antecipada (carregando / erro / lista vazia /
    // sem resultados de filtro) e todos substituem o conteúdo de #tw — sem
    // este desligamento, cada um deles deixaria para trás um IntersectionObserver
    // apontando para um nó que não existe mais. Um por filtro digitado, para
    // sempre. Desarmar aqui cobre todos os caminhos de uma vez.
    _desarmarSentinela();
    _renderCursor = 0;

    // Carregando
    if (_ldg && !_itens.length) {
        tw.innerHTML = '<div class="msg"><p>' + _icons.spin + 'Conectando ao banco de dados...</p></div>';
        if (stats) stats.innerHTML = "Aguardando...";
        return;
    }

    // Erro sem dados
    if (_erroCli && !_itens.length) {
        tw.innerHTML =
            '<div class="msg msg-er">' +
            '<h3>' + _icons.warn + 'Falha de conex\u00e3o</h3>' +
            '<p>' + esc(_erroCli) + '</p>' +
            '<p style="margin-top:12px;font-size:12px">Verifique se o Firebird est\u00e1 rodando<br>e se o arquivo do banco (.FDB) est\u00e1 acess\u00edvel.</p>' +
            '</div>';
        if (stats) stats.innerHTML = '<span style="color:#ef9a9a">Erro ao carregar</span>';
        return;
    }

    // Sem itens no banco
    if (!_itens.length) {
        tw.innerHTML =
            '<div class="msg">' +
            '<h3>Nenhum item encontrado</h3>' +
            '<p>N\u00e3o h\u00e1 itens com estoque positivo fora da lista de proibidos.</p></div>';
        if (stats) stats.innerHTML = "0 itens";
        return;
    }

    // Calcular faixa de preço (para stats)
    var prcEl  = document.getElementById("numPrc");
    var prcN   = prcEl ? parseFloat(prcEl.value) : NaN;
    var temPrc = !isNaN(prcN) && prcN > 0;
    var fx     = temPrc ? calcFaixa(prcN) : null;

    // Stats
    var nVis = _vis.length;
    var nUso = _nUsadosVis; // já calculado em filtrar() — sem filter() extra sobre _vis
    if (stats) {
        var s = "<strong>" + nVis + "</strong> " + (nVis === 1 ? "item vis\u00edvel" : "itens vis\u00edveis");
        s += " &nbsp;&bull;&nbsp; <strong>" + _itens.length + "</strong> no banco";
        if (nUso > 0) {
            s += ' &nbsp;&bull;&nbsp; <span style="color:var(--uso-txt)">' + nUso + ' usados</span>';
        }
        if (temPrc) {
            s += ' &nbsp;&bull;&nbsp; <span style="color:var(--grn)">=\u00a0R$' + prcN.toFixed(2).replace(".",",") + ' (exato)</span>';
            if (gruparAtivo()) s += ' &nbsp;&bull;&nbsp; <span style="color:var(--acc)">agrupamento ativo</span>';
            if (combinarAtivo()) s += ' &nbsp;&bull;&nbsp; <span style="color:var(--acc)">combina\u00e7\u00e3o ativa (at\u00e9 +R$' + FAIXA_COMBINAR + ')</span>';
        }
        stats.innerHTML = s;
    }

    // Sem resultados após filtro
    if (!nVis) {
        tw.innerHTML =
            '<div class="msg"><h3>Sem resultados</h3>' +
            '<p>Nenhum item encontrado com os filtros atuais.<br>' +
            'Tente ajustar a busca por descri\u00e7\u00e3o ou o valor.</p></div>';
        return;
    }

    // Montar tabela via array de strings (mais performático para 500 linhas)
    // ── Helper para gerar TH de colunas sortáveis ─────────────────────────────
    // Cabeçalho de coluna copiável ("Código" e "Cód. Barras"). Um só gerador
    // para as duas: mesma marcação, mesmo comportamento.
    //
    // O title informa a QUANTIDADE exata que será copiada, para o usuário
    // conferir antes de clicar se o filtro é o que ele espera — um "copiar
    // tudo" sem número obrigaria a colar em algum lugar só para descobrir o
    // que veio. A contagem é feita sobre os valores REALMENTE preenchidos, e
    // não sobre _vis.length: nem todo produto tem código de barras cadastrado,
    // então prometer "138 códigos de barras" e entregar 96 seria pior do que
    // não informar número nenhum.
    function _thCopiarHtml(campo, label, cls, rotuloSingular, rotuloPlural, fn) {
        var qtd = _valoresColunaVisiveis(campo).length;
        var titulo = qtd
            ? 'Clique para copiar ' + (qtd > 1 ? 'os ' : 'o ') + qtd + ' ' +
              (qtd > 1 ? rotuloPlural : rotuloSingular) + ' desta busca (um por linha)'
            : 'Nenhum ' + rotuloSingular + ' preenchido nesta busca para copiar';
        return '<th class="' + cls + ' th-copiar" onclick="' + fn + '()" title="' + esc(titulo) + '">' +
               '<span class="th-copiar-conteudo">' +
                   '<span class="th-copiar-label">' + label + '</span>' +
                   '<span class="th-copiar-ico">' + _icons.copiar + '</span>' +
               '</span></th>';
    }

    function _thSortHtml(key, label, cls) {
        var ativo = (_sortKey === key);
        // Icone SVG no lugar dos glifos Unicode usados antes: a renderizacao de
        // caractere varia entre fontes e sistemas (tamanho, peso e alinhamento
        // vertical inconsistentes; o glifo de seta dupla nem existe em toda
        // fonte, virando retangulo vazio). O SVG herda currentColor, entao
        // acompanha sozinho o realce da coluna ativa, sem regra extra de cor.
        var ico   = ativo
            ? (_sortDir === 'desc' ? _icons.sortDesc : _icons.sortAsc)
            : _icons.sortNeutro;
        var clsIco = ativo ? 'sort-ico' : 'sort-ico sort-ico-inativo';
        return '<th class="' + cls + ' th-sort' + (ativo ? ' th-sort-ativo' : '') +
               '" onclick="toggleSort(\\'' + key + '\\')" title="Ordenar por ' + label +
               ' (' + (ativo ? (_sortDir === 'desc' ? 'crescente' : 'decrescente') : 'clique para ordenar') + ')">' +
               '<span class="th-sort-conteudo">' +
                   '<span class="th-sort-label">' + label + '</span>' +
                   '<span class="' + clsIco + '">' + ico + '</span>' +
               '</span></th>';
    }

    // Estrutura fixa: cabeçalho + tbody VAZIO + sentinela de carregamento.
    // As linhas entram por _renderLote() em blocos, nunca todas de uma vez —
    // ver comentário em _renderLote sobre o porquê.
    tw.innerHTML =
        "<table>" +
        "<thead><tr>" +
        '<th class="th-n">#</th>' +
        _thCopiarHtml('codigo', 'C\u00f3digo', 'th-cod',
                      'c\u00f3digo', 'c\u00f3digos', 'copiarCodigosVisiveis') +
        '<th class="th-desc">Descri\u00e7\u00e3o</th>' +
        _thCopiarHtml('codbarras', 'C\u00f3d. Barras', 'th-bar',
                      'c\u00f3digo de barras', 'c\u00f3digos de barras', 'copiarCodBarrasVisiveis') +
        _thSortHtml('estoque', 'Estoque', 'th-est') +
        _thSortHtml('preco',   'Pre\u00e7o',  'th-prc') +
        _thSortHtml('ultimaVenda', '\u00dalt. Venda', 'th-uv') +
        '<th class="th-ac">A\u00e7\u00e3o</th>' +
        '</tr></thead><tbody id="twBody"></tbody></table>' +
        '<div class="tw-mais" id="twMais" style="display:none"></div>' +
        '<div class="tw-sentinela" id="twSentinela"></div>';

    _renderCursor = 0;
    _renderLote(temPrc, fx);
    _armarSentinela(temPrc, fx);

    // Recalcula offsets e re-sincroniza thead após cada render
    ajustarStickyOffsets();
    if (window._syncThead) window._syncThead();
}

// ── Monta o HTML de UMA linha ─────────────────────────────────────────────────
// Extraída do laço de renderTabela para que a mesma marcação seja usada tanto
// no primeiro lote quanto nos lotes anexados por rolagem — uma única fonte da
// verdade para o formato da linha (antes, qualquer mudança de layout teria de
// ser replicada se houvesse mais de um ponto de montagem).
function _linhaHtml(it, indice, temPrc, fx) {
    var usado  = !!it.usado;
    var prc    = Number(it.preco || 0);
    var pmatch = temPrc && prc > 0 && fx && prc >= fx.min && prc <= fx.max;
    var trCls  = (usado ? "tr-uso" : "") + (pmatch ? " tr-pm" : "");

    var dHtml = esc(it.descricao);
    if (usado)             dHtml += ' <span class="tag tag-fila">na fila</span>';
    if (pmatch && !usado)  dHtml += ' <span class="tag tag-pm">' + _icons.ok + 'faixa</span>';

    return "<tr" + (trCls.trim() ? ' class="' + trCls.trim() + '"' : "") + ">" +
        '<td class="td-n">' + (indice + 1) + "</td>" +
        '<td class="td-cod">' + esc(it.codigo) + "</td>" +
        '<td class="td-desc">' + dHtml + "</td>" +
        '<td class="td-bar">' + (it.codbarras ? esc(it.codbarras) : '<span style="color:var(--txt3)">-</span>') + "</td>" +
        '<td class="td-est">' + fmtEst(it.estoque) + "</td>" +
        '<td class="td-prc">' + fmtBRL(it.preco) + "</td>" +
        '<td class="td-uv">'  + fmtData(it.ultimaVenda) + "</td>" +
        '<td class="td-ac">' +
            (!usado
                ? '<button class="btn btn-usar btn-sm" data-cod="' + esc(it.codigo) + '" onclick="marcarUsadoBtn(this)">Usar</button>'
                : '<span style="font-size:10px;color:var(--uso-txt)">na fila</span>') +
        "</td></tr>";
}

// ── Anexa o próximo lote de linhas ao <tbody> ─────────────────────────────────
// Por que em lotes, e não tudo de uma vez: cada linha custa ~435 bytes de HTML
// e ~20 nós de DOM. Renderizar 5.000 itens de uma vez significa ~2 MB de HTML e
// ~100.000 nós num único innerHTML — em PC de loja isso é um congelamento de
// vários segundos, e acontecia a CADA filtro/ordenação/atualização, não só na
// carga inicial. Anexando em lotes o custo por operação fica constante e o
// usuário interage com a tabela imediatamente; o resto entra conforme rola.
// insertAdjacentHTML('beforeend') preserva as linhas já existentes (não
// re-parseia a tabela inteira, ao contrário de reatribuir innerHTML).
function _renderLote(temPrc, fx) {
    var tbody = document.getElementById('twBody');
    if (!tbody) return;

    var inicio = _renderCursor;
    var fim    = Math.min(inicio + _perfil.loteRender, _vis.length);
    if (fim <= inicio) { _atualizarRodapeRender(); return; }

    var buf = [];
    for (var i = inicio; i < fim; i++) buf.push(_linhaHtml(_vis[i], i, temPrc, fx));
    tbody.insertAdjacentHTML('beforeend', buf.join(""));

    _renderCursor = fim;
    _atualizarRodapeRender();
}

// Rodapé discreto informando o quanto da lista já está na tela.
function _atualizarRodapeRender() {
    var el = document.getElementById('twMais');
    if (!el) return;
    if (_renderCursor >= _vis.length) {
        el.style.display = 'none';
        return;
    }
    el.style.display   = '';
    el.textContent     = 'Mostrando ' + _renderCursor + ' de ' + _vis.length +
                         ' \u2014 role a p\u00e1gina para carregar mais';
}

// ── Sentinela de rolagem ──────────────────────────────────────────────────────
// IntersectionObserver dispara o próximo lote quando o fim da tabela se aproxima
// da viewport (margem de 600px = carrega ANTES do usuário chegar no fim, então
// a rolagem parece contínua, sem "pulo" nem tela em branco).
// Fallback: navegador sem IntersectionObserver recebe um listener de scroll com
// throttle por rAF — nunca fica sem forma de ver o resto da lista.
function _armarSentinela(temPrc, fx) {
    var sentinela = document.getElementById('twSentinela');
    if (!sentinela) return;

    // Desliga o observer anterior: sem isso, cada render deixaria um observer
    // órfão apontando para um nó removido — vazamento acumulativo a cada filtro.
    _desarmarSentinela();

    if (typeof IntersectionObserver === 'function') {
        _renderObserver = new IntersectionObserver(function(entradas) {
            for (var i = 0; i < entradas.length; i++) {
                if (entradas[i].isIntersecting) {
                    _renderLote(temPrc, fx);
                    if (_renderCursor >= _vis.length) _desarmarSentinela();
                    break;
                }
            }
        }, { rootMargin: '600px 0px' });
        _renderObserver.observe(sentinela);
        return;
    }

    // ── Fallback sem IntersectionObserver ───────────────────────────────────
    var pendente = false;
    var onScroll = function() {
        if (pendente) return;
        pendente = true;
        requestAnimationFrame(function() {
            pendente = false;
            var s = document.getElementById('twSentinela');
            if (!s) { window.removeEventListener('scroll', onScroll); return; }
            if (s.getBoundingClientRect().top - window.innerHeight < 600) {
                _renderLote(temPrc, fx);
                if (_renderCursor >= _vis.length) {
                    window.removeEventListener('scroll', onScroll);
                    _renderObserver = null;
                }
            }
        });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    // Guarda o desligamento num objeto com a mesma interface do observer, para
    // que _desarmarSentinela() trate os dois casos sem precisar saber qual é.
    _renderObserver = { disconnect: function() { window.removeEventListener('scroll', onScroll); } };
}

function _desarmarSentinela() {
    if (_renderObserver && typeof _renderObserver.disconnect === 'function') {
        try { _renderObserver.disconnect(); } catch (_) {}
    }
    _renderObserver = null;
}

// ── MODO AUTOMÁTICO ───────────────────────────────────────────────────────────

function abrirModoAuto() {
    var ov = document.getElementById('autoOv');
    if (!ov) return;
    _mostrarMargemRapida(false);
    document.getElementById('autoInput').value  = '';
    document.getElementById('autoOutput').value = '';
    document.getElementById('autoResultWrap').style.display = 'none';
    document.getElementById('autoCopyBtn').style.display    = 'none';
    document.getElementById('autoStatus').textContent = 'Aguardando lista...';
    document.getElementById('autoStatus').className   = 'auto-status';
    document.getElementById('autoIniciarBtn').disabled = false;
    // Reseta apenas o checkbox — a lista personalizada salva (_lpDados) persiste
    // entre aberturas do modal e entre recarregamentos da página, pois agora é
    // sincronizada com o servidor (lista-personalizada.json)
    var chkLp = document.getElementById('chkListaPersonalizada');
    if (chkLp) chkLp.checked = false;
    var lblLp = document.getElementById('lpToggleLbl');
    if (lblLp) lblLp.textContent = 'Usar lista personalizada';
    // A lista acabou de ser desligada direto no DOM: libera o "Reaproveitar
    // código" (antes ficava travado se a lista estava ativa na abertura anterior).
    _sincronizarReaproveitar();
    _atualizarResumoLp();
    _atualizarInfoDecisoesCusto();
    _autoCodsParaMarcar = [];
    ov.classList.add('on');
}

// ── Lista personalizada: dados salvos ──────────────────────────────────────────
// Persistida no servidor (lista-personalizada.json), no mesmo esquema de
// usados-estoque.json: carregada do servidor em DOMContentLoaded (ver
// _carregarListaPersonalizadaServidor) e gravada via POST a cada "Salvar lista".
// Por isso sobrevive a F5 e a reinícios do servidor — não vive só na sessão.
var _lpDados = []; // [{codigo, estoqueParada}, ...] — estoqueParada pode ser null (sem limite)

// ── Alerta consolidado: códigos da lista personalizada esgotados ─────────────
// Dispara toda vez que _itens é atualizado (carregarItens). Para cada código
// configurado na lista que sumiu do catálogo (estoque zerado — o servidor só
// retorna itens com estoque > 0) ou atingiu o estoque de parada individual
// configurado para ele, o código entra na fila "_lpAlertasPendentes" e o
// modal consolidado (#lpAlertaOv) mostra TODOS os pendentes de uma vez —
// nome do produto, motivo, e botões "Excluir"/"Deixar para depois" por
// linha, além de "Excluir todos"/"Deixar todos para depois" no rodapé.
// Se o usuário deixar um código para depois (individual ou em massa), o
// alerta é adiado apenas para esta sessão (sessionStorage) — ao recarregar a
// página ou abrir o sistema numa nova sessão, o alerta volta a aparecer.
var _lpAlertasPendentes  = []; // [{codigo, tipo, motivo, descricao}, ...] — aguardando decisão do usuário
// Ordem em que os alertas aparecem no modal: primeiro o que não existe mais no
// banco, depois o negativado, o inativo, o zerado e o que atingiu a parada.
var _LPA_ORDEM = { inexistente: 0, negativado: 1, inativo: 2, zerado: 3, parada: 4 };
function _lpaComparar(a, b) {
    var pa = _LPA_ORDEM[a.tipo], pb = _LPA_ORDEM[b.tipo];
    if (pa == null) pa = 9;
    if (pb == null) pb = 9;
    if (pa !== pb) return pa - pb;
    return String(a.codigo).localeCompare(String(b.codigo), 'pt-BR', { numeric: true });
}
var _lpAlertaModalAberto = false;

// sessionStorage é esvaziado automaticamente quando a aba/janela fecha —
// diferente de localStorage, não sobrevive entre sessões, então "deixar
// para depois" só vale até a página ser recarregada/reaberta.
function _lpAlertaAdiado(codigo) {
    try { return sessionStorage.getItem('est-lp-snooze-' + codigo) === '1'; } catch (_) { return false; }
}
function _lpAlertaAdiar(codigo) {
    try { sessionStorage.setItem('est-lp-snooze-' + codigo, '1'); } catch (_) {}
}
function _lpAlertaLimparSnooze(codigo) {
    try { sessionStorage.removeItem('est-lp-snooze-' + codigo); } catch (_) {}
}

function _verificarAlertasListaPersonalizada() {
    if (!_lpDados.length) return;
    // mapaDesc é fallback SECUNDÁRIO pra exibir o nome do produto — a fonte
    // primária é o próprio _lpEstoquesReais[codigo].descricao (capturada no
    // servidor direto da linha do banco, antes do filtro de proibidos — ver
    // /api/itens). mapaDesc só entra em jogo se por algum motivo a resposta
    // do servidor não trouxer descrição pra aquele código específico.
    var mapaDesc = Object.create(null);
    for (var i = 0; i < _itens.length; i++) mapaDesc[_itens[i].codigo] = _itens[i];

    var novos = [];
    for (var j = 0; j < _lpDados.length; j++) {
        var lpItem   = _lpDados[j];
        var lpReal   = Object.prototype.hasOwnProperty.call(_lpEstoquesReais, lpItem.codigo)
                        ? _lpEstoquesReais[lpItem.codigo] : null;
        // temReal exige um número de estoque válido — lpReal existe mas
        // .estoque pode vir null se a consulta dedicada (rLp, servidor) achou
        // a linha porém não conseguiu converter ESTOQUE num número finito
        // (dado corrompido no banco) — tratado como "não deu pra confirmar",
        // mesmo caminho de "não encontrado" (nunca finge que está tudo bem).
        var temReal     = !!(lpReal && typeof lpReal.estoque === 'number' && !isNaN(lpReal.estoque));
        var estoqueReal = temReal ? lpReal.estoque : null;

        // Motivo REAL e específico — a consulta dedicada no servidor (rLp,
        // sem o filtro "estoque >= 0" da query principal) permite diferenciar
        // de verdade estes 5 casos, em vez de um "chegou a zero" genérico
        // pra qualquer situação:
        var motivo = null;
        var tipo = null;
        if (!temReal) {
            // Sem confirmação do servidor (consulta falhou/parcial ou lista
            // mudou depois da última carga), ausência NÃO prova inexistência —
            // acusar aqui levava o usuário a "Excluir todos" códigos válidos.
            if (!_lpConfiavel) continue;
            tipo = 'inexistente';
            motivo = 'o c\u00f3digo n\u00e3o existe mais no banco (foi exclu\u00eddo ou renomeado no ERP)';
        } else if (estoqueReal < 0) {
            tipo = 'negativado';
            motivo = 'o estoque est\u00e1 NEGATIVADO (valor atual no banco: ' + estoqueReal + ' unid. \u2014 verifique o cadastro no ERP)';
        } else if (lpReal.ativo === false) {
            // lpReal.ativo só é boolean quando o banco tem coluna ATIVO/ATIVADO/
            // SITUACAO/STATUS detectável (ver servidor, carregarItens() →
            // _lpEstoquesReais); null (coluna inexistente nesse banco) nunca cai
            // aqui — "não dá pra verificar" não pode virar alerta de "inativo".
            // Checado ANTES do estoque de propósito: um item pode ter estoque
            // positivo e ainda assim estar descontinuado/inativo no ERP — nesse
            // caso o motivo administrativo é mais relevante que o número de
            // estoque.
            tipo = 'inativo';
            motivo = 'o item est\u00e1 INATIVO no sistema (verifique o cadastro no ERP)';
        } else if (estoqueReal === 0) {
            tipo = 'zerado';
            motivo = 'o estoque chegou a zero';
        } else if (lpItem.estoqueParada != null && estoqueReal <= Number(lpItem.estoqueParada)) {
            tipo = 'parada';
            motivo = 'o estoque atingiu o valor de parada configurado (atual: ' + estoqueReal + ' unid. \u2014 parada em ' + lpItem.estoqueParada + ' unid.)';
        }
        if (!motivo) continue;

        if (_lpAlertaAdiado(lpItem.codigo)) continue; // já adiado nesta sessão

        var jaNaFila = false;
        for (var k = 0; k < _lpAlertasPendentes.length; k++) {
            if (_lpAlertasPendentes[k].codigo === lpItem.codigo) { jaNaFila = true; break; }
        }
        if (jaNaFila) continue;
        // descricao: 1) _lpEstoquesReais (fonte primária, sobrevive a filtro de
        // proibidos); 2) mapaDesc (fallback); 3) null → UI mostra "não
        // encontrada" em vez de deixar em branco ou quebrar.
        var atual     = mapaDesc[lpItem.codigo];
        var descricao = (lpReal && lpReal.descricao) ? lpReal.descricao : (atual ? atual.descricao : null);
        novos.push({ codigo: lpItem.codigo, tipo: tipo, motivo: motivo, descricao: descricao });
    }
    if (novos.length) {
        // Com o modal aberto, as linhas já exibidas não mudam de lugar (o clique
        // em "Excluir" não pode cair em outro código).
        _lpAlertasPendentes = _lpAlertaModalAberto
            ? _lpAlertasPendentes.concat(novos.sort(_lpaComparar))
            : _lpAlertasPendentes.concat(novos).sort(_lpaComparar);
        _abrirOuAtualizarAlertaLpModal();
    }
}

// ── Modal consolidado (abrir/atualizar/fechar) ────────────────────────────────
function _abrirOuAtualizarAlertaLpModal() {
    if (!_lpAlertasPendentes.length) { _fecharAlertaLpModal(); return; }
    _renderAlertaLpModal();
    if (!_lpAlertaModalAberto) {
        var ov = document.getElementById('lpAlertaOv');
        if (ov) { ov.classList.add('on'); _lpAlertaModalAberto = true; }
    }
}

function _fecharAlertaLpModal() {
    var ov = document.getElementById('lpAlertaOv');
    if (ov) ov.classList.remove('on');
    _lpAlertaModalAberto = false;
}

// Monta a lista de linhas do modal a partir de _lpAlertasPendentes. Usa
// textContent (nunca innerHTML) para nome/motivo — evita XSS caso a
// descrição do produto contenha caracteres especiais vindos do banco.
function _renderAlertaLpModal() {
    var lista = document.getElementById('lpAlertaLista');
    var count = document.getElementById('lpAlertaCount');
    if (!lista) return;
    while (lista.firstChild) lista.removeChild(lista.firstChild);

    if (count) {
        var n = _lpAlertasPendentes.length;
        count.textContent = n + (n === 1 ? ' c\u00f3digo precisa' : ' c\u00f3digos precisam') +
            ' de uma decis\u00e3o: excluir da lista ou decidir depois.';
    }

    _lpAlertasPendentes.forEach(function(alerta) {
        var row = document.createElement('div');
        row.className = 'lpa-row';

        var info = document.createElement('div');
        info.className = 'lpa-info';

        var linhaCod = document.createElement('div');
        linhaCod.className = 'lpa-nome';
        linhaCod.textContent = 'C\u00f3digo ' + alerta.codigo;

        var linhaItem = document.createElement('div');
        linhaItem.className = 'lpa-item';
        var textoItem = 'Item: ' + (alerta.descricao || '(descri\u00e7\u00e3o n\u00e3o encontrada no banco)');
        linhaItem.textContent = textoItem;
        linhaItem.title = textoItem; // tooltip com nome completo se truncar por ellipsis

        var motivo = document.createElement('div');
        motivo.className = 'lpa-motivo';
        motivo.textContent = 'Motivo: ' + alerta.motivo + '.';

        info.appendChild(linhaCod);
        info.appendChild(linhaItem);
        info.appendChild(motivo);

        var btns = document.createElement('div');
        btns.className = 'lpa-btns';

        var bDepois = document.createElement('button');
        bDepois.className = 'btn btn-s btn-sm';
        bDepois.textContent = 'Deixar para depois';
        bDepois.title = 'Mant\u00e9m na lista; o alerta ser\u00e1 exibido novamente na pr\u00f3xima sess\u00e3o (ou ainda nesta, se a pend\u00eancia continuar)';

        var bExcluir = document.createElement('button');
        bExcluir.className = 'btn btn-d btn-sm';
        bExcluir.textContent = 'Excluir';
        bExcluir.title = 'Remover este c\u00f3digo da lista personalizada';

        // { once: true } evita duplo-clique disparar a ação duas vezes
        // (a linha é removida do DOM logo após o clique, mas o listener
        // ainda poderia disparar de novo num clique muito rápido).
        (function(codigo) {
            bDepois.addEventListener('click', function() { _lpaResolverItem(codigo, 'depois'); }, { once: true });
            bExcluir.addEventListener('click', function() { _lpaResolverItem(codigo, 'excluir'); }, { once: true });
        })(alerta.codigo);

        btns.appendChild(bDepois);
        btns.appendChild(bExcluir);

        row.appendChild(info);
        row.appendChild(btns);
        lista.appendChild(row);
    });
}

// Resolve UM único código (botões da linha): remove da fila local, aplica a
// decisão (excluir da lista OU adiar 1 dia) e re-renderiza. Fecha o modal
// automaticamente quando não sobrar nenhum pendente.
function _lpaResolverItem(codigo, acao) {
    var idx = -1;
    for (var i = 0; i < _lpAlertasPendentes.length; i++) {
        if (_lpAlertasPendentes[i].codigo === codigo) { idx = i; break; }
    }
    if (idx === -1) return; // defensivo: já resolvido (ex.: clique duplo/rápido)
    _lpAlertasPendentes.splice(idx, 1);

    if (acao === 'excluir') {
        _lpAlertaLimparSnooze(codigo);
        _removerCodigosListaPersonalizada([codigo]);
    } else {
        _lpAlertaAdiar(codigo);
    }

    if (_lpAlertasPendentes.length) {
        _renderAlertaLpModal();
    } else {
        _fecharAlertaLpModal();
    }
}

// Resolve TODOS os pendentes de uma só vez (botões do rodapé e o X de fechar
// — fechar o modal sem escolher por item é tratado como "deixar para
// depois" para tudo que ainda estava pendente, nunca perde a lista nem
// deixa estado inconsistente entre _lpAlertasPendentes e o localStorage).
function _lpaResolverTodos(acao) {
    if (!_lpAlertasPendentes.length) { _fecharAlertaLpModal(); return; }
    var codigos = _lpAlertasPendentes.map(function(a) { return a.codigo; });
    _lpAlertasPendentes = [];

    if (acao === 'excluir') {
        codigos.forEach(_lpAlertaLimparSnooze);
        _removerCodigosListaPersonalizada(codigos);
    } else {
        codigos.forEach(_lpAlertaAdiar);
        toast('O alerta ser\u00e1 exibido novamente na pr\u00f3xima sess\u00e3o para ' + codigos.length +
              (codigos.length === 1 ? ' c\u00f3digo.' : ' c\u00f3digos.'), 3500);
    }

    _fecharAlertaLpModal();
}

// Remove um ou mais códigos de _lpDados numa ÚNICA gravação no servidor
// (mesma rota usada por salvarListaPersonalizada) — usado tanto pela
// exclusão individual (array de 1) quanto por "Excluir todos" (array com
// N códigos), evitando N requisições POST sequenciais e a condição de
// corrida de reler/escrever _lpDados entre elas.
function _removerCodigosListaPersonalizada(codigos) {
    if (!codigos || !codigos.length) return;
    var remover = Object.create(null);
    codigos.forEach(function(c) { remover[c] = true; });
    var novaLista = _lpDados.filter(function(it) { return !remover[it.codigo]; });
    apiFetch('/api/lista-personalizada', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ itens: novaLista })
    }).then(function(r) {
        if (r && r.ok) {
            _lpDados = novaLista;
            _atualizarResumoLp();
            toast('\u2713 ' + codigos.length + (codigos.length === 1 ? ' c\u00f3digo removido' : ' c\u00f3digos removidos') +
                  ' da lista personalizada.', 3500);
        } else {
            toast('N\u00e3o foi poss\u00edvel remover ' + _qtd(codigos.length, 'c\u00f3digo', 'c\u00f3digos') + ' da lista (erro ao salvar no servidor). ' +
                  'Abra a lista personalizada para conferir o estado atual.', 4500);
        }
    }).catch(function() {
        toast('Erro de conex\u00e3o ao tentar remover ' + _qtd(codigos.length, 'c\u00f3digo', 'c\u00f3digos') + ' da lista. Abra a lista personalizada para conferir o estado atual.', 4500);
    });
}

// ── Toggle único (ativar/desativar) ────────────────────────────────────────────
// Quando marcado: restringe a busca apenas aos códigos configurados, permitindo
// repeti-los. Se ainda não houver lista salva, abre o modal de configuração.
function toggleListaPersonalizada() {
    var chk = document.getElementById('chkListaPersonalizada');
    var lbl = document.getElementById('lpToggleLbl');
    if (!chk || !lbl) return;
    var ativo = chk.checked;
    lbl.textContent = ativo ? 'Lista personalizada ativa' : 'Usar lista personalizada';
    if (ativo && _lpDados.length === 0) {
        abrirListaPersonalizadaModal();
    }
    // Ao ATIVAR a lista personalizada, verifica se algum código já configurado
    // esgotou (estoque zero) ou atingiu o estoque de parada individual — não
    // espera o próximo ciclo de poll.
    // FIX (2026-08-01): antes checava na hora com o que já estivesse em
    // _lpEstoquesReais, sem forçar nada — se o usuário tivesse acabado de
    // salvar a lista (ou qualquer outra mudança recente ainda não refletida
    // no último poll), o checkbox reproduzia o mesmo falso "não existe mais
    // no banco" que já foi corrigido em salvarListaPersonalizada() (v5.18/
    // v5.19), só que por este caminho diferente. Agora usa a mesma
    // sincronização forçada antes de checar.
    if (ativo && _lpDados.length > 0) {
        var _lblSincronizando = lbl.textContent;
        lbl.textContent = 'Lista personalizada ativa (sincronizando...)';
        // Desabilita "Iniciar" durante a sincronização — evita começar o Modo
        // Automático com _itens/_lpEstoquesReais potencialmente em transição
        // (o risco que estamos evitando aqui é justamente sobre estoque).
        var _btnIniciarSync = document.getElementById('autoIniciarBtn');
        if (_btnIniciarSync) _btnIniciarSync.disabled = true;
        _sincronizarEstoqueTempoReal(function() {
            lbl.textContent = _lblSincronizando;
            if (_btnIniciarSync) _btnIniciarSync.disabled = false;
            _verificarAlertasListaPersonalizada();
        });
    }
    // "Reaproveitar código" só faz sentido no modo padrão — a lista
    // personalizada já tem reaproveitamento nativo (com estoque de parada
    // por código), então o toggle fica desabilitado e visualmente apagado
    // enquanto ela estiver ativa.
    _sincronizarReaproveitar();
}

// Único ponto que habilita/desabilita o "Reaproveitar código": fica travado
// só enquanto a lista personalizada estiver ATIVA (ela tem reaproveitamento
// próprio). Chamado em toda mudança da lista, inclusive as feitas direto no
// DOM (abrir o Modo Automático, cancelar o modal da lista).
function _sincronizarReaproveitar() {
    var chkLp    = document.getElementById('chkListaPersonalizada');
    var chkReap  = document.getElementById('chkReaproveitarPadrao');
    var wrapReap = document.getElementById('reaproveitarToggleWrap');
    var travar   = !!(chkLp && chkLp.checked);
    if (chkReap)  chkReap.disabled = travar;
    if (wrapReap) {
        wrapReap.style.opacity = travar ? '0.45' : '';
        wrapReap.style.cursor  = travar ? 'not-allowed' : '';
    }
}

// ── Preferência "Reaproveitar código" (modo padrão) — persistida no localStorage,
// igual ao padrão já usado para ordenação de coluna (est-sort-key/est-sort-dir).
// É só uma preferência de UI, não dado de negócio, por isso não vai pro servidor.
function _salvarPrefReaproveitar() {
    var chk = document.getElementById('chkReaproveitarPadrao');
    if (!chk) return;
    try { localStorage.setItem('est-reaproveitar-padrao', chk.checked ? '1' : '0'); } catch (_) {}
}
function _restaurarPrefReaproveitar() {
    var chk = document.getElementById('chkReaproveitarPadrao');
    if (!chk) return;
    try { chk.checked = localStorage.getItem('est-reaproveitar-padrao') === '1'; } catch (_) {}
    _sincronizarReaproveitar();
    _restaurarPrefBaseAuto();
    _aplicarMargemNaTela();
    _restaurarPrefQuebraAuto();
    _restaurarPrefSepAuto();
}

// ── Valor de referência do Modo Automático: "normal" (preço de venda) ou
// "custo" (custo de compra + acréscimo configurável, padrão 10%). Preferência de UI,
// persistida no navegador.
// Acréscimo (%) sobre o custo de compra: vem das Configurações (_S.margemCusto,
// 0 a 100); sem valor válido, vale o padrão de 10.
function _margemCustoPct() {
    var v = _S.margemCusto;
    var m = (v == null || v === '') ? NaN : Number(v);
    return (isFinite(m) && m >= 0 && m <= 100) ? m : 10;
}
// O mesmo valor escrito para a tela, com vírgula ("12,5").
function _margemCustoTxt() { return String(_margemCustoPct()).replace('.', ','); }
// Atualiza o rótulo "(+10%)" e a dica da opção "Custo de compra".
function _aplicarMargemNaTela() {
    var t = document.getElementById('autoMargemTxt');
    if (t) t.textContent = _margemCustoTxt();
    var l = document.getElementById('autoBaseCustoLbl');
    if (l) l.title = 'Usa o custo de compra de cada produto acrescido de ' + _margemCustoTxt() + '% para chegar ao valor pedido';
}
// Lê o texto digitado como porcentagem: vazio vale o padrão (10); aceita vírgula
// ou ponto; devolve null se não for um número de 0 a 100.
function _lerMargemDigitada(texto) {
    var t = texto == null ? '' : String(texto).trim();
    if (t === '') return 10;
    if (!/^[0-9]{1,3}([.,][0-9]{0,6})?$/.test(t)) return null;
    var n = Number(t.replace(',', '.'));
    if (!isFinite(n) || n < 0 || n > 100) return null;
    return Math.round(n * 100) / 100;
}
// ── Engrenagem ao lado de "Custo de compra": muda a porcentagem sem sair do Modo Automático.
var PRAZO_MARGEM_MS = 8000;
var _margemEnviando = false;
function _avisoMargem(texto, erro) {
    var a = document.getElementById('autoMargemAviso');
    if (!a) return;
    a.textContent = texto;
    a.className = 'margem-aviso' + (erro ? ' er' : '');
}
function _mostrarMargemRapida(abrir) {
    var box = document.getElementById('autoMargemBox');
    var btn = document.getElementById('autoMargemBtn');
    if (!box || !btn) return;
    box.hidden = !abrir;
    btn.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    if (!abrir) return;
    var inp = document.getElementById('autoMargemInp');
    inp.value = _margemCustoTxt();
    _avisoMargem(_margemEnviando ? 'Salvando...' : 'De 0 a 100 (vazio: 10). Vale para todos os computadores.', false);
    inp.focus();
    inp.select();
}
// Durante o processamento o botão Iniciar fica desativado: a engrenagem deste computador
// não muda a porcentagem no meio do cálculo.
function _processandoAuto() {
    var b = document.getElementById('autoIniciarBtn');
    return !!(b && b.disabled);
}
function _alternarMargemRapida() {
    var box = document.getElementById('autoMargemBox');
    if (!box) return;
    if (box.hidden && _processandoAuto()) { toast('Aguarde o processamento terminar para mudar a porcentagem.', 3000); return; }
    _mostrarMargemRapida(box.hidden);
}
function _teclaMargemRapida(e) {
    if (e.key === 'Enter') { e.preventDefault(); _salvarMargemRapida(); }
}
function _salvarMargemRapida() {
    if (_margemEnviando) return;
    if (_processandoAuto()) { _avisoMargem('Aguarde o processamento terminar.', true); return; }
    var inp = document.getElementById('autoMargemInp');
    var valor = _lerMargemDigitada(inp ? inp.value : '');
    if (valor === null) { _avisoMargem('Valor inválido: informe um número de 0 a 100.', true); return; }
    var botao = document.getElementById('autoMargemSalvar');
    var corte = typeof AbortController === 'function' ? new AbortController() : null;
    var prazo = null;
    _margemEnviando = true;
    if (botao) botao.disabled = true;
    _avisoMargem('Salvando...', false);
    function fim(r) {
        if (!_margemEnviando) return;
        _margemEnviando = false;
        clearTimeout(prazo);
        if (botao) botao.disabled = false;
        if (!r || !r.ok) {
            var msg = r && r.erro ? r.erro : 'Não foi possível salvar. Confira se o servidor está ligado e tente novamente.';
            _avisoMargem(msg, true);
            var box = document.getElementById('autoMargemBox');
            if (box && box.hidden) toast(msg, 4000);
            return;
        }
        _S.margemCusto = Number(r.margemCusto);
        _aplicarMargemNaTela();
        _mostrarMargemRapida(false);
        toast('✓ Acréscimo sobre o custo: ' + _margemCustoTxt() + '%', 2500);
    }
    prazo = setTimeout(function() { if (corte) corte.abort(); fim(null); }, PRAZO_MARGEM_MS);
    // Sem apiFetch: ele descarta o motivo do erro que o servidor envia com 400 ou 500.
    fetch('/api/margem-custo', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body:    JSON.stringify({ margemCusto: valor }),
        signal:  corte ? corte.signal : undefined
    }).then(function(r) { return r.json(); }).then(fim, function() { fim(null); });
}
// Com o campo aberto, Esc fecha só ele e devolve o foco à engrenagem.
document.addEventListener('keydown', function(e) {
    var box = document.getElementById('autoMargemBox');
    if (e.key === 'Escape' && box && !box.hidden) {
        _mostrarMargemRapida(false);
        var btn = document.getElementById('autoMargemBtn');
        if (btn) btn.focus();
        e.stopPropagation();
    }
}, true);
function _baseAutoCusto() {
    var r = document.getElementById('autoBaseCusto');
    return !!(r && r.checked);
}
function _salvarPrefBaseAuto() {
    try { localStorage.setItem('est-auto-base', _baseAutoCusto() ? 'custo' : 'normal'); } catch (_) {}
}
function _restaurarPrefBaseAuto() {
    var custo = false;
    try { custo = localStorage.getItem('est-auto-base') === 'custo'; } catch (_) {}
    var rc = document.getElementById('autoBaseCusto');
    var rn = document.getElementById('autoBaseNormal');
    if (rc) rc.checked = custo;
    if (rn) rn.checked = !custo;
}
// ── Quebra de linhas da saída do Modo Automático: ligada por padrão (36 colunas).
// Preferência de UI, persistida no navegador; sem localStorage, vale o padrão.
// Igual à largura padrão dos separadores (LARGURA_SAIDA_PADRAO); o "36" do rótulo da chave
// e do seu title precisa acompanhar este valor.
var LARGURA_QUEBRA_AUTO = LARGURA_SAIDA_PADRAO;
function _quebraAutoLigada() {
    var c = document.getElementById('autoQuebra');
    return c ? !!c.checked : true;
}
function _larguraSaidaAuto() {
    return _quebraAutoLigada() ? LARGURA_QUEBRA_AUTO : 0;
}
function _restaurarPrefQuebraAuto() {
    var ligada = true;
    try { ligada = localStorage.getItem('est-auto-quebra') !== '0'; } catch (_) {}
    var c = document.getElementById('autoQuebra');
    if (c) c.checked = ligada;
}
// Ao ligar ou desligar a chave, refaz a quebra do resultado que já está na tela
// (a formatação é idempotente: não duplica separadores nem linhas).
function _alternarQuebraAuto() {
    try { localStorage.setItem('est-auto-quebra', _quebraAutoLigada() ? '1' : '0'); } catch (_) {}
    var out = document.getElementById('autoOutput');
    if (!out || !out.value) return;
    _sepReaplicar();
}
// ── Separadores do Modo Automático (configuráveis) ──────────────────────────
// Dois separadores: "após cada item" (entre os pedidos do mesmo vendedor) e
// "após cada vendedor". Cada um é um texto repetido N vezes, escolhido entre os
// modelos prontos (SEPARADORES_MODELOS, do motor) ou digitado. A configuração é
// uma preferência deste navegador (localStorage); sem ele, ou se estiver
// corrompida, vale o padrão. Os separadores de qualquer modelo são reconhecidos ao
// colar o resultado de volta (_ehLinhaSeparadora), então trocar de modelo com um
// resultado na tela troca as linhas sem duplicar nada.
var CHAVE_SEP_AUTO = 'est-auto-sep';
var _sepCfg = null;
var _SEP_ID = { pedidos: 'Ped', vendedor: 'Ven' };
function _sepCarregar() {
    var bruto = null;
    try { bruto = JSON.parse(localStorage.getItem(CHAVE_SEP_AUTO) || 'null'); } catch (_) { bruto = null; }
    _sepCfg = _normalizarSeparadores(bruto);
}
function _sepSalvar() {
    try { localStorage.setItem(CHAVE_SEP_AUTO, JSON.stringify(_sepCfg)); } catch (_) {}
}
function _cfgSepAuto() {
    if (!_sepCfg) _sepCarregar();
    return _sepCfg;
}
function _linhasSepAuto() {
    return _linhasSeparadoras(_cfgSepAuto());
}
// Refaz o resultado que já está na tela com as configurações atuais (a formatação
// é idempotente: não duplica separadores nem linhas).
function _sepReaplicar() {
    var out = document.getElementById('autoOutput');
    if (!out || !out.value) return;
    var NL = String.fromCharCode(10);
    var alt = _comSeparadoresDePedidos(out.value.split(NL), _larguraSaidaAuto(), _linhasSepAuto()).join(NL);
    if (alt !== out.value) out.value = alt;
}
function _sepEl(id) { return document.getElementById(id); }
function _sepMontarModelos() {
    ['pedidos', 'vendedor'].forEach(function(pos) {
        var sel = _sepEl('sepMod' + _SEP_ID[pos]);
        if (!sel || sel.options.length) return;
        SEPARADORES_MODELOS.forEach(function(m) {
            var o = document.createElement('option');
            o.value = m.id; o.textContent = m.unidade + '  ' + m.rotulo;
            sel.appendChild(o);
        });
        var pers = document.createElement('option');
        pers.value = 'personalizado'; pers.textContent = 'Personalizado';
        sel.appendChild(pers);
    });
}
function _sepModeloDaUnidade(unidade) {
    for (var i = 0; i < SEPARADORES_MODELOS.length; i++) {
        if (SEPARADORES_MODELOS[i].unidade === unidade) return SEPARADORES_MODELOS[i].id;
    }
    return 'personalizado';
}
function _sepErroUnidade(unidade) {
    var m = _motivoUnidadeInvalida(unidade);
    if (m === 'vazia') return 'Digite o texto do separador.';
    if (m === 'branco') return 'O texto precisa ter ao menos um símbolo visível.';
    if (m === 'tamanho') return 'Use no máximo ' + SEPARADOR_UNIDADE_MAXIMA + ' caracteres (um emoji ocupa 2).';
    if (m === 'invisivel') return 'Remova tabulações, espaços especiais e caracteres invisíveis (só o espaço comum é aceito).';
    if (m === 'letra') return 'Use só símbolos: sem letras, números, "|" ou ":".';
    return '';
}
// Atualiza a prévia e a mensagem de uma posição com o separador em vigor.
function _sepMostrar(pos, erro) {
    var id = _SEP_ID[pos], p = _cfgSepAuto()[pos];
    var linha = _montarSeparador(p.unidade, p.quantidade);
    var prev = _sepEl('sepPrev' + id), msg = _sepEl('sepMsg' + id), txt = _sepEl('sepTxt' + id), qtd = _sepEl('sepQtd' + id);
    var lim = _limitesQuantidadeSeparador(p.unidade);
    if (prev) prev.textContent = linha;
    if (txt) txt.setAttribute('aria-invalid', erro ? 'true' : 'false');
    // A faixa da quantidade depende do texto: o campo acompanha.
    if (qtd) { qtd.min = String(lim.min); qtd.max = String(lim.max); }
    if (!msg) return;
    msg.className = 'sep-msg' + (erro ? ' er' : '');
    if (erro) { msg.textContent = erro; return; }
    // Caracteres (um emoji vale 1) e colunas (a quebra de linhas conta o emoji como 2).
    var n = Array.from(linha).length, colunas = linha.length;
    msg.textContent = n + ' caractere' + (n === 1 ? '' : 's') + (colunas !== n ? ' (' + colunas + ' colunas)' : '') +
        '. Quantidade de ' + lim.min + ' a ' + lim.max + '.' +
        (colunas > LARGURA_QUEBRA_AUTO ? ' Passa das ' + LARGURA_QUEBRA_AUTO + ' colunas da quebra de linhas.' : '');
}
// Liga e desliga os campos conforme a chave geral "Separadores".
function _sepHabilitar() {
    var ativo = _cfgSepAuto().ativo;
    var painel = _sepEl('autoSepPainel');
    if (painel) painel.classList.toggle('desl', !ativo);
    ['Ped', 'Ven'].forEach(function(id) {
        ['sepLig', 'sepMod', 'sepTxt', 'sepQtd'].forEach(function(base) {
            var el = _sepEl(base + id); if (el) el.disabled = !ativo;
        });
    });
}
// Preenche o painel com a configuração em vigor.
function _sepPreencher() {
    var c = _cfgSepAuto();
    var ativo = _sepEl('autoSep'); if (ativo) ativo.checked = c.ativo;
    ['pedidos', 'vendedor'].forEach(function(pos) {
        var id = _SEP_ID[pos], p = c[pos];
        var lig = _sepEl('sepLig' + id), mod = _sepEl('sepMod' + id), txt = _sepEl('sepTxt' + id), qtd = _sepEl('sepQtd' + id);
        if (lig) lig.checked = p.ligado;
        if (mod) mod.value = _sepModeloDaUnidade(p.unidade);
        if (txt) txt.value = p.unidade;
        if (qtd) qtd.value = String(p.quantidade);
        _sepMostrar(pos, '');
    });
    _sepHabilitar();
}
function _restaurarPrefSepAuto() {
    _sepCarregar();
    _sepMontarModelos();
    _sepPreencher();
}
function _sepAlternarAtivo() {
    var chk = _sepEl('autoSep');
    var c = _cfgSepAuto();
    c.ativo = !!(chk && chk.checked);
    _sepCfg = _normalizarSeparadores(c);
    _sepSalvar();
    _sepHabilitar();
    _sepReaplicar();
}
function _sepAlternarPainel() {
    var painel = _sepEl('autoSepPainel'), btn = _sepEl('autoSepBtn');
    if (!painel) return;
    var abrir = !painel.classList.contains('on');
    if (abrir) { _sepMontarModelos(); _sepPreencher(); }
    // Ao fechar com o foco dentro do painel, o foco volta ao botão que o abriu.
    else if (btn && painel.contains(document.activeElement)) btn.focus();
    painel.classList.toggle('on', abrir);
    if (btn) btn.setAttribute('aria-expanded', abrir ? 'true' : 'false');
}
// Lê os campos de uma posição; texto inválido mantém o último separador válido
// (só o liga/desliga vale) e mostra o motivo.
function _sepMudou(pos) {
    var id = _SEP_ID[pos];
    var lig = _sepEl('sepLig' + id), mod = _sepEl('sepMod' + id), txt = _sepEl('sepTxt' + id), qtd = _sepEl('sepQtd' + id);
    if (!lig || !txt || !qtd) return;
    var c = _cfgSepAuto(), atual = c[pos];
    var unidade = txt.value, erro = _sepErroUnidade(unidade);
    var q = qtd.value === '' ? NaN : Number(qtd.value);
    if (!(q >= 1)) q = atual.quantidade;
    c[pos] = erro
        ? { ligado: lig.checked, unidade: atual.unidade, quantidade: atual.quantidade }
        : { ligado: lig.checked, unidade: unidade, quantidade: q };
    _sepCfg = _normalizarSeparadores(c);
    if (!erro && mod) mod.value = _sepModeloDaUnidade(unidade);
    _sepSalvar();
    _sepMostrar(pos, erro);
    // Mostra a quantidade que realmente vale (a faixa muda com o texto), sem
    // mexer no campo enquanto a pessoa digita nele.
    if (document.activeElement !== qtd) qtd.value = String(_sepCfg[pos].quantidade);
    _sepReaplicar();
}
// Escolher um modelo pronto preenche o texto e a quantidade que completam 36
// caracteres; "Personalizado" não muda nada (o texto é digitado no campo ao lado;
// o foco não é movido, porque em alguns navegadores trocar de opção com as setas
// dispara a mudança a cada tecla).
function _sepMudouModelo(pos) {
    var id = _SEP_ID[pos];
    var mod = _sepEl('sepMod' + id), txt = _sepEl('sepTxt' + id), qtd = _sepEl('sepQtd' + id);
    if (!mod || !txt || !qtd) return;
    if (mod.value === 'personalizado') return;
    for (var i = 0; i < SEPARADORES_MODELOS.length; i++) {
        var m = SEPARADORES_MODELOS[i];
        if (m.id !== mod.value) continue;
        var lim = _limitesQuantidadeSeparador(m.unidade);
        var q = Math.ceil(LARGURA_QUEBRA_AUTO / m.unidade.length);
        txt.value = m.unidade;
        qtd.value = String(Math.max(lim.min, Math.min(lim.max, q)));
        break;
    }
    _sepMudou(pos);
}
// Ao sair do campo da quantidade, mostra o valor que realmente vale (dentro da faixa).
function _sepFinalizarQtd(pos) {
    var qtd = _sepEl('sepQtd' + _SEP_ID[pos]);
    if (qtd) qtd.value = String(_cfgSepAuto()[pos].quantidade);
}
function _sepRestaurarPadrao() {
    _sepCfg = _normalizarSeparadores(null);
    _sepSalvar();
    _sepPreencher();
    _sepReaplicar();
}
// Sobra máxima aceita sozinha no modo custo (acima disso, pede confirmação).
var LIMITE_SOBRA_CUSTO_AUTO = 3;
// Decisões guardadas no modo custo (custo de compra MAIOR que o preço de venda):
// { codigo: { acao:'ignorar'|'usar', ate:'corrigir'|'sempre'|<ms fim do dia>,
//             ass:'custo|preco', desc, em } }
//   ignorar + 'corrigir' → fica de fora até o preço (ou o custo) ser corrigido;
//   ignorar + <ms>       → fica de fora até o fim do dia;
//   usar    + 'sempre'   → usa sem perguntar enquanto custo e preço forem os mesmos.
// Qualquer decisão some sozinha quando o produto deixa de ter custo acima do preço.
// "Só nesta consulta" não é guardado: vale só para o processamento atual.
var _CHAVE_DECISOES_CUSTO = 'est-auto-custo-decisoes';
var _CHAVE_IGNORADOS_CUSTO_ANTIGA = 'est-auto-ignorar-custo'; // formato da 5.55.0
function _assinaturaCusto(custo, preco) {
    return (Number(custo) || 0).toFixed(2) + '|' + (Number(preco) || 0).toFixed(2);
}
function _fimDoDiaMs() { var f = new Date(); f.setHours(23, 59, 59, 999); return f.getTime(); }
function _salvarDecisoesCusto(mapa) {
    try { localStorage.setItem(_CHAVE_DECISOES_CUSTO, JSON.stringify(mapa)); return true; }
    catch (_) { return false; }
}
// Lê, migra o formato antigo e limpa entradas vencidas ou corrompidas.
function _lerDecisoesCusto() {
    var bruto = null, mapa = {}, mudou = false, agora = Date.now();
    try { bruto = JSON.parse(localStorage.getItem(_CHAVE_DECISOES_CUSTO) || '{}'); } catch (_) { bruto = null; mudou = true; }
    if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) { bruto = {}; }
    // Migração da 5.55.0: { codigo: 0 (daqui em diante) | expiraEm }.
    var antigo = null;
    try { antigo = localStorage.getItem(_CHAVE_IGNORADOS_CUSTO_ANTIGA); } catch (_) { antigo = null; }
    if (antigo !== null) {
        var mapaAntigo = {};
        try { mapaAntigo = JSON.parse(antigo) || {}; } catch (_) { mapaAntigo = {}; }
        if (mapaAntigo && typeof mapaAntigo === 'object') {
            Object.keys(mapaAntigo).forEach(function(cod) {
                if (bruto[cod]) return;
                var exp = Number(mapaAntigo[cod]);
                if (exp === 0) bruto[cod] = { acao: 'ignorar', ate: 'corrigir', ass: '', desc: '', em: agora };
                else if (isFinite(exp) && exp > agora) bruto[cod] = { acao: 'ignorar', ate: exp, ass: '', desc: '', em: agora };
            });
        }
        try { localStorage.removeItem(_CHAVE_IGNORADOS_CUSTO_ANTIGA); } catch (_) {}
        mudou = true;
    }
    Object.keys(bruto).forEach(function(cod) {
        var d = bruto[cod];
        var ok = d && typeof d === 'object' && (
            (d.acao === 'ignorar' && (d.ate === 'corrigir' || (isFinite(Number(d.ate)) && Number(d.ate) > agora))) ||
            (d.acao === 'usar' && d.ate === 'sempre' && typeof d.ass === 'string' && d.ass)
        );
        if (ok) mapa[cod] = d; else mudou = true;
    });
    if (mudou) _salvarDecisoesCusto(mapa);
    return mapa;
}
// Vale a decisão guardada para o produto como ele está AGORA no banco?
// Retorna 'ignorar' | 'usar' | 'apagar' (decisão não vale mais) | null (sem decisão).
function _avaliarDecisaoCusto(d, custo, preco, acimaDoPreco, agora) {
    if (!d) return null;
    if (!acimaDoPreco) return 'apagar'; // preço (ou custo) corrigido: volta ao normal
    if (d.acao === 'ignorar') {
        if (d.ate === 'corrigir') return 'ignorar';
        return Number(d.ate) > agora ? 'ignorar' : 'apagar';
    }
    if (d.acao === 'usar') return d.ass === _assinaturaCusto(custo, preco) ? 'usar' : 'apagar';
    return 'apagar';
}
// Guarda a decisão. escopo: 'corrigir' | 'hoje' | 'sempre' ('consulta' não é guardado).
function _guardarDecisaoCusto(it, acao, escopo) {
    if (!it || (acao !== 'ignorar' && acao !== 'usar')) return;
    var ate;
    if (acao === 'ignorar' && escopo === 'corrigir') ate = 'corrigir';
    else if (acao === 'ignorar' && escopo === 'hoje') ate = _fimDoDiaMs();
    else if (acao === 'usar' && escopo === 'sempre') ate = 'sempre';
    else return;
    var mapa = _lerDecisoesCusto();
    mapa[String(it.codigo)] = {
        acao: acao, ate: ate,
        ass:  _assinaturaCusto(it.custoCompra, it.precoVenda),
        desc: String(it.descricao || '').slice(0, 80),
        em:   Date.now()
    };
    if (!_salvarDecisoesCusto(mapa)) toast('Não foi possível guardar a decisão neste navegador (vale só nesta consulta).', 4000);
    _atualizarInfoDecisoesCusto();
}
function _textoDecisaoCusto(d) {
    if (d.acao === 'usar') return 'mantido até alteração de custo ou preço';
    if (d.ate === 'corrigir') return 'excluído até a correção do preço';
    return 'excluído até o fim do dia';
}
function _desfazerDecisaoCusto(cod) {
    var mapa = _lerDecisoesCusto();
    delete mapa[cod];
    _salvarDecisoesCusto(mapa);
    _atualizarInfoDecisoesCusto();
    toast('Decisão revogada: o produto ' + cod + ' volta a gerar aviso.', 3000);
}
function _desfazerTodasDecisoesCusto() {
    try { localStorage.removeItem(_CHAVE_DECISOES_CUSTO); } catch (_) {}
    try { localStorage.removeItem(_CHAVE_IGNORADOS_CUSTO_ANTIGA); } catch (_) {}
    _atualizarInfoDecisoesCusto();
    toast('Todas as decisões registradas do modo custo foram revogadas.', 3000);
}
function _alternarListaDecisoesCusto() {
    var lista = document.getElementById('autoDecisoesLista');
    var bt = document.getElementById('autoDecisoesVer');
    if (!lista) return;
    var abrir = lista.style.display === 'none';
    lista.style.display = abrir ? '' : 'none';
    if (bt) bt.textContent = abrir ? 'Ocultar' : 'Ver';
}
function _atualizarInfoDecisoesCusto() {
    var el = document.getElementById('autoDecisoesCusto');
    if (!el) return;
    var mapa = _lerDecisoesCusto();
    var cods = Object.keys(mapa);
    if (!cods.length) { el.style.display = 'none'; return; }
    var fora = cods.filter(function(c) { return mapa[c].acao === 'ignorar'; }).length;
    var usa = cods.length - fora;
    var txt = document.getElementById('autoDecisoesTxt');
    if (txt) txt.textContent = 'Decisões registradas (custo superior ao preço): ' +
        fora + ' produto' + (fora === 1 ? '' : 's') + ' excluído' + (fora === 1 ? '' : 's') + ', ' +
        usa + ' mantido' + (usa === 1 ? '' : 's') + '.';
    var lista = document.getElementById('autoDecisoesLista');
    if (lista) {
        lista.innerHTML = '';
        cods.sort().forEach(function(cod) {
            var d = mapa[cod];
            var linha = document.createElement('div'); linha.className = 'cst-lista-it';
            var sp = document.createElement('span');
            sp.textContent = cod + (d.desc ? ' — ' + d.desc : '') + ' · ' + _textoDecisaoCusto(d);
            var b = document.createElement('button');
            b.className = 'btn btn-s btn-sm'; b.type = 'button'; b.textContent = 'Revogar';
            b.addEventListener('click', function() { _desfazerDecisaoCusto(cod); });
            linha.appendChild(sp); linha.appendChild(b);
            lista.appendChild(linha);
        });
    }
    el.style.display = '';
}
// Diálogo do produto com custo de compra maior que o preço de venda.
// "qtdOutros" = outros produtos na mesma situação ainda sem decisão nesta consulta.
// "depois" recebe { acao:'usar'|'ignorar', escopo:'consulta'|'sempre'|'hoje'|'corrigir', todos:bool }.
// Não fecha clicando fora nem com Esc: a decisão é obrigatória para seguir.
function _modalCustoAcimaPreco(it, qtdOutros, depois) {
    document.querySelectorAll('.modal-ov').forEach(function(old) {
        if (old.parentNode) old.parentNode.removeChild(old);
    });
    function r$(v) { return 'R$' + (Number(v) || 0).toFixed(2).replace('.', ','); }
    function pct(v) { return (Number(v) || 0).toFixed(1).replace('.', ',') + '%'; }
    var custo = Number(it.custoCompra) || 0, preco = Number(it.precoVenda) || 0;
    var dif = custo - preco;
    var margem = preco > 0 ? ((preco - custo) / preco * 100) : 0;

    var ov = document.createElement('div'); ov.className = 'modal-ov';
    var bx = document.createElement('div'); bx.className = 'modal-bx cst-bx';
    bx.setAttribute('role', 'dialog'); bx.setAttribute('aria-modal', 'true');
    var ttl = document.createElement('div'); ttl.className = 'modal-ttl';
    ttl.textContent = '⚠ Custo de compra superior ao preço de venda';
    var prod = document.createElement('div'); prod.className = 'cst-prod';
    prod.textContent = it.codigo + (it.descricao ? ' — ' + it.descricao : '');

    var grid = document.createElement('div'); grid.className = 'cst-grid';
    function linhaGrid(rot, val, neg) {
        var a = document.createElement('span'); a.textContent = rot;
        var b = document.createElement('b'); b.textContent = val; if (neg) b.className = 'cst-neg';
        grid.appendChild(a); grid.appendChild(b);
    }
    linhaGrid('Custo de compra', r$(custo));
    linhaGrid('Valor usado no modo custo (+' + _margemCustoTxt() + '%)', r$(it.preco));
    linhaGrid('Preço de venda atual', r$(preco));
    linhaGrid('Diferença (custo acima do preço)', r$(dif), true);
    linhaGrid('Margem atual (vende com prejuízo)', pct(margem), true);

    var dica = document.createElement('div'); dica.className = 'cst-dica';
    dica.textContent = 'Normalmente é preço desatualizado ou custo lançado errado no ERP. ' +
        'Vale conferir o cadastro do produto.';

    var fechado = false;
    function escolher(acao, escopo) {
        if (fechado) return;
        fechado = true;
        var todos = !!(chk && chk.checked);
        ov.classList.remove('on');
        setTimeout(function() { if (ov.parentNode) ov.parentNode.removeChild(ov); }, 220);
        depois({ acao: acao, escopo: escopo, todos: todos });
    }
    function botao(rotulo, dicaTxt, classe, acao, escopo) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = classe || 'btn btn-s btn-sm';
        b.textContent = rotulo; b.title = dicaTxt;
        b.addEventListener('click', function() { escolher(acao, escopo); });
        return b;
    }
    function grupo(titulo, sub, botoes) {
        var g = document.createElement('div'); g.className = 'cst-grupo';
        var t = document.createElement('div'); t.className = 'cst-grupo-ttl'; t.textContent = titulo;
        var st = document.createElement('div'); st.className = 'cst-grupo-sub'; st.textContent = sub;
        var bs = document.createElement('div'); bs.className = 'cst-btns';
        botoes.forEach(function(b) { bs.appendChild(b); });
        g.appendChild(t); g.appendChild(st); g.appendChild(bs);
        return g;
    }
    var bRecomendado = botao('Até a correção do preço',
        'Fica de fora até o preço (ou o custo) ser corrigido no ERP; depois volta sozinho.',
        'btn btn-p btn-sm', 'ignorar', 'corrigir');
    var gIgnorar = grupo('Excluir o produto da composição (recomendado)',
        'A linha é recalculada sem este produto. Em “Até a correção do preço”, ele é reincluído automaticamente quando o preço for corrigido.',
        [
            botao('Somente nesta consulta', 'Excluído apenas neste processamento.', null, 'ignorar', 'consulta'),
            botao('Até o fim do dia', 'Excluído até as 23h59 de hoje.', null, 'ignorar', 'hoje'),
            bRecomendado
        ]);
    var gUsar = grupo('Manter o produto na composição',
        'O produto entra pelo custo de compra + ' + _margemCustoTxt() + '% (' + r$(it.preco) + ').',
        [
            botao('Somente nesta consulta', 'Mantido apenas neste processamento; o aviso volta na próxima consulta.', null, 'usar', 'consulta'),
            botao('Até alteração de custo ou preço', 'Mantido sem novo aviso enquanto o custo e o preço não mudarem; se mudarem, o aviso volta.', null, 'usar', 'sempre')
        ]);

    var chk = null;
    bx.appendChild(ttl); bx.appendChild(prod); bx.appendChild(grid); bx.appendChild(dica);
    // A opção "fazer o mesmo" vem ANTES dos botões, para ser vista antes do clique.
    if (qtdOutros > 0) {
        var lbl = document.createElement('label'); lbl.className = 'cst-todos';
        chk = document.createElement('input'); chk.type = 'checkbox';
        var sp = document.createElement('span');
        sp.textContent = 'Aplicar a mesma decisão ' + (qtdOutros === 1 ? 'ao outro produto' : 'aos demais ' + qtdOutros + ' produtos') +
            ' com custo superior ao preço nesta consulta';
        lbl.appendChild(chk); lbl.appendChild(sp);
        bx.appendChild(lbl);
    }
    bx.appendChild(gIgnorar); bx.appendChild(gUsar);
    ov.appendChild(bx);
    document.body.appendChild(ov);
    requestAnimationFrame(function() {
        ov.classList.add('on');
        // O foco só entra depois que a janela fica visível (janela oculta não recebe foco).
        try { bRecomendado.focus(); } catch (_) {}
    });
}
// Custo de compra + acréscimo configurado (padrão 10%), em centavos exatos
// (null = item sem custo válido).
function _valorCustoAuto(it) {
    var c = Number(it && it.custo);
    if (!isFinite(c) || c <= 0) return null;
    return Math.round((c * (1 + _margemCustoPct() / 100) + Number.EPSILON) * 100) / 100;
}

// ── Modal de Lista Personalizada: abrir / fechar / salvar ─────────────────────
function abrirListaPersonalizadaModal() {
    var ov = document.getElementById('lpOv');
    var ta = document.getElementById('lpTextarea');
    var st = document.getElementById('lpStatus');
    if (!ov || !ta) return;
    // Repopula o textarea a partir dos dados já salvos (permite reabrir e editar)
    ta.value = _lpDados.map(function(it) {
        return it.estoqueParada != null ? (it.codigo + ', ' + it.estoqueParada) : it.codigo;
    }).join(String.fromCharCode(10));
    if (st) { st.textContent = ''; st.className = 'auto-status'; }
    ov.classList.add('on');
}

function fecharListaPersonalizadaModal() {
    var ov = document.getElementById('lpOv');
    if (ov) ov.classList.remove('on');
    // Se o usuário cancelou (X, "Cancelar" ou clique fora) sem nunca ter salvo
    // uma lista, desmarca o checkbox — não faz sentido ficar "ativo" sem
    // nenhum código configurado.
    if (!_lpDados.length) {
        var chk = document.getElementById('chkListaPersonalizada');
        if (chk && chk.checked) {
            chk.checked = false;
            var lbl = document.getElementById('lpToggleLbl');
            if (lbl) lbl.textContent = 'Usar lista personalizada';
            _atualizarResumoLp();
            // FIX (2026-07-22): toggleListaPersonalizada() desabilita "Reaproveitar
            // código" quando a lista personalizada é ativada (ela tem seu próprio
            // reaproveitamento nativo) — mas esse desmarque aqui é feito direto no
            // DOM, sem passar por toggleListaPersonalizada(), então o "Reaproveitar
            // código" ficava travado desabilitado mesmo depois da lista
            // personalizada voltar a ficar inativa (o usuário cancelando o modal
            // sem salvar nunca re-habilitava o checkbox). Re-sincroniza aqui.
            _sincronizarReaproveitar();
        }
    }
}

// ── Leitura de códigos por foto (lista personalizada) ─────────────────────────
// Tudo roda no navegador, sem internet e sem custo: ocr-digitos.js separa a
// tinta do papel, acha cada número e lê os dígitos com redes neurais próprias
// (ocr-digitos-modelos.js). O resultado é conferido com os códigos do banco.
// Os scripts só são baixados do servidor na primeira vez que o recurso é usado.
//
// Várias fotos de uma vez formam um "lote": são lidas uma por vez, em fila, e a
// pessoa confere uma foto de cada vez. O que ela edita (texto e caixa marcada)
// fica guardado nos próprios objetos dos códigos (c._valor e c._marcado) e a
// lista da tela é sempre remontada a partir deles; por isso trocar de foto não
// perde nada. Só a foto que está na tela fica na memória em tamanho de análise
// (até 2400 px); as outras são abertas de novo quando forem vistas.
//
// Os códigos digitados à mão (corrigidos, não lidos ou acrescentados) são
// registrados em ocr-manual.log, no servidor, só ao clicar em "Adicionar à
// lista". Vão apenas dados (nome e tamanho do arquivo, posição, o que foi lido
// e o que foi digitado): a foto nunca é enviada.
var OCR_MAX_FOTOS = 20;
var OCR_MAX_BYTES = 30 * 1024 * 1024;
var OCR_LADO_ANALISE = 2400;
var OCR_ZOOMS = [1, 1.5, 2, 3, 4];
var OCR_MAX_MANUAIS = 100;
var OCR_LOTE_LOG = 50;
var OCR_MAX_EVENTOS_LOG = 1000;
var OCR_LIMITE_LISTA = 1000;
var _ocr = {
    fotos: [], atual: -1, selecionado: -1, selPendente: -1, lendo: false, seq: 0, ativa: null,
    imagem: null, imagemFoto: null, escala: 1, zoom: 1, zoomEm: 0, marcando: -1,
    banco: null, bancoSet: null, bancoPromessa: null, avisouSemBanco: false,
    pan: null, arrastou: false, animId: 0, animRaf: 0
};
var _ocrScriptsPromessa = null;
var OCR_STATUS_TXT = {
    ok: 'lido com segurança',
    corrigido: 'ajustado pelo estoque',
    duvida: 'confira',
    ilegivel: 'não foi possível ler',
    manual: 'digitado por você'
};
// Cores de cada situação da leitura. O usuário pode trocá-las no botão "Cores"
// do painel das fotos; a escolha fica salva no navegador.
var OCR_CORES_PADRAO = { ok: '#4caf50', corrigido: '#4ea8de', duvida: '#ffd740', lido: '#ffffff', ilegivel: '#ef5350', manual: '#ab47bc' };
var OCR_NOMES_SITUACAO = { manual: 'Digitado por você', ilegivel: 'Não lido', duvida: 'Leitura incerta', lido: 'Lido fora do estoque', corrigido: 'Ajustado pelo estoque', ok: 'Lido com segurança' };
var CHAVE_OCR_CORES = 'est-ocr-cores';
var OCR_FUNDO_LISTA = '#1a2236';
// Só aceita cor no formato #rrggbb: o valor vai para o HTML da tela.
function _ocrCorValida(v) { return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v); }
// Lê as cores salvas. Texto corrompido, chave estranha ou cor inválida ficam
// com o padrão.
function _ocrLerCores(texto) {
    var salvo = null, cores = {};
    try { salvo = JSON.parse(texto); } catch (_) {}
    Object.keys(OCR_CORES_PADRAO).forEach(function(k) {
        cores[k] = salvo && _ocrCorValida(salvo[k]) ? salvo[k].toLowerCase() : OCR_CORES_PADRAO[k];
    });
    return cores;
}
function _ocrRgb(hex) {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
// Cor clara pede contorno preto na foto e número preto na etiqueta.
function _ocrCorClara(hex) {
    var c = _ocrRgb(hex);
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 150;
}
// Distância aproximada entre duas cores, como o olho as percebe.
function _ocrDistancia(a, b) {
    var x = _ocrRgb(a), y = _ocrRgb(b), r = (x[0] + y[0]) / 2;
    var dr = x[0] - y[0], dg = x[1] - y[1], db = x[2] - y[2];
    return Math.sqrt((2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db);
}
// Avisos para cores que se confundem entre si ou somem no fundo escuro.
function _ocrAvisosCores(cores) {
    var chaves = Object.keys(OCR_NOMES_SITUACAO), avisos = [];
    chaves.forEach(function(a, i) {
        if (_ocrDistancia(cores[a], OCR_FUNDO_LISTA) < 150) {
            avisos.push('A cor de "' + OCR_NOMES_SITUACAO[a] + '" quase não aparece no fundo escuro.');
        }
        chaves.slice(i + 1).forEach(function(b) {
            if (_ocrDistancia(cores[a], cores[b]) < 185) {
                avisos.push('As cores de "' + OCR_NOMES_SITUACAO[a] + '" e "' + OCR_NOMES_SITUACAO[b] + '" são parecidas.');
            }
        });
    });
    return avisos;
}
function _ocrHslParaHex(h, s, l) {
    function canal(n) {
        var k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
        var v = Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
        return (v < 16 ? '0' : '') + v.toString(16);
    }
    return '#' + canal(0) + canal(8) + canal(4);
}
// Paleta: uma linha de cinzas (do branco ao preto) e 12 matizes em 5 tons.
function _ocrPaleta() {
    var lista = [], i;
    for (i = 0; i < 12; i++) lista.push(_ocrHslParaHex(0, 0, (11 - i) / 11));
    [0.82, 0.70, 0.55, 0.42, 0.30].forEach(function(l) {
        for (var h = 0; h < 360; h += 30) lista.push(_ocrHslParaHex(h, 0.85, l));
    });
    return lista;
}
var OCR_CORES = (function() {
    var texto = null;
    try { texto = localStorage.getItem(CHAVE_OCR_CORES); } catch (_) {}
    return _ocrLerCores(texto);
})();
var _ocrCorSit = 'ok', _ocrCorRaf = 0;
function _ocrAplicarCores() {
    var bx = document.getElementById('ocrBx');
    if (!bx) return;
    Object.keys(OCR_CORES).forEach(function(k) { bx.style.setProperty('--ocr-' + k, OCR_CORES[k]); });
    bx.style.setProperty('--ocr-fundo-ilegivel', OCR_CORES.ilegivel + '1a');
}
function _ocrSalvarCores() {
    try { localStorage.setItem(CHAVE_OCR_CORES, JSON.stringify(OCR_CORES)); return true; } catch (_) { return false; }
}
function _ocrPintarPainelCores(avisoExtra) {
    var sit = document.getElementById('ocrCoresSit'), pal = document.getElementById('ocrCoresPal');
    var outra = document.getElementById('ocrCorOutra'), av = document.getElementById('ocrCoresAviso');
    if (!sit || !pal || !outra || !av) return;
    if (!sit.firstChild) {
        sit.innerHTML = Object.keys(OCR_NOMES_SITUACAO).map(function(k) {
            return '<button type="button" class="ocr-sit" data-sit="' + k + '" title="' + OCR_NOMES_SITUACAO[k] + '"><i></i><span>' + OCR_NOMES_SITUACAO[k] + '</span></button>';
        }).join('');
        pal.innerHTML = _ocrPaleta().map(function(c) {
            return '<button type="button" class="ocr-am" data-cor="' + c + '" style="background:' + c + '" title="' + c + '" aria-label="Cor ' + c + '"></button>';
        }).join('');
    }
    Array.prototype.forEach.call(sit.children, function(el) {
        var k = el.getAttribute('data-sit');
        el.classList.toggle('on', k === _ocrCorSit);
        el.setAttribute('aria-pressed', k === _ocrCorSit ? 'true' : 'false');
        el.firstChild.style.background = OCR_CORES[k];
    });
    Array.prototype.forEach.call(pal.children, function(el) {
        el.classList.toggle('on', el.getAttribute('data-cor') === OCR_CORES[_ocrCorSit]);
    });
    if (outra.value !== OCR_CORES[_ocrCorSit]) outra.value = OCR_CORES[_ocrCorSit];
    var avisos = _ocrAvisosCores(OCR_CORES);
    if (avisoExtra) avisos.unshift(avisoExtra);
    av.textContent = avisos.join(' ');
}
function _ocrRepintar() {
    _ocrAplicarCores();
    _ocrAtualizarResumo();
    _ocrParaAnimacao();
    _ocrDesenhar();
}
// Troca a cor da situação escolhida. Enquanto o seletor é arrastado, redesenha
// no máximo uma vez por quadro e só salva no fim.
function _ocrEscolherCor(cor, salvar) {
    if (!_ocrCorValida(cor)) return;
    OCR_CORES[_ocrCorSit] = cor.toLowerCase();
    if (!_ocrCorRaf) _ocrCorRaf = requestAnimationFrame(function() { _ocrCorRaf = 0; _ocrRepintar(); });
    var falhou = salvar && !_ocrSalvarCores();
    _ocrPintarPainelCores(falhou ? 'Não foi possível salvar neste navegador: a cor vale até fechar a página.' : '');
}
function _ocrCoresPadrao() {
    OCR_CORES = _ocrLerCores(null);
    var falhou = false;
    try { localStorage.removeItem(CHAVE_OCR_CORES); } catch (_) { falhou = true; }
    _ocrRepintar();
    _ocrPintarPainelCores(falhou ? 'Não foi possível salvar neste navegador.' : '');
}
function _ocrMostrarCores(abrir) {
    var p = document.getElementById('ocrCores'), b = document.getElementById('ocrCoresBtn');
    if (!p || !b) return;
    // O foco que estava na paleta volta ao botão, para o Ctrl+V continuar colando fotos.
    var devolver = !abrir && p.contains(document.activeElement);
    p.hidden = !abrir;
    if (devolver) { try { b.focus(); } catch (_) {} }
    b.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    if (abrir) _ocrPintarPainelCores('');
}
function _ocrCliqueCores(ev) {
    var el = ev.target.closest('button[data-sit], button[data-cor]');
    if (!el) return;
    if (el.hasAttribute('data-sit')) { _ocrCorSit = el.getAttribute('data-sit'); _ocrPintarPainelCores(''); return; }
    _ocrEscolherCor(el.getAttribute('data-cor'), true);
}
// Com a paleta aberta, Esc fecha só a paleta.
document.addEventListener('keydown', function(e) {
    var p = document.getElementById('ocrCores');
    if (e.key === 'Escape' && p && !p.hidden) { _ocrMostrarCores(false); e.stopPropagation(); }
}, true);
// Categoria de um código na tela. "lido" é a leitura com boa confiança de um
// código que não está no estoque; "duvida" é a leitura incerta.
function _ocrCategoria(c) {
    if (c.manual) return 'manual';
    return c.status === 'duvida' && c.foraDoEstoque ? 'lido' : c.status;
}
// Ordem da lista: digitados à mão, não lidos, leitura incerta, lidos fora do
// estoque, ajustados pelo estoque e lidos com segurança.
var OCR_PESO = { manual: 0, ilegivel: 1, duvida: 2, lido: 3, corrigido: 4, ok: 5 };
function _ocrPeso(c) {
    var p = OCR_PESO[_ocrCategoria(c)];
    return p == null ? OCR_PESO.duvida : p;
}

function _ocrPlural(n, sing, plur) { return n + ' ' + (n === 1 ? sing : plur); }
function _ocrSemZeros(c) { return String(c == null ? '' : c).replace(/^0+(?=.)/, ''); }
function _ocrSoDigitos(t) {
    var s = String(t || ''), out = '';
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); if (c >= 48 && c <= 57) out += s.charAt(i); }
    return out;
}
function _ocrCarregarScript(url) {
    return new Promise(function(resolve, reject) {
        var sc = document.createElement('script'), fim = false;
        var t = setTimeout(function() { if (fim) return; fim = true; reject(new Error('Tempo esgotado ao carregar ' + url)); }, 20000);
        sc.src = url; sc.async = true;
        sc.onload = function() { if (fim) return; fim = true; clearTimeout(t); resolve(); };
        sc.onerror = function() { if (fim) return; fim = true; clearTimeout(t); reject(new Error('Não foi possível carregar ' + url)); };
        document.head.appendChild(sc);
    });
}
function _ocrGarantirLeitor() {
    if (window.OcrDigitos && typeof OCR_DIGITOS_MODELOS !== 'undefined') return Promise.resolve();
    if (!_ocrScriptsPromessa) {
        _ocrScriptsPromessa = _ocrCarregarScript('/ocr/ocr-digitos-modelos.js')
            .then(function() { return _ocrCarregarScript('/ocr/ocr-digitos.js'); })
            .catch(function(e) { _ocrScriptsPromessa = null; throw e; });
    }
    return _ocrScriptsPromessa;
}

// ── Entrada das fotos (escolher, colar ou arrastar; uma ou várias) ───────────
function _ocrEscolherFoto() {
    var inp = document.getElementById('ocrArquivo');
    if (inp) inp.click();
}
function _ocrArquivoEscolhido(inp) {
    var arqs = inp && inp.files ? Array.prototype.slice.call(inp.files) : [];
    if (inp) inp.value = '';
    if (arqs.length) _ocrAdicionarArquivos(arqs);
}
function _ocrNomeFoto(f) {
    var n = String(f && f.name ? f.name : 'foto');
    return n.length > 80 ? n.slice(0, 77) + '...' : n;
}
// Inclui as fotos no lote. Com a tela de revisão aberta, as fotos novas entram
// no fim do lote atual; com ela fechada, começa um lote novo. Tudo o que não
// entra (não é imagem, passa de 30 MB, repetida, além do limite) é avisado.
function _ocrAdicionarArquivos(arqs) {
    var rec = { naoImagem: 0, grande: 0, repetida: 0, excesso: 0 };
    var aberto = _ocrModalAberto();
    if (!aberto) _ocrReiniciarLote();
    var usadas = {}, novas = [];
    _ocr.fotos.forEach(function(f) { usadas[f.chave] = true; });
    arqs.forEach(function(f) {
        if (!f) return;
        if ((f.type && f.type.indexOf('image/') !== 0) || !f.size) { rec.naoImagem++; return; }
        if (f.size > OCR_MAX_BYTES) { rec.grande++; return; }
        var chave = [f.name || '', f.size, f.lastModified || 0].join('|');
        if (usadas[chave]) { rec.repetida++; return; }
        if (_ocr.fotos.length + novas.length >= OCR_MAX_FOTOS) { rec.excesso++; return; }
        usadas[chave] = true;
        novas.push({ arquivo: f, chave: chave, nome: _ocrNomeFoto(f), tamanho: f.size, largura: 0, altura: 0,
                     largAnalise: 0, altAnalise: 0, estado: 'fila', erro: '', dica: '', progresso: '',
                     codigos: [], detectados: 0, promessaImagem: null });
    });
    var avisos = [];
    if (rec.naoImagem) avisos.push(rec.naoImagem === 1 ? '1 arquivo não é uma imagem (ou está vazio)' : rec.naoImagem + ' arquivos não são imagens (ou estão vazios)');
    if (rec.grande) avisos.push(rec.grande === 1 ? '1 foto passa de 30 MB' : rec.grande + ' fotos passam de 30 MB');
    if (rec.repetida) avisos.push(rec.repetida === 1 ? '1 foto repetida' : rec.repetida + ' fotos repetidas');
    if (rec.excesso) avisos.push((rec.excesso === 1 ? '1 foto' : rec.excesso + ' fotos') + ' além do limite de ' + OCR_MAX_FOTOS + ' por vez');
    var totalRec = rec.naoImagem + rec.grande + rec.repetida + rec.excesso;
    if (avisos.length) toast((totalRec === 1 ? 'Ficou de fora da leitura: ' : 'Ficaram de fora da leitura: ') + avisos.join('; ') + '.', 6000);
    if (!novas.length) return;
    _ocr.fotos = _ocr.fotos.concat(novas);
    if (_ocr.atual < 0) _ocr.atual = 0;
    _ocrAbrirModal();
    _ocrAtualizarTudo();
    if (!aberto || novas.length === _ocr.fotos.length) _ocrMostrarFotoAtual();
    _ocrProximaDaFila();
}

// ── Janela de revisão: abrir, fechar e zerar o lote ──────────────────────────
function _ocrModalAberto() {
    var ov = document.getElementById('ocrOv');
    return !!(ov && ov.classList.contains('on'));
}
function _ocrAbrirModal() {
    var ov = document.getElementById('ocrOv');
    if (ov) ov.classList.add('on');
    _ocrAplicarCores();
    var bx = document.getElementById('ocrBx');
    // Foco na janela: assim Ctrl+V cola mais fotos direto nela.
    try { if (bx && !(document.activeElement && bx.contains(document.activeElement))) bx.focus(); } catch (e) {}
}
function _ocrParaAnimacao() {
    _ocr.animId = (_ocr.animId || 0) + 1;
    if (_ocr.animRaf) { cancelAnimationFrame(_ocr.animRaf); _ocr.animRaf = 0; }
}
function _ocrLimparCanvas() {
    var cv = document.getElementById('ocrCanvas');
    if (!cv) return;
    cv.style.width = '';
    cv.width = 10; cv.height = 10;
}
function _ocrReiniciarLote() {
    _ocr.seq++;                                   // resultados atrasados da fila antiga são ignorados
    _ocrParaAnimacao();
    _ocr.fotos = []; _ocr.atual = -1; _ocr.selecionado = -1; _ocr.selPendente = -1; _ocr.lendo = false;
    _ocr.imagem = null; _ocr.imagemFoto = null; _ocr.zoom = 1; _ocr.marcando = -1;
    _ocr.pan = null; _ocr.arrastou = false;
    _ocr.banco = null; _ocr.bancoSet = null; _ocr.bancoPromessa = null; _ocr.avisouSemBanco = false;
    _ocrLimparCanvas();
}
function _ocrFechar() {
    var ov = document.getElementById('ocrOv');
    if (ov) ov.classList.remove('on');
    _ocrMostrarCores(false);
    _ocrReiniciarLote();
    var lista = document.getElementById('ocrLista');
    if (lista) lista.innerHTML = '';
    // O foco volta ao campo da lista (a janela de revisão some e o foco ficaria perdido).
    try {
        var lpOv = document.getElementById('lpOv'), ta = document.getElementById('lpTextarea');
        if (ta && lpOv && lpOv.classList.contains('on')) ta.focus();
    } catch (e) {}
}
function _ocrFotoAtual() { return _ocr.fotos[_ocr.atual] || null; }
function _ocrEmLeitura() {
    for (var i = 0; i < _ocr.fotos.length; i++) {
        if (_ocr.fotos[i].estado === 'fila' || _ocr.fotos[i].estado === 'lendo') return true;
    }
    return false;
}

// ── Abrir a imagem e ler (uma foto por vez, cedendo a vez à tela) ────────────
// "rotacao" (0, 90, 180 ou 270 graus, sentido horário) põe em pé a folha que o
// leitor encontrou deitada ou de cabeça para baixo.
function _ocrDecodificar(arquivo, rotacao) {
    return new Promise(function(resolve, reject) {
        var url, im = new Image();
        try { url = URL.createObjectURL(arquivo); } catch (e) { reject(e); return; }
        im.onload = function() {
            URL.revokeObjectURL(url);
            try {
                var iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
                if (!iw || !ih) { var v = new Error('A imagem está vazia.'); v.decodificacao = true; reject(v); return; }
                var esc = Math.min(1, OCR_LADO_ANALISE / Math.max(iw, ih));
                var w = Math.max(1, Math.round(iw * esc)), h = Math.max(1, Math.round(ih * esc));
                var deLado = rotacao === 90 || rotacao === 270;
                var cv = document.createElement('canvas'); cv.width = deLado ? h : w; cv.height = deLado ? w : h;
                var cx = cv.getContext('2d');
                if (!cx) { var v2 = new Error('O navegador não conseguiu preparar a imagem.'); v2.decodificacao = true; reject(v2); return; }
                if (rotacao) {
                    cx.translate(cv.width / 2, cv.height / 2);
                    cx.rotate(rotacao * Math.PI / 180);
                    cx.drawImage(im, -w / 2, -h / 2, w, h);
                } else {
                    cx.drawImage(im, 0, 0, w, h);
                }
                cv.origW = deLado ? ih : iw; cv.origH = deLado ? iw : ih;
                resolve(cv);
            } catch (e) { e.decodificacao = true; reject(e); }
        };
        im.onerror = function() {
            URL.revokeObjectURL(url);
            var e = new Error('Não foi possível abrir esta imagem.');
            e.decodificacao = true;
            reject(e);
        };
        im.src = url;
    });
}
// Devolve a foto em tamanho de análise. Só a foto que está na tela fica guardada.
function _ocrObterImagem(foto) {
    if (_ocr.imagemFoto === foto && _ocr.imagem) return Promise.resolve(_ocr.imagem);
    if (!foto.promessaImagem) {
        var giro = foto.rotacao || 0;
        foto.promessaImagem = _ocrDecodificar(foto.arquivo, giro).then(function(cv) {
            // A leitura girou a folha enquanto a imagem era preparada: prepara de novo.
            if ((foto.rotacao || 0) !== giro) return _ocrObterImagem(foto);
            foto.promessaImagem = null;
            foto.largura = cv.origW; foto.altura = cv.origH;
            foto.largAnalise = cv.width; foto.altAnalise = cv.height;
            if (_ocrFotoAtual() === foto) { _ocr.imagem = cv; _ocr.imagemFoto = foto; }
            return cv;
        }, function(e) { foto.promessaImagem = null; throw e; });
    }
    return foto.promessaImagem;
}
function _ocrBuscarComPrazo(url, ms) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var t = setTimeout(function() { try { if (ctl) ctl.abort(); } catch (e) {} }, ms);
    return apiFetch(url, ctl ? { signal: ctl.signal } : {}).then(function(d) { clearTimeout(t); return d; });
}
// A lista de códigos do banco é buscada uma vez por lote.
function _ocrCodigosDoBanco() {
    if (!_ocr.bancoPromessa) {
        var seq = _ocr.seq;
        _ocr.bancoPromessa = _ocrBuscarComPrazo('/api/codigos', 15000).then(function(d) {
            var l = d && Array.isArray(d.codigos) && d.codigos.length ? d.codigos : null;
            if (seq === _ocr.seq) {
                _ocr.banco = l; _ocr.bancoSet = null;
                if (l) {
                    var s = {};
                    l.forEach(function(c) { s[_ocrSemZeros(c)] = true; });
                    _ocr.bancoSet = s;
                } else if (!_ocr.avisouSemBanco) {
                    _ocr.avisouSemBanco = true;
                    toast('Sem a lista de códigos do banco: a leitura não será conferida com o estoque.', 5000);
                }
            }
            return l;
        });
    }
    return _ocr.bancoPromessa;
}
function _ocrProximaDaFila() {
    if (_ocr.lendo) return;
    var seq = _ocr.seq, foto = null;
    for (var i = 0; i < _ocr.fotos.length; i++) {
        if (_ocr.fotos[i].estado === 'fila') { foto = _ocr.fotos[i]; break; }
    }
    if (!foto) { _ocrAtualizarTudo(); return; }
    _ocr.lendo = true; foto.estado = 'lendo'; foto.progresso = 'Preparando a imagem... 0%';
    _ocrAtualizarTudo();
    var minha = (_ocr.ativa || Promise.resolve()).then(function() {
        if (seq !== _ocr.seq) return null;
        return Promise.all([_ocrGarantirLeitor(), _ocrCodigosDoBanco(), _ocrObterImagem(foto)]);
    }).then(function(r) {
        if (!r || seq !== _ocr.seq) return null;
        var cv = r[2];
        var dados = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height);
        return window.OcrDigitos.lerImagem(dados, {
            codigosExistentes: r[1],
            aoProgredir: function(fr, txt) {
                // Lote cancelado ou trocado: interrompe a leitura (o leitor recusa a promessa).
                if (seq !== _ocr.seq) throw new Error('Leitura cancelada.');
                foto.progresso = txt + ' ' + Math.round(fr * 100) + '%';
                _ocrAtualizarStatus();
            }
        });
    }).then(function(res) {
        if (!res || seq !== _ocr.seq) return;
        // Ordem da revisão: primeiro o que precisa da pessoa (ver OCR_PESO); dentro
        // de cada grupo, a ordem da folha. A numeração na foto segue esta ordem.
        var lista = Array.isArray(res.codigos) ? res.codigos : [];
        var cods = lista.map(function(c, i) { c._ordemFolha = i; return c; }).sort(function(a, b) {
            var d = _ocrPeso(a) - _ocrPeso(b);
            return d || a._ordemFolha - b._ordemFolha;
        });
        cods.forEach(function(c) {
            var b = c.caixa;
            if (!b || !isFinite(b.x) || !isFinite(b.y) || !isFinite(b.w) || !isFinite(b.h)) c.caixa = null;
            if (!OCR_STATUS_TXT[c.status] || c.status === 'manual') c.status = 'duvida';
            c.manual = false;
            c._lido = _ocrSoDigitos(c.texto);
            c._valor = c.status === 'ilegivel' ? '' : String(c.texto == null ? '' : c.texto);
            c._marcado = c.status !== 'ilegivel';
        });
        foto.codigos = cods; foto.detectados = cods.length; foto.estado = 'pronta';
        // Folha lida girada: a imagem é preparada de novo na mesma posição das marcas.
        if (res.rotacao) {
            foto.rotacao = ((foto.rotacao || 0) + res.rotacao) % 360;
            foto.promessaImagem = null;
            if (_ocr.imagemFoto === foto) { _ocr.imagem = null; _ocr.imagemFoto = null; _ocr.zoom = 1; }
        }
    }).catch(function(e) {
        if (seq !== _ocr.seq) return;
        foto.estado = 'erro';
        foto.erro = (e && e.decodificacao ? '' : 'Falha na leitura: ') + (e && e.message ? e.message : String(e));
        foto.dica = e && e.decodificacao
            ? 'Envie em JPG ou PNG (fotos HEIC do iPhone precisam ser convertidas).'
            : 'Verifique se os arquivos ocr-digitos.js e ocr-digitos-modelos.js estão na pasta do sistema.';
    });
    _ocr.ativa = minha;
    minha.then(function() {
        if (seq !== _ocr.seq) return;
        foto.progresso = ''; _ocr.lendo = false;
        _ocrAtualizarTudo();
        if (foto === _ocrFotoAtual()) _ocrMostrarFotoAtual();
        setTimeout(function() { if (seq === _ocr.seq) _ocrProximaDaFila(); }, 30);
    });
}

// ── Mostrar a foto atual e navegar entre as fotos ────────────────────────────
function _ocrMostrarFotoAtual() {
    _ocrParaAnimacao();
    var f = _ocrFotoAtual();
    _ocrMontarLista();
    _ocrAtualizarTudo();
    if (!f || f.estado === 'erro') {
        _ocr.imagem = null; _ocr.imagemFoto = null; _ocr.zoom = 1; _ocr.marcando = -1;
        _ocrLimparCanvas();
        _ocrAtualizarZoomUI();
        return;
    }
    _ocrAtualizarZoomUI();
    var seq = _ocr.seq;
    _ocrObterImagem(f).then(function() {
        if (seq !== _ocr.seq || f !== _ocrFotoAtual()) return;
        _ocrDesenhar();
        _ocrAtualizarZoomUI();
        var s = _ocr.selPendente;
        if (s >= 0 && f.estado === 'pronta' && f.codigos[s]) { _ocr.selPendente = -1; _ocrSelecionar(s, false); }
    }, function() {
        if (seq !== _ocr.seq || f !== _ocrFotoAtual()) return;
        _ocrDefinirStatus('Não foi possível exibir esta foto.', true);
    });
}
function _ocrIrParaFoto(i, sel) {
    if (typeof i !== 'number' || isNaN(i) || i < 0 || i >= _ocr.fotos.length) return;
    if (i === _ocr.atual) { if (sel != null && sel >= 0) _ocrSelecionar(sel, false); return; }
    _ocr.atual = i; _ocr.imagem = null; _ocr.imagemFoto = null;
    _ocr.zoom = 1; _ocr.marcando = -1; _ocr.selecionado = -1;
    _ocr.selPendente = sel != null && sel >= 0 ? sel : -1;
    var wrap = document.getElementById('ocrImgWrap');
    if (wrap) { wrap.scrollTop = 0; wrap.scrollLeft = 0; }
    _ocrMostrarFotoAtual();
    // Trocou de foto: a lista volta ao começo (os itens que pedem atenção).
    var lista = document.getElementById('ocrLista');
    if (lista) lista.scrollTop = 0;
}

// ── Desenho da foto, zoom e arrastar ─────────────────────────────────────────
function _ocrDesenhar() {
    var cv = document.getElementById('ocrCanvas'), src = _ocr.imagem, wrap = document.getElementById('ocrImgWrap');
    if (!cv || !src || !wrap) return;
    // Largura de exibição: 100% da janela, ou N vezes isso quando há zoom. O
    // desenho é refeito em resolução maior (até o tamanho da foto analisada),
    // para o zoom mostrar detalhe e não só esticar os pixels.
    cv.style.width = _ocr.zoom > 1 ? Math.round(wrap.clientWidth * _ocr.zoom) + 'px' : '';
    var cssW = (wrap.clientWidth || 0) * _ocr.zoom, dpr = window.devicePixelRatio || 1;
    var LARG = Math.min(src.width, Math.max(1600, Math.round(cssW * dpr))), esc = LARG / src.width;
    var ALT = Math.max(1, Math.round(src.height * esc));
    if (cv.width !== LARG) cv.width = LARG;
    if (cv.height !== ALT) cv.height = ALT;
    _ocr.escala = esc;
    var cx = cv.getContext('2d');
    cx.clearRect(0, 0, cv.width, cv.height);
    cx.drawImage(src, 0, 0, cv.width, cv.height);
    var f = _ocrFotoAtual();
    if (!f || f.estado !== 'pronta') return;
    f.codigos.forEach(function(c, i) {
        var b = c.caixa;
        if (!b) return;                                   // código digitado sem marca na foto
        var x = b.x * esc, y = b.y * esc, w = b.w * esc, h = b.h * esc;
        var sel = i === _ocr.selecionado;
        cx.strokeStyle = OCR_CORES[_ocrCategoria(c)] || '#999';
        cx.lineWidth = sel ? 4 : (c.status === 'ilegivel' ? 3 : 2);
        if (c.status === 'ilegivel') {
            // Circula o que não foi lido, para a pessoa achar fácil na foto.
            cx.beginPath();
            cx.ellipse(x + w / 2, y + h / 2, w / 2 + 10, h / 2 + 10, 0, 0, Math.PI * 2);
            if (_ocrCorClara(OCR_CORES.ilegivel)) {       // cor clara some no papel
                cx.strokeStyle = '#000000';
                cx.lineWidth += 3;
                cx.stroke();
                cx.strokeStyle = OCR_CORES.ilegivel;
                cx.lineWidth -= 3;
            }
            cx.stroke();
        } else {
            // Cor clara some no papel: leva um contorno preto por baixo.
            var corSit = OCR_CORES[_ocrCategoria(c)];
            if (corSit && _ocrCorClara(corSit)) {
                var larg = cx.lineWidth;
                cx.strokeStyle = '#000000';
                cx.lineWidth = larg + 3;
                cx.strokeRect(x - 2, y - 2, w + 4, h + 4);
                cx.strokeStyle = corSit;
                cx.lineWidth = larg;
            }
            cx.strokeRect(x - 2, y - 2, w + 4, h + 4);
        }
        // Etiqueta numerada (mesmo número da lista ao lado), para a pessoa se
        // localizar na foto: fundo na cor do status, número branco
        // (preto quando a cor é clara).
        var rotulo = String(i + 1);
        var fonte = Math.max(12, Math.min(22, Math.round(h * 0.55)));
        cx.font = 'bold ' + fonte + 'px sans-serif';
        var lw = cx.measureText(rotulo).width + 8, lh = fonte + 4;
        var ex = Math.max(0, x - 4), ey = Math.max(0, y - lh - 4);
        cx.fillStyle = OCR_CORES[_ocrCategoria(c)] || '#999';
        cx.fillRect(ex, ey, lw, lh);
        var claro = _ocrCorClara(OCR_CORES[_ocrCategoria(c)] || '#999999');
        if (sel || claro) { cx.strokeStyle = claro ? '#000000' : '#ffffff'; cx.lineWidth = sel && claro ? 4 : 2; cx.strokeRect(ex, ey, lw, lh); }
        cx.fillStyle = claro ? '#000000' : '#ffffff';
        cx.textBaseline = 'top';
        cx.fillText(rotulo, ex + 4, ey + 2);
        cx.textBaseline = 'alphabetic';
    });
}
function _ocrZoomSeguinte(dir) {
    var z = _ocr.zoom, i;
    if (dir > 0) {
        for (i = 0; i < OCR_ZOOMS.length; i++) { if (OCR_ZOOMS[i] > z + 0.001) return OCR_ZOOMS[i]; }
        return OCR_ZOOMS[OCR_ZOOMS.length - 1];
    }
    for (i = OCR_ZOOMS.length - 1; i >= 0; i--) { if (OCR_ZOOMS[i] < z - 0.001) return OCR_ZOOMS[i]; }
    return OCR_ZOOMS[0];
}
// Muda o zoom mantendo parado o ponto (ax, ay), em pixels dentro da janela da
// foto; sem ponto, mantém o centro.
function _ocrZoomPara(novo, ax, ay) {
    var wrap = document.getElementById('ocrImgWrap'), cv = document.getElementById('ocrCanvas');
    if (!wrap || !cv || !_ocr.imagem) return;
    novo = Math.max(OCR_ZOOMS[0], Math.min(OCR_ZOOMS[OCR_ZOOMS.length - 1], novo));
    if (Math.abs(novo - _ocr.zoom) < 0.001) return;
    if (ax == null) ax = wrap.clientWidth / 2;
    if (ay == null) ay = wrap.clientHeight / 2;
    var fx = cv.clientWidth ? (wrap.scrollLeft + ax) / cv.clientWidth : 0.5;
    var fy = cv.clientHeight ? (wrap.scrollTop + ay) / cv.clientHeight : 0.5;
    _ocr.zoom = novo;
    _ocrParaAnimacao();
    _ocrDesenhar();
    wrap.scrollLeft = fx * cv.clientWidth - ax;
    wrap.scrollTop = fy * cv.clientHeight - ay;
    _ocrAtualizarZoomUI();
}
function _ocrZoomPasso(dir) { _ocrZoomPara(_ocrZoomSeguinte(dir)); }
function _ocrAtualizarZoomUI() {
    var tx = document.getElementById('ocrZoomTxt');
    if (tx) tx.textContent = Math.round(_ocr.zoom * 100) + '%';
    var tem = !!_ocr.imagem;
    var m = document.getElementById('ocrZoomMenos'), p = document.getElementById('ocrZoomMais'), a = document.getElementById('ocrZoomAjustar');
    if (m) m.disabled = !tem || _ocr.zoom <= OCR_ZOOMS[0] + 0.001;
    if (p) p.disabled = !tem || _ocr.zoom >= OCR_ZOOMS[OCR_ZOOMS.length - 1] - 0.001;
    if (a) a.disabled = !tem || _ocr.zoom <= OCR_ZOOMS[0] + 0.001;
    var wrap = document.getElementById('ocrImgWrap');
    if (wrap) { wrap.classList.toggle('zoom', _ocr.zoom > 1); wrap.classList.toggle('marcando', _ocr.marcando >= 0); }
}
// Ponto da foto (em pixels da imagem analisada) sob um clique do mouse.
function _ocrPontoNaFoto(ev) {
    var cv = document.getElementById('ocrCanvas'), src = _ocr.imagem;
    if (!cv || !src || !_ocr.escala) return null;
    var r = cv.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    var px = (ev.clientX - r.left) / r.width * cv.width / _ocr.escala;
    var py = (ev.clientY - r.top) / r.height * cv.height / _ocr.escala;
    if (px < 0 || py < 0 || px > src.width || py > src.height) return null;
    return { x: px, y: py };
}
function _ocrCodigoEm(f, p) {
    for (var i = f.codigos.length - 1; i >= 0; i--) {
        var b = f.codigos[i].caixa;
        if (b && p.x >= b.x - 6 && p.x <= b.x + b.w + 6 && p.y >= b.y - 6 && p.y <= b.y + b.h + 6) return i;
    }
    return -1;
}

// ── Lista de códigos da foto atual ───────────────────────────────────────────
function _ocrTextoStatus(c) {
    if (c.manual) return OCR_STATUS_TXT.manual + (c.caixa ? ' (marcado na foto)' : '');
    var cat = _ocrCategoria(c);
    if (cat === 'lido') return 'confira: lido, mas não está no estoque';
    if (cat === 'duvida') return 'confira: leitura incerta';
    return OCR_STATUS_TXT[c.status] + (c.status === 'corrigido' && c.alternativas && c.alternativas[0] ? ' (lido ' + c.alternativas[0] + ')' : '');
}
function _ocrCriarLinha(c, i) {
    var linha = document.createElement('label');
    linha.className = 'ocr-it ' + _ocrCategoria(c);
    linha.setAttribute('data-i', String(i));
    var chk = document.createElement('input');
    chk.type = 'checkbox'; chk.checked = !!c._marcado; chk.className = 'ocr-chk';
    var n = document.createElement('span'); n.className = 'ocr-n'; n.textContent = String(i + 1);
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = c.manual ? 'ocr-inp ocr-manual' : 'ocr-inp'; inp.inputMode = 'numeric';
    inp.setAttribute('data-origem', c.manual ? 'manual' : 'leitor');
    inp.value = c._valor;
    inp.placeholder = c.manual || c.status === 'ilegivel' ? 'digite' : '';
    var stx = document.createElement('span'); stx.className = 'ocr-st';
    stx.textContent = _ocrTextoStatus(c);
    stx.title = stx.textContent;
    inp.addEventListener('focus', function() { _ocrSelecionar(i, false); });
    inp.addEventListener('click', function(ev) { ev.stopPropagation(); _ocrSelecionar(i, false); });
    inp.addEventListener('input', function() {
        c._valor = inp.value;
        if (_ocrSoDigitos(inp.value)) { c._marcado = true; chk.checked = true; }
        _ocrAtualizarResumo(); _ocrAtualizarBotoes();
    });
    chk.addEventListener('change', function() { c._marcado = chk.checked; _ocrAtualizarResumo(); });
    linha.addEventListener('click', function() { _ocrSelecionar(i, false); });
    linha.appendChild(chk); linha.appendChild(n); linha.appendChild(inp); linha.appendChild(stx);
    if (c.manual) {
        var bm = document.createElement('button');
        bm.type = 'button'; bm.className = 'ocr-bt ocr-marcar' + (_ocr.marcando === i ? ' on' : '');
        bm.textContent = 'Marcar';
        bm.title = 'Clique aqui e depois na foto, no lugar onde está este código. A posição fica registrada no log.';
        bm.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); _ocrMarcar(i); });
        var br = document.createElement('button');
        br.type = 'button'; br.className = 'ocr-bt';
        br.textContent = '×'; br.title = 'Remover este código digitado'; br.setAttribute('aria-label', 'Remover este código digitado');
        br.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); _ocrRemoverManual(i); });
        linha.appendChild(bm); linha.appendChild(br);
    }
    return linha;
}
function _ocrMontarLista() {
    var lista = document.getElementById('ocrLista'), f = _ocrFotoAtual();
    if (!lista) return;
    lista.innerHTML = '';
    if (!f || f.estado !== 'pronta') return;
    // Os digitados à mão vêm antes; o número de cada linha continua o da foto.
    f.codigos.map(function(c, i) { return i; }).sort(function(a, b) {
        return (f.codigos[b].manual ? 1 : 0) - (f.codigos[a].manual ? 1 : 0) || a - b;
    }).forEach(function(i) {
        var linha = _ocrCriarLinha(f.codigos[i], i);
        if (i === _ocr.selecionado) linha.classList.add('sel');
        lista.appendChild(linha);
    });
}
function _ocrContar(f) {
    var cont = { ok: 0, corrigido: 0, duvida: 0, lido: 0, ilegivel: 0, manual: 0 };
    f.codigos.forEach(function(c) { var cat = _ocrCategoria(c); cont[cat] = (cont[cat] || 0) + 1; });
    return cont;
}
function _ocrMarcadosNoLote() {
    var n = 0;
    _ocr.fotos.forEach(function(f) {
        if (f.estado !== 'pronta') return;
        f.codigos.forEach(function(c) { if (c._marcado && _ocrSoDigitos(c._valor)) n++; });
    });
    return n;
}
function _ocrAtualizarResumo() {
    var el = document.getElementById('ocrResumo'), f = _ocrFotoAtual(), n = _ocr.fotos.length;
    if (!el) return;
    if (!f) { el.textContent = 'Preparando a leitura...'; return; }
    var pre = n > 1 ? 'Foto ' + (_ocr.atual + 1) + ' de ' + n + ': ' : '';
    // Depois de "Foto N de M:" a frase segue em minúscula; sozinha, começa com maiúscula.
    function frase(t) { return pre ? pre + t : t.charAt(0).toUpperCase() + t.slice(1); }
    if (f.estado === 'fila') { el.textContent = frase('esta foto está na fila para a leitura.'); return; }
    if (f.estado === 'lendo') { el.textContent = frase('lendo a foto...'); return; }
    if (f.estado === 'erro') { el.textContent = frase('não foi possível ler esta foto. ') + f.dica; return; }
    var cont = _ocrContar(f), det = cont.ok + cont.corrigido + cont.duvida + cont.lido + cont.ilegivel;
    el.innerHTML = pre + '<b>' + det + '</b> código' + (det === 1 ? '' : 's') + ' encontrado' + (det === 1 ? '' : 's') + ': ' +
        '<span style="color:' + OCR_CORES.ok + '">' + cont.ok + ' lido' + (cont.ok === 1 ? '' : 's') + ' com segurança</span>, ' +
        '<span style="color:' + OCR_CORES.corrigido + '">' + cont.corrigido + ' ajustado' + (cont.corrigido === 1 ? '' : 's') + ' pelo estoque</span>, ' +
        '<span style="color:' + OCR_CORES.duvida + '">' + cont.duvida + ' com leitura incerta</span>, ' +
        '<span style="color:' + OCR_CORES.lido + '">' + cont.lido + ' lido' + (cont.lido === 1 ? '' : 's') + ' fora do estoque</span> e ' +
        '<span style="color:' + OCR_CORES.ilegivel + '">' + cont.ilegivel + ' não lido' + (cont.ilegivel === 1 ? '' : 's') + '</span>.' +
        (cont.manual ? ' Mais <span style="color:' + OCR_CORES.manual + '">' + cont.manual + ' digitado' + (cont.manual === 1 ? '' : 's') + ' por você</span>.' : '') +
        (cont.ilegivel ? ' Os não lidos estão <b>circulados</b> na foto: digite-os na lista ao lado.' : '') +
        ' Clique num código para vê-lo na foto.' +
        (_ocr.banco ? ' Conferido com ' + _ocrPlural(_ocr.banco.length, 'código', 'códigos') + ' do estoque.'
                    : ' Sem a lista de códigos do banco: nada foi conferido com o estoque.') +
        (n > 1 ? ' Marcados para adicionar em todas as fotos: <b>' + _ocrMarcadosNoLote() + '</b>.' : '');
}
function _ocrDefinirStatus(txt, erro) {
    var st = document.getElementById('ocrStatus');
    if (!st) return;
    st.textContent = txt || '';
    st.className = erro ? 'auto-status er' : 'auto-status';
}
function _ocrAtualizarStatus() {
    var f = _ocrFotoAtual(), n = _ocr.fotos.length, lendoF = null, idx = -1;
    for (var i = 0; i < n; i++) { if (_ocr.fotos[i].estado === 'lendo') { lendoF = _ocr.fotos[i]; idx = i; break; } }
    if (_ocr.marcando >= 0) {
        _ocrDefinirStatus('Clique na foto, no lugar onde está o código nº ' + (_ocr.marcando + 1) + '. Clique em "Marcar" de novo para cancelar.', false);
    } else if (lendoF) {
        _ocrDefinirStatus((n > 1 ? 'Lendo a foto ' + (idx + 1) + ' de ' + n + ': ' : 'Lendo a foto: ') + (lendoF.progresso || ''), false);
    } else if (f && f.estado === 'erro') {
        _ocrDefinirStatus(f.erro, true);
    } else if (f && f.estado === 'pronta' && !f.codigos.length) {
        _ocrDefinirStatus('Nenhum código encontrado nesta foto. Tente uma foto mais nítida, de frente e bem iluminada, ou use "+ Código manual".', true);
    } else {
        _ocrDefinirStatus('', false);
    }
}
function _ocrDescricaoFoto(f) {
    if (f.estado === 'fila') return 'na fila';
    if (f.estado === 'lendo') return 'lendo...';
    if (f.estado === 'erro') return 'não foi possível ler';
    var det = 0, conf = 0, fora = 0;
    f.codigos.forEach(function(c) {
        if (c.manual) return;
        det++;
        var cat = _ocrCategoria(c);
        if (cat === 'duvida' || cat === 'ilegivel') conf++;
        else if (cat === 'lido') fora++;
    });
    var man = f.codigos.length - det;
    return _ocrPlural(det, 'código', 'códigos') + (conf ? ', ' + conf + ' para conferir' : '') +
        (fora ? ', ' + fora + ' fora do estoque' : '') +
        (man ? ', ' + man + ' digitado' + (man === 1 ? '' : 's') : '');
}
function _ocrAtualizarCabecalho() {
    var nav = document.getElementById('ocrNav'), sel = document.getElementById('ocrFotoSel'), n = _ocr.fotos.length;
    if (nav) nav.hidden = n <= 1;
    if (sel) {
        if (sel.options.length !== n) {
            sel.innerHTML = '';
            for (var k = 0; k < n; k++) { var op = document.createElement('option'); op.value = String(k); sel.appendChild(op); }
        }
        _ocr.fotos.forEach(function(f, i) {
            var nome = f.nome.length > 30 ? f.nome.slice(0, 27) + '...' : f.nome;
            var txt = (i + 1) + '/' + n + ' · ' + nome + ' · ' + _ocrDescricaoFoto(f);
            if (sel.options[i].textContent !== txt) sel.options[i].textContent = txt;
        });
        if (_ocr.atual >= 0) sel.value = String(_ocr.atual);
        var fa = _ocr.fotos[_ocr.atual];
        sel.title = fa ? fa.nome + ' · ' + _ocrDescricaoFoto(fa) : 'Escolher a foto';
    }
    var ant = document.getElementById('ocrAntBtn'), prox = document.getElementById('ocrProxBtn');
    if (ant) ant.disabled = _ocr.atual <= 0;
    if (prox) prox.disabled = _ocr.atual < 0 || _ocr.atual >= n - 1;
}
function _ocrAtualizarBotoes() {
    var f = _ocrFotoAtual(), lendo = _ocrEmLeitura(), tem = false;
    _ocr.fotos.forEach(function(x) { if (x.estado === 'pronta' && x.codigos.length) tem = true; });
    var bt = document.getElementById('ocrAdicionarBtn');
    if (bt) {
        bt.disabled = lendo || !tem;
        bt.title = lendo ? 'Aguarde o término da leitura de todas as fotos.' : '';
    }
    var man = document.getElementById('ocrManualBtn');
    if (man) man.disabled = !(f && f.estado === 'pronta');
    var mais = document.getElementById('ocrMaisBtn');
    if (mais) {
        mais.disabled = _ocr.fotos.length >= OCR_MAX_FOTOS;
        mais.title = mais.disabled ? '+ Fotos: limite de ' + OCR_MAX_FOTOS + ' fotos por vez.' : '+ Fotos: acrescenta mais fotos a esta leitura (também é possível colar ou arrastar).';
    }
}
function _ocrAtualizarTudo() {
    _ocrAtualizarCabecalho();
    _ocrAtualizarResumo();
    _ocrAtualizarStatus();
    _ocrAtualizarBotoes();
}

// ── Escolher um código: destaque animado e rolagem até ele ───────────────────
// Animação de 3 s em volta do código escolhido, para a pessoa achar rápido na
// foto. Escolher outro código durante a animação cancela a atual e começa a
// nova no código novo.
var OCR_ANIM_MS = 3000;
function _ocrAnimar(i) {
    if (_ocr.animRaf) { cancelAnimationFrame(_ocr.animRaf); _ocr.animRaf = 0; }
    var inicio = (window.performance && performance.now) ? performance.now() : Date.now();
    var id = (_ocr.animId || 0) + 1;
    _ocr.animId = id;
    function quadro(agora) {
        if (_ocr.animId !== id) return;                 // outra animação começou
        var t = (agora || Date.now()) - inicio;
        var f = _ocrFotoAtual(), c = f && f.estado === 'pronta' ? f.codigos[i] : null, cv = document.getElementById('ocrCanvas');
        if (!c || !c.caixa || !cv || !_ocr.imagem) return;
        _ocrDesenhar();
        if (t >= OCR_ANIM_MS) { _ocr.animRaf = 0; return; }
        var e = _ocr.escala, b = c.caixa;
        var x = b.x * e, y = b.y * e, w = b.w * e, h = b.h * e;
        var fase = (t % 700) / 700;                       // pulso a cada 0,7 s
        var folga = 6 + fase * 22, alfa = 1 - fase;
        var cx = cv.getContext('2d');
        cx.save();
        // Escurece o resto da foto e destaca o código.
        cx.fillStyle = 'rgba(0,0,0,0.35)';
        cx.fillRect(0, 0, cv.width, cv.height);
        cx.clearRect(x - 6, y - 6, w + 12, h + 12);
        cx.drawImage(_ocr.imagem, (x - 6) / e, (y - 6) / e, (w + 12) / e, (h + 12) / e, x - 6, y - 6, w + 12, h + 12);
        cx.lineWidth = 4;
        cx.strokeStyle = 'rgba(0,229,255,' + alfa.toFixed(2) + ')';
        cx.beginPath();
        cx.ellipse(x + w / 2, y + h / 2, w / 2 + folga, h / 2 + folga, 0, 0, Math.PI * 2);
        cx.stroke();
        cx.lineWidth = 3;
        cx.strokeStyle = '#00e5ff';
        cx.strokeRect(x - 4, y - 4, w + 8, h + 8);
        cx.restore();
        _ocr.animRaf = requestAnimationFrame(quadro);
    }
    _ocr.animRaf = requestAnimationFrame(quadro);
}
function _ocrSelecionar(i, focar) {
    var f = _ocrFotoAtual(), c = f && f.estado === 'pronta' ? f.codigos[i] : null;
    if (!c) return;
    _ocr.selecionado = i;
    _ocrDesenhar();
    var lista = document.getElementById('ocrLista');
    if (lista) Array.prototype.forEach.call(lista.children, function(el) { el.classList.toggle('sel', el.getAttribute('data-i') === String(i)); });
    if (!c.caixa || !_ocr.imagem) { _ocrParaAnimacao(); return; }   // código digitado sem marca na foto
    _ocrAnimar(i);
    var wrap = document.getElementById('ocrImgWrap'), cv = document.getElementById('ocrCanvas');
    if (wrap && cv && cv.width) {
        var k = cv.clientWidth / cv.width;
        wrap.scrollTop = Math.max(0, ((c.caixa.y + c.caixa.h / 2) * _ocr.escala) * k - wrap.clientHeight / 2);
        wrap.scrollLeft = Math.max(0, ((c.caixa.x + c.caixa.w / 2) * _ocr.escala) * k - wrap.clientWidth / 2);
    }
}

// ── Código digitado à mão: linha nova, marcação na foto e remoção ────────────
function _ocrAdicionarManual() {
    var f = _ocrFotoAtual();
    if (!f || f.estado !== 'pronta') { toast('Aguarde o término da leitura desta foto.', 3000); return; }
    var qtd = 0;
    f.codigos.forEach(function(c) { if (c.manual) qtd++; });
    if (qtd >= OCR_MAX_MANUAIS) { toast('Limite de ' + OCR_MAX_MANUAIS + ' códigos digitados por foto.', 4000); return; }
    f.codigos.push({ manual: true, status: 'manual', texto: '', confianca: null, alternativas: [], caixa: null,
                     _lido: '', _valor: '', _marcado: true });
    var i = f.codigos.length - 1;
    _ocrMontarLista();
    _ocrAtualizarTudo();
    var lista = document.getElementById('ocrLista'), el = lista && lista.querySelector('[data-i="' + i + '"]');
    if (el) {
        try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {}
        var inp = el.querySelector('.ocr-inp');
        if (inp) inp.focus();
    }
}
function _ocrRemoverManual(i) {
    var f = _ocrFotoAtual(), c = f && f.estado === 'pronta' ? f.codigos[i] : null;
    if (!c || !c.manual) return;
    f.codigos.splice(i, 1);
    if (_ocr.marcando === i) _ocr.marcando = -1; else if (_ocr.marcando > i) _ocr.marcando--;
    _ocr.selecionado = -1;
    _ocrParaAnimacao();
    _ocrMontarLista();
    _ocrDesenhar();
    _ocrAtualizarTudo();
    _ocrAtualizarZoomUI();
}
function _ocrMarcar(i) {
    var f = _ocrFotoAtual();
    if (!f || f.estado !== 'pronta' || !f.codigos[i]) return;
    _ocr.marcando = _ocr.marcando === i ? -1 : i;
    var lista = document.getElementById('ocrLista');
    if (lista) Array.prototype.forEach.call(lista.querySelectorAll('.ocr-marcar'), function(b) {
        var el = b.parentNode;
        b.classList.toggle('on', _ocr.marcando >= 0 && el && el.getAttribute('data-i') === String(_ocr.marcando));
    });
    _ocrAtualizarStatus();
    _ocrAtualizarZoomUI();
}
// Tamanho da marca de um código acrescentado: a mediana das caixas lidas na
// foto (ou uma fração da foto, se nada foi lido).
function _ocrTamanhoPadrao(f, src) {
    var ws = [], hs = [];
    f.codigos.forEach(function(c) {
        if (!c.manual && c.caixa && c.caixa.w > 0 && c.caixa.h > 0) { ws.push(c.caixa.w); hs.push(c.caixa.h); }
    });
    function mediana(v, padrao) {
        if (!v.length) return padrao;
        v.sort(function(a, b) { return a - b; });
        return v[Math.floor(v.length / 2)];
    }
    return { w: mediana(ws, src.width * 0.08), h: mediana(hs, src.height * 0.03) };
}
function _ocrDefinirCaixa(i, p) {
    var f = _ocrFotoAtual(), c = f && f.estado === 'pronta' ? f.codigos[i] : null, src = _ocr.imagem;
    if (!c || !src) return;
    var t = _ocrTamanhoPadrao(f, src);
    var w = Math.max(8, Math.min(t.w, src.width)), h = Math.max(8, Math.min(t.h, src.height));
    var x = Math.max(0, Math.min(src.width - w, p.x - w / 2)), y = Math.max(0, Math.min(src.height - h, p.y - h / 2));
    c.caixa = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    _ocr.marcando = -1;
    _ocrMontarLista();
    _ocrAtualizarTudo();
    _ocrAtualizarZoomUI();
    _ocrSelecionar(i, false);
}

// ── Adicionar à lista personalizada ──────────────────────────────────────────
function _ocrColetar() {
    var itens = [];
    _ocr.fotos.forEach(function(f, fi) {
        if (f.estado !== 'pronta') return;
        f.codigos.forEach(function(c, ci) { itens.push({ f: f, fi: fi, c: c, ci: ci, cod: _ocrSoDigitos(c._valor) }); });
    });
    return itens;
}
// Antes de adicionar: se alguma caixa estiver desmarcada, avisa e pergunta se
// a pessoa quer prosseguir (os desmarcados ficam de fora da lista).
function _ocrAdicionar() {
    if (_ocrEmLeitura()) { toast('Aguarde: ainda há fotos sendo lidas.', 3000); return; }
    var desmarcados = [], primeiro = null, varias = _ocr.fotos.length > 1;
    _ocrColetar().sort(function(a, b) {                  // mesma ordem da tela: digitados à mão primeiro
        return (a.fi - b.fi) || ((a.c.manual ? 0 : 1) - (b.c.manual ? 0 : 1)) || (a.ci - b.ci);
    }).forEach(function(it) {
        if (it.c._marcado) return;
        if (it.c.manual && !it.cod) return;               // linha digitada e deixada em branco: ignora
        if (!primeiro) primeiro = it;
        desmarcados.push((varias ? 'Foto ' + (it.fi + 1) + ', ' : '') + 'Nº ' + (it.ci + 1) + ': ' + (it.cod || '(não lido)'));
    });
    if (!desmarcados.length) { _ocrAdicionarExecutar(); return; }
    var n = desmarcados.length;
    _modalConfirm(
        (n === 1 ? 'Há 1 caixa desmarcada. Esse código não será adicionado à lista:'
                 : 'Há ' + n + ' caixas desmarcadas. Esses códigos não serão adicionados à lista:'),
        function() { _ocrAdicionarExecutar(); },
        function() { if (primeiro) _ocrIrParaFoto(primeiro.fi, primeiro.ci); },
        {
            tituloHtml: _icons.warn + ' ' + (n === 1 ? 'Caixa desmarcada' : 'Caixas desmarcadas'),
            itensScroll: desmarcados,
            msgApos: 'Deseja prosseguir mesmo assim?',
            cancelLabel: 'Voltar e conferir',
            okLabel: 'Prosseguir',
            okClass: 'btn btn-w btn-sm'
        }
    );
}
// Registro de um código que a pessoa teve que digitar (ver ocr-manual.log).
function _ocrMontarEvento(it, cod) {
    var c = it.c, f = it.f, tipo;
    if (c.manual) tipo = 'manual';
    else if (c.status === 'ilegivel') tipo = 'ilegivel_digitado';
    else if (cod !== c._lido) tipo = 'correcao';
    else return null;                                     // lido certo e confirmado: nada a registrar
    var b = c.caixa, alt = [];
    (c.alternativas || []).slice(0, 5).forEach(function(a) { var d = _ocrSoDigitos(a); if (d) alt.push(d.slice(0, 20)); });
    return {
        tipo: tipo, codigo: String(cod).slice(0, 20), lido: String(c._lido || '').slice(0, 20), status: c.status,
        confianca: typeof c.confianca === 'number' && isFinite(c.confianca) ? c.confianca : null,
        alternativas: alt,
        posicao: b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) } : null,
        origemPosicao: b ? (c.manual ? 'clique' : 'leitor') : 'sem',
        noEstoque: _ocr.bancoSet ? !!_ocr.bancoSet[_ocrSemZeros(cod)] : null,
        foto: { nome: String(f.nome || '').slice(0, 80), tamanho: f.tamanho, largura: f.largAnalise, altura: f.altAnalise,
                larguraOriginal: f.largura, alturaOriginal: f.altura, rotacao: f.rotacao || 0,
                indice: it.fi + 1, total: _ocr.fotos.length, detectados: f.detectados }
    };
}
function _ocrPostarLog(parte) {
    try {
        var ctl = typeof AbortController === 'function' ? new AbortController() : null;
        var t = setTimeout(function() { try { if (ctl) ctl.abort(); } catch (e) {} }, 5000);
        var opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventos: parte }) };
        if (ctl) opts.signal = ctl.signal;
        apiFetch('/api/ocr-log', opts).then(function() { clearTimeout(t); }, function() { clearTimeout(t); });
    } catch (e) { /* o registro nunca atrapalha a adição dos códigos */ }
}
function _ocrEnviarLog(eventos) {
    var total = Math.min(eventos.length, OCR_MAX_EVENTOS_LOG);
    for (var i = 0; i < total; i += OCR_LOTE_LOG) {
        _ocrPostarLog(eventos.slice(i, Math.min(i + OCR_LOTE_LOG, total)));
    }
}
function _ocrAdicionarExecutar() {
    var ta = document.getElementById('lpTextarea');
    if (!ta) return;
    if (_ocrEmLeitura()) { toast('Aguarde: ainda há fotos sendo lidas.', 3000); return; }
    var NL = String.fromCharCode(10);
    var existentes = {}, qtd = 0;
    ta.value.split(NL).forEach(function(l) {
        var cod = _ocrSoDigitos(l.split(',')[0]);
        if (!cod) return;
        var k = _ocrSemZeros(cod);
        if (!existentes[k]) { existentes[k] = true; qtd++; }
    });
    var novos = [], eventos = [], repetidos = 0, pendentes = 0, foraDoLimite = 0;
    _ocrColetar().forEach(function(it) {
        var c = it.c, cod = it.cod;
        if (!c._marcado || !cod) { if (!c.manual && c.status === 'ilegivel' && !cod) pendentes++; return; }
        // O registro de uma correção vale mesmo que o código já esteja na lista:
        // é a evidência de que o leitor errou. Falha ao montá-lo nunca impede a adição.
        try { var ev = _ocrMontarEvento(it, cod); if (ev) eventos.push(ev); } catch (e) { /* só o registro é perdido */ }
        var k = _ocrSemZeros(cod);
        if (existentes[k]) { repetidos++; return; }
        if (qtd >= OCR_LIMITE_LISTA) { foraDoLimite++; return; }
        existentes[k] = true; qtd++; novos.push(cod);
    });
    var semLeitura = 0;
    _ocr.fotos.forEach(function(f) { if (f.estado === 'erro') semLeitura++; });
    if (novos.length) {
        var atual = ta.value.replace(/[ ]+$/, '');
        ta.value = atual + (atual && atual.charAt(atual.length - 1) !== NL ? NL : '') + novos.join(NL);
    }
    _ocrEnviarLog(eventos);
    _ocrFechar();
    toast(_ocrPlural(novos.length, 'código adicionado', 'códigos adicionados') + ' à lista' +
          (repetidos ? ' (' + repetidos + (repetidos === 1 ? ' já estava' : ' já estavam') + ' na lista)' : '') +
          (pendentes ? '. ' + pendentes + (pendentes === 1 ? ' não lido ficou de fora' : ' não lidos ficaram de fora') : '') +
          (foraDoLimite ? '. ' + (foraDoLimite === 1 ? '1 código ficou de fora' : foraDoLimite + ' códigos ficaram de fora') + ': o limite da lista é de ' + OCR_LIMITE_LISTA.toLocaleString('pt-BR') + ' códigos' : '') +
          (semLeitura ? '. ' + (semLeitura === 1 ? '1 foto não foi lida e ficou de fora' : semLeitura + ' fotos não foram lidas e ficaram de fora') : '') +
          '. Confira e clique em "Salvar lista".', 6000);
}

// ── Colar (Ctrl+V) ou arrastar fotos para o painel da lista e para a revisão ─
function _ocrLigarEntradaDeFotos(el) {
    if (!el) return;
    el.addEventListener('paste', function(e) {
        if (e.defaultPrevented) return;                   // a janela de dentro já tratou
        var itens = e.clipboardData && e.clipboardData.items;
        if (!itens) return;
        var arqs = [];
        for (var i = 0; i < itens.length; i++) {
            if (itens[i].kind === 'file' && itens[i].type.indexOf('image/') === 0) {
                var f = itens[i].getAsFile();
                if (f) arqs.push(f);
            }
        }
        if (arqs.length) { e.preventDefault(); _ocrAdicionarArquivos(arqs); }
    });
    el.addEventListener('dragover', function(e) {
        if (e.defaultPrevented) return;
        if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1) { e.preventDefault(); el.classList.add('ocr-soltar'); }
    });
    el.addEventListener('dragleave', function() { el.classList.remove('ocr-soltar'); });
    el.addEventListener('drop', function(e) {
        el.classList.remove('ocr-soltar');
        if (e.defaultPrevented) return;
        var arqs = e.dataTransfer && e.dataTransfer.files ? Array.prototype.slice.call(e.dataTransfer.files) : [];
        if (arqs.length) { e.preventDefault(); _ocrAdicionarArquivos(arqs); }
    });
}
document.addEventListener('DOMContentLoaded', function() {
    _ocrLigarEntradaDeFotos(document.getElementById('lpBx'));
    _ocrLigarEntradaDeFotos(document.getElementById('ocrBx'));
    // Também o fundo escuro das duas janelas: soltar ali não pode abrir a foto no navegador.
    _ocrLigarEntradaDeFotos(document.getElementById('lpOv'));
    _ocrLigarEntradaDeFotos(document.getElementById('ocrOv'));
    var wrap = document.getElementById('ocrImgWrap');
    if (!wrap) return;
    // Ctrl + roda do mouse (ou pinça no touchpad) muda o zoom no ponto do cursor.
    wrap.addEventListener('wheel', function(ev) {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        var agora = Date.now();
        if (!_ocr.imagem || agora - _ocr.zoomEm < 120) return;
        _ocr.zoomEm = agora;
        var r = wrap.getBoundingClientRect();
        _ocrZoomPara(_ocrZoomSeguinte(ev.deltaY < 0 ? 1 : -1), ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });
    // Com zoom, arrastar a foto com o mouse move a imagem (limiar de 4 px, para
    // um clique simples não virar arrasto). No toque, a rolagem do navegador já serve.
    wrap.addEventListener('pointerdown', function(ev) {
        _ocr.arrastou = false; _ocr.pan = null;
        if (ev.pointerType === 'touch' || ev.button !== 0 || _ocr.zoom <= 1 || _ocr.marcando >= 0) return;
        if (ev.target !== document.getElementById('ocrCanvas')) return;   // barras de rolagem têm o próprio arrasto
        _ocr.pan = { x: ev.clientX, y: ev.clientY, sl: wrap.scrollLeft, st: wrap.scrollTop, mov: false, id: ev.pointerId };
    });
    wrap.addEventListener('pointermove', function(ev) {
        var p = _ocr.pan;
        if (!p || ev.pointerId !== p.id) return;
        if (!(ev.buttons & 1)) { fimDoArrasto(ev); return; }     // o botão foi solto fora da janela
        var dx = ev.clientX - p.x, dy = ev.clientY - p.y;
        if (!p.mov) {
            if (Math.abs(dx) + Math.abs(dy) < 4) return;
            p.mov = true; _ocr.arrastou = true;
            try { wrap.setPointerCapture(p.id); } catch (e) {}
            wrap.classList.add('arrastando');
        }
        wrap.scrollLeft = p.sl - dx;
        wrap.scrollTop = p.st - dy;
    });
    function fimDoArrasto(ev) {
        var p = _ocr.pan;
        if (!p || ev.pointerId !== p.id) return;
        if (p.mov) {
            try { wrap.releasePointerCapture(p.id); } catch (e) {}
            setTimeout(function() { _ocr.arrastou = false; }, 0);
        }
        _ocr.pan = null;
        wrap.classList.remove('arrastando');
    }
    var tRedim = 0;
    window.addEventListener('resize', function() {
        clearTimeout(tRedim);
        tRedim = setTimeout(function() { if (_ocrModalAberto() && _ocr.imagem && _ocr.zoom > 1) _ocrDesenhar(); }, 150);
    });
    wrap.addEventListener('pointerup', fimDoArrasto);
    wrap.addEventListener('pointercancel', fimDoArrasto);
    // Clique na foto: marca o lugar do código digitado ou escolhe o código sob o clique.
    wrap.addEventListener('click', function(ev) {
        if (_ocr.arrastou) { _ocr.arrastou = false; return; }
        var f = _ocrFotoAtual();
        if (!f || f.estado !== 'pronta') return;
        var p = _ocrPontoNaFoto(ev);
        if (!p) return;
        if (_ocr.marcando >= 0) { _ocrDefinirCaixa(_ocr.marcando, p); return; }
        var i = _ocrCodigoEm(f, p);
        if (i < 0) return;
        _ocrSelecionar(i, false);
        var lista = document.getElementById('ocrLista'), el = lista && lista.querySelector('[data-i="' + i + '"]');
        if (el) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    });
});

function salvarListaPersonalizada() {
    var ta  = document.getElementById('lpTextarea');
    var st  = document.getElementById('lpStatus');
    var btn = document.getElementById('lpSalvarBtn');
    if (!ta) return;
    var parsed = _parseListaPersonalizadaDetalhada(ta.value);
    // Só bloqueia quando o usuário digitou algo que não virou nenhum código
    // válido (entrada malformada) — zerar a lista de propósito (apagar tudo
    // do textarea e salvar) é uma ação legítima e precisa ser permitida.
    if (!parsed.length && ta.value.trim()) {
        if (st) { st.textContent = 'Nenhum c\u00f3digo v\u00e1lido reconhecido no texto digitado.'; st.className = 'auto-status er'; }
        return;
    }

    if (btn) btn.disabled = true;
    if (st)  { st.textContent = 'Salvando...'; st.className = 'auto-status'; }

    // Persiste no servidor (lista-personalizada.json) antes de confirmar — evita
    // a UI achar que salvou quando, na real, a gravação em disco falhou.
    apiFetch('/api/lista-personalizada', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ itens: parsed })
    }).then(function(r) {
        if (btn) btn.disabled = false;
        if (!r || !r.ok) {
            var msg = r ? (r.erro || 'Erro ao salvar no servidor.') : 'Sem resposta do servidor.';
            if (st) { st.textContent = msg; st.className = 'auto-status er'; }
            return;
        }
        // Usa a lista JÁ deduplicada/sanitizada que o SERVIDOR devolveu (ver
        // handlePostListaPersonalizada) em vez do "parsed" local — garante
        // que _lpDados (e a contagem mostrada na tela) reflita exatamente o
        // que foi gravado em disco, mesmo que o texto colado pelo usuário
        // tivesse código repetido (o parser já deduplica antes de enviar,
        // ver _parseListaPersonalizadaDetalhada, mas o servidor é quem tem a
        // palavra final). Fallback pro "parsed" local só por segurança,
        // caso a resposta não traga "itens" por algum motivo.
        var itensSalvos = Array.isArray(r.itens) ? r.itens : parsed;
        // duplicatasRemovidas e cortadosPorLimite vêm SEPARADOS do servidor
        // (ver handlePostListaPersonalizada) de propósito — inferir só pela
        // diferença de tamanho (parsed.length - itensSalvos.length) misturaria
        // dois motivos bem diferentes (código repetido vs lista maior que o
        // limite de 1000) numa mensagem que poderia atribuir o motivo errado.
        var duplicatasRemovidas = Number(r.duplicatasRemovidas) || 0;
        var cortadosPorLimite   = Number(r.cortadosPorLimite)   || 0;
        _lpDados = itensSalvos;
        _atualizarResumoLp();
        fecharListaPersonalizadaModal();
        var _sufixoSalvarLp = '';
        if (duplicatasRemovidas > 0) {
            _sufixoSalvarLp += ' (' + duplicatasRemovidas + ' duplicata' + (duplicatasRemovidas === 1 ? '' : 's') + ' removida' + (duplicatasRemovidas === 1 ? '' : 's') + ')';
        }
        if (cortadosPorLimite > 0) {
            _sufixoSalvarLp += ' \u2014 ' + _qtd(cortadosPorLimite, 'c\u00f3digo ignorado', 'c\u00f3digos ignorados') + ' por exceder o limite de 1000';
        }
        toast(
            itensSalvos.length
                ? '\u2713 Lista personalizada salva: ' + itensSalvos.length + ' c\u00f3digo' + (itensSalvos.length === 1 ? '' : 's') + _sufixoSalvarLp
                : '\u2713 Lista personalizada esvaziada.',
            2500
        );

        // FIX (2026-07-27): _lpEstoquesReais (estoque/descrição REAIS dos
        // códigos da lista personalizada) só é recalculado dentro de
        // carregarItens() no servidor — sem forçar isso aqui, um código
        // RECÉM-salvo ficava fora dele até o próximo ciclo natural de
        // poll/SSE, e a checagem de alerta (mais abaixo) achava que o
        // código "não existe mais no banco" só por estar temporariamente
        // desatualizado. Sincroniza de verdade antes de checar — mesma
        // infraestrutura já usada pelo Modo Automático (ver iniciarModoAuto).
        // Desabilita "Iniciar" durante a sincronização — mesmo motivo do
        // toggleListaPersonalizada(): evita começar o Modo Automático com
        // dados de estoque potencialmente em transição.
        //
        // FIX (2026-08-29, caso real: banco/rede lento o bastante pra
        // carregarItens() levar bem mais que os 6s que este teto costumava
        // dar): _sincronizarEstoqueTempoReal agora informa via "sucesso" se
        // os dados aplicados são realmente confirmados frescos ou se o teto
        // de espera venceu ANTES do carregamento em background terminar. Sem
        // essa distinção, um código recém-salvo era acusado de "não existe
        // mais no banco" com base em _lpEstoquesReais ainda desatualizado —
        // falso, e só se corrigia sozinho no próximo poll/reinício. Agora,
        // se não deu tempo de confirmar, NÃO roda o alerta com dado
        // possivelmente velho — avisa e tenta de novo uma vez, mais adiante.
        if (itensSalvos.length) {
            var _btnIniciarSalvar    = document.getElementById('autoIniciarBtn');
            var _statusIniciarSalvar = document.getElementById('autoStatus');
            if (_btnIniciarSalvar) _btnIniciarSalvar.disabled = true;
            if (_statusIniciarSalvar) {
                _statusIniciarSalvar.textContent = 'Sincronizando estoque com o banco ap\u00f3s salvar a lista...';
                _statusIniciarSalvar.className   = 'auto-status';
            }
            _sincronizarEstoqueTempoReal(function(sucesso) {
                if (_btnIniciarSalvar) _btnIniciarSalvar.disabled = false;
                if (_statusIniciarSalvar && _statusIniciarSalvar.textContent.indexOf('Sincronizando estoque com o banco ap\u00f3s salvar') === 0) {
                    _statusIniciarSalvar.textContent = '';
                }
                if (sucesso) {
                    _verificarAlertasListaPersonalizada();
                } else {
                    toast(
                        'O banco ou a rede est\u00e1 lento; a sincroniza\u00e7\u00e3o do estoque dos c\u00f3digos rec\u00e9m-salvos ainda est\u00e1 em andamento. ' +
                        'Os alertas da lista personalizada ser\u00e3o verificados novamente em instantes.',
                        6000
                    );
                    // Uma única nova tentativa, mais adiante — cobre o caso comum
                    // (carregamento em background estava a poucos segundos de
                    // terminar); não fica repetindo indefinidamente.
                    setTimeout(_verificarAlertasListaPersonalizada, 8000);
                }
            });
        }
    });
}

// ── Lista personalizada: carrega do servidor ───────────────────────────────────
// Chamada em DOMContentLoaded para popular _lpDados com o que já está gravado
// em lista-personalizada.json — mesmo papel que /api/itens cumpre para o
// estado "usado" de cada item. Falha de rede aqui não deve travar a página:
// se não der, _lpDados simplesmente fica vazio até o usuário configurar.
function _carregarListaPersonalizadaServidor() {
    return apiFetch('/api/lista-personalizada').then(function(dados) {
        if (dados && dados.ok && Array.isArray(dados.itens)) {
            _lpDados = dados.itens;
            _atualizarResumoLp();
        }
        return _lpDados;
    });
}

// Atualiza o texto de resumo ao lado do botão "Configurar lista"
function _atualizarResumoLp() {
    var resumo = document.getElementById('lpResumo');
    if (!resumo) return;
    resumo.textContent = _lpDados.length > 0
        ? _lpDados.length + ' c\u00f3digo' + (_lpDados.length === 1 ? '' : 's') + ' configurado' + (_lpDados.length === 1 ? '' : 's')
        : '';
}

// ── Parser da lista personalizada detalhada ────────────────────────────────────
// Formato por linha: "codigo" ou "codigo, estoque_de_parada"
// Quando o estoque do produto atingir (ou ficar abaixo de) estoque_de_parada,
// o modo automático para de usá-lo. Sem o segundo valor, uso ilimitado.
// Implementado via charCodeAt (sem regex) para evitar a armadilha de escape
// \\n vs \\\\n dentro do template literal Node.js.
function _parseListaPersonalizadaDetalhada(raw) {
    var itens = [];
    if (!raw) return itens;

    function _trim(s) {
        var a = 0, b = s.length;
        while (a < b && s.charCodeAt(a) <= 32) a++;
        while (b > a && s.charCodeAt(b - 1) <= 32) b--;
        return s.slice(a, b);
    }

    var NL = String.fromCharCode(10);
    var CR = String.fromCharCode(13);
    var normalizado = raw.split(CR + NL).join(NL).split(CR).join(NL);
    var linhas = normalizado.split(NL);

    // A lista personalizada nunca deve ter código duplicado — checado aqui
    // (1ª ocorrência da linha vence, as repetidas seguintes são ignoradas) E
    // de novo no servidor em _sanitizarListaPersonalizada (ver
    // handlePostListaPersonalizada), que é quem tem a palavra final sobre o
    // que fica gravado em lista-personalizada.json.
    var _vistosCod = {};

    for (var i = 0; i < linhas.length; i++) {
        var linha = _trim(linhas[i]);
        if (!linha) continue;

        var idxVirgula = linha.indexOf(',');
        var codigoRaw, estoqueRaw;
        if (idxVirgula >= 0) {
            codigoRaw  = linha.slice(0, idxVirgula);
            estoqueRaw = linha.slice(idxVirgula + 1);
        } else {
            codigoRaw  = linha;
            estoqueRaw = '';
        }

        var codigo     = _trim(codigoRaw);
        var estoqueTxt = _trim(estoqueRaw);
        if (!codigo) continue;
        if (Object.prototype.hasOwnProperty.call(_vistosCod, codigo)) continue;
        _vistosCod[codigo] = true;

        var estoqueParada = null;
        if (estoqueTxt) {
            var n = parseFloat(estoqueTxt.split(',').join('.'));
            if (!isNaN(n) && n >= 0) estoqueParada = n;
        }

        itens.push({ codigo: codigo, estoqueParada: estoqueParada });
    }
    return itens;
}

function fecharModoAuto() {
    _mostrarMargemRapida(false);
    var ov = document.getElementById('autoOv');
    if (ov) ov.classList.remove('on');
}

function copiarResultadoAuto() {
    var out = document.getElementById('autoOutput');
    if (!out || !out.value) return;
    _copiarTexto(out.value, function() {
        toast('\u2713 Resultado copiado!', 2200);
        // Agora que o usuário copiou, marca todos os itens como usados.
        // Deduplica por segurança — mesmo que a origem (_jaMarcado, no
        // processamento do Modo Automático) já evite repetir o mesmo código.
        var cods = [];
        var _vistosCod = {};
        _autoCodsParaMarcar.forEach(function(c) {
            if (!_vistosCod[c]) { _vistosCod[c] = true; cods.push(c); }
        });
        _autoCodsParaMarcar = [];
        if (!cods.length) return;
        var pendentes = cods.length;
        var okCount   = 0;
        cods.forEach(function(cod) {
            apiFetch('/api/marcar-usado', {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ codigo: cod })
            }).then(function(r) {
                if (r && r.ok) okCount++;
                if (--pendentes === 0) {
                    toast('\u2713 ' + okCount + ' ' + (okCount === 1 ? 'item' : 'itens') + ' movido' + (okCount===1?'':'s') + ' para usados.', 3000);
                    carregarItens();
                }
            });
        });
    });
}

// Fecha o modal ao clicar fora da caixa
document.addEventListener('click', function(e) {
    var ov = document.getElementById('autoOv');
    if (ov && e.target === ov) fecharModoAuto();
    var lpOv = document.getElementById('lpOv');
    if (lpOv && e.target === lpOv) fecharListaPersonalizadaModal();
    // Clique fora do modal de alerta consolidado = "deixar todos para depois"
    // (nunca perde a lista nem deixa _lpAlertasPendentes dessincronizado do
    // localStorage — resolve explicitamente em vez de só esconder o modal).
    var lpAlertaOv = document.getElementById('lpAlertaOv');
    if (lpAlertaOv && e.target === lpAlertaOv) _lpaResolverTodos('depois');
});









// ── Sincronização forçada com o banco antes do Modo Automático ─────────────────
// FIX (2026-07-17): iniciarModoAuto() usava _itens como estava em memória no
// momento do clique — um snapshot alimentado por poll passivo (a cada
// POLL_INTERVALO_MS) ou por evento SSE, ou seja, podia estar desatualizado em
// relação ao estoque real no Firebird se outra venda tivesse acontecido entre
// o último poll e o clique em "Iniciar". Como o Modo Automático decide QUANTAS
// unidades de cada item ainda podem ser sugeridas (nunca abaixo de zero — ver
// _qtdMaximaDisponivel em estoque-engine.js), a base precisa ser o estoque
// real no instante em que o processamento começa, não um cache. Esta função
// força um SELECT fresco (/api/atualizar) e só libera o processamento depois
// que os dados voltarem — nunca deixa o algoritmo decidir sobre números
// potencialmente velhos.
// FIX (2026-08-29, achado num caso real: Firebird remoto/lento, ciclo
// completo de carregarItens() perto de 16-20s): 6s era curto demais — o
// caso de uso mais sensível a isso não é nem o Modo Automático (que
// tolera number ligeiramente atrasado), e sim salvarListaPersonalizada():
// um código RECÉM-salvo podia ser acusado de "não existe mais no banco"
// só porque o teto de 6s venceu antes de carregarItens() terminar de
// recalcular _lpEstoquesReais — informação falsa, que se corrigia sozinha
// no próximo poll ou reinício (daí o relato "funciona ao reabrir pelo
// .bat"). Subido para 30s, com folga real sobre o tempo observado; ver
// também o parâmetro "sucesso" de onPronto() logo abaixo, que cobre o caso
// de o banco ser mais lento ainda que isso.
var SYNC_ESTOQUE_TIMEOUT_MS   = 30000; // teto de espera — rede lenta/Firebird ocupado nunca trava a UI pra sempre
var SYNC_ESTOQUE_POLL_MS      = 400;
var SYNC_ESTOQUE_MAX_TENTATIVAS = Math.ceil(SYNC_ESTOQUE_TIMEOUT_MS / SYNC_ESTOQUE_POLL_MS);

function _aplicarDadosItensFrescos(dados) {
    // O acréscimo sobre o custo vem junto com os dados e vale em todos os
    // computadores. Fica aqui, antes de qualquer comparação de dados idênticos,
    // para valer também quando só ele mudou e na sincronização do Modo Automático.
    if (dados.margemCusto != null && Number(dados.margemCusto) !== _S.margemCusto) {
        _S.margemCusto = Number(dados.margemCusto);
        _aplicarMargemNaTela();
    }
    _lpEstoquesReais = dados.lpEstoquesReais || _lpEstoquesReais;
    _lpConfiavel     = dados.lpConfiavel !== false; // servidor antigo (sem o campo) = comportamento anterior
    _itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, _limiteItens).map(function(it) {
        it._descUp = it.descricao ? it.descricao.toUpperCase()         : '';
        it._codUp  = it.codigo    ? String(it.codigo).toUpperCase()    : '';
        it._barUp  = it.codbarras ? String(it.codbarras).toUpperCase() : '';
        return it;
    });
}

// onPronto(sucesso): sucesso=true SÓ quando o servidor confirmou que não há
// carregamento em andamento (dados.carregando === false) — ou seja, os dados
// aplicados são de verdade os mais recentes. sucesso=false quando o teto de
// tentativas venceu com o servidor AINDA carregando (ou a rede falhou): os
// dados aplicados podem ser de ANTES do carregamento em curso terminar —
// quem chama precisa saber disso pra não tratar como definitivo (ver
// salvarListaPersonalizada(), que evita rodar o alerta de "código não
// existe" com base num sucesso=false).
function _aguardarCargaFrescaConcluir(onPronto, tentativa) {
    apiFetch('/api/itens').then(function(dados) {
        if (!dados) { onPronto(false); return; } // falha de rede — não deu pra confirmar nada fresco
        if (dados.carregando && tentativa < SYNC_ESTOQUE_MAX_TENTATIVAS) {
            setTimeout(function() { _aguardarCargaFrescaConcluir(onPronto, tentativa + 1); }, SYNC_ESTOQUE_POLL_MS);
            return;
        }
        // Aplica o resultado mais recente que conseguiu obter de qualquer
        // forma (nunca trava a UI indefinidamente esperando uma rede ou
        // banco muito lento) — mas só é "sucesso" de verdade quando o
        // servidor confirmou !carregando; se o teto venceu primeiro,
        // dados.carregando ainda pode ser true (ver comentário acima).
        _aplicarDadosItensFrescos(dados);
        onPronto(!dados.carregando);
    }).catch(function() { onPronto(false); });
}

function _sincronizarEstoqueTempoReal(onPronto) {
    apiFetch('/api/atualizar', { method: 'POST' }).then(function(r) {
        // FIX (2026-08-01): "!r.ok" aqui geralmente significa "já tem um
        // carregamento em andamento" (ex.: o próprio servidor disparou um
        // refresh em background ao salvar a lista personalizada, ver
        // handlePostListaPersonalizada) — NÃO significa que não há nada
        // acontecendo. Antes, esse caso desistia na hora e seguia com
        // _lpEstoquesReais/_itens desatualizados, current fresh. Agora
        // espera esse carregamento (nosso ou de outra origem) terminar do
        // mesmo jeito — só assim garante dados realmente frescos antes de
        // liberar onPronto().
        _aguardarCargaFrescaConcluir(onPronto, 0);
    }).catch(function() { onPronto(false); }); // falha de rede de verdade — segue com o que já tinha, mas avisa que não é garantidamente fresco
}

// Rola a tela (e o modal) até o botão "Copiar resultado" do Modo Automático.
// Depois do display:'' o navegador precisa de um quadro para calcular a posição.
function _rolarAteCopiarAuto() {
    var alvo = document.getElementById('autoCopyBtn');
    if (!alvo || alvo.style.display === 'none') return;
    var rolar = function() {
        try { alvo.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' }); }
        catch (_) { try { alvo.scrollIntoView(false); } catch (__) {} }
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(rolar); else setTimeout(rolar, 0);
}

function iniciarModoAuto(faixaExtraOverride, tentativaExtensaoOverride) {
    _mostrarMargemRapida(false);
    var inputEl  = document.getElementById('autoInput');
    var statusEl = document.getElementById('autoStatus');
    var btn      = document.getElementById('autoIniciarBtn');
    // Cada clique em "Iniciar" começa do zero: limpa a caixa de resultados e
    // descarta os códigos pendentes de marcação do processamento anterior
    // (evita copiar/marcar um resultado velho enquanto o novo é calculado).
    // Só esta função pública é chamada pelo botão — a ampliação de busca usa
    // _iniciarModoAutoAposSync() direto e tem sua própria limpeza.
    var outputEl = document.getElementById('autoOutput');
    var resWrap  = document.getElementById('autoResultWrap');
    var copyBtn  = document.getElementById('autoCopyBtn');
    if (outputEl) outputEl.value = '';
    if (resWrap)  resWrap.style.display = 'none';
    if (copyBtn)  copyBtn.style.display = 'none';
    _autoCodsParaMarcar = [];
    if (!inputEl) return;
    if (!inputEl.value.trim()) {
        if (statusEl) { statusEl.textContent = 'Cole a lista antes de iniciar.'; statusEl.className = 'auto-status er'; }
        return;
    }
    if (btn) btn.disabled = true;
    if (statusEl) {
        statusEl.textContent = 'Sincronizando estoque em tempo real com o banco...';
        statusEl.className   = 'auto-status';
    }
    _sincronizarEstoqueTempoReal(function() {
        _iniciarModoAutoAposSync(faixaExtraOverride, tentativaExtensaoOverride);
    });
}

// Contém toda a lógica original do Modo Automático — só roda depois que
// iniciarModoAuto() (acima) confirma que _itens reflete o estoque real mais
// recente possível do Firebird.
function _iniciarModoAutoAposSync(faixaExtraOverride, tentativaExtensaoOverride) {
    var inputEl  = document.getElementById('autoInput');
    var outputEl = document.getElementById('autoOutput');
    var statusEl = document.getElementById('autoStatus');
    var resWrap  = document.getElementById('autoResultWrap');
    var copyBtn  = document.getElementById('autoCopyBtn');
    var btn      = document.getElementById('autoIniciarBtn');
    if (!inputEl || !outputEl) return;

    // faixaExtraOverride: quando o usuário decide ampliar a busca (ex: +80, +120...)
    var _faixaAutoAtual = (typeof faixaExtraOverride === 'number' && faixaExtraOverride >= 0)
        ? faixaExtraOverride
        : 0;

    // tentativaExtensaoOverride: quantas "sessões" de busca estendida no banco já
    // foram usadas neste processamento (máx. 5 — ver _perguntarExtensaoBusca abaixo)
    var _tentativaExtensaoAtual = (typeof tentativaExtensaoOverride === 'number' && tentativaExtensaoOverride >= 0)
        ? tentativaExtensaoOverride
        : 0;
    var MAX_TENTATIVAS_EXTENSAO = 5;

    var raw = inputEl.value.trim();
    if (!raw) {
        statusEl.textContent = 'Cole a lista antes de iniciar.';
        statusEl.className   = 'auto-status er';
        if (btn) btn.disabled = false;
        return;
    }
    if (!_itens || !_itens.length) {
        statusEl.textContent = 'Banco ainda n\u00e3o carregado. Aguarde e tente novamente.';
        statusEl.className   = 'auto-status er';
        if (btn) btn.disabled = false;
        return;
    }

    btn.disabled = true;
    var _limLabel = _faixaAutoAtual > 0 ? ' (faixa +R$' + (40 + _faixaAutoAtual) + ')' : '';
    statusEl.textContent = 'Processando' + _limLabel + '...';
    statusEl.className   = 'auto-status';

    // ── Valor de referência: preço de venda (normal) ou custo de compra + acréscimo ──
    var modoCusto = _baseAutoCusto();

    // ── Lista personalizada: restringe o pool de busca e habilita repetição ────
    var chkLp = document.getElementById('chkListaPersonalizada');
    var lpAtiva = !!(chkLp && chkLp.checked);
    var poolPersonalizado    = [];
    var _estoqueParadaPorCod = {}; // codigo -> limite de estoque para parar de usar (ou undefined = sem limite)

    // ── Reaproveitar código (modo padrão) ──────────────────────────────────────
    // Só vale quando a lista personalizada NÃO está ativa (ela já tem seu
    // próprio reaproveitamento nativo, com piso por código configurável).
    var chkReap = document.getElementById('chkReaproveitarPadrao');
    var reaproveitarAtivo = !lpAtiva && !!(chkReap && chkReap.checked);

    if (lpAtiva) {
        if (!_lpDados.length) {
            statusEl.textContent = 'Lista personalizada ativa, mas nenhum c\u00f3digo foi configurado. Clique em "Configurar lista".';
            statusEl.className   = 'auto-status er';
            btn.disabled = false;
            return;
        }
        // Fonte PRIMÁRIA: _lpEstoquesReais (preenchido pelo servidor via consulta
        // dedicada — ver /api/itens → lpEstoquesReais, FIX 2026-07-22). Ao
        // contrário de _itens, essa fonte NÃO é filtrada por proibidos, NÃO é
        // truncada por maxItens/estoqueMinimo, e já resolve o mismatch de zero
        // à esquerda quando a coluna de código é numérica no banco — a lista
        // personalizada é escolha manual do usuário e não pode ficar invisível
        // pro próprio Modo Automático por causa de filtros pensados pra
        // sugestões automáticas. _itens só entra como fallback secundário, pro
        // caso raro da consulta dedicada ter falhado nesse ciclo de carga
        // (ver comentário "best-effort" no servidor).
        var _mapaCods     = Object.create(null);
        var _mapaCodsNorm = Object.create(null);
        var _mapaCodsPad5 = Object.create(null);
        for (var _mi = 0; _mi < _itens.length; _mi++) {
            var _itCod = String(_itens[_mi].codigo);
            _mapaCods[_itCod] = _itens[_mi];
            var _itNorm = _normalizarCodigoNumericoCliente(_itCod);
            if (_itNorm !== null && !(_itNorm in _mapaCodsNorm)) _mapaCodsNorm[_itNorm] = _itens[_mi];
            var _itPad5 = _codigoPadrao5DigitosCliente(_itCod);
            if (_itPad5 !== null && !(_itPad5 in _mapaCodsPad5)) _mapaCodsPad5[_itPad5] = _itens[_mi];
        }
        var _naoAchados = [];
        // Códigos que EXISTEM no banco mas estão marcados INATIVO no ERP: nunca
        // viram candidato do Modo Automático, mesmo com preço/estoque válidos —
        // mesma regra do catálogo geral (whereAtivo na query principal), agora
        // também aplicada aqui à lista personalizada, que usa uma consulta
        // própria sem esse filtro (rLp) só para poder diferenciar os motivos no
        // alerta consolidado (ver _valorColunaIndicaInativo no servidor e
        // _verificarAlertasListaPersonalizada no cliente — é lá que o usuário
        // decide "excluir da lista" ou "deixar para depois"; aqui a única
        // responsabilidade é jamais sugerir o código numa combinação).
        var _inativos = [];
        // Um produto só entra UMA vez no pool, mesmo que a lista tenha o código
        // em formas diferentes (ex.: "703" e "00703" apontam para o mesmo item
        // do banco). Sem isso cada forma tinha o próprio contador de consumo e,
        // somadas, passavam do estoque de parada (ou do zero) do produto.
        // 1ª ocorrência vence — inclusive o estoque de parada dela.
        var _produtosNoPool = Object.create(null);
        var _chaveProduto = function(cod) {
            // Numérico: sem zeros à esquerda ("703", "00703" e "000703" = mesmo
            // produto). Não numérico: o código exato.
            var nz = _normalizarCodigoNumericoCliente(cod);
            return nz !== null ? 'n:' + nz : 'x:' + String(cod).trim();
        };
        for (var _li = 0; _li < _lpDados.length; _li++) {
            var _lpItem = _lpDados[_li];
            var _itemLp = null;

            var _lpReal = Object.prototype.hasOwnProperty.call(_lpEstoquesReais, _lpItem.codigo)
                ? _lpEstoquesReais[_lpItem.codigo] : null;

            // ativo === false é sinal definitivo (nunca null/undefined — coluna
            // ausente no banco não bloqueia nada, ver comentário acima) — sai
            // ANTES de considerar preço/estoque, e antes do fallback via _itens.
            if (_lpReal && _lpReal.ativo === false) {
                if (_inativos.indexOf(_lpItem.codigo) === -1) _inativos.push(_lpItem.codigo);
                continue;
            }

            var _lpTemValor = _lpReal && (modoCusto
                ? (typeof _lpReal.custo === 'number' && _lpReal.custo > 0)
                : (typeof _lpReal.preco === 'number' && !isNaN(_lpReal.preco) && _lpReal.preco > 0));
            if (_lpTemValor && typeof _lpReal.estoque === 'number' && !isNaN(_lpReal.estoque)) {
                _itemLp = {
                    codigo:    _lpItem.codigo,
                    descricao: _lpReal.descricao || _lpItem.codigo,
                    estoque:   _lpReal.estoque,
                    preco:     Number(_lpReal.preco) || 0,
                    custo:     typeof _lpReal.custo === 'number' ? _lpReal.custo : null
                };
            }

            // Fallback: _lpEstoquesReais não veio (consulta dedicada falhou nesse
            // ciclo) ou não tinha preço válido — tenta _itens como antes (código
            // sempre 5 dígitos: tenta a forma preenchida antes da sem-zeros).
            // _itens nunca contém item inativo (filtro ATIVO já aplicado na query
            // principal do servidor), então este fallback é seguro sem checar
            // .ativo de novo.
            if (!_itemLp) {
                _itemLp = _mapaCods[_lpItem.codigo];
                if (!_itemLp) {
                    var _lpPad5 = _codigoPadrao5DigitosCliente(_lpItem.codigo);
                    if (_lpPad5 !== null) _itemLp = _mapaCodsPad5[_lpPad5];
                }
                if (!_itemLp) {
                    var _lpNorm = _normalizarCodigoNumericoCliente(_lpItem.codigo);
                    if (_lpNorm !== null) _itemLp = _mapaCodsNorm[_lpNorm];
                }
            }

            if (_itemLp && (modoCusto ? _valorCustoAuto(_itemLp) !== null : Number(_itemLp.preco || 0) > 0)) {
                var _chP = _chaveProduto(_itemLp.codigo);
                if (_produtosNoPool[_chP]) continue; // mesmo produto já está no pool
                _produtosNoPool[_chP] = true;
                poolPersonalizado.push(_itemLp);
                // Chave = código do item que ENTROU no pool (no fallback via _itens
                // ele pode ser "00703" mesmo com a lista dizendo "703") — é por esse
                // código que _qtdMaximaDisponivel procura o limite.
                if (_lpItem.estoqueParada != null) {
                    _estoqueParadaPorCod[_itemLp.codigo] = _lpItem.estoqueParada;
                }
            } else if (_naoAchados.indexOf(_lpItem.codigo) === -1) {
                _naoAchados.push(_lpItem.codigo);
            }
        }
        if (!poolPersonalizado.length) {
            statusEl.textContent = (_inativos.length && !_naoAchados.length)
                ? 'Todos os c\u00f3digos da lista personalizada est\u00e3o INATIVOS no sistema.'
                : (modoCusto
                    ? 'Nenhum c\u00f3digo da lista personalizada tem custo de compra v\u00e1lido no banco.'
                    : 'Nenhum c\u00f3digo da lista personalizada foi encontrado no banco (ou sem pre\u00e7o v\u00e1lido).');
            statusEl.className   = 'auto-status er';
            btn.disabled = false;
            return;
        }
        // Um único toast() para os dois avisos — a função reutiliza o mesmo
        // elemento e zera o conteúdo a cada chamada (ver toast(), acima), então
        // duas chamadas seguidas fariam a segunda apagar a primeira antes do
        // usuário conseguir ler.
        var _avisosPool = [];
        if (_naoAchados.length > 0) {
            _avisosPool.push(_qtd(_naoAchados.length, 'c\u00f3digo n\u00e3o encontrado', 'c\u00f3digos n\u00e3o encontrados') + ': ' +
                _naoAchados.slice(0, 5).join(', ') + (_naoAchados.length > 5 ? '...' : ''));
        }
        if (_inativos.length > 0) {
            _avisosPool.push(_qtd(_inativos.length, 'c\u00f3digo INATIVO no sistema (ignorado na busca)', 'c\u00f3digos INATIVOS no sistema (ignorados na busca)') + ': ' +
                _inativos.slice(0, 5).join(', ') + (_inativos.length > 5 ? '...' : ''));
        }
        if (_avisosPool.length) {
            toast(_avisosPool.join(' \u2014 '), _avisosPool.length > 1 ? 7000 : 5000);
        }
    }

    // Usa charCodes para evitar qualquer barra invertida no template literal do Node.js
    var NL  = String.fromCharCode(10);
    var CR  = String.fromCharCode(13);
    var TAB = String.fromCharCode(9);

    // Normaliza todas as quebras de linha
    var normalizado = raw.split(CR + NL).join(NL).split(CR).join(NL);
    // Vários pedidos na mesma linha ("177,00 CREDITO | 23,00 PIX"): cada um vira
    // um item de "linhas", e _linhaOrigem guarda de qual linha colada ele veio,
    // para juntar de volta com " | " na exibição (ver _saidaMesclada).
    var linhas = [];
    var _linhaOrigem = [];
    // Separadores entre pedidos (de uma saída anterior colada de volta) são
    // ignorados aqui e recolocados na saída nova (_comSeparadoresDePedidos). Depois
    // disso, as linhas quebradas pela saída anterior ("+ 2994(R$34,62)...") voltam
    // para o pedido de origem. É a mesma ordem e a mesma função usadas na
    // formatação da saída (_juntarLinhasDaEntrada).
    _juntarLinhasDaEntrada(normalizado.split(NL)).forEach(function(l, iOrig) {
        _dividirPedidosDaLinha(l).forEach(function(parte) {
            linhas.push(parte);
            _linhaOrigem.push(iOrig);
        });
    });

    var _pendentes = {};
    _autoCodsParaMarcar.forEach(function(c) { _pendentes[c] = true; });

    var disponiveis;
    if (lpAtiva) {
        // Lista personalizada: pool restrito aos códigos informados, sem
        // filtro de estoque mínimo nem de "usado" — é uma escolha manual do usuário.
        disponiveis = poolPersonalizado;
    } else {
        disponiveis = _itens.filter(function(it) {
            // Candidato válido: não usado, não pendente, tem preço, atinge o
            // estoque mínimo configurado e não está na lista de proibidos
            return !it.usado
                && !_pendentes[it.codigo]
                && (modoCusto ? _valorCustoAuto(it) !== null : Number(it.preco || 0) > PRECO_SENTINEL_ZERADO)
                // Regra única do mínimo: depois do uso o estoque não fica abaixo dele.
                && _qtdMaximaDisponivel(it, null, null, _S.estoqueMinimo) > 0
                && !_ehProibidoCliente(it.descricao, _S.proibidosEmbutidos, _S.proibidosExtra);
        });
    }

    // Modo "Custo de compra": o valor de cada produto passa a ser o custo de
    // compra + acréscimo configurado. O pool recebe CÓPIAS com esse valor em "preco" — assim o
    // motor (Agrupar/Combinar, estoque mínimo, lista personalizada,
    // reaproveitamento) funciona igual, sem nenhuma mudança; o preço de venda
    // original fica em "precoVenda". Itens sem custo de compra ficam de fora.
    // Decisões sobre itens com custo de compra MAIOR que o preço atual, nesta
    // consulta: 'usar' ou 'ignorar'. As guardadas (hoje / até corrigir / sempre)
    // vêm de _lerDecisoesCusto() e já entram aqui ao montar o pool.
    var _decisaoCustoAcima = {};
    // Linhas cuja sobra passou de LIMITE_SOBRA_CUSTO_AUTO: 'sim' (usar) ou 'nao'.
    var _sobraDecidida = {};
    var _qtdIgnorados = 0;
    if (modoCusto) {
        var _decisoesGuardadas = _lerDecisoesCusto();
        var _decisoesMudaram = false, _agoraDec = Date.now();
        disponiveis = disponiveis.reduce(function(acc, it) {
            var v = _valorCustoAuto(it);
            if (v === null) return acc;
            var novo = Object.assign({}, it, { preco: v, precoVenda: Number(it.preco) || 0, custoCompra: Number(it.custo) });
            var cod = String(novo.codigo);
            if (Object.prototype.hasOwnProperty.call(_decisoesGuardadas, cod)) {
                var av = _avaliarDecisaoCusto(_decisoesGuardadas[cod], novo.custoCompra, novo.precoVenda, _custoAcimaDoPreco(novo), _agoraDec);
                if (av === 'ignorar') { _qtdIgnorados++; return acc; }
                if (av === 'usar') _decisaoCustoAcima[novo.codigo] = 'usar';
                if (av === 'apagar') { delete _decisoesGuardadas[cod]; _decisoesMudaram = true; }
            }
            acc.push(novo);
            return acc;
        }, []);
        if (_decisoesMudaram) { _salvarDecisoesCusto(_decisoesGuardadas); _atualizarInfoDecisoesCusto(); }
        if (!disponiveis.length) {
            statusEl.textContent = 'Nenhum produto dispon\u00edvel tem custo de compra no banco \u2014 use o modo Normal.';
            statusEl.className   = 'auto-status er';
            btn.disabled = false;
            return;
        }
    }
    // Códigos da saída. No modo custo, cada código vem com o valor usado
    // (custo de compra + acréscimo configurado): "3*08395(R$29,70) 00123(R$178,90)".
    function _codigosDaSaida(itens) {
        if (!modoCusto) return _formatarCodigosCompactado(itens);
        var contagem = {}, ordem = [];
        itens.forEach(function(it) {
            if (!contagem[it.codigo]) { contagem[it.codigo] = { qtd: 0, valor: Number(it.preco || 0) }; ordem.push(it.codigo); }
            contagem[it.codigo].qtd++;
        });
        return ordem.map(function(cod) {
            var c = contagem[cod];
            return (c.qtd > 1 ? c.qtd + '*' : '') + cod + '(R$' + c.valor.toFixed(2).replace('.', ',') + ')';
        }).join(' ');
    }

    // ── Modo custo: custo de compra MAIOR que o preço atual de venda ───────────
    function _custoAcimaDoPreco(it) {
        return modoCusto && Number(it.precoVenda) > 0 && Number(it.custoCompra) > Number(it.precoVenda) + 0.004;
    }
    // 1º item da combinação com custo acima do preço e sem decisão nesta consulta.
    function _itemCustoAcimaPendente(itens) {
        for (var i = 0; i < itens.length; i++) {
            if (_custoAcimaDoPreco(itens[i]) && !_decisaoCustoAcima[itens[i].codigo]) return itens[i];
        }
        return null;
    }
    function _r$(v) { return 'R$' + Number(v).toFixed(2).replace('.', ','); }
    // Aplica a decisão a um produto: vale nesta consulta e, conforme o escopo,
    // fica guardada. Ignorado sai do pool na hora (a linha é refeita sem ele).
    function _aplicarDecisaoCusto(it, dec) {
        _decisaoCustoAcima[it.codigo] = dec.acao;
        if (dec.escopo !== 'consulta') _guardarDecisaoCusto(it, dec.acao, dec.escopo);
        if (dec.acao === 'ignorar') {
            var cod = String(it.codigo);
            disponiveis = disponiveis.filter(function(x) { return String(x.codigo) !== cod; });
        }
    }
    // Outros produtos do pool com custo acima do preço e ainda sem decisão.
    function _outrosCustoAcimaPendentes(it) {
        var cod = String(it.codigo);
        return disponiveis.filter(function(x) {
            return String(x.codigo) !== cod && _custoAcimaDoPreco(x) && !_decisaoCustoAcima[x.codigo];
        });
    }
    // Pergunta o que fazer com o item; "depois" é chamado depois da decisão.
    function _perguntarCustoAcimaPreco(it, depois) {
        var outros = _outrosCustoAcimaPendentes(it);
        statusEl.textContent = 'Aguardando sua decisão sobre o produto ' + it.codigo + ' (custo acima do preço)...';
        _modalCustoAcimaPreco(it, outros.length, function(dec) {
            _aplicarDecisaoCusto(it, dec);
            if (dec.todos) outros.forEach(function(x) { _aplicarDecisaoCusto(x, dec); });
            if (dec.escopo !== 'consulta') {
                var n = 1 + (dec.todos ? outros.length : 0);
                toast('Decisão guardada para ' + n + ' produto' + (n === 1 ? '' : 's') + ' (pode revogar em “Decisões registradas”).', 3500);
            }
            depois();
        });
    }
    // Sobra acima de LIMITE_SOBRA_CUSTO_AUTO: pede confirmação antes de usar.
    function _perguntarSobraCusto(linhaTxt, valorPedido, res, depois) {
        statusEl.textContent = 'Aguardando sua confirma\u00e7\u00e3o (sobra acima de ' + _r$(LIMITE_SOBRA_CUSTO_AUTO) + ')...';
        _modalConfirm(
            'Linha: "' + linhaTxt.trim() + '" \u2014 valor ' + _r$(valorPedido) +
            '\\n\\nA combina\u00e7\u00e3o mais pr\u00f3xima (custo de compra +' + _margemCustoTxt() + '%) passa do valor em ' + _r$(res.diff) +
            ' (soma ' + _r$(res.soma) + '), acima do limite autom\u00e1tico de ' + _r$(LIMITE_SOBRA_CUSTO_AUTO) + '.' +
            '\\n\\n' + _formatarItensHumano(res.itens) +
            '\\n\\nUsar esta combina\u00e7\u00e3o?',
            function() { depois(true); },
            function() { depois(false); },
            { titulo: 'Valor acima do pedido', okLabel: 'Usar combina\u00e7\u00e3o', okClass: 'btn btn-p btn-sm', cancelLabel: 'Deixar como n\u00e3o encontrado' }
        );
    }
    function _formatarItensHumano(itens) {
        var contagem = {}, ordem = [];
        itens.forEach(function(it) {
            if (!contagem[it.codigo]) { contagem[it.codigo] = { qtd: 0, preco: Number(it.preco || 0) }; ordem.push(it.codigo); }
            contagem[it.codigo].qtd++;
        });
        return ordem.map(function(cod) {
            var c = contagem[cod];
            return c.qtd + 'x ' + cod + ' (R$' + c.preco.toFixed(2).replace('.', ',') + (modoCusto ? ' cada, custo +' + _margemCustoTxt() + '%)' : ' cada)');
        }).join(' + ');
    }

    var usadosSession  = {};
    var saida          = [];
    var codsMarcados   = [];
    var encontrados    = 0;
    var naoEncontrados = 0;
    var idxLinha       = 0;
    var totalLinhas    = linhas.length;

    // ── Linhas sem combinação exata, candidatas a "exceder o valor" ────────────
    // (só relevante na lista personalizada — ver _processarProximoExcedente)
    var _linhasPendentesExcedente = [];
    // FAIXA_EXCEDENTE_LP é a constante de módulo definida fora desta função

    // ── Consumo simulado de estoque (lista personalizada) ──────────────────────
    // Contador acumulado de quantas vezes cada código já foi usado durante TODO
    // o processamento (não reseta por linha — simula o consumo real do estoque
    // ao longo de toda a lista de entregas).
    var _usosLPPorCod = {};

    // Retorna o pool atual, removendo códigos cujo estoque simulado já atingiu
    // o piso permitido:
    //   • COM "estoque de parada" informado → para nesse valor.
    //   • SEM "estoque de parada" informado → para em 0 ("uso livre até
    //     atingir zero" — nunca deixa nenhum código ficar negativo).
    function _poolLpDisponivelAgora() {
        return disponiveis.filter(function(it) {
            return _qtdMaximaDisponivel(it, _usosLPPorCod, _estoqueParadaPorCod) > 0;
        });
    }

    // ── Consumo simulado de estoque (modo padrão com "Reaproveitar código") ────
    // Mesmo princípio do _usosLPPorCod acima, mas para o modo padrão: o piso é
    // sempre o estoqueMinimo configurado (sem limite por código). Um código só
    // é de fato marcado como "usado" no servidor quando esse consumo simulado
    // atingir o piso — ver _jaMarcado abaixo.
    var _usosPadraoPorCod = {};
    var _jaMarcado        = {}; // evita pedir /api/marcar-usado mais de uma vez pro mesmo código

    function _poolPadraoDisponivelAgora() {
        return disponiveis.filter(function(it) {
            return !usadosSession[it.codigo]
                && _qtdMaximaDisponivel(it, _usosPadraoPorCod, null, _S.estoqueMinimo) > 0;
        });
    }

    // ── Linhas que já trazem o resultado de um processamento anterior ────────
    // A lista colada pode ser uma saída anterior (com os códigos ao lado de cada
    // valor). Essas linhas NÃO são refeitas: só se confere, na ordem da lista,
    // se cada código ainda existe e se o estoque cobre a quantidade usada (sem
    // ficar negativo nem abaixo do estoque de parada da lista personalizada),
    // somando o que as linhas anteriores já usaram. Se mais de um resultado
    // estiver na linha, fica o primeiro que passar. A linha que falhar (código
    // inexistente, inativo, sem estoque ou soma abaixo do valor) é refeita.
    var _mapaCodigosConf = null;
    function _chaveCodigo(cod) {
        var c = String(cod == null ? '' : cod);
        var i = 0;
        while (i < c.length - 1 && c.charAt(i) === '0') i++;
        return c.slice(i);
    }
    function _buscarItemConferencia(cod) {
        if (!_mapaCodigosConf) {
            _mapaCodigosConf = Object.create(null);
            // Com a lista personalizada ligada, os itens do pool vêm primeiro: o código
            // deles é a chave do estoque de parada e do saldo já usado (_usosLPPorCod),
            // mesmo que o catálogo grave o mesmo produto com zeros à esquerda diferentes.
            if (lpAtiva) {
                poolPersonalizado.forEach(function(it) {
                    var k = _chaveCodigo(it.codigo);
                    if (!_mapaCodigosConf[k]) _mapaCodigosConf[k] = it;
                });
            }
            _itens.forEach(function(it) {
                var k = _chaveCodigo(it.codigo);
                if (!_mapaCodigosConf[k]) _mapaCodigosConf[k] = it;
            });
            Object.keys(_lpEstoquesReais || {}).forEach(function(c) {
                var r = _lpEstoquesReais[c];
                var k = _chaveCodigo(c);
                if (!_mapaCodigosConf[k] && r && r.ativo !== false && Number(r.estoque) > 0) {
                    _mapaCodigosConf[k] = { codigo: c, estoque: Number(r.estoque), descricao: r.descricao || '' };
                }
            });
        }
        return _mapaCodigosConf[_chaveCodigo(cod)] || null;
    }
    // Estoque de parada pelo código do item COMO A CONFERÊNCIA O ENXERGA (o limite é
    // procurado pelo código do item). Vale também para código da lista que ficou
    // fora do pool (ex.: sem custo válido); onde o pool já definiu o limite, ele manda.
    var _paradaConferencia = null;
    if (lpAtiva) {
        _paradaConferencia = _paradaParaConferencia(_lpDados, _buscarItemConferencia);
        Object.keys(_estoqueParadaPorCod).forEach(function(k) {
            _paradaConferencia[k] = _estoqueParadaPorCod[k];
        });
    }
    var _preLinhas    = [];
    var _usosConferencia = {};
    var mantidas      = 0;
    var refeitas      = 0;
    var _motivosRefeitas = [];
    for (var _pi = 0; _pi < linhas.length; _pi++) {
        var _txt = linhas[_pi];
        if (!_ehLinhaPedido(_txt)) { _preLinhas.push(null); continue; }
        var _sep = _separarResultadoDaLinha(_txt);
        var _pre = { base: _sep.base, mantida: false, texto: '' };
        if (_sep.grupos.length) {
            var _valorPre = _valorMonetario(String(_sep.base).trim().split(String.fromCharCode(9))[0].split(' ')[0]);
            var _ultimoMotivo = null;
            for (var _gi = 0; _gi < _sep.grupos.length && !_pre.mantida; _gi++) {
                var _conf = _conferirGrupoNoEstoque(_sep.grupos[_gi].itens, _buscarItemConferencia,
                    _usosConferencia, _paradaConferencia, 0,
                    _valorPre);
                if (_conf.ok) {
                    _pre.mantida = true;
                    _pre.texto   = _sep.grupos[_gi].texto;
                    _conf.consumo.forEach(function(cx) {
                        var k = cx.item.codigo;
                        _usosConferencia[k] = (_usosConferencia[k] || 0) + cx.qtd;
                        // O que a linha mantida usa sai do saldo das linhas refeitas.
                        if (lpAtiva) {
                            _usosLPPorCod[k] = (_usosLPPorCod[k] || 0) + cx.qtd;
                        } else if (reaproveitarAtivo) {
                            _usosPadraoPorCod[k] = (_usosPadraoPorCod[k] || 0) + cx.qtd;
                            if (_qtdMaximaDisponivel(cx.item, _usosPadraoPorCod, null, _S.estoqueMinimo) <= 0) usadosSession[k] = true;
                        } else {
                            usadosSession[k] = true;
                        }
                    });
                } else if (!_ultimoMotivo) {
                    _ultimoMotivo = _conf; // motivo do 1º resultado (o original da linha)
                }
            }
            if (!_pre.mantida) {
                refeitas++;
                if (_ultimoMotivo && _motivosRefeitas.length < 8) {
                    var _vtxt = String(_sep.base).trim().split(String.fromCharCode(9))[0].split(' ')[0];
                    _motivosRefeitas.push(_vtxt + ': ' + (_ultimoMotivo.motivo === 'inexistente'
                        ? 'c\u00f3digo ' + _ultimoMotivo.cod + ' n\u00e3o existe, est\u00e1 inativo ou sem estoque'
                        : _ultimoMotivo.motivo === 'estoque'
                            ? 'estoque insuficiente do c\u00f3digo ' + _ultimoMotivo.cod
                            : 'soma abaixo do valor'));
                }
            }
        }
        _preLinhas.push(_pre);
    }

    // Processa uma linha por vez via setTimeout para não travar o browser
    function _processarProxima() {
        // Processa 1 linha por frame — garante que o browser nunca fica bloqueado
        var lote = 0;
        while (idxLinha < totalLinhas && lote < 1) {
            lote++;
            var linha = linhas[idxLinha++];
            // Linha que já trazia resultado: conferida antes (_preLinhas). Se
            // passou, sai igual; se não, é refeita só com valor + pagamento.
            var _preAtual = _preLinhas[idxLinha - 1];
            if (_preAtual && _preAtual.mantida) {
                saida.push(_preAtual.base + TAB + _preAtual.texto);
                mantidas++;
                continue;
            }
            if (_preAtual) linha = _preAtual.base;
            // Remove trailing whitespace sem usar \\s no template
            while (linha.length > 0 && linha.charCodeAt(linha.length - 1) <= 32) {
                linha = linha.slice(0, -1);
            }

            // Aceita "[NAO ENCONTRADO]" já presente no final da linha colada — o
            // usuário pode reaproveitar uma saída anterior como entrada nova (ex.:
            // colar de volta uma lista que tinha ficado com alguns itens sem
            // solução). É só um placeholder visual: sempre sai substituído pelo
            // resultado deste processamento (achado ou não), nunca mantido ou
            // duplicado. Comparação manual (sem regex \\s), mesmo motivo do
            // trecho de remoção de espaço em branco logo acima.
            var _marcador = '[NAO ENCONTRADO]';
            if (linha.length >= _marcador.length &&
                linha.slice(-_marcador.length).toUpperCase() === _marcador) {
                linha = linha.slice(0, -_marcador.length);
                while (linha.length > 0 && linha.charCodeAt(linha.length - 1) <= 32) {
                    linha = linha.slice(0, -1);
                }
            }

            if (!linha.trim()) { saida.push(''); continue; }

            var trimmed = linha.trim();

            // Título (cabeçalho de seção, como "Vendedor 1:" ou "6 - VENDEDOR A:", ou texto
            // que não começa com valor): sai como está, sem procurar código.
            if (!_ehLinhaPedido(trimmed)) { saida.push(linha); continue; }

            // Divide no primeiro espaco ou tab (charCode 32 ou 9)
            var idx1 = -1;
            for (var ci = 0; ci < trimmed.length; ci++) {
                var cc = trimmed.charCodeAt(ci);
                if (cc === 32 || cc === 9) { idx1 = ci; break; }
            }
            if (idx1 < 0) { saida.push(linha); continue; }

            var valor = _valorMonetario(trimmed.slice(0, idx1));
            if (valor === null || valor <= 0) { saida.push(linha); continue; }

            var resultado;
            if (lpAtiva) {
                // Lista personalizada: recalcula o pool a cada linha, removendo
                // códigos cujo estoque simulado já atingiu o piso permitido
                // (limite de parada informado, ou 0 quando não informado).
                var poolAgora = _poolLpDisponivelAgora();
                resultado = _autoEncontrarMelhorComRepeticao(
                    poolAgora, valor, _faixaAutoAtual, _usosLPPorCod, _estoqueParadaPorCod
                );
                // Camada defensiva extra: protege contra anomalia de dados (ex:
                // estoque alterado durante o processamento assíncrono da lista) —
                // nunca deixa passar um resultado que ultrapasse o piso de
                // estoque de parada (ou zero absoluto) de algum código.
                resultado = _validarResultadoLista(resultado, _usosLPPorCod, _estoqueParadaPorCod);
            } else if (reaproveitarAtivo) {
                // Modo padrão com "Reaproveitar código": mesmo algoritmo com
                // repetição da lista personalizada, mas com piso fixo =
                // estoqueMinimo configurado (sem limite por código) e
                // recalculando o pool a cada linha.
                var poolPadraoAgora = _poolPadraoDisponivelAgora();
                resultado = _autoEncontrarMelhorComRepeticao(
                    poolPadraoAgora, valor, _faixaAutoAtual, _usosPadraoPorCod, null, _S.estoqueMinimo
                );
                resultado = _validarResultadoPadrao(resultado, _S.estoqueMinimo, _usosPadraoPorCod, _S.estoqueMinimo, _S.proibidosEmbutidos, _S.proibidosExtra);
            } else {
                var livres = disponiveis.filter(function(it) { return !usadosSession[it.codigo]; });
                resultado  = _autoEncontrarMelhor(livres, valor, _faixaAutoAtual);
                // Camada defensiva extra (modo padrão, sem lista personalizada):
                // o algoritmo já não repete código na mesma combinação, mas essa
                // revalidação protege contra qualquer anomalia (ex: estoque
                // alterado durante o processamento assíncrono/chunked da lista,
                // ou código duplicado no catálogo) — nunca deixa passar um
                // resultado que fira o estoque mínimo configurado.
                resultado = _validarResultadoPadrao(resultado, _S.estoqueMinimo, null, null, _S.proibidosEmbutidos, _S.proibidosExtra);
            }

            // Modo custo: decisões do usuário ANTES de aceitar a linha. A linha é
            // refeita depois da resposta (a busca é determinística e nada foi
            // consumido ainda), então nenhum contador fica pela metade.
            var _sobraRecusada = false;
            if (modoCusto && resultado && resultado.itens && resultado.itens.length > 0) {
                var _idxAtual = idxLinha - 1;
                var _alerta = _itemCustoAcimaPendente(resultado.itens);
                if (_alerta) {
                    idxLinha = _idxAtual;
                    _perguntarCustoAcimaPreco(_alerta, function() { setTimeout(_processarProxima, 0); });
                    return;
                }
                var _sobra = typeof resultado.diff === 'number' ? resultado.diff : (Number(resultado.soma) - valor);
                if (_sobra > LIMITE_SOBRA_CUSTO_AUTO + 0.004) {
                    if (!_sobraDecidida[_idxAtual]) {
                        idxLinha = _idxAtual;
                        _perguntarSobraCusto(linha, valor, resultado, function(usar) {
                            _sobraDecidida[_idxAtual] = usar ? 'sim' : 'nao';
                            setTimeout(_processarProxima, 0);
                        });
                        return;
                    }
                    if (_sobraDecidida[_idxAtual] === 'nao') { resultado = null; _sobraRecusada = true; }
                }
            }

            if (resultado && resultado.itens && resultado.itens.length > 0) {
                if (lpAtiva) {
                    // Lista personalizada: NÃO marca como usado no servidor — os
                    // códigos seguem disponíveis. Apenas acumula o consumo simulado
                    // de estoque, para respeitar o limite de parada configurado.
                    resultado.itens.forEach(function(it) {
                        _usosLPPorCod[it.codigo] = (_usosLPPorCod[it.codigo] || 0) + 1;
                    });
                } else if (reaproveitarAtivo) {
                    // Modo padrão com reaproveitamento: acumula o consumo simulado e
                    // SÓ marca como usado de fato (fila pro servidor) quando o
                    // código atingir o piso (estoqueMinimo) — ou seja, quando não
                    // houver mais sobra pra reaproveitar em linhas seguintes.
                    // Enquanto houver sobra acima do mínimo, o código continua
                    // disponível para reaparecer em outras linhas/combinações.
                    resultado.itens.forEach(function(it) {
                        _usosPadraoPorCod[it.codigo] = (_usosPadraoPorCod[it.codigo] || 0) + 1;
                        var esgotou = _qtdMaximaDisponivel(it, _usosPadraoPorCod, null, _S.estoqueMinimo) <= 0;
                        if (esgotou) {
                            usadosSession[it.codigo] = true; // some do pool mesmo dentro desta sessão
                            if (!_jaMarcado[it.codigo]) {
                                _jaMarcado[it.codigo] = true;
                                codsMarcados.push(it.codigo); // 1 marcação só, mesmo que reaproveitado várias vezes
                            }
                        }
                    });
                } else {
                    // Modo padrão original: cada item só pode entrar em uma
                    // combinação — marca nesta sessão e na fila de "usados" do servidor.
                    resultado.itens.forEach(function(it) {
                        usadosSession[it.codigo] = true;
                        codsMarcados.push(it.codigo);
                    });
                }
                // Agrupa repetições do mesmo código no formato "3*codigo" em vez
                // de listá-lo várias vezes seguidas
                var codigos = _codigosDaSaida(resultado.itens);
                saida.push(linha + TAB + codigos);
                encontrados++;
            } else {
                saida.push(linha + TAB + '[NAO ENCONTRADO]');
                naoEncontrados++;
                if (lpAtiva && !_sobraRecusada) {
                    _linhasPendentesExcedente.push({ idx: saida.length - 1, linha: linha, valor: valor });
                }
            }
        }

        // Atualiza status de progresso enquanto processa
        if (idxLinha < totalLinhas) {
            statusEl.textContent = 'Processando... ' + idxLinha + '/' + totalLinhas;
            setTimeout(_processarProxima, 0);
            return;
        }

        // ── Reordena para EXIBIÇÃO: dentro de cada seção (delimitada por linhas
        // "Nome:"), as linhas [NAO ENCONTRADO] vêm primeiro, seguidas pelas
        // demais — o usuário vê de cara o que ainda precisa resolver, sem
        // precisar rolar a lista toda. IMPORTANTE: opera sobre uma CÓPIA,
        // nunca muta o array "saida" original — ele é referenciado por índice
        // em _linhasPendentesExcedente (revisão de excedente da lista
        // personalizada, mais abaixo); reordenar o array de verdade quebraria
        // essas referências e faria a revisão sobrescrever a linha errada.
        function _pareceCabecalhoSecao(linhaTxt) {
            return _ehCabecalhoSecao(linhaTxt);
        }
        // Junta com " | " os pedidos que vieram da mesma linha colada.
        function _saidaMesclada() {
            var out = [], ultima = -1;
            for (var _mi = 0; _mi < saida.length; _mi++) {
                var orig = _linhaOrigem[_mi];
                if (_mi > 0 && orig === ultima && out.length) out[out.length - 1] += ' | ' + saida[_mi];
                else out.push(saida[_mi]);
                ultima = orig;
            }
            return out;
        }
        function _saidaReordenadaParaExibicao() {
            var saidaM       = _saidaMesclada();
            var resultado    = [];
            var secaoAtual   = null; // { naoEncontrados: [...], outros: [...] }
            function fecharSecao() {
                if (!secaoAtual) return;
                resultado = resultado.concat(secaoAtual.naoEncontrados, secaoAtual.outros);
                secaoAtual = null;
            }
            for (var _si = 0; _si < saidaM.length; _si++) {
                var l = saidaM[_si];
                if (_pareceCabecalhoSecao(l)) {
                    fecharSecao();
                    resultado.push(l); // cabeçalho sempre no topo da própria seção
                    secaoAtual = { naoEncontrados: [], outros: [] };
                    continue;
                }
                if (!secaoAtual) secaoAtual = { naoEncontrados: [], outros: [] }; // linhas antes do 1º cabeçalho
                if (l.indexOf('[NAO ENCONTRADO]') !== -1) {
                    secaoAtual.naoEncontrados.push(l);
                } else {
                    secaoAtual.outros.push(l);
                }
            }
            fecharSecao();
            return resultado;
        }

        // Finalização — todas as linhas processadas
        outputEl.value        = _comSeparadoresDePedidos(_saidaReordenadaParaExibicao(), _larguraSaidaAuto(), _linhasSepAuto()).join(NL);
        resWrap.style.display = 'block';
        copyBtn.style.display = '';
        // Leva a tela até o botão "Copiar resultado" assim que há resultado.
        _rolarAteCopiarAuto();

        function _atualizarMsgFinal() {
            var msg = '\u2713 Processado: ' + encontrados + ' linha' + (encontrados === 1 ? '' : 's') + ' com c\u00f3digos';
            if (modoCusto) {
                msg += ' \u2014 base: custo de compra +' + _margemCustoTxt() + '%';
                var _ignAgora = Object.keys(_decisaoCustoAcima).filter(function(c) { return _decisaoCustoAcima[c] === 'ignorar'; }).length;
                if (_qtdIgnorados + _ignAgora > 0) msg += ' (' + _qtd(_qtdIgnorados + _ignAgora, 'item ignorado', 'itens ignorados') + ' por custo acima do pre\u00e7o)';
            }
            if (naoEncontrados > 0) msg += ', ' + naoEncontrados + ' n\u00e3o encontrado' + (naoEncontrados === 1 ? '' : 's');
            if (mantidas > 0) msg += ' \u2014 ' + mantidas + (mantidas === 1 ? ' pedido conferido e mantido' : ' pedidos conferidos e mantidos');
            if (refeitas > 0) msg += ' \u2014 ' + refeitas + (refeitas === 1 ? ' pedido refeito' : ' pedidos refeitos') +
                ' (' + _motivosRefeitas.join('; ') + (refeitas > _motivosRefeitas.length ? '; ...' : '') + ')';
            if (lpAtiva) {
                msg += ' \u2014 lista personalizada (c\u00f3digos n\u00e3o marcados como usados)';
            } else if (reaproveitarAtivo) {
                msg += ' \u2014 reaproveitando c\u00f3digos (marcados como usados apenas ao esgotar o saldo)';
                if (codsMarcados.length > 0) msg += ' \u2014 clique em "Copiar resultado" para confirmar';
            } else if (codsMarcados.length > 0) {
                msg += ' \u2014 clique em "Copiar resultado" para confirmar';
            }
            if (!lpAtiva && naoEncontrados > 0 && _tentativaExtensaoAtual >= MAX_TENTATIVAS_EXTENSAO) {
                msg += ' \u2014 limite de ' + _qtd(MAX_TENTATIVAS_EXTENSAO, 'tentativa', 'tentativas') + ' de busca estendida atingido';
            }
            statusEl.textContent = msg;
            statusEl.className   = naoEncontrados > 0 ? 'auto-status er' : 'auto-status ok';
        }
        _atualizarMsgFinal();

        // Armazena os códigos — só marca como usado quando o usuário copiar o resultado
        _autoCodsParaMarcar = codsMarcados;

        // Botão só é reabilitado aqui se NENHUM modal pendente vai aparecer a seguir
        // (revisão de excedente da lista personalizada, ou extensão de busca no
        // banco). Enquanto um desses modais estiver pendente, o botão permanece
        // desabilitado — evita que o usuário clique "Iniciar" de novo e crie um
        // segundo processamento concorrente que sobrescreveria a saída do primeiro.
        var _teraExcedentePendente = lpAtiva && _linhasPendentesExcedente.length > 0;
        var _teraExtensaoPendente  = !lpAtiva && naoEncontrados > 0 && _tentativaExtensaoAtual < MAX_TENTATIVAS_EXTENSAO;
        if (!_teraExcedentePendente && !_teraExtensaoPendente) {
            btn.disabled = false;
        }


        // ── Lista personalizada: revisão das linhas sem combinação exata ──────────
        // Para cada linha marcada como [NAO ENCONTRADO], busca (sem o teto de
        // +R$40) a combinação que EXCEDE o valor pedido com a menor diferença
        // possível, usando só itens da própria lista personalizada (a busca já
        // testa item sozinho E combinações de itens diferentes — "item + item" —
        // via _autoEncontrarMelhorComRepeticao, que resolve por DP/guloso sobre
        // TODO o pool disponível, não só o item isolado). Pergunta ao usuário,
        // uma linha por vez, se aceita usar essa combinação excedente.
        //
        // FIX (2026-07-19): se NEM combinação excedente for encontrada — ou
        // seja, o pool da lista personalizada está genuinamente esgotado pra
        // aquele valor, mesmo tentando toda combinação possível — a linha não
        // é mais pulada silenciosamente. Agora avisa explicitamente que todas
        // as possibilidades foram tentadas e pergunta se o usuário quer
        // remover da lista o(s) item(ns) que já bateram no estoque de parada
        // (ou zero), ou prefere lidar com essa linha manualmente (fica
        // [NAO ENCONTRADO] no resultado, sem remover nada da lista).
        //
        // Recalcula o pool a cada passo, pra refletir confirmações anteriores
        // desta mesma revisão (remoções feitas aqui somem do pool imediatamente).
        function _processarProximoExcedente(idxPendente) {
            if (idxPendente >= _linhasPendentesExcedente.length) {
                btn.disabled = false; // revisão concluída — libera o botão
                // Só agora "saida" está definitivamente estável (a revisão de
                // excedente já não vai mutar mais nenhum índice) — reordena pra
                // exibição final. "outputEl.value" já tinha sido atualizado várias
                // vezes durante a revisão (sem reordenar, ver callback de aceite
                // abaixo), então este é o ÚNICO ponto que precisa reordenar de fato.
                outputEl.value = _comSeparadoresDePedidos(_saidaReordenadaParaExibicao(), _larguraSaidaAuto(), _linhasSepAuto()).join(NL);
                _atualizarMsgFinal(); // tallies finais após a revisão
                return;
            }

            var pend = _linhasPendentesExcedente[idxPendente];
            var poolExcedenteAgora = _poolLpDisponivelAgora();
            var resExc = _autoEncontrarMelhorComRepeticao(
                poolExcedenteAgora, pend.valor, FAIXA_EXCEDENTE_LP, _usosLPPorCod, _estoqueParadaPorCod
            );
            // Mesma camada defensiva da busca normal — ver comentário acima.
            resExc = _validarResultadoLista(resExc, _usosLPPorCod, _estoqueParadaPorCod);

            if (modoCusto && resExc && resExc.itens && resExc.itens.length) {
                var _alertaExc = _itemCustoAcimaPendente(resExc.itens);
                if (_alertaExc) {
                    _perguntarCustoAcimaPreco(_alertaExc, function() { _processarProximoExcedente(idxPendente); });
                    return;
                }
            }

            if (resExc && resExc.itens && resExc.itens.length) {
                _modalConfirm(
                    'Linha: "' + pend.linha.trim() + '" \u2014 valor R$' + pend.valor.toFixed(2).replace('.', ',') +
                    '\\n\\nNenhuma combina\u00e7\u00e3o dentro da faixa normal (+R$40) foi encontrada.' +
                    '\\n\\nDeseja usar esta combina\u00e7\u00e3o da lista personalizada, que excede o valor pedido em R$' +
                    resExc.diff.toFixed(2).replace('.', ',') + ' (soma R$' + resExc.soma.toFixed(2).replace('.', ',') + ')?' +
                    '\\n\\n' + _formatarItensHumano(resExc.itens),
                    function() {
                        resExc.itens.forEach(function(it) {
                            _usosLPPorCod[it.codigo] = (_usosLPPorCod[it.codigo] || 0) + 1;
                        });
                        saida[pend.idx] = pend.linha + TAB + _codigosDaSaida(resExc.itens);
                        encontrados++;
                        naoEncontrados--;
                        outputEl.value = _comSeparadoresDePedidos(_saidaMesclada(), _larguraSaidaAuto(), _linhasSepAuto()).join(NL);
                        _processarProximoExcedente(idxPendente + 1);
                    },
                    function() {
                        _processarProximoExcedente(idxPendente + 1);
                    },
                    {
                        titulo:  'Combina\u00e7\u00e3o excede o valor (' + (idxPendente + 1) + '/' + _linhasPendentesExcedente.length + ')',
                        okLabel: 'Usar esta combina\u00e7\u00e3o',
                        okClass: 'btn btn-p btn-sm'
                    }
                );
                return;
            }

            // Nada encontrado — nem item sozinho, nem combinação, nem excedente.
            // Identifica quais itens da lista personalizada já bateram no piso
            // (estoque de parada configurado, ou zero quando não configurado):
            // são os candidatos naturais a remover, já que são eles que estão
            // impedindo qualquer combinação de fechar essa linha.
            var _esgotados = poolPersonalizado.filter(function(it) {
                return _qtdMaximaDisponivel(it, _usosLPPorCod, _estoqueParadaPorCod) <= 0;
            });

            if (!_esgotados.length) {
                // Pool não está esgotado — o problema é outro (ex: nenhum preço
                // chega nem perto do valor pedido). Não há o que remover; avisa
                // via toast (não trava a revisão com um modal sem ação útil) e segue.
                toast(
                    'Linha "' + pend.linha.trim() + '" (R$' + pend.valor.toFixed(2).replace('.', ',') +
                    '): nenhuma combina\u00e7\u00e3o poss\u00edvel foi encontrada na lista personalizada.',
                    5000
                );
                _processarProximoExcedente(idxPendente + 1);
                return;
            }

            // Distingue, por item, o MOTIVO real do esgotamento — essencial pra
            // não confundir o usuário: o estoque real no banco (Firebird) NUNCA
            // muda por causa deste processamento (esta ferramenta é somente-
            // leitura). O que esgota é um contador SIMULADO de consumo
            // (_usosLPPorCod), que só existe durante este clique em "Iniciar" —
            // ele soma quantas vezes o código já foi usado em linhas ANTERIORES
            // desta mesma lista, pra nunca sugerir mais unidades do que o
            // estoque realmente suporta.
            var _linhasItensScroll = [];
            var _temConsumoNestaExecucao = false;
            var _temLimiteJaAtingido     = false;
            _esgotados.forEach(function(it) {
                var usos = _usosLPPorCod[it.codigo] || 0;
                if (usos > 0) {
                    _temConsumoNestaExecucao = true;
                    _linhasItensScroll.push(
                        '\u2022 ' + it.codigo + ' \u2014 ' + it.descricao +
                        ' (usado ' + usos + 'x em ' + (usos === 1 ? 'linha anterior' : 'linhas anteriores') + ' desta lista)'
                    );
                } else {
                    _temLimiteJaAtingido = true;
                    _linhasItensScroll.push(
                        '\u2022 ' + it.codigo + ' \u2014 ' + it.descricao +
                        ' (j\u00e1 estava no limite antes do in\u00edcio deste processamento)'
                    );
                }
            });

            var _explicacaoMotivos = 'Motivo de cada item:';
            if (_temConsumoNestaExecucao) {
                _explicacaoMotivos +=
                    '\\n\\u2014 "usado Nx": j\u00e1 foi consumido em linhas anteriores desta execu\u00e7\u00e3o ' +
                    '(o estoque real no banco N\u00c3O foi alterado, pois esta ferramenta nunca grava no Firebird; ' +
                    'trata-se apenas de um contador interno para n\u00e3o sugerir mais unidades do que as dispon\u00edveis).';
            }
            if (_temLimiteJaAtingido) {
                _explicacaoMotivos +=
                    '\\n\\u2014 "j\u00e1 estava no limite": o estoque de parada (ou zero) j\u00e1 havia sido atingido ANTES do in\u00edcio deste processamento.';
            }

            _modalConfirm(
                'Linha: "' + pend.linha.trim() + '" \u2014 valor R$' + pend.valor.toFixed(2).replace('.', ',') +
                '\\n\\nTodas as possibilidades foram testadas (item isolado, combina\u00e7\u00e3o com outros itens da lista ' +
                'e combina\u00e7\u00f5es que excedem o valor pedido), sem nenhum resultado.' +
                '\\n\\n' + _explicacaoMotivos,
                function() { // Sim — remove da lista personalizada
                    var _codsEsgotados = _esgotados.map(function(it) { return it.codigo; });
                    _removerCodigosListaPersonalizada(_codsEsgotados);
                    // Some do pool desta sessão também, pra não continuar sendo
                    // considerado (e tentado de novo) nas linhas restantes.
                    var _codsEsgotadosSet = {};
                    _codsEsgotados.forEach(function(c) { _codsEsgotadosSet[c] = true; });
                    disponiveis = disponiveis.filter(function(it) { return !_codsEsgotadosSet[it.codigo]; });
                    poolPersonalizado = poolPersonalizado.filter(function(it) { return !_codsEsgotadosSet[it.codigo]; });
                    _processarProximoExcedente(idxPendente + 1);
                },
                function() { // Não — usar manualmente (deixa como [NAO ENCONTRADO])
                    _processarProximoExcedente(idxPendente + 1);
                },
                {
                    titulo:      'Nenhuma combina\u00e7\u00e3o encontrada (' + (idxPendente + 1) + '/' + _linhasPendentesExcedente.length + ')',
                    okLabel:     'Remover da lista',
                    okClass:     'btn btn-d btn-sm',
                    itensScroll: _linhasItensScroll,
                    msgApos:     (_linhasItensScroll.length === 1 ? 'Deseja remover este item' : 'Deseja remover estes itens') + ' da lista personalizada agora? ' +
                                 'Se preferir, cancele e resolva esta linha manualmente; ela permanecer\u00e1 marcada como [NAO ENCONTRADO].'
                }
            );
        }

        if (lpAtiva && _linhasPendentesExcedente.length > 0) {
            // Limite de segurança: com uma textarea muito grande e a lista
            // personalizada esgotada, poderiam sobrar centenas/milhares de linhas
            // pendentes — abrir um modal sequencial pra cada uma seria impraticável
            // (o usuário teria que clicar centenas de vezes). Revisa só as
            // primeiras MAX_REVISAO_EXCEDENTE; o restante continua [NAO ENCONTRADO].
            var MAX_REVISAO_EXCEDENTE = 50;
            if (_linhasPendentesExcedente.length > MAX_REVISAO_EXCEDENTE) {
                toast(
                    _linhasPendentesExcedente.length + ' linhas sem combina\u00e7\u00e3o \u2014 revisando ' +
                    'as primeiras ' + MAX_REVISAO_EXCEDENTE + ' (as demais continuam [NAO ENCONTRADO]).',
                    6000
                );
                _linhasPendentesExcedente = _linhasPendentesExcedente.slice(0, MAX_REVISAO_EXCEDENTE);
            }
            _processarProximoExcedente(0);
        }

        // ── Pergunta se quer estender a busca no banco quando há itens não encontrados ────
        // (substitui a antiga pergunta de "ampliar a faixa de preço", que não ajudava
        // quando o item simplesmente não estava entre os carregados — o problema
        // normalmente é cobertura do catálogo, não faixa de preço).
        // Só vale no modo padrão (sem lista personalizada): a lista personalizada já
        // restringe a busca de propósito a um conjunto fixo de códigos configurados —
        // ampliar o catálogo geral não faz sentido nesse contexto.
        if (!lpAtiva && naoEncontrados > 0 && _tentativaExtensaoAtual < MAX_TENTATIVAS_EXTENSAO) {
            var _proximaTentativa = _tentativaExtensaoAtual + 1;
            _modalConfirm(
                naoEncontrados + ' ' + (naoEncontrados === 1 ? 'item' : 'itens') +
                ' n\u00e3o encontrado' + (naoEncontrados === 1 ? '' : 's') +
                ' no cat\u00e1logo carregado.' +
                '\\n\\nDeseja estender a busca no banco por mais itens correspondentes?' +
                '\\n\\n(tentativa ' + _proximaTentativa + ' de ' + MAX_TENTATIVAS_EXTENSAO + ')',
                function() {
                    statusEl.textContent = 'Buscando mais itens no banco (tentativa ' +
                        _proximaTentativa + '/' + MAX_TENTATIVAS_EXTENSAO + ')...';
                    statusEl.className = 'auto-status';
                    btn.disabled = true;
                    _buscarMaisItensBanco(function(ok, qtd, temMais) {
                        if (!ok) {
                            toast('N\u00e3o foi poss\u00edvel buscar mais itens no banco.', 4000);
                            btn.disabled = false;
                            return;
                        }
                        if (qtd === 0) {
                            toast('O cat\u00e1logo do banco j\u00e1 est\u00e1 totalmente carregado; n\u00e3o h\u00e1 mais itens para buscar.', 5000);
                            btn.disabled = false;
                            return;
                        }
                        toast(_qtd(qtd, 'item adicional carregado', 'itens adicionais carregados') + ' do banco.' +
                              (temMais ? '' : ' (cat\u00e1logo esgotado)'), 4000);
                        // Limpa resultado anterior e reprocessa a lista original com o catálogo ampliado
                        resWrap.style.display = 'none';
                        copyBtn.style.display = 'none';
                        _autoCodsParaMarcar   = [];
                        // FIX (achado #G da revisão 2026-08-06): esta linha chamava
                        // iniciarModoAuto(...) — a função PÚBLICA, que sempre começa
                        // forçando uma sincronização completa com o banco
                        // (_sincronizarEstoqueTempoReal → POST /api/atualizar →
                        // carregarItens() completo no servidor). Duas consequências
                        // destrutivas, nenhuma delas intencional:
                        //   1) carregarItens() SUBSTITUI _itens inteiro pela primeira
                        //      "página" (maxItens) fresca do servidor — descartando
                        //      exatamente o lote que _buscarMaisItensBanco acabou de
                        //      mesclar duas linhas acima. A extensão nunca "pegava".
                        //   2) o servidor não guarda mais cursor global (ver achado
                        //      #F), mas mesmo antes dessa mudança o efeito já era o
                        //      mesmo: qualquer nova tentativa de "buscar mais no
                        //      banco" pedia de novo o offset baseado em _itens.length,
                        //      que tinha acabado de encolher de volta a maxItens —
                        //      ou seja, a 2ª tentativa buscava o MESMO lote da 1ª,
                        //      nunca avançava para o próximo, até esgotar as 5
                        //      tentativas permitidas (MAX_TENTATIVAS_EXTENSAO) sem
                        //      nunca alcançar itens além da segunda "página".
                        // Chamando _iniciarModoAutoAposSync(...) diretamente (pulando
                        // o resync), o merge feito por _buscarMaisItensBanco é
                        // preservado e cada tentativa avança para um lote novo.
                        // Resync completo aqui é desnecessário de qualquer forma: os
                        // itens que já estavam em _itens acabaram de ser confirmados
                        // frescos pelo próprio iniciarModoAuto() que iniciou este
                        // processamento, poucos segundos atrás.
                        _iniciarModoAutoAposSync(_faixaAutoAtual, _proximaTentativa);
                    });
                },
                function() {
                    btn.disabled = false; // usuário cancelou — libera o botão
                },
                {
                    titulo:  'Itens n\u00e3o encontrados',
                    okLabel: 'Buscar mais no banco',
                    okClass: 'btn btn-p btn-sm'
                }
            );
        }
    }

    // Inicia o processamento assíncrono (yield imediato para o browser renderizar)
    setTimeout(_processarProxima, 0);
}

// ── Sticky thead via JS (contorna overflow-x:auto que quebra position:sticky) ─
(function() {
    var _rafId = null;
    var _btnTopoVisivel = false; // cache para evitar tocar no DOM toda vez sem necessidade
    function _doSyncThead() {
        _rafId = null;
        var tw    = document.getElementById('tw');
        var thead = tw ? tw.querySelector('thead') : null;
        if (!tw || !thead) return;
        var hEl = document.querySelector('.hdr');
        var cEl = document.querySelector('.ctrl');
        var sEl = document.querySelector('.stats');
        var stickyTop = (hEl ? hEl.offsetHeight : 57) +
                        (cEl ? cEl.offsetHeight : 67) +
                        (sEl ? sEl.offsetHeight : 28);
        var scrollY    = window.scrollY || window.pageYOffset || 0;
        var twAbsTop   = tw.getBoundingClientRect().top + scrollY;
        var translateY = Math.max(0, scrollY + stickyTop - twAbsTop);
        // Não passa do final da tbody
        var tbody = tw.querySelector('tbody');
        if (tbody) {
            var maxY = tbody.offsetHeight;
            if (translateY > maxY) translateY = maxY;
        }
        thead.style.transform = translateY > 0 ? 'translateY(' + translateY + 'px)' : '';
        thead.style.boxShadow = translateY > 0 ? '0 3px 10px rgba(0,0,0,.45)' : '';

        // Botão "voltar ao topo": aparece após rolar 1 viewport
        var deveAparecer = scrollY > (window.innerHeight || 600) * 0.6;
        if (deveAparecer !== _btnTopoVisivel) {
            _btnTopoVisivel = deveAparecer;
            var btnTopo = document.getElementById('btnTopo');
            if (btnTopo) btnTopo.classList.toggle('on', deveAparecer);
        }
    }
    function _syncThead() {
        if (_rafId) return;
        _rafId = requestAnimationFrame(_doSyncThead);
    }
    window.addEventListener('scroll', _syncThead, { passive: true });
    window.addEventListener('resize', _syncThead);
    // Expõe para renderTabela chamar após re-render
    window._syncThead = _syncThead;
})();

// ── Voltar ao topo (scroll suave) ─────────────────────────────────────────────
function voltarAoTopo() {
    // scrollTo com behavior:'smooth' é suportado em todos os browsers modernos;
    // fallback defensivo para ambientes muito antigos que ignoram o objeto de opções
    try {
        window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    } catch (_e) {
        window.scrollTo(0, 0);
    }
}

// ── Inicialização ─────────────────────────────────────────────────────────────
function ajustarStickyOffsets() {
    var r = document.documentElement.style;
    var hEl = document.querySelector('.hdr');
    var cEl = document.querySelector('.ctrl');
    var sEl = document.querySelector('.stats');
    if (hEl) r.setProperty('--hdr-h',   hEl.offsetHeight   + 'px');
    if (cEl) r.setProperty('--ctrl-h',  cEl.offsetHeight  + 'px');
    if (sEl) r.setProperty('--stats-h', sEl.offsetHeight + 'px');
}
// achado #H da revisão 2026-08-06: o listener de "resize" chamava
// ajustarStickyOffsets() direto, sem throttle — "resize" pode disparar
// dezenas de vezes por segundo durante um redimensionamento contínuo de
// janela (ou rotação de tela em tablet), e cada disparo aqui faz 3 leituras
// de offsetHeight (força reflow síncrono) + 3 escritas de custom property.
// Mesmo throttle por requestAnimationFrame já usado em _syncThead (scroll),
// aplicado aqui: no máximo 1 execução por frame, não 1 por evento.
var _stickyOffsetsRaf = null;
function _ajustarStickyOffsetsThrottled() {
    if (_stickyOffsetsRaf) return;
    _stickyOffsetsRaf = requestAnimationFrame(function() {
        _stickyOffsetsRaf = null;
        ajustarStickyOffsets();
    });
}
// ── Modal de Configurações ────────────────────────────────────────────────────
function abrirConfigs() {
    var ov = document.getElementById('cfgOv');
    if (!ov) return;
    ov.classList.add('on');
    document.getElementById('cfgStatus').textContent = '';
    document.getElementById('cfgStatus').className = 'cfg-status';
    _carregarConfigs();
}

function fecharConfigs() {
    var ov = document.getElementById('cfgOv');
    if (ov) ov.classList.remove('on');
}

function fecharConfigsSe(e) {
    if (e && e.target === document.getElementById('cfgOv')) fecharConfigs();
}

function _cfgSetVal(id, val) {
    var el = document.getElementById(id);
    if (el) el.value = (val != null) ? String(val) : '';
}

function _cfgGetVal(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
}

function _carregarConfigs(tentativa) {
    var MAX_TENT = 3;
    tentativa = (typeof tentativa === 'number' && tentativa > 0) ? tentativa : 1;

    var st  = document.getElementById('cfgStatus');
    var btn = document.getElementById('cfgSalvarBtn');
    if (st)  { st.textContent = tentativa > 1 ? ('Tentativa ' + tentativa + ' de ' + MAX_TENT + '...') : 'Carregando...'; st.className = 'cfg-status'; }
    if (btn) btn.disabled = true;

    apiFetch('/api/config').then(function(r) {
        // Falha de rede (servidor nao respondeu) — tenta novamente com backoff linear
        if (!r) {
            if (tentativa < MAX_TENT) {
                if (st) st.textContent = 'Sem resposta, aguardando... (' + tentativa + '/' + MAX_TENT + ')';
                setTimeout(function() { _carregarConfigs(tentativa + 1); }, 600 * tentativa);
                return;
            }
            // Esgotou tentativas — exibe botao de retry manual
            if (btn) btn.disabled = false;
            if (st) {
                st.className = 'cfg-status er';
                st.innerHTML = 'Servidor n\u00e3o respondeu. ' +
                    '<button class="btn btn-s btn-sm" style="margin-left:8px;padding:2px 10px;font-size:11px" ' +
                    'onclick="_carregarConfigs(1)">Tentar novamente</button>';
            }
            return;
        }
        // Resposta com erro HTTP
        if (!r.ok) {
            if (btn) btn.disabled = false;
            if (st) { st.textContent = 'Erro ao carregar configura\u00e7\u00f5es.'; st.className = 'cfg-status er'; }
            return;
        }

        if (btn) btn.disabled = false;

        // Preenche os campos com os valores atuais
        _cfgSetVal('cfgFbHost',  r.fbHost       || '');
        _cfgSetVal('cfgFbPort',  r.fbPort       != null ? r.fbPort  : '');
        _cfgSetVal('cfgFdbPath', r.fdbPath      || '');
        _cfgSetVal('cfgFbUser',  r.fbUser       || '');
        // SEGURANÇA: a senha nunca é devolvida pela API — o campo fica em
        // branco (deixar em branco ao salvar mantém a senha atual). O
        // placeholder indica se já existe uma senha configurada.
        var _campoSenha = document.getElementById('cfgFbPass');
        if (_campoSenha) {
            _campoSenha.value = '';
            _campoSenha.placeholder = r.senhaConfigurada
                ? '(senha já configurada \u2014 deixe em branco para manter)'
                : 'masterkey';
        }
        _cfgSetVal('cfgPorta',   r.portaEstoque != null ? r.portaEstoque : '');
        _cfgSetVal('cfgAppName', r.appName      || '');
        _cfgSetVal('cfgEstMin',  r.estoqueMinimo != null ? r.estoqueMinimo : '');
        _cfgSetVal('cfgMargem',  r.margemCusto   != null ? String(r.margemCusto).replace('.', ',') : '');
        _cfgSetVal('cfgMaxItens',r.maxItens      != null ? r.maxItens      : '');
        _cfgSetVal('cfgProib',   _normalizarListaProibidos(Array.isArray(r.proibidosExtra) ? r.proibidosExtra : []).texto);
        var proibInfo = document.getElementById('cfgProibInfo');
        if (proibInfo) proibInfo.textContent = '';
        _atualizarContadorProibidos();

        if (st) { st.textContent = ''; st.className = 'cfg-status'; }
    }).catch(function(e) {
        if (btn) btn.disabled = false;
        if (st) { st.textContent = 'Erro: ' + (e && e.message ? e.message : String(e)); st.className = 'cfg-status er'; }
    });
}

// Detecta se o campo de palavras proibidas está no formato aceito (um termo
// por linha, maiúsculas, sem repetidos) e, se não estiver, converte na hora
// — ao sair do campo, ao colar e antes de salvar. Regra única: engine
// (_normalizarListaProibidos), a mesma usada pelo servidor.
// Contador de palavras proibidas: quantos termos VÁLIDOS o campo tem agora —
// o mesmo número que será salvo (repetidos e linhas vazias não contam).
function _atualizarContadorProibidos(resultado) {
    var el = document.getElementById('cfgProibCount');
    if (!el) return;
    if (!resultado) {
        var campo = document.getElementById('cfgProib');
        resultado = _normalizarListaProibidos(campo ? campo.value : '');
    }
    var n = resultado.termos.length;
    el.textContent = n + (n === 1 ? ' palavra' : ' palavras');
}

// Ao digitar: atualiza o contador e apaga o aviso de ajuste anterior (que
// descrevia o conteúdo de ANTES da edição e ficaria desatualizado).
function _aoDigitarProibidos() {
    var info = document.getElementById('cfgProibInfo');
    if (info) info.textContent = '';
    _atualizarContadorProibidos();
}

function _formatarCampoProibidos() {
    var campo = document.getElementById('cfgProib');
    var info  = document.getElementById('cfgProibInfo');
    var r = _normalizarListaProibidos(campo ? campo.value : '');
    if (campo && r.alterado) {
        campo.value = r.texto;
        if (info) {
            info.textContent = 'Formato ajustado automaticamente: ' + r.termos.length +
                ' termo' + (r.termos.length === 1 ? '' : 's') + ', um por linha' +
                (r.duplicados ? ' (' + r.duplicados + ' repetido' + (r.duplicados === 1 ? '' : 's') + ' removido' + (r.duplicados === 1 ? '' : 's') + ')' : '') + '.';
        }
    }
    _atualizarContadorProibidos(r);
    return r;
}

function salvarConfigs() {
    var btn = document.getElementById('cfgSalvarBtn');
    var st  = document.getElementById('cfgStatus');
    if (btn) btn.disabled = true;
    if (st)  { st.textContent = 'Salvando...'; st.className = 'cfg-status'; }

    // Garante o formato aceito antes de enviar (mesma regra do servidor).
    var proibLista = _formatarCampoProibidos().termos;

    var fbPortVal  = parseInt(_cfgGetVal('cfgFbPort')  || '3050', 10);
    var httpPortVal = parseInt(_cfgGetVal('cfgPorta')  || '7888', 10);
    var estMinRaw   = _cfgGetVal('cfgEstMin');
    var estMinVal   = estMinRaw !== '' && estMinRaw != null ? parseFloat(estMinRaw) : 5;
    var margemVal   = _lerMargemDigitada(_cfgGetVal('cfgMargem'));
    var maxItensRaw = _cfgGetVal('cfgMaxItens');
    var maxItensVal = maxItensRaw !== '' && maxItensRaw != null ? parseInt(maxItensRaw, 10) : 2000;

    // Valida portas no cliente antes de enviar
    // Mesmas faixas do servidor (_portaValida): Firebird 1–65535, HTTP 1024–65535.
    if (isNaN(fbPortVal)  || fbPortVal  < 1 || fbPortVal  > 65535) {
        if (st) { st.textContent = 'Porta Firebird inv\u00e1lida (1\u201365535).'; st.className = 'cfg-status er'; }
        if (btn) btn.disabled = false;
        return;
    }
    if (isNaN(httpPortVal) || httpPortVal < 1024 || httpPortVal > 65535) {
        if (st) { st.textContent = 'Porta HTTP inv\u00e1lida (1024\u201365535).'; st.className = 'cfg-status er'; }
        if (btn) btn.disabled = false;
        return;
    }
    if (isNaN(estMinVal) || estMinVal < 0 || estMinVal > 9999) {
        if (st) { st.textContent = 'Estoque m\u00ednimo inv\u00e1lido (0\u20139999).'; st.className = 'cfg-status er'; }
        if (btn) btn.disabled = false;
        return;
    }
    if (margemVal === null) {
        if (st) { st.textContent = 'Acr\u00e9scimo sobre o custo inv\u00e1lido (0\u2013100).'; st.className = 'cfg-status er'; }
        if (btn) btn.disabled = false;
        return;
    }
    if (isNaN(maxItensVal) || maxItensVal < 100 || maxItensVal > 20000) {
        if (st) { st.textContent = 'M\u00e1x. itens inv\u00e1lido (100\u201320000).'; st.className = 'cfg-status er'; }
        if (btn) btn.disabled = false;
        return;
    }

    var payload = {
        fbHost:         (_cfgGetVal('cfgFbHost')  || '').trim(),
        fbPort:         fbPortVal,
        fdbPath:        (_cfgGetVal('cfgFdbPath') || '').trim(),
        fbUser:         (_cfgGetVal('cfgFbUser')  || '').trim(),
        fbPassword:     (_cfgGetVal('cfgFbPass')  || '').trim(),
        portaEstoque:   httpPortVal,
        appName:        (_cfgGetVal('cfgAppName') || '').trim(),
        estoqueMinimo:  estMinVal,
        margemCusto:    margemVal,
        maxItens:       maxItensVal,
        proibidosExtra: proibLista
    };

    apiFetch('/api/config', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload)
    }).then(function(r) {
        if (btn) btn.disabled = false;
        if (!r || !r.ok) {
            var msg = r ? (r.erro || 'Erro ao salvar.') : 'Sem resposta do servidor.';
            if (st) { st.textContent = msg; st.className = 'cfg-status er'; }
            return;
        }
        var cls = r.reiniciarNecessario ? 'warn' : 'ok';
        if (st) { st.textContent = r.mensagem || 'Salvo com sucesso.'; st.className = 'cfg-status ' + cls; }
        // Propaga o novo estoque mínimo para o estado do cliente e para o cabeçalho
        _S.estoqueMinimo = estMinVal;
        var hdrEstMin = document.getElementById('hdrEstMin');
        if (hdrEstMin) hdrEstMin.textContent = estMinVal;
        // Propaga o novo acréscimo sobre o custo (rótulo e cálculo do Modo Automático)
        _S.margemCusto = margemVal;
        _aplicarMargemNaTela();
        // Propaga o novo maxItens imediatamente
        _S.maxItens = maxItensVal;
        var hdrMaxItens = document.getElementById('hdrMaxItens');
        if (hdrMaxItens) hdrMaxItens.textContent = maxItensVal;
        // Regenera as 5 opções do select e reposiciona a seleção
        _atualizarSelLimite(maxItensVal);
        // Se dados foram recarregados no servidor, atualiza a tabela ap\u00f3s breve delay
        if (r.mensagem && r.mensagem.indexOf('recarregado') !== -1) {
            setTimeout(function() { _dadosFingerprint = ''; carregarItens(); }, 1400);
        }
    }).catch(function(e) {
        if (btn) btn.disabled = false;
        if (st) { st.textContent = 'Erro: ' + (e && e.message ? e.message : String(e)); st.className = 'cfg-status er'; }
    });
}

// Fecha modal de configurações com Escape
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        var ov = document.getElementById('cfgOv');
        if (ov && ov.classList.contains('on')) { fecharConfigs(); e.stopPropagation(); }
    }
});

document.addEventListener("DOMContentLoaded", function() {
    // Modo leve: desliga transições/animações via uma única classe no <html>
    // (as regras estão no CSS, ver bloco "DESEMPENHO EM MÁQUINAS FRACAS").
    // Aplicado quando o hardware é modesto OU quando o sistema operacional
    // pede menos movimento — respeitar essa preferência é acessibilidade,
    // não só desempenho.
    if (_perfil.fraca || _perfil.reduzirMovimento) {
        document.documentElement.classList.add('perf-baixa');
    }

    // Cacheia referências DOM para evitar getElementById a cada keystroke
    _elBusca  = document.getElementById("txtBusca");
    _elPrc    = document.getElementById("numPrc");
    _elGrupar = document.getElementById("chkGrupar");
    _elAcima  = document.getElementById("chkAcima");
    _elBuscaMulti = document.getElementById("txtBuscaMulti");
    // Popula o select de limite com 5 opções calculadas a partir de _S.maxItens
    _atualizarSelLimite(_S.maxItens);
    // Inicializa o label de sort no header com o valor persistido
    _atualizarHdrSortLabel();
    _restaurarPrefReaproveitar();
    carregarItens();
    // Carrega a lista personalizada salva no servidor (lista-personalizada.json)
    _carregarListaPersonalizadaServidor();

    // ── SSE: recebe notificações do servidor em vez de poluir com polling ───
    // O servidor emite "dados" após: carregarItens, marcar-usado, resetar.
    // Quando o banco ainda está carregando (dados.carregando), fazemos um
    // único poll de /api/itens para obter o estado completo; depois o SSE
    // assume e não há mais polling periódico.
    if (typeof EventSource !== 'undefined') {
        var _sse = new EventSource('/api/sse');
        _sse.addEventListener('dados', function(e) {
            try {
                var info = JSON.parse(e.data);
                if (info.carregando) {
                    // Banco em carregamento: continua polling simples até terminar
                    clearTimeout(_pollT);
                    _pollT = setTimeout(carregarItens, POLL_INTERVALO_MS);
                } else {
                    // Dados mudaram — agrupa rajadas (ex.: "Usar" num grupo marca
                    // N itens = N eventos) numa única busca de /api/itens.
                    clearTimeout(_pollT);
                    _pollT = setTimeout(carregarItens, 150);
                }
            } catch (_) {}
        });
        _sse.onerror = function() {
            // SSE caiu (rede temporária, servidor reiniciando) — fallback para
            // um único poll após 3s; quando reconectar, o EventSource se
            // reconnecta automaticamente (comportamento padrão do browser)
            clearTimeout(_pollT);
            _pollT = setTimeout(carregarItens, 3000);
        };
    } else {
        // Navegador não suporta EventSource (raro) — fallback para polling
        _pollT = setTimeout(carregarItens, POLL_INTERVALO_MS);
    }

    setTimeout(function() {
        ajustarStickyOffsets();
        if (window._syncThead) window._syncThead();
    }, 80);
    window.addEventListener("resize", _ajustarStickyOffsetsThrottled);
});
</script>
</body>
</html>`;
    return _htmlCache;
}

// Aquece o cache do HTML logo após o startup (antes da 1ª requisição)
if (EXECUCAO_DIRETA) {
    setImmediate(function() {
        try { gerarHTML(); } catch (e) { logErro("ERRO ao gerar HTML no boot: " + _mensagemErro(e)); }
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: ler body da requisição HTTP com limite de tamanho
// ─────────────────────────────────────────────────────────────────────────────
// achado #C da revisão 2026-08-06: a versão anterior fazia `body += chunk`,
// concatenando um Buffer numa string a cada evento "data". Isso força uma
// decodificação UTF-8 PARCIAL a cada chunk — se um caractere multibyte
// (qualquer acentuação, "é", "ç", etc.) for cortado exatamente na fronteira
// entre dois chunks TCP, cada metade é decodificada isoladamente e vira
// U+FFFD ("�"), corrompendo o texto de forma silenciosa (sem erro, sem log).
// Como a maioria dos bodies desta API é pequena (cabe em 1 chunk) o bug quase
// nunca se manifestava em teste manual — mas span de rede/proxy pode
// fragmentar em chunks menores a qualquer momento, especialmente em bodies
// maiores (ex.: POST /api/lista-personalizada, até 64 KB). Corrigido
// acumulando Buffers brutos e decodificando UTF-8 uma ÚNICA vez no final,
// sobre o payload completo — nunca corta um caractere ao meio. O limite de
// tamanho também passa a contar bytes reais (chunk.length) em vez do
// `.length` de uma string (que conta unidades UTF-16, não bytes — impreciso
// para texto acentuado).
function lerBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        const limite   = maxBytes || 1024 * 16; // 16 KB máx padrão
        const pedacos   = [];
        let totalBytes  = 0;
        let abortado    = false;

        req.on("data", chunk => {
            if (abortado) return;
            totalBytes += chunk.length;
            if (totalBytes > limite) {
                abortado = true;
                try { req.destroy(); } catch (_) {}
                reject(new Error("Body excede " + limite + " bytes."));
                return;
            }
            pedacos.push(chunk);
        });
        req.on("end",   () => { if (!abortado) resolve(Buffer.concat(pedacos).toString("utf8")); });
        req.on("error", e  => { if (!abortado) reject(e); });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// HANDLERS DE ROTA
// ─────────────────────────────────────────────────────────────────────────────
// Por que cada rota é uma função nomeada em vez de um bloco if/else dentro do
// listener do servidor: o listener único acumulava TODAS as rotas (10+) numa
// única função, chegando a complexidade ciclomática >100 — qualquer alteração
// em uma rota exigia entender o fluxo de controle de todas as outras ao redor.
// Como função independente, cada rota fica testável e legível isoladamente,
// e adicionar uma rota nova não aumenta a complexidade das existentes.
//
// Assinatura comum: async function handleXxx(req, res, json, erro)
//   json(dados, status?) — responde com JSON (status default 200)
//   erro(msg, status?)   — responde com {ok:false, erro:msg} (status default 500)
// Ambos já fechados sobre o `res` da requisição atual (ver dispatchRequest).

// ─────────────────────────────────────────────────────────────────────────────
// FAVICON OPCIONAL NA PASTA DO SISTEMA
// Basta colocar um arquivo "favicon" (.ico, .png, .svg, .webp, .jpg, .jpeg ou
// .gif) na mesma pasta do consulta-estoque.js. A página sempre aponta para
// /favicon.ico e o servidor entrega o arquivo que encontrar (o tipo certo vai
// no Content-Type), lido a cada pedido: trocar o arquivo vale sem reiniciar.
// Só nomes fixos ("favicon.<extensão>"), nunca um caminho vindo da URL.
// ─────────────────────────────────────────────────────────────────────────────
const FAVICON_TIPOS = {
    ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml",
    ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif"
};
const FAVICON_ORDEM     = [".ico", ".png", ".svg", ".webp", ".jpg", ".jpeg", ".gif"];
const FAVICON_MAX_BYTES = 1024 * 1024; // 1 MB: ícone maior que isso é engano
let _faviconAvisado = "";

// Puro: escolhe o favicon numa lista de nomes de arquivo (sem diferenciar
// maiúsculas). Prioridade: .ico, .png, .svg, .webp, .jpg, .jpeg, .gif.
// Retorna { nome, tipo } ou null.
function _escolherFavicon(nomes) {
    const porExt = {};
    (Array.isArray(nomes) ? nomes : []).forEach(n => {
        const m = /^favicon(\.[a-z]+)$/i.exec(String(n));
        if (!m) return;
        const ext = m[1].toLowerCase();
        if (FAVICON_TIPOS[ext] && !porExt[ext]) porExt[ext] = String(n);
    });
    for (const ext of FAVICON_ORDEM) {
        if (porExt[ext]) return { nome: porExt[ext], tipo: FAVICON_TIPOS[ext] };
    }
    return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// LEITURA DE CÓDIGOS POR FOTO (lista personalizada)
// O leitor (ocr-digitos.js) e as redes treinadas (ocr-digitos-modelos.js)
// ficam na pasta do sistema e só são baixados pela tela quando o usuário
// usa o recurso. Nomes fixos, lidos uma vez e guardados em memória.
// ─────────────────────────────────────────────────────────────────────────────
const _arquivosOcr = { "ocr-digitos.js": null, "ocr-digitos-modelos.js": null };
async function _servirArquivoOcr(nome, res) {
    if (!Object.prototype.hasOwnProperty.call(_arquivosOcr, nome)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Arquivo desconhecido.");
        return;
    }
    if (!_arquivosOcr[nome]) {
        try {
            _arquivosOcr[nome] = await fs.promises.readFile(path.join(__dirname, nome));
        } catch (_) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" });
            res.end("Arquivo " + nome + " n\u00e3o encontrado na pasta do sistema.");
            return;
        }
    }
    const buf = _arquivosOcr[nome];
    res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Content-Length": buf.length,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
    });
    res.end(buf);
}
async function handleGetOcrLeitor(req, res)  { await _servirArquivoOcr("ocr-digitos.js", res); }
async function handleGetOcrModelos(req, res) { await _servirArquivoOcr("ocr-digitos-modelos.js", res); }

// ── Registro dos códigos digitados na leitura por foto (ocr-manual.log) ───────
// Quando a pessoa corrige um código lido errado, digita um código que o leitor
// não conseguiu ler ou adiciona um código que ele nem achou, a tela envia, só ao
// clicar em "Adicionar à lista", um registro curto dessas ocorrências. Serve para
// a manutenção futura entender por que o código teve que ser digitado à mão.
// Só chegam metadados (nome do arquivo, tamanho, posição na foto, o que foi lido
// e o que foi digitado): a foto nunca é enviada nem gravada. O arquivo tem uma
// linha JSON por ocorrência e é trocado por ocr-manual.anterior.log ao passar de 1 MB.
const ARQUIVO_LOG_OCR          = path.join(PASTA_DADOS, "ocr-manual.log");
const ARQUIVO_LOG_OCR_ANTERIOR = path.join(PASTA_DADOS, "ocr-manual.anterior.log");
const LOG_OCR_LIMITE_BYTES     = 1024 * 1024;
const LOG_OCR_MAX_EVENTOS      = 100;
const LOG_OCR_TIPOS            = ["manual", "correcao", "ilegivel_digitado"];
const LOG_OCR_STATUS           = ["ok", "corrigido", "duvida", "ilegivel", "manual"];
const LOG_OCR_ORIGENS_POSICAO  = ["leitor", "clique", "sem"];

function _ocrTextoCurto(v, max) {
    if (typeof v !== "string") return "";
    // Sem controles nem quebras de linha: cada ocorrência é UMA linha do arquivo.
    return v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function _ocrSoDigitosServidor(v, max) {
    if (typeof v !== "string" && typeof v !== "number") return "";
    return String(v).replace(/\D/g, "").slice(0, max);
}
function _ocrInteiro(v, min, max) {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const n = Math.round(v);
    return n >= min && n <= max ? n : null;
}
// Limpa o que veio da tela: só campos conhecidos, com tipo e tamanho conferidos.
// Qualquer outro campo (inclusive uma imagem, se alguém mandar) é descartado.
function _higienizarEventosOcr(bruto) {
    const lista = Array.isArray(bruto) ? bruto.slice(0, LOG_OCR_MAX_EVENTOS) : [];
    let descartados = Array.isArray(bruto) ? Math.max(0, bruto.length - lista.length) : 0;
    const eventos = [];
    lista.forEach(function(e) {
        if (!e || typeof e !== "object" || Array.isArray(e)) { descartados++; return; }
        if (LOG_OCR_TIPOS.indexOf(e.tipo) === -1) { descartados++; return; }
        const codigo = _ocrSoDigitosServidor(e.codigo, 20);
        if (!codigo) { descartados++; return; }
        const f = e.foto && typeof e.foto === "object" && !Array.isArray(e.foto) ? e.foto : {};
        let posicao = null;
        if (e.posicao && typeof e.posicao === "object") {
            const p = { x: _ocrInteiro(e.posicao.x, 0, 100000), y: _ocrInteiro(e.posicao.y, 0, 100000),
                        w: _ocrInteiro(e.posicao.w, 0, 100000), h: _ocrInteiro(e.posicao.h, 0, 100000) };
            if (p.x !== null && p.y !== null && p.w !== null && p.h !== null) posicao = p;
        }
        const conf = typeof e.confianca === "number" && Number.isFinite(e.confianca) && e.confianca >= 0 && e.confianca <= 1
            ? Math.round(e.confianca * 1000) / 1000 : null;
        eventos.push({
            tipo: e.tipo,
            codigo: codigo,
            lido: _ocrSoDigitosServidor(e.lido, 20),
            status: LOG_OCR_STATUS.indexOf(e.status) === -1 ? "" : e.status,
            confianca: conf,
            alternativas: Array.isArray(e.alternativas)
                ? e.alternativas.slice(0, 5).map(function(a) { return _ocrSoDigitosServidor(a, 20); }).filter(Boolean) : [],
            posicao: posicao,
            origemPosicao: posicao && LOG_OCR_ORIGENS_POSICAO.indexOf(e.origemPosicao) !== -1 ? e.origemPosicao : "sem",
            noEstoque: typeof e.noEstoque === "boolean" ? e.noEstoque : null,
            foto: {
                nome: _ocrTextoCurto(f.nome, 80),
                tamanho: _ocrInteiro(f.tamanho, 0, 2147483647),
                largura: _ocrInteiro(f.largura, 1, 100000),
                altura: _ocrInteiro(f.altura, 1, 100000),
                larguraOriginal: _ocrInteiro(f.larguraOriginal, 1, 100000),
                alturaOriginal: _ocrInteiro(f.alturaOriginal, 1, 100000), rotacao: _ocrInteiro(f.rotacao, 0, 270),
                indice: _ocrInteiro(f.indice, 1, 999),
                total: _ocrInteiro(f.total, 1, 999),
                detectados: _ocrInteiro(f.detectados, 0, 100000)
            }
        });
    });
    return { eventos: eventos, descartados: descartados };
}
// Versões do leitor, lidas do cabeçalho "@version" dos arquivos (para saber com
// qual versão o código teve que ser digitado). Guardadas depois da primeira leitura.
let _versoesOcrCache = null;
async function _versoesLeitorOcr(fsp) {
    if (fsp === fs.promises && _versoesOcrCache) return _versoesOcrCache;
    const ler = async function(nome) {
        try {
            const txt = String(await fsp.readFile(path.join(PASTA_DADOS, nome), "utf8")).slice(0, 4000);
            const m = /@version\s+([0-9][0-9A-Za-z.\-]*)/.exec(txt);
            return m ? m[1] : "?";
        } catch (_) { return "?"; }
    };
    const v = { leitor: await ler("ocr-digitos.js"), modelos: await ler("ocr-digitos-modelos.js") };
    if (fsp === fs.promises && v.leitor !== "?" && v.modelos !== "?") _versoesOcrCache = v;
    return v;
}
// Grava as ocorrências, uma linha JSON cada. Aceita dependências no último
// parâmetro (os testes usam um "fsp" falso, sem tocar o disco). As gravações
// entram numa fila, para duas requisições seguidas nunca se misturarem.
let _filaLogOcr = Promise.resolve();
function _registrarEventosOcr(eventos, deps) {
    const d = Object.assign({
        fsp: fs.promises, agora: function() { return new Date(); },
        caminho: ARQUIVO_LOG_OCR, anterior: ARQUIVO_LOG_OCR_ANTERIOR, limite: LOG_OCR_LIMITE_BYTES
    }, deps || {});
    const tarefa = _filaLogOcr.then(async function() {
        let tam = 0;
        try { tam = (await d.fsp.stat(d.caminho)).size; } catch (_) { tam = 0; }
        if (tam > d.limite) {
            // Windows não troca um arquivo que já existe: apaga o anterior antes. Se a troca
            // falhar (arquivo aberto em outro programa), a geração anterior se perde e o
            // arquivo continua crescendo; nenhuma ocorrência é perdida.
            try { await d.fsp.unlink(d.anterior); } catch (_) {}
            try { await d.fsp.rename(d.caminho, d.anterior); } catch (_) {}
        }
        const ver = await _versoesLeitorOcr(d.fsp);
        const quando = d.agora().toISOString();
        const linhas = eventos.map(function(e) {
            return JSON.stringify(Object.assign({ quando: quando, leitor: ver.leitor, modelos: ver.modelos }, e));
        }).join("\n") + "\n";
        await d.fsp.appendFile(d.caminho, linhas, "utf8");
        return eventos.length;
    });
    _filaLogOcr = tarefa.catch(function() {});
    return tarefa;
}
async function handlePostOcrLog(req, res, json, erro) {
    let body;
    try { body = await lerBody(req, 1024 * 48); } catch (e) { erro("Corpo da requisição inválido: " + e.message, 400); return; }
    let parsed;
    try { parsed = JSON.parse(body); } catch (_) { erro("Conteúdo JSON inválido.", 400); return; }
    if (!parsed || !Array.isArray(parsed.eventos)) { erro("O campo 'eventos' (lista) é obrigatório.", 400); return; }
    const h = _higienizarEventosOcr(parsed.eventos);
    if (!h.eventos.length) { json({ ok: true, gravados: 0, descartados: h.descartados }); return; }
    try {
        await _registrarEventosOcr(h.eventos);
    } catch (e) {
        logErro("Não foi possível gravar o registro da leitura por foto: " + (e && e.message ? e.message : e));
        erro("Não foi possível gravar o registro.", 500);
        return;
    }
    const manuais = h.eventos.filter(function(e) { return e.tipo === "manual"; }).length;
    const outros = h.eventos.length - manuais;
    logTs("Leitura por foto: " + h.eventos.length + (h.eventos.length === 1 ? " código digitado registrado" : " códigos digitados registrados") +
          " em ocr-manual.log (" + manuais + (manuais === 1 ? " acrescentado" : " acrescentados") + " à mão, " +
          outros + (outros === 1 ? " corrigido ou não lido" : " corrigidos ou não lidos") + ").");
    json({ ok: true, gravados: h.eventos.length, descartados: h.descartados });
}

// Todos os códigos conhecidos do banco (catálogo completo + lista
// personalizada), para a leitura por foto conferir o que leu.
async function handleGetCodigos(req, res, json) {
    // Sem o estoque carregado, só a lista personalizada seria enviada, e a leitura
    // por foto marcaria quase tudo como "fora do estoque": melhor não enviar nada.
    if (!_catalogoCompleto || !_catalogoCompleto.length) { json({ codigos: [] }); return; }
    const vistos = new Set();
    (_catalogoCompleto || []).forEach(it => { if (it && it.codigo != null) vistos.add(String(it.codigo)); });
    Object.keys(_lpEstoquesReais || {}).forEach(c => vistos.add(String(c)));
    json({ codigos: Array.from(vistos) });
}

async function handleGetFavicon(req, res) {
    const semIcone = () => {
        if (res.headersSent) return;
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" });
        res.end("Sem favicon na pasta do sistema.");
    };
    let nomes = [];
    try { nomes = await fs.promises.readdir(PASTA_DADOS); } catch (_) { return semIcone(); }
    const escolhido = _escolherFavicon(nomes);
    if (!escolhido) return semIcone();
    const caminho = path.join(PASTA_DADOS, escolhido.nome);
    let st;
    try { st = await fs.promises.stat(caminho); } catch (_) { return semIcone(); }
    if (!st.isFile() || st.size === 0 || st.size > FAVICON_MAX_BYTES) {
        const aviso = escolhido.nome + ":" + st.size;
        if (_faviconAvisado !== aviso) {
            _faviconAvisado = aviso;
            logTs("AVISO: " + escolhido.nome + " ignorado (vazio, maior que 1 MB ou n\u00e3o \u00e9 arquivo).");
        }
        return semIcone();
    }
    const etag = '"' + st.size.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"';
    const cab = {
        "Content-Type": escolhido.tipo,
        "Cache-Control": "no-cache",
        "ETag": etag,
        "X-Content-Type-Options": "nosniff"
    };
    // SVG pode conter script: aberto direto, não executa nada.
    if (escolhido.tipo === "image/svg+xml") cab["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
    if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, cab);
        res.end();
        return;
    }
    let buf;
    try { buf = await fs.promises.readFile(caminho); } catch (_) { return semIcone(); }
    cab["Content-Length"] = buf.length;
    res.writeHead(200, cab);
    res.end(buf);
}

async function handleGetRoot(req, res, json, erro) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(gerarHTML());
}

// "Sessão" de busca estendida para o Modo Automático: retorna o próximo lote
// de itens do catálogo completo (_catalogoCompleto), a partir do offset que
// o PRÓPRIO CLIENTE informa (?offset=N — tipicamente quantos itens ele já
// tem carregados). Lote limitado a LIMITE_SESSAO_BUSCA para não travar o
// navegador com um payload grande de uma vez. Rota totalmente sem estado no
// servidor — ver achado #F no comentário de _catalogoCompleto, acima.
// ─────────────────────────────────────────────────────────────────────────────
// SSE — Server-Sent Events (substitui o polling de 1800ms no cliente)
// O cliente abre EventSource('/api/sse') e recebe "dados" quando o catálogo
// muda (após carregarItens, marcar-usado, resetar-usados) — em vez de
// consultar /api/itens a cada 1,8s independente de haver mudança.
// ─────────────────────────────────────────────────────────────────────────────
const _sseClients = new Set();  // Set<{res, intervalo}> — um por aba aberta

// Cleanup único e centralizado de um cliente SSE: remove do Set e cancela o
// timer de ping. Usado nos 3 pontos onde um cliente pode "sair" (escrita
// falhou em emitirEventoSse, ping falhou, ou a conexão fechou) — antes cada
// um repetia a mesma dupla remoção/clearInterval; achado de auditoria: o
// catch de emitirEventoSse fazia a remoção do Set mas NÃO cancelava
// cliente.intervalo, deixando um setInterval órfão vivo por até 25s (até o
// próprio ping falhar e se autolimpar) — inofensivo na prática (autocura),
// mas inconsistente. Centralizar remove a duplicação E a inconsistência.
function _removerClienteSse(cliente) {
    _sseClients.delete(cliente);
    clearInterval(cliente.intervalo);
}

function emitirEventoSse(evento, dados) {
    const msg = "event: " + evento + "\ndata: " + JSON.stringify(dados || {}) + "\n\n";
    for (const cliente of _sseClients) {
        try { cliente.res.write(msg); } catch (_) { _removerClienteSse(cliente); }
    }
}

async function handleSse(req, res) {
    res.writeHead(200, {
        "Content-Type":  "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection":    "keep-alive",
        "X-Accel-Buffering": "no"  // evita buffer em proxies nginx
    });
    res.flushHeaders();

    // `cliente` é declarado ANTES do setInterval que o referencia (achado #3
    // da revisão 2026-07-11: antes a ordem era invertida — funcionava porque
    // o callback só roda 25s depois, quando `cliente` já existe, mas forçava
    // o leitor a pular pra frente pra entender a referência).
    const cliente = { res, intervalo: null };
    _sseClients.add(cliente);

    // Ping a cada 25s — mantém o TCP vivo e avisa o cliente se cair
    cliente.intervalo = setInterval(function() {
        try { res.write(": ping\n\n"); } catch (_) { _removerClienteSse(cliente); }
    }, 25000);

    // Notifica o estado atual imediatamente ao conectar
    res.write("event: dados\ndata: " + JSON.stringify({ carregando: _carregando, total: _itensBrutos.length }) + "\n\n");

    req.once("close", function() { _removerClienteSse(cliente); });
}

async function handleBuscarMaisItens(req, res, json, erro) {
    if (!_catalogoCompleto.length) {
        json({ ok: true, itens: [], temMais: false, totalCatalogo: 0, proximoOffset: 0 });
        return;
    }

    // offset vem do cliente (quantos itens ele já tem) — nunca de um contador
    // global no servidor. Entrada inválida/ausente cai em 0 (reinicia do
    // início do catálogo estendido) em vez de quebrar a requisição.
    let offsetPedido = 0;
    try {
        const urlReq = new URL(req.url || "/", "http://localhost:" + PORTA);
        const raw    = parseInt(urlReq.searchParams.get("offset") || "0", 10);
        if (Number.isFinite(raw) && raw >= 0) offsetPedido = raw;
    } catch (_) { /* URL malformada — segue com offsetPedido = 0 */ }

    const inicio = Math.min(offsetPedido, _catalogoCompleto.length);
    const fim    = Math.min(inicio + LIMITE_SESSAO_BUSCA, _catalogoCompleto.length);
    const lote   = _catalogoCompleto.slice(inicio, fim).map(_itemParaCliente);
    logTs("Busca estendida: sess\u00e3o serviu " + _qtd(lote.length, "item", "itens") + " (\u00edndices " +
          inicio + "\u2013" + (fim - 1) + " de " + _catalogoCompleto.length + ", offset pedido=" + offsetPedido + ").");
    json({
        ok:            true,
        itens:         lote,
        proximoOffset: fim, // cliente usa este valor na próxima chamada
        temMais:       fim < _catalogoCompleto.length,
        totalCatalogo: _catalogoCompleto.length
    });
}

function _itemParaCliente(item) {
    return {
        codigo:      item.codigo,
        descricao:   item.descricao,
        codbarras:   item.codbarras,
        estoque:     item.estoque,
        preco:       item.preco,
        custo:       item.custo == null ? null : item.custo,
        ultimaVenda: item.ultimaVenda,
        usado:       !!_usados[item.codigo]
    };
}

async function handleGetItens(req, res, json, erro) {
    if (_itensJsonCache === null) _itensJsonCache = JSON.stringify(_itensOrdenados.map(_itemParaCliente));
    const meta = JSON.stringify({
        ok:              true,
        carregando:      _carregando,
        erro:            _erroConexao,
        total:           _itensBrutos.length,
        totalUsados:     _usadosCount,
        itensAbaixoMin:  _itensAbaixoMin,
        estoqueMinimo:   _cfgVivo.estoqueMinimo,
        margemCusto:     _cfgVivo.margemCusto,
        ultimaAtualiz:   _ultimaAtualiz ? _ultimaAtualiz.toISOString() : null,
        camposLog:       _camposLog,
        anoAtual:        ANO_ATUAL,
        lpEstoquesReais: _lpEstoquesReais,
        // false = códigos ausentes de lpEstoquesReais NÃO foram confirmados
        // como inexistentes (consulta falhou/parcial ou lista mudou depois).
        lpConfiavel:     _lpConfiavel
    });
    // Anexa o array já serializado (cacheado) ao objeto de metadados.
    json(meta.slice(0, -1) + ',"itens":' + _itensJsonCache + "}");
}

async function handleMarcarUsado(req, res, json, erro) {
    let body;
    try { body = await lerBody(req); } catch (e) { erro("Corpo da requisição inválido: " + e.message, 400); return; }
    let parsed;
    try { parsed = JSON.parse(body); } catch (_) { erro("Conteúdo JSON inválido.", 400); return; }

    // Cap de tamanho consistente com _sanitizarListaPersonalizada (50 chars):
    // sem isso, um POST malformado/malicioso com um "codigo" arbitrariamente
    // longo entraria como chave em _usados e seria persistido em
    // usados-estoque.json sem limite — mesmo em rede interna, nada exige
    // aceitar uma chave de tamanho ilimitado num Object que vira JSON em disco.
    const codigo = String(parsed && parsed.codigo != null ? parsed.codigo : "").trim().slice(0, 50);
    if (!codigo) { erro("O campo 'codigo' é obrigatório.", 400); return; }

    // Lookup O(1) via Set (substitui _itensBrutos.some(i => i.codigo === codigo))
    const existeNosBrutos = _codigosSet.has(codigo);
    if (!existeNosBrutos) {
        // Marca mesmo assim para robustez (item pode ter sumido após refresh)
        logTs("AVISO: marcar-usado para código não encontrado nos itens: " + codigo);
    }

    // Mantém _usadosCount em sincronia (incrementa apenas se era novo)
    if (!_usados[codigo]) _usadosCount++;
    _usados[codigo] = true;
    reordenarFila();
    salvarUsados();
    logTs("Marcado como usado: " + codigo);
    json({ ok: true });
    emitirEventoSse("dados", { totalUsados: _usadosCount });
}

async function handleResetarUsados(req, res, json, erro) {
    const n = _usadosCount;
    _usados      = Object.create(null);
    _usadosCount = 0;
    reordenarFila();
    salvarUsados();
    logTs("Usados resetados — " + _qtd(n, "item voltou", "itens voltaram") + " à fila.");
    json({ ok: true, liberados: n });
    emitirEventoSse("dados", { totalUsados: 0 });
}

// Lida pelo cliente ao carregar a página (DOMContentLoaded), igual ao que
// handleGetItens já faz para o estado "usado" de cada item.
async function handleGetListaPersonalizada(req, res, json, erro) {
    json({ ok: true, itens: _listaPersonalizada });
}

// Grava a lista inteira (substitui a anterior) e persiste em disco
// imediatamente — mesma filosofia de marcar-usado/resetar-usados.
async function handlePostListaPersonalizada(req, res, json, erro) {
    let body;
    try { body = await lerBody(req, 1024 * 64); } catch (e) { erro("Corpo da requisição inválido: " + e.message, 400); return; }
    let parsed;
    try { parsed = JSON.parse(body); } catch (_) { erro("Conteúdo JSON inválido.", 400); return; }
    if (!parsed || !Array.isArray(parsed.itens)) { erro("O campo 'itens' (lista) é obrigatório.", 400); return; }

    const resultadoSanitizado = _sanitizarListaPersonalizada(parsed.itens);
    _listaPersonalizada = resultadoSanitizado.itens;
    // A lista mudou: o mapa atual não cobre (ainda) os códigos novos.
    _lpVersao++;
    _lpConfiavel = false;
    salvarListaPersonalizadaDisco();
    logTs("Lista personalizada salva: " + _qtd(_listaPersonalizada.length, "c\u00f3digo", "c\u00f3digos") + "." +
          (resultadoSanitizado.duplicatas ? " (" + _qtd(resultadoSanitizado.duplicatas, "duplicata removida", "duplicatas removidas") + ")" : "") +
          (resultadoSanitizado.cortados   ? " (" + _qtd(resultadoSanitizado.cortados, "ignorado", "ignorados") + " por exceder o limite de " + resultadoSanitizado.limite + ")" : ""));
    // Devolve a lista JÁ sanitizada (sem duplicatas, capada em MAX_ITENS_LP)
    // para o cliente atualizar _lpDados com o que REALMENTE foi persistido —
    // sem isto, se o texto colado pelo usuário tivesse duplicatas, a UI
    // continuava mostrando a contagem/lista de ANTES da deduplicação até o
    // próximo F5, uma divergência silenciosa entre tela e disco. duplicatasRemovidas
    // e cortadosPorLimite vão separados (motivos diferentes) pra UI nunca
    // atribuir ao motivo errado — ver salvarListaPersonalizada() no cliente.
    json({
        ok: true,
        total: _listaPersonalizada.length,
        itens: _listaPersonalizada,
        duplicatasRemovidas: resultadoSanitizado.duplicatas,
        cortadosPorLimite:   resultadoSanitizado.cortados
    });

    // FIX (2026-07-27): _lpEstoquesReais só é (re)calculado dentro de
    // carregarItens() — sem isto, um código RECÉM-adicionado ficava fora
    // dele até o próximo ciclo natural de poll/SSE, e o cliente (que já
    // tinha o código novo em _lpDados, mas não em _lpEstoquesReais) achava
    // que ele "não existe mais no banco" só por estar temporariamente
    // desatualizado — o alerta sumia sozinho assim que o próximo poll
    // acontecia, o que confundia (parecia ser passageiro sem motivo claro).
    // Dispara em background (não atrasa a resposta desta requisição, que já
    // foi enviada acima) — mesmo padrão do /api/atualizar.
    // Se já houver carga em andamento ela usou a lista ANTERIOR — fica
    // pendente e roda logo em seguida (antes o pedido era descartado).
    _solicitarRecarga("lista personalizada salva");
}

async function handlePostAtualizar(req, res, json, erro) {
    if (_loadLock || _carregando) {
        json({ ok: false, erro: "Já existe um carregamento em andamento. Aguarde." });
        return;
    }
    // Inicia ANTES de responder: carregarItens() liga _carregando de forma
    // síncrona, então o poll seguinte do cliente nunca vê "!carregando" com os
    // dados antigos (o que a sincronização do Modo Automático trataria como frescos).
    carregarItens().catch(e => logErro("ERRO /api/atualizar: " + _mensagemErro(e)));
    json({ ok: true, mensagem: "Iniciando atualiza\u00e7\u00e3o..." });
}

// Só a própria máquina pode encerrar o servidor (o .bat roda nela). O endereço
// vem do socket TCP — não de cabeçalho, que o cliente poderia forjar.
function _requisicaoLocal(req) {
    const ip = (req && req.socket && req.socket.remoteAddress) || "";
    return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

async function handlePostEncerrar(req, res, json, erro) {
    if (!_requisicaoLocal(req)) {
        logErro("AVISO: pedido de encerramento recusado (origem n\u00e3o local: " +
                String(req.socket && req.socket.remoteAddress) + ").");
        erro("Encerramento permitido apenas a partir desta m\u00e1quina.", 403);
        return;
    }
    // Sai só depois de a resposta ser enviada; o timer cobre um "finish" que não chegue.
    let saiu = false;
    const sair = () => { if (!saiu) { saiu = true; _encerrarProcesso("pedido local de encerramento", 0); } };
    res.once("finish", () => setImmediate(sair));
    setTimeout(sair, 1000).unref();
    json({ ok: true, mensagem: "Encerrando servidor." });
}

async function handleGetStatus(req, res, json, erro) {
    json({
        ok:           true,
        carregando:   _carregando,
        erro:         _erroConexao,
        total:        _itensBrutos.length,
        totalUsados:  _usadosCount,
        ultimaAtualiz: _ultimaAtualiz ? _ultimaAtualiz.toISOString() : null,
        anoAtual:     ANO_ATUAL,
        porta:        PORTA,
        banco:        _cfgVivo.fbHost + ":" + _cfgVivo.fbPath, // config VIVA (antes: valor do boot)
        camposLog:    _camposLog
    });
}

async function handleGetConfig(req, res, json, erro) {
    json({
        ok:                 true,
        fbHost:             _cfgVivo.fbHost,
        fbPort:             _cfgVivo.fbPort,
        fdbPath:            _cfgVivo.fbPath,
        fbUser:             _cfgVivo.fbUser,
        // SEGURANÇA: a senha NUNCA é devolvida em texto puro pela API — só um
        // booleano indicando se já existe uma senha salva. O cliente usa isso
        // pra exibir o placeholder certo; deixar o campo em branco ao salvar
        // mantém a senha atual (ver handlePostConfig), mesmo padrão usado por
        // qualquer formulário de troca de senha.
        senhaConfigurada:   !!_cfgVivo.fbPassword,
        portaEstoque:       _cfgVivo.portaEstoque,
        appName:            _cfgVivo.appName,
        proibidosExtra:     _cfgVivo.proibidosExtra,
        estoqueMinimo:      _cfgVivo.estoqueMinimo,
        margemCusto:        _cfgVivo.margemCusto,
        maxItens:           _cfgVivo.maxItens,
        proibidosEmbutidos: PROIBIDOS_EMBUTIDOS,
        // Mesma regra de senhaConfigurada: nenhuma senha sai pela API, nem a padrão.
        defaults: Object.assign({}, DEFAULTS, { fbPassword: undefined })
    });
}

// ── Helpers de handlePostConfig (extraídos para reduzir a complexidade da
// função principal — cada um trata um aspecto isolado da requisição) ─────────

// Lê e valida o body, retornando os valores já normalizados ou null (e já
// responde com o erro 400 apropriado) se algo for inválido.
async function _lerEValidarPayloadConfig(req, erro) {
    let body;
    try { body = await lerBody(req, 1024 * 64); } catch (e) { erro("Corpo da requisição inválido: " + e.message, 400); return null; }
    let parsed;
    try { parsed = JSON.parse(body); } catch (_) { erro("Conteúdo JSON inválido.", 400); return null; }
    if (!parsed || typeof parsed !== "object") { erro("Dados da requisição inválidos.", 400); return null; }

    const novaPortaFb   = parseInt(parsed.fbPort       || String(DEFAULTS.fbPort), 10);
    const novaPortaHttp = parseInt(parsed.portaEstoque || String(PORTA), 10);
    const novoEstMin    = parsed.estoqueMinimo != null ? parseFloat(parsed.estoqueMinimo) : _cfgVivo.estoqueMinimo;
    const novoMaxItens  = parsed.maxItens      != null ? parseInt(parsed.maxItens, 10)    : _cfgVivo.maxItens;
    const novaMargem    = parsed.margemCusto   != null ? _normalizarMargemCusto(parsed.margemCusto) : _cfgVivo.margemCusto;
    if (!_portaValida(novaPortaFb, 1))                { erro("Porta do Firebird inv\u00e1lida (1\u2013" + PORTA_MAX + ").", 400); return null; }
    if (!_portaValida(novaPortaHttp, PORTA_HTTP_MIN)) { erro("Porta HTTP inv\u00e1lida (" + PORTA_HTTP_MIN + "\u2013" + PORTA_MAX + ").", 400); return null; }
    if (!Number.isFinite(novoEstMin) || novoEstMin < 0 || novoEstMin > 9999)  { erro("Estoque mínimo inválido (0–9999).", 400); return null; }
    if (novaMargem === null)                          { erro("Acr\u00e9scimo sobre o custo inv\u00e1lido (0\u2013" + MARGEM_CUSTO_MAXIMA + ").", 400); return null; }
    if (!Number.isInteger(novoMaxItens) || novoMaxItens < 100 || novoMaxItens > MAX_ITENS_TETO)  { erro("Máximo de itens inválido (100–" + MAX_ITENS_TETO + ").", 400); return null; }

    // Mesma normalização do navegador (engine): aceita texto em qualquer
    // separador, JSON ou array, e devolve o formato aceito.
    const novosProibExtra = _engine._normalizarListaProibidos(
        parsed.proibidosExtra == null ? "" : parsed.proibidosExtra
    ).termos;

    return {
        fbHost:        String(parsed.fbHost     || "").trim() || _cfgVivo.fbHost,
        fbPath:        String(parsed.fdbPath    || "").trim() || _cfgVivo.fbPath,
        fbUser:        String(parsed.fbUser     || "").trim() || _cfgVivo.fbUser,
        fbPassword:    String(parsed.fbPassword || "").trim() || _cfgVivo.fbPassword,
        appName:       String(parsed.appName    || "").trim() || _cfgVivo.appName,
        fbPort:        novaPortaFb,
        portaEstoque:  novaPortaHttp,
        estoqueMinimo: novoEstMin,
        margemCusto:   novaMargem,
        maxItens:      novoMaxItens,
        proibidosExtra: novosProibExtra
    };
}

// Compara o payload normalizado contra _cfgVivo e retorna quais grupos de
// configuração mudaram — usado para decidir o que persistir/recarregar.
function _detectarMudancasConfig(novo) {
    return {
        dbMudou:       novo.fbHost !== _cfgVivo.fbHost   || novo.fbPath !== _cfgVivo.fbPath ||
                       novo.fbPort !== _cfgVivo.fbPort   || novo.fbUser !== _cfgVivo.fbUser ||
                       novo.fbPassword !== _cfgVivo.fbPassword,
        probMudou:     JSON.stringify(novo.proibidosExtra) !== JSON.stringify(_cfgVivo.proibidosExtra),
        estMinMudou:   novo.estoqueMinimo !== _cfgVivo.estoqueMinimo,
        margemMudou:   novo.margemCusto   !== _cfgVivo.margemCusto,
        maxItensMudou: novo.maxItens      !== _cfgVivo.maxItens,
        portaHMudou:   novo.portaEstoque  !== _cfgVivo.portaEstoque,
        nameMudou:     novo.appName       !== _cfgVivo.appName
    };
}

// Persiste em config.json, preservando campos de outros módulos que não
// passam por esta tela (merge sobre o arquivo existente, não substituição).
function _persistirConfig(novo) {
    const cfgNovo = Object.assign(_lerConfigParaMerge(), {
        appName:        novo.appName,
        fbHost:         novo.fbHost,
        fbPort:         novo.fbPort,
        fdbPath:        novo.fbPath,
        fbUser:         novo.fbUser,
        fbPassword:     novo.fbPassword,
        portaEstoque:   novo.portaEstoque,
        estoqueMinimo:  novo.estoqueMinimo,
        margemCusto:    novo.margemCusto,
        maxItens:       novo.maxItens,
        proibidos:      novo.proibidosExtra
    });

    // Host informado na tela de Configurações é escolha do usuário: limpa a
    // marca de auto-detecção, para a varredura nunca mais substituí-lo.
    if (cfgNovo.fbHost && String(cfgNovo.fbHost).trim()) cfgNovo.fbHostAuto = false;
    _gravarJsonAtomicoSync(CONFIG_PATH, cfgNovo); // pode lançar — chamador trata
}

async function handlePostConfig(req, res, json, erro) {
    const novo = await _lerEValidarPayloadConfig(req, erro);
    if (!novo) return; // erro já respondido por _lerEValidarPayloadConfig

    const mud = _detectarMudancasConfig(novo);
    const reiniciarNecessario = mud.portaHMudou || mud.nameMudou;

    try {
        _persistirConfig(novo);
        logTs("Config salvo: " + CONFIG_PATH);
    } catch (e) {
        erro("Falha ao salvar o config.json: " + e.message, 500);
        return;
    }

    // Aplica imediatamente as configurações que não precisam de restart
    Object.assign(_cfgVivo, {
        fbHost: novo.fbHost, fbPath: novo.fbPath, fbPort: novo.fbPort, fbUser: novo.fbUser,
        fbPassword: novo.fbPassword, portaEstoque: novo.portaEstoque, appName: novo.appName,
        estoqueMinimo: novo.estoqueMinimo, margemCusto: novo.margemCusto, maxItens: novo.maxItens,
        proibidosExtra: novo.proibidosExtra
    });
    if (novo.fbHost && String(novo.fbHost).trim()) _cfgVivo.fbHostAuto = false;

    // Invalida cache do HTML se o nome da app, estoque mínimo, maxItens ou a
    // lista de proibidos mudou (o cliente usa _S.proibidosExtra na
    // verificação defensiva do modo automático — precisa ficar atual)
    // (o acréscimo sobre o custo também vai no estado inicial do cliente; não pede recarga do banco)
    if (mud.nameMudou || mud.estMinMudou || mud.maxItensMudou || mud.probMudou || mud.margemMudou) _htmlCache = null;

    // Reconstrói regex de proibidos se a lista mudou
    if (mud.probMudou) _refazerProibidos(novo.proibidosExtra);

    // Recarrega dados do banco se conexão, proibidos, estoque mínimo ou maxItens
    // mudaram. Com carga em andamento (que leu a config ANTERIOR), a recarga
    // fica pendente e roda sozinha em seguida.
    const precisaRecarregar = mud.dbMudou || mud.probMudou || mud.estMinMudou || mud.maxItensMudou;
    const msgs = [];
    if (precisaRecarregar) {
        logTs("Config alterado \u2014 solicitando recarga dos itens...");
        const situacao = _solicitarRecarga("config alterado");
        msgs.push(situacao === "iniciada"
            ? "Dados sendo recarregados do banco."
            : "Configura\u00e7\u00f5es salvas \u2014 ser\u00e3o aplicadas automaticamente assim que o carregamento em andamento terminar.");
    }
    // O acréscimo sobre o custo vale na hora em todas as telas abertas: o evento
    // faz cada uma buscar os dados de novo (a resposta já traz o acréscimo atual).
    if (mud.margemMudou) emitirEventoSse("dados", { carregando: _carregando, total: _itensBrutos.length });
    if (reiniciarNecessario) {
        msgs.push("Reinicie o servidor para aplicar: " +
            [mud.nameMudou ? "nome da aplicação" : null, mud.portaHMudou ? "porta HTTP" : null]
                .filter(Boolean).join(" e ") + ".");
    }

    json({ ok: true, reiniciarNecessario, mensagem: msgs.join(" ") || "Configurações salvas com sucesso." });
}

// Grava só o acréscimo sobre o custo no config.json, mantendo as demais chaves
// (inclusive a marca de detecção automática do servidor do banco). Se o arquivo
// existe mas não pode ser lido, nada é gravado: escrever por cima apagaria a
// conexão com o banco.
function _gravarMargemCusto(caminho, margem) {
    let atual = {};
    if (fs.existsSync(caminho)) {
        atual = _lerJsonPersistido(caminho, "config.json");
        if (!atual || typeof atual !== "object" || Array.isArray(atual)) {
            throw new Error("o config.json está ilegível; corrija-o antes de salvar");
        }
    }
    atual.margemCusto = margem;
    _gravarJsonAtomicoSync(caminho, atual);
}

// Muda somente o acréscimo sobre o custo (engrenagem do Modo Automático). A rota
// /api/config exige o formulário completo e não serve para alterar um único valor.
async function handlePostMargemCusto(req, res, json, erro) {
    let corpo;
    try { corpo = JSON.parse(await lerBody(req, 1024)); } catch (_) { erro("Conteúdo JSON inválido.", 400); return; }
    const margem = _normalizarMargemCusto(corpo && corpo.margemCusto);
    if (margem === null) { erro("Acr\u00e9scimo sobre o custo inv\u00e1lido (0\u2013" + MARGEM_CUSTO_MAXIMA + ").", 400); return; }
    try {
        _gravarMargemCusto(CONFIG_PATH, margem);
    } catch (e) {
        logErro("ERRO ao salvar o acr\u00e9scimo sobre o custo: " + e.message);
        erro("Falha ao salvar o config.json: " + e.message, 500);
        return;
    }
    if (margem !== _cfgVivo.margemCusto) {
        _cfgVivo.margemCusto = margem;
        _htmlCache = null;
        logTs("Acr\u00e9scimo sobre o custo alterado para " + String(margem).replace(".", ",") + "%.");
        emitirEventoSse("dados", { carregando: _carregando, total: _itensBrutos.length });
    }
    json({ ok: true, margemCusto: margem });
}

// ── Tabela de despacho ────────────────────────────────────────────────────────
// Chave: "MÉTODO caminho". Adicionar uma rota nova = adicionar uma linha aqui
// + a função handler correspondente acima — não toca em nenhuma rota existente.
const ROTAS = {
    "GET /":                              handleGetRoot,
    "GET /index.html":                    handleGetRoot,
    "GET /favicon.ico":                   handleGetFavicon,
    "GET /api/buscar-mais-itens":         handleBuscarMaisItens,
    "GET /api/sse":                        handleSse,
    "GET /api/itens":                     handleGetItens,
    "GET /api/codigos":                   handleGetCodigos,
    "GET /ocr/ocr-digitos.js":            handleGetOcrLeitor,
    "GET /ocr/ocr-digitos-modelos.js":    handleGetOcrModelos,
    "POST /api/ocr-log":                  handlePostOcrLog,
    "POST /api/marcar-usado":             handleMarcarUsado,
    "POST /api/resetar-usados":           handleResetarUsados,
    "GET /api/lista-personalizada":       handleGetListaPersonalizada,
    "POST /api/lista-personalizada":      handlePostListaPersonalizada,
    "POST /api/atualizar":                handlePostAtualizar,
    "GET /api/status":                    handleGetStatus,
    "GET /api/config":                    handleGetConfig,
    "POST /api/config":                   handlePostConfig,
    "POST /api/margem-custo":             handlePostMargemCusto,
    "POST /api/encerrar":                 handlePostEncerrar
};

// ─────────────────────────────────────────────────────────────────────────────
// SERVIDOR HTTP
// ─────────────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
    // URL parsing fora do try/catch principal causa unhandled async rejection se req.url
    // for malformado — Node.js aborta a conexao TCP e o browser recebe "Failed to fetch".
    // Tratado em bloco proprio para garantir resposta em qualquer cenario.
    let urlParsed, rota;
    try {
        urlParsed = new URL(req.url || "/", "http://localhost:" + PORTA);
        rota = urlParsed.pathname;
    } catch (_) {
        if (!res.headersSent) {
            res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Bad Request");
        }
        return;
    }

    // Segurança: evita headers duplicados + protege JSON.stringify contra campos nao-serializaveis
    const json = (data, status) => {
        if (res.headersSent) return;
        let body;
        try {
            body = typeof data === "string" ? data : JSON.stringify(data);
        } catch (e) {
            body = JSON.stringify({ ok: false, erro: "Falha ao serializar a resposta: " + String(e.message || e) });
            status = 500;
        }
        res.writeHead(status || 200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(body);
    };
    const erro = (msg, status) => json({ ok: false, erro: msg }, status || 500);

    res.on("error", e => logTs("AVISO res[" + rota + "]: " + e.message));

    // ── Proteção contra CSRF cross-origin em rotas de mutação ──────────────────
    // achado #D da revisão 2026-08-06: nenhuma rota POST validava de onde a
    // requisição vinha. Como o servidor nunca envia cabeçalhos CORS permissivos
    // (Access-Control-Allow-Origin), um `fetch()` cross-origin com JSON normal
    // já é bloqueado pelo navegador — MAS só porque `Content-Type:
    // application/json` força um preflight. Um site malicioso aberto na mesma
    // rede local (ex.: outra aba do mesmo funcionário) pode contornar isso
    // enviando o MESMO corpo JSON com `Content-Type: text/plain`, que é um
    // "simple request" e NÃO dispara preflight — o navegador envia a
    // requisição mesmo assim, e como este servidor nunca checava o cabeçalho,
    // ela era aceita e executada (ex.: reescrever fbHost/fbPassword via
    // POST /api/config, marcar itens como usados, apagar a lista
    // personalizada). Exigir um cabeçalho CUSTOMIZADO (X-Requested-With) força
    // TODO POST — mesmo com Content-Type simples — a passar por preflight;
    // como não há Access-Control-Allow-Origin, o preflight falha e o
    // navegador nunca chega a enviar a requisição de verdade. O cliente deste
    // próprio app já envia esse cabeçalho em toda chamada (ver apiFetch()) —
    // nenhuma funcionalidade legítima é afetada, inclusive entre máquinas
    // diferentes da mesma rede local (isto não é uma restrição de
    // firewall/CORS, é validação de origem da requisição).
    if (req.method === "POST" && rota.indexOf("/api/") === 0) {
        const origemConfiavel = req.headers["x-requested-with"] === "XMLHttpRequest";
        if (!origemConfiavel) {
            logErro("AVISO: POST " + rota + " bloqueado — cabeçalho X-Requested-With ausente/inválido (possível origem externa).");
            erro("Requisição rejeitada: cabeçalho obrigatório ausente.", 403);
            return;
        }
    }

    const handler = ROTAS[req.method + " " + rota];
    try {
        if (handler) {
            await handler(req, res, json, erro);
            return;
        }
        if (!res.headersSent) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Rota não encontrada: " + rota);
        }
    } catch (e) {
        logErro("ERRO na requisição [" + rota + "]: " + String(e.message || e));
        erro("Erro interno do servidor.", 500);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// ENCERRAMENTO E ERROS GLOBAIS
// ─────────────────────────────────────────────────────────────────────────────
// Grava de forma síncrona o que ainda estiver no debounce antes de sair.
function _encerrarProcesso(motivo, codigo) {
    logTs("Encerrando servidor (" + motivo + ")...");
    _gravadorUsados.descarregarSync();
    _gravadorLista.descarregarSync();
    process.exit(codigo);
}

function iniciarServidor() {
    server.on("error", err => {
        if (err.code === "EADDRINUSE") {
            logErro("ERRO: Porta " + PORTA + " j\u00e1 est\u00e1 em uso.");
            logTs("Adicione 'portaEstoque': XXXX no config.json para usar outra porta.");
        } else {
            logErro("ERRO no servidor: " + _mensagemErro(err));
        }
        _encerrarProcesso("erro no servidor HTTP", 1);
    });

    // Mantém o processo vivo após erro inesperado (ferramenta de loja, sem
    // supervisor), mas registra em stderr para não passar despercebido.
    process.on("uncaughtException",  e => logErro("[UNCAUGHT] " + String(e && (e.stack || e))));
    process.on("unhandledRejection", r => logErro("[REJECTION] " + String(r && (r.stack || r))));
    process.on("SIGINT",  () => _encerrarProcesso("SIGINT", 0));
    process.on("SIGTERM", () => _encerrarProcesso("SIGTERM", 0));
    // Windows: fechar a janela do console (botão X) chega ao Node como SIGHUP,
    // com alguns segundos antes do encerramento forçado — tempo de gravar.
    process.on("SIGHUP",  () => _encerrarProcesso("janela fechada (SIGHUP)", 0));

    // 0.0.0.0 de propósito: outras máquinas da rede da loja acessam a interface.
    server.listen(PORTA, "0.0.0.0", () => {
        logTs("\u2550".repeat(50));
        logTs(APP_NAME + " \u2014 Consulta de Estoque Dispon\u00edvel");
        logTs("Acesse: http://localhost:" + PORTA);
        logTs("Banco:  " + _cfgVivo.fbHost + ":" + _cfgVivo.fbPath);
        logTs("Ano:    sem filtro de ano (todos os itens com estoque > 0)");
        logTs("Limite: " + _qtd(_cfgVivo.maxItens, "item", "itens") + " | Proibidos: " + _qtd(_proibidosAtivos.length, "termo", "termos"));
        logTs("\u2550".repeat(50));

        carregarItens().then(ok => {
            // Banco adotado sozinho NESTA máquina (ou caminho que não é um arquivo .fdb):
            // procura de novo, com o servidor da rede em primeiro lugar.
            const suspeito = _bancoAutoSuspeito(_cfgVivo, h => _identidadesDestaMaquina().has(String(h || "").trim().toLowerCase()) || !String(h || "").trim());
            if (ok) {
                logTs("Pronto! " + _qtd(_itensBrutos.length, "item dispon\u00edvel", "itens dispon\u00edveis") + " na interface.");
                if (suspeito) {
                    logTs("Busca: o banco em uso (" + _cfgVivo.fbHost + ":" + _cfgVivo.fbPath + ") foi escolhido automaticamente e n\u00e3o \u00e9 o servidor da rede \u2014 procurando o servidor...");
                    _agendarScanRedeSeAuto("banco local adotado automaticamente");
                }
                return;
            }
            logTs("AVISO: Dados n\u00e3o carregados. Causa: " + (_erroConexao || "desconhecida"));
            logTs("A interface est\u00e1 dispon\u00edvel \u2014 use o bot\u00e3o 'Atualizar' ap\u00f3s corrigir a conex\u00e3o.");
            // Sem host definido pelo usuário (1ª execução): tenta descobrir na rede.
            // Com host configurado, a busca também roda e pode trocá-lo, salvo com
            // "fbHostFixo": true (aí o host é mantido e só re-tentado).
            _agendarScanRedeSeAuto("startup");
        });
    });
}

if (EXECUCAO_DIRETA) iniciarServidor();

// Helpers puros expostos para a suíte de testes (sem efeitos colaterais).
module.exports = {
    _parseJsonTolerante,
    _escolherFavicon,
    _sanitizarListaPersonalizada,
    _gravarMargemCusto,
    handlePostMargemCusto,
    ROTAS,
    _normalizarCodigoNumerico,
    _codigoPadrao5Digitos,
    _valorColunaIndicaInativo,
    _marcadoresInativos,
    _formasBuscaCodigos,
    _reconciliarListaPersonalizada,
    _hostEhDoUsuario,
    _buscaAutomaticaLiberada,
    _primeiroHostQueAbre,
    _primeiraCombinacaoQueAbre,
    _classificarRedes,
    _buscarArquivosFdbLocais,
    _caminhosConhecidos,
    _locaisEmUso,
    _extrairBancosDeIni,
    _compararLocais,
    _ehArquivoFdb,
    _pareceCopia,
    _copiasPorUltimo,
    _hostValidoParaRede,
    _textoCitaBanco,
    _lerInisDoErp,
    _ehFalhaDeAutenticacao,
    _extrairCompartilhamentos,
    _expandirPastas,
    _hostDeUnc,
    _extrairUncDeAtalho,
    _bancoAutoSuspeito,
    _comPrazo,
    _processarLinhasPrincipais,
    _mapearColunas,
    _montarSqlPrincipal,
    _montarSqlListaPersonalizada,
    _portaValida,
    _normalizarMargemCusto,
    _lerEValidarPayloadConfig,
    _requisicaoLocal,
    identificadorSqlValido,
    toISO,
    escH,
    ehProibido,
    _refazerProibidos,
    _ENGINE_SRC,
    _higienizarEventosOcr,
    _registrarEventosOcr,
    _versoesLeitorOcr,
    handlePostOcrLog,
    LOG_OCR_LIMITE_BYTES,
    // Ganchos de teste (orquestração da carga com driver Firebird falso).
    carregarItens,
    _solicitarRecarga,
    _definirListaPersonalizadaParaTestes(itens) {
        _listaPersonalizada = _sanitizarListaPersonalizada(itens).itens;
        _lpVersao++;
        _lpConfiavel = false;
    },
    _estadoParaTestes() {
        return {
            itens: _itensBrutos, lpEstoquesReais: _lpEstoquesReais, lpConfiavel: _lpConfiavel,
            erro: _erroConexao, carregando: _carregando, loadLock: _loadLock
        };
    }
};
