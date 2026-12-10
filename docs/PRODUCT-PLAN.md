# Product completion plan: from features to an everyday design app

Status: **proposed, 10 Dec 2026. Nothing in Stages 2 to 5 is built.** Stage 1 (one integrated candidate) is in PR #19.

The owner's goal: open Studio from a desktop shortcut, import a local project or GitHub repository, open the running site, select elements visually, change their design, replace components, add effects, and approve the source changes. Small design adjustments should not need an AI agent.

## 1. Honest audit (10 Dec 2026)

**What was inspected:**
- the 14 open pull requests (#5 to #18) and all 18 remote branches;
- the CI results on each pull request's head;
- the newest chain (`claude/library`), with the full suite run on it;
- the security register and its known gaps;
- the library and prompt library code.

There is no local installation to inspect here: this session runs in a cloud container. The owner's Windows computer is listed for Remote Control but is not offered to cloud sessions (see section 7).

### 1.1 What works, measured

These were run in the interface by the end-to-end tests, on Linux, on the integrated candidate. Windows results are in PR #19.

| Capability | Evidence |
| --- | --- |
| Open a local Astro 7 folder, safety scan, approved command, dev server on 127.0.0.1 | e2e vertical slice |
| Select an element; see where each style comes from; temporary edit; exact diff; approve; check after reload | e2e vertical slice, confirm suite, verify suite |
| Style edits: token, rule, variant, breakpoint, new declaration; browser confirms the winning declaration | e2e confirm suite |
| Static text and plain string props (islands and server-rendered component usages) | e2e C1 |
| Drag handles for width and vertical padding | e2e drag handles |
| Tailwind utility swaps on existing classes | e2e C2 |
| Add a pasted React `.tsx` component (or registry JSON) above, below or inside an element, with review, packages and byte-for-byte revert | e2e C3 |
| Open a site from a GitHub link (shallow copy without push link or secrets) or rebuild an owned live site as Astro | e2e import |
| Desktop launcher and app window with a one-time launch code | unit + e2e launch |
| Design library: save colours, fonts and heading styles from the page; versions; favourites; agent requests; drop code pieces in through the reviewed insert | e2e library |
| Prompt library: Markdown import as inert text, search, categories, favourites, revisions, compare, export, backup and restore; variables filled from the project and selection | e2e prompts |
| Change log and revert of Studio's own changes | e2e |

### 1.2 What does not exist yet (do not assume otherwise)

- **No visual previews of components, animations or shaders.** The design library stores them as code text and shows the text, not a rendering. There are no thumbnails.
- **No component workshop.** There are no controls for radius, spacing, shadows, hover, press, timing, easing, or animation and shader parameters. Today's controls act on elements already on the page, through the inspector.
- **No initial collection.** The library starts empty.
- **No search in the design library.** Search exists in the prompt library only.
- **No variants of library pieces.** A piece has versions, not named variants.
- **Library categories:** the design library has six kinds (colour, font, heading, component, animation, shader), not the twelve categories asked for.
- **No sandbox for running imported code (D-026 A4).** Nothing imported is rendered by Studio itself. Inserted components run in the site's own dev server, with the site's trust, after review (D-031).
- **References:** links are stored as text and never fetched by Studio. Local screenshots cannot be attached yet.
- **Projects:** only Astro projects are supported. React components work only inside Astro pages. General React or Next.js projects are not supported (section 6).
- **Windows:** never run on the owner's machine with this candidate. `docs/WINDOWS-TESTING.md` has not been completed by the owner.

### 1.3 Duplicated work, missing integration and regressions found

1. **Two fixes for the same stale-CSS problem.** PR #6 used a secret-token sync endpoint; the chain's `settle.ts` already ran after every save. **Integrated:** one mechanism (settle), keeping PR #6's separate saving and checking and its three outcomes (D-028 note).
2. **Two libraries under one name.** The prompt library (P2-1, P2-2) and the design library (D-034) both used `library` and `/api/library/*`. **Integrated:** the prompt library moved to `/api/prompt-library/*`, and its folder may not overlap the design library's.
3. **Stacking.** PRs #12 to #18 are a single stack. Only #18 contains the whole stack, and #18 had no CI because its base was not `main`.
4. **Missing decisions.** D-030 to D-032 lived only on the plan branch (#11), while the code that depends on them was elsewhere. **Integrated.**
5. **Windows failures on GitHub:**
   - "loop copies", on #10 and #12: the stale-CSS problem, fixed by settle and D-028;
   - an import test on #17: its stand-in install blocked the test process, a test-only fix in #18;
   - 12 unit tests on a Windows CRLF checkout: fixed by #10.
6. **Fixture line shift.** C1 moved the test site's button to line 19, which broke two prompt library assertions. Updated.
7. **Privacy finding:** the `docs/design-finds` branch, in this public repository, names clients and the owner's site. It is excluded from the candidate. Deleting that branch needs the owner's approval (decision D12). `docs/MASTER-PROMPT.md` on `main` also names a client. It is the owner's specification, so it is left unchanged and flagged.
8. **Open reliability finding:** Studio's temporary save file in `src/pages/` was once seen to make Astro log an `ENOENT` error. It has not been reproduced since, so its cause is not established. Left open.

## 2. Stage 2: visual design library

### Goal
A library you can browse visually and use straight away, not a list of code snippets.

### Approach
- **Extend the D-034 design library** rather than starting a new one. It already has safe storage, versions and hashes, favourites, history and agent requests.
- Move the prompt library into the same Library window as a "Prompts" tab, so there is one place to look.
- **Twelve categories:**
  - cards and boxes;
  - buttons;
  - navigation bars;
  - menus;
  - headers and heroes;
  - footers;
  - forms;
  - React components;
  - carousels;
  - typography;
  - animations;
  - shaders and backgrounds.
- **Library features:**
  - search, over name, category, tags and source;
  - named **variants**: a saved set of parameter values on a component version;
  - source and licence fields on every piece;
  - the version history that already exists.
- **Thumbnails and previews come from Studio's own renderer (Stage 3):**
  - only **first-party pieces** (Studio's originals and the owner's own) are rendered;
  - imported code stays inert and shows the owner's own screenshot, or none.
- **Initial collection:** about 36 original pieces, three per category. Each is plain Astro markup with a scoped `<style>` and **declared parameters** as CSS custom properties (for example `--radius`, `--bg`, `--hover-lift`, `--press-scale`, `--duration`, `--easing`). React and shader pieces are the exceptions:
  - React pieces are reviewed `.tsx` files with declared props;
  - shaders are small WebGL2 fragment shaders with declared uniforms (speed, intensity, colours), plus a CSS fallback.

### Done when
- You can browse every category with thumbnails, search, favourite, open a live preview, save a variant, and see a piece's source, licence and history.
- All of that is tested in the interface, at desktop and 390 px.

## 3. Stage 3: visual component workshop

### Goal
Pick a supported piece and customise it with controls that change real properties.

### Controls
Each control is built from a piece's **declared parameters**, so no control is decorative:
- **radius:** square and rounded presets, one slider, and four linked or unlinked corners;
- **spacing:** padding and gap;
- **size:** width, height, min and max;
- **colours:** background, text, border and accent, with the project's tokens offered first;
- **border:** width, style and colour;
- **shadow:** presets and offset, blur, spread and colour;
- **typography:** family from the project, size, weight, line height and letter spacing;
- **opacity;**
- **states:** hover (lift, shadow, colour), press (scale, shadow), focus ring;
- **motion:** transition duration and easing (presets and cubic-bezier);
- **animations:** speed, distance, delay and iteration;
- **shaders:** speed, intensity and colours, as uniforms.

**What a parameter edit changes:**
- **In the workshop:** the piece's variant values, stored in the library.
- **In a project:** after "Insert" or "Apply to the selected element", Studio writes ordinary source through the existing reviewed paths:
  - token, then scoped `<style>`, then named CSS file;
  - never inline styles;
  - diff, approval, check after reload, and revert.

### Isolation: what renders, and where
1. **CSS-only first-party pieces (most of the collection):** rendered in an iframe with `sandbox=""`, so **no scripts at all**. The page is built by Studio with a CSP of `default-src 'none'; style-src 'unsafe-inline'; img-src data:`. Nothing in it can run, so the A4 process sandbox is not needed for these.
2. **First-party pieces that need script (shaders, carousels, React):** run in an opaque-origin iframe with `sandbox="allow-scripts"` and a CSP that allows no connections. Messages use the A4 `MessageChannel` plus nonce plus schema rules. This is the "limited workshop with reviewed components" that A4 allows. It is **not** proof that imported code is safe.
3. **Imported code:** never executed in the workshop until the A4 OS-level sandbox is proven on that platform. On Windows, assume not, until shown otherwise. Imported pieces can still be inserted into a project through the existing reviewed C3 path, where they run with the site's own trust (D-031), as today.

### Done when
For a card, a button, a nav bar, an animation and a shader, each control visibly changes the preview. "Insert" and "Apply" produce the expected source diff, which is verified after reload and reverts cleanly. This is tested in the interface, with screenshots at 1440 and 390.

## 4. Stage 4: inspiration and imports

- **Prompts:** keep the P2-1 Markdown import, which is inert until used.
- **Design descriptions:** pasting one creates a library request (D-034 "Make me one like this").
- **References:**
  - public URLs are stored as text, and Studio does not fetch them (decision D6);
  - local screenshots can be attached (PNG, JPEG or WebP, size-limited, re-encoded by the browser before saving, stored in the data folder, never in a project).
- **Creating an original from a reference is agent work, and the interface says so plainly.** The request carries the reference text, screenshots and wanted parameters. An agent answers with an original piece that has declared parameters. The answer arrives as a new version for review. Studio does not claim to generate it locally.
- **Manual import of React components and registry items:**
  - extend the C3 paste with source URL, licence, author and dependency list, stored on the library piece;
  - refused or flagged: unknown licence, "no redistribution" licences, and pasted text that looks like a paid or gated source (the owner confirms rights);
  - Studio never signs in to, scrapes, or bypasses paid registries.

## 5. Stage 5: proving the workflow

A new acceptance suite, `tests/acceptance/workflow.test.ts`, runs on a disposable copy of a synthetic project. It covers the owner's 13 steps:

1. Launching from the desktop. Automated: the launch-code window. On Windows: the owner's run, recorded.
2. Importing a project: a local folder and a GitHub link to this repository's fixture.
3. Restyling an existing card: radius, background and shadow, through the inspector.
4. Inserting a new button from the library.
5. Customising a navigation piece in the workshop, then inserting it.
6. Importing a Markdown prompt.
7. Creating an original component from a reference: an agent request, with a scripted test agent answering.
8. Previewing and customising an animation: speed, distance and easing.
9. Previewing and customising a shader: speed, intensity and colours, checked by pixel sampling of the canvas.
10. Saving a reusable variant.
11. Restarting Studio, and checking that the library, variants, prompts, change log and project all persist.
12. `astro build` of the edited copy succeeds.
13. Reverting every change, and checking that the files match the original byte-for-byte while unrelated edits made outside Studio are kept.

Rendered output is checked at 1440 and 390. A recorded video and screenshots are kept for each run. Windows: the owner runs the same suite, using `docs/WINDOWS-TESTING.md` plus this suite.

## 6. Support matrix (to be shown in the interface and README)

| Project type | Status |
| --- | --- |
| Astro 7 sites | Supported: select, style, text, props, insert, revert |
| React components inside Astro pages (islands and server-rendered usages) | Partly: select, plain string props, `className` and Tailwind classes, insert and revert. No prop editing for inserted `.tsx` yet. |
| Tailwind in Astro | Utility swaps on existing class lists |
| General React (Vite) or Next.js projects | **Not supported.** It would need a new adapter (D7) |

## 7. The owner's Windows computer

This session cannot reach it. "RhysDesktop" lists the `website-studio` folder for Remote Control, but it is not offered to cloud sessions. The usual causes are:
- the Claude app on that computer needs updating;
- cloud sessions are not allowed to run commands there;
- the folder is inside a hidden folder.

To let a session launch Studio there, take screenshots and record it, either:
- fix that in the Claude desktop app (Settings, Claude Code, Remote Control); or
- run a Claude Code session on that computer itself.

## 8. Decisions for the owner

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Format of Studio's own pieces | Astro + scoped CSS with declared CSS custom-property parameters. React `.tsx` only for the React category. |
| D2 | One Library window (design pieces + prompts as tabs) | Yes |
| D3 | Thumbnails rendered by Studio's Chromium (already a dependency) for first-party pieces only | Yes |
| D4 | Shaders as plain WebGL2 fragment shaders, no new dependency; first-party only until A4 is proven | Yes |
| D5 | Animations: CSS transitions and keyframes only; `motion` stays deferred (A5) | Yes |
| D6 | Reference URLs stored as text, never fetched by Studio; screenshots attached by you | Yes |
| D7 | General React or Next.js project support | Not in this plan; propose separately later |
| D8 | "Make one like this" stays agent work, clearly labelled | Yes |
| D9 | Once PR #19 is reviewed, merge it and close #5 to #18 as included | Yes |
| D10 | Windows proof needs your computer: enable cloud access, or run a local session | Your choice |
| D11 | Approval of the BlueOak-1.0.0 `graceful-fs` licence for the test site (from C2) | Already asked in #14; still open |
| D12 | Delete the public `docs/design-finds` branch (it names clients) | Yes. It stays in git history unless the repository's history is rewritten. |

## 9. Order and rough size

| Step | Depends on | Size |
| --- | --- | --- |
| Stage 1: review and merge PR #19; Windows run on your computer | your review, D9, D10 | done here, plus your run |
| Stage 2a: categories, search, variants, source and licence fields, one Library window | Stage 1 | ~2 days |
| Stage 3a: script-free renderer, parameter schema, controls, variants, thumbnails | 2a, D1, D3 | ~4 days |
| Stage 2b: initial collection of ~36 original pieces | 3a | ~3 days |
| Stage 3b: insert and apply to a project through the reviewed paths | 3a | ~3 days |
| Stage 3c: script-enabled first-party previews (shaders, carousels, React) | 3a, D4 | ~3 days |
| Stage 4: screenshots, reference requests, import metadata | 2a, D6 | ~2 days |
| Stage 5: workflow acceptance suite, video, Windows run | all, D10 | ~2 days, plus your Windows run |

These sizes are estimates, not commitments. Each step is its own pull request, with tests in the interface, and is not merged without your approval.
