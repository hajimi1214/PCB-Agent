import assert from 'node:assert/strict';
import test from 'node:test';
import { createInventoryFilter } from './inventory-filter.js';

class Element {
  constructor(className, textContent) {
    this.className = className;
    this.textContent = textContent;
    this.hidden = false;
    this.listeners = new Map();
  }

  addEventListener(type, callback) { this.listeners.set(type, callback); }
  dispatch(type) { this.listeners.get(type)?.(); }
}

test('filters top-level component and connection rows by visible text and restores them when cleared', () => {
  const component = new Element('component-row', 'U3 · MCU · Pad 1 / Net SDA');
  const unassociated = new Element('object-list', '未关联或归属未知物理 Pad：Pad 9');
  const placeholder = new Element('empty', '读取后显示数据');
  const container = { children: [component, unassociated, placeholder] };
  const input = {
    value: '',
    addEventListener(type, callback) { this.callback = callback; },
    dispatch(type) { this.callback?.(); },
  };
  const status = { textContent: '' };
  const filter = createInventoryFilter({ input, container, status });

  assert.equal(status.textContent, '显示 2 / 2 项');
  input.value = 'sda';
  input.callback();
  assert.equal(component.hidden, false);
  assert.equal(unassociated.hidden, true);
  assert.equal(status.textContent, '显示 1 / 2 项');

  input.value = 'not found';
  input.dispatch('input');
  assert.equal(component.hidden, true);
  assert.equal(unassociated.hidden, true);
  assert.equal(status.textContent, '没有匹配的器件或连接对象。');
  assert.equal(placeholder.hidden, false);

  input.value = '';
  filter.refresh();
  assert.equal(component.hidden, false);
  assert.equal(unassociated.hidden, false);
  assert.equal(status.textContent, '显示 2 / 2 项');
});
