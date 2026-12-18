/**
 * banner.js
 *
 * @author Ruda Gabriel
 * @version 1.0.0
 * @changelog
 *   1.0.0 - 2026-12-18 - Primeira versão: gera o banner do README com a saída real do Modo Automático.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * Uso (na pasta do repositório, depois de rodar capturas.js): node ferramentas/capturas/banner.js [saida.txt]
 * Lê a saída do Modo Automático gravada por capturas.js (ou o arquivo informado), monta o cartão do
 * banner.html e grava docs/branding/banner.png (2560x640). Requer o Playwright (veja capturas.js; o
 * NODE_PATH também é necessário aqui). O arquivo de entrada vai para uma imagem pública: use apenas
 * saídas com dados fictícios, como as que o capturas.js gera.
 */
'use strict';
const { chromium } = require('playwright');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const RAIZ = path.join(__dirname, '..', '..');
// Mesmo nome de pasta do capturas.js (leva o nome do usuário; mantenha os dois iguais).
const USUARIO = String((() => { try { return os.userInfo().username; } catch (e) { return 'usuario'; } })()).replace(/[^A-Za-z0-9_.-]/g, '_');
const TMP = path.join(os.tmpdir(), 'consulta-estoque-capturas-' + USUARIO);
const ENTRADA = process.argv[2] || path.join(TMP, 'automatico_saida.txt');
const SAIDA = path.join(RAIZ, 'docs', 'branding', 'banner.png');
const ICONE = path.join(RAIZ, 'docs', 'branding', 'icon.svg');

const escapar = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Classe de cada linha do cartão: título do vendedor, continuação (+ ...) ou separador.
function classe(l) {
    if (l && (l[0] === '\u2191' || l[0] === '\u2592')) return 's';
    if (/^\d+ - /.test(l)) return 'h';
    if (l.indexOf('+ ') === 0) return 'c';
    return '';
}

function montarCartao(linhas) {
    return linhas.map(l => {
        const c = classe(l);
        let t = escapar(l);
        if (!c) {
            const m = /^(\S+)\t(\S+)\t(.*)$/.exec(l);
            if (m) t = '<span class="v">' + escapar(m[1]) + '</span>\t' + escapar(m[2]) + '\t<span class="c">' + escapar(m[3]) + '</span>';
        }
        return '<div' + (c ? ' class="' + c + '"' : '') + '>' + t + '</div>';
    }).join('\n    ');
}

(async () => {
    if (!fs.existsSync(ENTRADA)) throw new Error('saída do Modo Automático não encontrada: ' + ENTRADA + ' (rode capturas.js antes).');
    const linhas = fs.readFileSync(ENTRADA, 'utf8').replace(/\s+$/, '').split('\n').slice(0, 10); // as 10 primeiras linhas cabem no cartão
    if (!linhas.length || !linhas[0]) throw new Error('a saída do Modo Automático está vazia: ' + ENTRADA);
    let html = fs.readFileSync(path.join(__dirname, 'banner.html'), 'utf8');
    if (html.indexOf('<!--CARTAO-->') < 0 || html.indexOf('src="icon.svg"') < 0) throw new Error('banner.html fora do formato esperado.');
    html = html.replace('<!--CARTAO-->', () => montarCartao(linhas)).replace('src="icon.svg"', () => 'src="' + pathToFileURL(ICONE).href + '"');
    fs.mkdirSync(TMP, { recursive: true });
    const temporario = path.join(TMP, 'banner-pronto.html');
    fs.writeFileSync(temporario, html);
    const b = await chromium.launch();
    try {
        const ctx = await b.newContext({ viewport: { width: 1280, height: 320 }, deviceScaleFactor: 2 });
        const p = await ctx.newPage();
        await p.goto(pathToFileURL(temporario).href);
        await p.waitForTimeout(400);
        await p.screenshot({ path: SAIDA, clip: { x: 0, y: 0, width: 1280, height: 320 } });
    } finally {
        await b.close();
    }
    console.log('banner gerado:', SAIDA, fs.statSync(SAIDA).size, 'bytes');
})().catch(e => { console.error('FALHOU:', e && e.message ? e.message : e); process.exit(1); });
