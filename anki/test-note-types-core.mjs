// Tests note-types-core.mjs against a fake AnkiConnect (no Anki needed):
//   node anki/test-note-types-core.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { installNoteTypes, soundToPlayer } from "./note-types-core.mjs";

const dir = new URL(".", import.meta.url);
const read = (name) => readFile(new URL(name, dir), "utf8");
const definitions = JSON.parse(await read("note-types.json"));
const word = definitions.noteTypes.find((nt) => nt.name === "Subminer Word");
const sentence = definitions.noteTypes.find(
  (nt) => nt.name === "Subminer Sentence",
);
assert.ok(word && sentence, "note-types.json defines both note types");

// Fake Anki: "Subminer Word" exists but predates MoreExamples; "Subminer Sentence" doesn't.
const models = {
  "Subminer Word": word.fields.filter((f) => f !== "MoreExamples"),
};
const created = {};
const updated = [];
// Word notes: one with old-style [sound:] audio in MoreExamples, one already using players.
const notes = {
  1: {
    MoreExamples:
      '<div class="ex"><div class="ex-media">[sound:a "1".mp3]<img src="i.webp"></div></div>',
  },
  2: {
    MoreExamples:
      '<div class="ex"><div class="ex-media"><audio controls preload="none" src="b.mp3"></audio></div></div>',
  },
};
let searched = "";
const invoke = async (action, p = {}) => {
  switch (action) {
    case "modelNames":
      return Object.keys(models);
    case "modelFieldNames":
      return [...models[p.modelName]];
    case "modelFieldAdd":
      models[p.modelName].splice(p.index, 0, p.fieldName);
      return null;
    case "modelTemplates":
      return { Recognition: {} };
    case "updateModelTemplates":
    case "updateModelStyling":
      updated.push(`${action}:${p.model.name}`);
      return null;
    case "findNotes":
      searched = p.query;
      return [1, 2];
    case "notesInfo":
      return p.notes.map((id) => ({
        noteId: id,
        fields: Object.fromEntries(
          Object.entries(notes[id]).map(([k, value]) => [
            k,
            { value, order: 0 },
          ]),
        ),
      }));
    case "updateNoteFields":
      Object.assign(notes[p.note.id], p.note.fields);
      updated.push(`updateNoteFields:${p.note.id}`);
      return null;
    case "createModel":
      models[p.modelName] = [...p.inOrderFields];
      created[p.modelName] = p;
      return {};
  }
  throw new Error(`unexpected action ${action}`);
};

const done = await installNoteTypes({ invoke, read, definitions });

assert.deepEqual(
  models["Subminer Word"],
  word.fields,
  "missing field added in the right place",
);
assert.deepEqual(updated, [
  "updateModelTemplates:Subminer Word",
  "updateModelStyling:Subminer Word",
  "updateNoteFields:1",
]);
assert.equal(searched, '"note:Subminer Word" "MoreExamples:*[sound:*"');
assert.equal(
  notes[1].MoreExamples,
  '<div class="ex"><div class="ex-media"><audio controls preload="none" src="a &quot;1&quot;.mp3"></audio><img src="i.webp"></div></div>',
  "old [sound:] audio converted to a player",
);
assert.equal(soundToPlayer("no audio"), "no audio");
const made = created["Subminer Sentence"];
assert.ok(made, "Subminer Sentence created");
assert.deepEqual(made.inOrderFields, sentence.fields);
assert.ok(made.css.includes("{"), "styling read from style.css");
assert.ok(made.cardTemplates[0].Front.length > 0, "front template read");
assert.ok(made.cardTemplates[0].Back.length > 0, "back template read");
assert.equal(done.length, 4);

console.log(`ok: ${done.join("; ")}`);
