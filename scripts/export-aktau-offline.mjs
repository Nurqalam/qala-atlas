/** Standalone, read-only review of the same React scene and public evidence. No server or API. */
import { build, transform } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2] || '/workspace/outputs/qala-atlas-v0.11-review.html';
const sourcePaths = ['city.json', 'green-plaza-8.json', 'city-guide.json', 'places.json'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = sourcePaths.map(name => readFileSync(resolve(root, 'public/data/aktau', name)));
const [city, originalDossier, originalGuide, places] = raw.map(bytes => JSON.parse(bytes));
const dossier = structuredClone(originalDossier), guide = structuredClone(originalGuide);
const embedded = [];
const mime = { '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

function validateUrls(value, key = '') {
  if (Array.isArray(value)) { value.forEach(item => validateUrls(item)); return; }
  if (value && typeof value === 'object') { for (const [k, item] of Object.entries(value)) validateUrls(item, k); return; }
  if (typeof value !== 'string' || !/(?:url|localPath)$/i.test(key)) return;
  if (value.startsWith('/data/aktau/')) return;
  const url = new URL(value);
  assert.equal(url.protocol, 'https:', `Non-HTTPS original: ${value}`);
  assert(!url.username && !url.password, 'Credentials must not appear in source URLs');
}
for (const value of [city, dossier, guide, places]) validateUrls(value);

function inlineAsset(path, expectedSha256) {
  assert(/^\/data\/aktau\/evidence\/[a-z0-9][a-z0-9._-]*$/i.test(path), `Unexpected local asset ${path}`);
  const local = resolve(root, 'public' + path), bytes = readFileSync(local), ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  assert(mime[ext], `Unsupported embedded asset: ${ext}`);
  const hash = sha(bytes); if (expectedSha256) assert.equal(hash, expectedSha256);
  embedded.push({ source: path, file: basename(path), bytes: bytes.length, sha256: hash, mime: mime[ext] });
  return `data:${mime[ext]};base64,${bytes.toString('base64')}`;
}
const downloads = {
  '/data/aktau/green-plaza-8.json': { uri: `data:application/json;charset=utf-8,${encodeURIComponent(raw[1].toString('utf8'))}`, name: 'aktau-green-plaza-8-passport.json' },
};
if (dossier.photo) dossier.photo.url = inlineAsset(dossier.photo.url);
for (const document of [...dossier.documents, ...guide.documents]) if (document.localPath) {
  const originalPath = document.localPath;
  document.localPath = inlineAsset(originalPath, document.sha256);
  downloads[originalPath] = { uri: document.localPath, name: basename(originalPath) };
}
assert.equal(embedded.filter(item => !item.mime.startsWith('image/')).length, 5, 'Expected five local document copies');
const payload = { city, dossier, guide, places, downloads };

const compiled = await build({
  absWorkingDir: root, entryPoints: ['offline/atlas.tsx'], outdir: 'offline-build',
  bundle: true, write: false, format: 'iife', platform: 'browser', target: ['es2022'],
  minify: true, charset: 'ascii', legalComments: 'inline', metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
});
const javascript = compiled.outputFiles.find(file => file.path.endsWith('.js'))?.text;
assert(javascript, 'Missing offline JavaScript bundle');
const styleInputs = ['app/globals.css', 'components/aktau-explorer.css', 'components/aktau-evidence.css'];
const baseCss = styleInputs.map(path => readFileSync(resolve(root, path), 'utf8').replace(/@import\s+["']tailwindcss["'];?/g, '').replace(/@source\s+not\s+["'][^"']+["'];?/g, '')).join('\n');
const generatedCss = compiled.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
const css = (await transform(baseCss + '\n' + generatedCss, { loader: 'css', minify: true, charset: 'ascii', logLevel: 'silent' })).code;
assert(!/@import\b/i.test(css), 'The standalone stylesheet must not import external CSS');
assert(!/url\(\s*["']?https?:/i.test(css), 'The standalone stylesheet must not load web assets');
assert(!Object.keys(compiled.metafile.inputs).some(path => /(?:CityApp|AktauExplorer|app\/api|lib\/(?:db|auth|storage))/.test(path)), 'Server application code must not enter offline review');
assert(!/\/api\/(?:workspace|geo|entities|documents|uploads)\b/.test(javascript), 'No server API endpoints in offline script');
const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const safeScript = javascript.replace(/<script/gi, '<\\x73cript').replace(/<\/script/gi, '<\\/script').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
new Script(safeScript, { filename: 'qala-atlas-v0.11-review.inline.js' });
assert(!/\bimport\s*\(/.test(safeScript), 'No runtime module fetches in standalone JavaScript');
assert(!/(?:globalThis|window)\.fetch\s*=/.test(safeScript), 'Do not override browser fetch');
const safeCss = css.replace(/<\/style/gi, '<\\/style');
const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<title>QALA Atlas — Актау · автономный просмотр 0.11</title><style>${safeCss}</style></head>
<body><div id="root"><div style="padding:50px;font:18px system-ui">Открываем автономный атлас Актау…</div></div><noscript>Для интерактивного атласа включите JavaScript. Все геоданные, фото и пять документов включены в файл.</noscript>
<script id="atlas-offline-data" type="application/json">${safeJson}</script>
<script>${safeScript}</script></body></html>\n`;
assert.equal((html.match(/<script\b/gi) || []).length, 2);
assert.equal((html.match(/<\/script>/gi) || []).length, 2);
assert(!/<script\b[^>]*\bsrc\s*=/i.test(html), 'No remote script tags');
assert(!/<link\b[^>]*\bhref\s*=/i.test(html), 'No external stylesheet tags');
assert(html.includes("connect-src 'none'"), 'Standalone review must prohibit API connections');
const embeddedRoundTrip = JSON.parse(safeJson);
assert.equal(embeddedRoundTrip.city.buildings.length, city.buildings.length);
assert.equal(embeddedRoundTrip.dossier.facts.length, originalDossier.facts.length);
assert.equal(embeddedRoundTrip.dossier.sources.length, originalDossier.sources.length);
assert.equal(embeddedRoundTrip.dossier.documents.length, originalDossier.documents.length);
assert.equal(embeddedRoundTrip.dossier.photo.url.startsWith('data:image/'), true);
for (const [index, document] of [...embeddedRoundTrip.dossier.documents, ...embeddedRoundTrip.guide.documents].entries()) {
  const original = [...originalDossier.documents, ...originalGuide.documents][index];
  assert.equal(document.url, original.url, 'Original publication URLs must remain unchanged');
  if (document.localPath) { assert(document.localPath.startsWith('data:')); const bytes = Buffer.from(document.localPath.split(',')[1], 'base64'); assert.equal(sha(bytes), sha(readFileSync(resolve(root, 'public' + original.localPath)))); assert.equal(embeddedRoundTrip.downloads[original.localPath].name, basename(original.localPath)); assert.equal(embeddedRoundTrip.downloads[original.localPath].uri, document.localPath); }
}
mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, html);
const report = {
  artifact: output, title: 'QALA Atlas · Актау · Автономный просмотр', version: '0.11',
  bytes: Buffer.byteLength(html), sha256: sha(Buffer.from(html)), javascriptBytes: Buffer.byteLength(javascript), cssBytes: Buffer.byteLength(css),
  embeddedData: { buildings: city.buildings.length, roads: city.roads.length, areas: city.areas.length, houseFacts: originalDossier.facts.length, houseSources: originalDossier.sources.length, houseDocuments: originalDossier.documents.length, cityDocuments: originalGuide.documents.length, cityPlaces: places.places.length, curatedPlaces: originalDossier.places.length },
  sources: sourcePaths.map((path, index) => ({ path: 'public/data/aktau/' + path, bytes: raw[index].length, sha256: sha(raw[index]) })),
  assets: embedded,
  verification: { esbuild: 'PASS', inlineJavascriptSyntax: 'PASS', selfContainedJsCssData: 'PASS', scriptEscaping: 'PASS', unicodeJsonRoundTrip: 'PASS', byteExactDocumentCopies: 'PASS', originalPublicationUrlsUnchanged: 'PASS', originalUrlsHttpsWithoutCredentials: 'PASS', apiConnectionsBlockedByCsp: true, noBackendApiCode: 'PASS', fetchOverrides: 'NONE', runtimeModuleImports: 'NONE', browser: 'Live React navigation reviewed in managed preview; standalone file checked by bundle and integrity assertions' },
  limitations: ['Read-only review: no server, database, sign-in, editing or persistence.', 'Original source links require internet.', 'aktau-city.glb is a separate companion file, not embedded.', '3D geometry uses source, level-derived and assumed heights; no façade textures or terrain.'],
};
writeFileSync(output + '.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
