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

// Never infer ownership from the order in which Anki returns templates.
export function templateName(templates, configured) {
  if (Object.hasOwn(templates, configured)) return configured;
  const marked = Object.keys(templates).filter(
    (name) => styleVersionIn(templates[name].Back) !== null,
  );
  return marked.length === 1 ? marked[0] : null;
}

export function installedStyle(templates, configured, css) {
  const name = templateName(templates, configured);
  if (!name) return "ambiguous";
  const back = styleVersionIn(templates[name].Back);
  const stamp = /card style v(\d+)\b/i.exec(css ?? "");
  const style = stamp ? Number(stamp[1]) : null;
  return back === style ? back : "partial";
}

async function planUpdate(invoke, nt, choose) {
  const params = { modelName: nt.name };
  const templates = await invoke("modelTemplates", params);
  const candidates = Object.keys(templates);
  let name = templateName(templates, nt.cardName);
  if (!name) {
    if (!candidates.length) throw new Error(`No card templates for ${nt.name}`);
    const answer = await choose(
      `Choose the template to replace in ${nt.name}. Enter its number.\n` +
        candidates.map((n, i) => `${i + 1}. ${n}`).join("\n"),
    );
    if (!answer) return null;
    name = candidates[Number(answer) - 1];
    if (!name) throw new Error("Invalid template number. No changes made.");
  }
  const have = await invoke("modelFieldNames", params);
  const missing = nt.fields.filter((f) => !have.includes(f));
  const conversions = [];
  for (const field of nt.playerAudioFields ?? []) {
    if (!have.includes(field)) continue;
    const ids = await invoke("findNotes", {
      query: `"note:${nt.name}" "${field}:*[sound:*"`,
    });
    for (let i = 0; i < ids.length; i += 100) {
      const notes = await invoke("notesInfo", { notes: ids.slice(i, i + 100) });
      for (const note of notes) {
        const value = note.fields?.[field]?.value ?? "";
        if (soundToPlayer(value) !== value)
          conversions.push({ id: note.noteId, field });
      }
    }
  }
  return { name, template: templates[name], have, missing, conversions };
}

async function convertSounds(invoke, model, conversions) {
  let completed = 0;
  try {
    for (const { id, field } of conversions) {
      // Re-read just before writing so edits made during confirmation survive.
      const [note] = await invoke("notesInfo", { notes: [id] });
      const value = note?.fields?.[field]?.value;
      if (value === undefined || (note.modelName && note.modelName !== model))
        throw new Error(`Note ${id} changed or disappeared`);
      const next = soundToPlayer(value);
      if (next === value) continue;
      await invoke("updateNoteFields", {
        note: { id, fields: { [field]: next } },
      });
      completed++;
    }
  } catch (err) {
    throw new Error(
      `${model} audio conversion stopped. ${completed} of ${conversions.length} updates confirmed. Check Anki before retrying. ${err.message}`,
      { cause: err },
    );
  }
  return completed;
}

/**
 * @param {object} deps
 * @param {(action: string, params?: object) => Promise<any>} deps.invoke  AnkiConnect call
 * @param {(name: string) => Promise<string> | string} deps.read  reads a file in anki/
 * @param {{ css: string, noteTypes: Array<{ name: string, fields: string[], cardName: string, front: string, back: string }> }} deps.definitions  note-types.json
 * @param {(message: string) => void} [deps.log]
 * @param {(message:string)=>Promise<string|null>|string|null} deps.choose
 * @param {(message:string)=>Promise<boolean>|boolean} deps.confirm
 * @returns {Promise<string[]>} what was done, one line per change
 */
export async function installNoteTypes({
  invoke,
  read,
  definitions,
  choose,
  confirm,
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
  const plans = [];
  const summary = [];
  for (const nt of definitions.noteTypes) {
    const template = {
      Front: stamp(await read(nt.front)),
      Back: stamp(await read(nt.back)),
    };
    const update = existing.includes(nt.name);
    const plan = update ? await planUpdate(invoke, nt, choose) : null;
    if (update && !plan) return [];
    plans.push({ nt, template, plan });
    if (!plan) summary.push(`Create ${nt.name}.`);
    else {
      summary.push(`${nt.name} — replace “${plan.name}” and shared styling.`);
      if (plan.missing.length)
        summary.push(`Add fields — ${plan.missing.join(", ")}.`);
      for (const field of nt.playerAudioFields ?? []) {
        const count = plan.conversions.filter((c) => c.field === field).length;
        summary.push(
          `Convert legacy sound tags to audio players in ${field} on ${count} existing note(s).`,
        );
      }
    }
  }
  if (
    !(await confirm([`Install card style v${version}?`, ...summary].join("\n")))
  )
    return [];

  for (const { nt, template, plan } of plans) {
    if (plan) {
      const installed = await invoke("modelTemplates", { modelName: nt.name });
      const current = installed[plan.name];
      if (
        !current ||
        current.Front !== plan.template.Front ||
        current.Back !== plan.template.Back
      )
        throw new Error(`${nt.name} template changed. Review and retry.`);
      // Add fields introduced since the note type was created, before the templates that
      // reference them (Anki rejects templates naming unknown fields).
      const have = plan.have;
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

      const cardName = plan.name;
      const before = styleVersionIn(current.Back);
      await invoke("updateModelTemplates", {
        model: {
          name: nt.name,
          templates: { [cardName]: template },
        },
      });
      try {
        await invoke("updateModelStyling", { model: { name: nt.name, css } });
      } catch (err) {
        throw new Error(
          `${nt.name} template updated but CSS update unconfirmed. Run the installer again to repair the style. ${err.message}`,
          { cause: err },
        );
      }
      report(
        before === version
          ? `Reinstalled card style v${version} of "${nt.name}"`
          : `Updated "${nt.name}" from ${describeStyle(before)} to card style v${version}`,
      );

      if (plan.conversions.length) {
        const converted = await convertSounds(
          invoke,
          nt.name,
          plan.conversions,
        );
        report(`Converted legacy audio on ${converted} "${nt.name}" note(s)`);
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
