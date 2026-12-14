import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
import { generate } from './image-request.mjs';

const app = new App({ name: 'ZenMux Image Studio', version: '1.0.0' });
const maxReferenceBytes = 8 * 1024 * 1024;
const maxModels = 3;
const maxImages = 4;
const formats = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp']]);
const copy = {
  zh: {
    title: 'ZenMux 绘图', prompt: '描述你想生成的画面，或说明要怎样修改参考图…',
    loading: '正在加载绘图模型…', unavailable: '无法加载绘图模型。请确认已连接 ZenMux，重新打开绘图卡片。',
    upload: '添加参考图', replace: '更换参考图', remove: '移除', reference: '参考图',
    invalid: '请选择 8 MB 以内的 PNG、JPEG 或 WebP 图片。',
    edit: '请将仅支持文生图的模型换成支持编辑的模型，或移除参考图。',
    needsImage: '所选模型需要参考图。请先添加一张参考图。', editOnly: '仅图片编辑',
    compare: '＋ 添加对比模型', search: '按名称或 ID 搜索绘图模型', close: '收起列表',
    noMatches: '没有匹配的模型。', textOnly: '仅文生图', default: '默认绘图模型', setDefault: '设为默认',
    saved: '默认绘图模型已保存。', saveError: '默认模型保存失败，请重新打开绘图卡片后再试。',
    size: '尺寸', aspectRatio: '比例', quality: '质量', count: '张数', preset: '模型默认',
    total: (models, images) => `${models} 个模型 · 共 ${images} 张`,
    pricing: '按各模型的价格和实际用量计费。', submit: '生成图片', again: '重新生成', pending: '正在生成…',
    failed: '生成失败，请检查连接或重新打开绘图卡片。', interrupted: '未收到生成结果，请先核对任务状态再重试。',
    download: '下载', reuse: '用作参考图', downloadFailed: '下载未完成，请检查 WorkBuddy 的下载权限。',
    expired: '绘图卡片已过期，请重新打开。', generated: '生成结果',
  },
  en: {
    title: 'ZenMux Image Studio', prompt: 'Describe an image or the changes you want to make to a reference image…',
    loading: 'Loading image models…', unavailable: 'Check your ZenMux connection and reopen Image Studio.',
    upload: 'Add reference', replace: 'Replace reference', remove: 'Remove', reference: 'Reference image',
    invalid: 'Choose a PNG, JPEG, or WebP image up to 8 MB.',
    edit: 'Choose models that support editing or remove the reference image.',
    needsImage: 'Add a reference image to use the selected editing model.', editOnly: 'Editing only',
    compare: '+ Compare models', search: 'Find an image model by name or ID', close: 'Close list',
    noMatches: 'No matching models.', textOnly: 'Text to image only', default: 'Default image model', setDefault: 'Set as default',
    saved: 'Default image model saved.', saveError: 'Could not save the default. Reopen Image Studio and try again.',
    size: 'Size', aspectRatio: 'Aspect ratio', quality: 'Quality', count: 'Images', preset: 'Model default',
    total: (models, images) => `${models} model${models === 1 ? '' : 's'} · ${images} image${images === 1 ? '' : 's'}`,
    pricing: 'Charges depend on each model’s rates and usage.', submit: 'Generate', again: 'Generate again', pending: 'Generating…',
    failed: 'Generation failed. Check your connection or reopen Image Studio.',
    interrupted: 'No result received. Check the job status before retrying.',
    download: 'Download', reuse: 'Use as reference', downloadFailed: 'Download incomplete. Check WorkBuddy download permissions.',
    expired: 'This card expired. Reopen Image Studio.', generated: 'Results',
  },
};

const prompt = document.querySelector('#prompt');
const file = document.querySelector('#file');
const upload = document.querySelector('#upload');
const preview = document.querySelector('#reference');
const removeReference = document.querySelector('#remove-reference');
const models = document.querySelector('#models');
const compare = document.querySelector('#compare');
const picker = document.querySelector('#picker');
const search = document.querySelector('#search');
const options = document.querySelector('#options');
const submit = document.querySelector('#generate');
const message = document.querySelector('#message');
const results = document.querySelector('#results');

let hostLocale = navigator.language;
let labels;
let panel;
let selected = [];
let picking = -1;
let reference;
let busy = '';
let generated = [];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(text, onClick, className) {
  const button = element('button', text, className);
  button.onclick = onClick;
  button.disabled = !!busy;
  return button;
}

function report(text, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

function localize() {
  const language = /^zh/i.test(panel?.locale || hostLocale) ? 'zh' : 'en';
  labels = copy[language];
  document.documentElement.lang = language;
  document.title = document.querySelector('h1').textContent = labels.title;
  prompt.placeholder = labels.prompt;
  prompt.setAttribute('aria-label', labels.prompt);
  search.placeholder = labels.search;
  search.setAttribute('aria-label', labels.search);
  removeReference.textContent = labels.remove;
  document.querySelector('#pricing').textContent = labels.pricing;
  results.setAttribute('aria-label', labels.generated);
  if (!panel) report(labels.loading);
}

function countImages() {
  return selected.reduce((sum, choice) => sum + choice.count, 0);
}

function incompatibility() {
  if (reference && selected.some(choice => !choice.model.supportsEdit)) return labels.edit;
  if (!reference && selected.some(choice => choice.model.supportsGenerate === false)) return labels.needsImage;
  return '';
}

function update() {
  const ready = panel?.ticket && selected.length > 0;
  prompt.disabled = upload.disabled = !ready || !!busy;
  removeReference.disabled = !!busy;
  upload.textContent = reference ? labels.replace : labels.upload;
  compare.hidden = selected.length >= maxModels || selected.length >= (panel?.models.length || 0);
  compare.disabled = !!busy || countImages() >= maxImages;
  compare.textContent = picking === selected.length ? labels.close : labels.compare;
  submit.disabled = !ready || !!busy || !prompt.value.trim() || !!incompatibility() || countImages() > maxImages;
  submit.textContent = busy === 'generate' ? labels.pending : generated.length ? labels.again : labels.submit;
  document.querySelector('#total').textContent = labels.total(selected.length, countImages());
}

function closePicker() {
  models.querySelector('.model-name[aria-expanded=true]')?.setAttribute('aria-expanded', 'false');
  picking = -1;
  picker.hidden = true;
  update();
}

function modelOptions() {
  const query = search.value.trim().toLowerCase();
  options.replaceChildren();
  for (const model of panel.models) {
    if (!`${model.name} ${model.id}`.toLowerCase().includes(query)) continue;
    const chosen = selected.findIndex(choice => choice.model.id === model.id);
    const option = action(model.name, () => {
      if (chosen !== picking) {
        const count = selected[picking]?.count || 1;
        selected[picking] = { model, count };
      }
      closePicker();
      refresh();
    });
    option.setAttribute('aria-pressed', String(chosen >= 0));
    option.disabled = (chosen >= 0 && chosen !== picking) || (!!reference && !model.supportsEdit);
    let hint = '';
    if (!model.supportsEdit) hint = labels.textOnly;
    if (model.supportsGenerate === false) hint = labels.editOnly;
    option.append(element('small', hint ? model.id + ' · ' + hint : model.id));
    options.append(option);
  }
  if (!options.childElementCount) options.append(element('p', labels.noMatches));
}

function openPicker(index, anchor) {
  if (picking === index) return closePicker();
  closePicker();
  picking = index;
  anchor.querySelector('.model-name')?.setAttribute('aria-expanded', 'true');
  anchor.after(picker);
  picker.hidden = false;
  search.value = '';
  modelOptions();
  search.focus();
  update();
}

function parameter(choice, field, values) {
  const label = element('label', labels[field], 'parameter');
  const select = element('select');
  if (field !== 'count') select.add(new Option(labels.preset, ''));
  for (const value of values) select.add(new Option(value, value));
  select.value = choice[field] ?? '';
  select.disabled = !!busy;
  select.onchange = () => {
    if (field === 'count') {
      choice.count = Number(select.value);
      refresh();
    } else {
      choice[field] = select.value || undefined;
      update();
    }
  };
  label.append(select);
  return label;
}

function modelControls(choice, index) {
  const { model } = choice;
  const row = element('div', '', 'model');
  const header = element('div', '', 'model-header');
  const name = action('', () => openPicker(index, header), 'model-name');
  name.append(element('span', model.name));
  name.title = model.id;
  name.setAttribute('aria-expanded', String(picking === index));
  header.append(name);
  if (model.id === panel.defaultModel) header.append(element('span', labels.default, 'default'));
  else header.append(action(labels.setDefault, () => saveDefault(model.id)));
  if (selected.length > 1) {
    header.append(action(labels.remove, () => {
      selected.splice(index, 1);
      refresh();
    }, 'remove'));
  }
  const params = element('div', '', 'parameters');
  for (const [field, values] of [['size', model.sizes], ['aspectRatio', model.aspectRatios], ['quality', model.qualities]]) {
    if (values?.length) params.append(parameter(choice, field, values));
  }
  const remaining = maxImages - countImages() + choice.count;
  params.append(parameter(choice, 'count', Array.from({ length: remaining }, (_, i) => String(i + 1))));
  row.append(header, params);
  return row;
}

function refresh() {
  compare.after(picker);
  closePicker();
  models.replaceChildren(...selected.map(modelControls));
  for (const button of results.querySelectorAll('button')) button.disabled = !!busy;
  const warning = incompatibility();
  report(warning, !!warning);
}

function setReference(image, name) {
  if (image && Math.floor(image.data.replace(/={1,2}$/, '').length * 3 / 4) > maxReferenceBytes) {
    report(labels.invalid, true);
    return;
  }
  reference = image;
  preview.hidden = !image;
  const sample = preview.querySelector('img');
  if (image) {
    sample.src = `data:${image.mimeType};base64,${image.data}`;
    preview.querySelector('span').textContent = name;
  } else sample.removeAttribute('src');
  refresh();
}

file.onchange = () => {
  const image = file.files[0];
  file.value = '';
  if (!image || busy) return;
  if (!formats.has(image.type) || !image.size || image.size > maxReferenceBytes) {
    report(labels.invalid, true);
    return;
  }
  const current = panel;
  const reader = new FileReader();
  busy = 'upload';
  refresh();
  reader.onloadend = () => {
    if (current !== panel) return;
    busy = '';
    if (reader.error || !reader.result) {
      refresh();
      report(labels.invalid, true);
      return;
    }
    setReference({ mimeType: image.type, data: reader.result.split(',')[1] }, image.name);
  };
  reader.readAsDataURL(image);
};

async function saveDefault(model) {
  if (busy) return;
  const current = panel;
  busy = 'default';
  refresh();
  try {
    const response = await app.callServerTool({ name: 'zenmux_image_default', arguments: { ticket: current.ticket, model } });
    if (current !== panel) return;
    if (response.isError || response.structuredContent?.defaultModel !== model) {
      busy = '';
      refresh();
      report(response.structuredContent?.error === 'expired' ? labels.expired : labels.saveError, true);
      return;
    }
    panel.defaultModel = model;
    busy = '';
    refresh();
    report(labels.saved);
  } catch {
    if (current === panel) {
      busy = '';
      refresh();
      report(labels.saveError, true);
    }
  }
}

async function download(image, name) {
  if (busy) return;
  try {
    if (!app.getHostCapabilities()?.downloadFile) throw new Error(labels.downloadFailed);
    const resource = { uri: 'file:///' + name, mimeType: image.mimeType, blob: image.data };
    const outcome = await app.downloadFile({ contents: [{ type: 'resource', resource }] });
    if (outcome.isError) throw new Error(labels.downloadFailed);
  } catch { report(labels.downloadFailed, true); }
}

function showResults() {
  results.replaceChildren();
  for (const result of generated) {
    const group = element('article');
    const model = panel.models.find(item => item.id === result.model);
    group.append(element('h3', model?.name || result.model));
    if (result.error) group.append(element('p', result.error, 'error'));
    for (const [index, image] of (result.images || []).entries()) {
      if (!formats.has(image.mimeType) || !image.data) {
        group.append(element('p', labels.failed, 'error'));
        continue;
      }
      const figure = element('figure');
      const output = element('img');
      const name = `zenmux-${model?.id.split('/').pop() || 'image'}-${index + 1}.${formats.get(image.mimeType)}`;
      output.src = `data:${image.mimeType};base64,${image.data}`;
      output.alt = name;
      const actions = element('figcaption', '', 'actions');
      actions.append(action(labels.download, () => download(image, name)), action(labels.reuse, () => setReference(image, name)));
      figure.append(output, actions);
      group.append(figure);
    }
    if (!result.error && !result.images?.length) group.append(element('p', labels.failed, 'error'));
    results.append(group);
  }
}

async function submitImages() {
  if (busy || submit.disabled) return;
  const current = panel;
  const args = {
    ticket: current.ticket,
    requestId: crypto.randomUUID(),
    prompt: prompt.value.trim(),
    models: selected.map(({ model, ...params }) => ({ id: model.id, ...params })),
    reference,
  };
  busy = 'generate';
  refresh();
  try {
    const response = await generate(app, args);
    if (current !== panel) return;
    const output = response.structuredContent;
    if (response.isError || !output?.results?.length) {
      busy = '';
      refresh();
      const reason = output?.error === 'expired' ? labels.expired : response.content?.[0]?.text;
      report(reason || labels.failed, true);
      return;
    }
    generated = output.results;
    busy = '';
    showResults();
    refresh();
  } catch {
    if (current === panel) {
      busy = '';
      refresh();
      report(labels.interrupted, true);
    }
  }
}

upload.onclick = () => file.click();
removeReference.onclick = () => setReference();
compare.onclick = () => openPicker(selected.length, compare);
search.oninput = modelOptions;
search.onkeydown = event => { if (event.key === 'Escape') closePicker(); };
prompt.oninput = update;
submit.onclick = submitImages;

app.ontoolresult = result => {
  const data = result.structuredContent;
  if (!data?.models?.length || !data.ticket) {
    if (!panel) report(result.content?.[0]?.text || labels.unavailable, true);
    return;
  }
  if (panel?.ticket === data.ticket) return;
  panel = { ...data };
  generated = [];
  busy = '';
  prompt.value = data.prompt || '';
  const requested = panel.models.find(model => model.id === panel.modelId);
  const fallback = panel.models.find(model => model.id === panel.defaultModel);
  selected = [{ model: requested || fallback || panel.models[0], count: 1 }];
  localize();
  showResults();
  setReference();
};

function applyContext(context) {
  if (context?.theme) document.documentElement.style.colorScheme = context.theme;
  if (context?.locale && context.locale !== hostLocale) {
    hostLocale = context.locale;
    localize();
    if (panel) {
      refresh();
      showResults();
    }
  }
}

localize();
app.onhostcontextchanged = applyContext;
app.connect().then(() => applyContext(app.getHostContext())).catch(() => report(labels.unavailable, true));
