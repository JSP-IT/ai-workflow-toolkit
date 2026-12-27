import type { Definition, Locale } from '@awt/shared';
import { hashPassword } from '../auth/password.ts';
import { json, many, one } from '../db/database.ts';
import { Engine } from '../engine/engine.ts';
import { drain } from '../engine/worker.ts';
import type { AppContext } from '../http.ts';
import { createOrganization } from '../routes/account.ts';
import { AgentDefinitionSchema } from '../services/agents.ts';
import { aiAccess } from '../services/connections.ts';
import { storeDocument } from '../services/documents.ts';
import { addToCollection } from '../services/knowledge.ts';
import { TEMPLATES } from './templates.ts';

/** The password of the example accounts. Everybody knows it, so example data is only for trying the application out. */
export const SAMPLE_PASSWORD = 'sample-password';

const DAY = 86_400_000;

/**
 * Fills an empty database with an invented company: people in every role, the example workflows with four weeks of runs,
 * an agent, a knowledge collection and an MCP server that is only an inventory. The runs are real runs of the engine with
 * the mock provider and a clock in the past, not made-up rows.
 */
export async function addSampleData(ctx: AppContext, l: Locale): Promise<boolean> {
  const { db } = ctx;
  if (await one(db, 'SELECT 1 FROM users LIMIT 1')) return false;
  const t = (en: string, fi: string) => (l === 'fi' ? fi : en);
  const today = ctx.now();
  let clock = new Date(today.getTime() - 28 * DAY);
  const now = () => clock;

  const hash = await hashPassword(SAMPLE_PASSWORD);
  const people = [
    ['Aino Admin', 'aino@example.com', 'admin'],
    ['Eero Editor', 'eero@example.com', 'editor'],
    ['Oona Operator', 'oona@example.com', 'operator'],
    ['Veikko Viewer', 'veikko@example.com', 'viewer'],
    ['Anna Auditor', 'anna@example.com', 'auditor'],
  ] as const;
  const ids: string[] = [];
  for (const [name, email, role] of people) {
    ids.push((await one<{ id: string }>(db, 'INSERT INTO users (email, name, password_hash, locale, platform_admin, onboarding, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [email, name, hash, l, role === 'admin', '{}', now()]))!.id);
  }
  const [admin, editor, operator, viewer, auditor] = ids as [string, string, string, string, string];
  const orgId = await db.transaction((tx) => createOrganization(tx, t('Example Company Ltd', 'Esimerkkiyritys Oy'), admin, now(), l));
  for (const [id, role] of [[editor, 'editor'], [operator, 'operator'], [viewer, 'viewer'], [auditor, 'auditor']]) await db.query('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)', [orgId, id, role, now()]);
  await db.query("UPDATE organizations SET settings = settings || $2::jsonb WHERE id = $1", [orgId, json({ eventTypes: ['order.created'] })]);

  // Turned off, because there is nothing behind these addresses.
  const connection = (name: string, kind: string, config: object, approval = false) =>
    db.query('INSERT INTO connections (org_id, name, kind, config, enabled, require_approval, created_at, updated_at) VALUES ($1, $2, $3, $4, false, $5, $6, $6)', [orgId, name, kind, json(config), approval, now()]);
  await connection('Ollama', 'ollama', { baseUrl: 'http://ollama:11434', defaultModel: 'llama3.2', embeddingModel: 'nomic-embed-text', allowedModels: [] });
  await connection(t('Accounting system', 'Taloushallinto'), 'http', { baseUrl: 'https://accounting.example.com/api', allowedMethods: ['GET', 'POST'], authHeader: 'Authorization', authPrefix: 'Bearer ', headers: {} }, true);

  const collection = (await one<{ id: string }>(
    db,
    "INSERT INTO collections (org_id, name, description, connection_id, created_at) SELECT $1, $2, $3, (settings->>'defaultConnectionId')::uuid, $4 FROM organizations WHERE id = $1 RETURNING id",
    [orgId, t('Company guidelines', 'Yrityksen ohjeet'), t('Returns, deliveries and travel', 'Palautukset, toimitukset ja matkat'), now()],
  ))!.id;
  const ai = aiAccess(db, ctx.outbound, ctx.box, false);
  for (const [source, text] of [
    [t('returns.md', 'palautukset.md'), t('A customer can return a product within 30 days. The receipt is enough as proof. A faulty product is repaired, changed or refunded, and the customer pays nothing for the return.', 'Asiakas voi palauttaa tuotteen 30 päivän kuluessa. Kuitti riittää todisteeksi. Viallinen tuote korjataan, vaihdetaan tai hyvitetään, eikä palautus maksa asiakkaalle mitään.')],
    [t('deliveries.md', 'toimitukset.md'), t('Orders that are placed before noon leave the same day. The usual delivery time is two working days. If a parcel is late, ask the transport company first and tell the customer within one day.', 'Ennen puoltapäivää tehdyt tilaukset lähtevät samana päivänä. Tavallinen toimitusaika on kaksi arkipäivää. Jos paketti on myöhässä, kysy ensin kuljetusyhtiöltä ja kerro asiakkaalle vuorokauden kuluessa.')],
  ] as const) await addToCollection(db, ai, orgId, collection, source, text, { key: source, timeoutMs: 10_000, signal: AbortSignal.timeout(20_000) });

  const agent = (await one<{ id: string }>(db, 'INSERT INTO agents (org_id, name, description, definition, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5) RETURNING id', [
    orgId, t('Customer helper', 'Asiakasavustaja'), t('Looks for the answer in the guidelines of the company', 'Etsii vastauksen yrityksen ohjeista'),
    json(AgentDefinitionSchema.parse({
      responsibilities: [t('Answer questions of customers from the guidelines', 'Vastaa asiakkaiden kysymyksiin ohjeiden perusteella'), t('Say so when the guidelines do not tell', 'Kerro, jos ohjeissa ei ole vastausta')],
      instructions: t('Search the knowledge first. Use only what you find.', 'Etsi ensin tietämyksestä. Käytä vain sitä, mitä löydät.'),
      tools: ['builtin:today'],
      collections: [collection],
      maxSteps: 6,
    })),
    now(),
  ]))!.id;

  const server = (await one<{ id: string }>(db, 'INSERT INTO mcp_servers (org_id, name, inventory, refreshed_at, created_at) VALUES ($1, $2, $3, $4, $4) RETURNING id', [
    orgId, t('Product inventory', 'Tuotevarasto'), json({ protocolVersion: '2025-11-25', serverInfo: { name: 'inventory-server', version: '1.4.0' }, tools: [], resources: [], resourceTemplates: [], prompts: [] }), now(),
  ]))!.id;
  for (const [name, description, enabled] of [
    ['lookup_product', t('Look up a product by its code.', 'Hae tuote sen koodilla.'), true],
    ['reserve_stock', t('Reserve products for an order.', 'Varaa tuotteita tilaukselle.'), false],
  ] as const) await db.query('INSERT INTO mcp_tools (org_id, server_id, name, description, input_schema, enabled) VALUES ($1, $2, $3, $4, $5, $6)', [orgId, server, name, description, json({ type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] }), enabled]);

  // Workflows, published at the beginning of the four weeks.
  const create = async (name: string, description: string, tags: string[], definition: Definition) => {
    const w = (await one<{ id: string }>(db, 'INSERT INTO workflows (org_id, name, description, tags, draft, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id', [orgId, name, description, tags, json(definition), editor, now()]))!.id;
    const v = (await one<{ id: string }>(db, "INSERT INTO workflow_versions (org_id, workflow_id, number, kind, definition, created_by, created_at) VALUES ($1, $2, 1, 'published', $3, $4, $5) RETURNING id", [orgId, w, json(definition), editor, now()]))!.id;
    await db.query('UPDATE workflows SET published_version_id = $2 WHERE id = $1', [w, v]);
    return { w, v };
  };
  const workflows = [];
  for (const make of TEMPLATES) {
    const template = make(l);
    // The example organisation has no connections to other systems.
    if (template.needs) continue;
    const created = await create(template.name, template.description, template.tags, template.definition);
    const files: Record<string, unknown[]> = {};
    for (const f of template.sampleFiles) (files[f.input] ??= []).push(await storeDocument(db, { orgId, name: f.name, mime: f.name.endsWith('.json') ? 'application/json' : f.name.endsWith('.md') ? 'text/markdown' : 'text/plain', content: Buffer.from(f.content), origin: 'upload', userId: operator, now: now() }));
    const input = { ...template.sampleInput, ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, template.key === 'documents' ? v : v[0]])) };
    workflows.push({ ...created, input, key: template.key });
  }
  const question = await create(t('Ask the helper', 'Kysy avustajalta'), t('An agent answers a question from the guidelines of the company.', 'Agentti vastaa kysymykseen yrityksen ohjeiden perusteella.'), [t('agent', 'agentti')], {
    nodes: [
      { id: 'start', type: 'start', name: t('Question', 'Kysymys'), position: { x: 0, y: 140 }, config: { inputs: [{ name: 'question', label: t('Question', 'Kysymys'), type: 'text', required: true }] } },
      { id: 'agent', type: 'ai.agent', name: t('Customer helper', 'Asiakasavustaja'), position: { x: 260, y: 140 }, config: { agentId: agent, task: '{{ input.question }}', data: {} } },
      { id: 'result', type: 'flow.output', name: t('Result', 'Tulos'), position: { x: 520, y: 140 }, config: { values: { answer: '{{ steps.agent.text }}' }, labels: { answer: t('Answer', 'Vastaus') } } },
    ],
    edges: [{ id: 'e1', source: 'start', output: 'out', target: 'agent' }, { id: 'e2', source: 'agent', output: 'out', target: 'result' }],
    variables: [],
  });
  workflows.push({ ...question, input: { question: t('How many days does a customer have to return a faulty product?', 'Montako päivää asiakkaalla on aikaa palauttaa viallinen tuote?') }, key: 'agent' });

  // Four weeks of runs. The steps take a few invented seconds, so that the times are not all zero.
  const engine = new Engine({ ...ctx.engine.deps, now });
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const tick = (seconds: number) => (clock = new Date(clock.getTime() + seconds * 1000));
  for (let day = 27; day >= 0; day--) {
    const weekday = new Date(today.getTime() - day * DAY).getUTCDay();
    const count = weekday === 0 || weekday === 6 ? 0 : 1 + Math.floor(random() * 2);
    for (let i = 0; i < count; i++) {
      clock = new Date(Math.min(today.getTime() - day * DAY - (3 - i) * 1_800_000, today.getTime() - 600_000));
      const w = workflows[Math.floor(random() * workflows.length)]!;
      const broken = random() < 0.14 && w.key === 'security';
      const { id } = await engine.start({ orgId, workflowId: w.w, versionId: w.v, input: broken ? { report: (workflows[0]!.input as { invoice: unknown }).invoice } : w.input, source: 'manual', sourceDetail: { by: people[2][0] }, startedBy: operator });
      for (let round = 0; round < 4; round++) {
        tick(2 + random() * 6);
        await drain(engine);
        const a = await one<{ id: string }>(db, "SELECT id FROM approvals WHERE run_id = $1 AND status = 'pending'", [id]);
        if (!a) break;
        tick(60 + random() * 900);
        const reject = random() < 0.1;
        await engine.decide(orgId, a.id, { userId: operator, name: people[2][0], role: 'operator' }, { decision: reject ? 'rejected' : 'approved', comment: reject ? t('Not this time', 'Ei tällä kertaa') : '' });
      }
    }
  }
  // One that failed and some that wait today.
  clock = new Date(today.getTime() - 2 * 3_600_000);
  const reportFlow = workflows.find((w) => w.key === 'security')!;
  await engine.start({ orgId, workflowId: reportFlow.w, versionId: reportFlow.v, input: { report: (workflows[0]!.input as { invoice: unknown }).invoice }, source: 'manual', sourceDetail: { by: people[2][0] }, startedBy: operator });
  await drain(engine);
  for (const key of ['invoice', 'inquiry', 'quotation']) {
    tick(900);
    const w = workflows.find((x) => x.key === key)!;
    await engine.start({ orgId, workflowId: w.w, versionId: w.v, input: w.input, source: 'manual', sourceDetail: { by: people[2][0] }, startedBy: operator });
    await drain(engine);
  }
  await db.query('UPDATE notifications SET read_by = $2 WHERE org_id = $1 AND created_at < $3', [orgId, ids, new Date(today.getTime() - DAY)]);
  return (await many(db, 'SELECT 1 FROM runs LIMIT 1')).length === 1;
}
