declare module 'claude-code' {
  interface PluginState {
    'vocal': {
      /**
       * What a row of the reply being read is drawn from: whether the reading is
       * paused, whether it is the reply's last row, the speed, and the part to mark, which is the message's stored text, the
       * part heard as offsets into it, the color behind that part, the color of
       * the bar beside a block, and whether the terminal draws links. Null for
       * every other row.
       */
      heard: StateFamily<{
        isPaused: boolean
        isEnd: boolean
        speed: number
        mark: { text: string; from: number; to: number; tint: string; side: string; links: boolean } | null
      } | null>
      /** True for the row of the last finished reply, which always has the row under it. */
      latest: StateFamily<boolean>
      /** Whether this session reads each new reply by itself. */
      autospeak: boolean
      /** The shortcuts in words, by command; `none` for a command without one. */
      keys: Record<string, string>
    }
  }
}
