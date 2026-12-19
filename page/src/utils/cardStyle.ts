import type { CardStyle } from '../types/settings'

// Scale the bundled pixel sizes together, leaving relative ruby sizes alone.
export function styleCards(css: string, style: CardStyle): string {
  const font = Number(style.fontSize)
  if (!Number.isInteger(font) || font < 12 || font > 36)
    throw Error('Choose a card font size from 12 to 36 px.')
  if (style.accent && !/^#[0-9a-f]{6}$/i.test(style.accent))
    throw Error('Choose a valid accent colour.')
  let result = css.replace(
    /font-size: (\d+)px/g,
    (_, size) => 'font-size: ' + Number(((Number(size) * font) / 20).toFixed(2)) + 'px',
  )
  if (style.accent) result = result.replace(/#d9480f|#ff922b/gi, style.accent)
  if (!style.showExamples) result += '\n.front-examples { display: none; }\n'
  return result
}
