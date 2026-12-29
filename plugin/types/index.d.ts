declare module 'claude-code' {
  interface PluginState {
    'vocal': {
      /**
       * What a row of the reply being read is drawn from: whether the reading is
       * paused, and the part to mark, which is the message's stored text, the
       * part heard as offsets into it, the color behind that part, the color of
       * the bar beside a block, and whether the terminal draws links. Null for
       * every other row.
       */
      heard: StateFamily<{
        isPaused: boolean
        mark: { text: string; from: number; to: number; tint: string; side: string; links: boolean } | null
      } | null>
      /** True for the row of the last finished reply, which keeps its button. */
      latest: StateFamily<boolean>
      /** The read shortcut in words, empty when there is none. */
      readKey: string
    }
  }
}
