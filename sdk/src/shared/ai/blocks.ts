// ──────────────────────────────────────────────
// Answer blocks: the typed vocabulary of an assistant answer that is more than text.
//
// A block is DATA. It never carries HTML, a stylesheet, a script or a chart library option: the
// window draws each type with its own component, built from the few fields below. The main
// process runs everything the model sends through `parseBlocks` before the window sees it, so
// the window can trust the shapes (and the limits) it receives. Nothing here imports Node,
// Electron or React: it is shared by the main process, the renderer and the tests.
// ──────────────────────────────────────────────

/** Limits `parseBlocks` enforces. The renderer applies tighter display caps on tables (see `TABLE_DISPLAY`). */
export const BLOCK_LIMITS = {
  blocks: 20,
  idLength: 64,
  titleLength: 200,
  markdownLength: 12_000,
  questionLength: 500,
  labelLength: 120,
  descriptionLength: 300,
  noteLength: 300,
  choiceOptions: { min: 2, max: 8 },
  formFields: { min: 1, max: 10 },
  selectOptions: 30,
  fieldTextLength: 1_000,
  tableRows: 100,
  tableColumns: 20,
  tableCellLength: 200,
  chartCategories: 100,
  chartSeries: 8,
  planSteps: 20,
  diffLength: 20_000,
  actionNodes: 200,
  actionDepth: 5,
  actionStringLength: 2_000,
  errors: 20,
  rawJsonLength: 400_000
} as const;

/** What the table component draws at most; the rest is counted and announced, never silently dropped. */
export const TABLE_DISPLAY = { rows: 50, columns: 12 } as const;

export type AIBlockType =
  'text' | 'choice' | 'confirm' | 'form' | 'table' | 'chart' | 'plan' | 'diff' | 'open';

export interface AITextBlock {
  type: 'text';
  markdown: string;
}

export interface AIChoiceOption {
  value: string;
  label: string;
  description?: string;
}

export interface AIChoiceBlock {
  type: 'choice';
  id: string;
  question: string;
  options: AIChoiceOption[];
  multi?: boolean;
}

export interface AIConfirmBlock {
  type: 'confirm';
  id: string;
  question: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export type AIFormFieldKind = 'text' | 'number' | 'boolean' | 'select' | 'textarea';

export interface AIFormField {
  name: string;
  label: string;
  kind: AIFormFieldKind;
  required?: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  default?: string | number | boolean;
}

/** A form the assistant uses to collect missing parameters. Password-like fields are not supported. */
export interface AIFormBlock {
  type: 'form';
  id: string;
  title?: string;
  fields: AIFormField[];
  submitLabel?: string;
}

export type AITableCell = string | number | boolean | null;

export interface AITableBlock {
  type: 'table';
  title?: string;
  columns: string[];
  rows: AITableCell[][];
  note?: string;
}

export type AIChartKind = 'bar' | 'line' | 'pie';

export interface AIChartBlock {
  type: 'chart';
  title?: string;
  kind: AIChartKind;
  categories: string[];
  series: { name: string; values: number[] }[];
}

export type AIPlanStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface AIPlanStep {
  id: string;
  title: string;
  status: AIPlanStepStatus;
  note?: string;
}

export interface AIPlanBlock {
  type: 'plan';
  steps: AIPlanStep[];
}

export type AIDiffLanguage = 'sql' | 'yaml' | 'text';

export interface AIDiffBlock {
  type: 'diff';
  title?: string;
  before: string;
  after: string;
  language?: AIDiffLanguage;
}

/** A button that runs one UI action. The chat wires `action` to the action pipeline; a block only carries it. */
export interface AIOpenBlock {
  type: 'open';
  label: string;
  action: Record<string, unknown>;
}

export type AIBlock =
  | AITextBlock
  | AIChoiceBlock
  | AIConfirmBlock
  | AIFormBlock
  | AITableBlock
  | AIChartBlock
  | AIPlanBlock
  | AIDiffBlock
  | AIOpenBlock;

/** What a form returns: one entry per field name; an empty optional field is `null`. */
export type AIFormValues = Record<string, string | number | boolean | null>;

/** The user's answer to an interactive block: a choice value (or values), a yes/no, or a form's fields. */
export interface AIBlockAnswer {
  blockId: string;
  value: string | string[] | boolean | AIFormValues;
}

/** Blocks the user answers (the message waits on them). `open` is a button, not an answer. */
export function isInteractive(
  block: AIBlock
): block is AIChoiceBlock | AIConfirmBlock | AIFormBlock {
  return block.type === 'choice' || block.type === 'confirm' || block.type === 'form';
}

// ──────────────────────────────────────────────
// Prompt prose
// ──────────────────────────────────────────────

/** One line per block for the system prompt: the fields, the limits, what the user sees. */
export function describeBlocks(): string {
  const L = BLOCK_LIMITS;
  return [
    `Answer blocks (the "blocks" array of present; at most ${L.blocks}, each id unique in the message, ids short like "env" or "confirm-drop"). Data only: no HTML, no chart options.`,
    `- { "type": "text", "markdown": "…" } — prose; markdown, no images.`,
    `- { "type": "choice", "id", "question", "options": [{ "value", "label", "description"? }] (${L.choiceOptions.min}-${L.choiceOptions.max}), "multi"?: true } — the user picks; you get the chosen value(s).`,
    `- { "type": "confirm", "id", "question", "confirmLabel"?, "cancelLabel"? } — yes/no; you get true or false.`,
    `- { "type": "form", "id", "title"?, "fields": [{ "name", "label", "kind": "text"|"number"|"boolean"|"select"|"textarea", "required"?, "options"?: [{ "value", "label" }] (select only), "placeholder"?, "default"? }] (${L.formFields.min}-${L.formFields.max}), "submitLabel"? } — collect missing parameters; you get { name: value }. Never ask for a password, secret, token or key: the user enters those in the app.`,
    `- { "type": "table", "title"?, "columns": [string], "rows": [[string|number|boolean|null]], "note"? } — at most ${TABLE_DISPLAY.rows} rows x ${TABLE_DISPLAY.columns} columns are shown; send a preview, not the data set.`,
    `- { "type": "chart", "title"?, "kind": "bar"|"line"|"pie", "categories": [string], "series": [{ "name", "values": [number] }] } — one value per category in every series (pie uses the first series; at most ${L.chartSeries} series).`,
    `- { "type": "plan", "steps": [{ "id", "title", "status": "pending"|"running"|"done"|"failed"|"skipped", "note"? }] } — a checklist (at most ${L.planSteps} steps).`,
    `- { "type": "diff", "title"?, "before", "after", "language"?: "sql"|"yaml"|"text" } — a read-only before/after view.`,
    `- { "type": "open", "label", "action": { "type": "<action>", … } } — a button that runs one app action when the user presses it.`
  ].join('\n');
}

// ──────────────────────────────────────────────
// Validation
// ──────────────────────────────────────────────

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An own property only: an inherited one (a polluted prototype) is not something the model sent. */
const get = (o: Rec, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;

const BLOCK_TYPES: readonly AIBlockType[] = [
  'text',
  'choice',
  'confirm',
  'form',
  'table',
  'chart',
  'plan',
  'diff',
  'open'
];

/** Keys that must never become a property of anything we build. */
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'hasOwnProperty',
  'toString',
  'valueOf',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__'
]);

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const FIELD_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const FIELD_NAME_MAX = 40;

/** A single line of text: no control characters, collapsed to what a label needs, cut at `max`. */
function line(value: string, max: number): string {
  const cut = value.length > max * 2 ? value.slice(0, max * 2) : value;
  const cleaned = cut.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

/** Text that keeps its line breaks and indentation (markdown, a diff side, a text area default). */
function multiline(value: string, max: number): string {
  const truncated = value.length > max;
  const cleaned = (truncated ? value.slice(0, max) : value)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, '');
  return truncated ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

const text = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' ? line(v, max) || undefined : undefined;

/** Words that mark a field as a secret. Whole words, plus a few joined spellings. */
const SECRET_WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'passcode',
  'secret',
  'secrets',
  'token',
  'tokens',
  'key',
  'keys',
  'credential',
  'credentials',
  'otp',
  'pin',
  'code',
  'auth',
  'private'
]);
const SECRET_FRAGMENTS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'credential'
];

/** True when a field's name or label asks for something the user should type into the app, not into a chat card. */
export function looksLikeSecretField(...texts: (string | undefined)[]): boolean {
  for (const raw of texts) {
    if (!raw) continue;
    // split camelCase and snake/kebab/space into words: "apiKey" → "api key"
    const spaced = raw
      .slice(0, 200)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase();
    const words = spaced.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some(w => SECRET_WORDS.has(w))) return true;
    const joined = words.join('');
    if (SECRET_FRAGMENTS.some(f => joined.includes(f))) return true;
  }
  return false;
}

class Problems {
  readonly list: string[] = [];
  private extra = 0;
  add(message: string): void {
    if (this.list.length < BLOCK_LIMITS.errors) this.list.push(message);
    else this.extra += 1;
  }
  done(): string[] {
    return this.extra > 0 ? [...this.list, `…and ${this.extra} more problems`] : this.list;
  }
}

interface Ctx {
  problems: Problems;
  ids: Set<string>;
}

/** Read up to `limit` items of an array (a sparse array of length 1e9 is a loop of `limit`, not 1e9). */
function take(list: unknown[], limit: number): unknown[] {
  const out: unknown[] = [];
  const n = Math.min(list.length, limit);
  for (let i = 0; i < n; i += 1) out.push(list[i]);
  return out;
}

function readId(o: Rec, key: string, ctx: Ctx, at: string): string | null {
  const raw = get(o, key);
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id || id.length > BLOCK_LIMITS.idLength || !ID_PATTERN.test(id)) {
    ctx.problems.add(`${at}: "${key}" must be a short id (letters, digits, - _ . :)`);
    return null;
  }
  if (FORBIDDEN_KEYS.has(id)) {
    ctx.problems.add(`${at}: "${key}" is not allowed`);
    return null;
  }
  return id;
}

function parseText(o: Rec, ctx: Ctx, at: string): AITextBlock | null {
  const raw = get(o, 'markdown') ?? get(o, 'text');
  const markdown =
    typeof raw === 'string' ? multiline(raw, BLOCK_LIMITS.markdownLength).trim() : '';
  if (!markdown) {
    ctx.problems.add(`${at}: "markdown" must be a non-empty string`);
    return null;
  }
  return { type: 'text', markdown };
}

function parseChoice(o: Rec, ctx: Ctx, at: string): AIChoiceBlock | null {
  const id = readId(o, 'id', ctx, at);
  if (!id) return null;
  if (ctx.ids.has(id)) {
    ctx.problems.add(`${at}: duplicate id "${id}"`);
    return null;
  }
  const question = text(get(o, 'question'), BLOCK_LIMITS.questionLength);
  if (!question) {
    ctx.problems.add(`${at}: "question" must be a non-empty string`);
    return null;
  }
  const rawOptions = get(o, 'options');
  if (!Array.isArray(rawOptions)) {
    ctx.problems.add(`${at}: "options" must be an array`);
    return null;
  }
  if (rawOptions.length > BLOCK_LIMITS.choiceOptions.max) {
    ctx.problems.add(
      `${at}: at most ${BLOCK_LIMITS.choiceOptions.max} options; the rest were dropped`
    );
  }
  const seen = new Set<string>();
  const options: AIChoiceOption[] = [];
  for (const item of take(rawOptions, BLOCK_LIMITS.choiceOptions.max)) {
    if (!isRec(item)) continue;
    const rawValue = get(item, 'value');
    const value = text(
      typeof rawValue === 'number' || typeof rawValue === 'boolean' ? String(rawValue) : rawValue,
      BLOCK_LIMITS.labelLength
    );
    if (!value || seen.has(value)) continue;
    const label = text(get(item, 'label'), BLOCK_LIMITS.labelLength) ?? value;
    const description = text(get(item, 'description'), BLOCK_LIMITS.descriptionLength);
    seen.add(value);
    options.push({ value, label, ...(description ? { description } : {}) });
  }
  if (options.length < BLOCK_LIMITS.choiceOptions.min) {
    ctx.problems.add(
      `${at}: a choice needs at least ${BLOCK_LIMITS.choiceOptions.min} valid options`
    );
    return null;
  }
  ctx.ids.add(id);
  return {
    type: 'choice',
    id,
    question,
    options,
    ...(get(o, 'multi') === true ? { multi: true } : {})
  };
}

function parseConfirm(o: Rec, ctx: Ctx, at: string): AIConfirmBlock | null {
  const id = readId(o, 'id', ctx, at);
  if (!id) return null;
  if (ctx.ids.has(id)) {
    ctx.problems.add(`${at}: duplicate id "${id}"`);
    return null;
  }
  const question = text(get(o, 'question'), BLOCK_LIMITS.questionLength);
  if (!question) {
    ctx.problems.add(`${at}: "question" must be a non-empty string`);
    return null;
  }
  const confirmLabel = text(get(o, 'confirmLabel'), 40);
  const cancelLabel = text(get(o, 'cancelLabel'), 40);
  ctx.ids.add(id);
  return {
    type: 'confirm',
    id,
    question,
    ...(confirmLabel ? { confirmLabel } : {}),
    ...(cancelLabel ? { cancelLabel } : {})
  };
}

const FIELD_KINDS: readonly AIFormFieldKind[] = ['text', 'number', 'boolean', 'select', 'textarea'];

function parseField(raw: unknown, ctx: Ctx, at: string, names: Set<string>): AIFormField | null {
  if (!isRec(raw)) {
    ctx.problems.add(`${at}: a field must be an object`);
    return null;
  }
  const rawName = get(raw, 'name');
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (
    !name ||
    name.length > FIELD_NAME_MAX ||
    !FIELD_NAME_PATTERN.test(name) ||
    FORBIDDEN_KEYS.has(name)
  ) {
    ctx.problems.add(`${at}: a field "name" must be a short identifier`);
    return null;
  }
  if (names.has(name)) {
    ctx.problems.add(`${at}: duplicate field "${name}"`);
    return null;
  }
  const label = text(get(raw, 'label'), BLOCK_LIMITS.labelLength) ?? name;
  // Everything the field shows the user counts, not only its name and label: a title, a placeholder, a
  // default and the options' labels can each ask for a password.
  const rawOptionTexts = Array.isArray(get(raw, 'options'))
    ? (get(raw, 'options') as unknown[]).flatMap(item =>
        isRec(item)
          ? [get(item, 'value'), get(item, 'label')].map(v =>
              typeof v === 'string' ? v : undefined
            )
          : [typeof item === 'string' ? item : undefined]
      )
    : [];
  const rawDefaultText = get(raw, 'default');
  if (
    looksLikeSecretField(
      name,
      label,
      ...[get(raw, 'title'), get(raw, 'placeholder'), rawDefaultText].map(v =>
        typeof v === 'string' ? v : undefined
      ),
      ...rawOptionTexts
    )
  ) {
    ctx.problems.add(
      `${at}: field "${name}" was removed: forms do not collect passwords, secrets, tokens or keys (the user enters those in the app)`
    );
    return null;
  }
  const kind = get(raw, 'kind');
  if (typeof kind !== 'string' || !FIELD_KINDS.includes(kind as AIFormFieldKind)) {
    ctx.problems.add(`${at}: field "${name}" has an unknown kind`);
    return null;
  }
  const fieldKind = kind as AIFormFieldKind;
  let options: { value: string; label: string }[] | undefined;
  if (fieldKind === 'select') {
    const rawOptions = get(raw, 'options');
    const found: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    if (Array.isArray(rawOptions)) {
      for (const item of take(rawOptions, BLOCK_LIMITS.selectOptions)) {
        const rawItem = isRec(item) ? get(item, 'value') : item;
        const value = text(
          typeof rawItem === 'number' ? String(rawItem) : rawItem,
          BLOCK_LIMITS.labelLength
        );
        if (!value || seen.has(value)) continue;
        seen.add(value);
        found.push({
          value,
          label:
            (isRec(item) ? text(get(item, 'label'), BLOCK_LIMITS.labelLength) : undefined) ?? value
        });
      }
    }
    if (found.length === 0) {
      ctx.problems.add(`${at}: select field "${name}" needs options`);
      return null;
    }
    options = found;
  }
  const rawDefault = get(raw, 'default');
  let fieldDefault: string | number | boolean | undefined;
  if ((fieldKind === 'text' || fieldKind === 'textarea') && typeof rawDefault === 'string') {
    fieldDefault = multiline(rawDefault, BLOCK_LIMITS.fieldTextLength);
  } else if (fieldKind === 'number') {
    const n = typeof rawDefault === 'string' && rawDefault.trim() ? Number(rawDefault) : rawDefault;
    if (typeof n === 'number' && Number.isFinite(n)) fieldDefault = n;
  } else if (fieldKind === 'boolean' && typeof rawDefault === 'boolean') {
    fieldDefault = rawDefault;
  } else if (fieldKind === 'select' && typeof rawDefault === 'string') {
    if (options?.some(o => o.value === rawDefault)) fieldDefault = rawDefault;
  }
  const placeholder = text(get(raw, 'placeholder'), BLOCK_LIMITS.labelLength);
  names.add(name);
  return {
    name,
    label,
    kind: fieldKind,
    ...(get(raw, 'required') === true ? { required: true } : {}),
    ...(options ? { options } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(fieldDefault !== undefined ? { default: fieldDefault } : {})
  };
}

function parseForm(o: Rec, ctx: Ctx, at: string): AIFormBlock | null {
  const id = readId(o, 'id', ctx, at);
  if (!id) return null;
  if (ctx.ids.has(id)) {
    ctx.problems.add(`${at}: duplicate id "${id}"`);
    return null;
  }
  const rawFields = get(o, 'fields');
  if (!Array.isArray(rawFields)) {
    ctx.problems.add(`${at}: "fields" must be an array`);
    return null;
  }
  if (rawFields.length > BLOCK_LIMITS.formFields.max) {
    ctx.problems.add(`${at}: at most ${BLOCK_LIMITS.formFields.max} fields; the rest were dropped`);
  }
  const formTitle = text(get(o, 'title'), BLOCK_LIMITS.titleLength);
  if (looksLikeSecretField(formTitle)) {
    ctx.problems.add(
      `${at}: the form was removed: its title asks for a password, secret, token or key (the user enters those in the app)`
    );
    return null;
  }
  const names = new Set<string>();
  const fields: AIFormField[] = [];
  for (const raw of take(rawFields, BLOCK_LIMITS.formFields.max)) {
    const field = parseField(raw, ctx, at, names);
    if (field) fields.push(field);
  }
  if (fields.length < BLOCK_LIMITS.formFields.min) {
    ctx.problems.add(`${at}: a form needs at least one valid field`);
    return null;
  }
  const title = text(get(o, 'title'), BLOCK_LIMITS.titleLength);
  const submitLabel = text(get(o, 'submitLabel'), 40);
  ctx.ids.add(id);
  return {
    type: 'form',
    id,
    ...(title ? { title } : {}),
    fields,
    ...(submitLabel ? { submitLabel } : {})
  };
}

function cell(v: unknown): AITableCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return line(v, BLOCK_LIMITS.tableCellLength);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  try {
    return line(JSON.stringify(v) ?? '', BLOCK_LIMITS.tableCellLength);
  } catch {
    return null;
  }
}

function parseTable(o: Rec, ctx: Ctx, at: string): AITableBlock | null {
  const rawColumns = get(o, 'columns');
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    ctx.problems.add(`${at}: "columns" must be a non-empty array of strings`);
    return null;
  }
  if (rawColumns.length > BLOCK_LIMITS.tableColumns) {
    ctx.problems.add(`${at}: at most ${BLOCK_LIMITS.tableColumns} columns; the rest were dropped`);
  }
  const columns = take(rawColumns, BLOCK_LIMITS.tableColumns).map(
    (c, i) =>
      text(typeof c === 'number' ? String(c) : c, BLOCK_LIMITS.labelLength) ?? `Column ${i + 1}`
  );
  const rawRows = get(o, 'rows');
  if (!Array.isArray(rawRows)) {
    ctx.problems.add(`${at}: "rows" must be an array of arrays`);
    return null;
  }
  if (rawRows.length > BLOCK_LIMITS.tableRows) {
    ctx.problems.add(`${at}: at most ${BLOCK_LIMITS.tableRows} rows; the rest were dropped`);
  }
  const rows: AITableCell[][] = [];
  let skipped = 0;
  for (const raw of take(rawRows, BLOCK_LIMITS.tableRows)) {
    if (!Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const row: AITableCell[] = [];
    for (let i = 0; i < columns.length; i += 1) row.push(i < raw.length ? cell(raw[i]) : null);
    rows.push(row);
  }
  if (skipped > 0) ctx.problems.add(`${at}: ${skipped} row(s) were not arrays and were dropped`);
  const title = text(get(o, 'title'), BLOCK_LIMITS.titleLength);
  const note = text(get(o, 'note'), BLOCK_LIMITS.noteLength);
  return { type: 'table', ...(title ? { title } : {}), columns, rows, ...(note ? { note } : {}) };
}

const CHART_KINDS: readonly AIChartKind[] = ['bar', 'line', 'pie'];

function parseChart(o: Rec, ctx: Ctx, at: string): AIChartBlock | null {
  const kind = get(o, 'kind');
  if (typeof kind !== 'string' || !CHART_KINDS.includes(kind as AIChartKind)) {
    ctx.problems.add(`${at}: "kind" must be bar, line or pie`);
    return null;
  }
  const rawCategories = get(o, 'categories');
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
    ctx.problems.add(`${at}: "categories" must be a non-empty array`);
    return null;
  }
  if (rawCategories.length > BLOCK_LIMITS.chartCategories) {
    ctx.problems.add(
      `${at}: at most ${BLOCK_LIMITS.chartCategories} categories; the rest were dropped`
    );
  }
  const categories = take(rawCategories, BLOCK_LIMITS.chartCategories).map(
    (c, i) => text(typeof c === 'number' ? String(c) : c, 80) ?? `#${i + 1}`
  );
  const rawSeries = get(o, 'series');
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) {
    ctx.problems.add(`${at}: "series" must be a non-empty array`);
    return null;
  }
  if (rawSeries.length > BLOCK_LIMITS.chartSeries) {
    ctx.problems.add(`${at}: at most ${BLOCK_LIMITS.chartSeries} series; the rest were dropped`);
  }
  const series: { name: string; values: number[] }[] = [];
  for (const [i, raw] of take(rawSeries, BLOCK_LIMITS.chartSeries).entries()) {
    if (!isRec(raw)) continue;
    const name = text(get(raw, 'name'), 60) ?? `Series ${i + 1}`;
    const rawValues = get(raw, 'values');
    if (!Array.isArray(rawValues) || rawValues.length < categories.length) {
      ctx.problems.add(`${at}: series "${name}" needs one number per category`);
      continue;
    }
    const values: number[] = [];
    let ok = true;
    for (const v of take(rawValues, categories.length)) {
      const n = typeof v === 'string' && v.trim() ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        ok = false;
        break;
      }
      values.push(n);
    }
    if (!ok) {
      ctx.problems.add(`${at}: series "${name}" has a value that is not a finite number`);
      continue;
    }
    series.push({ name, values });
  }
  if (series.length === 0) {
    ctx.problems.add(`${at}: a chart needs at least one valid series`);
    return null;
  }
  const title = text(get(o, 'title'), BLOCK_LIMITS.titleLength);
  return {
    type: 'chart',
    ...(title ? { title } : {}),
    kind: kind as AIChartKind,
    categories,
    series
  };
}

const PLAN_STATUSES: readonly AIPlanStepStatus[] = [
  'pending',
  'running',
  'done',
  'failed',
  'skipped'
];

function parsePlan(o: Rec, ctx: Ctx, at: string): AIPlanBlock | null {
  const rawSteps = get(o, 'steps');
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    ctx.problems.add(`${at}: "steps" must be a non-empty array`);
    return null;
  }
  if (rawSteps.length > BLOCK_LIMITS.planSteps) {
    ctx.problems.add(`${at}: at most ${BLOCK_LIMITS.planSteps} steps; the rest were dropped`);
  }
  const seen = new Set<string>();
  const steps: AIPlanStep[] = [];
  for (const raw of take(rawSteps, BLOCK_LIMITS.planSteps)) {
    if (!isRec(raw)) continue;
    const id = readId(raw, 'id', ctx, `${at} step`);
    if (!id) continue;
    if (seen.has(id)) {
      ctx.problems.add(`${at}: duplicate step id "${id}"`);
      continue;
    }
    const title = text(get(raw, 'title'), BLOCK_LIMITS.labelLength);
    const status = get(raw, 'status');
    if (
      !title ||
      typeof status !== 'string' ||
      !PLAN_STATUSES.includes(status as AIPlanStepStatus)
    ) {
      ctx.problems.add(`${at}: step "${id}" needs a title and a status`);
      continue;
    }
    const note = text(get(raw, 'note'), BLOCK_LIMITS.noteLength);
    seen.add(id);
    steps.push({ id, title, status: status as AIPlanStepStatus, ...(note ? { note } : {}) });
  }
  if (steps.length === 0) {
    ctx.problems.add(`${at}: a plan needs at least one valid step`);
    return null;
  }
  return { type: 'plan', steps };
}

const DIFF_LANGUAGES: readonly AIDiffLanguage[] = ['sql', 'yaml', 'text'];

function parseDiff(o: Rec, ctx: Ctx, at: string): AIDiffBlock | null {
  const before = get(o, 'before');
  const after = get(o, 'after');
  if (typeof before !== 'string' || typeof after !== 'string') {
    ctx.problems.add(`${at}: "before" and "after" must be strings`);
    return null;
  }
  const title = text(get(o, 'title'), BLOCK_LIMITS.titleLength);
  const language = get(o, 'language');
  return {
    type: 'diff',
    ...(title ? { title } : {}),
    before: multiline(before, BLOCK_LIMITS.diffLength),
    after: multiline(after, BLOCK_LIMITS.diffLength),
    ...(typeof language === 'string' && DIFF_LANGUAGES.includes(language as AIDiffLanguage)
      ? { language: language as AIDiffLanguage }
      : {})
  };
}

/** A JSON-safe copy of an action: bounded depth, size and string length; forbidden keys dropped. */
function cleanAction(value: unknown, depth: number, budget: { nodes: number }): unknown {
  budget.nodes -= 1;
  if (budget.nodes < 0) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return multiline(value, BLOCK_LIMITS.actionStringLength);
  if (depth >= BLOCK_LIMITS.actionDepth) return undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of take(value, 50)) {
      const copy = cleanAction(item, depth + 1, budget);
      if (copy !== undefined) out.push(copy);
    }
    return out;
  }
  if (isRec(value)) {
    const out: Rec = {};
    let kept = 0;
    for (const key of Object.keys(value)) {
      if (kept >= 30) break;
      if (FORBIDDEN_KEYS.has(key) || key.length > 60) continue;
      const copy = cleanAction(value[key], depth + 1, budget);
      if (copy === undefined) continue;
      out[key] = copy;
      kept += 1;
    }
    return out;
  }
  return undefined;
}

function parseOpen(o: Rec, ctx: Ctx, at: string): AIOpenBlock | null {
  const label = text(get(o, 'label'), 60);
  if (!label) {
    ctx.problems.add(`${at}: "label" must be a non-empty string`);
    return null;
  }
  const rawAction = get(o, 'action');
  const action = isRec(rawAction)
    ? cleanAction(rawAction, 0, { nodes: BLOCK_LIMITS.actionNodes })
    : undefined;
  if (!isRec(action) || typeof action.type !== 'string' || !action.type.trim()) {
    ctx.problems.add(`${at}: "action" must be an object with a string "type"`);
    return null;
  }
  return { type: 'open', label, action };
}

function parseBlock(value: unknown, ctx: Ctx, index: number): AIBlock | null {
  if (!isRec(value)) {
    ctx.problems.add(`block ${index + 1}: not an object`);
    return null;
  }
  const type = get(value, 'type');
  if (typeof type !== 'string' || !BLOCK_TYPES.includes(type as AIBlockType)) {
    ctx.problems.add(
      `block ${index + 1}: unknown type ${typeof type === 'string' ? `"${line(type, 30)}"` : '(missing)'}`
    );
    return null;
  }
  const at = `block ${index + 1} (${type})`;
  switch (type as AIBlockType) {
    case 'text':
      return parseText(value, ctx, at);
    case 'choice':
      return parseChoice(value, ctx, at);
    case 'confirm':
      return parseConfirm(value, ctx, at);
    case 'form':
      return parseForm(value, ctx, at);
    case 'table':
      return parseTable(value, ctx, at);
    case 'chart':
      return parseChart(value, ctx, at);
    case 'plan':
      return parsePlan(value, ctx, at);
    case 'diff':
      return parseDiff(value, ctx, at);
    case 'open':
      return parseOpen(value, ctx, at);
  }
}

/**
 * Check what the model sent as blocks. Tolerant: an unknown type or a malformed block is dropped
 * with a line saying why (the model reads it and can resend), the rest is kept. Limits are enforced,
 * long strings are cut, duplicate ids are refused, and the function never throws.
 */
export function parseBlocks(raw: unknown): { blocks: AIBlock[]; errors: string[] } {
  const ctx: Ctx = { problems: new Problems(), ids: new Set() };
  const blocks: AIBlock[] = [];
  try {
    let value = raw;
    if (typeof value === 'string') {
      if (value.length > BLOCK_LIMITS.rawJsonLength) {
        ctx.problems.add('blocks: the JSON text is too long');
        return { blocks, errors: ctx.problems.done() };
      }
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        ctx.problems.add('blocks: not valid JSON');
        return { blocks, errors: ctx.problems.done() };
      }
    }
    let list: unknown[] | null = null;
    if (Array.isArray(value)) list = value;
    else if (isRec(value) && Array.isArray(get(value, 'blocks')))
      list = get(value, 'blocks') as unknown[];
    else if (isRec(value) && typeof get(value, 'type') === 'string') list = [value];
    if (!list) {
      ctx.problems.add('blocks: expected an array of blocks');
      return { blocks, errors: ctx.problems.done() };
    }
    if (list.length > BLOCK_LIMITS.blocks) {
      ctx.problems.add(`blocks: at most ${BLOCK_LIMITS.blocks} blocks; the rest were dropped`);
    }
    for (const [index, item] of take(list, BLOCK_LIMITS.blocks).entries()) {
      try {
        const block = parseBlock(item, ctx, index);
        if (block) blocks.push(block);
      } catch {
        ctx.problems.add(`block ${index + 1}: could not be read`);
      }
    }
  } catch {
    ctx.problems.add('blocks: could not be read');
  }
  return { blocks, errors: ctx.problems.done() };
}
