// Creates or updates the Subminer note types through AnkiConnect. Shared by the command-line
// installer (install-note-types.mjs) and the web page's "Install note types" button, which
// pass in how to call AnkiConnect and how to read the template files.
//
// The note types are defined in note-types.json. Field order matters there:
// - "Subminer Word": Expression must stay first, because Yomitan checks duplicates on the
//   first field.
// - "Subminer Sentence": Sentence must stay first, because Anki rejects notes whose first
//   field is empty.
// - MoreExamples holds further examples (sentence, translation, audio and screenshot per
//   block). The app appends them when a card that already has an example is mined again.
//
// If a note type already exists, its card templates and styling are updated and any fields
// missing from it are added. Existing fields and notes are never removed. The one change
// made to notes: `[sound:…]` tags in a note type's "playerAudioFields" (MoreExamples) are
// turned into <audio> players, because Anki autoplays every [sound:…] on a side, including
// ones inside the collapsed example panes on the front. The app writes players there now;
// this converts examples added before it did.
//
// Card style version: "styleVersion" in note-types.json numbers the templates and styling.
// Bump it whenever a template or style.css changes. The installer replaces %STYLE_VERSION% in
// the files with it, so the back of each card shows "Card style vN" and the installed
// version can be read back from Anki (styleVersionIn) to tell whether an update is due.

const STYLE_VERSION_PLACEHOLDER = /%STYLE_VERSION%/g;

/**
 * The card style version stamped into an installed template, or null when it has none
 * (installed before versioning, or not a Subminer template).
 */
export function styleVersionIn(html) {
  const match = /data-subminer-style="(\d+)"/.exec(html ?? "");
  return match ? Number(match[1]) : null;
}

/** "v3", or "an unversioned style" for templates from before versioning. */
function describeStyle(version) {
  return version === null ? "an unversioned style" : `v${version}`;
}

/** `[sound:x]` tags → `<audio>` players for `x`, which Anki doesn't autoplay. */
export function soundToPlayer(html) {
  return html.replace(/\[sound:([^\]]*)\]/g, (_, name) => {
    const src = name
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;");
    return `<audio controls preload="none" src="${src}"></audio>`;
  });
}

/** Converts `[sound:…]` to players in `field` of every note of `modelName`. */
async function convertSoundsToPlayers(invoke, modelName, field) {
  const ids = await invoke("findNotes", {
    query: `"note:${modelName}" "${field}:*[sound:*"`,
  });
  let converted = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const notes = await invoke("notesInfo", { notes: ids.slice(i, i + 100) });
    for (const note of notes) {
      const value = note.fields[field]?.value ?? "";
      const next = soundToPlayer(value);
      if (next === value) continue;
      await invoke("updateNoteFields", {
        note: { id: note.noteId, fields: { [field]: next } },
      });
      converted++;
    }
  }
  return converted;
}

/**
 * @param {object} deps
 * @param {(action: string, params?: object) => Promise<any>} deps.invoke  AnkiConnect call
 * @param {(name: string) => Promise<string> | string} deps.read  reads a file in anki/
 * @param {{ css: string, noteTypes: Array<{ name: string, fields: string[], cardName: string, front: string, back: string }> }} deps.definitions  note-types.json
 * @param {(message: string) => void} [deps.log]
 * @returns {Promise<string[]>} what was done, one line per change
 */
export async function installNoteTypes({
  invoke,
  read,
  definitions,
  log = () => {},
}) {
  const done = [];
  const report = (message) => {
    done.push(message);
    log(message);
  };

  const version = definitions.styleVersion;
  const stamp = (text) =>
    text.replace(STYLE_VERSION_PLACEHOLDER, String(version));

  const css = stamp(await read(definitions.css));
  const existing = await invoke("modelNames");

  for (const nt of definitions.noteTypes) {
    const template = {
      Front: stamp(await read(nt.front)),
      Back: stamp(await read(nt.back)),
    };

    if (existing.includes(nt.name)) {
      // Add fields introduced since the note type was created, before the templates that
      // reference them (Anki rejects templates naming unknown fields).
      const have = await invoke("modelFieldNames", { modelName: nt.name });
      for (const [index, field] of nt.fields.entries()) {
        if (have.includes(field)) continue;
        const at = Math.min(index, have.length);
        await invoke("modelFieldAdd", {
          modelName: nt.name,
          fieldName: field,
          index: at,
        });
        have.splice(at, 0, field);
        report(`Added field "${field}" to "${nt.name}"`);
      }

      const installed = await invoke("modelTemplates", { modelName: nt.name });
      const [cardName] = Object.keys(installed);
      const before = cardName ? styleVersionIn(installed[cardName].Back) : null;
      await invoke("updateModelTemplates", {
        model: {
          name: nt.name,
          templates: { [cardName ?? nt.cardName]: template },
        },
      });
      await invoke("updateModelStyling", { model: { name: nt.name, css } });
      report(
        before === version
          ? `Reinstalled card style v${version} of "${nt.name}"`
          : `Updated "${nt.name}" from ${describeStyle(before)} to card style v${version}`,
      );

      for (const field of nt.playerAudioFields ?? []) {
        const converted = await convertSoundsToPlayers(invoke, nt.name, field);
        if (converted > 0) {
          report(
            `Changed the ${field} audio of ${converted} "${nt.name}" note(s) to players`,
          );
        }
      }
    } else {
      await invoke("createModel", {
        modelName: nt.name,
        inOrderFields: nt.fields,
        css,
        isCloze: false,
        cardTemplates: [{ Name: nt.cardName, ...template }],
      });
      report(`Created "${nt.name}" (card style v${version})`);
    }
  }

  return done;
}
