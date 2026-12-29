// Stand-ins for Yomitan and Anki when mining an episode. Words are separated by "|" in the
// dictionary text and matched greedily, longest first, as Yomitan's splitter does.
export function fakeYomitan(dictionary) {
  const calls = []
  return {
    calls,
    async tokenize(texts, scanLength) {
      calls.push(['tokenize', texts.length, scanLength])
      return texts.map((text) => {
        const tokens = []
        for (let i = 0; i < text.length;) {
          const match = Object.keys(dictionary)
            .filter((s) => s.length <= scanLength && text.startsWith(s, i))
            .sort((a, b) => b.length - a.length)[0]
          const entry = match && dictionary[match]
          tokens.push({
            surface: match ?? text[i],
            headword: entry ? { term: entry.term ?? match, reading: '', rank: null } : null,
          })
          i += (match ?? text[i]).length
        }
        return tokens
      })
    },
    async define(words) {
      calls.push(['define', words.map((w) => w.term)])
      return words.map((word) => {
        const entry = Object.entries(dictionary).find(([s, e]) => (e.term ?? s) === word.term)?.[1]
        return entry ? { meaning: entry.meaning, expression: !!entry.expression } : null
      })
    },
    async cardFields() {
      return { Expression: '{expression}', Glossary: '{glossary}', Sentence: '{sentence}' }
    },
    async render(word, markers) {
      const values = { expression: word.term, glossary: `<i>${word.term}</i><img src="d.png">` }
      return {
        markers: Object.fromEntries(markers.map((m) => [m, values[m] ?? ''])),
        files: [{ filename: 'd.png', data: new Blob(['x']) }],
      }
    },
  }
}

export function fakeAnki(existing = []) {
  const anki = {
    existing: new Set(existing),
    scopes: [],
    decks: [],
    media: [],
    notes: [],
    /** Called before each note is added; throw to make it fail. */
    beforeAdd: () => {},
    async existingValues(_noteType, deck, _field, values) {
      anki.scopes.push(deck)
      return new Set(values.filter((v) => anki.existing.has(v)))
    },
    async createDeck(deck) {
      anki.decks.push(deck)
      return 1
    },
    async storeMedia(filename) {
      anki.media.push(filename)
      return filename === 'd.png' ? 'd-1.png' : filename
    },
    async addNote(deck, noteType, fields, tags, duplicateDeck) {
      anki.beforeAdd(fields)
      anki.notes.push({ deck, noteType, fields, tags, duplicateDeck })
      return anki.notes.length
    },
  }
  return anki
}
