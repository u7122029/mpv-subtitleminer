/**
 * Minimal Anki card-template renderer, used only for the settings preview.
 *
 * Supports field replacements, `{{#Field}}` / `{{^Field}}` sections (nested),
 * `{{FrontSide}}`, the built-in special fields and the common filters
 * (text, furigana, kana, kanji, hint, type, tts, cloze). It is not a full
 * reimplementation of Anki's renderer, just close enough for a visual preview.
 */

export interface TemplateContext {
  fields: Record<string, string>
  side: 'front' | 'back'
  /** Rendered front side, substituted for {{FrontSide}} on the back. */
  frontSide?: string
  /** Values for Anki's built-in fields (Tags, Type, Deck, Subdeck, Card). */
  special?: Partial<Record<'Tags' | 'Type' | 'Deck' | 'Subdeck' | 'Card', string>>
}

type Node =
  | { kind: 'text'; value: string }
  | { kind: 'field'; key: string }
  | { kind: 'section'; key: string; inverted: boolean; children: Node[] }

const TAG_RE = /\{\{(.*?)\}\}/gs

function parse(template: string): Node[] {
  const root: Node[] = []
  const stack: { key: string; children: Node[] }[] = [{ key: '', children: root }]
  const current = () => stack[stack.length - 1]!.children

  let last = 0
  for (const match of template.matchAll(TAG_RE)) {
    const index = match.index
    if (index > last) current().push({ kind: 'text', value: template.slice(last, index) })
    last = index + match[0].length

    const raw = (match[1] ?? '').trim()
    const sigil = raw[0]
    if (sigil === '#' || sigil === '^') {
      const key = raw.slice(1).trim()
      const node: Node = { kind: 'section', key, inverted: sigil === '^', children: [] }
      current().push(node)
      stack.push({ key, children: node.children })
    } else if (sigil === '/') {
      const key = raw.slice(1).trim()
      // Close the matching section; tolerate stray closers instead of throwing.
      for (let depth = stack.length - 1; depth > 0; depth--) {
        if (stack[depth]!.key === key) {
          stack.length = depth
          break
        }
      }
    } else {
      current().push({ kind: 'field', key: raw })
    }
  }
  if (last < template.length) current().push({ kind: 'text', value: template.slice(last) })
  return root
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
}

// Like Anki, a field holding only markup/whitespace (incl. zero-width spaces) is empty.
const ZERO_WIDTH_SPACE = new RegExp(String.fromCharCode(0x200b), 'g')

function isEmpty(value: string): boolean {
  return stripHtml(value).replace(/\s/g, '').replace(ZERO_WIDTH_SPACE, '') === ''
}

// Anki's furigana syntax: "漢字[かんじ]", optionally preceded by a separating space.
const FURIGANA_RE = / ?([^ >]+?)\[(.+?)\]/g

let hintCounter = 0

function applyFilter(filter: string, value: string, fieldName: string, ctx: TemplateContext) {
  switch (filter) {
    case 'text':
      return stripHtml(value)
    case 'furigana':
      return value.replace(FURIGANA_RE, '<ruby><rb>$1</rb><rt>$2</rt></ruby>')
    case 'kanji':
      return value.replace(FURIGANA_RE, '$1')
    case 'kana':
      return value.replace(FURIGANA_RE, '$2')
    case 'hint': {
      if (isEmpty(value)) return ''
      const id = `hint${++hintCounter}`
      return (
        `<a class="hint" href="#" onclick="this.style.display='none';` +
        `document.getElementById('${id}').style.display='block';return false;">` +
        `Show ${escapeHtml(fieldName)}</a>` +
        `<div id="${id}" class="hint" style="display: none">${value}</div>`
      )
    }
    case 'type':
      return ctx.side === 'front'
        ? '<input type="text" disabled placeholder="type answer" style="width:100%">'
        : `<code id="typeans">${escapeHtml(stripHtml(value))}</code>`
    case 'tts':
      return ''
    case 'cloze':
      return value.replace(
        /\{\{c\d+::(.*?)(?:::(.*?))?\}\}/gs,
        (_m, text: string, hint: string | undefined) =>
          ctx.side === 'front'
            ? `<span class="cloze">[${hint ?? '...'}]</span>`
            : `<span class="cloze">${text}</span>`,
      )
    default:
      return value
  }
}

function lookup(name: string, ctx: TemplateContext): string | undefined {
  if (name === 'FrontSide') return ctx.side === 'back' ? (ctx.frontSide ?? '') : ''
  if (Object.prototype.hasOwnProperty.call(ctx.fields, name)) return ctx.fields[name]
  const special = ctx.special?.[name as keyof NonNullable<TemplateContext['special']>]
  return special !== undefined ? escapeHtml(special) : undefined
}

function renderField(key: string, ctx: TemplateContext): string {
  const parts = key.split(':')
  const fieldName = (parts.pop() ?? '').trim()
  // Filters apply right to left: the one nearest the field name runs first.
  const filters = parts.map((f) => f.trim()).reverse()
  let value = lookup(fieldName, ctx) ?? ''
  for (const filter of filters) value = applyFilter(filter, value, fieldName, ctx)
  return value
}

function renderNodes(nodes: Node[], ctx: TemplateContext): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.value
    } else if (node.kind === 'field') {
      out += renderField(node.key, ctx)
    } else {
      const value = lookup(node.key, ctx) ?? ''
      if (isEmpty(value) === node.inverted) out += renderNodes(node.children, ctx)
    }
  }
  return out
}

const PLAY_BUTTON =
  '<a class="replay-button soundLink" href="#" onclick="return false;" title="Audio"' +
  ' style="display:inline-block;vertical-align:middle;text-decoration:none">' +
  '<svg class="playImage" viewBox="0 0 64 64" width="32" height="32">' +
  '<circle cx="32" cy="32" r="29" fill="#e6e6e6" stroke="#888" stroke-width="2"/>' +
  '<path d="M26 20 L46 32 L26 44 Z" fill="#555"/></svg></a>'

export function renderCardTemplate(template: string, ctx: TemplateContext): string {
  return renderNodes(parse(template), ctx).replace(/\[sound:[^\]]*\]/g, PLAY_BUTTON)
}
