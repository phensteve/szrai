import type { ProviderPreset } from '../types';

/**
 * Defaults only — every field is editable, so any OpenAI-compatible gateway
 * works even if it is not listed here.
 */
export const PRESETS: ProviderPreset[] = [
  {
    id: 'dahl',
    name: 'Dahl',
    protocol: 'openai',
    baseUrl: 'https://inference.dahl.global/v1',
    defaultModel: 'MiniMaxAI/MiniMax-M2.7',
    models: ['MiniMaxAI/MiniMax-M2.7', 'deepseek-ai/DeepSeek-V4-Flash-0731', 'zai-org/GLM-5.3-Flash'],
    docs: 'https://inference.dahl.global/docs/',
    hint: 'Open-model broker. Free keys are admitted to MiniMax-M2.7 and DeepSeek-V4-Flash-0731 first (promo until 30 Nov); other models may require a balance top-up in /account. Reasoning is shown inline — these models think before they answer.',
    // Dahl's models put their whole completion (thinking AND answer) into reasoning_content;
    // with the default hidden-thought mode the visible body stays empty and the answer
    // appears to be missing. Reveal it inline like any other content.
    revealThought: true,
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'deepseek-ai/deepseek-v4.1-flash',
    ],
    docs: 'https://build.nvidia.com/models',
    hint: 'Defaults to Nemotron 3.5 Lightning for coding and agentic tasks. Use Test + list to refresh models available to your key.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning:free',
    models: [
      'nvidia/nemotron-3.5-lightning:free',
      'anthropic/claude-sonnet-4.5',
      'openai/gpt-5',
      'google/gemini-2.5-pro',
      'deepseek/deepseek-chat-v3.1',
      'qwen/qwen3-coder',
      'minimax/minimax-m2.7',
    ],
    docs: 'https://openrouter.ai/keys',
    headers: {
      'HTTP-Referer': typeof location === 'undefined' ? 'https://szrai.local' : location.origin,
      'X-Title': 'szrai',
    },
    hint: 'Starts with a currently listed free tool-capable model. Test + list to refresh models available to your key.',
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    protocol: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'qwen-3.8-27b',
    models: ['qwen-3.8-27b', 'gpt-oss-120b'],
    docs: 'https://cloud.cerebras.ai',
    hint: 'Fastest tokens/sec available. Great fallback for long tool loops.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'],
    docs: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5-20250929',
    models: ['claude-sonnet-4-5-20250929', 'claude-opus-4-1-20250805', 'claude-haiku-4-5-20251001'],
    docs: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'google',
    name: 'Google Gemini',
    protocol: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-pro',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    docs: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'stability',
    name: 'Stability AI',
    protocol: 'stability',
    baseUrl: 'https://api.stability.ai',
    defaultModel: 'stable-image-core',
    models: ['stable-image-core', 'stable-image-ultra'],
    docs: 'https://platform.stability.ai/dashboard/api-keys',
    hint: 'Image generation only. Test checks your key; available image services are listed locally because Stability has no live model-list endpoint.',
    mediaOnly: true,
  },
  {
    id: 'groq',
    name: 'Groq',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
    docs: 'https://console.groq.com/keys',
    hint: 'Retired model ids (kimi-k2-instruct, llama-3.3-70b-versatile) error on new requests — pick a listed model or Test + list.',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    docs: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'codestral-latest',
    models: ['codestral-latest', 'mistral-large-latest', 'mistral-small-latest'],
    docs: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'xai',
    name: 'xAI',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    models: ['grok-4', 'grok-3', 'grok-3-mini'],
    docs: 'https://console.x.ai',
  },
  {
    id: 'together',
    name: 'Together',
    protocol: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'Qwen/Qwen3-Coder-480B-A35B-Instruct',
    models: ['Qwen/Qwen3-Coder-480B-A35B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    docs: 'https://api.together.ai/settings/api-keys',
  },
  {
    id: 'fireworks',
    name: 'Fireworks',
    protocol: 'openai',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct',
    models: ['accounts/fireworks/models/qwen3-coder-480b-a35b-instruct'],
    docs: 'https://fireworks.ai/api-keys',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    models: ['qwen2.5-coder:7b', 'qwen2.5-coder:14b', 'llama3.2'],
    keyless: true,
    hint: 'Start with OLLAMA_ORIGINS="*" so the browser can call it. The dev relay also works.',
    docs: 'https://ollama.com',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    protocol: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    models: ['local-model'],
    keyless: true,
    hint: 'Enable the local server in LM Studio.',
    docs: 'https://lmstudio.ai',
  },
  {
    id: 'custom',
    name: 'Custom / OpenAI-compatible',
    protocol: 'openai',
    baseUrl: '',
    defaultModel: '',
    models: [],
    hint: 'Any /v1 endpoint: vLLM, LiteLLM, Azure OpenAI, a company gateway, a tunnel…',
  },
];

export function getPreset(id: string): ProviderPreset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[PRESETS.length - 1];
}

export function presetForConnection(providerId: string): ProviderPreset {
  return getPreset(providerId);
}
