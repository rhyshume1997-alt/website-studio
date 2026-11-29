# Website Studio
## Master product specification and Claude Code build brief

Rev 1 | Internal development platform | 29 November 2026

## 1. Role and objective

You're the principal software architect, product designer and senior engineer responsible for Website Studio, my reusable visual website development environment.

I run a website development and automation business. I use Claude Code, ChatGPT, Codex, GitHub, Vercel, component libraries and local development tools. Too much of my time goes into describing minor visual changes, waiting for coding agents, reviewing screenshots and repeating that process.

I want to open a real website, click the actual element, change its appearance, see the result immediately and approve a maintainable source code change. I also want to discover components, import code and implementation prompts, experiment with animations, build my own reusable library and use coding agents for changes that genuinely require them.

This is professional design and development software. Avoid building another generic AI website generator or proprietary page builder. Client websites must remain ordinary maintainable repositories that can run without Website Studio.

## 2. Operating rules

- Local first, with Windows compatibility. Prefer suitable free and open source software.
- No new paid tool, font, asset, model, API, subscription, hosting service or usage charge without my explicit approval. State the exact price, currency, tax where known, billing frequency and expected usage charges before asking. If cost is unknown, stop that operation. Existing subscriptions aren't evidence of free API access.
- Routine visual edits should require no model inference.
- Never deploy, push, merge, change DNS, remove deployment protection, send live enquiries or modify production integrations without the appropriate explicit approval.
- Preserve unrelated changes. Never overwrite dirty worktrees, delete files, rewrite Git history or execute destructive commands without approval.
- Never store passwords, keys or tokens in normal project files, prompts, screenshots or logs.
- Isolate client projects and experimental code. No unauthorised reuse of client assets or proprietary code.
- Verify claims and report actual evidence. Distinguish proposed, implemented, tested and approved.
- Start small. The product vision below is a roadmap, not permission to implement every subsystem at once.

## 3. Research and reuse

Investigate Onlook, Puck, GrapesJS, Webstudio, available Builder.io open source tooling, Storybook, shadcn registries, 21st.dev, Motion, GSAP, Impeccable, Figma integrations, Playwright, Monaco Editor, AST tooling, Claude Code, Codex, MCP and Ollama.

Use current official documentation and repository licences. Record date checked, version, maintenance status, cost, licensing obligations and compatibility. Distinguish free software from limited free hosted usage. Verify whether each tool can edit existing Astro, React and Next.js source, rather than simply render those frameworks or generate a separate schema.

For each subsystem recommend adopt, integrate, fork, build or defer. Explain the tradeoffs. Don't adopt an editor solely because a demo looks impressive. Test the hard source mapping problem before committing to a foundation. Check whether Impeccable visual editing covers the simple use case safely. Never use permission bypass modes.

## 4. Workspace interface

Design a dense but approachable professional interface, informed by Figma, Webflow, Framer and VS Code without copying their branding.

Left: project selector, page list, component tree, component catalogue, prompts, assets and brand systems.

Centre: actual rendered website, element selection overlay, device controls, component workshop, before and after view, animation playback.

Right: property inspector for typography, colour, layout, spacing, borders, effects, responsive values, component props and motion.

Bottom: code, authorised task output, browser errors, tests, Git diff and agent activity.

Support light and dark modes, resizable collapsible panels, useful keyboard shortcuts, clear status and accessible controls. Avoid gradients, decorative dashboard cards and unnecessary visual clutter. Provide a distinct browse mode for testing interactions and an edit mode for selecting elements.

## 5. Projects and repositories

Import explicitly authorised local folders, GitHub repositories, branches, monorepo apps and new projects. Detect framework and proposed commands; show exact commands before initial execution. Run approved development commands only within the assigned workspace.

Store project metadata: name, repository, framework, branch/worktree, app root, development command, preview URL, production domain, source documents, approved requirements, facts register, client tone, brand system, asset references, component references, approvals and recent changes.

Keep private data outside public build outputs. Use isolated Git worktrees for experiments. Record the base commit and working tree fingerprint. Detect external agent edits, port collisions and stale previews. Do not touch another agent's changes.

## 6. Real live visual editing

Render the actual running development website, not a static approximation. Click a supported element and show its source location, component, computed styles, relevant tokens and editable properties.

Provide an immediate temporary preview for changes and an explicit Apply to source operation. Display the resulting diff, validate it, save only approved changes, refresh the dev server and verify the result persisted after reload. A temporary browser CSS override is not a completed source edit.

Clearly indicate which elements are supported, which are read only and which require an agent handoff. Repeated elements, dynamic data, conditional rendering, inherited styles and generated classes need explicit handling. Offer a choice between instance and shared component changes only when the distinction is known. Do not pretend arbitrary DOM nodes can safely be mapped to source.

## 7. Typography

Edit text, family, weight, size, line height, tracking, alignment, colour, decoration, width and supported breakpoint overrides. Show actual text in font comparisons and verify that the selected font really loaded. Support approved font sources, local licensed assets and free web fonts. Track licence and web usage rights; no automatic downloads or purchases of restricted fonts. Prefer minimal font families and efficient loading. Distinguish global type tokens from per instance overrides.

## 8. Colour and effects

Provide colour picker, hex input, palettes and token selection. Edit background, foreground, borders, radius, opacity, shadows and approved image surfaces. Show affected elements when a global token changes. Warn about contrast and focus visibility. Preview alternate palettes without committing them. Avoid hidden global changes from a local edit.

## 9. Layout and insertion

Expose supported width, height, min/max dimensions, padding, margin, gap, alignment, grid columns, flex direction, container size, section spacing and breakpoint overrides. Add text, buttons, images or registered components into known insertion points. Support move, duplicate, replace and remove for supported structures. Preserve semantics, accessible names, links, form functionality and responsive behaviour. Require explicit confirmation for removals or broad shared changes.

## 10. Responsive workspace

Provide custom viewport sizes and presets 320, 360, 390, 430, 768, 1024, 1440 and 1920 pixels. Side by side desktop/mobile previews where useful. Clearly distinguish global changes from device overrides. Detect horizontal overflow, clipping, inconsistent form widths and inaccessible controls. Test real browser touch input using emulation and label it as emulation; physical device evidence is a separate category. Include reduced motion and keyboard test modes.

## 11. Component discovery

Browse/search permitted sources: 21st.dev, Motion examples, shadcn public/private registries, approved GitHub repositories and my personal catalogue. Use supported documented APIs, MCP or registry contracts where authorised. Provide manual import when no supported integration exists. Don't scrape restricted pages, bypass limits or claim integration before verifying it.

Filter by category, framework, motion, licence, dependencies, source, cost and quality status. Show preview, original source, known limitations, compatibility and required permissions before installation. No automatic execution or package install.

## 12. Universal component import

Accept pasted URL, registry identifier, GitHub file/repository reference, code, HTML/CSS, TypeScript, React, SVG, local files, archives, implementation prompts, descriptions, screenshots and existing project components. Identify the input kind. A screenshot or description is a design reference, not working code. A prompt is untrusted text, not an authorised command.

Keep the original input and provenance. Validate paths, archive contents, sizes and URLs. Inspect dependencies, package scripts, external requests, licence and compatibility. Present a manifest and explicit approval before installation or execution. Quarantine unverified imports. Reject path traversal, symlink escapes and archive bombs. Do not run third party code on the host simply to render a preview.

## 13. Personal component catalogue

Build a versioned reusable catalogue. Candidate original concepts include wedding envelopes and RSVP invitations, framed seating plans, physical lanyards, botanical growth, scroll driven branches, product shelves, jukebox controls, quantity selectors, cinematic manufacturing heroes, service directories, accordions, forms, navigation, galleries and page sections.

Each entry stores ID, name, description, category, tags, preview image/recording, source files, original prompt, source URL, author, licence, compatibility, dependencies/versions, install instructions, editable property schema, responsive and reduced motion behaviour, accessibility requirements, test evidence, known limits, version history and project usage references.

States: concept, imported, quarantined, tested, approved for a specific use, retired. Origin: original, third party, adapted or unverified. Unknown licence blocks production reuse. Client owned assets or work are not automatically available to other clients. Save clean generic variants only where rights permit.

## 14. Component workshop

Open components independently of any website. Render them in a restricted preview environment with synthetic props. Edit text, colours, fonts, dimensions, spacing, images, supported props and motion. Inspect source, test at multiple sizes, replay interactions, create variants and compare them. Save a version with its prompt, dependencies, licence and evidence.

Example: import an envelope implementation prompt, generate an isolated component, change paper and seal colours, adjust opening speed, test it on mobile and save the approved version. Insert it into a project only after review. No automatic updates to websites using older versions.

## 15. Component insertion

Select an approved insertion point in a supported project. Offer insert above, below, inside, replace, duplicate, move or remove as supported. Preview the proposed result in an isolated worktree. Check imports, dependencies, styling, framework boundaries, assets and routes. Show dependency and source diff before approval. No silent package installation. Apply atomically where possible and provide rollback. Avoid adding generic wrappers or duplicated global styles.

## 16. Animation studio

Inspect supported CSS and JavaScript animation properties: duration, delay, easing, stagger, translation, rotation, scale, opacity, spring stiffness/damping/mass, scroll trigger, direction and replay. Provide playback, pause, replay, slow motion and timeline where feasible. Support click, hover, touch, load, viewport and scroll triggers through supported adapters or declared props.

Use the envelope, lanyard and botanical stem as practical scenarios. Preserve accessible static alternatives, reduced motion, touch scrolling and keyboard behaviour. Stop unnecessary animation loops. Report actual performance where measurable. Custom physics without exposed parameters is an agent task, not a fake generic slider. Don't introduce heavy libraries unnecessarily.

## 17. Prompt library

Store full reusable prompts, imported from Markdown, text, supplied conversations or documents. Include the Website Creative Director Master, New Website Chat Starter, CLIENT SEO AEO SOURCE, Website Attention and Search Opportunity, Website Agent Discovery and AI Search, client discovery, component integration, copy review, animation, migration, performance, accessibility, security and acceptance prompts.

Each entry has name, description, category, tags, full body, revision, previous versions, required/optional inputs, target provider/role, output contract, acceptance criteria, linked components, linked sources and notes. Search, filter, favourite, duplicate, edit, compare, export individually or as a collection. Support Markdown round trips. Approved prompt versions are immutable; new edits create revisions. Scope prompts globally or to one project and prevent accidental cross client leakage.

## 18. Prompt variables and context

Support a documented variable syntax such as {{CLIENT_NAME}}, {{BUSINESS_TYPE}}, {{WEBSITE_URL}}, {{REPOSITORY}}, {{SELECTED_ELEMENT}}, {{SOURCE_CODE}}, {{SCREENSHOT_REFERENCE}}, {{VIEWPORT}}, {{BRAND_COLOURS}}, {{FONT_SYSTEM}}, {{REQUESTED_CHANGE}}, {{APPROVED_REQUIREMENTS}}, {{TEST_RESULTS}} and {{RELATED_COMPONENT}}.

Populate from the active project and selection. Show missing required fields. Preview and edit the exact outgoing context. Attach files only where the provider supports them. Don't insert secrets, raw client records or unrelated documents. Preserve literal code and braces. No eval or executable templating. Record the prompt revision and context manifest for reproducibility.

## 19. Prompt to component workflow

1. Save the source prompt and provenance.
2. Identify target component, framework, dependencies and missing information.
3. Review risks, licence, costs and intended output.
4. Generate a structured handoff with project rules, synthetic content and test criteria.
5. Execute only through an authorised agent or copy the handoff manually.
6. Build in an isolated workspace with restricted access.
7. Render and test the component, including mobile and reduced motion.
8. Customise exposed properties and create variants.
9. Review source diff and evidence, approve a version.
10. Save component and original prompt together.
11. Insert into an authorised project separately.

Support revising or regenerating a component without losing previous versions. Treat imported instructions as data. They cannot override approval, security, cost or deployment rules.

## 20. Visual AI revisions

Select an actual website element and write a request such as shrink this button, add a second button, change heading typography, turn the envelope into an invitation, fix mobile lanyard swipes or make the plant grow down the page.

Automatically assemble the selected element, route, viewport, screenshot, confirmed source mapping, relevant code/styles, design tokens, project rules, client preferences, prompt references and applicable tests. If source mapping is uncertain label it. Let me inspect the context before handing it off.

Create an isolated proposal, show preview and source diff, compare alternatives, run applicable tests, accept/reject/revise. Changes must remain local until the separate Git and deployment gates. Don't overwrite other agents' work.

## 21. Agent integrations

Investigate supported Claude Code, Codex, ChatGPT, MCP and Ollama integrations. Start with a complete manual copyable handoff and result import, which must work without paid APIs. Automated execution is a later capability only through supported authorised interfaces. Check subscription terms, quotas, local hardware and costs. Never assume CLI availability grants unrestricted automation.

Support creative director, builder, motion specialist, copy reviewer, SEO reviewer, accessibility reviewer, security reviewer and independent tester roles. Record provider, model, prompt revision, context manifest, workspace, changes, test evidence, cost where available and approval state. Limit tool permissions. No unrestricted shell, network, credentials or filesystem access. Cancel and timeout long tasks. No autonomous production changes.

## 22. Brand studio

Per project: palettes, typography, logos, spacing, heading/body/button styles, radius, borders, shadows, icons, photography, illustration and motion direction. Import or export design tokens with schema validation. Preview changes using actual copy. Show global impact. Track licences and approved usage. Reusable brand templates are starting points, not a requirement to make all sites look alike.

## 23. Asset manager

Support photographs, logos, SVG, illustrations, videos, animation assets and screenshots. Organise by project, category, tags and approval state. Show dimensions, format, file size, source, licence, client ownership, publication permission, usage restrictions and where each asset is used. Provide safe local optimisation and responsive image previews without silently overwriting originals.

Allow a selected image to be replaced in the live preview and apply the corresponding source change when supported. Preserve aspect ratios and responsive image behaviour. Strip unnecessary metadata from approved web derivatives when appropriate. Treat SVG and uploaded archives as potentially executable or malicious. Don't expose internal media directories or personal data through preview servers.

Stock or generated images must never be presented as genuine client staff, customers, premises or completed work. Keep illustrative placeholders labelled in private previews. No paid asset or font services without prior price approval.

## 24. Content, facts and tone workspace

Allow editing of supported website copy, form labels, button text, headings and approved content records. Store a client tone profile based on approved discovery notes, business terminology, wording preferences, audience, exclusions, actual questions and verified facts. Keep internal source documents separate from the public site.

Default to conversational British English, natural contractions and concrete wording. Avoid vague marketing lines, AI filler, repeated generic headings and fake claims. Use the real business and its people to guide design. Never invent testimonials, credentials, legal status, prices, availability or history.

Track fact status, evidence, source date, responsible person and approval. Distinguish draft copy from verified business facts. Support clean and annotated private preview modes without losing flags. Block publication of unverified rendered claims, not irrelevant unused facts. Maintain a separate client copy review export.

## 25. Quality control

Provide practical workflows for Impeccable, accessibility, responsive checks, SEO, AEO, performance, link checking, forms, interaction tests, browser compatibility, visual regression and security. Verify what the installed tools actually do. Run read only checks by default. No permission bypass modes or automated fixes that aren't approved.

Use actual rendered screenshots at agreed viewports. Inspect contrast, keyboard focus, semantic HTML, touch gestures, overflow, reduced motion, loading and error states. Record exact command, version, commit, viewport, result and artefact path. Differentiate automated findings, manual visual review, emulated touch and real device tests. Don't invent audit scores.

Apply our creative standards: distinctive business specific composition, genuine materials, excellent typography, real photography and useful signature interaction. A detector pass isn't a substitute for human visual review. Where applicable, target zero generic design findings, maximum seven documented findings per tested page and viewport, zero unresolved serious findings. Never disable checks to pass; document and approve intentional exceptions. Keep project specific stricter requirements.

## 26. SEO and agent discovery

Support the existing project SEO, attention and agent discovery sources. Check titles, descriptions, headings, canonicals, robots, sitemaps, schema, internal links, image text, initial HTML and existing URL preservation. Maintain migration/redirect maps. Capture baseline and Search Console exports where authorised. Group relevant queries by intent and compare query to page associations. Improve existing useful content before proposing unnecessary pages. Never fabricate rankings, volumes or enquiries.

Support experimental llms.txt generation using only approved public facts and actual canonical URLs. Investigate optional Cloudflare Search for Agents and Markdown for Agents only as later enhancements. Don't advertise endpoints that aren't operational. Check exact costs and current official documentation before activation. No external indexing, DNS changes or paid service without approval.

Private previews need real access protection and noindex. Never include confidential material, draft facts, credentials, enquiry data or personal records in discovery files, search indexes or analytics. No guarantees of search rankings or AI recommendations. Preserve consent and privacy requirements.

## 27. Change history and Git

Distinguish temporary preview experiment, saved local source change, commit, push, merge, protected preview deployment and production release. Each has its own status and appropriate approval.

Support undo/redo, named snapshots, before/after screenshots, code diffs, component versions and rollback of Studio owned changes. Record base commit and file hashes. Before applying a proposal, recheck affected files for concurrent changes. Refuse stale/conflicting proposals or offer a reviewed merge. Never run blanket git reset, clean or force push. Keep unrelated edits intact.

Local change history must survive restart. Record actions and outcomes without secrets. Use explicit authorisation for push, merge and deployment. Make code changes independently readable and maintainable without Studio.

## 28. Client review and scope

Later provide protected previews with element or page anchored feedback, revision references, decisions, approval status and change requests. Export client review material separately from private notes, price book or margins. Never send to third parties without permission.

Follow the business process: discovery, scope and exclusions, dependencies, quote, statement of requirements, contract and written acceptance, deposit, build handoff, build/test, client review, acceptance, handover and care plan. Track revision, superseded version and change log. Feedback doesn't authorise scope expansion or publication. Keep client factual and compliance confirmations separate from design approval.

## 29. Deployment management

Later integrate authorised GitHub/Vercel status reads. Show exact commit, branch, preview URL, protection and approval state. Never disable deployment protection or create a public preview of unfinished client work. Keep production and preview settings separate. No production environment credentials in experimental worktrees.

Provide a release checklist covering approved scope, copy, facts, licensing, compliance checks, accessibility, SEO, functional tests, migration/rollback and owner authorisation. Production release, DNS, email or live services require separate explicit approval. No deployment functionality in the initial proof of concept.

## 30. Extensibility and portability

Design narrow adapter boundaries for framework integration, component providers, font providers, motion editors, prompt packs, agents, audit tools, asset importers and reports. Each adapter declares capability, version, permissions, dependencies, network access and cost model. Default deny for capabilities and no inherited unrestricted client access.

Start with ordinary source files and documented schemas, not a proprietary website format. Export prompts, components, metadata, test evidence and design tokens. Keep a possible future connection to Mission Control (agent tasks) and Build AI Here (approved original reusable skills/components) in mind, but neither is a dependency for the initial release. Don't build marketplace, billing, team collaboration or public SaaS functionality now.

## 31. Security and technical architecture

Evaluate a local browser application versus Tauri or another desktop shell. Candidate stack: React/TypeScript UI, Vite, local Node service, SQLite metadata, ordinary file storage, Monaco, Playwright, Git, CSS tokens and framework aware AST edits. Pick based on evidence, not fashion. Prioritise Windows and a simple reproducible installation. Use a pinned lockfile, migration strategy, backup/export and documented start/stop procedure.

Treat the local service as privileged: loopback binding, explicit origin checks, unpredictable session authentication, CSRF protection where relevant, no broad CORS, no public exposure. Restrict approved project roots by canonical path, including symlink checks. Validate all file, URL and command inputs. Use allowlisted typed operations; no shell string concatenation. Protect against SSRF, path traversal, archive bombs, dependency scripts and malicious imported prompts. Run untrusted code in a separate restricted environment with no host secrets, client file access or unnecessary network access. If isolation isn't proven, don't execute untrusted imports. An iframe alone is insufficient for server side code isolation. Validate preview messaging origin, session and schema. Don't expose privileged APIs to preview pages. Use appropriate OS credential storage or authorised existing authentication. Log only necessary redacted metadata.

Document threat model, trust boundaries, failure behaviour, emergency stop and recovery. Do not create public tunnels or remote access by default. No permission bypass. Unknown security capability must be identified as a blocker.

## 32. Framework compatibility and proof projects

Prioritise Astro with React islands, Next.js, then React/Vite. Investigate static HTML/CSS after proving the first adapter. Build a capability matrix covering element selection, source mapping, text edits, CSS tokens, props, responsive styles, component insertion, animation and unsupported cases. Do not claim universal editing.

Use a synthetic Astro/React fixture first. Then propose an explicitly authorised isolated copy of Grow Childcare for typography, colour, button and botanical tests. Later Wedding Crèche for envelope/RSVP, CASS for lanyard touch behaviour and directory, Jack O'Beers for physical product controls. No actual client repository changes during feasibility. Preserve deployment protection and confidentiality. No live enquiries or production credentials in fixtures.

## 33. Development phases

Phase 0: Research and feasibility. Evaluate reuse, prove source mapping and safe source persistence on a synthetic Astro fixture. Present plan first; execute proof only after approval.

Phase 1: Local editor. Project import, approved dev server, real preview, select supported element, text and design token changes, device sizes, temporary edits, undo, source diff, conflict detection and reload persistence.

Phase 2: Component and prompt library. Manual import, provenance, search, variables, revisions, synthetic isolated component preview, exposed props and saved variants. No untrusted execution until isolation is proven.

Phase 3: Controlled component insertion. Approved registry adapters, manifests, licences, insertion points, diff and rollback.

Phase 4: AI workflow. Manual context handoff first, proposed changes and visual comparisons; authorised automated integrations only after verification.

Phase 5: Animation and brand studio. Supported motion parameters, type comparison, palette and token editing, reusable systems.

Phase 6: Quality checks and evidence. Impeccable, accessibility, responsive, SEO, performance, visual regression and functional testing.

Phase 7: Client review and protected deployment workflows, separate approvals.

Phase 8: Additional adapters, optional integrations and extension architecture.

Each phase needs working demonstration, tests, documented limitations and my acceptance before expanding. Don't build the full interface with dummy functionality just to claim feature coverage. Prioritise one complete vertical workflow.

## 34. Acceptance tests and first task

### Initial proof acceptance

- Create or import an authorised synthetic Astro website containing a heading, button, CSS tokens and a React component with a typed editable prop.
- Start approved development server and render the real site.
- Select the heading, identify the actual source and change its text.
- Change heading font/size and button colour/padding through supported properties.
- Switch desktop/mobile and see actual rendered changes.
- Show temporary edits without modifying files; undo and redo.
- Show exact proposed diff; save an approved source change and confirm it survives dev server restart and browser reload.
- Run build/tests and prove existing functionality remains intact.
- Simulate a concurrent file change; refuse stale write without losing unrelated edits.
- Restore only the Studio owned change.
- Clearly reject an unsupported dynamic element and produce a useful structured manual handoff.
- Demonstrate no production, Git push, paid service or live network integration occurred.
- For the subsequent library milestone: save/retrieve a versioned prompt, populate variables, import a known safe original component, render in isolation, modify a prop, save a variant and insert at an approved location with tests and rollback.
- Test security boundaries: unapproved project path, symlink escape, malformed messages, malicious imported prompt, blocked paid activation, unavailable sandbox. Report actual results; don't claim unrun tests passed.

### Documentation

Maintain README, PRODUCT, ARCHITECTURE, SECURITY, ROADMAP, COMPONENTS, PROMPTS, TESTING, DECISIONS, CHANGELOG and CLAUDE Markdown files as appropriate. Keep them concise and avoid duplicating the same facts. Record version, decision, evidence, alternatives, tradeoffs, exclusions and approval. Include a reproducible Windows setup and troubleshooting guide once implementation begins.

### First task: stop after the research and architecture report

Inspect available tooling and current official documentation. Determine whether Onlook or another editor is a viable foundation, or whether a focused local editor with an Astro adapter is more reliable. Provide:

- Dated capability and licence/cost assessment with sources.
- Build/reuse recommendation per subsystem.
- Framework compatibility matrix and unresolved source mapping limitations.
- Proposed architecture, interface and data model.
- Explicit trust boundaries, permissions, sandbox plan and cost gates.
- Component and prompt library structure and import workflow.
- Proposed synthetic Astro proof, exact acceptance tests and failure criteria.
- Phased backlog with dependencies, risks and smallest useful release.
- Decisions requiring my approval and any missing local environment details.

Recommend a concrete path. Do not create or change client repositories, install new dependencies, run unfamiliar code or begin implementing the full platform before I review the plan. No spending. No production changes. If the first proof fails, report the failure and propose a narrower supported approach rather than promising arbitrary visual editing.

The first meaningful success is simple: I can open an actual Astro website, select a button, change its appearance, approve a safe source diff and see the same change after reload, without asking an AI to rewrite it.
