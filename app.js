import { specs, platforms, platformPresets, normalizePlatform, initCParser, parse, parseCStruct, toSpec, renderAscii, normalizeOptions, setOptions } from './protocol.js';
import { formatFieldExpression, readField, parseHex } from './range.js';
import runtime from 'web-tree-sitter/web-tree-sitter.wasm?url';

const $ = id => document.getElementById(id);
const source = $('sourceInput');
const mode = $('sourceMode');
const hex = $('hexInput');
const storageKey = 'protocoljs.project.v1';
const drafts = {
  protocol: 'Type:8\nCode:8\nChecksum:16\nIdentifier:16\nSequence Number:16\nData:64',
  c: 'uint8_t type;\nint16_t temperature;\nuint16_t samples[3];',
  cpp: 'using Count = uint16_t;\n\nstruct Header {\n    uint8_t type;\n    Count count;\n};\n\nstruct Packet {\n    Header header;\n    int16_t samples[3];\n};',
};
let currentMode = 'protocol';
let model = null;
let ascii = '';
let data = null;
let selected = null;
let cOptions = {};
let timer = null;
let storageAvailable = true;
let customPlatform = normalizePlatform('LP64');
let parserReady = false;
let parserError = null;
const roots = { c: '', cpp: '' };
const widthKeys = ['shortBits', 'intBits', 'longBits', 'pointerBits', 'boolBits'];

for (const name of Object.keys(specs)) $('templateSelect').add(new Option(name, name));
for (const name of platforms) $('platformSelect').add(new Option(name, name));
$('platformSelect').add(new Option('Custom', 'Custom'));
$('platformSelect').value = 'LP64';

function message(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

function draft() {
  return {
    drafts: { ...drafts, [mode.value]: source.value }, mode: mode.value,
    platform: $('platformSelect').value, customPlatform, roots, options: cOptions, hex: hex.value,
    endian: $('byteOrder').value, bitOrder: $('bitOrder').value, style: $('rangeStyle').value,
  };
}

function restore(value) {
  if (!value ||
      typeof value.hex !== 'string' ||
      !['protocol', 'c', 'cpp'].includes(value.mode) || ![...platforms, 'Custom'].includes(value.platform) ||
      !['big', 'little'].includes(value.endian) || !['msb0', 'lsb0'].includes(value.bitOrder) ||
      !['python', 'c'].includes(value.style)) throw new Error('Invalid saved draft.');
  const options = normalizeOptions(value.options ?? {});
  if (value.drafts) {
    if (typeof value.drafts.protocol !== 'string' || typeof value.drafts.c !== 'string') throw new Error('Invalid saved drafts.');
    drafts.protocol = value.drafts.protocol;
    drafts.c = value.drafts.c;
    if (typeof value.drafts.cpp === 'string') drafts.cpp = value.drafts.cpp;
  } else if (typeof value.source === 'string') {
    drafts[value.mode] = value.source;
  }
  source.value = drafts[value.mode];
  currentMode = value.mode;
  hex.value = value.hex;
  mode.value = value.mode;
  $('platformSelect').value = value.platform;
  customPlatform = { ...normalizePlatform('LP64'), ...value.customPlatform };
  for (const language of ['c', 'cpp']) {
    if (typeof value.roots?.[language] === 'string') roots[language] = value.roots[language];
  }
  $('byteOrder').value = value.endian;
  $('bitOrder').value = value.bitOrder;
  $('rangeStyle').value = value.style;
  cOptions = options;
  $('templateSelect').value = '';
}

function saveLocal() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(draft()));
  } catch {
    if (storageAvailable) message('actionStatus', 'Browser storage is unavailable. Changes will not be saved on this device.');
    storageAvailable = false;
    document.querySelector('footer').textContent = 'Runs in your browser. Draft saving is unavailable.';
  }
}

function inputModel(overrides = {}) {
  if (mode.value === 'protocol') return parse(source.value, overrides);
  if (parserError) throw parserError;
  const config = {
    language: mode.value, platform: currentPlatform(), root: roots[mode.value],
    options: { ...cOptions, ...overrides },
  };
  try {
    return parseCStruct(source.value, config);
  } catch (error) {
    if (error.code !== 'UNKNOWN_ROOT' || !config.root) throw error;
    roots[mode.value] = '';
    return parseCStruct(source.value, { ...config, root: '' });
  }
}

function currentPlatform() {
  return $('platformSelect').value === 'Custom' ? customPlatform : platformPresets[$('platformSelect').value];
}

function syncPlatformControls() {
  const platform = currentPlatform();
  for (const key of widthKeys) $(key).value = platform[key];
  $('charSigned').value = String(platform.charSigned);
}

function syncRoots() {
  $('rootSelect').replaceChildren();
  const names = model?.roots ?? [];
  $('rootLabel').hidden = mode.value === 'protocol' || names.length < 2;
  for (const name of names) $('rootSelect').add(new Option(name, name));
  if (model && mode.value !== 'protocol') {
    $('rootSelect').value = model.root;
  }
}

function syncControls() {
  if (!model) return;
  $('lineBits').value = model.options.bits;
  $('showNumbers').value = String(model.options.numbers);
  $('labelMin').value = model.options.labelmin;
}

function updateMode() {
  const isProtocol = mode.value === 'protocol';
  for (const id of ['platformLabel', 'platformOptions', 'layoutNote']) $(id).hidden = isProtocol;
  $('sourceHelp').textContent = {
    protocol: 'Write one Name:bits field per line, or separate fields with commas. Blank lines and // comments are allowed. Use ?bits=16,numbers=n for options.',
    c: 'Write field declarations or complete structs. Supports typedefs, named nested structs, fixed arrays and bitfields.',
    cpp: 'Write structs with using aliases, named nested structs, fixed arrays and bitfields. Select a root when the source has multiple structs.',
  }[mode.value];
}

function render() {
  clearTimeout(timer);
  timer = null;
  updateMode();
  const previous = selected === null || !model ? null : model.fields[selected];
  model = null;
  ascii = '';
  selected = null;
  source.removeAttribute('aria-invalid');
  $('resolvedSpec').textContent = '';
  $('asciiPreview').textContent = '';
  if (mode.value !== 'protocol' && !parserReady && !parserError) {
    message('parseStatus', 'Loading C/C++ parser…');
  } else if (source.value.trim()) {
    try {
      model = inputModel();
    } catch (error) {
      source.setAttribute('aria-invalid', 'true');
      message('parseStatus', error.message, true);
    }
    if (model) {
      const match = previous ? model.fields.findIndex(field => field.name === previous.name && field.bitOffset === previous.bitOffset && field.bits === previous.bits) : -1;
      selected = match < 0 ? 0 : match;
      ascii = renderAscii(model);
      $('asciiPreview').textContent = ascii;
      $('resolvedSpec').textContent = toSpec(model);
      syncControls();
      message('parseStatus', `${model.fields.length} fields · ${model.totalBits} bits · ${Math.ceil(model.totalBits / 8)} bytes${model.totalBits % 8 ? ' (last byte partial)' : ''}`);
    }
  } else {
    message('parseStatus', 'Enter a protocol or choose a template.');
  }
  syncRoots();
  $('copyAscii').disabled = !model;
  $('exportButton').disabled = !model;
  inspect();
  saveLocal();
}

function scheduleRender() {
  clearTimeout(timer);
  timer = setTimeout(render, 180);
}

function changeOptions(key, value) {
  if (!source.value.trim()) return;
  let next;
  try {
    if (mode.value !== 'protocol' && !parserReady) {
      cOptions = { ...cOptions, ...normalizeOptions({ [key]: value }) };
      render();
      return;
    }
    next = inputModel({ [key]: value });
  } catch (error) {
    message('parseStatus', error.message, true);
    syncControls();
    return;
  }
  if (mode.value !== 'protocol') cOptions = next.options;
  else source.value = setOptions(source.value, next.options);
  $('templateSelect').value = '';
  render();
}

function inspect() {
  data = null;
  hex.removeAttribute('aria-invalid');
  try {
    data = parseHex(hex.value);
  } catch (error) {
    hex.setAttribute('aria-invalid', 'true');
    message('hexStatus', error.message, true);
  }
  if (data) {
    const expected = model ? Math.ceil(model.totalBits / 8) : null;
    const detail = expected === null ? '' : ` · layout needs ${expected} bytes${data.length < expected ? ` (${expected - data.length} missing)` : data.length > expected ? ` (${data.length - expected} extra)` : ''}`;
    message('hexStatus', `${data.length} bytes${detail}`);
  }
  $('packetBytes').replaceChildren();
  if (data) {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < data.length; i++) {
      const span = document.createElement('span');
      span.className = 'packet-byte';
      span.textContent = data[i].toString(16).padStart(2, '0');
      span.title = `Byte ${i} (0x${i.toString(16)})`;
      fragment.append(span);
    }
    $('packetBytes').append(fragment);
  }
  renderFields();
}

function cell(row, text) {
  const td = document.createElement('td');
  td.textContent = text;
  row.append(td);
}

function formatValue(value) {
  return Array.isArray(value) ? `[${value.map(formatValue).join(', ')}]` : value.toString();
}

function readOptions() {
  return { endian: $('byteOrder').value, bitOrder: $('bitOrder').value };
}

function renderFields() {
  $('fieldRows').replaceChildren();
  message('fieldStatus', model ? 'Offsets start at zero. Arrays are decoded in declaration order.' : 'Fields appear after a valid source is parsed.');
  if (model) {
    const fragment = document.createDocumentFragment();
    const options = readOptions();
    for (const [index, field] of model.fields.entries()) {
      const row = document.createElement('tr');
      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'field-name';
      name.textContent = field.name;
      name.setAttribute('aria-label', `Select field ${field.name}, ${field.bits} bits`);
      const nameCell = document.createElement('td');
      nameCell.append(name);
      row.append(nameCell);
      cell(row, field.type + field.dimensions.map(size => `[${size}]`).join(''));
      cell(row, field.bits);
      cell(row, `${field.byteOffset} + ${field.bitOffset % 8}`);
      let value = 'Add packet bytes';
      if (hex.value.trim() && !data) value = 'Invalid hex';
      else if (data && data.length) {
        const missing = Math.ceil((field.bitOffset + field.bits) / 8) - data.length;
        value = missing > 0 ? `Need ${missing} more byte${missing === 1 ? '' : 's'}` : formatValue(readField(data, field, options));
      }
      cell(row, value);
      row.addEventListener('click', () => selectField(index));
      name.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const next = Math.max(0, Math.min(model.fields.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        selectField(next);
        $('fieldRows').children[next].querySelector('button').focus();
      });
      fragment.append(row);
    }
    $('fieldRows').append(fragment);
  }
  selectField(selected);
}

function selectField(index) {
  selected = index;
  const field = index === null ? null : model.fields[index];
  for (const [i, row] of Array.from($('fieldRows').children).entries()) {
    row.classList.toggle('selected', i === selected);
    row.querySelector('button').setAttribute('aria-pressed', String(i === selected));
  }
  const start = field ? field.bitOffset : 0;
  const end = field ? start + field.bits : 0;
  for (const [i, span] of Array.from($('packetBytes').children).entries()) {
    const first = Math.max(start, i * 8);
    const last = Math.min(end, (i + 1) * 8);
    const active = Boolean(field && first < last);
    span.classList.toggle('selected', active);
    span.classList.toggle('partial', active && last - first < 8);
    span.title = `Byte ${i} (0x${i.toString(16)})${active ? ` · selected bits ${first % 8}–${(last - 1) % 8} (${$('bitOrder').value.toUpperCase()})` : ''}`;
  }
  $('selectionStatus').textContent = field
    ? `${field.name}: bits ${start}–${end - 1} (${$('bitOrder').value.toUpperCase()}), bytes ${Math.floor(start / 8)}–${Math.floor((end - 1) / 8)}. Dashed borders mark partly selected bytes.`
    : 'Byte and bit offsets start at zero. Byte order and bit numbering are independent.';
  $('copyExpression').disabled = !field;
  $('fieldExpression').textContent = '';
  $('expressionTitle').textContent = 'Read expression';
  $('expressionHelp').textContent = 'Select a field to see its read expression.';
  if (field) {
    const style = $('rangeStyle').value;
    const expression = formatFieldExpression(field, style, readOptions());
    $('expressionTitle').textContent = style === 'c' ? (field.dimensions.length ? 'C initializer' : 'C expression') : 'Python expression';
    $('fieldExpression').textContent = expression ?? 'C integer expressions support scalar widths up to 64 bits.';
    $('copyExpression').disabled = expression === null;
    $('expressionHelp').textContent = style === 'c' ? 'x is the byte buffer. Include <stdint.h>.' : 'x is the byte buffer. Signed values and array dimensions follow the field declaration.';
  }
}

function download(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  message('actionStatus', `Downloaded ${filename}.`);
}

source.addEventListener('input', () => {
  $('templateSelect').value = '';
  scheduleRender();
});
mode.addEventListener('change', () => {
  drafts[currentMode] = source.value;
  currentMode = mode.value;
  source.value = drafts[currentMode];
  $('templateSelect').value = '';
  selected = null;
  model = null;
  render();
});
$('platformSelect').addEventListener('change', () => { syncPlatformControls(); render(); });
for (const key of [...widthKeys, 'charSigned']) $(key).addEventListener('change', () => {
  customPlatform = Object.fromEntries([
    ...widthKeys.map(name => [name, Number($(name).value)]),
    ['longLongBits', 64],
    ['charSigned', $('charSigned').value === 'true'],
  ]);
  $('platformSelect').value = 'Custom';
  render();
});
$('rootSelect').addEventListener('change', () => { roots[mode.value] = $('rootSelect').value; render(); });
$('templateSelect').addEventListener('change', () => {
  const name = $('templateSelect').value;
  if (!name) return;
  drafts[currentMode] = source.value;
  currentMode = 'protocol';
  mode.value = 'protocol';
  source.value = toSpec(parse(specs[name]));
  render();
});
for (const [id, key] of [['lineBits', 'bits'], ['showNumbers', 'numbers'], ['labelMin', 'labelmin']]) {
  $(id).addEventListener('change', event => changeOptions(key, event.target.value));
}
for (const id of ['byteOrder', 'bitOrder', 'rangeStyle']) $(id).addEventListener('change', () => { renderFields(); saveLocal(); });
hex.addEventListener('input', () => { inspect(); saveLocal(); });
$('clearSource').addEventListener('click', () => {
  source.value = '';
  $('templateSelect').value = '';
  render();
  source.focus();
});
async function copyText(element, label) {
  try {
    await navigator.clipboard.writeText(element.textContent);
    message('actionStatus', `${label} copied.`);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    message('actionStatus', 'Clipboard access is unavailable. Text is selected; use your browser’s Copy command.');
  }
}

$('copyAscii').addEventListener('click', () => {
  if (timer !== null) render();
  if (model) copyText($('asciiPreview'), 'ASCII diagram');
});
$('copyExpression').addEventListener('click', () => {
  if (timer !== null) render();
  if (!$('copyExpression').disabled) copyText($('fieldExpression'), 'Read expression');
});
source.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    render();
  } else if (event.key === 'Tab' && !event.shiftKey) {
    event.preventDefault();
    source.setRangeText('    ', source.selectionStart, source.selectionEnd, 'end');
    source.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
$('exportButton').addEventListener('click', () => {
  if (timer !== null) render();
  if (!model) return;
  download(ascii + '\n', 'protocol.txt', 'text/plain');
});

mode.value = currentMode;
source.value = drafts.protocol;
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) restore(JSON.parse(saved));
} catch {
  message('actionStatus', 'Could not restore the saved draft.');
}
syncPlatformControls();
render();
try {
  await initCParser({ runtime });
  parserReady = true;
} catch (error) {
  parserError = new Error(`Could not load the C/C++ parser: ${error.message}`);
}
render();
