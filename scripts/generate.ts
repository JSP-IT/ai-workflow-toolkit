// Writes the files that are made from the code: the description of the API, the example workflows and the list of
// components. "npm run generate" writes them, and a test of the server fails when they are not up to date.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFINITION_FORMAT, DEFINITION_VERSION, NODE_TYPES, type ConfigField, type NodeGroup, type WorkflowFile } from '../shared/src/index.ts';
import { buildApp } from '../server/src/app.ts';
import { loadConfig } from '../server/src/config.ts';
import { connect } from '../server/src/db/database.ts';
import { openApi } from '../server/src/openapi.ts';
import { TEMPLATES } from '../server/src/samples/templates.ts';

export const root = fileURLToPath(new URL('../', import.meta.url));
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

const GROUPS: Record<NodeGroup, string> = { flow: 'Flow', ai: 'AI', documents: 'Documents', data: 'Data', people: 'People', actions: 'Outside the application' };

function field(f: ConfigField): string {
  const facts = [
    f.required ? 'required' : '',
    f.options ? `one of ${f.options.map((o) => `\`${o.value}\``).join(', ')}` : '',
    f.min !== undefined || f.max !== undefined ? `${f.min ?? '…'}–${f.max ?? '…'}` : '',
    f.default !== undefined && f.default !== '' && !(Array.isArray(f.default) && f.default.length === 0) && !(typeof f.default === 'object' && f.default && Object.keys(f.default).length === 0) ? `default \`${typeof f.default === 'string' ? f.default : JSON.stringify(f.default)}\`` : '',
    f.when ? `only when \`${f.when.key}\` is ${f.when.is.map((x) => `\`${String(x)}\``).join(' or ')}` : '',
  ].filter(Boolean);
  return `| \`${f.key}\` | ${f.label.en} | ${f.kind} | ${facts.join('; ') || '–'} |`;
}

function components(): string {
  const out = ['# Components', '', 'This list is made from the code (`npm run generate`). The kinds of values are explained in [workflow-format.md](workflow-format.md).', ''];
  for (const [group, title] of Object.entries(GROUPS)) {
    out.push(`## ${title}`, '');
    for (const n of NODE_TYPES.filter((x) => x.group === group)) {
      out.push(`### ${n.label.en}`, '', `\`${n.type}\` · Finnish: ${n.label.fi}`, '', n.description.en, '');
      if (n.external) out.push('Reaches something outside the application, so a dry run only shows what it would have sent.', '');
      if (n.fields.length > 0) out.push('| Setting | Name | Kind | |', '| --- | --- | --- | --- |', ...n.fields.map(field), '');
      if (n.results.length > 0) out.push(`Gives: ${n.results.map((r) => `\`${r.key}\` (${r.label.en})`).join(', ')}.`, '');
      if (n.outputs.length > 1) out.push(`Ways out: ${n.outputs.map((o) => `\`${o.id}\` (${o.label.en})`).join(', ')}.`, '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/** The path of every made file and what it should contain. */
export async function generated(): Promise<Record<string, string>> {
  // No request is made, so no database is needed.
  const db = connect({ url: 'postgres://nobody@127.0.0.1:1/none', maxConnections: 1, onError: () => undefined });
  const app = await buildApp({ config: loadConfig({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none', SECRET_KEY: Buffer.alloc(32).toString('base64') }), db });
  await app.ready();
  const files: Record<string, string> = { 'api/openapi.json': json(openApi(app.specs)), 'docs/components.md': components() };
  await app.close();
  await db.close();
  for (const language of ['en', 'fi'] as const) {
    for (const make of TEMPLATES) {
      const x = make(language);
      const file: WorkflowFile = { format: DEFINITION_FORMAT, version: DEFINITION_VERSION, name: x.name, description: x.description, tags: x.tags, definition: x.definition, requires: [] };
      files[`examples/${language}/${x.key}/workflow.json`] = json(file);
      if (Object.keys(x.sampleInput).length > 0) files[`examples/${language}/${x.key}/input.json`] = json(x.sampleInput);
      for (const s of x.sampleFiles) files[`examples/${language}/${x.key}/${s.name}`] = s.content;
    }
  }
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const language of ['en', 'fi']) rmSync(`${root}examples/${language}`, { recursive: true, force: true });
  const files = await generated();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(root + path), { recursive: true });
    writeFileSync(root + path, content);
  }
  process.stdout.write(`${Object.keys(files).length} files written\n`);
}
