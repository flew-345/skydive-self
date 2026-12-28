export const MODEL_FLASH = 'qwen3.8-omni-flash-realtime'
export const MODEL_PLUS = 'qwen3.5-omni-plus-realtime'
export const MODEL_IDS = Object.freeze([MODEL_FLASH, MODEL_PLUS])
export const MODEL_LABELS = Object.freeze({
  [MODEL_FLASH]: '3.8 Flash',
  [MODEL_PLUS]: '3.5 Plus',
})

// Workspace IDs are account/region identifiers, not API keys. They are
// typically llm-… for the default workspace or ws-… for a child workspace.
export function normalizeWorkspace(value) {
  const text = String(value ?? '').trim()
  return !/^sk-/i.test(text) && /^[A-Za-z0-9][A-Za-z0-9-]{2,64}$/.test(text) ? text : ''
}

export function normalizeModel(value) {
  return MODEL_IDS.includes(value) ? value : ''
}

// Resolve the effective runtime configuration. Keep compatibility with
// existing installations that only wrote qwen.workspace (implicit Flash) and
// with explicit legacy/custom overrides.
export function resolveQwenConfig({ storedModel = '', storedWorkspace = '', envModel = '', envWorkspace = '' } = {}) {
  const workspace = normalizeWorkspace(envWorkspace) || normalizeWorkspace(storedWorkspace)
  const requested = String(envModel ?? '').trim() || String(storedModel ?? '').trim()
  const validRequested = /^[A-Za-z0-9._-]{3,80}$/.test(requested)
  if (requested === MODEL_PLUS) return { model: MODEL_PLUS, workspaceId: '' }
  if (requested === MODEL_FLASH)
    return workspace ? { model: MODEL_FLASH, workspaceId: workspace } : { model: MODEL_PLUS, workspaceId: '' }
  if (requested && validRequested)
    return workspace ? { model: requested, workspaceId: workspace } : { model: MODEL_PLUS, workspaceId: '' }
  // No saved selection: an existing workspace means the previous implicit
  // Flash preference; without one, stay on the legacy key-only endpoint.
  return workspace ? { model: MODEL_FLASH, workspaceId: workspace } : { model: MODEL_PLUS, workspaceId: '' }
}

// Selection shown by the setup form. New installations start on the preferred
// Flash model and must provide a workspace; a legacy key-only installation
// opens on Plus so its current behavior is not silently relabeled.
export function defaultSettingsSelection({ storedModel = '', storedWorkspace = '', hasKey = false } = {}) {
  const model = normalizeModel(storedModel)
  if (model) return model
  if (normalizeWorkspace(storedWorkspace)) return MODEL_FLASH
  return hasKey ? MODEL_PLUS : MODEL_FLASH
}
