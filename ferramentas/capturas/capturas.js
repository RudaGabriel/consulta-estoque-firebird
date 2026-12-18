/**
 * capturas.js
 *
 * @author Ruda Gabriel
 * @version 1.0.0
 * @changelog
 *   1.0.0 - 2026-12-18 - Primeira versão: refaz as capturas de tela do README com um Firebird simulado.
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * Gera as imagens de docs/screenshots/ com dados de exemplo (nenhum dado real). Ele mesmo copia o
 * sistema para uma pasta temporária, inicia o servidor com o banco simulado (firebird-simulado.js),
 * abre o navegador (Playwright), tira as capturas e encerra o servidor que iniciou.
 *
 * Requisitos: Node.js 18+, o Playwright (npm install -g playwright) e o navegador dele
 * (npx playwright install chromium). Como o Playwright fica instalado de forma global, o Node precisa
 * saber onde ele está:
 *   Linux e macOS: NODE_PATH=$(npm root -g) node ferramentas/capturas/capturas.js
 *   PowerShell:    $env:NODE_PATH = (npm root -g); node ferramentas/capturas/capturas.js
 * Execute na pasta do repositório. Variáveis opcionais: PORTA (padrão 7888; a tela de Configurações
 * mostra esta porta) e SHOTS (pasta de saída; padrão docs/screenshots).
 *
 * Segurança: a porta precisa estar livre (se o sistema real estiver aberto na mesma porta, o script
 * para sem tirar nada) e, antes de qualquer captura, ele confere que o servidor devolve só os produtos
 * de exemplo do banco simulado (PRODUTO A a H); com qualquer outro dado, aborta.
 * Depois, para refazer o banner com a saída real do Modo Automático: node ferramentas/capturas/banner.js
 */
'use strict';
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const PORTA = String(process.env.PORTA || '7888');
const SAIDA = process.env.SHOTS || path.join(RAIZ, 'docs', 'screenshots');
// Pasta temporária de trabalho (cópia do sistema, folhas de exemplo e saída do Modo Automático).
// A pasta leva o nome do usuário para não colidir em máquinas compartilhadas (o banner.js usa o mesmo nome).
const USUARIO = String((() => { try { return os.userInfo().username; } catch (e) { return 'usuario'; } })()).replace(/[^A-Za-z0-9_.-]/g, '_');
const TMP = path.join(os.tmpdir(), 'consulta-estoque-capturas-' + USUARIO);
const SISTEMA = path.join(TMP, 'sistema');
const PREPARO = path.join(TMP, 'capturas');
const FOLHA1 = path.join(TMP, 'folha_exemplo.png');
const FOLHA2 = path.join(TMP, 'folha_exemplo2.png');
const URL = 'http://127.0.0.1:' + PORTA + '/';
const erros = [];
const esperarCarga = p => p.waitForFunction(() => { const x = document.getElementById('badge'); return x && !/Carregando/i.test(x.textContent || ''); }, null, { timeout: 60000 });
const limpar = p => p.evaluate(() => { const t = document.getElementById('toast'); if (t) t.style.display = 'none'; window.scrollTo(0, 0); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
// Servidor iniciado por este script. Enquanto ele estiver vivo, só ele segura a porta: toda página veio dele.
let filhoServidor = null;
const servidorVivo = () => !!filhoServidor && filhoServidor.exitCode === null && filhoServidor.signalCode === null;
const exigirServidorVivo = () => { if (!servidorVivo()) throw new Error('o servidor deste script parou durante as capturas (outro programa pode ter assumido a porta ' + PORTA + '); nada foi publicado.'); };
const foto = async (p, nome, clip) => { exigirServidorVivo(); await p.screenshot(Object.assign({ path: path.join(PREPARO, nome) }, clip ? { clip } : {})); };
const fotoJanela = async (p, nome, seletor) => {
    const r = await p.evaluate(sel => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, vw: innerWidth, vh: innerHeight }; }, seletor);
    if (!r) throw new Error('janela não encontrada: ' + seletor);
    const folga = 14;
    const x = Math.max(0, Math.floor(r.x - folga)), y = Math.max(0, Math.floor(r.y - folga));
    const w = Math.min(r.vw - x, Math.ceil(r.w + 2 * folga)), h = Math.min(r.vh - y, Math.ceil(r.h + 2 * folga));
    exigirServidorVivo();
    await p.screenshot({ path: path.join(PREPARO, nome), clip: { x, y, width: w, height: h } });
};
async function nova(browser, largura, altura) {
    const ctx = await browser.newContext({ viewport: { width: largura, height: altura }, deviceScaleFactor: 1.5 });
    const p = await ctx.newPage();
    p.on('pageerror', e => erros.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') erros.push('console: ' + m.text()); });
    await p.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await esperarCarga(p);
    await p.waitForTimeout(600);
    await limpar(p);
    return { ctx, p };
}
const terminouOcr = p => p.waitForFunction(() => _ocr.fotos.length > 0 && _ocr.fotos.every(f => f.estado === 'pronta' || f.estado === 'erro') && !_ocr.lendo, null, { timeout: 240000 });
async function capturarCom(b) {
    // 1) tela principal, Agrupar e Combinar
    let { ctx, p } = await nova(b, 1400, 1000);
    await foto(p, 'principal.png', { x: 0, y: 0, width: 1400, height: 600 });
    console.log('principal ok');
    await p.fill('#numPrc', '15');
    await p.evaluate(() => document.getElementById('chkGrupar').click());
    await p.waitForTimeout(900); await limpar(p);
    await foto(p, 'agrupar.png', { x: 0, y: 0, width: 1400, height: 760 });
    console.log('agrupar ok');
    await p.evaluate(() => document.getElementById('chkGrupar').click());
    await p.waitForTimeout(400);
    await p.fill('#numPrc', '40');
    await p.evaluate(() => document.getElementById('chkAcima').click());
    await p.waitForTimeout(1200); await limpar(p);
    await foto(p, 'combinar.png', { x: 0, y: 0, width: 1400, height: 760 });
    console.log('combinar ok');
    await p.evaluate(() => document.getElementById('chkAcima').click());
    await p.fill('#numPrc', '');
    await p.waitForTimeout(400);

    // 2) Modo Automático: resultado e painel de separadores
    await p.click('#btnAuto');
    await p.waitForTimeout(500);
    const entrada = ['6 - VENDEDOR A:', '250,00\tCREDITO', '7 - VENDEDOR B:', '10,00\tPIX', '5,00\tPIX'].join('\n');
    await p.fill('#autoInput', entrada);
    await p.evaluate(() => document.getElementById('autoBaseCusto').click());
    await p.click('#autoIniciarBtn');
    let ant = null; const fim = Date.now() + 60000;
    while (Date.now() < fim) {
        await p.waitForTimeout(500);
        const a = await p.inputValue('#autoOutput');
        if (a.trim() && a === ant) break;
        ant = a;
    }
    await p.waitForTimeout(500); await limpar(p);
    const saidaAuto = await p.inputValue('#autoOutput');
    if (!saidaAuto.trim()) throw new Error('o Modo Automático não devolveu resultado em 60 s.');
    fs.writeFileSync(path.join(TMP, 'automatico_saida.txt'), saidaAuto);
    await fotoJanela(p, 'automatico.png', '#autoBx');
    console.log('automatico ok');
    await p.click('#autoSepBtn');
    await p.waitForTimeout(600);
    await p.evaluate(() => { const e = document.getElementById('autoSepPainel'); if (e) e.scrollIntoView({ block: 'center' }); });
    await p.waitForTimeout(300);
    await fotoJanela(p, 'separadores.png', '#autoBx');
    console.log('separadores ok');
    await ctx.close();

    // 3) Configurações e lista personalizada
    ({ ctx, p } = await nova(b, 1400, 1000));
    await p.evaluate(() => abrirConfigs());
    await p.waitForTimeout(700);
    await fotoJanela(p, 'configuracoes.png', '.cfg-bx');
    console.log('configuracoes ok');
    await p.evaluate(() => { fecharConfigs && fecharConfigs(); });
    await p.waitForTimeout(300);
    await p.evaluate(() => abrirListaPersonalizadaModal());
    await p.waitForTimeout(500);
    await p.fill('#lpTextarea', ['2770, 18', '2994', '5231, 10', '8051', '9250, 5'].join('\n'));
    await p.waitForTimeout(400);
    await fotoJanela(p, 'lista-personalizada.png', '#lpBx');
    console.log('lista ok');

    // 4) Leitura por foto: uma foto, várias fotos e zoom
    await p.setInputFiles('#ocrArquivo', [FOLHA1]);
    await terminouOcr(p);
    await p.waitForFunction(() => !!_ocr.imagem);
    await p.waitForTimeout(900);
    await fotoJanela(p, 'foto-revisao.png', '#ocrBx');
    console.log('foto revisão ok');
    console.log('códigos:', JSON.stringify(await p.evaluate(() => _ocr.fotos[0].codigos.map(c => c.texto + ':' + c.status + (c.foraDoEstoque ? '!' : '')))));
    await ctx.close();

    ({ ctx, p } = await nova(b, 1400, 1000));
    await p.evaluate(() => abrirListaPersonalizadaModal());
    await p.waitForTimeout(400);
    await p.setInputFiles('#ocrArquivo', [FOLHA1, FOLHA2]);
    await terminouOcr(p);
    await p.waitForFunction(() => !!_ocr.imagem);
    await p.waitForTimeout(700);
    await p.click('#ocrZoomMais'); await p.click('#ocrZoomMais');
    await p.waitForTimeout(900);
    await p.evaluate(() => _ocrAdicionarManual());
    await p.waitForTimeout(500);
    await fotoJanela(p, 'foto-zoom.png', '#ocrBx');
    console.log('foto zoom e várias fotos ok');
    await ctx.close();

    // 5) tela estreita
    ({ ctx, p } = await nova(b, 600, 900));
    await foto(p, 'estreita.png', { x: 0, y: 0, width: 600, height: 700 });
    console.log('estreita ok');
    await ctx.close();
    console.log(erros.length ? erros.join('\n') : 'sem erros de página');
    if (erros.length) process.exitCode = 1;
}

async function capturar() {
    const b = await chromium.launch();
    try { await capturarCom(b); } finally { await b.close(); }
}

// Confere se a porta está livre (o servidor do sistema escuta em todas as interfaces, como aqui).
// Se o sistema real estiver aberto nela, o script para: nunca fotografa dados reais.
function portaLivre() {
    return new Promise((resolve, reject) => {
        const teste = net.createServer();
        teste.once('error', e => reject(new Error(e && e.code === 'EADDRINUSE'
            ? 'a porta ' + PORTA + ' já está em uso (talvez o sistema real esteja aberto). Feche-o ou use PORTA=...'
            : 'não foi possível testar a porta ' + PORTA + ': ' + (e && e.message ? e.message : e))));
        teste.once('listening', () => teste.close(() => resolve()));
        teste.listen(Number(PORTA), '0.0.0.0');
    });
}

// Copia o sistema para uma pasta temporária (assim o config.json e os demais arquivos gerados
// em uso nunca tocam na pasta do repositório nem na de uma instalação real) e cria as folhas.
async function preparar() {
    if (!/^\d{4,5}$/.test(PORTA) || +PORTA < 1024 || +PORTA > 65535) throw new Error('PORTA inválida: ' + PORTA + ' (use de 1024 a 65535).');
    await portaLivre();
    fs.rmSync(SISTEMA, { recursive: true, force: true });
    fs.mkdirSync(SISTEMA, { recursive: true });
    fs.mkdirSync(SAIDA, { recursive: true });
    fs.rmSync(PREPARO, { recursive: true, force: true });
    fs.mkdirSync(PREPARO, { recursive: true });
    ['consulta-estoque.js', 'ocr-digitos.js', 'ocr-digitos-modelos.js'].forEach(a => fs.copyFileSync(path.join(RAIZ, a), path.join(SISTEMA, a)));
    fs.writeFileSync(path.join(SISTEMA, 'config.json'), JSON.stringify({ portaEstoque: Number(PORTA), fbHostFixo: true }));
    const gerador = path.join(__dirname, 'gerar-folha.js');
    execFileSync(process.execPath, [gerador, FOLHA1, '1502,6120,5231,2770,2994,8702,8051,9250,1234,5678,3301,7415'], { stdio: ['ignore', 'ignore', 'inherit'] });
    execFileSync(process.execPath, [gerador, FOLHA2, '4410,7745,2088,3977,6604,1502,5231,9250'], { stdio: ['ignore', 'ignore', 'inherit'] });
}

// Lê uma rota do servidor iniciado por este script e devolve o JSON (prazo de 5 s).
function lerJson(rota) {
    return new Promise((resolve, reject) => {
        const req = http.get(URL + rota, { timeout: 5000 }, res => {
            let corpo = '';
            res.setEncoding('utf8');
            res.on('data', d => { corpo += d; });
            res.on('end', () => {
                if (res.statusCode !== 200) return reject(new Error(rota + ' respondeu ' + res.statusCode));
                try { resolve(JSON.parse(corpo)); } catch (e) { reject(new Error(rota + ' devolveu uma resposta inválida')); }
            });
        });
        req.on('timeout', () => req.destroy(new Error(rota + ' não respondeu em 5 s')));
        req.on('error', reject);
    });
}

// Barreira de dados: só segue se todos os itens forem os produtos de exemplo do banco simulado.
async function conferirDadosDeExemplo() {
    // Espera a primeira carga terminar (prazo de 40 s).
    const limite = Date.now() + 40000;
    let dados = await lerJson('api/itens');
    while (dados && dados.carregando && Date.now() < limite) {
        await new Promise(r => setTimeout(r, 500));
        dados = await lerJson('api/itens');
    }
    if (!dados || dados.carregando) throw new Error('o servidor não terminou de carregar os dados em 40 s.');
    const itens = dados && Array.isArray(dados.itens) ? dados.itens : [];
    const estranhos = itens.filter(i => !/^PRODUTO [A-H] \d{4}$/.test(String(i && i.descricao)));
    if (!itens.length || estranhos.length) throw new Error('o servidor não devolveu só os dados de exemplo (itens: ' + itens.length + ', estranhos: ' + estranhos.length + (dados && dados.erro ? ', erro: ' + dados.erro : '') + '); nada foi capturado.');
}

// Inicia o servidor do sistema com o Firebird simulado e espera ele responder (prazo de 40 s).
async function iniciarServidor() {
    await portaLivre();
    return new Promise((resolve, reject) => {
        const log = fs.openSync(path.join(TMP, 'servidor.log'), 'w');
        const filho = spawn(process.execPath, ['-r', path.join(__dirname, 'firebird-simulado.js'), 'consulta-estoque.js'],
            { cwd: SISTEMA, stdio: ['ignore', log, log] });
        filhoServidor = filho;
        let encerrado = false;
        let prazo = null;
        const fim = (erro) => {
            if (encerrado) return;
            encerrado = true;
            clearTimeout(prazo);
            try { fs.closeSync(log); } catch (e) {}
            if (erro) { try { filho.kill(); } catch (e) {} reject(erro); } else resolve(filho);
        };
        filho.on('error', e => fim(new Error('não foi possível iniciar o servidor: ' + e.message)));
        filho.on('exit', codigo => fim(new Error('o servidor encerrou (código ' + codigo + '); veja ' + path.join(TMP, 'servidor.log'))));
        prazo = setTimeout(() => fim(new Error('o servidor não respondeu em 40 s')), 40000);
        const tentar = () => {
            if (encerrado) return;
            const req = http.get(URL + 'api/status', { timeout: 2000 }, res => {
                res.resume();
                // Só vale se o processo filho continua vivo (outro servidor na porta não conta).
                if (res.statusCode === 200 && filho.exitCode === null && filho.signalCode === null) {
                    filho.removeAllListeners('exit');
                    fim(null);
                } else setTimeout(tentar, 500);
            });
            req.on('timeout', () => req.destroy());
            req.on('error', () => setTimeout(tentar, 500));
        };
        tentar();
    });
}

// Encerra só o servidor que este script iniciou.
function encerrarServidor(filho) {
    return new Promise(resolve => {
        if (!filho || filho.exitCode !== null || filho.signalCode !== null) return resolve();
        const espera = setTimeout(() => { try { filho.kill('SIGKILL'); } catch (e) {} resolve(); }, 3000);
        filho.once('exit', () => { clearTimeout(espera); resolve(); });
        filho.kill();
    });
}

// Copia as capturas prontas para a pasta de saída (só chamada com o servidor ainda vivo e sem erros de página).
function publicar() {
    fs.readdirSync(PREPARO).filter(n => /\.png$/.test(n)).forEach(n => fs.copyFileSync(path.join(PREPARO, n), path.join(SAIDA, n)));
    console.log('capturas publicadas em', SAIDA);
}

(async () => {
    // Ctrl+C ou encerramento do script: não deixa o servidor órfão (vale desde antes da largada).
    const sair = () => { encerrarServidor(filhoServidor).then(() => process.exit(130)); };
    process.once('SIGINT', sair);
    process.once('SIGTERM', sair);
    try {
        await preparar();
        await iniciarServidor();
        await conferirDadosDeExemplo();
        await capturar();
        exigirServidorVivo();
        await conferirDadosDeExemplo();
        if (erros.length) throw new Error('houve erros na página; nada foi publicado.');
        publicar();
    } finally {
        await encerrarServidor(filhoServidor);
    }
})().catch(e => { console.error('FALHOU:', e && e.message ? e.message : e); process.exit(1); });
