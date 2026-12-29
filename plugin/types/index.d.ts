declare module 'claude-code' {
  interface PluginState {
    'speak-it': {
      /**
       * What a row of the reply being read is drawn from: whether the reading is
       * paused, and the part to mark, which is the message's stored text, the
       * part heard as offsets into it, the theme color behind that part, and
       * whether the terminal draws links. Null for every other row.
       */
      heard: StateFamily<{
        isPaused: boolean
        mark: { text: string; from: number; to: number; tint: string; links: boolean } | null
      } | null>
    }
  }
}
