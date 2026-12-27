import { nameOf } from '@awt/shared';
import type { ToolCall } from '../api/types.ts';
import { useI18n } from '../i18n/index.tsx';
import { ValueView, type Names } from './ui.tsx';

/** The name of a tool: a tool of the application has words of its own, and a tool of a server the name that the server gives. */
export function useToolName(): (tool: string) => string {
  const { maybe } = useI18n();
  return (tool) => maybe(`tool.${tool}`) ?? tool;
}

/** What a tool was given and what it answered. */
export function ToolCallValues({ call }: { call: ToolCall }) {
  const { t, text, maybe } = useI18n();
  const names = (side: 'input' | 'output'): Names => ({
    field: (path) => {
      const word = nameOf(maybe(`tool.${call.tool}`) ? 'builtin' : 'tool', side, path);
      return word && text(word);
    },
  });
  return (
    <>
      <h3>{t('tools.arguments')}</h3>
      <ValueView value={call.arguments} names={names('input')} />
      <h3>{t('tools.result')}</h3>
      <ValueView value={call.result} names={names('output')} />
    </>
  );
}
