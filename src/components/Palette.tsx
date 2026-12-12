import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Highlight } from './ui';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  group?: string;
  run: () => void;
}

export function Palette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands
      .map((command) => {
        const label = command.label.toLowerCase();
        const hay = `${label} ${command.hint ?? ''} ${command.group ?? ''}`.toLowerCase();
        let score = 999;
        if (label.startsWith(q)) score = 0;
        else if (label.includes(q)) score = 1;
        else if (hay.includes(q)) score = 2;
        return { command, score };
      })
      .filter((item) => item.score < 999)
      .sort((a, b) => a.score - b.score)
      .map((item) => item.command);
  }, [commands, query]);

  if (!open) return null;

  const run = (command?: PaletteCommand) => {
    if (!command) return;
    onClose();
    setTimeout(() => command.run(), 0);
  };

  return (
    <div className="palette-overlay" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" size={15} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(matches.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(matches[index]);
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            placeholder="Type a command…"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>

        <div className="palette-list">
          {matches.map((command, i) => (
            <button
              key={command.id}
              className={`palette-item ${i === index ? 'active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(command)}
            >
              <span className="palette-icon">
                <Icon name={command.icon} size={13} />
              </span>
              <span className="palette-label">
                <Highlight text={command.label} query={query} />
              </span>
              {command.hint && <span className="palette-hint">{command.hint}</span>}
              {command.group && <span className="palette-group">{command.group}</span>}
            </button>
          ))}
          {!matches.length && <div className="palette-empty">No matches</div>}
        </div>
      </div>
    </div>
  );
}
