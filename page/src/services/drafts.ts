// Versioning for drafts saved in the offline queue. A queued change can outlive the release
// that saved it, so each record carries the version of its shape.
import type { Draft } from '../composables/useOfflineQueue'
import { defaultSettings } from './settings.ts'

/**
 * The shape of a saved draft. Bump it when a release changes that shape, and add the step
 * that upgrades the previous version to `migrations`.
 */
export const DRAFT_VERSION = 1

export type StoredDraft = Draft & { version?: number }

/** A draft saved by a newer release. It stays queued until that release replays it. */
export class NewerDraft extends Error {
  constructor() {
    super('Saved by a newer version of mpv-subtitleminer. Update to send it, or discard it.')
  }
}

// migrations[n] upgrades a version n draft to version n + 1.
const migrations: ((draft: StoredDraft) => StoredDraft)[] = [
  // 0 → 1: drafts gained a version (v0.10.0 and earlier saved none). Fill in config fields
  // a draft may lack, so comparing it with the current settings stays meaningful.
  (draft) =>
    draft.kind === 'word'
      ? { ...draft, config: { ...defaultSettings.anki.word, ...draft.config } }
      : { ...draft, config: { ...defaultSettings.anki.sentence, ...draft.config } },
]

export function stampDraft(draft: Draft): StoredDraft {
  return { ...draft, version: DRAFT_VERSION }
}

/** Upgrades a saved draft for replay. Throws `NewerDraft` for one this release can't read. */
export function upgradeDraft(stored: StoredDraft, current: number = DRAFT_VERSION): Draft {
  const version = stored.version ?? 0
  if (version > current) throw new NewerDraft()
  if (stored.kind !== 'word' && stored.kind !== 'sentence') throw Error('Unrecognised saved change')
  let draft = stored
  for (let v = version; v < current; v++) draft = migrations[v]?.(draft) ?? draft
  const { version: _, ...upgraded } = draft
  return { ...upgraded, files: upgraded.files ?? [] }
}
