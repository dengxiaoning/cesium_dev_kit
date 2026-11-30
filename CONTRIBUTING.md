## How to contribute

This project exists thanks to all the people who contribute.<br/>

<a href="https://github.com/dengxiaoning/cesium_dev_kit/graphs/contributors">
<img src="https://contrib.rocks/image?repo=dengxiaoning/cesium_dev_kit" />
</a>

- If you want to contribute, you can [Raise an issue](https://github.com/dengxiaoning/cesium_dev_kit/issues/new) Or submit a Pull Request.

**Pull Request:**

- The procedure for submitting a `pull request` is as follows

1. Fork [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit)
2. Clone a new repository made with forking.
3. Create your own branch: `git checkout -b feat/xxxx`
4. Install modules with npm or yarn command.
5. Let's develop!
6. Submit your changes: `git commit -am 'feat(function): add xxxxx'`
7. Push your branch: `git push origin feat/xxxx`
8. Add a changeset if library users can notice the change (`npm run changeset`, commit the generated
   `.changeset/*.md`). Pure docs / CI changes don't need one — see [RELEASING.md](RELEASING.md) for how to
   pick `patch` / `minor` / `major`.
9. Make a new `pull request` in [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) repository.

## Touching JSDoc? Run the docs gate first

CI regenerates both doc sites and fails if any English page still contains Chinese. The check
only sees the generated HTML, so problems stay invisible until a rebuild. Three traps:

- **Do not put `@category` in source.** Categories are injected from `CATEGORIES_ZH` / `CATEGORIES_EN`
  in `scripts/gen-api-stubs.mjs`; a hand-written tag survives into `modules.html` as Chinese.
- **Comments inside an `@example` code fence are skipped** by the translator. Drop the ` ```ts `
  fence, or write the comment and any sample strings in English.
- Add missing text to `scripts/i18n/exact.json` (single line) or `blocks.json` (multi-line, key is
  the lines joined with `\n`). Whatever is left is listed in `.i18n-untranslated.md`.

Run this before pushing anything under `src/`:

```bash
npm run docs:verify   # docs:all + docs:check
```

## Git Contribution submission specification

- `feat` New features
- `fix` Fix bugs
- `docs` document
- `style` Format and style (changes that do not affect code operation)
- `refactor` Refactor
- `perf` Optimize related, such as improving performance and experience
- `test` Add test
- `build` Compilation related modifications, changes to project construction or dependencies
- `ci` Continuous integration modification
- `chore` Changes in the construction process or auxiliary tools
- `revert` Rollback to previous version
- `workflow` Workflow improvement
- `mod` Uncertain modification classification
- `wip` Under development
- `types` type

---

Welcome interested friends to join together to improve the function, so that the work is more efficient, the development is simpler, and the life is more comfortable.
