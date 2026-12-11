# Using Studio as an AI agent

Studio can let AI agents open sites, edit them and approve their own changes, but only on copies in the owner's `StudioWork` folder (decision D-033).

## For the owner: turn it on

1. Start Studio with agent access: `npm start -- --agents`, or make a launcher that does it with `npm run desktop-shortcut -- --agents`.
2. Studio prints where the agent key is: `agent-access.json` in its data folder (`.studio-data` in the Studio folder by default).
3. Every change an agent makes is in `security.jsonl` in the same folder (`agent-request` before, `agent-action` after).
4. Click **Agents** in Studio to list the GitHub accounts or repositories whose code agents may run without asking. A copy an agent makes from anywhere else waits there until you click **Allow its code to run**. You can also share one of your own copies with agents, or stop agents using a copy.

Agents can't touch your other projects. Close Studio to end agent access: the key file is removed and the key stops working.

## For an agent: step by step

1. Read `agent-access.json` in Studio's data folder. Open its `url` in a browser. Don't print or share the key.
2. Check the page shows "Agent session: works only on copies in ...".
3. Click **Add project**, then **A link (GitHub or website)**. Paste the link and click **Check link**.
   - A GitHub repository: click **Copy and set up**.
   - A live website: link its repository if it has one, or rebuild it (only when the owner owns the site or has permission).
4. When the copy is ready, review the safety check, then click **Approve this folder and command**.
5. Click **Start dev server**. Switch to **Edit**, pick an element in the preview or in the Elements list, and change it in the inspector.
6. Click **Review diff**, read it, then **Approve and write**. Studio saves the file and checks the change in the browser after reload. Report what the check says.
7. Click **Stop dev server** when finished.

Several agents can work at once, each on its own copy: each copy's preview runs on its own port.

## Library requests (D-034)

The owner can ask for "one like this" in the Library. To answer:

1. `GET /api/library/requests` lists open requests. `GET /api/library/requests/<id>` gives the request and its `instructions`.
2. If the request lists `screenshots`, `GET /api/library/requests/<id>/screenshots/<n>` gives each one as `{ "screenshot": { "dataUrl": "data:image/webp;base64,...", ... } }`, numbered from 1 (D-040). Use them for the look only.
3. Make an original. Don't copy code, text, logos, photos or other assets from the site or screenshots the owner pointed at.
4. `POST /api/library/requests/<id>/fulfil` with `{ "name": "...", "content": { "code": "..." } }` for a component, animation or shader, `{ "value": "#1a2b3c" }` for a colour, or `{ "styles": { "font-family": "..." } }` for a font or heading style. Send the CSRF header as for any POST.
5. Tell the owner it is in their library. They decide whether to add it to a page.

## Limits

- Agents can only work on copies they made by importing into the `workFolder` named in `agent-access.json`, or copies the owner shared. A folder put there by hand doesn't count, and nor do the owner's own imports.
- A copy from a source that is not on the owner's list gets no packages until the owner allows it, so checking it says Astro is not installed. Tell the owner which copy is waiting. Once they allow it, click **Check again**, then approve. A site rebuilt from its live pages can run unless Studio found page code in it; then it waits too.
- Agents can't add components or packages: that is new code, so only the owner adds it.
- Agents can only copy public GitHub repositories: agent imports never use the owner's GitHub sign-in.
- Some parts of Studio are owner-only: the security log, prompts, adapters, handoff, the sandbox and the Agents settings.
- Starting a copy's dev server runs that site's own code on the owner's computer. Only open repositories you would run yourself.
- Nothing is pushed or deployed. Copies have no push link.
- The owner decides what happens to a copy afterwards.
