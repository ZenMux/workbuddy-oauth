import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';

const app = new App({ name: 'ZenMux Model Settings', version: '1.0.0' });
const search = document.querySelector('#search');
const list = document.querySelector('#models');
const form = document.querySelector('#selection');
const all = document.querySelector('#all');
const selected = document.querySelector('#selected');
const total = document.querySelector('#total');
const count = document.querySelector('#count');
const empty = document.querySelector('#empty');
const mode = document.querySelector('#mode');
const message = document.querySelector('#message');
const defaults = document.querySelector('#defaults');
const save = document.querySelector('#save');

const translations = {
  zh: {
    title: 'ZenMux 模型设置',
    search: '搜索模型名称或 ID',
    filter: '筛选模型',
    group: 'Responses 模型',
    all: '全部',
    selected: '已选',
    loading: '正在加载模型目录…',
    empty: '还没有选择模型。切换到「全部」添加模型。',
    noResults: '没有匹配的模型。请更换关键词或筛选条件。',
    automatic: n => `自动选择最新 ${n} 个`,
    custom: '自定义选择',
    clear: '保存后将移除所有 ZenMux 授权模型',
    limit: n => `最多选择 ${n} 个，请先取消勾选再添加`,
    restore: n => `恢复默认（最新 ${n} 个）`,
    save: '保存到 WorkBuddy',
    saving: '正在保存…',
    saved: n => `已保存 ${n} 个模型。请重新打开 WorkBuddy 的模型选择器。`,
    disconnected: '请先连接 ZenMux。',
    failed: '保存未完成。请重新打开模型卡片后重试。',
    denied: '保存未完成。请检查 WorkBuddy 的工具权限后重试。',
    unavailable: '无法加载模型卡片。请从 ZenMux 插件打开浏览器版模型设置。',
  },
  en: {
    title: 'ZenMux Model Settings',
    search: 'Search by model name or ID',
    filter: 'Filter models',
    group: 'Responses models',
    all: 'All',
    selected: 'Selected',
    loading: 'Loading models…',
    empty: 'Select All to browse and add models.',
    noResults: 'No matching models. Try a different name or filter.',
    automatic: n => `Automatically select the latest ${n}`,
    custom: 'Custom selection',
    clear: 'Saving will remove all ZenMux OAuth models.',
    limit: n => `Limit of ${n} reached. Uncheck a model to add another.`,
    restore: n => `Restore defaults (latest ${n})`,
    save: 'Save to WorkBuddy',
    saving: 'Saving…',
    saved: n => `Saved ${n} ${n === 1 ? 'model' : 'models'}. Reopen the WorkBuddy model picker.`,
    disconnected: 'Connect ZenMux first.',
    failed: 'Could not save. Reopen the model card and try again.',
    denied: 'Could not save. Check tool permissions in WorkBuddy and try again.',
    unavailable: 'Open model settings in your browser from the ZenMux plugin.',
  },
};

let hostLocale = navigator.language;
let labels;
let panel;
let rows = [];
let onlySelected = false;
let automatic = false;
let busy = false;

function localize() {
  const language = /^zh/i.test(panel?.locale || hostLocale) ? 'zh' : 'en';
  labels = translations[language];
  document.documentElement.lang = language;
  document.title = labels.title;
  document.querySelector('h1').textContent = labels.title;
  search.placeholder = labels.search;
  search.setAttribute('aria-label', labels.search);
  document.querySelector('nav').setAttribute('aria-label', labels.filter);
  list.setAttribute('aria-label', labels.group);
  all.firstChild.textContent = labels.all + ' ';
  selected.firstChild.textContent = labels.selected + ' ';
  defaults.textContent = panel ? labels.restore(panel.defaults.length) : '';
  save.textContent = labels.save;
  if (!panel) message.textContent = labels.loading;
}

function report(text, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

function chosenIds() {
  return rows.filter(row => row.input.checked).map(row => row.id);
}

function update() {
  if (!panel) return;
  const query = search.value.trim().toLowerCase();
  const ids = chosenIds();
  const full = ids.length >= panel.max;
  let visible = 0;
  for (const row of rows) {
    row.input.disabled = busy || (full && !row.input.checked);
    row.label.hidden = (onlySelected && !row.input.checked) || !row.searchText.includes(query);
    if (!row.label.hidden) visible++;
  }
  all.setAttribute('aria-pressed', String(!onlySelected));
  selected.setAttribute('aria-pressed', String(onlySelected));
  count.textContent = `${ids.length} / ${panel.max}`;
  empty.hidden = visible > 0;
  empty.textContent = onlySelected && !ids.length ? labels.empty : labels.noResults;
  mode.textContent = automatic ? labels.automatic(panel.defaults.length) : labels.custom;
  if (!ids.length) mode.textContent = labels.clear;
  if (full) mode.textContent = labels.limit(panel.max);
  defaults.disabled = busy || automatic || !panel.ticket;
  const changed = ids.length !== panel.selected.length || ids.some(id => !panel.selected.includes(id));
  save.disabled = busy || !panel.ticket || ids.length > panel.max || (!changed && automatic === panel.auto);
  save.textContent = busy ? labels.saving : labels.save;
}

function addModel({ id, name, published }) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = panel.selected.includes(id);
  const text = document.createElement('span');
  const title = document.createElement('strong');
  title.textContent = name;
  const slug = document.createElement('small');
  slug.textContent = id;
  text.append(title, slug);
  const timestamp = document.createElement('time');
  timestamp.textContent = published;
  label.append(input, text, timestamp);
  list.append(label);
  rows.push({ label, input, id, searchText: `${name} ${id}`.toLowerCase() });
}

function filter(showSelected) {
  onlySelected = showSelected;
  list.scrollTop = 0;
  update();
}

app.ontoolresult = result => {
  const data = result.structuredContent;
  if (!data?.models) {
    if (!panel) report(labels.disconnected, true);
    return;
  }
  panel = { ...data };
  busy = false;
  automatic = panel.auto;
  search.value = '';
  search.disabled = all.disabled = selected.disabled = false;
  total.textContent = panel.models.length;
  localize();
  report('');
  rows = [];
  list.replaceChildren();
  for (const model of panel.models) addModel(model);
  filter(false);
};

all.onclick = () => filter(false);
selected.onclick = () => filter(true);
search.oninput = () => filter(onlySelected);
defaults.onclick = () => {
  automatic = true;
  for (const row of rows) row.input.checked = panel.defaults.includes(row.id);
  search.value = '';
  report('');
  filter(true);
};
form.onchange = () => {
  automatic = false;
  report('');
  update();
};

form.onsubmit = async event => {
  event.preventDefault();
  if (save.disabled || !panel?.ticket) return;
  const current = panel;
  const ids = chosenIds();
  busy = true;
  report('');
  update();
  try {
    const result = await app.callServerTool({
      name: 'zenmux_save_models',
      arguments: { ticket: current.ticket, ids, useDefaults: automatic },
    });
    if (current !== panel) return;
    const data = result.structuredContent;
    if (result.isError || !data?.saved) {
      report(labels.failed, true);
      return;
    }
    automatic = data.auto ?? automatic;
    panel.ticket = data.ticket;
    panel.selected = data.selected;
    panel.auto = automatic;
    for (const row of rows) row.input.checked = panel.selected.includes(row.id);
    report(labels.saved(panel.selected.length));
  } catch {
    if (current === panel) report(labels.denied, true);
  } finally {
    if (panel === current) {
      busy = false;
      update();
    }
  }
};

function applyContext(context) {
  if (context?.theme) document.documentElement.style.colorScheme = context.theme;
  if (context?.locale && context.locale !== hostLocale) {
    hostLocale = context.locale;
    localize();
    update();
  }
}
localize();
app.onhostcontextchanged = applyContext;
app.connect().then(() => applyContext(app.getHostContext())).catch(() => {
  report(labels.unavailable, true);
});
