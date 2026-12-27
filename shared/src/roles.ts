/** The roles inside one organisation, and what each may do. The server enforces them; the client only hides what would be refused. */

export type Role = 'viewer' | 'operator' | 'editor' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'operator', 'editor', 'admin'];

export type Permission =
  /** See workflows, runs (sensitive values hidden), approvals, documents' names and statistics. */
  | 'view'
  /** Start, pause, resume and cancel runs, upload and open documents. */
  | 'run'
  /** Decide on approvals, within the role that the approval asks for. */
  | 'approve'
  /** Make and publish workflows, triggers, agents and knowledge. */
  | 'edit'
  /** See the hidden values of a run. Every time is written to the audit log. */
  | 'reveal'
  /** Connections, MCP servers and their tools, people, API keys, settings and the audit log. */
  | 'admin';

const GRANTS: Record<Role, readonly Permission[]> = {
  viewer: ['view'],
  operator: ['view', 'run', 'approve'],
  editor: ['view', 'run', 'approve', 'edit', 'reveal'],
  admin: ['view', 'run', 'approve', 'edit', 'reveal', 'admin'],
};

export const can = (role: Role, permission: Permission): boolean => GRANTS[role].includes(permission);
export const atLeast = (role: Role, needed: Role): boolean => ROLES.indexOf(role) >= ROLES.indexOf(needed);
