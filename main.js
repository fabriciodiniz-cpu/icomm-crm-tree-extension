'use strict';

const NULL_LABEL = '(Nao informado)';

let worksheet = null;
let currentRoot = null;
let svg = null;
let gRoot = null;
let zoomBehavior = null;

// ===================== entry point (estilo Venn) =====================

document.addEventListener('DOMContentLoaded', () => {
  wireDebugToggle();

  if (typeof tableau === 'undefined' || !tableau.extensions) {
    showError('Tableau Extensions API nao carregada. Abra esta extension via .trex dentro do Tableau Desktop ou Cloud.');
    DBG('tableau global ausente');
    return;
  }

  tableau.extensions.initializeAsync().then(() => {
    DBG('initializeAsync OK');
    const wc = tableau.extensions.worksheetContent;
    if (!wc || !wc.worksheet) {
      showError('Esta extension precisa rodar como Viz Extension (na area de marcas de uma planilha).');
      DBG('worksheetContent ausente — provavelmente carregado como Dashboard Extension');
      return;
    }
    worksheet = wc.worksheet;
    DBG('worksheet capturado', { name: worksheet.name });
    refresh();
    bindEvents();
    window.addEventListener('resize', () => { if (currentRoot) drawTree(currentRoot); });
  }).catch(err => {
    showError('Falha ao inicializar: ' + (err && err.message ? err.message : err));
    DBG('initializeAsync rejeitou', err && err.message);
  });
});

function bindEvents() {
  const T = (typeof tableau !== 'undefined' && tableau.TableauEventType) || {};
  DBG('Event types disponiveis', Object.keys(T));
  const events = [T.SummaryDataChanged, T.FilterChanged, T.MarkSelectionChanged].filter(Boolean);
  for (const ev of events) {
    try { worksheet.addEventListener(ev, refresh); } catch (e) { /* ignore */ }
  }
  DBG('Listeners registrados', events.length);
}

// ===================== leitura dos dados (padrao Venn) =====================

async function readVisualSpec() {
  if (typeof worksheet.getVisualSpecificationAsync !== 'function') return [];
  let spec;
  try { spec = await worksheet.getVisualSpecificationAsync(); }
  catch (e) { return []; }
  const buckets = [];
  const marks = spec && (spec.activeMarksSpecification ||
                         (spec.marksSpecifications && spec.marksSpecifications[0]));
  const collect = (encs) => {
    for (const enc of (encs || [])) {
      const id = enc.id || enc.encodingId || enc.encodingName || '';
      const fields = enc.fields || (enc.field ? [enc.field] : []);
      for (const f of fields) {
        const fieldName = f.name || f.fieldName || f.caption || '';
        if (fieldName) buckets.push({ id, fieldName });
      }
    }
  };
  if (marks && marks.encodings) collect(marks.encodings);
  if (spec && spec.encodings) collect(spec.encodings);
  return buckets;
}

function matchColIdx(cols, fieldName) {
  let i = cols.findIndex(c => c.fieldName === fieldName);
  if (i >= 0) return i;
  const stripped = fieldName.replace(/^[A-Z]+\(([^)]*)\)$/, '$1');
  i = cols.findIndex(c =>
    c.fieldName === stripped ||
    c.fieldName.replace(/^[A-Z]+\(([^)]*)\)$/, '$1') === stripped
  );
  return i;
}

function resolveEncodings(specEncs, cols) {
  const map = { regiao: -1, estado: -1, cidade: -1, contagem: -1 };
  for (const e of specEncs) {
    const idx = matchColIdx(cols, e.fieldName);
    if (idx < 0) continue;
    if (e.id.indexOf('regiao')   >= 0 && map.regiao   < 0) map.regiao   = idx;
    else if (e.id.indexOf('estado')   >= 0 && map.estado   < 0) map.estado   = idx;
    else if (e.id.indexOf('cidade')   >= 0 && map.cidade   < 0) map.cidade   = idx;
    else if (e.id.indexOf('contagem') >= 0 && map.contagem < 0) map.contagem = idx;
  }
  return map;
}

function unwrapCell(cell) {
  if (cell == null) return null;
  if (typeof cell === 'object') {
    if (cell.value !== undefined) return cell.value;
    if (cell.nativeValue !== undefined) return cell.nativeValue;
    if (cell.formattedValue !== undefined) return cell.formattedValue;
    return null;
  }
  return cell;
}

function normalize(cell) {
  const raw = unwrapCell(cell);
  if (raw === null || raw === undefined) return NULL_LABEL;
  const str = String(raw).trim();
  if (str === '' || str.toLowerCase() === 'null') return NULL_LABEL;
  return toTitleCase(str);
}

function toTitleCase(str) {
  return str.toLowerCase().replace(/(?:^|\s|[-/])(\S)/g, c => c.toUpperCase());
}

function pickNumber(cell) {
  if (cell == null) return 0;
  const v = unwrapCell(cell);
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = parseFloat(v.replace(',', '.'));
    if (!isNaN(n)) return n;
  }
  return 0;
}

// ===================== refresh (main loop) =====================

async function refresh() {
  try {
    showState('loading');
    DBG('--- refresh ---');

    const summary = await worksheet.getSummaryDataAsync({ maxRows: 0, ignoreSelection: true });
    DBG('summary', { cols: summary.columns.length, rows: summary.data.length });

    const specEncs = await readVisualSpec();
    DBG('spec encodings', specEncs.map(e => `${e.id} -> ${e.fieldName}`));

    const enc = resolveEncodings(specEncs, summary.columns);
    DBG('mapeamento', enc);

    if (enc.regiao < 0 || enc.estado < 0 || enc.contagem < 0) {
      showState('empty');
      DBG('faltam encodings obrigatorios (regiao/estado/contagem)');
      return;
    }

    const rows = summary.data.map(row => ({
      regiao:   normalize(row[enc.regiao]),
      estado:   normalize(row[enc.estado]),
      cidade:   enc.cidade >= 0 ? normalize(row[enc.cidade]) : NULL_LABEL,
      contagem: pickNumber(row[enc.contagem]),
    }));

    const hierarchyData = buildHierarchy(rows);
    currentRoot = d3.hierarchy(hierarchyData);
    // Collapse everything at depth >= 1 so only Regioes appear ao abrir.
    // Click numa Regiao mostra Estados; click num Estado mostra Cidades.
    currentRoot.descendants().forEach(d => {
      if (d.depth >= 1 && d.children) {
        d._children = d.children;
        d.children = null;
      }
    });

    showState('chart');
    initSvg();
    drawTree(currentRoot);

    const totalClients = rows.reduce((acc, r) => acc + r.contagem, 0);
    document.getElementById('chart-title').textContent =
      `Total: ${formatNumber(totalClients)} clientes ativos`;

    DBG('renderizado', { regioes: hierarchyData.children.length, total: totalClients });

  } catch (err) {
    showError('Erro ao carregar dados: ' + (err && err.message ? err.message : err));
    DBG('refresh erro', err && err.message);
  }
}

// ===================== hierarquia + D3 tree =====================

function buildHierarchy(rows) {
  const regiaoMap = new Map();
  rows.forEach(({ regiao, estado, cidade, contagem }) => {
    if (!regiaoMap.has(regiao)) regiaoMap.set(regiao, new Map());
    const estadoMap = regiaoMap.get(regiao);
    if (!estadoMap.has(estado)) estadoMap.set(estado, new Map());
    const cidadeMap = estadoMap.get(estado);
    cidadeMap.set(cidade, (cidadeMap.get(cidade) || 0) + contagem);
  });

  const children = [];
  regiaoMap.forEach((estadoMap, regiaoName) => {
    let regiaoTotal = 0;
    const estadoChildren = [];
    estadoMap.forEach((cidadeMap, estadoName) => {
      let estadoTotal = 0;
      const cidadeChildren = [];
      cidadeMap.forEach((count, cidadeName) => {
        estadoTotal += count;
        cidadeChildren.push({ name: cidadeName, level: 3, value: count });
      });
      regiaoTotal += estadoTotal;
      estadoChildren.push({
        name: estadoName, level: 2, value: estadoTotal,
        children: cidadeChildren.sort((a, b) => b.value - a.value),
      });
    });
    children.push({
      name: regiaoName, level: 1, value: regiaoTotal,
      children: estadoChildren.sort((a, b) => b.value - a.value),
    });
  });

  return {
    name: 'root', level: 0,
    value: rows.reduce((s, r) => s + r.contagem, 0),
    children: children.sort((a, b) => b.value - a.value),
  };
}

function initSvg() {
  if (svg) return;
  svg = d3.select('#tree-svg');
  gRoot = d3.select('#tree-root');

  zoomBehavior = d3.zoom()
    .scaleExtent([0.1, 4])
    .on('zoom', event => gRoot.attr('transform', event.transform));
  svg.call(zoomBehavior);

  document.getElementById('btn-expand-all').addEventListener('click', () => {
    currentRoot.descendants().forEach(d => {
      if (d._children) { d.children = d._children; d._children = null; }
    });
    drawTree(currentRoot);
  });

  document.getElementById('btn-collapse-all').addEventListener('click', () => {
    currentRoot.descendants().forEach(d => {
      if (d.depth > 0 && d.children) {
        d._children = d.children;
        d.children = null;
      }
    });
    drawTree(currentRoot);
  });
}

function drawTree(root) {
  const svgEl = document.getElementById('tree-svg');
  const W = svgEl.clientWidth  || 800;
  const H = svgEl.clientHeight || 600;

  const treeLayout = d3.tree()
    .size([H - 40, W - 220])
    .separation((a, b) => (a.parent === b.parent ? 1 : 1.2));
  treeLayout(root);

  const linkGen = d3.linkHorizontal().x(d => d.y).y(d => d.x);

  const links = gRoot.selectAll('.tree-link')
    .data(root.links(), d => `${d.source.data.name}-${d.target.data.name}`);
  links.enter().append('path').attr('class', 'tree-link').attr('d', linkGen);
  links.transition().duration(300).attr('d', linkGen);
  links.exit().remove();

  const tooltip = d3.select('#tooltip');
  const visibleNodes = root.descendants().filter(d => d.depth > 0);

  const nodes = gRoot.selectAll('.tree-node')
    .data(visibleNodes, d => d.data.name + d.depth);

  const nodeEnter = nodes.enter().append('g')
    .attr('class', d => `tree-node node-level-${d.depth}${d._children ? ' node-collapsed' : ''}`)
    .attr('transform', d => `translate(${d.y},${d.x})`)
    .on('click', function(event, d) {
      if (d.children) { d._children = d.children; d.children = null; }
      else if (d._children) { d.children = d._children; d._children = null; }
      drawTree(root);
    })
    .on('mouseover', function(event, d) {
      const total = root.data.value || 1;
      const pct = ((d.data.value / total) * 100).toFixed(1);
      const levelLabel = ['', 'Regiao', 'Estado', 'Cidade'][d.depth] || '';
      tooltip.style('display', 'block').html(
        `<div class="tt-name">${d.data.name}</div>` +
        `<div class="tt-count">${formatNumber(d.data.value)} clientes ativos</div>` +
        `<div class="tt-share">${pct}% do total | ${levelLabel}</div>`
      );
    })
    .on('mousemove', function(event) {
      tooltip.style('left', (event.clientX + 14) + 'px')
             .style('top',  (event.clientY - 28) + 'px');
    })
    .on('mouseout', function() { tooltip.style('display', 'none'); });

  nodeEnter.append('circle').attr('r', d => [0, 10, 7, 5][d.depth] || 5);
  nodeEnter.append('text')
    .attr('class', 'node-label-name')
    .attr('x', d => (d.children || d._children) ? -14 : 14)
    .attr('text-anchor', d => (d.children || d._children) ? 'end' : 'start')
    .text(d => `${d.data.name} (${formatNumber(d.data.value)})`);

  nodes
    .attr('class', d => `tree-node node-level-${d.depth}${d._children ? ' node-collapsed' : ''}`)
    .transition().duration(300)
    .attr('transform', d => `translate(${d.y},${d.x})`);
  nodes.select('text')
    .attr('x', d => (d.children || d._children) ? -14 : 14)
    .attr('text-anchor', d => (d.children || d._children) ? 'end' : 'start')
    .text(d => `${d.data.name} (${formatNumber(d.data.value)})`);
  nodes.exit().remove();

  if (root._initialDraw !== true) {
    root._initialDraw = true;
    svg.transition().duration(400)
      .call(zoomBehavior.transform, d3.zoomIdentity.translate(20, 20));
  }
}

function formatNumber(n) {
  return Math.round(n).toLocaleString('pt-BR');
}

// ===================== UI states + debug =====================

function showState(state) {
  document.getElementById('state-empty').style.display    = state === 'empty'   ? 'flex' : 'none';
  document.getElementById('state-loading').style.display  = state === 'loading' ? 'flex' : 'none';
  document.getElementById('state-error').style.display    = state === 'error'   ? 'flex' : 'none';
  document.getElementById('chart-container').style.display = state === 'chart'  ? 'flex' : 'none';
}

function showError(msg) {
  document.getElementById('error-message').textContent = msg;
  showState('error');
}

function wireDebugToggle() {
  const btn = document.getElementById('debug-toggle');
  const panel = document.getElementById('debug');
  if (btn && panel) btn.addEventListener('click', () => panel.classList.toggle('hidden'));
}

function DBG(label, payload) {
  const panel = document.getElementById('debug');
  if (!panel) return;
  const ts = new Date().toISOString().substr(11, 12);
  let line = `[${ts}] ${label}`;
  if (payload !== undefined) {
    try { line += ': ' + JSON.stringify(payload); } catch { line += ': ' + String(payload); }
  }
  panel.value += line + '\n';
  panel.scrollTop = panel.scrollHeight;
  console.log('[icomm-crm-tree]', label, payload);
}
