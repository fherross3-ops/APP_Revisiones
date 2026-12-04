/* SISGO · Dashboard de Calidad */
'use strict';

const state = {
    raw: { detalle: [], defectos: [], areas: [], totales: [] },
    filtrosGlobales: { desde: '', hasta: '', buscar: '', estilo: '' },
    filtros: {},
    orden: {},
    pagina: {},
    minRevTelar: 1,
    topLotesN: 10,
    minFreqDefectoTelar: 1,
    cargado: false,
    rollo: {
        lotesSel: [],
        franja: 50,
        metrica: 'frecuencia',
        alcance: 'seleccion',
        codigosOff: new Set(),
        paleta: {},
        filtroTelar: '',
        filtroLote: '',
        filtroCadena: '',
    },
    consulta: { campo: 'lote', valor: '', orden: 'telar_asc' },
};

const fmtInt = new Intl.NumberFormat('es-VE', { maximumFractionDigits: 0 });
const fmtNum = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const num = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const txt = v => (v == null ? '' : String(v).trim());
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function debounce(fn, ms = 350) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function fmtFecha(iso) {
    if (!iso || iso.length < 10) return iso || '';
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/* Lote (6 dígitos) + Cadena (2 dígitos) desde lote_cadena. */
function splitLoteCadena(raw) {
    const s = txt(raw);
    if ((s.length === 7 || s.length === 8) && /^\d+$/.test(s)) {
        return { lote: s.slice(0, 6), cadena: s.slice(6).padStart(2, '0'), ok: true };
    }
    return { lote: s, cadena: '', ok: false };
}

/* *** NUEVO: lotes seleccionados ordenados por cadena asc, luego lote, luego id *** */
function rollo_lotesSelOrdenados() {
    const ids = new Set(state.rollo.lotesSel);
    const dets = getDetalleFiltrado().filter(d => ids.has(d._id));
    return [...dets].sort((a, b) => {
        // cadenas vacías (inválidas) van al final
        const ca = a._cadena_num || 'zzz';
        const cb = b._cadena_num || 'zzz';
        if (ca !== cb) return ca.localeCompare(cb);
        // desempate por lote base
        const la = a._lote_base || '';
        const lb = b._lote_base || '';
        if (la !== lb) return la.localeCompare(lb);
        // desempate final por id numérico
        return (a._id || '').localeCompare(b._id || '', undefined, { numeric: true });
    }).map(d => d._id);
}

function toast(msg, ms = 2200) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), ms);
}
function setStatus(msg, kind = '') {
    const el = document.getElementById('load-status');
    el.textContent = msg || '';
    el.className = 'status ' + kind;
}

/* ---------- Parseo CSV ---------- */
function parseCsv(file) {
    return new Promise((res, rej) => {
        Papa.parse(file, {
            header: true, skipEmptyLines: 'greedy', encoding: 'UTF-8',
            complete: r => res(r.data), error: rej,
        });
    });
}
async function cargarArchivos(files) {
    for (const f of files) {
        const name = f.name.toLowerCase();
        const rows = await parseCsv(f);
        if (name.includes('_detalle'))  state.raw.detalle  = rows;
        if (name.includes('_defectos')) state.raw.defectos = rows;
        if (name.includes('_areas'))    state.raw.areas    = rows;
        if (name.includes('_totales'))  state.raw.totales  = rows;
    }
    state.cargado = true;
    renderAll();
}
async function autoLoad() {
    setStatus('Cargando data/*.csv ...');
    const map = { detalle: '_detalle.csv', defectos: '_defectos.csv',
                  areas: '_areas.csv', totales: '_totales.csv' };
    let ok = 0;
    for (const [k, fname] of Object.entries(map)) {
        try {
            const r = await fetch('data/' + fname, { cache: 'no-store' });
            if (!r.ok) throw new Error(r.status);
            const text = await r.text();
            const parsed = Papa.parse(text, { header: true, skipEmptyLines: 'greedy' });
            state.raw[k] = parsed.data;
            ok++;
        } catch {}
    }
    if (ok === 0) {
        setStatus('Sin datos. Importá los CSV o arrastralos acá.', 'err');
        return;
    }
    state.cargado = true;
    setStatus(`Auto-carga OK (${ok}/4 archivos)`, 'ok');
    renderAll();
}

/* ---------- Enriquecimiento ---------- */
function unirDetalleTotales() {
    const totById = {};
    for (const t of state.raw.totales) totById[txt(t.id_revision)] = t;
    return state.raw.detalle.map(d => {
        const t = totById[txt(d.id_revision)] || {};
        const lc = splitLoteCadena(txt(d.lote_cadena));
        return {
            ...d,
            _id:    txt(d.id_revision),
            _fecha: txt(d.fecha_inicio).slice(0, 10),
            _telar: txt(d.telar),
            _estilo: txt(d.estilo),
            _rev:   txt(d.inspector),
            _cadena: txt(d.lote_cadena),
            _lote_base: lc.lote,
            _cadena_num: lc.cadena,
            _lc_ok: lc.ok,
            _metros: num(d.longitud_m) || 0,
            _pts:   num(d.puntos_header) || 0,
            _pts100: num(d.puntos_100m2),
            _pts100m: num(d.puntos_100m),
            _def:   num(d.defectos_total) || 0,
            _cuadra: txt(t.cuadra),
        };
    });
}
function aplicarFiltrosGlobales(rows) {
    const { desde, hasta, buscar, estilo } = state.filtrosGlobales;
    const q = (buscar || '').toLowerCase().trim();
    return rows.filter(r => {
        if (desde && r._fecha < desde) return false;
        if (hasta && r._fecha > hasta) return false;
        if (estilo && r._estilo !== estilo) return false;
        if (q) {
            const blob = (r._id + ' ' + r.burro + ' ' + r.referencia + ' '
                        + r._rev + ' ' + r._cadena).toLowerCase();
            if (!blob.includes(q)) return false;
        }
        return true;
    });
}
function aplicarFiltrosTabla(tabla, rows) {
    const f = state.filtros[tabla] || {};
    const keys = Object.keys(f);
    if (!keys.length) return rows;
    return rows.filter(r => {
        for (const k of keys) {
            const v = f[k]; const cell = r[k];
            if (v == null) continue;
            if (typeof v === 'object' && ('min' in v || 'max' in v)) {
                const n = num(cell);
                if (n == null) return false;
                if (v.min != null && n < v.min) return false;
                if (v.max != null && n > v.max) return false;
            } else if (v instanceof Set) {
                if (!v.has(txt(cell))) return false;
            } else if (String(v).length) {
                if (!txt(cell).toLowerCase().includes(String(v).toLowerCase())) return false;
            }
        }
        return true;
    });
}

/* ---------- Agregados base ---------- */
function agregarPor(rows, keyFn) {
    const map = new Map();
    for (const r of rows) {
        const k = keyFn(r);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(r);
    }
    return map;
}
function aggGrupo(items) {
    const metros = items.reduce((s, r) => s + r._metros, 0);
    const pts    = items.reduce((s, r) => s + r._pts, 0);
    const def    = items.reduce((s, r) => s + r._def, 0);
    const pts100x = items.reduce((s, r) => s + (r._pts100 || 0) * r._metros, 0);
    const pts100 = metros ? pts100x / metros : 0;
    const pts100m = metros ? pts / (metros / 100) : 0;
    const n = items.length;
    const cuadraOk = items.filter(r => r._cuadra === 'OK').length;
    return { n, metros, pts, def, pts100, pts100m, cuadraOk };
}
function agregarDefectos(rows, idSet) {
    const out = new Map();
    for (const a of state.raw.areas) {
        if (!idSet.has(txt(a.id_revision))) continue;
        const key = `${txt(a.area)}|${txt(a.codigo)}|${txt(a.defecto)}`;
        if (!out.has(key)) out.set(key, {
            area: txt(a.area), codigo: txt(a.codigo), defecto: txt(a.defecto),
            frecuencia: 0, pts: 0, lotes: new Set(), telares: new Set(),
        });
        const o = out.get(key);
        o.frecuencia += Number(a.frecuencia) || 0;
        o.pts        += Number(a.pts_por_defecto) || 0;
        o.lotes.add(txt(a.id_revision));
    }
    const idToTelar = new Map(rows.map(r => [r._id, r._telar]));
    for (const o of out.values()) {
        for (const id of o.lotes) if (idToTelar.has(id)) o.telares.add(idToTelar.get(id));
    }
    return [...out.values()];
}

/* ---------- Relación Defectos × Telar ---------- */
function agregarDefectosPorTelar(rows) {
    const ids = new Set(rows.map(r => r._id));
    const detById = new Map(rows.map(r => [r._id, r]));
    const map = new Map();
    for (const a of state.raw.areas) {
        const rid = txt(a.id_revision);
        if (!ids.has(rid)) continue;
        const det = detById.get(rid); if (!det) continue;
        const telar = det._telar;
        const metros = det._metros || 0;
        const pts100 = num(a.pts_100m2) || 0;
        const key = `${telar}|${txt(a.area)}|${txt(a.codigo)}|${txt(a.defecto)}`;
        if (!map.has(key)) map.set(key, {
            telar, area: txt(a.area), codigo: txt(a.codigo), defecto: txt(a.defecto),
            frecuencia: 0, pts: 0, _pts100x: 0, _metros: 0,
            lotes: new Set(), telares: new Set([telar]),
        });
        const o = map.get(key);
        o.frecuencia += Number(a.frecuencia) || 0;
        o.pts        += Number(a.pts_por_defecto) || 0;
        o._pts100x   += pts100 * metros;
        o._metros    += metros;
        o.lotes.add(rid);
    }
    const out = [];
    for (const o of map.values()) {
        out.push({
            telar: o.telar,
            area: o.area,
            codigo: o.codigo,
            defecto: o.defecto,
            frecuencia: o.frecuencia,
            pts: o.pts,
            pts100m2_pond: +(o._metros ? o._pts100x / o._metros : 0).toFixed(4),
            lotes_afectados: o.lotes.size,
            telares_afectados: o.telares.size,
        });
    }
    return out;
}

/* ---------- KPIs ---------- */
function renderKpis(rows) {
    const cont = document.getElementById('kpis');
    if (!rows.length) { cont.innerHTML = '<div class="kpi"><div class="label">Sin datos</div><div class="value">—</div></div>'; return; }
    const agg = aggGrupo(rows);
    const peor = [...rows].sort((a, b) => (b._pts100 || 0) - (a._pts100 || 0))[0];
    const kpis = [
        { label: 'Lotes revisados', value: fmtInt.format(agg.n) },
        { label: 'Metros totales',  value: fmtInt.format(agg.metros) },
        { label: 'Pts/100m² pond',  value: fmtNum.format(agg.pts100) },
        { label: 'Defectos totales', value: fmtInt.format(agg.def) },
        { label: '% Cuadre', value: agg.n ? `${(agg.cuadraOk / agg.n * 100).toFixed(1)}%` : '—' },
        { label: 'Peor lote', value: peor ? fmtNum.format(peor._pts100) : '—',
          sub: peor ? `id ${peor._id} · telar ${peor._telar} · ${peor._estilo}` : '' },
    ];
    cont.innerHTML = kpis.map(k => `
        <div class="kpi">
            <div class="label">${k.label}</div>
            <div class="value">${k.value}</div>
            ${k.sub ? `<div class="sub">${k.sub}</div>` : ''}
        </div>`).join('');
}

/* ---------- Tabla genérica ---------- */
function renderTable(elId, columns, rows, opts = {}) {
    const { pageKey, defaultSort } = opts;
    const sortState = state.orden[pageKey] || defaultSort || null;
    if (sortState) {
        rows = [...rows].sort((a, b) => {
            const v1 = a[sortState.col], v2 = b[sortState.col];
            const n1 = num(v1), n2 = num(v2);
            const aComp = (n1 != null && n2 != null) ? n1 - n2 : cmp(txt(v1), txt(v2));
            return sortState.dir === 'desc' ? -aComp : aComp;
        });
    }
    const pag = state.pagina[pageKey] || { p: 1, size: 25 };
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / pag.size));
    const p = Math.min(pag.p, pages);
    const slice = rows.slice((p - 1) * pag.size, p * pag.size);

    const el = document.getElementById(elId);
    el.innerHTML = `
        <thead><tr>
            ${columns.map(c => {
                const isSorted = sortState && sortState.col === c.key;
                const cls = isSorted ? (sortState.dir === 'asc' ? 'sort-asc' : 'sort-desc') : '';
                return `<th data-col="${c.key}" class="${cls}">${c.label}
                          <span class="sort">${isSorted ? (sortState.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                        </th>`;
            }).join('')}
        </tr></thead>
        <tbody>
            ${slice.map(r => `<tr>${columns.map(c => {
                const v = c.render ? c.render(r) : r[c.key];
                const cls = c.num ? 'num' : '';
                return `<td class="${cls}">${v == null ? '' : v}</td>`;
            }).join('')}</tr>`).join('')}
        </tbody>`;
    el.querySelectorAll('th').forEach(th => th.onclick = () => {
        const col = th.dataset.col;
        const cur = state.orden[pageKey];
        const nextDir = cur && cur.col === col && cur.dir === 'asc' ? 'desc' : 'asc';
        state.orden[pageKey] = { col, dir: nextDir };
        renderTable(elId, columns, rows, opts);
    });

    if (pageKey) {
        const pagEl = document.getElementById('pager-' + pageKey);
        if (pagEl) {
            pagEl.innerHTML = `
                <span>${total} filas · página ${p}/${pages}</span>
                <button ${p <= 1 ? 'disabled' : ''} data-p="${p - 1}">‹</button>
                <button ${p >= pages ? 'disabled' : ''} data-p="${p + 1}">›</button>`;
            pagEl.querySelectorAll('button').forEach(b => b.onclick = () => {
                state.pagina[pageKey] = { ...pag, p: +b.dataset.p };
                renderTable(elId, columns, rows, opts);
            });
        }
    }
}

/* ---------- Filtros por tabla ---------- */
let _skipFiltros = false;

function renderFiltros(tabla, rows, columnas) {
    if (_skipFiltros) return;
    const cont = document.getElementById('filters-' + tabla);
    if (!cont) return;
    const f = state.filtros[tabla] || (state.filtros[tabla] = {});
    cont.innerHTML = columnas.map(c => {
        if (c.filter === false) return '';
        const v = f[c.key];
        if (c.opts) {
            const vals = [...new Set(rows.map(r => txt(r[c.key])))].sort();
            return `<div class="fcol"><label>${c.label}</label>
                <select data-col="${c.key}">
                    <option value="">—</option>
                    ${vals.map(x => `<option ${v === x ? 'selected' : ''}>${x}</option>`).join('')}
                </select></div>`;
        }
        if (c.num) {
            const min = (v && v.min) ?? '';
            const max = (v && v.max) ?? '';
            return `<div class="fcol"><label>${c.label} (min/max)</label>
                <div style="display:flex;gap:4px">
                    <input type="number" data-col="${c.key}" data-bound="min" value="${min}" placeholder="min" style="width:70px">
                    <input type="number" data-col="${c.key}" data-bound="max" value="${max}" placeholder="max" style="width:70px">
                </div></div>`;
        }
        return `<div class="fcol"><label>${c.label}</label>
            <input type="text" data-col="${c.key}" value="${v || ''}"></div>`;
    }).join('');

    cont.querySelectorAll('[data-col]').forEach(inp => {
        const aplicar = () => {
            const col = inp.dataset.col;
            if (inp.dataset.bound) {
                const cur = (f[col] && typeof f[col] === 'object') ? { ...f[col] } : {};
                cur[inp.dataset.bound] = inp.value === '' ? null : Number(inp.value);
                if (cur.min == null && cur.max == null) delete f[col]; else f[col] = cur;
            } else if (inp.tagName === 'SELECT') {
                if (!inp.value) delete f[col]; else f[col] = inp.value;
            } else {
                if (!inp.value) delete f[col]; else f[col] = inp.value;
            }
        };

        const rerender = debounce(() => {
            const activo = document.activeElement;
            const esFiltro = activo && activo.dataset && activo.dataset.col;
            const colActiva = esFiltro ? activo.dataset.col : null;
            const boundActiva = esFiltro ? activo.dataset.bound : null;
            const cursorPos = esFiltro && activo.setSelectionRange ? activo.selectionStart : null;

            rerenderTablaSinFiltros();

            if (colActiva) {
                const sel = boundActiva
                    ? `[data-col="${colActiva}"][data-bound="${boundActiva}"]`
                    : `[data-col="${colActiva}"]`;
                const nuevo = document.querySelector('#filters-' + tabla + ' ' + sel);
                if (nuevo) {
                    nuevo.focus();
                    if (cursorPos != null && nuevo.setSelectionRange) {
                        try { nuevo.setSelectionRange(cursorPos, cursorPos); } catch {}
                    }
                }
            }
        }, 350);

        inp.oninput = () => { aplicar(); rerender(); };
        if (inp.tagName === 'SELECT') {
            inp.onchange = () => { aplicar(); rerenderTablaSinFiltros(); };
        }
    });
}

/* ---------- Render tabs ---------- */
let _detalleEnriquecido = [];
function getDetalleFiltrado() { return aplicarFiltrosGlobales(_detalleEnriquecido); }

function renderLotes() {
    const rows = aplicarFiltrosTabla('lotes', getDetalleFiltrado());
    const cols = [
        { key: '_id', label: 'ID' },
        { key: '_fecha', label: 'Fecha' },
        { key: '_telar', label: 'Telar' },
        { key: '_estilo', label: 'Estilo', opts: true },
        { key: 'burro', label: 'Burro' },
        { key: 'referencia', label: 'Referencia' },
        { key: '_lote_base', label: 'Lote' },
        { key: '_cadena_num', label: 'Cadena',
          render: r => r._cadena_num || (r._lc_ok === false ? '<span style="color:#dc2626">⚠</span>' : '') },
        { key: '_metros', label: 'Metros', num: true, render: r => fmtInt.format(r._metros) },
        { key: '_pts', label: 'Puntos', num: true, render: r => fmtInt.format(r._pts) },
        { key: '_pts100', label: 'Pts/100m²', num: true, render: r => r._pts100 != null ? fmtNum.format(r._pts100) : '' },
        { key: '_pts100m', label: 'Pts/100m', num: true, render: r => r._pts100m != null ? fmtNum.format(r._pts100m) : '' },
        { key: '_def', label: 'Defectos', num: true, render: r => fmtInt.format(r._def) },
        { key: '_rev', label: 'Revisador' },
        { key: '_cuadra', label: 'Cuadre', filter: false,
          render: r => `<span class="badge ${r._cuadra || 'SIN-TOTAL'}">${r._cuadra || '—'}</span>` },
    ];
    renderFiltros('lotes', rows, cols);
    renderTable('tbl-lotes', cols, rows, { pageKey: 'lotes', defaultSort: { col: '_fecha', dir: 'desc' } });
}

function agruparPor(keyFn) {
    const rows = getDetalleFiltrado();
    const map = agregarPor(rows, keyFn);
    const out = [];
    for (const [k, items] of map) {
        const a = aggGrupo(items);
        const ids = new Set(items.map(r => r._id));
        const defs = agregarDefectos(items, ids);
        const topFreq = defs.slice().sort((a, b) => b.frecuencia - a.frecuencia)[0];
        const topPts  = defs.slice().sort((a, b) => b.pts - a.pts)[0];
        const areaTop = (() => {
            const m = new Map();
            for (const d of defs) m.set(d.area, (m.get(d.area) || 0) + d.pts);
            return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
        })();
        out.push({ key: k, ...a, topFreq, topPts, areaTop });
    }
    return out;
}

function renderTelar() {
    const rows = agruparPor(r => r._telar).filter(r => r.n >= state.minRevTelar);
    const cols = [
        { key: 'key', label: 'Telar' },
        { key: 'n', label: 'N rev', num: true },
        { key: 'metros', label: 'Metros', num: true, render: r => fmtInt.format(r.metros) },
        { key: 'pts100', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r.pts100) },
        { key: 'pts100m', label: 'Pts/100m', num: true, render: r => fmtNum.format(r.pts100m) },
        { key: 'def', label: 'Defectos', num: true, render: r => fmtInt.format(r.def) },
        { key: 'topFreq', label: 'Top defecto (frec)', filter: false,
          render: r => r.topFreq ? `${r.topFreq.codigo} · ${r.topFreq.defecto}` : '' },
        { key: 'topPts', label: 'Top defecto (pts)', filter: false,
          render: r => r.topPts ? `${r.topPts.codigo} · ${r.topPts.defecto}` : '' },
        { key: 'areaTop', label: 'Top área', filter: false },
        { key: 'alerta', label: 'Alerta', filter: false,
          render: r => {
              const al = r.n < 3 ? 'POCO_DATO' : r.pts100 > 30 ? 'FUERA' : 'OK';
              return `<span class="badge ${al}">${al}</span>`;
          } },
    ];
    const filtrados = aplicarFiltrosTabla('telar', rows);
    renderFiltros('telar', rows, cols);
    renderTable('tbl-telar', cols, filtrados, { pageKey: 'telar', defaultSort: { col: 'pts100', dir: 'desc' } });
    graphBarras('chart-telar', filtrados.slice(0, 15), r => 'T' + r.key, r => r.pts100, 'Pts/100m²');
}

function renderEstilo() {
    const rows = agruparPor(r => r._estilo);
    const cols = [
        { key: 'key', label: 'Estilo' },
        { key: 'n', label: 'N rev', num: true },
        { key: 'metros', label: 'Metros', num: true, render: r => fmtInt.format(r.metros) },
        { key: 'pts100', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r.pts100) },
        { key: 'pts100m', label: 'Pts/100m', num: true, render: r => fmtNum.format(r.pts100m) },
        { key: 'topFreq', label: 'Top defecto', filter: false,
          render: r => r.topFreq ? `${r.topFreq.codigo} · ${r.topFreq.defecto}` : '' },
    ];
    const filtrados = aplicarFiltrosTabla('estilo', rows);
    renderFiltros('estilo', rows, cols);
    renderTable('tbl-estilo', cols, filtrados, { pageKey: 'estilo', defaultSort: { col: 'pts100', dir: 'desc' } });
    graphBarras('chart-estilo', filtrados.slice(0, 15), r => r.key, r => r.pts100, 'Pts/100m²');
}

function renderRevisador() {
    const rows = agruparPor(r => r._rev);
    const cols = [
        { key: 'key', label: 'Revisador' },
        { key: 'n', label: 'N rev', num: true },
        { key: 'metros', label: 'Metros', num: true, render: r => fmtInt.format(r.metros) },
        { key: 'pts100', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r.pts100) },
        { key: 'def', label: 'Defectos', num: true, render: r => fmtInt.format(r.def) },
    ];
    const filtrados = aplicarFiltrosTabla('revisador', rows);
    renderFiltros('revisador', rows, cols);
    renderTable('tbl-revisador', cols, filtrados, { pageKey: 'revisador', defaultSort: { col: 'n', dir: 'desc' } });
    graphBarras('chart-revisador', filtrados.slice(0, 15), r => r.key, r => r.pts100, 'Pts/100m²');
}

function renderDefectoTelar() {
    const det = getDetalleFiltrado();
    const rows = agregarDefectosPorTelar(det)
        .filter(r => r.frecuencia >= state.minFreqDefectoTelar)
        .sort((a, b) => b.frecuencia - a.frecuencia);

    const cols = [
        { key: 'telar', label: 'Telar' },
        { key: 'area', label: 'Área', opts: true },
        { key: 'codigo', label: 'Código' },
        { key: 'defecto', label: 'Descripción' },
        { key: 'frecuencia', label: 'Frecuencia', num: true, render: r => fmtInt.format(r.frecuencia) },
        { key: 'pts', label: 'Puntos', num: true, render: r => fmtInt.format(r.pts) },
        { key: 'pts100m2_pond', label: 'Pts/100m² pond', num: true, render: r => fmtNum.format(r.pts100m2_pond) },
        { key: 'lotes_afectados', label: 'Lotes afectados', num: true },
        { key: 'telares_afectados', label: 'Telares afectados', num: true },
    ];
    const filtrados = aplicarFiltrosTabla('defecto-telar', rows);
    renderFiltros('defecto-telar', rows, cols);
    renderTable('tbl-defecto-telar', cols, filtrados, {
        pageKey: 'defecto-telar',
        defaultSort: { col: 'frecuencia', dir: 'desc' },
    });

    const top = [...filtrados].sort((a, b) => b.frecuencia - a.frecuencia).slice(0, 15);
    graphBarras('chart-defecto-telar', top, r => `T${r.telar} · ${r.codigo}`, r => r.frecuencia, 'Frecuencia');
}

function renderDefecto() {
    const det = getDetalleFiltrado();
    const ids = new Set(det.map(r => r._id));
    const rows = agregarDefectos(det, ids)
        .sort((a, b) => b.pts - a.pts)
        .map(o => ({
            area: o.area, codigo: o.codigo, defecto: o.defecto,
            frecuencia: o.frecuencia, pts: o.pts,
            lotes: o.lotes.size, telares: o.telares.size,
        }));
    const cols = [
        { key: 'area', label: 'Área', opts: true },
        { key: 'codigo', label: 'Código' },
        { key: 'defecto', label: 'Descripción' },
        { key: 'frecuencia', label: 'Frecuencia', num: true },
        { key: 'pts', label: 'Puntos', num: true },
        { key: 'lotes', label: 'Lotes afectados', num: true },
        { key: 'telares', label: 'Telares afectados', num: true },
    ];
    const filtrados = aplicarFiltrosTabla('defecto', rows);
    renderFiltros('defecto', rows, cols);
    renderTable('tbl-defecto', cols, filtrados, { pageKey: 'defecto', defaultSort: { col: 'pts', dir: 'desc' } });
    graphBarras('chart-defecto', filtrados.slice(0, 15), r => `${r.codigo} ${r.defecto}`.slice(0, 30), r => r.pts, 'Puntos');
}

function renderArea() {
    const det = getDetalleFiltrado();
    const ids = new Set(det.map(r => r._id));
    const defs = agregarDefectos(det, ids);
    const m = new Map();
    for (const d of defs) {
        if (!m.has(d.area)) m.set(d.area, { area: d.area, frecuencia: 0, pts: 0 });
        const o = m.get(d.area);
        o.frecuencia += d.frecuencia; o.pts += d.pts;
    }
    const rows = [...m.values()];
    const total = rows.reduce((s, r) => s + r.pts, 0) || 1;
    rows.forEach(r => r.pct = +(r.pts / total * 100).toFixed(2));
    rows.sort((a, b) => b.pts - a.pts);
    renderArea._rows = rows;

    const cols = [
        { key: 'area', label: 'Área' },
        { key: 'frecuencia', label: 'Frecuencia', num: true, render: r => fmtInt.format(r.frecuencia) },
        { key: 'pts', label: 'Puntos', num: true, render: r => fmtInt.format(r.pts) },
        { key: 'pct', label: '% del total', num: true, render: r => r.pct.toFixed(2) + '%' },
    ];
    renderTable('tbl-area', cols, rows, { pageKey: 'area' });

    const ctx = document.getElementById('chart-area');
    if (ctx._chart) ctx._chart.destroy();
    ctx._chart = new Chart(ctx, {
        type: 'doughnut',
        data: { labels: rows.map(r => r.area),
                datasets: [{ data: rows.map(r => r.pts), backgroundColor: palette(rows.length) }] },
        options: { plugins: { legend: { position: 'right' } }, responsive: true, maintainAspectRatio: false },
    });
}

function renderFecha() {
    const det = getDetalleFiltrado();
    const map = agregarPor(det, r => r._fecha);
    const rows = [];
    for (const [fecha, items] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        rows.push({ fecha, ...aggGrupo(items) });
    }
    const cols = [
        { key: 'fecha', label: 'Fecha' },
        { key: 'n', label: 'N rev', num: true },
        { key: 'metros', label: 'Metros', num: true, render: r => fmtInt.format(r.metros) },
        { key: 'pts100', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r.pts100) },
        { key: 'pts100m', label: 'Pts/100m', num: true, render: r => fmtNum.format(r.pts100m) },
        { key: 'def', label: 'Defectos', num: true, render: r => fmtInt.format(r.def) },
    ];
    renderTable('tbl-fecha', cols, rows, { pageKey: 'fecha' });

    const ctx = document.getElementById('chart-fecha');
    if (ctx._chart) ctx._chart.destroy();
    ctx._chart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: rows.map(r => r.fecha),
            datasets: [
                { label: 'Pts/100m² pond', data: rows.map(r => r.pts100),
                  borderColor: '#0066cc', backgroundColor: 'rgba(0,102,204,.15)',
                  tension: .25, fill: true },
                { label: 'Pts/100m pond', data: rows.map(r => r.pts100m),
                  borderColor: '#d97706', backgroundColor: 'transparent',
                  tension: .25, borderDash: [6, 4] },
            ],
        },
        options: { responsive: true, maintainAspectRatio: false },
    });
}

function renderTopLotes() {
    const det = getDetalleFiltrado();
    const rows = [...det].filter(r => r._pts100 != null)
        .sort((a, b) => b._pts100 - a._pts100)
        .slice(0, state.topLotesN);
    const cols = [
        { key: '_id', label: 'ID' },
        { key: '_fecha', label: 'Fecha' },
        { key: '_telar', label: 'Telar' },
        { key: '_estilo', label: 'Estilo' },
        { key: 'burro', label: 'Burro' },
        { key: '_lote_base', label: 'Lote' },
        { key: '_cadena_num', label: 'Cadena',
          render: r => r._cadena_num || (r._lc_ok === false ? '⚠' : '') },
        { key: '_metros', label: 'Metros', num: true, render: r => fmtInt.format(r._metros) },
        { key: '_pts', label: 'Puntos', num: true, render: r => fmtInt.format(r._pts) },
        { key: '_pts100', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r._pts100) },
        { key: '_def', label: 'Defectos', num: true, render: r => fmtInt.format(r._def) },
    ];
    renderTable('tbl-top-lotes', cols, rows, { pageKey: 'top-lotes' });
    graphBarras('chart-top-lotes', rows, r => `ID ${r._id} · T${r._telar}`, r => r._pts100, 'Pts/100m²');
}

/* ==================== CONSULTAR LOTE ==================== */

function consulta_campoMap() {
    return {
        lote:        '_lote_base',
        cadena:      '_cadena_num',
        lote_cadena: '_cadena',
        id:          '_id',
        referencia:  'referencia',
        estilo:      '_estilo',
    };
}

function consulta_poblarSugerencias() {
    const campo = document.getElementById('consulta-campo')?.value || state.consulta.campo;
    const datalist = document.getElementById('consulta-sugerencias');
    if (!datalist) return;

    const key = consulta_campoMap()[campo] || '_lote_base';
    const valores = [...new Set(
        getDetalleFiltrado().map(r => txt(r[key])).filter(Boolean)
    )].sort();

    datalist.innerHTML = valores.map(v => `<option value="${v}">`).join('');
}

function consulta_render() {
    const campo   = document.getElementById('consulta-campo')?.value || state.consulta.campo;
    const valor   = (document.getElementById('consulta-valor')?.value || '').trim().toLowerCase();
    const orden   = document.getElementById('consulta-orden')?.value || state.consulta.orden;
    const tbl     = document.getElementById('tbl-consulta');
    const resumen = document.getElementById('consulta-resumen');
    if (!tbl) return;

    if (!valor) {
        tbl.innerHTML = '';
        if (resumen) {
            resumen.innerHTML = '<em>Ingresá un valor para buscar. ' +
                'Ejemplos: Lote <b>402221</b> (6 dígitos), Cadena <b>06</b> (2 dígitos), ' +
                'ID revisión <b>3575</b>, Referencia <b>0115-42405</b>.</em>';
        }
        return;
    }

    const key = consulta_campoMap()[campo] || '_lote_base';
    const matches = getDetalleFiltrado().filter(r =>
        String(r[key] || '').toLowerCase().includes(valor)
    );

    if (!matches.length) {
        tbl.innerHTML = '';
        if (resumen) resumen.textContent = `No se encontraron lotes con ${campo} = "${valor}".`;
        return;
    }

    const grupos = new Map();
    for (const r of matches) {
        const gkey = `${r._telar}|${r._lote_base}|${r._cadena_num}`;
        if (!grupos.has(gkey)) {
            grupos.set(gkey, {
                telar: r._telar,
                lote_base: r._lote_base,
                cadena_num: r._cadena_num,
                lc_ok: r._lc_ok,
                lotes_ids: [],
                metros: 0,
                pts_total: 0,
                pts100x: 0,
            });
        }
        const g = grupos.get(gkey);
        g.lotes_ids.push(r._id);
        g.metros += r._metros;
        g.pts_total += r._pts;
        g.pts100x += (r._pts100 || 0) * r._metros;
    }

    const rows = [...grupos.values()].map(g => ({
        telar: g.telar,
        lote_base: g.lote_base || '—',
        cadena_num: g.cadena_num || (g.lc_ok === false ? '⚠ error' : '—'),
        lc_ok: g.lc_ok,
        n_lotes: g.lotes_ids.length,
        lotes_ids_str: g.lotes_ids.join(', '),
        metros: g.metros,
        pts_total: g.pts_total,
        pts100_pond: g.metros ? (g.pts100x / g.metros) : 0,
    }));

    const cols = [
        { key: 'telar', label: 'Telar', num: true, render: r => `T${r.telar}` },
        { key: 'lote_base', label: 'Lote' },
        { key: 'cadena_num', label: 'Cadena' },
        { key: 'n_lotes', label: '# Lotes', num: true },
        { key: 'lotes_ids_str', label: 'IDs revisión' },
        { key: 'metros', label: 'Metros', num: true, render: r => fmtInt.format(r.metros) },
        { key: 'pts_total', label: 'Puntos', num: true, render: r => fmtInt.format(r.pts_total) },
        { key: 'pts100_pond', label: 'Pts/100m²', num: true, render: r => fmtNum.format(r.pts100_pond) },
    ];

    const sortMap = {
        telar_asc:   { col: 'telar',       dir: 'asc'  },
        lote_asc:    { col: 'lote_base',   dir: 'asc'  },
        cadena_asc:  { col: 'cadena_num',  dir: 'asc'  },
        pts100_desc: { col: 'pts100_pond', dir: 'desc' },
    };
    const defaultSort = sortMap[orden] || sortMap.telar_asc;

    renderTable('tbl-consulta', cols, rows, {
        pageKey: 'consulta',
        defaultSort,
    });

    const telaresUnicos = new Set(rows.map(r => r.telar)).size;
    const lotesUnicos   = new Set(rows.map(r => r.lote_base)).size;
    const cadenasUnicas = new Set(rows.map(r => r.cadena_num)).size;
    const totalLotes    = rows.reduce((s, r) => s + r.n_lotes, 0);
    if (resumen) {
        resumen.innerHTML =
            `Encontrados <b>${totalLotes}</b> lote(s) en <b>${telaresUnicos}</b> telar(es), ` +
            `con <b>${lotesUnicos}</b> lote-base y <b>${cadenasUnicas}</b> cadena(s) distinta(s).`;
    }
}

function consulta_seleccionarEnMapa() {
    const campo = document.getElementById('consulta-campo')?.value || state.consulta.campo;
    const valor = (document.getElementById('consulta-valor')?.value || '').trim().toLowerCase();
    if (!valor) { toast('Primero buscá algo'); return; }

    const key = consulta_campoMap()[campo] || '_lote_base';
    const ids = getDetalleFiltrado()
        .filter(r => String(r[key] || '').toLowerCase().includes(valor))
        .map(r => r._id)
        .slice(0, 9);

    if (!ids.length) { toast('No hay lotes para seleccionar'); return; }

    state.rollo.lotesSel = ids;

    document.querySelectorAll('.tabnav button').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    const btn = document.querySelector('.tabnav button[data-tab="rollo"]');
    if (btn) btn.classList.add('active');
    const tab = document.querySelector('.tab[data-tab="rollo"]');
    if (tab) tab.classList.add('active');
    renderTabActiva();
    guardarEstado();

    toast(`Seleccionados ${ids.length} lote(s) en el mapa del rollo`);
}

function renderConsulta() {
    const cCampo = document.getElementById('consulta-campo');
    const cValor = document.getElementById('consulta-valor');
    const cOrden = document.getElementById('consulta-orden');
    if (cCampo) cCampo.value = state.consulta.campo;
    if (cValor) cValor.value = state.consulta.valor;
    if (cOrden) cOrden.value = state.consulta.orden;
    consulta_poblarSugerencias();
    consulta_render();
}

/* ==================== MAPA DEL ROLLO ==================== */

const ROLLO_PALETTE = [
    '#0066cc', '#dc2626', '#16a34a', '#d97706', '#7c3aed',
    '#0891b2', '#be185d', '#4b5563', '#ca8a04', '#0d9488',
    '#9333ea', '#b91c1c', '#15803d', '#a16207', '#0f766e',
    '#1d4ed8', '#c2410c', '#a21caf', '#4d7c0f', '#7e22ce',
];
function colorPorCodigo(codigo) {
    if (state.rollo.paleta[codigo]) return state.rollo.paleta[codigo];
    const idx = Object.keys(state.rollo.paleta).length;
    const color = ROLLO_PALETTE[idx % ROLLO_PALETTE.length];
    state.rollo.paleta[codigo] = color;
    return color;
}

function rollo_detallesDeLotes(ids) {
    const set = new Set(ids);
    return getDetalleFiltrado().filter(d => set.has(d._id));
}

function rollo_defectosDeLote(id) {
    const idNorm = txt(id);
    const a = state.raw.defectos.filter(r => txt(r.id_revision) === idNorm);
    return a.map(r => ({
        id_revision: txt(r.id_revision),
        posicion:    Number(String(r.posicion ?? '').replace(',', '.')) || 0,
        puntos:      Number(r.puntos) || 0,
        codigo:      txt(r.codigo),
        descripcion: txt(r.descripcion),
        long_defecto: Number(r.long_defecto) || 0,
        tot_puntos:  Number(r.tot_puntos) || 0,
        comentarios: txt(r.comentarios),
    })).sort((a, b) => a.posicion - b.posicion);
}

function rollo_lotesDisponibles() {
    return getDetalleFiltrado()
        .filter(d => {
            if (state.rollo.filtroTelar && d._telar !== state.rollo.filtroTelar) return false;
            if (state.rollo.filtroLote && !txt(d._lote_base).includes(state.rollo.filtroLote)) return false;
            if (state.rollo.filtroCadena && !txt(d._cadena_num).includes(state.rollo.filtroCadena)) return false;
            return true;
        })
        .map(d => ({
            id: d._id,
            burro: d.burro,
            telar: d._telar,
            estilo: d._estilo,
            ref: d.referencia,
            fecha: d._fecha,
            metros: d._metros,
            lote_base: d._lote_base,
            cadena_num: d._cadena_num,
            lc_ok: d._lc_ok,
        }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha) || Number(b.id) - Number(a.id));
}

function rollo_renderFiltros() {
    const selTelar = document.getElementById('rollo-filtro-telar');
    if (selTelar) {
        const telares = [...new Set(getDetalleFiltrado().map(d => d._telar).filter(Boolean))].sort();
        const cur = state.rollo.filtroTelar || '';
        selTelar.innerHTML = '<option value="">Todos</option>' +
            telares.map(t => `<option ${t === cur ? 'selected' : ''} value="${t}">T${t}</option>`).join('');
    }
    const inputLote = document.getElementById('rollo-filtro-lote');
    if (inputLote) inputLote.value = state.rollo.filtroLote || '';
    const inputCadena = document.getElementById('rollo-filtro-cadena');
    if (inputCadena) inputCadena.value = state.rollo.filtroCadena || '';
}

function rollo_renderSelectorLotes() {
    const cont = document.getElementById('rollo-lotes');
    if (!cont) return;
    const lotes = rollo_lotesDisponibles();
    const selSet = new Set(state.rollo.lotesSel);

    // *** Calcular posición de cada lote seleccionado (orden por cadena) ***
    const ordenSel = new Map();
    rollo_lotesSelOrdenados().forEach((id, i) => ordenSel.set(id, i + 1));

    if (!lotes.length) {
        cont.innerHTML = '<em style="color:var(--muted);font-size:12px">Sin lotes para los filtros actuales</em>';
        return;
    }

    cont.innerHTML = lotes.map(l => {
        const lcTxt = l.lc_ok === false
            ? `L${l.lote_base || '?'} · cad ⚠`
            : `L${l.lote_base} · C${l.cadena_num}`;
        const pos = ordenSel.get(l.id);
        const posBadge = pos
            ? `<span style="display:inline-block;min-width:24px;padding:0 6px;margin-right:4px;` +
              `background:var(--primary);color:#fff;border-radius:10px;font-size:10px;font-weight:700;` +
              `text-align:center;">#${pos}</span>`
            : '';
        return `
        <label>
            <input type="checkbox" value="${l.id}" ${selSet.has(l.id) ? 'checked' : ''}>
            <span>${posBadge}ID ${l.id} · T${l.telar} · ${l.estilo || '—'} · ${lcTxt} · ${fmtFecha(l.fecha)} · ${fmtInt.format(l.metros)}m</span>
        </label>`;
    }).join('');

    cont.querySelectorAll('input[type=checkbox]').forEach(cb => {
        cb.onchange = () => {
            const val = cb.value;
            const set = new Set(state.rollo.lotesSel);
            if (cb.checked) {
                if (set.size >= 9) {
                    cb.checked = false;
                    toast('Máximo 9 lotes para comparar');
                    return;
                }
                set.add(val);
            } else {
                set.delete(val);
            }
            state.rollo.lotesSel = [...set];
            renderRolloTabla();
            rollo_renderCodigos();
            rollo_renderSelectorLotes();   // *** refrescar el #N ***
            rollo_renderMapa();
            rollo_renderHistograma();
        };
    });
}

function rollo_renderCodigos() {
    const cont = document.getElementById('rollo-codigos');
    if (!cont) return;
    const ids = new Set(state.rollo.lotesSel);
    if (!ids.size) {
        cont.innerHTML = '<span class="cod-label">Códigos</span><em style="color:var(--muted)">Seleccioná al menos un lote</em>';
        return;
    }
    const map = new Map();
    for (const id of ids) {
        for (const d of rollo_defectosDeLote(id)) {
            if (!map.has(d.codigo)) map.set(d.codigo, { descripcion: d.descripcion, frecuencia: 0 });
            map.get(d.codigo).frecuencia++;
        }
    }
    const codigos = [...map.entries()].sort((a, b) => b[1].frecuencia - a[1].frecuencia);

    cont.innerHTML = '<span class="cod-label">Códigos</span>' + codigos.map(([cod, info]) => {
        const off = state.rollo.codigosOff.has(cod);
        return `<span class="cod-tag ${off ? 'off' : ''}" data-cod="${cod}">
                    <span class="swatch" style="background:${colorPorCodigo(cod)}"></span>
                    <span>${cod} · ${info.descripcion.slice(0, 26)}${info.descripcion.length > 26 ? '…' : ''}</span>
                    <span style="color:var(--muted);font-weight:600">${info.frecuencia}</span>
                </span>`;
    }).join('');

    cont.querySelectorAll('.cod-tag').forEach(tag => tag.onclick = () => {
        const cod = tag.dataset.cod;
        const off = new Set(state.rollo.codigosOff);
        if (off.has(cod)) off.delete(cod); else off.add(cod);
        state.rollo.codigosOff = off;
        rollo_renderCodigos();
        rollo_renderMapa();
        rollo_renderHistograma();
    });
}

function rollo_renderMapa() {
    const canvas = document.getElementById('rollo-mapa');
    if (!canvas) return;

    // *** Orden por cadena ascendente ***
    const ids = rollo_lotesSelOrdenados();

    if (!ids.length) {
        canvas.width = canvas.clientWidth || 1000;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#9ca3af';
        ctx.font = '14px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText('Seleccioná 1–9 lotes para ver el mapa', canvas.width / 2, 90);
        return;
    }

    const dpr = window.devicePixelRatio || 1;
    const cssWidth = (canvas.parentElement.clientWidth || 1000) - 28;
    const lanes = ids.length;
    const laneH = 46;
    const marginL = 100, marginR = 30, marginTop = 20, marginBot = 30;
    const cssHeight = marginTop + lanes * laneH + marginBot;

    canvas.style.width = cssWidth + 'px';
    canvas.style.height = cssHeight + 'px';
    canvas.width = cssWidth * dpr;
    canvas.height = cssHeight * dpr;

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const detalles = rollo_detallesDeLotes(ids);
    const maxLen = Math.max(...detalles.map(d => d._metros), 1);
    const plotW = cssWidth - marginL - marginR;

    ctx.fillStyle = '#fafbfd';
    ctx.fillRect(marginL, marginTop, plotW, lanes * laneH);

    const stepMs = maxLen > 5000 ? 1000 : maxLen > 2000 ? 500 : maxLen > 1000 ? 250 : 100;
    ctx.strokeStyle = '#e3e8ee';
    ctx.fillStyle = '#6b7280';
    ctx.font = '11px system-ui';
    ctx.textAlign = 'center';
    for (let m = 0; m <= maxLen; m += stepMs) {
        const x = marginL + (m / maxLen) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, marginTop);
        ctx.lineTo(x, marginTop + lanes * laneH);
        ctx.stroke();
        ctx.fillText(`${m}`, x, marginTop + lanes * laneH + 16);
    }

    ctx.fillStyle = '#6b7280';
    ctx.font = '11px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('Metros desde el inicio del rollo (1 = arranque)', marginL + plotW / 2, cssHeight - 6);

    ids.forEach((id, idx) => {
        const det = detalles.find(d => d._id === id);
        if (!det) return;
        const pos = idx + 1;
        const y0 = marginTop + idx * laneH + laneH / 2;
        const loteLen = det._metros || 1;

        // Etiqueta con posición #N
        ctx.fillStyle = '#0066cc';
        ctx.font = 'bold 11px system-ui';
        ctx.textAlign = 'right';
        ctx.fillText(`#${pos}`, marginL - 8, y0 - 4);

        ctx.fillStyle = '#1a2332';
        ctx.font = 'bold 12px system-ui';
        ctx.fillText(`ID ${id}`, marginL - 8, y0 + 9);

        ctx.font = '10px system-ui';
        ctx.fillStyle = '#6b7280';
        const lcTxt = det._lc_ok === false
            ? `T${det._telar} · L${det._lote_base} · ⚠`
            : `T${det._telar} · L${det._lote_base} C${det._cadena_num}`;
        ctx.fillText(`${lcTxt} · ${loteLen}m`, marginL - 8, y0 + 21);

        const x0 = marginL;
        const x1 = marginL + (loteLen / maxLen) * plotW;
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.stroke();

        const defectos = rollo_defectosDeLote(id);
        if (defectos.length === 0) {
            ctx.fillStyle = '#dc2626';
            ctx.font = '11px system-ui';
            ctx.textAlign = 'left';
            ctx.fillText(`(sin defectos para ID ${id})`, marginL, y0 + 4);
        }
        defectos.forEach(d => {
            if (state.rollo.codigosOff.has(d.codigo)) return;
            if (!d.posicion) return;
            const x = x0 + (Math.min(d.posicion, loteLen) / maxLen) * plotW;
            const color = colorPorCodigo(d.codigo);
            const radio = Math.max(3, Math.min(6, 3 + (d.tot_puntos || 1) * 0.4));

            if (d.long_defecto > 0) {
                const xEnd = x0 + (Math.min(d.posicion + d.long_defecto, loteLen) / maxLen) * plotW;
                ctx.fillStyle = color + '55';
                ctx.fillRect(x, y0 - 6, Math.max(2, xEnd - x), 12);
            }

            ctx.beginPath();
            ctx.arc(x, y0, radio, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 1;
            ctx.stroke();
        });
    });

    canvas._hoverData = { ids, detalles, maxLen, marginL, marginTop, laneH, plotW };

    if (!canvas._hoverHandler) {
        const tooltip = document.createElement('div');
        tooltip.id = 'rollo-tooltip';
        tooltip.style.cssText = 'position:fixed;background:#111827;color:#fff;' +
            'padding:6px 10px;border-radius:6px;font-size:12px;pointer-events:none;' +
            'z-index:300;display:none;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.3)';
        document.body.appendChild(tooltip);

        canvas.addEventListener('mousemove', e => {
            const hd = canvas._hoverData;
            if (!hd) return;
            const rect = canvas.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            if (mx < hd.marginL || mx > hd.marginL + hd.plotW) {
                tooltip.style.display = 'none'; return;
            }
            const idx = Math.floor((my - hd.marginTop) / hd.laneH);
            if (idx < 0 || idx >= hd.ids.length) { tooltip.style.display = 'none'; return; }
            const id = hd.ids[idx];
            const det = hd.detalles.find(d => d._id === id);
            if (!det) { tooltip.style.display = 'none'; return; }
            const metro = ((mx - hd.marginL) / hd.plotW) * hd.maxLen;
            const toleranciaM = (8 / hd.plotW) * hd.maxLen;
            const cercanos = rollo_defectosDeLote(id)
                .filter(d => !state.rollo.codigosOff.has(d.codigo))
                .filter(d => Math.abs(d.posicion - metro) <= toleranciaM);
            if (!cercanos.length) { tooltip.style.display = 'none'; return; }
            const d = cercanos[0];
            tooltip.innerHTML = `#${idx + 1} · ID ${d.id_revision} · <b>${d.posicion} m</b><br>
                <span style="color:${colorPorCodigo(d.codigo)}">●</span>
                ${d.codigo} · ${d.descripcion}${d.long_defecto > 0 ? ` · ${d.long_defecto}m` : ''}
                ${d.tot_puntos ? ` · ${d.tot_puntos} pts` : ''}
                ${d.comentarios ? `<br><em style="color:#9ca3af">${d.comentarios}</em>` : ''}`;
            tooltip.style.display = 'block';
            tooltip.style.left = (e.clientX + 12) + 'px';
            tooltip.style.top = (e.clientY + 12) + 'px';
        });
        canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
        canvas._hoverHandler = true;
    }
}

function rollo_renderHistograma() {
    const ctx = document.getElementById('rollo-histograma');
    if (!ctx) return;
    if (ctx._chart) ctx._chart.destroy();

    // *** Orden por cadena ascendente ***
    let ids;
    if (state.rollo.alcance === 'seleccion') ids = rollo_lotesSelOrdenados();
    else ids = getDetalleFiltrado().map(d => d._id);
    if (!ids.length) return;

    const franja = state.rollo.franja;
    const metrica = state.rollo.metrica;

    const detalles = rollo_detallesDeLotes(ids);
    const maxLen = Math.max(...detalles.map(d => d._metros), 1);
    const nFranjas = Math.ceil(maxLen / franja) || 1;
    const buckets = new Array(nFranjas).fill(0);

    ids.forEach(id => {
        for (const d of rollo_defectosDeLote(id)) {
            if (state.rollo.codigosOff.has(d.codigo)) continue;
            const f = Math.min(nFranjas - 1, Math.floor((d.posicion - 1) / franja));
            if (f < 0) continue;
            buckets[f] += metrica === 'puntos' ? (d.tot_puntos || 1) : 1;
        }
    });

    const labels = buckets.map((_, i) => `${i * franja}–${(i + 1) * franja}m`);

    ctx._chart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: metrica === 'puntos' ? 'Puntos' : 'Defectos',
                data: buckets,
                backgroundColor: '#0066cc',
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                title: {
                    display: true,
                    text: `${metrica === 'puntos' ? 'Puntos' : 'Defectos'} por franja de ${franja} m ` +
                          `(${state.rollo.alcance === 'seleccion' ? 'lotes seleccionados' : 'todos los del filtro'})`,
                },
            },
            scales: {
                x: { title: { display: true, text: 'Metros del rollo' } },
                y: { beginAtZero: true, title: { display: true,
                     text: metrica === 'puntos' ? 'Puntos' : 'Frecuencia' } },
            },
        },
    });
}

function renderRolloTabla() {
    // *** Orden por cadena ascendente ***
    const idsOrdenados = rollo_lotesSelOrdenados();
    if (!idsOrdenados.length) { document.getElementById('tbl-rollo-detalle').innerHTML = ''; return; }

    const ordenLotes = new Map();
    idsOrdenados.forEach((id, i) => ordenLotes.set(id, i));

    const rows = [];
    for (const id of idsOrdenados) {
        for (const d of rollo_defectosDeLote(id)) {
            if (state.rollo.codigosOff.has(d.codigo)) continue;
            rows.push(d);
        }
    }
    rows.sort((a, b) => {
        const oa = ordenLotes.get(a.id_revision) ?? 999;
        const ob = ordenLotes.get(b.id_revision) ?? 999;
        if (oa !== ob) return oa - ob;
        return a.posicion - b.posicion;
    });

    const cols = [
        { key: 'id_revision', label: 'ID lote' },
        { key: 'posicion',    label: 'Metro', num: true },
        { key: 'codigo',      label: 'Código' },
        { key: 'descripcion', label: 'Descripción' },
        { key: 'long_defecto', label: 'Long. (m)', num: true,
          render: r => r.long_defecto ? r.long_defecto : '' },
        { key: 'puntos', label: 'Pts', num: true },
        { key: 'tot_puntos', label: 'Tot. pts', num: true,
          render: r => r.tot_puntos || '' },
        { key: 'comentarios', label: 'Comentarios' },
    ];
    renderTable('tbl-rollo-detalle', cols, rows, {
        pageKey: 'rollo-detalle',
        defaultSort: { col: 'posicion', dir: 'asc' },
    });
}

function renderRollo() {
    rollo_renderFiltros();
    rollo_renderSelectorLotes();
    rollo_renderCodigos();
    rollo_renderMapa();
    rollo_renderHistograma();
    renderRolloTabla();
}

/* ---------- Gráficos genéricos ---------- */
const PALETTE = ['#0066cc','#16a34a','#d97706','#dc2626','#7c3aed','#0891b2','#be185d','#4b5563'];
const palette = n => Array.from({ length: n }, (_, i) => PALETTE[i % PALETTE.length]);
function graphBarras(elId, rows, labelFn, valFn, axisLabel) {
    const ctx = document.getElementById(elId);
    if (!ctx) return;
    if (ctx._chart) ctx._chart.destroy();
    ctx._chart = new Chart(ctx, {
        type: 'bar',
        data: { labels: rows.map(labelFn),
                datasets: [{ label: axisLabel, data: rows.map(valFn), backgroundColor: '#0066cc' }] },
        options: {
            indexAxis: 'y', responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { x: { beginAtZero: true, title: { display: true, text: axisLabel } } },
        },
    });
}

/* ---------- Export ---------- */
function toCsv(rows, columns) {
    if (!rows.length) return '';
    const cols = columns ? columns.map(c => c.key) : Object.keys(rows[0]);
    const header = columns ? columns.map(c => c.label) : cols;
    const esc = v => {
        if (v == null) return '';
        const s = String(v);
        return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return '\uFEFF' + header.map(esc).join(',') + '\n'
        + rows.map(r => cols.map(c => esc(r[c])).join(',')).join('\n');
}
function descargar(nombre, contenido) {
    const blob = new Blob([contenido], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = nombre;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
}
function exportarTabla(nombre) {
    const tab = {
        lotes:        { fn: () => aplicarFiltrosTabla('lotes', getDetalleFiltrado()) },
        telar:        { fn: () => agruparPor(r => r._telar).filter(r => r.n >= state.minRevTelar) },
        estilo:       { fn: () => agruparPor(r => r._estilo) },
        revisador:    { fn: () => agruparPor(r => r._rev) },
        'defecto-telar': { fn: () => agregarDefectosPorTelar(getDetalleFiltrado())
                                .filter(r => r.frecuencia >= state.minFreqDefectoTelar) },
        defecto:      { fn: () => {
            const det = getDetalleFiltrado();
            const ids = new Set(det.map(r => r._id));
            return agregarDefectos(det, ids);
        }},
        area:         { fn: () => renderArea._rows || [] },
        fecha:        { fn: () => {
            const det = getDetalleFiltrado();
            const map = agregarPor(det, r => r._fecha);
            return [...map.entries()].sort().map(([fecha, items]) => ({ fecha, ...aggGrupo(items) }));
        }},
        'top-lotes':  { fn: () => [...getDetalleFiltrado()].filter(r => r._pts100 != null)
                                .sort((a, b) => b._pts100 - a._pts100).slice(0, state.topLotesN) },
        consulta:     { fn: () => {
            const campo = state.consulta.campo;
            const valor = (state.consulta.valor || '').trim().toLowerCase();
            if (!valor) return [];
            const key = consulta_campoMap()[campo] || '_lote_base';
            const matches = getDetalleFiltrado().filter(r =>
                String(r[key] || '').toLowerCase().includes(valor)
            );
            const grupos = new Map();
            for (const r of matches) {
                const gkey = `${r._telar}|${r._lote_base}|${r._cadena_num}`;
                if (!grupos.has(gkey)) grupos.set(gkey, {
                    telar: r._telar, lote_base: r._lote_base, cadena_num: r._cadena_num,
                    lote_cadena_raw: r._cadena,
                    lotes_ids: [], metros: 0, pts_total: 0, pts100x: 0,
                });
                const g = grupos.get(gkey);
                g.lotes_ids.push(r._id);
                g.metros += r._metros;
                g.pts_total += r._pts;
                g.pts100x += (r._pts100 || 0) * r._metros;
            }
            return [...grupos.values()].map(g => ({
                telar: g.telar,
                lote_base: g.lote_base,
                cadena_num: g.cadena_num,
                lote_cadena_raw: g.lote_cadena_raw,
                n_lotes: g.lotes_ids.length,
                lotes_ids: g.lotes_ids.join(', '),
                metros: g.metros,
                pts_total: g.pts_total,
                pts100_pond: g.metros ? (g.pts100x / g.metros) : 0,
            }));
        }},
        rollo:        { fn: () => {
            const rows = [];
            // *** Orden por cadena ascendente ***
            for (const id of rollo_lotesSelOrdenados()) {
                for (const d of rollo_defectosDeLote(id)) {
                    if (state.rollo.codigosOff.has(d.codigo)) continue;
                    rows.push(d);
                }
            }
            return rows;
        }},
    }[nombre];
    if (!tab) return;
    const rows = tab.fn();
    const csv = toCsv(rows);
    descargar(`sisgo_${nombre}_${new Date().toISOString().slice(0, 10)}.csv`, csv);
    toast(`Exportado: ${rows.length} filas`);
}
function exportarGlobal() {
    const det = getDetalleFiltrado();
    const ids = new Set(det.map(r => r._id));
    const partes = {
        detalle:  det,
        telar:    agruparPor(r => r._telar),
        estilo:   agruparPor(r => r._estilo),
        revisador:agruparPor(r => r._rev),
        'defecto-telar': agregarDefectosPorTelar(det),
        defecto:  agregarDefectos(det, ids),
    };
    for (const [k, rows] of Object.entries(partes)) {
        descargar(`sisgo_${k}_filtrado.csv`, toCsv(rows));
    }
    toast('Exportación global completada');
}

/* ---------- Coordinación ---------- */
function renderTabActiva() {
    const act = document.querySelector('.tabnav button.active')?.dataset.tab;
    switch (act) {
        case 'lotes':         renderLotes();         break;
        case 'telar':         renderTelar();         break;
        case 'estilo':        renderEstilo();        break;
        case 'revisador':     renderRevisador();     break;
        case 'defecto-telar': renderDefectoTelar();  break;
        case 'defecto':       renderDefecto();       break;
        case 'area':          renderArea();          break;
        case 'fecha':         renderFecha();         break;
        case 'top-lotes':     renderTopLotes();      break;
        case 'consulta':      renderConsulta();      break;
        case 'rollo':         renderRollo();         break;
    }
}
function rerenderTablaSinFiltros() {
    _skipFiltros = true;
    try { renderTabActiva(); }
    finally { _skipFiltros = false; }
}
function renderAll() {
    _detalleEnriquecido = unirDetalleTotales();
    const globales = getDetalleFiltrado();
    renderKpis(globales);
    refrescarEstilosGlobal();
    actualizarRangoFechas();
    _skipFiltros = false;
    renderTabActiva();
    guardarEstado();
}
function refrescarEstilosGlobal() {
    const el = document.getElementById('f-estilo');
    if (!el) return;
    const set = new Set(_detalleEnriquecido.map(r => r._estilo).filter(Boolean));
    const cur = state.filtrosGlobales.estilo || '';
    el.innerHTML = '<option value="">Todos</option>' +
        [...set].sort().map(e => `<option ${e === cur ? 'selected' : ''}>${e}</option>`).join('');
}
function actualizarRangoFechas() {
    const el = document.getElementById('rango-texto');
    const cont = document.getElementById('rango-info');
    const fDesde = document.getElementById('f-desde');
    const fHasta = document.getElementById('f-hasta');
    if (!el || !cont) return;

    const fechas = _detalleEnriquecido.map(r => r._fecha).filter(Boolean).sort();
    if (!fechas.length) {
        el.textContent = 'sin datos';
        cont.className = 'range-info empty';
        fDesde.removeAttribute('min'); fDesde.removeAttribute('max');
        fHasta.removeAttribute('min'); fHasta.removeAttribute('max');
        return;
    }
    const min = fechas[0];
    const max = fechas[fechas.length - 1];
    const nDias = new Set(fechas).size;
    el.textContent = `${fmtFecha(min)} → ${fmtFecha(max)}  ·  ${nDias} día${nDias === 1 ? '' : 's'}`;
    fDesde.min = min; fDesde.max = max;
    fHasta.min = min; fHasta.max = max;
    const ff = state.filtrosGlobales;
    const aplicado = (ff.desde && ff.desde !== min) || (ff.hasta && ff.hasta !== max);
    cont.className = 'range-info' + (aplicado ? ' filtered' : '');
}

/* ---------- Persistencia ---------- */
function guardarEstado() {
    try {
        localStorage.setItem('sisgo_dashboard_state', JSON.stringify({
            filtrosGlobales: state.filtrosGlobales,
            filtros: state.filtros,
            tab: document.querySelector('.tabnav button.active')?.dataset.tab,
            minRevTelar: state.minRevTelar,
            topLotesN: state.topLotesN,
            minFreqDefectoTelar: state.minFreqDefectoTelar,
            rollo: {
                lotesSel: state.rollo.lotesSel,
                franja: state.rollo.franja,
                metrica: state.rollo.metrica,
                alcance: state.rollo.alcance,
                filtroTelar: state.rollo.filtroTelar,
                filtroLote: state.rollo.filtroLote,
                filtroCadena: state.rollo.filtroCadena,
            },
            consulta: {
                campo: state.consulta.campo,
                valor: state.consulta.valor,
                orden: state.consulta.orden,
            },
        }));
    } catch {}
}
function cargarEstado() {
    try {
        const raw = localStorage.getItem('sisgo_dashboard_state');
        if (!raw) return;
        const s = JSON.parse(raw);
        if (s.filtrosGlobales) state.filtrosGlobales = { ...state.filtrosGlobales, ...s.filtrosGlobales };
        if (s.filtros) state.filtros = s.filtros;
        if (s.minRevTelar) state.minRevTelar = s.minRevTelar;
        if (s.topLotesN) state.topLotesN = s.topLotesN;
        if (s.minFreqDefectoTelar) state.minFreqDefectoTelar = s.minFreqDefectoTelar;
        if (s.rollo) {
            state.rollo.lotesSel = s.rollo.lotesSel || [];
            state.rollo.franja = s.rollo.franja || 50;
            state.rollo.metrica = s.rollo.metrica || 'frecuencia';
            state.rollo.alcance = s.rollo.alcance || 'seleccion';
            state.rollo.filtroTelar = s.rollo.filtroTelar || '';
            state.rollo.filtroLote = s.rollo.filtroLote || '';
            state.rollo.filtroCadena = s.rollo.filtroCadena || '';
        }
        if (s.consulta) {
            let campo = s.consulta.campo || 'lote';
            let valor = s.consulta.valor || '';
            if (campo === 'id_lote') campo = 'id';
            if (campo === 'cadena' && valor.length >= 7) campo = 'lote_cadena';
            const validos = ['lote', 'cadena', 'lote_cadena', 'id', 'referencia', 'estilo'];
            state.consulta.campo = validos.includes(campo) ? campo : 'lote';
            state.consulta.valor = valor;
            state.consulta.orden = s.consulta.orden || 'telar_asc';
        }
        if (s.tab) {
            document.querySelectorAll('.tabnav button').forEach(b =>
                b.classList.toggle('active', b.dataset.tab === s.tab));
            document.querySelectorAll('.tab').forEach(t =>
                t.classList.toggle('active', t.dataset.tab === s.tab));
        }
    } catch {}
}

/* ---------- Wiring ---------- */
function wireUi() {
    document.querySelectorAll('.tabnav button').forEach(b => b.onclick = () => {
        document.querySelectorAll('.tabnav button').forEach(x => x.classList.remove('active'));
        document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        document.querySelector(`.tab[data-tab="${b.dataset.tab}"]`).classList.add('active');
        renderTabActiva();
        guardarEstado();
    });

    const fDesde = document.getElementById('f-desde');
    const fHasta = document.getElementById('f-hasta');
    const fBuscar = document.getElementById('f-buscar');
    fDesde.value = state.filtrosGlobales.desde || '';
    fHasta.value = state.filtrosGlobales.hasta || '';
    fBuscar.value = state.filtrosGlobales.buscar || '';
    fDesde.oninput = debounce(() => { state.filtrosGlobales.desde = fDesde.value; renderAll(); }, 250);
    fHasta.oninput = debounce(() => { state.filtrosGlobales.hasta = fHasta.value; renderAll(); }, 250);
    fBuscar.oninput = debounce(() => { state.filtrosGlobales.buscar = fBuscar.value; renderAll(); }, 300);

    const fEstilo = document.getElementById('f-estilo');
    fEstilo.onchange = () => {
        state.filtrosGlobales.estilo = fEstilo.value;
        renderAll();
    };

    document.getElementById('btn-import').onclick = () => document.getElementById('file-input').click();
    document.getElementById('file-input').onchange = async e => {
        if (!e.target.files.length) return;
        await cargarArchivos(e.target.files);
        toast('CSV importados');
        setStatus('Datos cargados', 'ok');
    };
    document.getElementById('btn-export-global').onclick = exportarGlobal;
    document.getElementById('btn-reset').onclick = () => {
        state.filtros = {};
        state.filtrosGlobales = { desde: '', hasta: '', buscar: '', estilo: '' };
        state.rollo.lotesSel = [];
        state.rollo.codigosOff = new Set();
        state.rollo.filtroTelar = '';
        state.rollo.filtroLote = '';
        state.rollo.filtroCadena = '';
        state.consulta.valor = '';
        delete state.orden['consulta'];
        fDesde.value = ''; fHasta.value = ''; fBuscar.value = ''; fEstilo.value = '';
        document.querySelectorAll('.filters-row').forEach(el => el.innerHTML = '');
        renderAll();
        toast('Filtros limpiados');
    };
    document.querySelectorAll('[data-export]').forEach(b =>
        b.onclick = () => exportarTabla(b.dataset.export));

    const minRev = document.getElementById('min-rev-telar');
    minRev.value = state.minRevTelar;
    minRev.oninput = debounce(e => { state.minRevTelar = +e.target.value || 1; renderTelar(); }, 300);

    const topN = document.getElementById('top-lotes-n');
    topN.value = state.topLotesN;
    topN.oninput = debounce(e => { state.topLotesN = +e.target.value || 10; renderTopLotes(); }, 300);

    const minFreq = document.getElementById('min-freq-defecto-telar');
    if (minFreq) {
        minFreq.value = state.minFreqDefectoTelar;
        minFreq.oninput = debounce(e => { state.minFreqDefectoTelar = +e.target.value || 1; renderDefectoTelar(); }, 300);
    }

    /* --- Consultar lote --- */
    const cCampo = document.getElementById('consulta-campo');
    const cValor = document.getElementById('consulta-valor');
    const cOrden = document.getElementById('consulta-orden');
    const cBtn   = document.getElementById('consulta-ver-mapa');

    if (cCampo) {
        cCampo.onchange = () => {
            state.consulta.campo = cCampo.value;
            state.consulta.valor = '';
            delete state.orden['consulta'];
            if (cValor) cValor.value = '';
            consulta_poblarSugerencias();
            consulta_render();
            guardarEstado();
        };
    }
    if (cValor) {
        cValor.oninput = debounce(() => {
            state.consulta.valor = cValor.value.trim();
            consulta_render();
            guardarEstado();
        }, 300);
    }
    if (cOrden) {
        cOrden.onchange = () => {
            state.consulta.orden = cOrden.value;
            delete state.orden['consulta'];
            consulta_render();
            guardarEstado();
        };
    }
    if (cBtn) {
        cBtn.onclick = consulta_seleccionarEnMapa;
    }

    /* --- Mapa del rollo --- */
    const rolloFiltroTelar = document.getElementById('rollo-filtro-telar');
    if (rolloFiltroTelar) {
        rolloFiltroTelar.onchange = () => {
            state.rollo.filtroTelar = rolloFiltroTelar.value;
            const visibles = new Set(rollo_lotesDisponibles().map(l => l.id));
            state.rollo.lotesSel = state.rollo.lotesSel.filter(id => visibles.has(id));
            renderRollo();
            guardarEstado();
        };
    }
    const rolloFiltroLote = document.getElementById('rollo-filtro-lote');
    if (rolloFiltroLote) {
        rolloFiltroLote.oninput = debounce(() => {
            state.rollo.filtroLote = rolloFiltroLote.value.trim();
            const visibles = new Set(rollo_lotesDisponibles().map(l => l.id));
            state.rollo.lotesSel = state.rollo.lotesSel.filter(id => visibles.has(id));
            renderRollo();
            guardarEstado();
        }, 300);
    }
    const rolloFiltroCadena = document.getElementById('rollo-filtro-cadena');
    if (rolloFiltroCadena) {
        rolloFiltroCadena.oninput = debounce(() => {
            state.rollo.filtroCadena = rolloFiltroCadena.value.trim();
            const visibles = new Set(rollo_lotesDisponibles().map(l => l.id));
            state.rollo.lotesSel = state.rollo.lotesSel.filter(id => visibles.has(id));
            renderRollo();
            guardarEstado();
        }, 300);
    }

    const rolloFranja = document.getElementById('rollo-franja');
    if (rolloFranja) {
        rolloFranja.value = String(state.rollo.franja);
        rolloFranja.onchange = () => {
            state.rollo.franja = +rolloFranja.value;
            rollo_renderHistograma();
        };
    }
    const rolloMetrica = document.getElementById('rollo-metrica');
    if (rolloMetrica) {
        rolloMetrica.value = state.rollo.metrica;
        rolloMetrica.onchange = () => {
            state.rollo.metrica = rolloMetrica.value;
            rollo_renderHistograma();
        };
    }
    const rolloAlcance = document.getElementById('rollo-alcance');
    if (rolloAlcance) {
        rolloAlcance.value = state.rollo.alcance;
        rolloAlcance.onchange = () => {
            state.rollo.alcance = rolloAlcance.value;
            rollo_renderHistograma();
        };
    }

    window.addEventListener('resize', debounce(() => {
        if (document.querySelector('.tabnav button.active')?.dataset.tab === 'rollo') {
            rollo_renderMapa();
        }
    }, 200));

    const dz = document.getElementById('dropzone');
    let dragCount = 0;
    window.addEventListener('dragenter', e => { e.preventDefault(); dragCount++; dz.classList.remove('hidden'); });
    window.addEventListener('dragleave', e => { e.preventDefault(); if (--dragCount <= 0) dz.classList.add('hidden'); });
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('drop', async e => {
        e.preventDefault(); dragCount = 0; dz.classList.add('hidden');
        if (!e.dataTransfer.files.length) return;
        await cargarArchivos(e.dataTransfer.files);
        toast('CSV importados por drop');
        setStatus('Datos cargados', 'ok');
    });
}

window.addEventListener('DOMContentLoaded', async () => {
    cargarEstado();
    wireUi();
    await autoLoad();
});
// ==========================================
// CARGA AUTOMÁTICA DE DATOS AL INICIAR EL DASHBOARD
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    console.log("🔄 Intentando cargar datos automáticamente desde la carpeta 'data/'...");

    const archivos = [
        'data/_detalle.csv', 
        'data/_defectos.csv', 
        'data/_areas.csv', 
        'data/_totales.csv'
    ];

    const promesas = archivos.map(ruta => 
        fetch(ruta)
            .then(response => {
                if (!response.ok) throw new Error(`No se encontró: ${ruta} (Status: ${response.status})`);
                return response.text();
            })
    );

    Promise.all(promesas)
        .then(([textoDetalle, textoDefectos, textoAreas, textoTotales]) => {
            console.log("✅ Archivos CSV cargados exitosamente. Procesando con PapaParse...");
            
            // Procesamos los textos exactamente como lo hace tu importador manual
            const detalle = Papa.parse(textoDetalle, { header: true, dynamicTyping: true, skipEmptyLines: true }).data;
            const defectos = Papa.parse(textoDefectos, { header: true, dynamicTyping: true, skipEmptyLines: true }).data;
            const areas = Papa.parse(textoAreas, { header: true, dynamicTyping: true, skipEmptyLines: true }).data;
            const totales = Papa.parse(textoTotales, { header: true, dynamicTyping: true, skipEmptyLines: true }).data;

            console.log(`📊 Datos listos: ${detalle.length} detalles, ${defectos.length} defectos, ${areas.length} áreas, ${totales.length} totales.`);

            // ⚠️ IMPORTANTE: Reemplaza 'renderizarDashboard' con el nombre real de la función 
            // en tu app.js que toma estos 4 arreglos y dibuja las tablas/gráficos.
            // Nombres comunes: renderizarDashboard, procesarDatos, actualizarVistas, cargarDatos, etc.
            
            if (typeof renderizarDashboard === 'function') {
                renderizarDashboard(detalle, defectos, areas, totales);
            } else if (typeof procesarDatos === 'function') {
                procesarDatos(detalle, defectos, areas, totales);
            } else if (typeof actualizarVistas === 'function') {
                actualizarVistas(detalle, defectos, areas, totales);
            } else {
                console.warn("⚠️ No se encontró la función de renderizado. Revisa el nombre de la función en tu app.js y actualiza este bloque.");
            }
        })
        .catch(error => {
            console.error("❌ No se pudieron cargar los archivos automáticamente:", error);
            console.log("💡 Consejo: Asegúrate de que la carpeta 'data/' esté en el mismo nivel que el index.html y contenga los 4 archivos CSV.");
        });
});