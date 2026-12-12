import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';

export interface ComposerProps {
  running: boolean;
  mode: 'build' | 'plan';
  files: string[];
  activeLabel?: string;
  activeModel?: string;
  contextTokens: number;
  contextLimit: number;
  onSend: (text: string, attachments: string[], files?: File[]) => void;
  onStop: () => void;
  onModeChange: (mode: 'build' | 'plan') => void;
  onOpenModels: () => void;
  onAction: (action: string) => void;
  /** Teach a standing preference without sending it to the model. */
  onLearn?: (text: string) => void;
  /** Optional: when truthy, voice input is disabled (e.g. during agent runs). */
  disabledTools?: string[];
  /** Optional: post-process dictated text with an AI provider (cleanup/formatting). */
  enhanceTranscript?: (raw: string) => Promise<string>;
}

const COMMANDS = [
  { id: 'plan', label: '/plan', hint: 'switch to read-only planning mode' },
  { id: 'build', label: '/build', hint: 'switch to build mode' },
  { id: 'init', label: '/init', hint: 'create an AGENTS.md describing this project' },
  { id: 'fix', label: '/fix', hint: 'find and fix the errors' },
  { id: 'test', label: '/test', hint: 'run tests and fix failures' },
  { id: 'explain', label: '/explain', hint: 'explain the selected area or file' },
  { id: 'image', label: '/image', hint: 'generate an image from a prompt or reference' },
  { id: 'video', label: '/video', hint: 'generate a video from a prompt or reference' },
  { id: 'compact', label: '/compact', hint: 'start a fresh chat with a summary' },
  { id: 'learn', label: '/learn', hint: 'teach szrai a standing preference' },
  { id: 'clear', label: '/clear', hint: 'clear this chat' },
];

export function Composer(props: ComposerProps) {
  const {
    running,
    mode,
    files,
    activeLabel,
    activeModel,
    contextTokens,
    contextLimit,
    onSend,
    onStop,
    onModeChange,
    onOpenModels,
    onAction,
    onLearn,
    disabledTools,
    enhanceTranscript,
  } = props;

  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadError, setUploadError] = useState('');
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [index, setIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [listening, setListening] = useState(false);
  const [enhancingVoice, setEnhancingVoice] = useState(false);
  const recognitionRef = useRef<any | null>(null);
  const voiceBaseRef = useRef('');
  const voiceEnhanceAbortRef = useRef<AbortController | null>(null);
  const voiceWaveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const voiceAudioContextRef = useRef<AudioContext | null>(null);
  const voiceAnalyserRef = useRef<AnalyserNode | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceWaveRafRef = useRef<number | null>(null);

  const addUploadFiles = (selected: FileList | null) => {
    if (!selected) return;
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(selected)) {
      if (file.size > 20 * 1024 * 1024) {
        rejected.push(file.name);
      } else {
        accepted.push(file);
      }
    }
    setUploadFiles((previous) => [
      ...previous,
      ...accepted.filter((file) => !previous.some((item) =>
        item.name === file.name && item.size === file.size && item.lastModified === file.lastModified,
      )),
    ]);
    setUploadError(rejected.length ? `Files over 20 MB were skipped: ${rejected.join(', ')}` : '');
  };

  const slashQuery = useMemo(() => {
    if (mention) return null;
    const match = /^\/([a-z]*)$/.exec(value.trim());
    return match ? match[1] : null;
  }, [value, mention]);

  const slashMatches = useMemo(
    () => (slashQuery === null ? [] : COMMANDS.filter((c) => c.id.startsWith(slashQuery))),
    [slashQuery],
  );

  const mentionMatches = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLowerCase();
    return files
      .filter((path) => !attachments.includes(path))
      .map((path) => {
        const name = path.split('/').pop() ?? path;
        let score = 0;
        if (!query) score = path.split('/').length;
        else if (name.toLowerCase().startsWith(query)) score = -10;
        else if (name.toLowerCase().includes(query)) score = -5;
        else if (path.toLowerCase().includes(query)) score = 0;
        else score = 999;
        return { path, score };
      })
      .filter((item) => item.score < 999)
      .sort((a, b) => a.score - b.score || a.path.length - b.path.length)
      .slice(0, 8)
      .map((item) => item.path);
  }, [mention, files, attachments]);

  const popupOpen = mention ? mentionMatches.length > 0 : slashMatches.length > 0;
  const popupCount = mention ? mentionMatches.length : slashMatches.length;

  useEffect(() => {
    setIndex(0);
  }, [mention?.query, slashQuery]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(240, Math.max(52, el.scrollHeight))}px`;
  }, [value]);

  const detectMention = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const match = /(?:^|\s)@([\w./\-]*)$/.exec(before);
    if (match) {
      setMention({ query: match[1], start: caret - match[1].length - 1 });
    } else {
      setMention(null);
    }
  };

  const pickMention = (path: string) => {
    if (!mention) return;
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? value.length;
    const next = `${value.slice(0, mention.start)}${value.slice(caret)}`;
    const cleaned = next.replace(/\s{2,}/g, ' ').replace(/^\s+/, '');
    setAttachments((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setValue(cleaned);
    setMention(null);
    requestAnimationFrame(() => {
      textarea?.focus();
      const pos = mention.start;
      textarea?.setSelectionRange(pos, pos);
    });
  };

  const submit = () => {
    const text = value.trim();
    if (!text && !attachments.length && !uploadFiles.length) return;
    if (running) {
      onSend(text, attachments, uploadFiles);
      setValue('');
      setAttachments([]);
      setUploadFiles([]);
      setUploadError('');
      setMention(null);
      return;
    }

    if (text.startsWith('/')) {
      const command = COMMANDS.find((c) => text === c.label || text.startsWith(`${c.label} `));
      if (command) {
        const rest = text.slice(command.label.length).trim();
        setValue('');
        setAttachments([]);
        setUploadFiles([]);
        setUploadError('');
        setMention(null);
        if (command.id === 'plan') onModeChange('plan');
        if (command.id === 'build') onModeChange('build');
        if (command.id === 'image' || command.id === 'video') {
          const kind = command.id;
          onSend(
            rest
              ? `Generate a ${kind} using this prompt: ${rest}`
              : `Generate a ${kind} using the attached reference files. Ask me for a description if no reference was attached.`,
            attachments,
            uploadFiles,
          );
          return;
        }
        if (command.id === 'clear') onAction('clear');
        if (command.id === 'compact') onAction('compact');
        if (command.id === 'learn') {
          if (rest) onLearn?.(rest);
          else onAction('learn');
          return;
        }
        if (command.id === 'init') {
          onSend('Create an AGENTS.md for this project: purpose, stack, structure, conventions, how to run and test. Keep it under 60 lines.', attachments, uploadFiles);
          return;
        }
        if (command.id === 'fix') {
          onSend(rest ? `Find and fix: ${rest}` : 'Find and fix the current errors in this project. Verify the fix.', attachments, uploadFiles);
          return;
        }
        if (command.id === 'test') {
          onSend(rest ? `Run the tests and fix failures: ${rest}` : 'Run the test suite, then fix any failures.', attachments, uploadFiles);
          return;
        }
        if (command.id === 'explain') {
          onSend(rest ? `Explain ${rest}` : 'Explain the key logic in this project.', attachments, uploadFiles);
          return;
        }
        return;
      }
    }

    onSend(text, attachments, uploadFiles);
    setValue('');
    setAttachments([]);
    setUploadFiles([]);
    setUploadError('');
    setMention(null);
  };

  const choosePopup = (i = index) => {
    const command = slashMatches[i];
    if (!command) return;
    setValue(`${command.label} `);
    if (command.id === 'plan') onModeChange('plan');
    if (command.id === 'build') onModeChange('build');
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (popupOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setIndex((i) => (i + 1) % popupCount);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setIndex((i) => (i - 1 + popupCount) % popupCount);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        choosePopup();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(null);
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const stopVoiceWaveform = () => {
    if (voiceWaveRafRef.current != null) {
      cancelAnimationFrame(voiceWaveRafRef.current);
      voiceWaveRafRef.current = null;
    }
    voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
    voiceStreamRef.current = null;
    voiceAnalyserRef.current = null;
    const ctx = voiceAudioContextRef.current;
    voiceAudioContextRef.current = null;
    if (ctx) {
      void ctx.close().catch(() => {});
    }
    const canvas = voiceWaveCanvasRef.current;
    if (canvas) {
      const g = canvas.getContext('2d');
      if (g) g.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  const startVoiceWaveform = async () => {
    stopVoiceWaveform();
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // If listening stopped while awaiting permission, discard stream.
      if (!recognitionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx: AudioContext = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      source.connect(analyser);
      voiceStreamRef.current = stream;
      voiceAudioContextRef.current = ctx;
      voiceAnalyserRef.current = analyser;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const draw = () => {
        const canvas = voiceWaveCanvasRef.current;
        const a = voiceAnalyserRef.current;
        if (!canvas || !a) return;
        const g = canvas.getContext('2d');
        if (!g) return;
        const w = canvas.width;
        const h = canvas.height;
        const mid = h / 2;
        a.getByteTimeDomainData(data);
        g.clearRect(0, 0, w, h);

        // Smooth waveform path
        g.beginPath();
        const slice = w / Math.max(1, data.length - 1);
        const amp = h * 0.42;
        let prevX = 0;
        let prevY = mid;
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128;
          const x = i * slice;
          const y = mid + v * amp;
          if (i === 0) {
            g.moveTo(x, y);
          } else {
            const cx = (prevX + x) / 2;
            const cy = (prevY + y) / 2;
            g.quadraticCurveTo(prevX, prevY, cx, cy);
          }
          prevX = x;
          prevY = y;
        }
        g.lineTo(w, mid);

        // Subtle mirrored fill
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, 'rgba(255,255,255,0.10)');
        grad.addColorStop(0.5, 'rgba(255,255,255,0.22)');
        grad.addColorStop(1, 'rgba(255,255,255,0.10)');
        g.save();
        g.lineTo(w, mid);
        g.lineTo(0, mid);
        g.closePath();
        g.fillStyle = grad;
        g.globalAlpha = 0.55;
        g.fill();
        g.restore();

        // Crisp stroke
        g.lineWidth = 1.75;
        g.lineJoin = 'round';
        g.lineCap = 'round';
        g.strokeStyle = 'rgba(255,255,255,0.95)';
        g.shadowBlur = 4;
        g.shadowColor = 'rgba(255,255,255,0.25)';
        g.stroke();

        voiceWaveRafRef.current = requestAnimationFrame(draw);
      };
      draw();
    } catch {
      stopVoiceWaveform();
    }
  };

  // Voice input: Web Speech API for immediate transcription, optional AI enhancement.
  // Shows raw transcript immediately, then replaces it with enhanced text when ready.
  const startVoiceInput = async () => {
    if (disabledTools?.includes('voice') || listening || enhancingVoice) return;
    const SR: any = (typeof window !== 'undefined' ? window : undefined)?.SpeechRecognition ??
      (typeof window !== 'undefined' ? window : undefined)?.webkitSpeechRecognition;
    if (!SR) return;

    voiceBaseRef.current = value;
    voiceEnhanceAbortRef.current?.abort();
    voiceEnhanceAbortRef.current = null;

    const recognition = new SR();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognitionRef.current = recognition;

    let finalTranscript = '';
    setListening(true);
    void startVoiceWaveform();

    recognition.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const chunk = event.results[i];
        const transcript = chunk?.[0]?.transcript ?? '';
        if (chunk.isFinal) finalTranscript += `${transcript} `;
        else interim += transcript;
      }
      const preview = `${finalTranscript}${interim}`.replace(/\s+/g, ' ').trim();
      if (preview) {
        const base = voiceBaseRef.current.trim();
        setValue(base ? `${base} ${preview}` : preview);
      }
    };

    recognition.onerror = () => {
      stopVoiceWaveform();
      recognitionRef.current = null;
      setListening(false);
    };

    recognition.onend = () => {
      stopVoiceWaveform();
      recognitionRef.current = null;
      setListening(false);
      const raw = finalTranscript.replace(/\s+/g, ' ').trim();
      const base = voiceBaseRef.current.trim();
      if (!raw) return;

      // Show raw transcript immediately.
      const rawCombined = base ? `${base} ${raw}` : raw;
      setValue(rawCombined);

      // Enhance asynchronously and replace when ready.
      if (!enhanceTranscript) return;
      setEnhancingVoice(true);
      const controller = new AbortController();
      voiceEnhanceAbortRef.current = controller;
      void (async () => {
        try {
          const enhanced = (await enhanceTranscript(raw)).replace(/\s+/g, ' ').trim();
          if (controller.signal.aborted || !enhanced) return;
          const enhancedCombined = base ? `${base} ${enhanced}` : enhanced;
          setValue((current) => {
            const currentTrim = current.trim();
            if (currentTrim === rawCombined) return enhancedCombined;
            // If user appended text after raw, replace only the original raw segment when still present.
            if (current.startsWith(`${rawCombined} `)) {
              return `${enhancedCombined}${current.slice(rawCombined.length)}`;
            }
            return current;
          });
        } catch {
          // Keep raw transcript on enhancement failure.
        } finally {
          if (voiceEnhanceAbortRef.current === controller) {
            voiceEnhanceAbortRef.current = null;
            setEnhancingVoice(false);
          }
        }
      })();
    };

    try {
      recognition.start();
    } catch {
      stopVoiceWaveform();
      recognitionRef.current = null;
      setListening(false);
    }
  };

  const stopVoiceInput = () => {
    recognitionRef.current?.stop?.();
    recognitionRef.current = null;
    stopVoiceWaveform();
    setListening(false);
  };

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop?.();
      voiceEnhanceAbortRef.current?.abort();
      stopVoiceWaveform();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ratio = contextLimit > 0 ? Math.min(1, contextTokens / contextLimit) : 0;

  return (
    <div className="composer-wrap">
      <div className="composer">
        <div className="composer-top">
          <div className="mode-switch" role="tablist" aria-label="Agent mode">
            <button
              className={mode === 'build' ? 'active' : ''}
              onClick={() => onModeChange('build')}
              title="Build mode: read and write files"
            >
              <Icon name="zap" size={11} /> Build
            </button>
            <button
              className={mode === 'plan' ? 'active' : ''}
              onClick={() => onModeChange('plan')}
              title="Plan mode: explore and propose, no edits"
            >
              <Icon name="layers" size={11} /> Plan
            </button>
          </div>

          <button className="model-pill" onClick={onOpenModels} title="Change model / provider">
            <Icon name="mesh" size={11} />
            <span className="model-pill-label">{activeLabel ?? 'No provider'}</span>
            <span className="model-pill-model">{activeModel ? activeModel.split('/').pop() : 'set a key'}</span>
            <Icon name="chevronDown" size={11} />
          </button>
        </div>

        {popupOpen && (
          <div className="popup">
            <div className="popup-head">{mention ? 'Attach file' : 'Commands'}</div>
            {(mention ? mentionMatches : slashMatches.map((c) => c.id)).map((item, i) => {
              const isMention = !!mention;
              const label = isMention ? item : (slashMatches[i]?.label ?? item);
              const hint = isMention
                ? item.split('/').slice(-1)[0]
                : slashMatches[i]?.hint;
              return (
                <button
                  key={label as string}
                  className={`popup-item ${i === index ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (isMention) pickMention(item as string);
                    else {
                      setIndex(i);
                      setValue(`${slashMatches[i].label} `);
                      if (slashMatches[i].id === 'plan') onModeChange('plan');
                      if (slashMatches[i].id === 'build') onModeChange('build');
                      textareaRef.current?.focus();
                    }
                  }}
                >
                  <Icon name={isMention ? 'file' : 'command'} size={12} />
                  <span className="popup-label">{label as string}</span>
                  <span className="popup-hint">{hint}</span>
                </button>
              );
            })}
          </div>
        )}

        {!!(attachments.length || uploadFiles.length) && (
          <div className="attach-row">
            {attachments.map((path) => (
              <span key={path} className="attach-chip">
                <Icon name="file" size={10} />
                {path}
                <button onClick={() => setAttachments((prev) => prev.filter((p) => p !== path))} aria-label="Remove">
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
            {uploadFiles.map((file) => (
              <span key={`${file.name}:${file.size}:${file.lastModified}`} className="attach-chip">
                <Icon name="file" size={10} />
                <span>{file.name} · {(file.size / 1024).toFixed(0)} KB</span>
                <button
                  onClick={() => setUploadFiles((previous) => previous.filter((item) => item !== file))}
                  aria-label={`Remove ${file.name}`}
                >
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        {uploadError && <div className="mini-error">{uploadError}</div>}

        <textarea
          ref={textareaRef}
          className="composer-input"
          value={value}
          placeholder={
            running
              ? 'Agent is working — your message will be queued…'
              : mode === 'plan'
                ? 'Describe what you want to build. szrai will research and plan first.'
                : 'Describe a change…  @ files   / commands'
          }
          onChange={(e) => {
            setValue(e.target.value);
            detectMention(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => detectMention(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => setTimeout(() => setMention(null), 120)}
          rows={1}
        />

        <div className="composer-bottom">
          <div className="composer-tools">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="*/*"
              hidden
              onChange={(event) => {
                addUploadFiles(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
            />
            <button
              className="icon-btn"
              title="Attach any local file"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="paperclip" size={15} />
            </button>
            <button
              className="icon-btn"
              title="Attach a project file by typing @"
              onClick={() => {
                const current = value;
                const next = `${current}${current.endsWith(' ') || !current ? '' : ' '}@`;
                setValue(next);
                const caret = next.length;
                requestAnimationFrame(() => {
                  textareaRef.current?.focus();
                  textareaRef.current?.setSelectionRange(caret, caret);
                  setMention({ query: '', start: caret - 1 });
                });
              }}
            >
              <Icon name="folder" size={14} />
            </button>

            <div className="context-meter" title={`~${contextTokens.toLocaleString()} tokens of ${contextLimit.toLocaleString()}`}>
              <div className="context-bar">
                <span style={{ width: `${Math.max(2, ratio * 100)}%` }} className={ratio > 0.85 ? 'hot' : ''} />
              </div>
              <span className="context-text">{(contextTokens / 1000).toFixed(1)}k</span>
            </div>

            <button
              className={`seezrr-mic${listening ? ' listening' : ''}${enhancingVoice ? ' enhancing' : ''}`}
              onClick={listening ? stopVoiceInput : startVoiceInput}
              title={listening ? 'Stop listening' : enhancingVoice ? 'Enhancing transcript…' : 'Dictate with voice'}
              aria-label={listening ? 'Stop listening' : enhancingVoice ? 'Enhancing transcript' : 'Dictate with voice'}
              disabled={running || enhancingVoice || (disabledTools?.includes('voice') as boolean)}
              style={{ position: 'relative', overflow: 'hidden' }}
            >
              <canvas
                ref={voiceWaveCanvasRef}
                width={36}
                height={36}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  opacity: listening ? 0.55 : 0,
                  pointerEvents: 'none',
                  transition: 'opacity 0.15s ease',
                }}
              />
              <span style={{ position: 'relative', zIndex: 1, display: 'grid', placeItems: 'center' }}>
                <Icon name="mic" size={14} />
              </span>
            </button>
            {enhancingVoice && <span className="voice-status">Enhancing…</span>}
          </div>

          <div className="composer-actions">
            <span className="kbd-hint">
              <kbd>⏎</kbd> send · <kbd>⇧⏎</kbd> newline
            </span>
            {running && (
              <button className="send-btn stop" onClick={onStop} title="Stop">
                <Icon name="stop" size={14} />
              </button>
            )}
            <button
              className="send-btn"
              onClick={submit}
              disabled={!value.trim() && !attachments.length && !uploadFiles.length}
              title={running ? 'Queue message' : 'Send'}
            >
              <Icon name="arrowUp" size={15} />
            </button>
          </div>
        </div>
      </div>
      <div className="composer-foot">
        <span>
          <Icon name="shield" size={10} /> keys stay local · request text goes to the model mesh; binary references go to the lead model when supported
        </span>
      </div>
    </div>
  );
}