import { readdirSync, readFileSync } from 'node:fs';
import { INPUT_TYPES, NODE_TYPES, ROLES } from '@awt/shared';
import { describe, expect, it } from 'vitest';
import { hasIcon } from '../src/components/NodeIcon.tsx';
import { isMessage, translate } from '../src/i18n/index.tsx';
import { messages, type MessageKey } from '../src/i18n/messages.ts';

const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(`${dir}/${f}`, 'utf8'));
const server = files('../server/src').join('\n');
const shared = files('../shared/src').join('\n');
const client = files('src').join('\n');
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]!))].sort();
const missing = (keys: string[]) => keys.filter((k) => !isMessage(k));
const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

describe('texts', () => {
  it('has every text in both languages, with the same values in it', () => {
    for (const [key, [en, fi]] of Object.entries(messages) as [string, readonly [string, string]][]) {
      expect(en.trim() && fi.trim(), key).toBeTruthy();
      expect(holes(fi), key).toEqual(holes(en));
    }
  });

  it('has every text that the pages ask for by name', () => {
    const asked = all(client, /\bt\(\s*'([\w.-]+)'/g);
    expect(asked.length).toBeGreaterThan(200);
    expect(missing(asked)).toEqual([]);
  });

  it('knows every code of an error that the server can give', () => {
    const codes = all(server, /(?:StepError|badRequest|conflict|OutboundError|HttpError\(\d+,)\s*\(?\s*'([a-z_]+)'/g);
    expect(codes.length).toBeGreaterThan(60);
    // Faults of a program that calls the API, which a person at the user interface cannot cause. They get the general text.
    const programs = ['cancelled', 'csrf', 'draft', 'event', 'external', 'idempotency_key', 'json', 'lease_lost', 'multipart', 'people_only', 'repeat_waits', 'revision', 'schema', 'unauthenticated', 'webhook'];
    expect(missing(codes.map((c) => `error.${c}`)).filter((k) => !programs.includes(k.slice(6)))).toEqual([]);
  });

  it('knows every event of a run, every action in the audit log and every issue of a workflow', () => {
    const events = [...all(server, /event\([^;\n]*?'([a-z_]+)'/g).filter((e) => e !== 'pause'), 'step_started', 'step_recovered', 'run_resumed', 'approval_approved', 'approval_rejected', 'approval_expired', 'run_succeeded', 'run_failed', 'run_cancelled'];
    expect(missing(events.map((e) => `event.${e}`))).toEqual([]);
    const actions = all(server, /audit\([^;\n]*?'([a-z_]+(?:\.[a-z_]+)+)'/g);
    expect(actions.length).toBeGreaterThan(20);
    expect(missing(actions.map((a) => `audit.${a}`))).toEqual([]);
    const issues = all(shared, /export type IssueCode =([\s\S]*?);/g).flatMap((x) => all(x, /'([a-z_]+)'/g));
    expect(issues.length).toBeGreaterThan(20);
    expect(missing(issues.map((i) => `issue.${i}`))).toEqual([]);
  });

  it('has a picture and a group name for every component, and both languages in the library', () => {
    for (const n of NODE_TYPES) {
      expect(hasIcon(n.icon), n.type).toBe(true);
      if (n.type !== 'start') expect(isMessage(`group.${n.group}`), n.group).toBe(true);
      for (const x of [n.label, n.description, ...n.fields.map((f) => f.label), ...(n.outputs ?? []).map((o) => o.label)]) expect(x.en && x.fi, n.type).toBeTruthy();
    }
    expect(missing([...ROLES.flatMap((r) => [`role.${r}`, `role.${r}.help`]), ...INPUT_TYPES.map((i) => `input.${i}`)])).toEqual([]);
  });

  it('uses the form for one, and the number format of the language', () => {
    const key = Object.keys(messages).find((k) => isMessage(`${k}.one`)) as MessageKey;
    expect(translate('en', key, { count: 1 })).not.toBe(translate('en', key, { count: 2 }).replace('2', '1'));
    expect(translate('fi', key, { count: 12_345 })).toMatch(/12\s345/);
  });
});
