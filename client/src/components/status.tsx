import { Ban, Check, CircleDashed, CirclePause, Clock, FlaskConical, LoaderCircle, Minus, RotateCcw, UserX, X, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';

type Tone = 'good' | 'bad' | 'warn' | 'busy' | 'quiet';
const LOOK: Record<string, [Tone, LucideIcon]> = {
  running: ['busy', LoaderCircle],
  waiting: ['warn', Clock],
  paused: ['quiet', CirclePause],
  succeeded: ['good', Check],
  failed: ['bad', X],
  cancelled: ['quiet', Ban],
  pending: ['quiet', CircleDashed],
  ready: ['busy', CircleDashed],
  retrying: ['warn', RotateCcw],
  skipped: ['quiet', Minus],
  approved: ['good', Check],
  rejected: ['bad', X],
  expired: ['quiet', Clock],
  ok: ['good', Check],
  error: ['bad', X],
  denied: ['bad', UserX],
  simulated: ['quiet', FlaskConical],
};

/** The state in words and with an icon, never only in colour. */
export function Status({ status, small }: { status: string; small?: boolean }) {
  const { maybe } = useI18n();
  const [tone, Icon] = LOOK[status] ?? ['quiet', CircleDashed];
  return (
    <span className={`status status--${tone} ${small ? 'status--small' : ''} ${status === 'running' ? 'status--moving' : ''}`}>
      <Icon size={small ? 12 : 14} aria-hidden="true" />
      {maybe(`status.${status}`) ?? status}
    </span>
  );
}
