export type Rect = { x: number; y: number; width: number; height: number }
export type Action =
  | { name: 'move'; x: number; y: number }
  | { name: 'click'; x: number; y: number; button?: 'left' | 'right'; count?: number; target?: string }
  | { name: 'draw_path'; points: [number,number][]; smooth?: boolean }
  | { name: 'drag'; x: number; y: number; toX: number; toY: number }
  | { name: 'scroll'; x?: number; y?: number; dx: number; dy: number }
  | { name: 'type'; text: string }
  | { name: 'key'; key: string }
  | { name: 'wait'; ms: number }
  | { name: 'done'; text: string }

export type FrameMeta = { id: number; capturedAt: number; width: number; height: number; displayId: string }
export type AgentState = 'idle' | 'capturing' | 'acting' | 'paused' | 'stopped' | 'error'
export type AgentEvent =
  | { type: 'state'; state: AgentState; message?: string }
  | { type: 'frame'; frame: FrameMeta }
  | { type: 'action'; action: Action; ok: boolean; reason?: string }

export interface RealtimeProvider {
  readonly id: string
  connect(emit: (event: unknown) => void): Promise<void>
  sendText(text: string): void
  sendFrame(jpeg: Uint8Array, meta: FrameMeta): void
  interrupt(): void
  close(): void
}
