import { nodeType } from '@awt/shared';
import {
  AlignLeft, Bell, Binary, Bot, CircleHelp, Clock, FileCheck, FileDown, FilePlus, FileText, Flag, Gauge, GitFork, Globe, Languages, Library, ListChecks, Mail, MessageSquareCheck, Play, Plug, ScanText, Send,
  ShieldAlert, ShieldCheck, Shuffle, Sparkles, Split, Table, Tags, UserCheck, Variable, Workflow, type LucideIcon,
} from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  'align-left': AlignLeft, bell: Bell, binary: Binary, bot: Bot, clock: Clock, 'file-check': FileCheck, 'file-down': FileDown, 'file-plus': FilePlus, 'file-text': FileText, flag: Flag, gauge: Gauge, 'git-fork': GitFork, globe: Globe,
  languages: Languages, library: Library, 'list-checks': ListChecks, mail: Mail, 'message-square-check': MessageSquareCheck, play: Play, plug: Plug, 'scan-text': ScanText, send: Send,
  'shield-alert': ShieldAlert, 'shield-check': ShieldCheck, shuffle: Shuffle, sparkles: Sparkles, split: Split, table: Table, tags: Tags, 'user-check': UserCheck, variable: Variable, workflow: Workflow,
};
export const hasIcon = (name: string): boolean => Object.hasOwn(ICONS, name);

/** The icon of a kind of step, on the colour of its group. */
export function NodeIcon({ type, size = 16 }: { type: string; size?: number }) {
  const info = nodeType(type);
  const Icon = ICONS[info?.icon ?? ''] ?? CircleHelp;
  return (
    <span className={`node-icon group-${info?.group ?? 'flow'}`} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
