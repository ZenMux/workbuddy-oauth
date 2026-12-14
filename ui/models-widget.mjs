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

let panel;
let rows = [];
let onlySelected = false;
let automatic = false;
let busy = false;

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
  empty.textContent = onlySelected && !ids.length
    ? '还没有选择模型。切换到「全部」添加模型。'
    : '没有匹配的模型。请更换关键词或筛选条件。';

  mode.textContent = automatic ? `自动选择最新 ${panel.defaults.length} 个` : '自定义选择';
  if (!ids.length) mode.textContent = '保存后将移除所有 ZenMux 授权模型';
  if (full) mode.textContent = `最多选择 ${panel.max} 个，请先取消勾选再添加`;
  defaults.disabled = busy || automatic || !panel.ticket;
  const changed = ids.length !== panel.selected.length || ids.some(id => !panel.selected.includes(id));
  save.disabled = busy || !panel.ticket || ids.length > panel.max || (!changed && automatic === panel.auto);
  save.textContent = busy ? '正在保存…' : '保存到 WorkBuddy';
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
    if (!panel) report(result.content?.find(item => item.type === 'text')?.text || '请先连接 ZenMux。', true);
    return;
  }
  panel = { ...data };
  busy = false;
  automatic = panel.auto;
  search.value = '';
  search.disabled = all.disabled = selected.disabled = false;
  total.textContent = panel.models.length;
  defaults.textContent = `恢复默认（最新 ${panel.defaults.length} 个）`;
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
      report(result.content?.find(item => item.type === 'text')?.text || '保存未完成，请重试。', true);
      return;
    }
    automatic = data.auto ?? automatic;
    panel.ticket = data.ticket;
    panel.selected = data.selected;
    panel.auto = automatic;
    for (const row of rows) row.input.checked = panel.selected.includes(row.id);
    report(`已保存 ${panel.selected.length} 个模型。请重新打开 WorkBuddy 的模型选择器。`);
  } catch {
    if (current === panel) report('保存未完成。请检查 WorkBuddy 的工具权限后重试。', true);
  } finally {
    if (panel === current) {
      busy = false;
      update();
    }
  }
};

function applyTheme(context) {
  if (context?.theme) document.documentElement.style.colorScheme = context.theme;
}
app.onhostcontextchanged = applyTheme;
app.connect().then(() => applyTheme(app.getHostContext())).catch(() => {
  report('无法加载模型卡片。请从 ZenMux 插件打开浏览器版模型设置。', true);
});
