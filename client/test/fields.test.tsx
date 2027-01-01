import { nodeType, type Definition, type WorkflowNode } from '@awt/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ConfigPanel } from '../src/editor/ConfigPanel.tsx';
import { I18nProvider } from '../src/i18n/index.tsx';

/** The settings of one step, with the definition that they change. */
function edit(definition: Definition, id: string, locale: 'en' | 'fi' = 'en') {
  vi.stubGlobal('fetch', async () => new Response('null', { headers: { 'Content-Type': 'application/json' } }));
  const now = { definition };
  const Editor = () => {
    const [d, setD] = useState(definition);
    now.definition = d;
    return <ConfigPanel node={d.nodes.find((n) => n.id === id)!} definition={d} issues={[]} choices={null} readOnly={false} change={setD} select={() => undefined} />;
  };
  render(<I18nProvider locale={locale}><MemoryRouter><Editor /></MemoryRouter></I18nProvider>);
  return () => now.definition.nodes.find((n) => n.id === id)!.config;
}
const node = (id: string, type: string, config: Record<string, unknown>): WorkflowNode => ({ id, type, name: nodeType(type)!.label.en, position: { x: 0, y: 0 }, config });
const flow = (...nodes: WorkflowNode[]): Definition => ({ nodes, edges: nodes.slice(1).map((n, i) => ({ id: n.id, source: nodes[i]!.id, output: 'out', target: n.id })), variables: [] });
const extract = (label?: string) => node('read', 'ai.extract', { fields: [{ name: 'net', ...(label ? { label } : {}), type: 'number', required: true, description: '' }] });

describe('labels in the editor', () => {
  it('are given to the fields that an AI step reads, and taken away', async () => {
    const config = edit(flow(node('start', 'start', { inputs: [] }), extract()), 'read');
    await userEvent.type(screen.getByLabelText('Label 1'), 'Total');
    expect(config().fields).toMatchObject([{ name: 'net', label: 'Total' }]);
    await userEvent.clear(screen.getByLabelText('Label 1'));
    expect(config().fields).toEqual([{ name: 'net', type: 'number', required: true, description: '' }]);
  });

  it('are given to the values of an approval, follow a new name, and go with the row', async () => {
    const config = edit(flow(node('start', 'start', { inputs: [] }), extract('Veroton summa'), node('ok', 'human.approval', { title: 'x', data: { net: '{{ steps.read.data.net }}', other: '1' } })), 'ok', 'fi');
    // What the value brings with it is told, and is not stored again.
    expect(screen.getByLabelText('Näkyvä nimi: net')).toHaveAttribute('placeholder', 'Näkyvä nimi: Veroton summa');
    expect(config().labels).toBeUndefined();
    await userEvent.type(screen.getByLabelText('Näkyvä nimi: other'), 'Muu');
    expect(config().labels).toEqual({ other: 'Muu' });
    await userEvent.type(screen.getByLabelText('Nimi 2'), 's');
    expect(config()).toMatchObject({ data: { net: '{{ steps.read.data.net }}', others: '1' }, labels: { others: 'Muu' } });
    await userEvent.click(screen.getByRole('button', { name: /Mitä näytetään: .*2/ }));
    expect(config().data).toEqual({ net: '{{ steps.read.data.net }}' });
    expect(config().labels).toBeUndefined();
  });

  it('are given to the fields of the items of an approval, with what may be corrected', async () => {
    const config = edit(flow(node('start', 'start', { inputs: [] }), node('ok', 'human.approval', { title: 'x', items: 'input.list' })), 'ok');
    await userEvent.click(screen.getByRole('button', { name: 'Fields of an item: Add a row' }));
    await userEvent.type(screen.getByLabelText('Name 1'), 'plan');
    await userEvent.type(screen.getByLabelText('Label 1'), 'Plan');
    await userEvent.click(screen.getByLabelText('May be corrected'));
    expect(config().itemFields).toEqual([{ name: 'plan', label: 'Plan', editable: true }]);
  });

  it('of an input stay empty until they are given, also when the name changes', async () => {
    const config = edit(flow(node('start', 'start', { inputs: [{ name: 'a', label: '', type: 'text', required: true }] })), 'start');
    await userEvent.type(screen.getByLabelText('Name 1'), 'bc');
    expect(config().inputs).toMatchObject([{ name: 'abc', label: '' }]);
    expect(screen.getByLabelText('Label 1')).toHaveValue('');
  });
});
