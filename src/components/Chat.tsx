import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { ChatMessage, GeneratedMediaRef } from '../types';
import type { AgentProgress } from '../lib/agent';
import { Icon, Logo } from './Icon';
import { MessageView } from './MessageView';
import { Spinner } from './ui';

const SUGGESTIONS = [
  { icon: 'wand', title: 'Build a landing page', prompt: 'Build a polished single-page landing page for a product I will describe. Use plain HTML/CSS, no build step.' },
  { icon: 'search', title: 'Explain this codebase', prompt: 'Explore this workspace and explain the architecture, entry points and anything that looks risky.' },
  { icon: 'terminal', title: 'Fix the failing build', prompt: 'Find out why the build or tests fail, fix it, and verify the fix.' },
  { icon: 'layers', title: 'Plan a feature', prompt: 'Plan (do not implement) a feature I will describe. List files, steps, risks and how to verify.' },
];

export function Chat({
  messages,
  running,
  progress,
  queuedPrompts,
  workspaceLabel,
  hasWorkspace,
  onConnect,
  onSuggestion,
  onBuildPlan,
  onRemoveQueuedPrompt,
  onSaveMedia,
  onTeach,
}: {
  messages: ChatMessage[];
  running: boolean;
  progress: (AgentProgress & { startedAt: number }) | null;
  queuedPrompts: { id: string; text: string }[];
  workspaceLabel?: string;
  hasWorkspace: boolean;
  onConnect: () => void;
  onSuggestion: (prompt: string) => void;
  onBuildPlan: () => void;
  onRemoveQueuedPrompt: (id: string) => void;
  onSaveMedia: (media: GeneratedMediaRef) => void;
  onTeach?: (text: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const [activeSectionIndex, setActiveSectionIndex] = useState(0);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [showGoBottom, setShowGoBottom] = useState(false);
  // Build minimap sections and action flags in one pass over the message list.
  const sectionData = useMemo(() => {
    const indices: number[] = [];
    const weights: number[] = [];
    const actions: boolean[] = [];
    let activeSection = -1;
    messages.forEach((message, index) => {
      if (message.role === 'user') {
        indices.push(index);
        weights.push(0);
        actions.push(false);
        activeSection += 1;
      }
      if (activeSection < 0) return;
      weights[activeSection] += (message.content?.length ?? 0) + (message.toolCalls?.length ?? 0) * 160;
      if (message.role === 'assistant' && message.toolCalls?.length) actions[activeSection] = true;
    });
    return {
      sections: indices.map((index) => messages[index]),
      weights,
      actions,
    };
  }, [messages]);
  const { sections: conversationSections, weights: sectionWeights, actions: sectionActions } = sectionData;
  const latestPromptId = conversationSections[conversationSections.length - 1]?.id ?? null;
  const latestPromptIdRef = useRef(latestPromptId);
  const maxWeight = Math.max(1, sectionWeights.reduce((max, weight) => Math.max(max, weight), 1));
  const stopLength = (index: number): number => {
    const t = Math.sqrt(sectionWeights[index] / maxWeight);
    return Math.max(9, Math.round((9 + t * 16) / 2) * 2);
  };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
      stickRef.current = atBottom;
      setShowGoBottom(!atBottom);
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const anchors = el.querySelectorAll<HTMLElement>('[data-chat-section="user"]');
        const threshold = el.getBoundingClientRect().top + 120;
        let current = 0;
        anchors.forEach((anchor, index) => {
          if (anchor.getBoundingClientRect().top <= threshold) current = index;
        });
        setActiveSectionIndex(current);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (latestPromptId !== latestPromptIdRef.current) {
      latestPromptIdRef.current = latestPromptId;
      stickRef.current = true;
    }
    if (!stickRef.current) return;
    el.scrollTop = el.scrollHeight;
    setShowGoBottom(false);
    setActiveSectionIndex(Math.max(0, conversationSections.length - 1));
  }, [latestPromptId, messages, progress, queuedPrompts, conversationSections.length]);

  const jumpToSection = (sectionIndex: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    // Collapse the map on selection so it doesn't stay open.
    setMapExpanded(false);
    stickRef.current = sectionIndex === conversationSections.length - 1;
    el.querySelectorAll<HTMLElement>('[data-chat-section="user"]')[sectionIndex]
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveSectionIndex(sectionIndex);
  };

  // Click outside the map to collapse it.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!mapExpanded) return;
      if (mapRef.current && !mapRef.current.contains(event.target as Node)) {
        setMapExpanded(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [mapExpanded]);

  // Scroll-wheel navigation over the collapsed map: step through sections smoothly.
  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    let acc = 0;
    let last = 0;
    const STEP = 42;
    const COOLDOWN = 90;
    const onWheel = (event: WheelEvent) => {
      if (mapExpanded || conversationSections.length < 2) return;
      event.preventDefault();
      event.stopPropagation();
      const now = performance.now();
      if (now - last < COOLDOWN && Math.abs(acc) < STEP) return;
      acc += event.deltaY;
      if (Math.abs(acc) < STEP) return;
      const dir = acc > 0 ? 1 : -1;
      acc = 0;
      last = now;
      const next = Math.min(
        Math.max(activeSectionIndex + dir, 0),
        conversationSections.length - 1,
      );
      if (next !== activeSectionIndex) jumpToSection(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [mapExpanded, activeSectionIndex, conversationSections.length]);

  const lastAssistantIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return i;
    }
    return -1;
  }, [messages]);

  const sectionHasActions = (sectionIndex: number): boolean => sectionActions[sectionIndex] ?? false;

  return (
    <div className={`chat-shell${conversationSections.length ? ' has-conversation-map' : ''}`}>
      <div className="chat" ref={scrollerRef}>
        {!!queuedPrompts.length && (
          <section className="queued-prompts" aria-label="Queued messages">
            <div className="queued-prompts-title">
              <Icon name="clock" size={12} />
              <span>Up next</span>
              <span className="queued-count">{queuedPrompts.length}</span>
            </div>
            {queuedPrompts.map((prompt, index) => (
              <div className="queued-prompt" key={prompt.id} title={prompt.text}>
                <span className="queued-prompt-index">{index + 1}</span>
                <span className="queued-prompt-text">{prompt.text || 'Review attached files'}</span>
                <button
                  className="icon-btn tiny"
                  onClick={() => onRemoveQueuedPrompt(prompt.id)}
                  title="Remove from queue"
                  aria-label="Remove queued message"
                >
                  <Icon name="x" size={11} />
                </button>
              </div>
            ))}
          </section>
        )}
        {messages.length === 0 ? (
          <div className="empty-state">
            <div className="empty-brand">
              <Logo size={44} />
              <div>
                <h1>szrai</h1>
                <p>An agent that works on your real files, with any model you bring.</p>
              </div>
            </div>

            {!hasWorkspace ? (
              <button className="connect-card" onClick={onConnect}>
                <span className="connect-icon">
                  <Icon name="folder" size={18} />
                </span>
                <span>
                  <strong>Open a folder to begin</strong>
                  <em>Folder access works in the browser. The optional local bridge adds shell commands and dev-server previews.</em>
                </span>
                <Icon name="chevronRight" size={16} />
              </button>
            ) : (
              <div className="workspace-note">
                <Icon name="folder" size={12} />
                connected to <strong>{workspaceLabel}</strong>
              </div>
            )}

            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s.title} className="suggestion" onClick={() => onSuggestion(s.prompt)}>
                  <span className="suggestion-icon">
                    <Icon name={s.icon} size={14} />
                  </span>
                  <span className="suggestion-title">{s.title}</span>
                  <Icon name="arrowUp" size={13} className="suggestion-go" />
                </button>
              ))}
            </div>

            <div className="empty-hints">
              <span><kbd>⌘K</kbd> commands</span>
              <span><kbd>@</kbd> attach files</span>
              <span><kbd>/</kbd> slash commands</span>
              <span><kbd>⇧Tab</kbd> plan mode</span>
            </div>
          </div>
        ) : (
          <div className="messages">
            {messages.map((message, i) => {
              const isSection = message.role === 'user';
              return (
                <div
                  key={message.id}
                  id={isSection ? `chat-section-${message.id}` : undefined}
                  data-chat-section={isSection ? 'user' : undefined}
                >
                  <MessageView
                    message={message}
                    streaming={running}
                    isLast={i === messages.length - 1}
                    canBuildPlan={!running && i === lastAssistantIndex}
                    onBuildPlan={onBuildPlan}
                    onSaveMedia={onSaveMedia}
                    workspaceReady={hasWorkspace}
                    onTeach={onTeach}
                  />
                </div>
              );
            })}
            {progress && <AgentProgressView progress={progress} />}
            <div className="chat-spacer" />
          </div>
        )}
      </div>
      {showGoBottom && (
        <button
          type="button"
          className="chat-go-bottom"
          onClick={() => {
            const el = scrollerRef.current;
            if (!el) return;
            stickRef.current = true;
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            setShowGoBottom(false);
          }}
          aria-label="Go to bottom"
          title="Go to bottom"
        >
          <Icon name="chevronDown" size={14} />
          <span>Go to bottom</span>
        </button>
      )}
      {!!conversationSections.length && (
            <nav
              ref={mapRef}
              className={`conversation-map${mapExpanded ? ' expanded' : ' collapsed'}${!mapExpanded ? ' wheelable' : ''}`}
              aria-label="Jump to a chat section"
            >
              <button
                className="conversation-map-label"
                type="button"
                onClick={() => setMapExpanded((open) => !open)}
                aria-expanded={mapExpanded}
                title={mapExpanded ? 'Collapse conversation map' : 'Maximize conversation map'}
                aria-label={mapExpanded ? 'Collapse map' : 'Maximize map'}
              >
                <span>MAP</span>
                <Icon name={mapExpanded ? 'chevronUp' : 'chevronDown'} size={9} />
              </button>
              <div
                className="conversation-map-track"
                style={
                  {
                    '--map-progress': `${((Math.min(Math.max(activeSectionIndex, 0) + 1, conversationSections.length) /
                      Math.max(1, conversationSections.length)) *
                      100).toFixed(1)}%`,
                  } as CSSProperties
                }
              >
                {conversationSections.map((message, index) => {
                  const title = message.content.trim().replace(/\s+/g, ' ') || 'Review attached files';
                  const hasActions = sectionHasActions(index);
                  return (
                    <button
                      key={message.id}
                      type="button"
                      className={`conversation-map-stop${index === activeSectionIndex ? ' active' : ''}${hasActions ? ' has-actions' : ''}`}
                      onClick={() => jumpToSection(index)}
                      title={`${index + 1}. ${title}${hasActions ? ' · actions' : ''}`}
                      aria-label={`Jump to section ${index + 1}: ${title}${hasActions ? ', with actions' : ''}`}
                      aria-current={index === activeSectionIndex ? 'location' : undefined}
                      style={{ '--stop-w': `${stopLength(index)}px`, '--stop-i': index } as CSSProperties}
                    >
                      <span className="map-stop-preview" role="tooltip">
                        <em>{String(index + 1).padStart(2, '0')}</em>
                        <span>{title.slice(0, 72)}</span>
                        {hasActions && <i>actions</i>}
                      </span>
                      {mapExpanded ? (
                        <span className="map-stop-number">{String(index + 1).padStart(2, '0')}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
             
              {mapExpanded && (
                <div className="conversation-map-expanded" aria-label="Conversation sections">
                  <div className="conversation-map-expanded-title">
                    <strong>Conversation map</strong>
                    <span>{conversationSections.length} sections</span>
                  </div>
                  <div className="conversation-map-list">
                    {conversationSections.map((message, index) => {
                      const title = message.content.trim().replace(/\s+/g, ' ') || 'Review attached files';
                      const hasActions = sectionHasActions(index);
                      return (
                        <button
                          key={message.id}
                          type="button"
                          className={`conversation-map-item${index === activeSectionIndex ? ' active' : ''}${hasActions ? ' has-actions' : ''}`}
                          onClick={() => jumpToSection(index)}
                          title={title}
                        >
                          <span>{String(index + 1).padStart(2, '0')}</span>
                          <em>{title}</em>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </nav>
      )}
    </div>
  );
}

function AgentProgressView({ progress }: { progress: AgentProgress & { startedAt: number } }) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [progress.startedAt]);

  const elapsed = Math.floor(Math.max(0, now - progress.startedAt) / 1000);
  const duration = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

  return (
    <div className={`agent-progress phase-${progress.phase}`} role="status" aria-live="polite">
      <span className="progress-indicator" aria-hidden="true">
        {progress.phase === 'approval' ? <Icon name="shield" size={14} /> : <Spinner size={14} />}
      </span>
      <div className="progress-content">
        <div className="progress-meta">
          <span className="progress-live"><i /> {progress.phase === 'approval' ? 'Approval needed' : 'szrai is working'}</span>
          {progress.provider && (
            <span className="progress-provider">
              {progress.owner === 'subagent' ? 'subagent' : 'lead'} · {progress.provider}
            </span>
          )}
          {progress.step > 0 && (
            <span className="progress-step">step {progress.step} / {progress.maxSteps || '∞'}</span>
          )}
        </div>
        <strong>{progress.label}</strong>
        {progress.detail && <span className="progress-detail">{progress.detail}</span>}
      </div>
      <time className="progress-time" aria-hidden="true">{duration}</time>
    </div>
  );
}
