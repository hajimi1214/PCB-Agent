const SVG_NS = 'http://www.w3.org/2000/svg';
const WIDTH = 640;
const HEIGHT = 360;
const MARGIN = 42;

function observedNumber(fact) {
  return fact?.status === 'observed' && Number.isFinite(fact.value);
}

function observedText(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' ? fact.value : null;
}

function targetKey(snapshot) {
  const project = snapshot?.project;
  const document = snapshot?.currentDocument;
  if (project?.status !== 'observed' || document?.status !== 'observed') return null;
  return `${project.value.uuid}/${document.value.uuid}/${document.value.documentType}`;
}

/** Keep this preview to finite, observed component centres and rotations. */
export function collectPcbPositions(snapshot) {
  if (snapshot?.status !== 'observed' || snapshot.currentDocument?.status !== 'observed') {
    return { kind: 'unavailable', components: [] };
  }
  if (snapshot.currentDocument.value.documentType !== 3) {
    return { kind: 'not-pcb', components: [] };
  }

  const rows = Array.isArray(snapshot.details?.components) ? snapshot.details.components : [];
  const components = [];
  const componentIndicesById = new Map();
  for (const [sourceIndex, component] of rows.entries()) {
    const primitiveId = observedText(component?.primitiveId);
    if (primitiveId) {
      const matches = componentIndicesById.get(primitiveId) || [];
      matches.push({ sourceIndex, preview: null });
      componentIndicesById.set(primitiveId, matches);
    }
    if (!observedNumber(component?.x) || !observedNumber(component?.y) || !observedNumber(component?.rotation)) continue;
    const item = {
      sourceIndex,
      row: component,
      designator: observedText(component.designator),
      x: component.x.value,
      y: component.y.value,
      rotation: component.rotation.value,
    };
    components.push(item);
    const componentMatches = primitiveId ? componentIndicesById.get(primitiveId) : null;
    if (componentMatches?.length === 1) componentMatches[0].preview = item;
  }

  if (components.length === 0) return { kind: 'empty', total: rows.length, components, pads: [], padCount: 0 };

  const padRows = Array.isArray(snapshot.details?.pads) ? snapshot.details.pads : [];
  const padIdCounts = new Map();
  for (const pad of padRows) {
    const padId = observedText(pad?.primitiveId);
    if (padId) padIdCounts.set(padId, (padIdCounts.get(padId) || 0) + 1);
  }
  const pads = [];
  for (const row of padRows) {
    const componentId = observedText(row?.componentPrimitiveId);
    const ownerMatches = componentId ? componentIndicesById.get(componentId) : null;
    const padId = observedText(row?.primitiveId);
    if (!ownerMatches || ownerMatches.length !== 1 || !ownerMatches[0].preview || !padId || padIdCounts.get(padId) !== 1 ||
      !observedNumber(row?.x) || !observedNumber(row?.y)) continue;
    if (row.parentComponentPrimitiveId?.status === 'observed' &&
      row.parentComponentPrimitiveId.value !== null && row.parentComponentPrimitiveId.value !== '' &&
      row.parentComponentPrimitiveId.value !== componentId) continue;
    pads.push({
      row,
      component: ownerMatches[0].preview,
      x: row.x.value,
      y: row.y.value,
    });
  }

  const points = [...components, ...pads];
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    return { kind: 'empty', total: rows.length, components: [], reason: 'coordinate_range_not_renderable' };
  }

  const scale = Math.min((WIDTH - 2 * MARGIN) / (spanX || 1), (HEIGHT - 2 * MARGIN) / (spanY || 1));
  const centreX = minX + spanX / 2;
  const centreY = minY + spanY / 2;
  return {
    kind: 'positions',
    total: rows.length,
    skipped: rows.length - components.length,
    components: components.map(component => ({
      ...component,
      screenX: WIDTH / 2 + (component.x - centreX) * scale,
      screenY: HEIGHT / 2 - (component.y - centreY) * scale,
    })),
    pads: pads.map(pad => ({
      ...pad,
      screenX: WIDTH / 2 + (pad.x - centreX) * scale,
      screenY: HEIGHT / 2 - (pad.y - centreY) * scale,
    })),
    padCount: padRows.length,
  };
}

function factText(fact, suffix = '') {
  if (fact?.status === 'observed' && (typeof fact.value === 'string' || typeof fact.value === 'number' || typeof fact.value === 'boolean')) {
    return `${fact.value}${suffix}`;
  }
  return `未知${fact?.reason ? `（${fact.reason}）` : ''}`;
}

function svgElement(documentRef, name, attributes = {}) {
  const element = documentRef.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

export function createPcbPreview({ svg, status, details, search, documentRef = globalThis.document }) {
  const searchInput = search || documentRef?.getElementById?.('pcb-preview-search');
  let model = { kind: 'empty', total: 0, components: [], pads: [], padCount: 0 };
  let activeTarget = null;
  let selectedIndex = -1;
  let markers = [];
  let padMarkers = [];
  let selectedPadIndex = -1;
  let baseStatus = '尚未读取 PCB。';
  let filterValue = '';

  function filterMatches(component) {
    return !filterValue || (component.designator || '').toLowerCase().includes(filterValue);
  }

  function renderDetails() {
    details.replaceChildren();
    const selected = model.components[selectedIndex];
    if (model.kind !== 'positions' || !selected) {
      const empty = documentRef.createElement('p');
      empty.className = 'empty';
      empty.textContent = model.kind === 'positions' && filterValue
        ? '没有匹配的已观测器件位号；预览仍显示全部器件。'
        : '没有可选择的已观测器件位置与朝向。';
      details.append(empty);
      return;
    }

    const heading = documentRef.createElement('strong');
    heading.textContent = selected.designator || `器件 ${selected.sourceIndex + 1}（位号未知）`;
    details.append(heading);
    const facts = documentRef.createElement('p');
    facts.className = 'preview-facts';
    facts.textContent = `X ${factText(selected.row.x)} · Y ${factText(selected.row.y)} · 旋转 ${factText(selected.row.rotation, '°')} · 镜像 ${factText(selected.row.mirror)} · 层 ${factText(selected.row.layer)}`;
    details.append(facts);
    const selectedPad = model.pads?.[selectedPadIndex];
    if (selectedPad?.component.sourceIndex === selected.sourceIndex) {
      const padFacts = documentRef.createElement('p');
      padFacts.className = 'preview-facts';
      padFacts.textContent = `物理 Pad ${factText(selectedPad.row.number)} · ID ${factText(selectedPad.row.primitiveId)} · API 原始位置 X ${factText(selectedPad.row.x)} / Y ${factText(selectedPad.row.y)} mil。图中圆点只是位置字段示意；Pad 锚点及其与器件坐标的框架关系未验证，不表示封装轮廓、Pin→Pad 电气映射或实际 EDA 选中状态。`;
      details.append(padFacts);
    }
  }

  function select(index) {
    if (!Number.isInteger(index) || !model.components[index]) return;
    selectedIndex = index;
    selectedPadIndex = -1;
    updateMarkerState();
    renderDetails();
  }

  function selectPad(index) {
    const pad = model.pads?.[index];
    if (!pad) return;
    selectedIndex = model.components.findIndex(component => component.sourceIndex === pad.component.sourceIndex);
    if (selectedIndex < 0) return;
    selectedPadIndex = index;
    updateMarkerState();
    renderDetails();
  }

  function selectComponentByPrimitiveId(primitiveId) {
    const matches = model.components.flatMap((component, index) =>
      component.row?.primitiveId?.status === 'observed' && component.row.primitiveId.value === primitiveId
        ? [index] : []);
    if (matches.length !== 1) return false;
    selectedIndex = matches[0];
    selectedPadIndex = -1;
    filterValue = '';
    if (searchInput) searchInput.value = '';
    updateMarkerState();
    renderDetails();
    markers[selectedIndex]?.focus?.();
    return true;
  }

  function updateMarkerState() {
    const matchingCount = model.components.filter(filterMatches).length;
    markers.forEach((marker, markerIndex) => {
      const matches = filterMatches(model.components[markerIndex]);
      const classes = ['preview-marker'];
      if (filterValue && matches) classes.push('match');
      if (filterValue && !matches) classes.push('dimmed');
      if (markerIndex === selectedIndex) classes.push('selected');
      marker.setAttribute('aria-pressed', String(markerIndex === selectedIndex));
      marker.setAttribute('class', classes.join(' '));
    });
    padMarkers.forEach((marker, markerIndex) => {
      const pad = model.pads[markerIndex];
      const classes = ['preview-pad-marker'];
      if (filterValue && filterMatches(pad.component)) classes.push('match');
      if (filterValue && !filterMatches(pad.component)) classes.push('dimmed');
      if (markerIndex === selectedPadIndex) classes.push('selected');
      marker.setAttribute('class', classes.join(' '));
      marker.setAttribute('aria-pressed', String(markerIndex === selectedPadIndex));
    });
    if (model.kind !== 'positions') {
      status.textContent = baseStatus;
      return;
    }
    status.textContent = filterValue
      ? matchingCount
        ? `${baseStatus} 位号筛选匹配 ${matchingCount} 个器件。`
        : `${baseStatus} 未找到匹配位号；仍显示全部器件。`
      : baseStatus;
  }

  function updateSearch() {
    filterValue = typeof searchInput?.value === 'string' ? searchInput.value.trim().toLowerCase() : '';
    const matches = model.components.map(filterMatches);
    if (filterValue && !matches[selectedIndex]) {
      selectedIndex = matches.findIndex(Boolean);
      if (selectedPadIndex >= 0 && model.pads[selectedPadIndex]?.component.sourceIndex !==
        model.components[selectedIndex]?.sourceIndex) {
        selectedPadIndex = -1;
      }
    }
    else if (!filterValue && selectedIndex < 0 && model.components.length) selectedIndex = 0;
    updateMarkerState();
    renderDetails();
  }

  function markerIndexFrom(target) {
    while (target && target !== svg) {
      const value = target.getAttribute?.('data-preview-index');
      if (value !== null && value !== undefined) return Number(value);
      target = target.parentNode;
    }
    return -1;
  }

  function padMarkerIndexFrom(target) {
    while (target && target !== svg) {
      const value = target.getAttribute?.('data-preview-pad-index');
      if (value !== null && value !== undefined) return Number(value);
      target = target.parentNode;
    }
    return -1;
  }

  svg.addEventListener('click', event => {
    const padIndex = padMarkerIndexFrom(event.target);
    if (padIndex >= 0) selectPad(padIndex);
    else select(markerIndexFrom(event.target));
  });
  svg.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const padIndex = padMarkerIndexFrom(event.target);
    if (padIndex >= 0) {
      event.preventDefault();
      selectPad(padIndex);
      return;
    }
    const index = markerIndexFrom(event.target);
    if (index < 0) return;
    event.preventDefault();
    select(index);
  });

  function draw() {
    svg.replaceChildren();
    markers = [];
    padMarkers = [];
    if (model.kind !== 'positions') {
      status.textContent = baseStatus;
      renderDetails();
      return;
    }

    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);
    svg.setAttribute('aria-label', '可观测器件中心和旋转方向；另示有唯一器件归属的物理 Pad 原始 X/Y 位置字段，坐标框架与锚点未验证');
    for (const [index, component] of model.components.entries()) {
      const radians = component.rotation * Math.PI / 180;
      const dx = Math.cos(radians);
      const dy = -Math.sin(radians);
      const tipX = component.screenX + dx * 17;
      const tipY = component.screenY + dy * 17;
      const baseX = tipX - dx * 5;
      const baseY = tipY - dy * 5;
      const sideX = -dy * 3;
      const sideY = dx * 3;
      const label = component.designator || `器件 ${component.sourceIndex + 1}`;
      const accessibleName = `${label}，X ${component.x}，Y ${component.y}，旋转 ${component.rotation} 度`;
      const marker = svgElement(documentRef, 'g', {
        class: 'preview-marker',
        role: 'button',
        tabindex: '0',
        'aria-label': accessibleName,
        'aria-pressed': 'false',
        'data-preview-index': index,
      });
      const title = svgElement(documentRef, 'title');
      title.textContent = accessibleName;
      marker.append(title,
        svgElement(documentRef, 'line', { x1: component.screenX, y1: component.screenY, x2: tipX, y2: tipY, class: 'preview-direction' }),
        svgElement(documentRef, 'polygon', {
          points: `${tipX},${tipY} ${baseX + sideX},${baseY + sideY} ${baseX - sideX},${baseY - sideY}`,
          class: 'preview-arrow',
        }),
        svgElement(documentRef, 'circle', { cx: component.screenX, cy: component.screenY, r: 6, class: 'preview-centre' }),
        svgElement(documentRef, 'text', { x: component.screenX + 10, y: component.screenY - 9, class: 'preview-label' }));
      marker.lastChild.textContent = label;
      svg.append(marker);
      markers.push(marker);
    }
    for (const [index, pad] of (model.pads || []).entries()) {
      const componentName = pad.component.designator || `器件 ${pad.component.sourceIndex + 1}`;
      const padNumber = observedText(pad.row.number) || '编号未知';
      const padId = observedText(pad.row.primitiveId);
      const accessibleName = `${componentName} 物理 Pad ${padNumber}，ID ${padId}，API 原始 X ${pad.x}、Y ${pad.y} mil；坐标框架和锚点未验证，不表示电气映射`;
      const marker = svgElement(documentRef, 'g', {
        class: 'preview-pad-marker',
        role: 'button',
        tabindex: '0',
        'aria-label': accessibleName,
        'aria-pressed': 'false',
        'data-preview-pad-index': index,
      });
      const title = svgElement(documentRef, 'title');
      title.textContent = accessibleName;
      marker.append(title, svgElement(documentRef, 'circle', {
        cx: pad.screenX, cy: pad.screenY, r: 3.5,
        fill: '#e76f51', stroke: '#7c2d12', 'stroke-width': 1.5,
      }));
      svg.append(marker);
      padMarkers.push(marker);
    }
    selectedIndex = model.components.length ? 0 : -1;
    selectedPadIndex = -1;
    updateSearch();
  }

  function clear(message = '尚未读取 PCB。') {
    model = { kind: 'empty', total: 0, components: [], pads: [], padCount: 0 };
    activeTarget = null;
    selectedIndex = -1;
    markers = [];
    padMarkers = [];
    selectedPadIndex = -1;
    filterValue = '';
    baseStatus = message;
    if (searchInput) searchInput.value = '';
    svg.replaceChildren();
    updateMarkerState();
    renderDetails();
  }

  function render(nextSnapshot) {
    const nextTarget = targetKey(nextSnapshot);
    if (nextTarget !== activeTarget) {
      selectedIndex = -1;
      filterValue = '';
      if (searchInput) searchInput.value = '';
    }
    activeTarget = nextTarget;
    model = collectPcbPositions(nextSnapshot);
    if (model.kind !== 'positions') {
      filterValue = '';
      if (searchInput) searchInput.value = '';
    }

    if (model.kind === 'unavailable') {
      baseStatus = '当前文档身份不可用；无 PCB 预览。';
    } else if (model.kind === 'not-pcb') {
      baseStatus = '当前焦点不是 PCB；无当前 PCB 预览。';
    } else if (model.kind === 'empty') {
      baseStatus = model.reason === 'coordinate_range_not_renderable'
        ? '坐标范围超出可显示数值范围；无预览。'
        : model.total === 0
          ? '当前 PCB 没有可供预览的器件位置。'
          : `当前 PCB 没有可观测的有限器件中心和旋转角度；未绘制 ${model.total} 个器件。`;
    } else {
      const skipped = model.skipped ? `；另有 ${model.skipped} 个器件因坐标或角度未知/无效而跳过` : '';
      const pads = model.pads?.length || 0;
      const skippedPads = (model.padCount || 0) - pads;
      const padNote = pads
        ? `；另示 ${pads} 个有唯一器件归属及 ID 的 Pad 原始位置字段（坐标框架与锚点未验证）`
        : '';
      const skippedPadNote = skippedPads > 0
        ? `；${skippedPads} 个 Pad 因归属、ID 或坐标未知/歧义未标记`
        : '';
      baseStatus = `仅显示 ${model.components.length} 个已观测的器件中心与旋转方向${skipped}${padNote}${skippedPadNote}。`;
    }
    draw();
  }

  searchInput?.addEventListener('input', updateSearch);

  function selectPadByPrimitiveId(primitiveId) {
    const matches = (model.pads || []).flatMap((pad, index) =>
      pad.row.primitiveId?.status === 'observed' && pad.row.primitiveId.value === primitiveId ? [index] : []);
    if (matches.length !== 1) return false;
    filterValue = '';
    if (searchInput) searchInput.value = '';
    selectPad(matches[0]);
    padMarkers[matches[0]]?.focus?.();
    return true;
  }

  return { render, clear, selectComponentByPrimitiveId, selectPadByPrimitiveId };
}
