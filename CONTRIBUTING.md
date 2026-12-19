# Contributing to mpv-subtitleminer

For setup questions, start with the [FAQ](docs/faq.md) and [troubleshooting guide](docs/troubleshooting.md). To report a bug, include the steps, expected result, actual result and [diagnostic details](docs/troubleshooting.md#still-stuck). Use sample dialogue and remove personal paths and card contents from screenshots.

## Start a change

Create a focused branch from the latest `master` in your clone. If you work from a fork, update your local `master` from this repository first.

```sh
git switch master
git pull --ff-only
git switch -c fix/selection-preview
```

See [development](docs/development.md) for build commands and the [architecture diagram](README.md#how-it-works) for how the components communicate. For a bug fix, try to reproduce the failure with a small test before changing the code.

## Follow the existing conventions

- **Rust** · Use stable Rust with edition 2024 and format the files you edit with rustfmt. Keep slow media work outside the client message loop. For protocol changes, check the server and page together.
- **Vue and TypeScript** · Follow the page’s [Prettier settings](page/.prettierrc) and ESLint rules. Keep reusable state in composables and pure transformations in utilities. Test asynchronous behaviour with mock responses.
- **mpv and installers** · Keep existing user options working. Document new defaults in the [sample configuration](mpv/script-opts/mpv-subtitleminer.conf) and show how to override them.
- **Anki** · Use mock data or a disposable profile for tests. If you change a bundled template or its CSS, bump `styleVersion` and check the [installation and conversion behaviour](anki/README.md#card-style-version).
- **Documentation** · Use relative links for repository files, descriptive image alt text and the labels shown in the app. Add a new user guide to the [documentation index](README.md#documentation).

## Check the affected parts

Run commands from the repository root. CI uses Node 26. Install page dependencies with `npm --prefix page ci` before working on the page.

| Change | Checks |
| --- | --- |
| Server | `cargo test --locked` and `cargo clippy --locked --all-targets -- -D warnings` |
| Page | `npm --prefix page run lint`, `npm --prefix page run format`, `node --test page/tests/*.test.mjs` and `npm --prefix page run build` |
| Browser behaviour | After the build, run `node page/tests/browser.mjs` using [a supported browser](docs/development.md#run-checks). |
| Note types | `node anki/test-note-types-core.mjs` |
| Shell or PowerShell installer | Run ShellCheck on changed shell scripts and the [PowerShell syntax check](.github/workflows/ci.yml). Test a fresh install and an update in a temporary configuration folder. |
| Markdown | Run the local link checks below. Preview changed tables, screenshots and Mermaid diagrams on GitHub. |

### Documentation checks

```sh
npm --prefix .github/scripts/docs ci --ignore-scripts
npm --prefix .github/scripts/docs test
```

The checker reads tracked Markdown files from your working tree. Stage new files so it can see them. Local files, images and Markdown heading fragments are checked on pull requests. Run `npm --prefix .github/scripts/docs run external` to check web destinations separately. This contacts the linked sites. The scheduled workflow runs the same check weekly.

## Open a pull request

1. Inspect `git diff` and run `git diff --check`. Keep unrelated build output and personal configuration out of the commit.
2. Use a short commit subject describing the change. The release notes group `feat:` and `fix:` commits separately and accept scopes such as `fix(page):`.
3. Push your branch and open a pull request against `master`. Explain the user-visible change, how you tested it and any platform or migration limitations. Include before-and-after screenshots for visual changes when helpful.
4. Review the CI results. If a check fails, include the relevant error and what you tried when asking for help.
