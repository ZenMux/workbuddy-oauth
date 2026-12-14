import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';

const app = new App({ name: 'ZenMux Model Settings', version: '1.0.0', autoResize: true });
const search = document.querySelector('#search');
const list = document.querySelector('#models');
const form = document.querySelector('#selection');
const count = document.querySelector('#count');
const message = document.querySelector('#message');
const button = form.querySelector('button');
let state;
let rows = [];
let busy = false;

function update() {
  const phrase = search.value.trim().toLowerCase();
  for (const row of rows) row.label.hidden = !row.searchText.includes(phrase);
  const selected = rows.filter(row => row.input.checked).length;
  count.textContent = state ? `已选 ${selected} / ${state.max}` : '';
  button.disabled = busy || !state?.ticket || selected > state.max;
}

function addModel(model, selected) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = selected.has(model.id);
  const text = document.createElement('span');
  const title = document.createElement('strong');
  title.textContent = model.name;
  const id = document.createElement('small');
  id.textContent = model.id;
  text.append(title, id);
  const timestamp = document.createElement('time');
  timestamp.textContent = model.published;
  label.append(input, text, timestamp);
  list.append(label);
  rows.push({ label, input, id: model.id, searchText: `${model.name} ${model.id}`.toLowerCase() });
}

app.ontoolresult = result => {
  const data = result.structuredContent;
  if (!data?.models) {
    message.textContent = result.content?.find(item => item.type === 'text')?.text || '请先连接 ZenMux。';
    return;
  }
  state = data;
  message.textContent = '';
  rows = [];
  list.replaceChildren();
  const selected = new Set(data.selected);
  for (const model of data.models) addModel(model, selected);
  search.disabled = false;
  update();
};

search.addEventListener('input', update);
form.addEventListener('change', update);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled || !state?.ticket) return;
  busy = true;
  update();
  try {
    const ids = rows.filter(row => row.input.checked).map(row => row.id);
    const result = await app.callServerTool({
      name: 'zenmux_save_models',
      arguments: { ticket: state.ticket, ids },
    });
    message.textContent = result.content?.find(item => item.type === 'text')?.text || '保存未完成，请重试。';
    if (!result.isError && result.structuredContent?.saved) state.ticket = undefined;
  } catch {
    message.textContent = '保存未完成。请检查 WorkBuddy 的工具权限后重试。';
  } finally {
    busy = false;
    update();
  }
});

app.connect().catch(() => {
  message.textContent = '无法加载模型卡片。可以从 ZenMux 插件打开浏览器版模型设置。';
});
