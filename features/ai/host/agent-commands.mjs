const string = (maxLength = 8192, minLength = 1) => ({ type: 'string', minLength, maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const choice = (...values) => ({ type: 'string', enum: values });
const boolean = { type: 'boolean' };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const ref = { ...string(24), pattern: '^(ref_|@?e)[0-9]+$' };
const tab = { ...string(24), pattern: '^t[0-9]+$' };
const url = { ...string(), pattern: '^[hH][tT][tT][pP][sS]?://[^\\s]+$' };
const cursor = { anyOf: [string(), integer(0, Number.MAX_SAFE_INTEGER)] };
const text = string(500000, 0);
const coordinate = { type: 'number', minimum: 0, maximum: 100000 };
const target = { ref, x: coordinate, y: coordinate };
const scalar = { anyOf: [text, { type: 'number' }, boolean] };
const commands = Object.create(null);
function add(name, description, positional = [], properties = {}, required = [], alternatives) {
  const params = object(properties, required);
  if (alternatives) params.oneOf = alternatives.map(keys => ({ required: keys }));
  if (properties.x) params.dependentRequired = { x: ['y'], y: ['x'] };
  const usage = [name, ...positional.map(key => required.includes(key) ? '<'+key+'>' : '['+key+']')].join(' ');
  commands[name] = { name, description, params, positional, usage };
}
const page = (name, description, positional, properties, ...rest) =>
  add(name, description, positional, { tab, ...properties }, ...rest);

add('status', 'Show the grant, current tab and owned tabs.');
add('tabs', 'List owned tab IDs, titles and URLs.');
add('new-tab', 'Open a background tab unless foreground is set.', ['url'], { url, foreground: boolean });
add('claim-tab', 'Ask the user to choose an existing tab to share for this session.');
add('switch-tab', 'Select an owned tab without focusing its window.', ['tab'], { tab }, ['tab']);
add('close-tab', 'Close an owned tab.', ['tab'], { tab }, ['tab']);
page('navigate', 'Load an HTTP(S) URL or go back, forward or reload, then read.', ['url'],
  { url: { anyOf: [url, choice('back', 'forward', 'reload')] } }, ['url']);
page('read-page', 'Read interactive refs and changes. Use full for an entire snapshot.', ['ref'],
  { filter: choice('interactive', 'all'), ref, depth: integer(0, 100), cursor, full: boolean });
page('find', 'Find up to 20 matching elements.', ['query'], { query: string() }, ['query']);
page('get-page-text', 'Read visible untrusted page text. Continue with cursor.', [], { cursor });
page('table', 'Extract visible HTML table rows as JSON, or CSV with spreadsheet formula protection. Index starts at 1.',
  ['index'], { index: integer(1, 100), csv: boolean });
page('download-text', 'Download a public text or CSV attachment to memory from a same-origin download link (64 KiB max).', ['ref'], { ref }, ['ref']);
const targets = [['ref'], ['x', 'y']];
page('click', 'Click by ref, unique exact control name (use for dynamic lists), or viewport x and y.', ['ref'], {
  ...target, name: string(512), button: choice('left', 'middle', 'right'), count: integer(1, 3),
  modifiers: { type: 'array', maxItems: 4, items: choice('alt', 'ctrl', 'meta', 'shift') },
}, [], [...targets, ['name']]);
page('drag', 'Drag one visible ref onto another in this tab.', ['ref', 'to'], { ref, to: ref }, ['ref', 'to']);
page('dialog', 'Answer an open alert or confirm. Accept only with user authorization.', ['action'],
  { action: choice('accept', 'dismiss') }, ['action']);
page('hover', 'Move the pointer to a ref or viewport x and y.', ['ref'], target, [], targets);
page('type', 'Type at focus or replace a field by ref. Set append to keep existing text.',
  ['text'], { text, ref, append: boolean }, ['text']);
page('form-input', 'Set a field, checkbox or select. Use an array for multiple options.', ['ref', 'value'],
  { ref, value: { anyOf: [...scalar.anyOf, { type: 'array', maxItems: 1000, items: scalar }] } }, ['ref', 'value']);
page('key', 'Send keys such as Enter, ctrl+a or Tab Tab.', ['keys'], { keys: string(512), repeat: integer(1, 100) }, ['keys']);
page('scroll', 'Scroll the page or a referenced container.', ['direction', 'amount'],
  { direction: choice('up', 'down', 'left', 'right'), amount: integer(1, 100000), ref }, ['direction']);
page('scroll-to', 'Bring a ref into view.', ['ref'], { ref }, ['ref']);
page('wait-for', 'Wait for text, a ref, URL or idle for up to 30000 ms.', ['text'],
  { text: string(), ref, url: string(), idle: { const: true }, timeout: integer(1, 30000) },
  [], [['text'], ['ref'], ['url'], ['idle']]);
page('screenshot', 'Save a masked PNG of the viewport, full page or ref.', ['path'], { ref, full: boolean, path: string(4096) });
page('handoff', 'Ask the user to take over and wait for Done or Cancel.', ['reason'], { reason: string(512), message: string() }, ['reason']);
const steps = Object.values(commands).filter(command => command.name !== 'claim-tab').map(command =>
  object({ method: { const: command.name }, params: command.params }, ['method', 'params']));
add('batch', 'Run up to 50 steps in one session, stopping on failure.', ['steps'],
  { steps: { type: 'array', minItems: 1, maxItems: 50, items: { oneOf: steps } } }, ['steps']);
add('methods', 'List commands with their parameter schemas.');
add('close-session', 'End this session and release its tabs.');
export { commands };
export const methodsDocument = () => Object.values(commands);

function check(schema, value, path) {
  if (schema.anyOf) {
    const errors = schema.anyOf.map(option => check(option, value, path));
    return errors.every(Boolean) ? errors.join(' or ') : undefined;
  }
  if ('const' in schema && value !== schema.const) return path+' must be '+schema.const;
  if (schema.enum && !schema.enum.includes(value)) return path+' must be one of '+schema.enum.join(', ');
  switch (schema.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return path+' must be an object';
      for (const key of schema.required) if (!Object.hasOwn(value, key)) return path+' requires '+key;
      for (const [key, item] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) return path+' has unknown parameter '+key;
        const error = check(schema.properties[key], item, path+'.'+key);
        if (error) return error;
      }
      if (schema.oneOf) {
        const matches = schema.oneOf.filter(({ required }) => required.every(key => Object.hasOwn(value, key)));
        if (matches.length !== 1 || (schema.dependentRequired && ('x' in value) !== ('y' in value)))
          return path+' requires exactly one of '+schema.oneOf.map(s => s.required.join(' and ')).join(', ');
      }
      break;
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > schema.maxItems)
        return path+' must contain '+(schema.minItems ?? 0)+' to '+schema.maxItems+' items';
      for (const [index, item] of value.entries()) {
        const key = path+'['+index+']';
        const rule = schema.items.oneOf?.find(s => s.properties.method.const === item?.method) ?? schema.items;
        if (!rule.type && !rule.anyOf) return key+' requires a known, non-batch browser method';
        const error = check(rule, item, key);
        if (error) return error;
      }
      break;
    case 'string':
      if (typeof value !== 'string' || value.length < schema.minLength || value.length > schema.maxLength)
        return path+' must be a string of '+schema.minLength+' to '+schema.maxLength+' characters';
      if (schema.pattern && !new RegExp(schema.pattern).test(value))
        return path+(schema === url ? ' requires an HTTP(S) URL' :
          schema === ref ? ' requires a ref like ref_1, e1 or @e1' : ' requires a tab like t3');
      if (schema === url && !URL.canParse(value)) return path+' requires a valid HTTP(S) URL';
      break;
    case 'integer':
    case 'number':
      if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))
          || value < schema.minimum || value > schema.maximum)
        return path+' must be a finite '+schema.type+(schema.minimum == null ? '' : ' from '+schema.minimum+' to '+schema.maximum);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return path+' must be true or false';
  }
}

// Normalize only after the entire request passes, including all batch steps.
export function validate(name, params) {
  if (typeof name !== 'string' || !commands[name]) return 'Unknown method. Run breezer methods.';
  const error = check(commands[name].params, params, name);
  if (error) return error;
  for (const item of name === 'batch' ? params.steps.map(step => step.params) : [params]) {
    if (item.ref) item.ref = item.ref.replace(/^@?e/, 'ref_');
    if (item.to) item.to = item.to.replace(/^@?e/, 'ref_');
  }
}
