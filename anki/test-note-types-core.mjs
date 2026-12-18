// Tests note-types-core.mjs against a fake AnkiConnect (no Anki needed):
//   node anki/test-note-types-core.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  installNoteTypes,
  installedStyle,
  templateName,
  soundToPlayer,
  styleVersionIn,
} from "./note-types-core.mjs";

const dir = new URL(".", import.meta.url);
const read = (name) => readFile(new URL(name, dir), "utf8");
const definitions = JSON.parse(await read("note-types.json"));
const word = definitions.noteTypes.find((nt) => nt.name === "Subminer Word");
const sentence = definitions.noteTypes.find(
  (nt) => nt.name === "Subminer Sentence",
);
assert.ok(word && sentence, "note-types.json defines both note types");

// Word predates the Notes field. Sentence is not installed yet.
const models = {
  "Subminer Word": word.fields.filter((f) => f !== "Notes"),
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
let wordTemplates = null;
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
      return {
        Reverse: { Back: "custom" },
        Recognition: { Front: "old", Back: "old" },
      };
    case "updateModelTemplates":
      assert.deepEqual(Object.keys(p.model.templates), ["Recognition"]);
      wordTemplates = p.model.templates.Recognition;
      updated.push(`${action}:${p.model.name}`);
      return null;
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

const deps = {
  invoke,
  read,
  definitions,
  choose: () => assert.fail("unnecessary prompt"),
  confirm: (message) => {
    assert.match(message, /Add fields .*Notes/);
    assert.match(message, /MoreExamples on 1 existing note/);
    assert.equal(updated.length, 0);
    return true;
  },
};
assert.deepEqual(await installNoteTypes({ ...deps, confirm: () => false }), []);
assert.equal(models[word.name].includes("Notes"), false);
const done = await installNoteTypes(deps);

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

// Card style version: stamped into the templates and styling, and readable back.
const v = definitions.styleVersion;
assert.ok(Number.isInteger(v) && v > 0, "note-types.json has a styleVersion");
for (const text of [
  wordTemplates.Front,
  wordTemplates.Back,
  made.css,
  made.cardTemplates[0].Front,
  made.cardTemplates[0].Back,
]) {
  assert.ok(!text.includes("%STYLE_VERSION%"), "placeholder replaced");
}
assert.equal(styleVersionIn(wordTemplates.Back), v);
assert.equal(styleVersionIn(made.cardTemplates[0].Back), v);
assert.ok(made.cardTemplates[0].Back.includes(`Card style v${v}<`));
assert.equal(styleVersionIn("old"), null);
assert.ok(
  done.includes(
    `Updated "Subminer Word" from an unversioned style to card style v${v}`,
  ),
  "update reports the version change",
);
assert.ok(done.includes(`Created "Subminer Sentence" (card style v${v})`));

const custom = { Back: "custom" };
const marked = { Back: '<div data-subminer-style="1">' };
for (const templates of [
  { Recognition: custom, Reverse: marked },
  { Reverse: marked, Recognition: custom },
])
  assert.equal(templateName(templates, "Recognition"), "Recognition");
assert.equal(
  templateName({ Reverse: custom, Renamed: marked }, "Recognition"),
  "Renamed",
);
assert.equal(templateName({ A: marked, B: marked }, "Recognition"), null);
assert.equal(
  installedStyle({ Renamed: wordTemplates }, "Recognition", made.css),
  v,
);
assert.equal(
  installedStyle({ Renamed: wordTemplates }, "Recognition", "old"),
  "partial",
);
assert.equal(
  installedStyle(
    { Renamed: wordTemplates },
    "Recognition",
    "/* card style v999 */",
  ),
  "partial",
);
assert.equal(
  installedStyle({ Other: custom }, "Recognition", made.css),
  "ambiguous",
);

const single = {
  ...deps,
  definitions: { ...definitions, noteTypes: [word] },
  confirm: () => true,
};
let templates = { A: custom, B: custom },
  css = "old",
  failCss = true;
const fake = async (action, p) => {
  if (action === "modelTemplates") return templates;
  if (action === "updateModelTemplates") {
    assert.deepEqual(Object.keys(p.model.templates), ["B"]);
    Object.assign(templates, p.model.templates);
    return;
  }
  if (action === "updateModelStyling") {
    if (failCss) throw new Error("CSS failed");
    css = p.model.css;
    return;
  }
  return invoke(action, p);
};
assert.deepEqual(
  await installNoteTypes({ ...single, invoke: fake, choose: () => null }),
  [],
);
await assert.rejects(
  installNoteTypes({ ...single, invoke: fake, choose: () => "2" }),
  /repair/,
);
assert.equal(installedStyle(templates, word.cardName, css), "partial");
assert.equal(templates.A, custom);
failCss = false;
await installNoteTypes({ ...single, invoke: fake });
assert.equal(installedStyle(templates, word.cardName, css), v);

notes[1].MoreExamples = "[sound:a.mp3]";
notes[2].MoreExamples = "[sound:b.mp3]";
const interrupt = async (action, p) => {
  if (action === "updateNoteFields" && p.note.id === 2)
    throw new Error("offline");
  return invoke(action, p);
};
await assert.rejects(
  installNoteTypes({
    ...single,
    invoke: interrupt,
    confirm: (message) => {
      assert.match(message, /MoreExamples on 2 existing note/);
      notes[1].MoreExamples += " edited";
      return true;
    },
  }),
  /1 of 2 updates confirmed/,
);
assert.match(notes[1].MoreExamples, /<\/audio> edited/);
assert.equal(notes[2].MoreExamples, "[sound:b.mp3]");
console.log(
  `ok: ${done.join("; ")}. Template selection, style repair, consent and migration failures passed.`,
);
