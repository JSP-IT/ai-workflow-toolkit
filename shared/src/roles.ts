/** The roles inside one organisation, and what each may do. The server enforces them; the client only hides what would be refused. */

export type Role = 'viewer' | 'auditor' | 'operator' | 'editor' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'auditor', 'operator', 'editor', 'admin'];
/** The roles of which each has everything of the one before. The auditor is beside them: a viewer who also sees the administration. */
export type Level = Exclude<Role, 'auditor'>;
const LEVELS: readonly Level[] = ['viewer', 'operator', 'editor', 'admin'];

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
  /** See the audit log, the people and their roles, the API keys by name, and the settings of connections without secrets. */
  | 'inspect'
  /** Change connections, MCP servers and their tools, people, API keys and settings. */
  | 'admin';

const GRANTS: Record<Role, readonly Permission[]> = {
  viewer: ['view'],
  auditor: ['view', 'inspect'],
  operator: ['view', 'run', 'approve'],
  editor: ['view', 'run', 'approve', 'edit', 'reveal'],
  admin: ['view', 'run', 'approve', 'edit', 'reveal', 'inspect', 'admin'],
};

export const can = (role: Role, permission: Permission): boolean => GRANTS[role].includes(permission);
/** For approvals and notifications that name a level. Not for deciding what a role may do: that is `can`. */
export const atLeast = (role: Role, needed: Level): boolean => LEVELS.indexOf(role === 'auditor' ? 'viewer' : role) >= LEVELS.indexOf(needed);
export const levelsOf = (role: Role): Level[] => LEVELS.filter((l) => atLeast(role, l));
