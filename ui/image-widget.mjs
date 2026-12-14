import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';

const app = new App({ name: 'ZenMux Image Models', version: '1.0.0' });
const search = document.querySelector('#search');
const form = document.querySelector('#selection');
const automatic = document.querySelector('#automatic');
const autoInput = automatic.querySelector('input');
const list = document.querySelector('#models');
const chosen = document.querySelector('#chosen');
const empty = document.querySelector('#empty');
const message = document.querySelector('#message');
const save = document.querySelector('#save');

const translations = {
  zh: {
    title: 'ZenMux 图片模型', search: '搜索模型名称或 ID', loading: '正在加载图片模型…',
    automatic: '自动使用最新的文生图模型', selected: name => `已选：${name}`,
    editing: '支持图片编辑', textOnly: '仅文生图', editOnly: '仅图片编辑',
    noResults: '没有匹配的图片模型，请更换关键词。',
    save: '保存', saving: '正在保存…', saved: '已保存默认图片模型。', savedAuto: '已设置为自动使用最新的文生图模型。',
    unavailable: '无法加载图片模型。请确认已连接 ZenMux 后重新打开卡片。',
    failed: '保存未完成，请重试。', expired: '请重新打开图片模型卡片再保存。',
  },
  en: {
    title: 'ZenMux Image Models', search: 'Search by model name or ID', loading: 'Loading image models…',
    automatic: 'Use the latest text-to-image model', selected: name => `Selected · ${name}`,
    editing: 'Supports editing', textOnly: 'Text to image only', editOnly: 'Editing only',
    noResults: 'No matching image models. Try another name or ID.',
    save: 'Save', saving: 'Saving…', saved: 'Default image model saved.', savedAuto: 'Using the latest text-to-image model automatically.',
    unavailable: 'Check your ZenMux connection and reopen the image model picker.',
    failed: 'Could not save. Please try again.', expired: 'Reopen the image model picker and save again.',
  },
};

let hostLocale = navigator.language;
let labels;
let panel;
let rows = [];
let latest;
let busy = false;

function report(text, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

function addModel(model) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'model';
  input.value = model.id;
  const text = document.createElement('span');
  const name = document.createElement('strong');
  name.textContent = model.name;
  const slug = document.createElement('small');
  slug.textContent = model.id;
  text.append(name, slug);
  const info = document.createElement('span');
  info.className = 'info';
  const capability = document.createElement('span');
  const date = document.createElement('time');
  date.textContent = model.published || '';
  info.append(capability, date);
  label.append(input, text, info);
  list.append(label);
  rows.push({ label, input, model, capability, searchText: `${model.name} ${model.id}`.toLowerCase() });
}

function localize() {
  const language = /^zh/i.test(panel?.locale || hostLocale) ? 'zh' : 'en';
  labels = translations[language];
  document.documentElement.lang = language;
  document.title = document.querySelector('h1').textContent = labels.title;
  search.placeholder = labels.search;
  search.setAttribute('aria-label', labels.search);
  form.setAttribute('aria-label', labels.title);
  empty.textContent = labels.noResults;
  automatic.querySelector('strong').textContent = labels.automatic;
  for (const { model, capability } of rows) {
    capability.textContent = model.supportsEdit ? labels.editing : labels.textOnly;
    if (model.supportsGenerate === false) capability.textContent = labels.editOnly;
  }
  save.textContent = labels.save;
  if (!panel) report(labels.loading);
}

function selectSavedModel() {
  // Set checked explicitly. An empty radio value can also mean no selection.
  const pinned = rows.find(row => row.model.id === panel.defaultModel);
  const selected = panel.auto && latest ? autoInput : pinned?.input;
  if (selected) selected.checked = true;
}

function update() {
  if (!panel) return;
  const query = search.value.trim().toLowerCase();
  let visible = 0;
  for (const row of rows) {
    row.input.disabled = busy;
    row.label.hidden = !row.searchText.includes(query);
    if (!row.label.hidden) visible++;
  }
  empty.hidden = visible > 0;
  autoInput.disabled = busy || !latest;
  const input = form.querySelector(':checked');
  const current = input === autoInput ? latest : panel.models.find(model => model.id === input?.value);
  chosen.textContent = current ? labels.selected(current.name) : '';
  const saved = panel.auto ? '' : panel.defaultModel;
  save.disabled = busy || !panel.ticket || !current || input.value === saved;
  save.textContent = busy ? labels.saving : labels.save;
}

app.ontoolresult = result => {
  const data = result.structuredContent;
  if (!data?.ticket || !data.models?.length) {
    if (!panel) report(result.content?.[0]?.text || labels.unavailable, true);
    return;
  }
  if (panel?.ticket === data.ticket) return;
  panel = { ...data };
  busy = false;
  latest = panel.models.find(model => model.supportsGenerate !== false);
  automatic.hidden = !latest;
  automatic.querySelector('small').textContent = latest?.name || '';
  rows = [];
  list.replaceChildren();
  for (const model of panel.models) addModel(model);
  selectSavedModel();
  search.disabled = false;
  search.value = '';
  localize();
  report('');
  update();
};

search.oninput = () => {
  list.scrollTop = 0;
  update();
};
form.onchange = () => {
  report('');
  update();
};

form.onsubmit = async event => {
  event.preventDefault();
  if (save.disabled || !panel?.ticket) return;
  const current = panel;
  const model = form.querySelector(':checked').value;
  busy = true;
  report('');
  update();
  try {
    const result = await app.callServerTool({
      name: 'zenmux_image_default',
      arguments: { ticket: current.ticket, model },
    });
    if (panel !== current) return;
    const data = result.structuredContent;
    if (result.isError || !data?.defaultModel || typeof data.auto !== 'boolean') {
      report(data?.error === 'expired' ? labels.expired : labels.failed, true);
      return;
    }
    panel.defaultModel = data.defaultModel;
    panel.auto = data.auto;
    selectSavedModel();
    report(panel.auto ? labels.savedAuto : labels.saved);
  } catch {
    if (current === panel) report(labels.failed, true);
  } finally {
    if (current === panel) {
      busy = false;
      update();
    }
  }
};

function applyContext(context) {
  if (context?.theme) document.documentElement.style.colorScheme = context.theme;
  if (context?.locale && hostLocale !== context.locale) {
    hostLocale = context.locale;
    localize();
    update();
  }
}

localize();
app.onhostcontextchanged = applyContext;
app.connect().then(() => applyContext(app.getHostContext())).catch(() => report(labels.unavailable, true));
