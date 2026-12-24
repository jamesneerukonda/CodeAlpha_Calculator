'use strict';

const $ = (id) => document.getElementById(id);
const exprEl = $('expression');
const resultEl = $('result');
const previewEl = $('preview');
const listEl = $('list');

const MAX_DIGITS = 15; // typed digits per number
const SHOWN_DP = 12;   // decimal places on screen
const STORED_DP = 30;  // decimal places kept for further maths

let tokens = [];  // for example ['200', '+', '10%']
let records = []; // history, newest first
let note = '';    // set while a finished result is on screen
let error = '';

/* ========== 1. Math engine: exact BigInt fractions, no eval() ========== */
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function frac(n, d = 1n) {
  if (d === 0n) throw new Error('Cannot divide by zero');
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n < 0n ? -n : n, d);
  return { n: n / g, d: d / g };
}

const OPS = {
  '+': (a, b) => frac(a.n * b.d + b.n * a.d, a.d * b.d),
  '−': (a, b) => frac(a.n * b.d - b.n * a.d, a.d * b.d),
  '×': (a, b) => frac(a.n * b.n, a.d * b.d),
  '÷': (a, b) => frac(a.n * b.d, a.d * b.n),
};
const isOp = (token) => Object.hasOwn(OPS, token);

function parse(token) {
  if (!/^-?\d+(\.\d*)?%?$/.test(token)) throw new Error('Invalid expression');
  const [int, dec = ''] = token.replace('%', '').split('.');
  const value = frac(BigInt(int + dec), 10n ** BigInt(dec.length));
  return token.endsWith('%') ? OPS['÷'](value, frac(100n)) : value;
}

// Multiplication and division bind first; each finished term is then added.
function evaluate(list) {
  if (list.length % 2 === 0) throw new Error('Complete the expression');
  let total = frac(0n);
  let sign = '+';
  let term = parse(list[0]);
  let relative = false; // "200 + 10%" means 10% of 200
  const commit = () => {
    total = OPS[sign](total, relative ? OPS['×'](total, term) : term);
  };

  for (let i = 1; i < list.length; i += 2) {
    const op = list[i];
    const raw = list[i + 1];
    if (op === '×' || op === '÷') {
      term = OPS[op](term, parse(raw));
      relative = false;
    } else {
      commit();
      sign = op;
      term = parse(raw);
      relative = raw.endsWith('%');
    }
  }
  commit();
  return total;
}

/* ========== 2. Formatting ========== */
// Fraction to a rounded (half up) decimal string
function toDecimal({ n, d }, places) {
  const abs = n < 0n ? -n : n;
  const q = (abs * 10n ** BigInt(places) * 2n + d) / (2n * d);
  const s = q.toString().padStart(places + 1, '0');
  const out = `${s.slice(0, -places)}.${s.slice(-places)}`.replace(/\.?0+$/, '');
  return n < 0n && q ? `-${out}` : out;
}

const isLong = (s) =>
  (s.split('.')[1] || '').length > SHOWN_DP || s.replace(/\D/g, '').length > MAX_DIGITS;

// Make a long computed value readable
function shorten(s) {
  if (!isLong(s)) return s;
  const x = Number(s);
  if (Math.abs(x) >= 1e15 || (x && Math.abs(x) < 1e-9)) {
    return x.toExponential(8).replace(/\.?0+e/, 'e');
  }
  const intDigits = s.replace('-', '').split('.')[0].length;
  return toDecimal(parse(s), Math.max(2, Math.min(SHOWN_DP, 16 - intDigits)));
}

function pretty(token) {
  if (isOp(token)) return token;
  const percent = token.endsWith('%') ? '%' : '';
  const raw = shorten(token.replace('%', ''));
  const sign = raw.startsWith('-') ? '−' : '';
  const [int, dec] = raw.replace(/^-/, '').split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (dec === undefined ? '' : `.${dec}`) + percent;
}

const currentToken = () => (isOp(tokens.at(-1)) ? tokens.at(-2) : tokens.at(-1));

/* ========== 3. Input actions ========== */
function clearAll() {
  tokens = [];
  note = '';
}

function digit(d) {
  if (note) clearAll();
  const last = tokens.at(-1);
  if (last === undefined || isOp(last)) return tokens.push(d);
  if (last.endsWith('%')) return toast('Add an operator after %');
  const tooLong = last.replace(/\D/g, '').length >= MAX_DIGITS ||
    (last.split('.')[1] || '').length >= SHOWN_DP;
  if (tooLong) return toast('This number is at its maximum length');
  tokens[tokens.length - 1] = last === '0' || last === '-0' ? last.slice(0, -1) + d : last + d;
}

function decimal() {
  if (note) clearAll();
  const last = tokens.at(-1);
  if (last === undefined || isOp(last)) tokens.push('0.');
  else if (!/[.%]/.test(last)) tokens[tokens.length - 1] += last === '-' ? '0.' : '.';
}

function operator(op) {
  note = '';
  if (!tokens.length) tokens.push('0');
  const last = tokens.at(-1);
  // A minus right after × or ÷ starts a negative number
  if (op === '−' && (last === '×' || last === '÷')) return tokens.push('-');
  if (last === '-') tokens.pop();
  if (isOp(tokens.at(-1))) tokens[tokens.length - 1] = op; // no duplicate operators
  else if (tokens.length) tokens.push(op);
}

function percent() {
  const last = tokens.at(-1);
  if (!last || isOp(last) || last === '-' || last.endsWith('%')) return;
  note = '';
  tokens[tokens.length - 1] = `${last}%`;
}

function negate() {
  const last = tokens.at(-1);
  if (last === undefined || isOp(last)) return tokens.push('-');
  const next = last.startsWith('-') ? last.slice(1) : `-${last}`;
  if (next) tokens[tokens.length - 1] = next;
  else tokens.pop();
}

function del() {
  if (note) return clearAll();
  const last = tokens.pop();
  if (!last || isOp(last)) return;
  if (last.endsWith('%')) return tokens.push(last.slice(0, -1));
  const value = shorten(last);
  const rest = value.includes('e') ? '' : value.slice(0, -1);
  if (rest) tokens.push(rest);
}

function equals() {
  if (note || !tokens.length) return;
  if (tokens.length === 1 && !tokens[0].endsWith('%')) return;
  const last = tokens.at(-1);
  if (isOp(last) || last === '-') return fail('Complete the expression');
  try {
    const result = toDecimal(evaluate(tokens), STORED_DP);
    const expression = tokens.map(pretty).join(' ');
    records = [{ expression, result }, ...records].slice(0, 50);
    tokens = [result];
    note = `${expression} =`;
    renderHistory();
  } catch (err) {
    fail(err.message);
  }
}

const ACTIONS = { '.': decimal, '%': percent, '±': negate, '=': equals, del, ac: clearAll };

function press(key) {
  error = '';
  if (/^\d$/.test(key)) digit(key);
  else if (isOp(key)) operator(key);
  else ACTIONS[key]?.();
  render();
}

/* ========== 4. Rendering and feedback ========== */
function render() {
  const current = currentToken();
  const text = error || (current ? pretty(current) : '0');
  exprEl.textContent = note || tokens.map(pretty).join(' ');
  resultEl.textContent = text;
  resultEl.classList.toggle('error', Boolean(error));
  resultEl.style.fontSize = `min(3.6rem, ${160 / text.length}cqi)`;

  let preview = '';
  if (!note && !error && tokens.length > 2) {
    try {
      preview = `= ${pretty(toDecimal(evaluate(tokens), STORED_DP))}`;
    } catch {
      // An unfinished expression has no preview
    }
  }
  previewEl.textContent = preview;
  exprEl.scrollLeft = exprEl.scrollWidth;
  resultEl.scrollLeft = resultEl.scrollWidth;
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

function fail(message) {
  error = message;
  const box = $('display');
  box.classList.remove('shake');
  void box.offsetWidth; // restart the animation
  box.classList.add('shake');
}

/* ========== 5. History and clipboard ========== */
const make = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function reuse(result) {
  error = '';
  if (note || tokens.length <= 1) {
    tokens = [result];
    note = 'From history';
  } else if (isOp(tokens.at(-1))) tokens.push(result);
  else tokens[tokens.length - 1] = result;
  render();
}

function renderHistory() {
  $('empty').hidden = records.length > 0;
  $('clear-history').hidden = records.length === 0;
  $('history-count').textContent = records.length;
  $('history-count').setAttribute('aria-label', `${records.length} history ${records.length === 1 ? 'item' : 'items'}`);
  listEl.replaceChildren(...records.map(({ expression, result }, i) =>
    make('li', {},
      make('button', {
        type: 'button', className: 'chip remove', textContent: '×',
        ariaLabel: `Delete ${expression}`,
        onclick: () => { records.splice(i, 1); renderHistory(); },
      }),
      make('button', { type: 'button', className: 'reuse', title: 'Use this result', onclick: () => reuse(result) },
        make('small', { textContent: `${expression} =` }),
        make('strong', { textContent: pretty(result) })))));
}

async function copyResult() {
  if (error) return toast('There is no result to copy');
  const current = currentToken();
  const value = current ? pretty(current).replaceAll(',', '').replace('−', '-') : '0';
  try {
    await navigator.clipboard.writeText(value);
    toast(`Copied ${value}`);
  } catch {
    toast('Copy failed. Select the number and copy it manually.');
  }
}

/* ========== 6. Events ========== */
$('keys').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button) press(button.dataset.k);
});
$('copy').addEventListener('click', copyResult);
$('clear-history').addEventListener('click', () => { records = []; renderHistory(); });

// Mouse clicks do not move focus, so Enter still means "=" after clicking a key
document.addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});

const KEYMAP = {
  '+': '+', '-': '−', '*': '×', x: '×', '/': '÷', Enter: '=', '=': '=',
  '.': '.', ',': '.', '%': '%', Backspace: 'del', Escape: 'ac',
};

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // A button focused with Tab keeps its normal Enter behaviour
  if (e.key === 'Enter' && e.target.closest('button')) return;
  const key = /^\d$/.test(e.key) ? e.key : KEYMAP[e.key];
  if (!key) return;
  e.preventDefault();
  press(key);
  const button = document.querySelector(`[data-k="${key}"]`);
  button?.classList.add('pressed');
  setTimeout(() => button?.classList.remove('pressed'), 120);
});

render();
renderHistory();
