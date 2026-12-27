import { z } from 'zod';
import type { RouteSpec } from './http.ts';
import { VERSION } from './version.ts';

type Json = Record<string, unknown>;

const schema = (s: z.ZodType, io: 'input' | 'output'): Json => {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(s, {
    io,
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') Object.assign(jsonSchema, { type: 'string', format: 'date-time' });
      // These say nothing to a reader and make the document long.
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
      if (jsonSchema.format === 'uuid' || jsonSchema.format === 'email') delete jsonSchema.pattern;
    },
  }) as Json;
  return rest;
};

const operationId = (r: RouteSpec) => r.method.toLowerCase() + r.path.replace(/[{}]/g, '').split(/[/-]/).filter(Boolean).map((p) => p[0]!.toUpperCase() + p.slice(1)).join('');

const WHO: Record<RouteSpec['access'], string> = {
  public: 'Open to all.',
  session: 'For anyone who is signed in.',
  platform: 'For platform administrators.',
  view: 'For every member.',
  inspect: 'For auditors and administrators.',
  run: 'For operators, editors and administrators.',
  approve: 'For operators, editors and administrators; an approval may ask for a higher role.',
  edit: 'For editors and administrators.',
  reveal: 'For editors and administrators.',
  admin: 'For administrators of the organisation.',
};

const PARAMETERS: Record<string, string> = {
  id: 'The id',
  key: 'The key of the template',
  name: 'The name of the file',
  number: 'The number of the version',
  limit: 'At most this many',
  offset: 'Skip this many from the beginning',
  search: 'Only those that contain this text',
  archived: 'Archived workflows instead of those in use',
  language: 'The language of the template',
  status: 'Only those in this state',
  workflowId: 'Only the runs of this workflow',
  children: 'Also the runs that another run started',
  reveal: 'Show the values that are hidden as sensitive. This is written to the audit log',
  origin: 'Only documents that were uploaded, or only those that a run made',
  trigger: 'Start the workflows that wait for uploaded documents',
  days: 'How many days back',
  runId: 'Only the calls of this run',
  source: 'The name of the source',
};

/** The description of the interface, made from the same routes and checks that the server uses. */
export function openApi(routes: RouteSpec[]): Json {
  const paths: Record<string, Json> = {};
  const problem = { $ref: '#/components/responses/Problem' };
  for (const r of routes) {
    const parameters: Json[] = [];
    for (const [place, shape] of [['path', r.params], ['query', r.query]] as const) {
      if (!shape) continue;
      const s = schema(shape, 'input') as { properties?: Record<string, Json>; required?: string[] };
      for (const [name, value] of Object.entries(s.properties ?? {})) parameters.push({ name, in: place, description: PARAMETERS[name], required: place === 'path' || (s.required?.includes(name) ?? false), schema: value });
    }
    const status = String(r.status ?? 200);
    const content = r.raw ? { [r.raw]: { schema: { type: 'string', format: 'binary' } } } : { 'application/json': { schema: r.response ? schema(r.response, 'output') : {} } };
    const body = r.multipart
      ? { required: true, description: 'One or more files', content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'array', items: { type: 'string', format: 'binary' } } } } } } }
      : r.body
        ? { required: true, description: 'What the server checks and uses', content: { 'application/json': { schema: schema(r.body, 'input') } } }
        : null;
    (paths[`/api/v1${r.path}`] ??= {})[r.method.toLowerCase()] = {
      operationId: operationId(r),
      tags: [r.tag],
      summary: r.summary,
      description: [r.description, WHO[r.access], r.peopleOnly ? 'Not for API keys.' : ''].filter(Boolean).join(' '),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(body ? { requestBody: body } : {}),
      responses: { [status]: { description: 'Success', content }, '4XX': problem },
      security: r.access === 'public' ? [] : r.peopleOnly ? [{ session: [] }] : [{ session: [] }, { apiKey: [] }],
    };
  }
  const tags = [...new Set(routes.map((r) => r.tag))].map((name) => ({ name, description: name }));
  return {
    openapi: '3.1.0',
    info: {
      title: 'AI Workflow Toolkit API',
      version: VERSION,
      description: 'Everything that the user interface does. Programs use an API key of one organisation: `Authorization: Bearer awt_…`. Requests of a browser session that change something need the header `X-Requested-With: ai-workflow-toolkit`.',
      license: { name: 'MIT', identifier: 'MIT' },
      contact: { name: 'JSP-IT Solutions', url: 'https://github.com/JSP-IT/ai-workflow-toolkit' },
    },
    servers: [{ url: '/', description: 'This server' }],
    tags,
    paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'awt_session', description: 'The session of a person who has signed in' }, apiKey: { type: 'http', scheme: 'bearer', description: 'An API key of an organisation' } },
      schemas: {
        Problem: {
          type: 'object',
          description: 'Why a request was refused',
          required: ['error', 'message'],
          properties: { error: { type: 'string', description: 'A stable code' }, message: { type: 'string' }, details: { description: 'More about the problem, in a form that depends on the code' } },
        },
      },
      responses: { Problem: { description: 'The request was refused', content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } } },
    },
  };
}
