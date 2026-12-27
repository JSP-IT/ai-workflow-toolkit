import { many, one, type Db, type Queryable } from '../db/database.ts';
import { StepError } from '../errors.ts';
import type { AiAccess } from './connections.ts';

const PASSAGE = 900;
const OVERLAP = 120;
export const MAX_PASSAGES = 5000;

/** Splits a text at paragraphs and sentences into passages of about the same size, with a small overlap. */
export function splitPassages(text: string): string[] {
  const units = text
    .split(/\n\s*\n/)
    .flatMap((p) => (p.length <= PASSAGE ? [p] : p.split(/(?<=[.!?])\s+/)))
    .flatMap((u) => (u.length <= PASSAGE ? [u] : (u.match(new RegExp(`[\\s\\S]{1,${PASSAGE}}`, 'g')) ?? [])))
    .map((u) => u.trim())
    .filter(Boolean);
  const out: string[] = [];
  let current = '';
  for (const u of units) {
    if (current && current.length + u.length + 2 > PASSAGE) {
      out.push(current);
      const tail = current.slice(-OVERLAP);
      const cut = tail.search(/\s/);
      current = cut >= 0 && u.length + OVERLAP < PASSAGE ? tail.slice(cut + 1) : '';
    }
    current = current ? `${current}\n\n${u}` : u;
  }
  if (current) out.push(current);
  return out;
}

export interface Passage {
  id: string;
  source: string;
  text: string;
  score: number;
}

interface CollectionRow {
  id: string;
  connection_id: string;
  model: string;
}

const similarity = (a: number[], b: number[]) => {
  let dot = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    x += a[i]! ** 2;
    y += b[i]! ** 2;
  }
  return x && y ? dot / Math.sqrt(x * y) : 0;
};

const collectionOf = (db: Queryable, orgId: string, id: string) =>
  /^[0-9a-f-]{36}$/.test(id) ? one<CollectionRow>(db, 'SELECT id, connection_id, model FROM collections WHERE org_id = $1 AND id = $2', [orgId, id]) : null;

export interface EmbedOptions {
  key: string;
  timeoutMs: number;
  signal: AbortSignal;
}

/** Replaces the passages of one source, for example a document, in a collection. */
export async function addToCollection(db: Db, ai: AiAccess, orgId: string, collectionId: string, source: string, text: string, o: EmbedOptions): Promise<number> {
  const collection = await collectionOf(db, orgId, collectionId);
  if (!collection) throw new StepError('collection_missing', 'The collection no longer exists');
  const passages = splitPassages(text);
  if (passages.length === 0) throw new StepError('document', 'The document has no text');
  const used = await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM passages WHERE collection_id = $1 AND source <> $2', [collectionId, source]);
  if (used!.n + passages.length > MAX_PASSAGES) throw new StepError('collection_full', `A collection can have at most ${MAX_PASSAGES} passages`);
  const connection = await ai.open(orgId, collection.connection_id);
  const model = connection.model(collection.model, 'embed');
  const vectors: number[][] = [];
  for (let i = 0; i < passages.length; i += 64) {
    const part = await connection.provider.embed({ model, texts: passages.slice(i, i + 64), idempotencyKey: `${o.key}:${i}`, timeoutMs: o.timeoutMs, signal: o.signal });
    vectors.push(...part.vectors);
  }
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM passages WHERE collection_id = $1 AND source = $2', [collectionId, source]);
    for (const [i, p] of passages.entries()) {
      await tx.query('INSERT INTO passages (org_id, collection_id, source, position, text, vector) VALUES ($1, $2, $3, $4, $5, $6)', [orgId, collectionId, source, i, p, vectors[i]]);
    }
  });
  return passages.length;
}

/** The passages nearest to a question. The comparison is exact, which is fast enough for the size limit of a collection. */
export async function searchCollection(db: Queryable, ai: AiAccess, orgId: string, collectionId: string, question: string, topK: number, o: EmbedOptions) {
  const collection = await collectionOf(db, orgId, collectionId);
  if (!collection) throw new StepError('collection_missing', 'The collection no longer exists');
  const connection = await ai.open(orgId, collection.connection_id);
  const model = connection.model(collection.model, 'embed');
  const { vectors, usage, model: used } = await connection.provider.embed({ model, texts: [question], idempotencyKey: o.key, timeoutMs: o.timeoutMs, signal: o.signal });
  const rows = await many<{ source: string; position: number; text: string; vector: number[] }>(db, 'SELECT source, position, text, vector FROM passages WHERE org_id = $1 AND collection_id = $2', [orgId, collectionId]);
  const q = vectors[0]!;
  const comparable = rows.filter((r) => r.vector.length === q.length);
  if (rows.length > 0 && comparable.length === 0) throw new StepError('collection_model', 'The collection was made with another embedding model. Add its documents again.');
  const passages: Passage[] = comparable
    .map((r) => ({ id: `${r.source}#${r.position + 1}`, source: r.source, text: r.text, score: Math.round(similarity(q, r.vector) * 1e4) / 1e4 }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, topK);
  return { passages, usage, model: used, connection };
}
