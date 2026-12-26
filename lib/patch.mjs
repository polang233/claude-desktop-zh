import fs from 'node:fs';
import path from 'node:path';
import { filesBelow, LOCALES, localeValue, sha256 } from './common.mjs';
import { readAsar } from './asar.mjs';
import { parseCatalog } from './catalogs.mjs';
import jsTokens from './vendor/js-tokens.mjs';

const ARRAY = /\[(?:"[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*",?){3,}\]/g;
const NAMES = '{"en-US":{name:"English (United States)",localName:"English (United States)"},';
const ASAR = 'ion-dist.asar';
const DIRECTORY = 'ion-dist';

function hasFrontend(resources) {
  return fs.existsSync(path.join(resources, DIRECTORY, 'i18n', 'en-US.json'))
    || fs.existsSync(path.join(resources, ASAR));
}
export function resourcesAt(source) {
  const root = path.resolve(source);
  const candidates = [path.join(root, 'resources'), path.join(root, 'Contents', 'Resources'), root];
  const resources = candidates.find(hasFrontend);
  if (!resources) throw new Error('No external ion-dist frontend found. This build layout is unsupported.');
  return resources;
}
export function frontendLayout(resources) {
  if (fs.existsSync(path.join(resources, DIRECTORY, 'i18n', 'en-US.json'))) return { kind: 'directory', path: path.join(resources, DIRECTORY) };
  if (fs.existsSync(path.join(resources, ASAR))) return { kind: 'asar', path: path.join(resources, ASAR) };
  throw new Error('No external ion-dist frontend found. This build layout is unsupported.');
}
export function readFrontendFile(resources, relative) {
  const layout = frontendLayout(resources);
  if (layout.kind === 'directory') return fs.readFileSync(path.join(resources, relative));
  const inside = relative.replaceAll('\\', '/').replace(/^ion-dist\//, '');
  const archive = readAsar(layout.path);
  try { return archive.read(inside); }
  finally { archive.close(); }
}
export function frontendFiles(resources, prefix, extension) {
  const layout = frontendLayout(resources);
  if (layout.kind === 'directory') {
    return filesBelow(path.join(resources, DIRECTORY, prefix))
      .filter(file => file.endsWith(extension))
      .map(file => ({ file, relative: path.relative(resources, file), text: fs.readFileSync(file, 'utf8') }));
  }
  const archive = readAsar(layout.path);
  try {
    return archive.list(prefix)
      .filter(entry => entry.path.endsWith(extension))
      .map(entry => ({ file: null, relative: path.posix.join(DIRECTORY, entry.path), text: archive.read(entry.path).toString('utf8') }));
  } finally {
    archive.close();
  }
}
// New packed frontends keep the base English messages in JS. Only accept
// literal text associated with an ID in a shipped, independent resource.
// Never evaluate a bundle or guess English placeholders from a translation.
function embeddedEnglish(archive) {
  const reference = archive.list('i18n').find(entry => /^i18n\/[a-z]{2}-[A-Z]{2}\.json$/.test(entry.path));
  if (!reference) throw new Error('Unsupported embedded English catalog: no base message index.');
  const index = parseCatalog(archive.read(reference.path));
  const messages = Object.create(null), conflicts = new Set();
  function add(id, literal) {
    if (!Object.hasOwn(index, id) || conflicts.has(id) || !literal?.startsWith('"')) return;
    let value;
    try { value = JSON.parse(literal); } catch { return; }
    if (Object.hasOwn(messages, id) && messages[id] !== value) {
      conflicts.add(id);
      delete messages[id];
    } else messages[id] = value;
  }
  for (const { path: file } of archive.list('assets')) {
    if (!file.endsWith('.js')) continue;
    const text = archive.read(file).toString('utf8');
    if (!/"[A-Za-z0-9+/]{10}"/.test(text)) continue;
    // Only recognize adjacent literals in the minified call and descriptor
    // forms. Tokens keep comments, templates and quoted source out of matches.
    const previous = [], delimiters = [];
    for (const token of jsTokens(text)) {
      // Only pair arguments inside parentheses. An array may contain a
      // genuine nested call, so track the innermost delimiter.
      if (token.type === 'Punctuator') {
        if (['(', '[', '{'].includes(token.value)) delimiters.push(token.value);
        else if ([')', ']', '}'].includes(token.value)) delimiters.pop();
      }
      if (token.type === 'StringLiteral' && token.closed && token.value.startsWith('"')) {
        if (delimiters.at(-1) === '(' && previous.at(-1) === ',') add(token.value.slice(1, -1), previous.at(-2));
        if (previous.length === 6 && previous[1] === ':' && previous[3] === ',' && previous[5] === ':') {
          const [key, , literal, , next] = previous;
          if (key === 'id' && next === 'defaultMessage' && literal.startsWith('"')) add(literal.slice(1, -1), token.value);
          if (key === 'defaultMessage' && next === 'id') add(token.value.slice(1, -1), literal);
        }
      }
      if (previous.length === 6) previous.shift();
      previous.push(token.value);
    }
  }
  if (Object.keys(messages).length < Math.max(1000, Object.keys(index).length * 0.9)) {
    throw new Error('Unsupported embedded English catalog: insufficient unambiguous defaults.');
  }
  return messages;
}

function baseEnglish(resources, layout) {
  if (layout.kind === 'directory') return parseCatalog(readFrontendFile(resources, 'ion-dist/i18n/en-US.json'));
  const archive = readAsar(layout.path);
  try {
    return archive.entries.has('i18n/en-US.json')
      ? parseCatalog(archive.read('i18n/en-US.json'))
      : embeddedEnglish(archive);
  } finally { archive.close(); }
}

export function inspectFrontend(source, overrides = new Map()) {
  const resources = resourcesAt(source);
  const layout = frontendLayout(resources);
  const english = baseEnglish(resources, layout);
  const dynamicEnglish = JSON.parse(readFrontendFile(resources, 'ion-dist/i18n/dynamic/en-US.json').toString('utf8'));
  let targets, targetError;
  try { targets = discoverPatchTargets(resources, overrides); }
  catch (error) { targetError = error.message; }
  return {
    source: path.resolve(source),
    resources,
    platform: resources.includes(path.sep + 'Contents' + path.sep) ? 'macos' : 'windows',
    frontend: layout.kind,
    runtimeOnly: layout.kind === 'asar',
    english,
    dynamicEnglish,
    targets,
    targetError,
    asarSHA256: fs.existsSync(path.join(resources, 'app.asar')) ? sha256(fs.readFileSync(path.join(resources, 'app.asar'))) : null
  };
}
export function discoverPatchTargets(resources, overrides = new Map()) {
  const js = frontendFiles(resources, 'assets', '.js')
    .map(file => ({ ...file, text: overrides.get(file.relative) ?? file.text }));
  const runtimes = js.filter(x => x.text.includes('"spa:locale"') && x.text.includes('meta[name="i18n-catalogs"]'));
  const selectors = js.filter(x => x.text.includes(NAMES));
  if (runtimes.length !== 1 || selectors.length !== 1) throw new Error(`Unsupported frontend: expected one locale runtime and one selector, found ${runtimes.length}/${selectors.length}. No changes applied.`);
  return { runtime: runtimes[0], selector: selectors[0] };
}
export function patchRuntime(source, locale, locales) {
  localeValue(locale);
  if (!locales.includes(locale) || locales.some(l => !LOCALES.includes(l))) throw new Error('Selected catalog is unavailable.');
  let arrays = 0;
  let result = source.replace(ARRAY, text => {
    const names = JSON.parse(text);
    if (!names.includes('en-US') || !names.includes('pt-BR') || !names.includes('id-ID')) return text;
    arrays++;
    return JSON.stringify([...new Set([...names, ...locales])]);
  });
  if (arrays !== 2) throw new Error(`Language-array anchors changed: ${arrays}, expected 2.`);
  const listing = /function ([$\w]+)\(\)\{let e=\[\];try\{if\(typeof document<"u"\)\{let t=document\.querySelector\('meta\[name="i18n-catalogs"\]'\)/g;
  const listMatches = [...result.matchAll(listing)];
  if (listMatches.length !== 1) throw new Error('Catalog-list anchor changed.');
  const name = listMatches[0][1];
  const declaration = `function ${name}(){let e=[];`;
  result = result.replace(declaration, `function ${name}(){let e=${JSON.stringify(locales.map(l => [l, '3pzh', '3pzh']))};`);
  const loader = new RegExp('function ([$\\w]+)\\(e\\)\\{for\\(let\\[t,n,r\\]of ' + name.replace(/[$]/g, '\\$&') + '\\(\\)\\)if\\(t===e\\)return\\{base:');
  const match = result.match(loader);
  if (!match) throw new Error('Catalog-loader anchor changed.');
  const start = `function ${match[1]}(e){`;
  const routes = locales.map(l => `if(e===${JSON.stringify(l)})return{base:${JSON.stringify('/i18n/' + l + '.json')},dynamic:${JSON.stringify('/i18n/dynamic/' + l + '.json')}};`).join('');
  result = result.replace(start, start + routes);
  // Runs before this module's language initialization, in the copied local frontend.
  return `/* claude-desktop-3p-zh */try{localStorage.setItem("spa:locale",${JSON.stringify(locale)});localStorage.setItem("spa:locale-source","user_choice")}catch{};` + result;
}
export function patchSelector(source, locales) {
  if (source.split(NAMES).length - 1 !== 1) throw new Error('Language-name anchor changed.');
  const labels = locales.map(l => JSON.stringify(l) + ':' + JSON.stringify({ name: l === 'zh-Hans' ? 'Chinese (Simplified)' : 'Chinese (Traditional)', localName: l === 'zh-Hans' ? '中文（简体）' : '中文（繁體）' }) + ',').join('');
  return source.replace(NAMES, '{' + labels + NAMES.slice(1));
}
export function buildPatch(resources, locale, catalogs, overrides = new Map()) {
  const locales = Object.keys(catalogs), targets = discoverPatchTargets(resources, overrides);
  const result = new Map([
    [targets.runtime.relative, Buffer.from(patchRuntime(targets.runtime.text, locale, locales))],
    [targets.selector.relative, Buffer.from(patchSelector(targets.selector.text, locales))],
  ]);
  for (const [language, catalog] of Object.entries(catalogs)) {
    result.set(path.join('ion-dist', 'i18n', language + '.json'), Buffer.from(JSON.stringify(catalog.base.messages)));
    result.set(path.join('ion-dist', 'i18n', 'dynamic', language + '.json'), Buffer.from(JSON.stringify(catalog.dynamic.messages)));
  }
  return result;
}
