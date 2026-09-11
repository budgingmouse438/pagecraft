# Pagecraft

A local browser-based visual source editor with persistent page sessions, Apply/Discard, source checkpoints, and an independently runnable frontend protection checker.

## Run

Requires Node.js 20.9+ and a local Chrome or Edge installation for automated checks. This workspace was verified with Node 24 on Windows and Edge.

```powershell
cd path\to\pagecraft
npm install
npm start
```

Open **http://127.0.0.1:4317**. The editor binds to loopback only. Preview origins use ports 4318 and 4319; framework development processes use ports 4418 and 4419. Set `PAGECRAFT_PORT` before launch to move this group of ports. Set `PAGECRAFT_DATA` to change the history/runtime storage folder.

The included sample is available through **Try the included sample**. Editing and Apply work on actual files in `examples/static`, so use Discard, Undo, or Restore as appropriate.

## Use with a project

1. Select **Connect project** and enter the absolute path to the project folder.
2. Select a discovered page and open its workspace. A checkpoint captures the current page and a conservative superset of shared source dependencies before edits are enabled.
3. For a framework project, select **Prepare dependencies** if needed. It runs the project's dependency installation and development server in an isolated copy. Connect only projects you trust; isolation here means separate files, not an operating-system security sandbox.
4. Select an element in the page. Choose a property, enter its CSS value, select the applicable Tailwind condition if supported, and select **Preview change**.
5. Review the original-source diff. Repeated source elements require an explicit **All occurrences** choice; an instance-specific override is refused when the adapter cannot express it safely.
6. Select **Run checks** and inspect the report, before/after screenshots, and coverage limitations. Failed or inconclusive required checks block Apply.
7. **Apply changes** writes the staged source to the original project. **Discard** removes the candidate while preserving original files.

The browser interface connects to a local Node process. Project code runs on a separate preview origin, and source-writing API requests require the editor token and current session identity. This prevents the preview from directly invoking editor actions or an outdated tab from operating on a newly selected session.

## Sessions, history, and recovery

- Refreshing, closing, or reopening resumes the page's existing session, including staged source changes.
- Only **New Session** replaces it. Pending edits must first be applied or discarded; the tool never silently chooses for you.
- Switching pages suspends the existing page session and resumes or initially creates the selected page's session. It does not delete the other session. This is an implementation default for the previously unresolved multiple-page behavior.
- Each session stores its original checkpoint, current tracked hashes, staged patches, source transactions, and an append-only JSONL action log. **Export** downloads the active session's complete event history.
- **Undo last Apply** reverses the latest applicable Apply transaction, provided the affected source still matches that transaction.
- **Review & restore** shows affected files before restoring the initial checkpoint. It blocks on intervening external changes and preserves unrelated files.
- An interrupted multi-file write retains before/after contents in a recovery journal. **Recover interrupted write** restores only files that still match those versions; manual conflicts require review.
- History is retained without automatic deletion. There is no retention-policy UI or old-session browser yet; previous session folders remain accessible on disk.

Data is stored under `.pagecraft/sessions/<session-id>/` by default:

```text
state.json                session, checkpoint manifest, patches, transaction journal
events.jsonl              durable semantic action history
blobs/<sha256>            checkpoint source and asset contents
reports/<report-id>/      validation report and before/after screenshots
```

The checkpoint includes the working copy, including uncommitted work. It does not depend on Git, and no Git resets are used. Dependency trees, generated bundles, `.env` files, private-key files, symlinks, databases, and remote service data are excluded. The UI shows dependency coverage; source snapshots do not guarantee an offline reproduction of remote fonts or services.

Actions mean semantic operations: selections, property changes, scope/viewport changes, preview refreshes, validation, apply/discard, undo, restore, session transitions, failures, and recovery. Raw mouse movements and keystrokes are not recorded. Those granularity and retention defaults are documented implementation choices, not earlier user-approved requirements.

## Current compatibility

| Project/source | Supported behavior | Boundary |
| --- | --- | --- |
| Static HTML/CSS/JavaScript | Instrumented preview; edit selected HTML element's inline appearance; persist original HTML. Linked assets and scripts run from the copy. | Conditional CSS-rule editing and shared stylesheet/token rewriting are not implemented. Inline edits affect the selected source element across conditions unless constrained by CSS. |
| Next.js + React TSX/JSX | Isolated real Next development previews; intrinsic JSX element mapping; static Tailwind class transformations and literal inline-style objects. | Verified on the supplied Next.js 16.2.9 / React 19.2.4 project. Dynamic routes require additional route configuration and are disabled in the page picker. |
| Vite + React | Vite runtime adapter and the same JSX source editor. | Adapter provided but not exercised on a user-supplied Vite project in this workspace. |
| Vue, Svelte, Angular, Astro, custom runtimes | Compatibility reporting/read-only unsupported areas. | Source adapters are not implemented. This release does not claim universal framework support. |
| Dynamic class/style expressions or spread props | Explicit unsupported-source error. | No guessed rewrites. |
| Repeated component output | Explicit all-occurrences scope. | Per-instance overrides require a component-aware adapter. |

Editable properties: text/background color, width, height, min/max width, padding, margin, gap, corner radius, and font size. Resizing currently uses property controls; drag handles, insertion/deletion/reordering, text editing, direct token editing, and redo are not implemented.

Tailwind conditions: base, `sm`, `md`, `lg`, `xl`, `dark`, `hover`, `focus`, and `dark:hover`. Existing other conditions are preserved. Ambiguous arbitrary text/background utilities and `!important` utilities are refused. Arbitrary project breakpoint definitions require adapter work; the current automated intent scenarios use Tailwind's default thresholds.

Previews currently proxy GET/HEAD requests only. Backend form submissions, authenticated application state, and custom server mutations need a project-specific integration. Editor Apply writes source only; it does not deploy or publish the project.

## Independent frontend protection tool

Run the checker against two existing page servers:

```powershell
npm run check -- --baseline http://127.0.0.1:8000 --candidate http://127.0.0.1:8001 --out ./guard-report
```

It writes `report.json` and before/after screenshots for 390, 768, and 1440 CSS-pixel widths in light and dark themes. It works on ordinary uninstrumented pages, using structural element correspondence; the editor provides more stable IDs and edit intent when connected.

Checks include new page overflow, clipped content, runtime errors, disappearing targets/elements, and unintended color/typography changes. In editor mode it also verifies that generated source reproduces final requested property values at applicable scenarios, and runs existing `lint`, `test`, and `build` scripts on a clean uninstrumented candidate. These scripts execute the project's own commands, with a three-minute timeout per command.

Exit codes: `0` passed recorded checks, `1` failed, `2` inconclusive/setup error.

**A passing result is bounded to the report's coverage.** Missing project tests are explicitly unavailable, not passing. Screenshot capture is evidence for manual comparison, not a pixel-diff assertion. Full interaction coverage, focus/hover visual regression comparisons, overlap detection, accessibility auditing, custom breakpoints, multiple-route dependency impact, dynamic test data, and arbitrary design-system rules need additional project scenarios. Neighbor size changes are reported for review because intended resizing can move or resize surrounding content.

## Validation performed

- `npm test`: source transformations, unsupported cases, checkpoint dependency capture, stable element correspondence, resume/New Session, source conflicts, apply gating, undo, restore, recovery, and browser-driven regression detection.
- `node scripts/smoke.mjs`: full API workflow using a disposable sample copy: checkpoint → stage → resume with pending edits → six browser scenarios → Apply → reopen → Undo → New Session.
- A preview-only trial on a Next.js 16.2.9 / React 19.2.4 reference project exercised a staged color edit, six responsive/theme scenarios, lint, and a production build. The trial discarded the candidate and verified that the original source hash was unchanged.

The smoke script is a development verification tool and changes which project the running editor displays.

## Extending the system

`src/adapters.js` owns discovery, dependency coverage, source-node mapping, and source transformations. `src/runtime.js` owns isolated project materialization and development processes. Add new source formats there with explicit supported/unsupported outcomes and tests before enabling edits. `src/sessions.js` owns history, checkpoints, conflict checks, and source transactions. `src/guard.js` is independent of the editor server and can be integrated into another local workflow.

The original planning document is `../visual-page-editor-plan.md`. This implementation establishes the core workflow; the compatibility table above identifies the remaining scope rather than silently promising support for every frontend project.
