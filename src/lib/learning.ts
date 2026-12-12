import type { LearningRule, LearningState } from '../types';
import { idbGetStrict, idbSetStrict } from './idb';
import { uid } from './vault';

const LEARNING_KEY = 'learning:profile:v1';

/** Bounded so learned rules never crowd out the real task in context. */
export const LEARNING_LIMITS = {
  rules: 20,
  ruleChars: 300,
  totalChars: 4000,
} as const;

export function emptyLearningState(): LearningState {
  return { format: 'szrai-learning', version: 1, rules: [], updatedAt: Date.now() };
}

function normalizeRule(value: unknown): LearningRule | null {
  if (!value || typeof value !== 'object') return null;
  const rule = value as LearningRule;
  if (typeof rule.id !== 'string' || typeof rule.text !== 'string') return null;
  if (rule.scope !== 'global' && rule.scope !== 'project') return null;
  return {
    id: rule.id,
    text: rule.text.slice(0, LEARNING_LIMITS.ruleChars),
    scope: rule.scope,
    projectId: typeof rule.projectId === 'string' ? rule.projectId : undefined,
    projectName: typeof rule.projectName === 'string' ? rule.projectName : undefined,
    createdAt: typeof rule.createdAt === 'number' ? rule.createdAt : Date.now(),
    uses: typeof rule.uses === 'number' && Number.isFinite(rule.uses) ? rule.uses : 0,
  };
}

export async function loadLearningState(): Promise<LearningState> {
  try {
    const stored = await idbGetStrict<LearningState>(LEARNING_KEY);
    if (!stored || stored.format !== 'szrai-learning' || stored.version !== 1 || !Array.isArray(stored.rules)) {
      return emptyLearningState();
    }
    return {
      format: 'szrai-learning',
      version: 1,
      rules: stored.rules
        .map(normalizeRule)
        .filter((rule): rule is LearningRule => !!rule)
        .slice(0, LEARNING_LIMITS.rules),
      updatedAt: typeof stored.updatedAt === 'number' ? stored.updatedAt : Date.now(),
    };
  } catch {
    return emptyLearningState();
  }
}

export async function saveLearningState(state: LearningState): Promise<void> {
  await idbSetStrict(LEARNING_KEY, state);
}

/** Used by the "wipe all local data" flow. */
export async function clearLearningState(): Promise<void> {
  await saveLearningState(emptyLearningState());
}

function fingerprint(text: string, scope: LearningRule['scope'], projectId?: string): string {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();
  return `${scope}:${scope === 'project' ? projectId ?? '' : ''}:${normalized}`;
}

export interface AddRuleInput {
  text: string;
  scope: LearningRule['scope'];
  projectId?: string;
  projectName?: string;
}

export interface AddRuleResult {
  state: LearningState;
  rule?: LearningRule;
  /** True when the same rule already existed; its "uses" counter was bumped. */
  reinforced: boolean;
}

/** Add a rule, deduplicate, and keep the profile bounded. */
export function addRule(current: LearningState, input: AddRuleInput): AddRuleResult {
  const text = input.text.replace(/\s+/g, ' ').trim().slice(0, LEARNING_LIMITS.ruleChars);
  if (!text) return { state: current, reinforced: false };
  const key = fingerprint(text, input.scope, input.projectId);

  const existing = current.rules.find((rule) => fingerprint(rule.text, rule.scope, rule.projectId) === key);
  if (existing) {
    return {
      state: {
        ...current,
        updatedAt: Date.now(),
        rules: current.rules.map((rule) =>
          rule.id === existing.id ? { ...rule, uses: rule.uses + 1 } : rule,
        ),
      },
      reinforced: true,
    };
  }

  const rule: LearningRule = {
    id: uid('learn'),
    text,
    scope: input.scope,
    projectId: input.scope === 'project' ? input.projectId : undefined,
    projectName: input.scope === 'project' ? input.projectName : undefined,
    createdAt: Date.now(),
    uses: 1,
  };

  // Prefer global rules, then the most recently confirmed ones, within the cap.
  const rules = [...current.rules, rule]
    .sort((a, b) => (a.scope === b.scope ? b.uses - a.uses : a.scope === 'global' ? -1 : 1))
    .slice(0, LEARNING_LIMITS.rules);

  return { state: { format: 'szrai-learning', version: 1, rules, updatedAt: Date.now() }, rule, reinforced: false };
}

export function removeRule(current: LearningState, id: string): LearningState {
  return {
    ...current,
    updatedAt: Date.now(),
    rules: current.rules.filter((rule) => rule.id !== id),
  };
}

// Only clearly generalizing markers. Bare "please"/"use"/"keep" are usually
// one-off task requests, so they are intentionally excluded to avoid noise.
const INSTRUCTION_START =
  /^(?:please\s+)?(?:always|never|from\s+now\s+on|remember(?:\s+to)?|don'?t|do\s+not|stop|i\s+prefer|i\s+want\s+you\s+to|every\s+time\s+you)\b/i;

/**
 * Conservatively detect a standing instruction in free text. Returns a cleaned
 * rule when the message is short, imperative and not a question; otherwise null.
 * Explicit teaching (`/learn`, the Remember chip, the Learning panel) is always
 * preferred, so this only creates a *suggestion* in the UI.
 */
export function detectLearningCandidate(text: string): string | null {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 8 || cleaned.length > LEARNING_LIMITS.ruleChars) return null;
  if (cleaned.includes('?') || cleaned.endsWith('?')) return null;
  if (!INSTRUCTION_START.test(cleaned)) return null;

  return cleaned
    .replace(/^(?:please\s+)?from\s+now\s+on\s*[,:]?\s*/i, '')
    .replace(/^(?:please\s+)?remember(?:\s+to)?\s*[,:]?\s*/i, '')
    .replace(/^please\s+/i, '')
    .replace(/[.!?]+$/, '')
    .trim() || null;
}

/** Build the bounded block injected into the lead agent's system prompt. */
export function composeLearnedRules(state: LearningState, projectId: string | null): string {
  if (!state.rules.length) return '';
  const globalRules = state.rules.filter((rule) => rule.scope === 'global');
  const projectRules = state.rules.filter(
    (rule) => rule.scope === 'project' && !!projectId && rule.projectId === projectId,
  );
  const ordered = [...globalRules, ...projectRules];

  const lines: string[] = [];
  let used = 0;
  for (const rule of ordered) {
    const suffix = rule.scope === 'project' ? ` (project: ${rule.projectName || 'this project'})` : '';
    const line = `- ${rule.text}${suffix}`;
    if (used + line.length > LEARNING_LIMITS.totalChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}
