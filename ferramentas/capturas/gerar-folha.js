/**
 * gerar-folha.js
 *
 * @author Ruda Gabriel
 * @version 1.0.0
 * @changelog
 *   1.0.0 - 2026-12-18 - Primeira versão: folha de exemplo com códigos "escritos à mão" (traços sintéticos).
 * Histórico completo das versões: CHANGELOG.md no repositório.
 *
 * Uso: node gerar-folha.js arquivo.png [codigo1,codigo2,...]
 * Desenha uma folha com códigos no estilo manuscrito usando traços sintéticos, só para
 * as capturas de tela do README. Nenhuma foto real é usada. Requer o Playwright.
 */
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const SAIDA = process.argv[2];
const CODIGOS = (process.argv[3] || '1502,6120,5231,2770,2994,8702,8051,9250,1234,5678,3301,7415').split(',');
if (!SAIDA) { console.error('Uso: node gerar-folha.js arquivo.png [codigo1,codigo2,...]'); process.exit(1); }
if (CODIGOS.length > 14 || CODIGOS.some(c => !/^\d{1,6}$/.test(c))) { console.error('Use de 1 a 14 códigos, com de 1 a 6 dígitos cada, separados por vírgula (a folha não comporta mais).'); process.exit(1); }
async function gerar(b) {
    const p = await b.newPage({ viewport: { width: 900, height: 780 } });
    await p.setContent('<canvas id="c" width="900" height="780"></canvas>');
    const png = await p.evaluate((codigos) => {
        let seed = 20261217;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        const j = (a) => (rnd() * 2 - 1) * a;
        const cv = document.getElementById('c'), g = cv.getContext('2d');
        // papel
        g.fillStyle = '#f4efe2'; g.fillRect(0, 0, 900, 780);
        const gr = g.createRadialGradient(450, 380, 160, 450, 400, 700);
        gr.addColorStop(0, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(120,100,60,.18)');
        g.fillStyle = gr; g.fillRect(0, 0, 900, 780);
        g.strokeStyle = 'rgba(110,140,190,.35)'; g.lineWidth = 1.5;
        for (let y = 110; y < 760; y += 96) { g.beginPath(); g.moveTo(0, y + j(1)); g.lineTo(900, y + j(1)); g.stroke(); }
        // formas dos dígitos (x 0..1, y 0..1)
        const F = {
            '0': [[[.5, 0], [.15, .2], [.1, .6], [.3, .97], [.65, .97], [.88, .6], [.85, .2], [.5, 0], [.4, .05]]],
            '1': [[[.28, .28], [.55, 0], [.55, .5], [.55, 1]]],
            '2': [[[.1, .22], [.28, .03], [.62, .03], [.82, .22], [.65, .5], [.1, 1], [.9, 1]]],
            '3': [[[.1, .1], [.4, 0], [.8, .12], [.7, .4], [.35, .5], [.8, .62], [.85, .85], [.5, 1], [.1, .9]]],
            '4': [[[.68, 0], [.05, .66], [.92, .66]], [[.68, .05], [.68, 1]]],
            '5': [[[.85, 0], [.2, 0], [.14, .45], [.5, .4], [.85, .6], [.8, .88], [.45, 1], [.1, .88]]],
            '6': [[[.75, .04], [.4, .2], [.15, .55], [.2, .9], [.5, 1], [.82, .85], [.75, .58], [.45, .52], [.18, .7]]],
            '7': [[[.1, 0], [.9, 0], [.4, 1]]],
            '8': [[[.5, .5], [.15, .3], [.3, .02], [.7, .05], [.82, .3], [.5, .5], [.15, .75], [.3, 1], [.7, .98], [.87, .72], [.5, .5]]],
            '9': [[[.82, .4], [.55, .5], [.2, .35], [.3, .05], [.65, .02], [.82, .3], [.76, .7], [.5, 1], [.2, .95]]]
        };
        const curva = (pts) => {
            g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
            for (let i = 0; i < pts.length - 1; i++) {
                const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
                const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
                const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
                g.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p2[0], p2[1]);
            }
            g.stroke();
        };
        const tinta = ['#1d3b8f', '#22408f', '#1a3480'];
        g.lineCap = 'round'; g.lineJoin = 'round';
        const linhas = [];
        for (let i = 0; i < codigos.length; i++) linhas.push(codigos[i]);
        const colunas = 2, porColuna = Math.ceil(linhas.length / colunas);
        linhas.forEach((cod, idx) => {
            const col = Math.floor(idx / porColuna), lin = idx % porColuna;
            const x0 = 90 + col * 410, yBase = 160 + lin * 96 + j(3);
            g.save();
            g.translate(x0, yBase); g.rotate(j(0.025));
            g.strokeStyle = tinta[idx % 3]; g.lineWidth = 5.2 + j(0.6);
            for (let k = 0; k < cod.length; k++) {
                const largura = 50 + j(5), altura = 66 + j(6);
                const ox = k * 66 + j(4), oy = j(5);
                (F[cod[k]] || []).forEach(traco => curva(traco.map(pt => [ox + pt[0] * largura + j(1.8), oy + pt[1] * altura + j(1.8) - altura])));
            }
            g.restore();
        });
        return cv.toDataURL('image/png');
    }, CODIGOS);
    fs.writeFileSync(SAIDA, Buffer.from(png.split(',')[1], 'base64'));
    console.log('folha gerada:', SAIDA, fs.statSync(SAIDA).size, 'bytes');
}

(async () => {
    const b = await chromium.launch();
    try { await gerar(b); } finally { await b.close(); }
})().catch(e => { console.error('FALHOU:', e && e.message ? e.message : e); process.exit(1); });
