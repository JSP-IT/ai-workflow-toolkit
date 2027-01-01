import { emptyDefinition, type Definition, type Role } from '@awt/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { AuthProvider } from '../src/auth.tsx';
import { browser } from '../src/browser.ts';
import { ticks } from '../src/components/charts.tsx';
import { RunDialog } from '../src/components/RunForm.tsx';
import { ValueView } from '../src/components/ui.tsx';
import { Library } from '../src/editor/Library.tsx';
import { I18nProvider, useI18n } from '../src/i18n/index.tsx';
import { Approvals, parseLike } from '../src/pages/Approvals.tsx';
import { Dashboard } from '../src/pages/Dashboard.tsx';
import { ThemeProvider } from '../src/theme.tsx';

interface Call { method: string; path: string; body: unknown; headers: Record<string, string> }
/** Answers the requests of the client: a value, or a function of the request. An array [status, body] is an error. */
function server(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call: Call = { method: init.method!, path: url.replace('/api/v1', ''), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body, headers: init.headers as Record<string, string> };
    calls.push(call);
    const found = routes[`${call.method} ${call.path}`] ?? routes[`${call.method} ${call.path.split('?')[0]}`];
    const value = typeof found === 'function' ? (found as (c: Call) => unknown)(call) : found;
    const [status, body] = value === undefined ? [404, { error: 'not_found', message: 'Not found' }] : Array.isArray(value) && typeof value[0] === 'number' && value.length === 2 ? value : [200, value];
    return new Response(JSON.stringify(body), { status: status as number, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}
const me = (role: Role = 'admin', locale = 'en') => ({
  user: { id: 'u1', email: 'aino@example.com', name: 'Aino Admin', locale, platformAdmin: false, onboarding: { done: true }, sso: false, password: true },
  organization: { id: 'o1', name: 'Example', role, settings: {} },
  organizations: [{ id: 'o1', name: 'Example', role }],
  unread: 0,
  pendingApprovals: 0,
  localLogin: true,
});
const ways = (more: object = {}) => ({ setupRequired: false, localLogin: true, sso: null, auto: false, signedOut: false, ...more });
const show = (node: ReactNode, locale: 'en' | 'fi' = 'en') => render(<I18nProvider locale={locale}><ThemeProvider><AuthProvider>{node}</AuthProvider></ThemeProvider></I18nProvider>);

describe('signing in', () => {
  it('sends the form with the header against forged requests and tells of a wrong password in the language of the page', async () => {
    const calls = server({ 'GET /auth/status': ways(), 'GET /me': [401, { error: 'unauthenticated' }], 'POST /auth/login': [401, { error: 'sign_in', message: 'The email address or the password is not right' }] });
    show(<App />, 'fi');
    await userEvent.type(await screen.findByLabelText(/Sähköposti/), 'aino@example.com');
    await userEvent.type(screen.getByLabelText('Salasana'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Kirjaudu sisään' }));
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('p')!.textContent).toMatch(/salasana/i);
    expect(within(alert).getByText(/not right/).closest('details')).not.toBeNull();
    const login = calls.find((c) => c.path === '/auth/login')!;
    expect(login.body).toEqual({ email: 'aino@example.com', password: 'wrong' });
    expect(login.headers['X-Requested-With']).toBe('ai-workflow-toolkit');
  });

  it('asks for the setup code on a new installation', async () => {
    const calls = server({ 'GET /auth/status': ways({ setupRequired: true }), 'GET /me': [401, { error: 'unauthenticated' }], 'POST /auth/setup': [403, { error: 'setup_code', message: 'The setup code is not right' }] });
    show(<App />);
    for (const [label, value] of [['Setup code', 'abc'], ['Name of the organisation', 'Example'], ['Your name', 'Aino'], ['Email', 'aino@example.com'], ['Password', 'long-password']] as const) await userEvent.type(await screen.findByLabelText(new RegExp(label, 'i')), value);
    await userEvent.click(screen.getByRole('button', { name: /create/i }));
    await screen.findByRole('alert');
    expect(calls.at(-1)!.body).toMatchObject({ code: 'abc', organization: 'Example', locale: 'en' });
  });

  const signInPage = (answer: object | (() => object), locale: 'en' | 'fi' = 'en') => {
    const go = vi.spyOn(browser, 'go').mockReturnValue();
    const calls = server({ 'GET /auth/status': answer, 'GET /me': [401, { error: 'unauthenticated' }] });
    show(<App />, locale);
    return { go, calls };
  };

  it('offers single sign-on beside the password, by the name that the service has', async () => {
    window.history.replaceState(null, '', '/runs?status=failed');
    const { go } = signInPage(ways({ sso: { providerName: 'Firm account' } }));
    expect((await screen.findByRole('link', { name: 'Sign in: Firm account' })).getAttribute('href')).toBe('/auth/oidc/login?next=%2Fruns%3Fstatus%3Dfailed&ui_locales=en');
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
  });

  it('has only single sign-on when there are no passwords, and says that the person has signed out', async () => {
    signInPage(ways({ sso: { providerName: '' }, localLogin: false, signedOut: true }), 'fi');
    expect(await screen.findByRole('link', { name: 'Kirjaudu kertakirjautumisella' })).toBeInTheDocument();
    expect(screen.getByText('Olet kirjautunut ulos.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Salasana')).toBeNull();
  });

  it('goes straight to the service when the server says so, and asks for that only once', async () => {
    const { go, calls } = signInPage(ways({ sso: { providerName: '' }, localLogin: false, auto: true }), 'fi');
    await waitFor(() => expect(go).toHaveBeenCalledWith('/auth/oidc/login?next=%2Fruns%3Fstatus%3Dfailed&ui_locales=fi'));
    expect(calls.filter((c) => c.path === '/auth/status')).toHaveLength(1);
    expect(screen.queryByRole('link')).toBeNull();
    window.history.replaceState(null, '', '/');
  });

  it('goes on to the service when signing out, but not from a session that began with a password', async () => {
    const go = vi.spyOn(browser, 'go').mockReturnValue();
    let url: string | null = 'https://auth.example.com/logout?x=1';
    let inside = true;
    server({ 'GET /auth/status': ways(), 'GET /me': () => (inside ? { ...me(), organization: null } : [401, { error: 'unauthenticated' }]), 'POST /auth/logout': () => { inside = false; return { ok: true, url }; } });
    show(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(go).toHaveBeenCalledExactlyOnceWith(url));
    cleanup();
    [url, inside] = [null, true];
    show(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('Password')).toBeInTheDocument();
    expect(screen.queryByText(/session has ended/)).toBeNull();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('says that the server cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('failed')));
    show(<App />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/reach/i);
  });
});

describe('approvals', () => {
  const approval = {
    id: 'a1', runId: 'r1', kind: 'approval', title: 'Invoice 7', instructions: 'Check it.', data: { supplier: 'Paper Ltd', total: 12.5, paid: false, rows: [{ n: 1 }] }, editable: true, role: 'operator', status: 'pending',
    mayDecide: true, workflow: 'Invoices', step: 'Approve', createdAt: '2026-12-01T10:00:00Z', dueAt: null, decidedAt: null, decidedBy: null, comment: '',
  };
  const open = (a: object, routes: Record<string, unknown> = {}, locale: 'en' | 'fi' = 'en') => {
    const calls = server({ 'GET /auth/status': ways(), 'GET /me': me('admin', locale), 'GET /approvals': { items: [a], next: null }, 'GET /approvals/a1': a, 'POST /approvals/a1/decide': {}, ...routes });
    show(<MemoryRouter initialEntries={['/approvals/a1']}><Routes><Route path="/approvals/:id?" element={<Approvals />} /></Routes></MemoryRouter>, locale);
    return calls;
  };

  it('sends corrected values in the type that they had', async () => {
    const calls = open(approval);
    const total = await screen.findByLabelText('total');
    await userEvent.clear(total);
    await userEvent.type(total, '1 234,5');
    await userEvent.selectOptions(screen.getByLabelText('paid'), 'true');
    await userEvent.type(screen.getByLabelText(/comment/i), 'Fixed the sum');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ decision: 'approved', comment: 'Fixed the sum', data: { supplier: 'Paper Ltd', total: 1234.5, paid: true, rows: [{ n: 1 }] } }));
  });

  it.each([
    ['en', { supplier: 'Supplier', total: 'Total to pay', paid: 'Paid' }, 'Approve'],
    ['fi', { supplier: 'Toimittaja', total: 'Maksettava yhteensä', paid: 'Maksettu' }, 'Hyväksy'],
  ] as const)('shows the labels of the workflow in %s, and sends the names', async (locale, labels, approve) => {
    const calls = open({ ...approval, labels }, {}, locale);
    await userEvent.type(await screen.findByLabelText(labels.supplier), ' 2');
    for (const [name, label] of Object.entries(labels)) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
      expect(screen.queryByLabelText(name)).toBeNull();
    }
    // This one has no label, so its name is shown.
    expect(screen.getByLabelText('rows')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: approve }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ data: { supplier: 'Paper Ltd 2', total: 12.5 } }));
  });

  it('shows labels also when the values cannot be changed, and words for what a connection asks to do', async () => {
    const first = open({ ...approval, editable: false, labels: { total: 'Maksettava yhteensä', 'rows.n': 'Rivi' } }, {}, 'fi');
    expect(await screen.findByText('Maksettava yhteensä')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Rivi' })).toBeInTheDocument();
    expect(first.length).toBeGreaterThan(0);
    cleanup();
    open({ ...approval, kind: 'action', editable: false, data: { connection: 'Kauppa', method: 'POST', url: 'https://shop.example.com', body: { method: 'card' } }, labels: {} }, {}, 'fi');
    for (const word of ['Yhteys', 'Metodi', 'Osoite', 'Sisältö']) expect(await screen.findByText(word)).toBeInTheDocument();
    // Inside the content the names belong to the receiver.
    expect(screen.getByText('method')).toBeInTheDocument();
  });

  const proposals = {
    ...approval, title: 'Proposals', data: {}, editable: false, itemTitle: 'title', itemCount: 2, itemFields: [{ name: 'title', editable: true }, { name: 'plan', editable: true }], labels: { 'items.severity': 'Severity', 'items.title': 'Heading' },
    items: [{ code: 'R-7', severity: 'critical', title: 'Patch the gateway', plan: 'Install 4.2.' }, { code: 'R-8', severity: 'high', title: 'Turn on MFA', plan: 'Soon.' }].map((data, index) => ({ index, data, decision: null, comment: '', changes: {} })),
  };
  const item = (name: string) => within(screen.getByRole('listitem', { name }));

  it('takes a decision about each item, and sends only what was corrected', async () => {
    const calls = open(proposals);
    const save = await screen.findByRole('button', { name: 'Save the decisions' });
    expect(save).toBeDisabled();
    const [first, second] = [item('1. Patch the gateway'), item('2. Turn on MFA')];
    // The code and the severity are told, and cannot be written.
    expect(first.getByText('R-7')).toBeInTheDocument();
    expect(first.getByText('Severity')).toBeInTheDocument();
    expect(first.queryByLabelText('code')).toBeNull();
    await userEvent.type(first.getByLabelText('Heading'), ' now');
    expect(first.getByText(/Before the correction/)).toHaveTextContent('Patch the gateway');
    await userEvent.click(first.getByRole('button', { name: 'Approve' }));
    expect(screen.getByText('Decided 1 of 2. To be approved: 1.')).toBeInTheDocument();
    expect(save).toBeDisabled();
    await userEvent.type(second.getByLabelText('plan'), ' Maybe.');
    await userEvent.type(second.getByLabelText('Comment on item 2'), 'Not ours');
    await userEvent.click(screen.getByRole('button', { name: 'Reject the rest' }));
    await userEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      decision: 'approved', comment: '',
      items: [{ index: 0, decision: 'approved', comment: '', data: { title: 'Patch the gateway now' } }, { index: 1, decision: 'rejected', comment: 'Not ours' }],
    }));
  });

  it('rejects the whole when every item is rejected, and shows earlier decisions in Finnish', async () => {
    const calls = open(proposals);
    await userEvent.click(await screen.findByRole('button', { name: 'Reject the rest' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the decisions' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ decision: 'rejected', items: [{ decision: 'rejected' }, { decision: 'rejected' }] }));
    cleanup();
    const [one, two] = proposals.items;
    open({ ...proposals, status: 'approved', mayDecide: false, decidedBy: 'Aino', decidedAt: '2026-12-02T10:00:00Z', items: [{ ...one, decision: 'approved', changes: { title: 'Patch it' } }, { ...two, decision: 'rejected', comment: 'Ei nyt' }] }, {}, 'fi');
    const first = within(await screen.findByRole('listitem', { name: '1. Patch it' }));
    expect(first.getByText('Ennen korjausta')).toBeInTheDocument();
    expect(first.getByText('Patch the gateway')).toBeInTheDocument();
    expect(first.getByText('Kriittinen')).toBeInTheDocument();
    expect(item('2. Turn on MFA').getByText('Ei nyt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tallenna päätökset' })).toBeNull();
  });

  it('does not send broken structured values, and sends no data with a rejection', async () => {
    const calls = open(approval);
    const rows = await screen.findByLabelText('rows');
    await userEvent.type(rows, 'x');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(rows).toHaveAttribute('aria-invalid', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ decision: 'rejected', comment: '' }));
  });

  it('shows an approval of another role without the buttons', async () => {
    open({ ...approval, mayDecide: false, role: 'admin' });
    await screen.findByText('Check it.');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(/administrator/i)).toBeInTheDocument();
  });

  it('gives an empty list several lines to write on, also while it is edited', async () => {
    const calls = open({ ...approval, data: { rows: '\n' } });
    const rows = await screen.findByLabelText('rows');
    expect(rows.tagName).toBe('TEXTAREA');
    await userEvent.clear(rows);
    await userEvent.type(rows, 'Design; 40; h{enter}Logo; 1; pcs');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ data: { rows: 'Design; 40; h\nLogo; 1; pcs' } }));
  });

  it('keeps text that is not a number as text', () => {
    expect(parseLike(5, '7,5')).toBe(7.5);
    expect(parseLike(5, 'about 7')).toBe('about 7');
    expect(parseLike(5, '')).toBe('');
    expect(parseLike(null, '')).toBeNull();
    expect(() => parseLike({}, '{')).toThrow();
  });
});

describe('starting a run', () => {
  const definition: Definition = { ...emptyDefinition(), nodes: [{ ...emptyDefinition().nodes[0]!, config: { inputs: [{ name: 'amount', label: 'Amount', type: 'number', required: true }, { name: 'note', label: 'Note', type: 'text', required: false }] } }] };

  it('sends the values and the dry run, and shows which input is wrong', async () => {
    let answers = 0;
    const calls = server({ 'GET /auth/status': ways(), 'GET /me': me(), 'GET /templates': [], 'POST /workflows/w1/runs': () => (++answers === 1 ? [400, { error: 'input', message: 'The inputs are not valid', details: [{ field: 'amount', problem: 'type' }] }] : { id: 'r9' }) });
    const started = vi.fn();
    show(<MemoryRouter><RunDialog workflow={{ id: 'w1', name: 'Test', definition }} onStarted={started} onClose={() => undefined} /></MemoryRouter>);
    await userEvent.type(screen.getByLabelText('Amount'), 'x');
    await userEvent.click(screen.getByLabelText(/dry run/i));
    const go = screen.getByRole('button', { name: /^(start|run)/i });
    await userEvent.click(go);
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true'));
    await userEvent.clear(screen.getByLabelText('Amount'));
    await userEvent.type(screen.getByLabelText('Amount'), '2,5');
    await userEvent.click(go);
    await waitFor(() => expect(started).toHaveBeenCalledWith('r9'));
    expect(calls.at(-1)!.body).toEqual({ input: { amount: '2.5' }, draft: false, dryRun: true });
  });
});

describe('connections', () => {
  afterEach(() => window.history.pushState(null, '', '/'));
  const ollama = { id: 'c1', name: 'Ollama', kind: 'ollama', config: { baseUrl: 'http://ollama:11434' }, hasSecret: false, enabled: true, requireApproval: false };
  it.each([
    ['en', 'Try: Ollama', 'https_required', /^The address must begin with https:\/\/\. If ollama is in your own network, add it to the setting OUTBOUND_PRIVATE_HOSTS/],
    ['fi', 'Kokeile: Ollama', 'https_required', /^Osoitteen on alettava https:\/\/\. Jos ollama on omassa verkossasi, lisää se palvelimen asetukseen OUTBOUND_PRIVATE_HOSTS/],
    ['en', 'Try: Ollama', 'blocked_address', /If ollama is your own, add it to the setting OUTBOUND_PRIVATE_HOSTS/],
    ['fi', 'Kokeile: Ollama', 'blocked_address', /Jos ollama on omasi, lisää se palvelimen asetukseen OUTBOUND_PRIVATE_HOSTS/],
  ] as const)('tells which host to allow, and where (%s, %s, %s)', async (locale, button, code, text) => {
    server({ 'GET /auth/status': ways(), 'GET /me': me('admin', locale), 'GET /connections': [ollama], 'POST /connections/c1/test': { ok: false, code, message: 'x', details: { host: 'ollama' } } });
    window.history.pushState(null, '', '/connections');
    show(<App />, locale);
    await userEvent.click(await screen.findByRole('button', { name: button }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('gives the same help when an address cannot be saved, and without the name of the host', async () => {
    let details: object | undefined = { host: 'nas' };
    server({ 'GET /auth/status': ways(), 'GET /me': me(), 'GET /connections': [ollama], 'POST /connections/c1/test': () => [400, { error: 'https_required', message: 'x', details }] });
    window.history.pushState(null, '', '/connections');
    show(<App />);
    const button = await screen.findByRole('button', { name: 'Try: Ollama' });
    await userEvent.click(button);
    expect(await screen.findByText(/If nas is in your own network/)).toBeInTheDocument();
    details = undefined;
    await userEvent.click(button);
    expect(await screen.findByText(/If the host of the address is in your own network/)).toBeInTheDocument();
  });
});

describe('an auditor', () => {
  afterEach(() => window.history.pushState(null, '', '/'));
  const person = { id: 'u2', name: 'Oona', email: 'oona@example.com', role: 'operator', disabled: false };
  const routes = {
    'GET /auth/status': ways(), 'GET /me': me('auditor'), 'GET /members': [person], 'GET /audit': { total: 1, items: [{ id: 1, actor: 'Aino', action: 'sign_in', target: '', at: '2026-12-27T10:00:00Z' }] },
    'GET /api-keys': [{ id: 'k1', name: 'Program', role: 'viewer', createdAt: '2026-12-27T10:00:00Z', expiresAt: null, lastUsedAt: null }],
    'GET /connections': [{ id: 'c1', name: 'Shop', kind: 'http', config: { baseUrl: 'https://shop.example.com' }, hasSecret: true, enabled: true, requireApproval: true }],
  };
  it('sees the people, the keys and the log, and nothing to change them with', async () => {
    server(routes);
    window.history.pushState(null, '', '/settings');
    show(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'People' }));
    expect(await screen.findByRole('cell', { name: 'Operator' })).toBeInTheDocument();
    for (const name of [/Add/, /Remove/]) expect(screen.queryByRole('button', { name })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'API keys' }));
    expect(await screen.findByText('Program')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke|Make a key/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Organisation' }));
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Audit log' }));
    expect(await screen.findByRole('cell', { name: 'Aino' })).toBeInTheDocument();
  });

  it('can look at the settings of a connection but not change them', async () => {
    server(routes);
    window.history.pushState(null, '', '/connections');
    show(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Settings: Shop' }));
    expect(screen.getByLabelText('Address')).toBeDisabled();
    expect(screen.getByLabelText('Address')).toHaveValue('https://shop.example.com');
    expect(screen.queryByLabelText(/Credential/)).toBeNull();
    for (const name of [/Save/, /Edit/, /Delete/, /New connection/]) expect(screen.queryByRole('button', { name })).toBeNull();
  });
});

describe('a connection to Security Audit Toolkit', () => {
  afterEach(() => window.history.pushState(null, '', '/'));
  it('needs an address and an import token, and can ask a person first', async () => {
    const calls = server({ 'GET /auth/status': ways(), 'GET /me': me(), 'GET /connections': [], 'POST /connections': {} });
    window.history.pushState(null, '', '/connections');
    show(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'New connection' }));
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'Security Audit Toolkit');
    await userEvent.type(screen.getByLabelText('Name'), 'Audit');
    await userEvent.type(screen.getByLabelText('Address'), 'https://audit.example.com');
    await userEvent.type(screen.getByLabelText('Import token'), 'sat-token');
    await userEvent.click(screen.getByLabelText(/A person must allow every change/));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Audit', kind: 'security-audit', config: { baseUrl: 'https://audit.example.com' }, secret: 'sat-token', enabled: true, requireApproval: true }));
  });
});

describe('a connection to RAG Quality Studio', () => {
  afterEach(() => window.history.pushState(null, '', '/'));
  it('is tried, and tells when its token expires', async () => {
    const connection = { id: 'c1', name: 'Studio', kind: 'rag-quality', config: { baseUrl: 'https://quality.example.com' }, enabled: true, requireApproval: false, hasSecret: true };
    const answers = [{ ok: true, expiresAt: '2027-03-27T10:00:00.000Z' }, { ok: true, expiresAt: null }, { ok: false, code: 'token_refused', message: 'x' }];
    server({ 'GET /auth/status': ways(), 'GET /me': me(), 'GET /connections': [connection], 'POST /connections/c1/test': () => answers.shift() });
    window.history.pushState(null, '', '/connections');
    show(<App />);
    const test = await screen.findByRole('button', { name: 'Try: Studio' });
    await userEvent.click(test);
    expect(await screen.findByText(/The token expires on .*2027/)).toBeInTheDocument();
    await userEvent.click(test);
    expect(await screen.findByText('The connection works.')).toBeInTheDocument();
    await userEvent.click(test);
    expect(await screen.findByText(/The token was not accepted/)).toBeInTheDocument();
  });
});

describe('the dashboard', () => {
  it.each([['en', 'Mock AI (no language model)'], ['fi', 'Jäljitelmätekoäly (ei kielimallia)']] as const)('names the kind of the provider in the language of the page (%s)', async (locale, name) => {
    const none = { active: 0, waiting: 0, paused: 0, pendingApprovals: 0, succeeded: 0, failed: 0, cancelled: 0, averageSeconds: null, tokensIn: 5, tokensOut: 5, cost: null, publishedWorkflows: 0, daily: [], failedSteps: [], agents: [], workflows: [] };
    server({ 'GET /auth/status': ways(), 'GET /me': me('admin', locale), 'GET /dashboard': { ...none, providers: [{ provider: 'mock', model: 'mock-1', steps: 2, tokens: 10, cost: null }] } });
    show(<MemoryRouter><Dashboard /></MemoryRouter>, locale);
    const row = (await screen.findByRole('rowheader', { name: 'mock-1' })).closest('tr')!;
    expect(within(row).getByText(name)).toBeInTheDocument();
    expect(within(row).queryByText('mock')).toBeNull();
  });
});

describe('the component library', () => {
  it('finds components by words in both languages and adds with the keyboard', async () => {
    const add = vi.fn();
    show(<Library onAdd={add} />, 'en');
    await userEvent.type(screen.getByRole('searchbox'), 'hyväksyntä');
    const found = screen.getByRole('button', { name: /human approval/i });
    found.focus();
    await userEvent.keyboard('{Enter}');
    expect(add.mock.calls[0]![0].type).toBe('human.approval');
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});

describe('values and numbers', () => {
  it('shows objects with sentences one below the other, not in the columns of a table', () => {
    const plan = 'Ask the IT support to close the accounts on the last working day.';
    show(<ValueView value={{ items: [{ code: 'IAM-2', plan }, { code: 'MFA-2', plan: 'Short' }] }} names={{ field: (p) => (p === 'items.plan' ? 'Proposal' : null) }} />);
    expect(screen.queryByRole('table')).toBeNull();
    const [first, second] = screen.getAllByRole('listitem');
    expect(first).toHaveTextContent(plan);
    expect(first).toHaveTextContent('Proposal');
    expect(second).toHaveTextContent('MFA-2');
  });

  it('shows results so that a person can read them, and markup as text', () => {
    show(<ValueView value={{ ok: true, sum: 1234.5, file: { id: 'd', name: 'invoice.pdf', mime: 'application/pdf', size: 3 }, rows: [{ a: 1 }, { a: '<img src=x onerror=alert(1)>' }], empty: null }} />, 'fi');
    expect(screen.getByText('Kyllä')).toBeInTheDocument();
    expect(screen.getByText(/1\s234,5/)).toBeInTheDocument();
    expect(screen.getByText('invoice.pdf')).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('<img src=x');
    expect(document.querySelector('img')).toBeNull();
  });

  it('makes a link only of a value that is nothing but a web address', () => {
    show(<ValueView value={{ a: 'https://quality.example.com/#/runs/1', b: 'See https://example.com', c: 'javascript:alert(1)', d: 'https://a b' }} />, 'en');
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://quality.example.com/#/runs/1');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('gives round marks for the axis', () => {
    expect(ticks(0)).toEqual([0, 1]);
    expect(ticks(3)).toEqual([0, 1, 2, 3]);
    expect(ticks(870)).toEqual([0, 250, 500, 750, 1000]);
    expect(ticks(200, 'seconds')).toEqual([0, 60, 120, 180, 240]);
  });

  it('tells times in words', () => {
    function Times() {
      const { duration } = useI18n();
      return <p>{[0.42, 65, 7200, 90_000].map(duration).join(' | ')}</p>;
    }
    show(<Times />, 'fi');
    expect(screen.getByText('0,4 s | 1 min 5 s | 2 h | 1 pv 1 h')).toBeInTheDocument();
  });
});
