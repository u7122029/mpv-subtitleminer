// The AI services that can make the AI picks, and the user's keys for them.
import type { AiProvider, EpisodeSettings } from '../types/settings'

export interface AiProviderInfo {
  /** The name to show in the page. */
  name: string
  /** Who receives the subtitles, for messages. */
  company: string
  keyPlaceholder: string
}

export const AI_PROVIDERS: Record<AiProvider, AiProviderInfo> = {
  chat: { name: 'Your own chat', company: 'copy and paste', keyPlaceholder: '' },
  anthropic: { name: 'Claude', company: 'Anthropic', keyPlaceholder: 'sk-ant-…' },
  openai: { name: 'ChatGPT', company: 'OpenAI', keyPlaceholder: 'sk-…' },
  xai: { name: 'Grok', company: 'xAI', keyPlaceholder: 'xai-…' },
  local: { name: 'Local model', company: 'llama.cpp', keyPlaceholder: 'Only if you set one' },
}

/** The chosen provider. Settings from another version can name one this page doesn't have. */
export const providerOf = (episode: EpisodeSettings): AiProvider =>
  Object.hasOwn(AI_PROVIDERS, episode.aiProvider) ? episode.aiProvider : 'anthropic'

// Kept apart from the settings, so keys never end up in a copy or export of them.
const keyStorage = (provider: AiProvider) => `mpv_subtitle_tool_${provider}_key`
export const loadApiKey = (provider: AiProvider): string =>
  localStorage.getItem(keyStorage(provider)) ?? ''
export function storeApiKey(provider: AiProvider, key: string): void {
  if (key.trim()) localStorage.setItem(keyStorage(provider), key.trim())
  else localStorage.removeItem(keyStorage(provider))
}

/** Everything needed to call a provider. */
export interface AiService {
  provider: Exclude<AiProvider, 'chat'>
  apiKey: string
  /** Address and model of the llama.cpp server. */
  localUrl: string
  localModel: string
}

/** The service chosen in the settings, once it has what it needs. */
export function aiService(episode: EpisodeSettings): AiService {
  const provider = providerOf(episode)
  if (provider === 'chat') throw new Error('A chat has to be asked by hand.')
  const apiKey = loadApiKey(provider)
  if (!apiKey && provider !== 'local')
    throw new Error(`Enter an ${AI_PROVIDERS[provider].company} API key first.`)
  return { provider, apiKey, localUrl: episode.aiLocalUrl, localModel: episode.aiLocalModel }
}
