// The code inside the workflows lives twice: as readable files in src/ and inside the n8n JSON.
//   extract  JSON to src/   (after exporting from n8n)
//   build    src/ to JSON   (after editing a file)
//   check    fail if they differ
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const mode = process.argv[2];
if (!['extract', 'build', 'check'].includes(mode)) throw new Error('Use extract, build or check.');

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** Every piece of code or prompt in a workflow, with a way to read and replace it. */
function* pieces(workflow, dir) {
  for (const { name, type, parameters } of workflow.nodes) {
    if (type.endsWith('.code')) yield { file: `${dir}/${slug(name)}.js`, get: () => parameters.jsCode, set: (text) => { parameters.jsCode = text; } };
    // n8n marks a parameter that contains {{ expressions }} with a leading "=".
    if (type.endsWith('.agent')) yield { file: `${dir}/system-message.md`, get: () => parameters.options.systemMessage.slice(1), set: (text) => { parameters.options.systemMessage = `=${text}`; } };
  }
}

if (mode === 'extract') rmSync(`${root}/src`, { recursive: true, force: true });
const different = [];
let count = 0;
for (const file of readdirSync(`${root}/workflows`)) {
  const path = `${root}/workflows/${file}`;
  const workflow = JSON.parse(readFileSync(path, 'utf8'));
  const dir = `${root}/src/${file.replace('.json', '')}`;
  for (const piece of pieces(workflow, dir)) {
    count += 1;
    if (mode === 'extract') { mkdirSync(dir, { recursive: true }); writeFileSync(piece.file, piece.get()); continue; }
    const text = readFileSync(piece.file, 'utf8').replaceAll('\r\n', '\n');
    if (text !== piece.get()) different.push(piece.file.replace(root, ''));
    piece.set(text);
  }
  if (mode === 'build') writeFileSync(path, `${JSON.stringify(workflow, null, 2)}\n`);
}
if (mode === 'check' && different.length) {
  console.error(`These files differ from the workflow JSON:\n  ${different.join('\n  ')}\nRun "npm run build" if you edited src/, or "npm run extract" if you exported from n8n.`);
  process.exit(1);
}
console.log(`${mode}: ${count} files${mode === 'build' ? `, ${different.length} changed` : ''}`);
