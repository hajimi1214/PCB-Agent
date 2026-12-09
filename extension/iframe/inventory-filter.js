function isInventoryItem(element) {
  const classes = String(element.className || '').split(/\s+/);
  return classes.includes('component-row') || classes.includes('object-list');
}

export function createInventoryFilter({ input, container, status }) {
  function refresh() {
    const items = [...container.children].filter(isInventoryItem);
    const query = input.value.trim().toLowerCase();
    let visible = 0;

    for (const item of items) {
      item.hidden = query !== '' && !item.textContent.toLowerCase().includes(query);
      if (!item.hidden) visible += 1;
    }

    status.textContent = !items.length
      ? '当前清单没有可筛选对象。'
      : query && visible === 0
        ? '没有匹配的器件或连接对象。'
        : `显示 ${visible} / ${items.length} 项`;
  }

  input.addEventListener('input', refresh);
  refresh();
  return { refresh };
}
