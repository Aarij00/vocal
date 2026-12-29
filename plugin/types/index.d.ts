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
      /**
       * What the controls under the prompt are drawn from: this session's
       * reading, its speed while there is one, and the shortcuts. Null when
       * they are not shown.
       */
      bar: {
        state: 'idle' | 'reading' | 'paused'
        speed?: number
        keys: Record<string, string>
      } | null
    }
  }
}
