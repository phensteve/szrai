import { useEffect, useRef, useState } from 'react';
import type { ChatMessage, GeneratedMediaRef } from '../types';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { ToolCard } from './ToolCard';
import { CopyButton } from './ui';
import { loadGeneratedMedia } from '../lib/generatedMediaStore';
import { stripThoughtMarkup } from '../lib/reasoning';

function timeOf(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function MessageView({
  message,
  streaming,
  isLast,
  canBuildPlan,
  onBuildPlan,
  onSaveMedia,
  workspaceReady,
  onTeach,
}: {
  message: ChatMessage;
  streaming: boolean;
  isLast: boolean;
  canBuildPlan: boolean;
  onBuildPlan: () => void;
  onSaveMedia: (media: GeneratedMediaRef) => void;
  workspaceReady: boolean;
  onTeach?: (text: string) => void;
}) {
  const [showAttachments, setShowAttachments] = useState(false);
  const [workSummaryOpen, setWorkSummaryOpen] = useState(false);
  const workSummaryAutoOpened = useRef(false);

  useEffect(() => {
    if (!message.toolCalls?.length) return;
    if (isLast && streaming) {
      workSummaryAutoOpened.current = true;
      setWorkSummaryOpen(true);
    }
    if (!workSummaryAutoOpened.current) return;
    const timer = window.setTimeout(() => setWorkSummaryOpen(false), 2000);
    return () => window.clearTimeout(timer);
  }, [isLast, message.toolCalls, streaming]);

  if (message.role === 'user') {
    return (
      <article className="msg msg-user">
        <div className="msg-user-card">
          <div className="msg-user-text">{message.content}</div>
          {!!message.attachments?.length && (
            <div className="attach-row">
              {message.attachments.map((a, index) => (
                <button key={`${a.path}:${index}`} className="attach-chip" onClick={() => setShowAttachments((v) => !v)}>
                  <Icon name="file" size={11} />
                  {a.path}{a.sizeBytes ? ` · ${(a.sizeBytes / 1024).toFixed(0)} KB` : ''}
                </button>
              ))}
            </div>
          )}
          {showAttachments && !!message.attachments?.length && (
            <div className="attach-preview">
              {message.attachments.map((a, index) => (
                <div key={`${a.path}:${index}`}>
                  <div className="attach-preview-head">
                    {a.path}{a.mimeType ? ` · ${a.mimeType}` : ''}
                  </div>
                  <pre>{a.content.slice(0, 4000)}</pre>
                </div>
              ))}
            </div>
          )}
          <div className="msg-meta">
            {timeOf(message.createdAt)}
            {onTeach && message.content.trim().length >= 8 && !message.content.startsWith('/') && (
              <button
                className="chip-btn"
                title="Teach this to szrai as a standing preference"
                onClick={() => onTeach(message.content)}
              >
                <Icon name="sparkles" size={10} /> Remember
              </button>
            )}
          </div>
        </div>
      </article>
    );
  }

  if (message.role === 'system') {
    return <div className="msg-system">{message.content}</div>;
  }

  const visibleContent = stripThoughtMarkup(message.content, message.revealThought ?? false);
  const hasBody = visibleContent.trim().length > 0;
  const hasReasoning = !!message.reasoning?.trim();
  const busy = streaming && isLast && !hasBody && !message.toolCalls?.length;
  const thoughtSeconds = Math.max(1, Math.round((message.thoughtDurationMs ?? 0) / 1000));
  const actions = [...new Set((message.toolCalls ?? []).map((call) => call.name.replace(/_/g, ' ')))];

  return (
    <article className="msg msg-assistant">
      <div className="msg-rail" />
      <div className="msg-main">
        <div className="msg-head">
          <span className="agent-badge">
            <Icon name="sparkles" size={11} /> szrai
          </span>
          {message.plan && (
            <span className="tag plan">
              <Icon name="layers" size={10} /> plan
            </span>
          )}
          {message.provider && (
            <span className="tag model" title={`${message.provider} · ${message.model ?? ''}`}>
              {message.provider}
              {message.model ? ` · ${message.model.split('/').pop()}` : ''}
            </span>
          )}
          <span className="msg-time">{timeOf(message.createdAt)}</span>
          {hasBody && <CopyButton value={visibleContent} label="Copy" />}
        </div>

        {message.thoughtDurationMs !== undefined && !(message.revealThought ?? false) && (
          <div className="thought-summary" title={actions.length ? `Activity: ${actions.join(', ')}` : 'Private reasoning hidden'}>
            <Icon name="brain" size={10} />
            <span>thought {thoughtSeconds}s</span>
          </div>
        )}

        {hasReasoning && (
          <details className="thought-details" open={!hasBody}>
            <summary><Icon name="brain" size={12} /> Model reasoning <span>{thoughtSeconds}s</span></summary>
            <pre>{message.reasoning}</pre>
          </details>
        )}

        {!!message.toolCalls?.length && (
          <details
            className="work-summary"
            open={workSummaryOpen}
            onToggle={(event) => setWorkSummaryOpen(event.currentTarget.open)}
          >
            <summary><Icon name="sparkles" size={12} /> Work summary <span>{message.toolCalls.length} actions</span></summary>
            <ul>
              {message.toolCalls.map((call) => (
                <li key={call.id}>
                  <Icon name={call.status === 'ok' ? 'check' : call.status === 'error' ? 'alert' : 'clock'} size={11} />
                  <span>{call.name.replace(/_/g, ' ')}</span>
                  <em>{call.status}</em>
                </li>
              ))}
            </ul>
          </details>
        )}

        {busy && (
          <div className="thinking">
            <span className="eq"><i /><i /><i /></span>
            <span>working</span>
          </div>
        )}

        {hasReasoning && !hasBody && !busy && (
          <p className="empty-response">
            {message.finishReason === 'length'
              ? 'The model used its whole output budget while reasoning and never answered. Raise “Max tokens” in Settings, or switch models.'
              : 'The model returned reasoning but no answer. Try again, raise “Max tokens”, or switch models.'}
          </p>
        )}

        {!hasBody && !busy && !hasReasoning && message.thoughtDurationMs !== undefined && (
          <p className="empty-response">
            {message.finishReason === 'length'
              ? 'No answer — the model used its whole output budget while reasoning. Raise “Max tokens” in Settings, or switch models.'
              : 'No response received. The model returned no visible text (likely spent its budget on hidden reasoning). Try again, raise “Max tokens”, or switch models.'}
          </p>
        )}

        {hasBody && <Markdown content={visibleContent} />}

        {!!message.media?.length && (
          <div className="generated-media">
            {message.media.map((media) => (
              <GeneratedMediaView
                key={media.id}
                media={media}
                onSave={() => onSaveMedia(media)}
                workspaceReady={workspaceReady}
              />
            ))}
          </div>
        )}

        {!!message.toolCalls?.length && (
          <div className="tool-stack">
            {message.toolCalls.map((call) => (
              <ToolCard key={call.id} call={call} />
            ))}
          </div>
        )}

        {message.error && (
          <div className="error-block">
            <Icon name="alert" size={14} />
            <div>
              <strong>Request failed</strong>
              <pre>{message.error}</pre>
            </div>
          </div>
        )}

        {message.plan && canBuildPlan && (
          <button className="build-plan-btn" onClick={onBuildPlan}>
            <Icon name="play" size={13} />
            Build this plan
          </button>
        )}

        {message.usage && (
          <div className="msg-usage">
            {message.usage.input.toLocaleString()} in · {message.usage.output.toLocaleString()} out
          </div>
        )}
      </div>
    </article>
  );
}

export function GeneratedMediaView({
  media,
  onSave,
  workspaceReady,
}: {
  media: GeneratedMediaRef;
  onSave: () => void;
  workspaceReady: boolean;
}) {
  const figureRef = useRef<HTMLElement | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = figureRef.current;
    if (!element) return;
    if (!('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '240px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [media.id]);

  useEffect(() => {
    setError('');
    setUrl('');
    if (!visible) return;
    if (media.dataUrl) {
      setUrl(media.dataUrl);
      return;
    }
    let active = true;
    let objectUrl = '';
    void loadGeneratedMedia(media.id)
      .then((blob) => {
        if (!blob) throw new Error('Generated file is missing from this browser’s media storage.');
        objectUrl = URL.createObjectURL(blob);
        if (active) setUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [media.id, media.dataUrl, visible]);

  const isAudio = media.kind === 'audio' || media.mimeType.startsWith('audio/');
  const isVideo = media.kind === 'video' || media.mimeType.startsWith('video/');
  const isHtml = media.mimeType === 'text/html';

  return (
    <figure className="generated-media-card" ref={figureRef}>
      <div className="generated-media-title">
        <span>{media.kind}</span>
        <span>{media.provider} · {media.model}</span>
      </div>
      {url ? (
        isAudio ? (
          <audio src={url} controls preload="metadata" style={{ width: '100%' }} />
        ) : isVideo ? (
          <video src={url} controls preload="none" playsInline />
        ) : isHtml ? (
          <iframe src={url} title={media.filename} sandbox="allow-scripts" style={{ width: '100%', minHeight: 320, border: 0, borderRadius: 8 }} />
        ) : (
          <img src={url} alt={`Generated ${media.kind}: ${media.filename}`} />
        )
      ) : (
        <div className="generated-media-placeholder">{error || (visible ? 'Loading generated media…' : 'Media loads when it comes into view.')}</div>
      )}
      {!error && (
        <figcaption className="generated-media-actions">
          {url && (
            <a className="btn tiny" href={url} download={media.filename}>
              <Icon name="download" size={11} /> Download
            </a>
          )}
          <button className="btn tiny" onClick={onSave} disabled={!workspaceReady} title={workspaceReady ? 'Save to the linked workspace' : 'Link a workspace first'}>
            <Icon name="save" size={11} /> Save to workspace
          </button>
          <span>{(media.sizeBytes / 1024 / 1024).toFixed(2)} MB</span>
        </figcaption>
      )}
    </figure>
  );
}
