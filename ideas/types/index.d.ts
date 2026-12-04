export type Priority = 'immediate' | 'secondary' | 'distant'
export type Status = 'new' | 'discussing' | 'building' | 'archived'
export type IdeaRow = { folder: string; title: string; pitch: string; minutes: number; sentAt: number; priority: Priority; status: Status }
export type Detail = { summary: string; features: string[]; questions: string[]; photos: number }
export type Undo = { folder: string; title: string; status: Status } | null

declare module 'claude-code' {
  interface PluginState {
    ideas: {
      rows: Shaped<IdeaRow[]>
      open: string | null
      details: Shaped<Record<string, Detail>>
      note: string
      loading: boolean
      undo: Undo
    }
  }
}
