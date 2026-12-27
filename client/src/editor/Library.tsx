import { NODE_TYPES, type NodeGroup, type NodeType } from '@awt/shared';
import { useMemo, useState } from 'react';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { SearchBox } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';
import { DRAG_TYPE } from './Canvas.tsx';

const GROUPS: NodeGroup[] = ['ai', 'documents', 'data', 'flow', 'people', 'actions'];

export function Library({ onAdd }: { onAdd: (type: NodeType) => void }) {
  const { t, text } = useI18n();
  const [search, setSearch] = useState('');
  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return NODE_TYPES.filter((n) => n.type !== 'start' && words.every((w) => `${n.label.en} ${n.label.fi} ${text(n.description)} ${n.keywords ?? ''} ${n.type}`.toLowerCase().includes(w)));
  }, [search, text]);
  return (
    <div className="library">
      <h2>{t('editor.library')}</h2>
      <SearchBox value={search} onChange={setSearch} label={t('editor.searchLibrary')} />
      <p className="field__hint">{t('editor.libraryHint')}</p>
      {found.length === 0 && <p className="muted">{t('editor.noComponents')}</p>}
      {GROUPS.map((g) => {
        const items = found.filter((n) => n.group === g);
        if (items.length === 0) return null;
        return (
          <section key={g}>
            <h3>{t(`group.${g}`)}</h3>
            <ul className="plain-list">
              {items.map((n) => (
                <li key={n.type}>
                  <button
                    type="button"
                    className="library__item"
                    draggable
                    title={text(n.description)}
                    onClick={() => onAdd(n)}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_TYPE, n.type);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                  >
                    <NodeIcon type={n.type} />
                    <span>{text(n.label)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
