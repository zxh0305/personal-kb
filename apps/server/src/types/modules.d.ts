/** turndown / turndown-plugin-gfm 无内置类型，这里只声明用到的最小面 */
declare module 'turndown' {
  const TurndownService: new (options?: Record<string, unknown>) => {
    use: (...plugins: unknown[]) => void
    turndown: (html: string) => string
  }
  export default TurndownService
}

declare module 'turndown-plugin-gfm' {
  const gfm: { gfm: unknown; tables: unknown; strikethrough: unknown }
  export default gfm
}
