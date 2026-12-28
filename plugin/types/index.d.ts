declare module 'claude-code' {
  interface PluginState {
    speak: {
      /**
       * What one message is marked with while it is read: its stored text, the
       * part heard as offsets into it, the theme color behind that part, and
       * whether the terminal draws links.
       */
      mark: StateFamily<{ text: string; from: number; to: number; tint: string; links: boolean } | null>
    }
  }
}
