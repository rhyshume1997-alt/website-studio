# Plan: drop in components from 21st.dev and similar, then design them in Studio

**Status: decision 1 approved by the owner on 5 Dec 2026 (D-030): build C1, then C2. Decisions 2 to 6 are still open.** Nothing here is built yet. Written 5 Dec 2026 on `main` at `20da086`.

It brings parts of Phase 3 (controlled component insertion, MASTER-PROMPT §15 and §33) forward, so it changes the approved Phase 2 order (D-026). Section 6 lists the decisions needed.

## 1. The goal

Take a component from 21st.dev, a shadcn-style registry or GitHub. Drop it into a page of an Astro site. Then change its colours, size, spacing and text in Studio, with the same diff, approval, check-after-reload and revert as today.

## 2. What happens today (tried on 5 Dec 2026)

The trial used a made-up café site, a copy of the synthetic fixture at `C:\Studio Test\Demo Cafe`. The component was "Gradient Slide Button" by badtz. It was found on 21st.dev and taken from the author's own public docs (MIT licence with an extra resale rule). It needed React, Tailwind, `clsx` and `tailwind-merge`.

| Step | Result |
| --- | --- |
| Find the code on 21st.dev | **Blocked without an account.** 21st.dev shows only the demo usage. The component's source "comes with a free account". |
| Find the code at its original source | Worked. The author publishes the code and a shadcn registry file. |
| Add Tailwind without changing the rest of the site | Worked: theme and utility layers only, no preflight reset. Install took about 7 seconds. |
| Drop the component into `index.astro` | Worked, done by hand by an agent: component file, helper, import and usage. |
| Hover effect in Studio's preview | Worked. |
| Select the component in Studio | **No.** Clicking it selected the parent `section.hero`. |
| Edit its colours, size or text in Studio | **No.** |

## 3. Why Studio can't edit it yet (from the code)

1. **Only `.astro` files are parsed** (`src/core/astro-source.ts`). Component tags are never given an ID (`taggable` is false for components). A component rendered without a `client:` directive is invisible to Studio, and clicks fall through to the nearest tagged parent.
2. **Islands are partly supported.** With a `client:` directive, the usage is selectable, and existing plain string props can be changed (`planProp`, `src/core/styles.ts`). Examples: `className="rounded-3xl"` and `colorFrom="#F54900"`. Styles on islands are refused, and props can't be added. Adding `client:` only to make a component editable would ship React to the visitor's browser for no reason, so this plan doesn't rely on it.
3. **Tailwind isn't understood.** Utility classes have no CSS rule in the project's source. The browser reports the generated rule, and Studio refuses with "The browser applies a rule Studio's source analysis did not find" (`disagreement` in `styles.ts`). This was found by reading the code, not by running it.
4. **There is no insertion edit kind,** and no way to add files or packages to a project through Studio.
5. **No imported code runs in Studio's own preview yet.** The workshop needs a proven sandbox first (D-026, amendment A4), and none is proven on Windows.

## 4. Proposed slices

Each slice has a working demonstration, unit and end-to-end tests, documented limits, and a stop for your review. Every new edit kind follows the existing rules: it produces splices, re-parses the result before proposing, and gets a unit test and an e2e test. The time estimates are rough. They assume the existing test suites keep passing, and include tests and docs.

### C1. Select and edit component usages (about 2 days)

- Give every component usage in an `.astro` file an ID, not just islands. Mark it with a comment before it, as islands are marked now, so nothing is added to the component's own output.
- The bridge selects the first rendered element after that marker, so clicking the 21st.dev button selects `<GradientSlideButton>`.
- Edit existing plain string props on any usage, including `className`, colour props and the text between the tags, when it is plain text.
- Not in C1: adding props, or editing inside the component's `.tsx` file.
- **Demo:** select "See today's cakes", change `colorFrom` to the café's blue, review the diff, approve, and check after reload.

### C2. Tailwind class edits (about 3 days)

- Where an element's look comes from utility classes in a plain `class` or `className` string, Studio offers class edits instead of CSS edits. Examples: swap `rounded-3xl` for `rounded-md`, `px-4` for `px-6`, or `bg-neutral-50` for another colour.
- Classes are changed as whole words in the string. Studio never writes new CSS rules for Tailwind elements.
- New classes must match a fixed list of Tailwind patterns (spacing, sizing, radius, colour, font size and weight, plus arbitrary values like `bg-[#1d3557]` under the existing value checks).
- Preview: temporary class changes in the preview, then the usual check after reload against computed styles.
- Only when Tailwind is detected in the project (a Tailwind import and the Vite plugin), with the detected version shown.
- **Demo:** make the button's corners square and its padding larger, then approve and check after reload.

### C3. Insert a component into a page (about 4 days)

- A new edit kind: **insert component** above, below or inside a selected element in an `.astro` file (§9 and §15).
- **Input** is pasted code, or a public shadcn-format registry file the owner gives by URL (see decision 4). Studio identifies the files, imports, packages and licence.
- **Before approval it shows:**
  - every new file, with its full contents;
  - the import line and the usage;
  - every package, with its exact version and licence;
  - a static check for outside URLs, `fetch`, `eval`, `dangerouslySetInnerHTML` and package scripts;
  - the provenance comment it will add at the top of the component file.
- **Packages** are installed only after a separate approval, with `npm install --save-exact --ignore-scripts`, never silently (§15).
- **Tailwind set-up** is a separate, optional, approved step. It uses theme and utility layers only, so the site's own styles don't change.
- **All-or-nothing:** files, `package.json` and the lockfile change together or not at all. **Revert** removes the files and restores the old `package.json` and lockfile.
- Paths go through `resolveInside()`. Nothing is written outside the project, and nothing Studio-specific is written into it.
- **Demo:** paste the badtz button code, choose "below Book a visit", approve the files, approve the packages, and see it in the preview. Then revert, and the project is byte-for-byte as before.

### C4. Keep found components in the catalogue (fits P2-3)

- Save what was inserted to the component catalogue planned in P2-3, as an inert entry. It keeps the original input, source URL, author, licence, packages and versions.
- Reuse it in another project with C3.
- The licence rules apply: unknown blocks production reuse, and client-owned work stays with that client.

### C5. Preview before inserting (later, needs the sandbox)

- Seeing a component before it touches a project needs the workshop and its sandbox (P2-4, amendment A4). Until that is proven, C3's preview happens in the project's own dev server, after you have approved the diff, on an isolated copy (ISOLATION.md).

**Suggested order:** C1, then C2, then C3, then C4.
- C1 and C2 give the "design it in Studio" part for components an agent drops in today. That's the quickest useful result.
- C3 then removes the manual drop-in step.

## 5. Security: what changes

- **Inserted code runs like the site's own code.** Once you approve an insertion, the component is part of the project. It runs in the project's dev server, which has the clean environment, the loopback-only binding and the network guard, but no filesystem sandbox. That is the same trust as the site's own code today. This is why C3 shows every file, package and risky pattern before approval, and why ISOLATION.md's advice to work on an isolated copy matters more.
- **Package scripts never run.** Installs always use `--ignore-scripts`. A package that needs its install script is reported, not installed.
- **Nothing runs before approval.** Studio doesn't execute imported code before you approve the diff, and never inside Studio's own interface.
- **No scraping and no account automation.** Code behind a 21st.dev account is fetched only by you, while signed in, and pasted in. Studio uses only public, documented registry files (the shadcn registry format) when you give the URL.
- **New threats to test:**
  - a component file that tries to write outside `src/components`;
  - a package with an install script;
  - a registry file pointing at outside URLs;
  - an oversized paste;
  - a class string containing `"`, `{` or `<`.

## 6. Decisions for you

1. **Order:** do C1 and C2 before finishing P2-3 and P2-4? The open prompt-library PRs, rhyshume1997-alt/website-studio#7 and rhyshume1997-alt/website-studio#8, aren't affected.
2. **Trust:** do you accept that an approved inserted component runs in the project's dev server with the same trust as the site's own code (section 5)?
3. **Tailwind:** should Studio support Tailwind class edits (C2)? And is "theme and utilities only, no preflight" the default when Studio adds Tailwind (C3)?
4. **21st.dev:** manual paste only for account-gated code, and public registry URLs only when you give them? Their paid tools (for example their Magic MCP) would go through the existing cost-model gate and stay off unless you approve the exact price text.
5. **Reading a component's props from its `.tsx` file** (needed to offer props that aren't set yet): TypeScript is currently only a development dependency. Options: make a parser a runtime dependency (licence checked, pinned), or leave adding props to an agent for now. This is not needed for C1 or C2.
6. **Hydration:** Studio never adds a `client:` directive just to make a component editable?

## 7. What this plan does not claim

- That Studio can edit inside any React component. C1 and C2 edit the **usage** in the `.astro` page: props, class names and plain text. Changing a component's internals stays a source edit or an agent task.
- That 21st.dev has an integration. None is built or verified.
- That any imported code is safe. The sandbox (A4) is still unproven, especially on Windows.
- Next.js or plain React projects. Astro with React components comes first (§32).
