# SilkStack Image Browser

> _A beautiful image browser for organizing and viewing ComfyUI generated images & videos._

**SilkStack Image Browser** is a **local image browser and manager** focused on viewing AI-generated images & videos.
It scans your folders, parses metadata from popular tools (ComfyUI, Automatic1111) and lets you search, filter and organize your images by prompt, model, and more - running entirely on your local machine.

![SilkStack Image Browser main UI](docs/screenshot-hero-grid.webp)

---

## Key features

- **Fast local browser** for AI images - no accounts, no cloud, and your library never leaves your machine.
- **Rich metadata parsing** for ComfyUI, Automatic1111 and other tools, including WebP.
- **Adaptive image grid** that sizes every tile to its own aspect ratio to reduce empty space, with smooth scrolling.
- **Auto-watch** - output folders are monitored in real time, so new generations appear as they are written.
- **Powerful search & filters** by prompt text, model, base model, steps, CFG, megapixels, sampler, seed, etc.
- **Base model column** - see which architecture each image came from (`SD 1.5`, `SDXL 1.0`, `Pony`, `Flux.1 D`, `Krea 2`, `Qwen 2.1`, `ZImageTurbo`, …), and sort, filter, search and browse those architectures as cards of their own in the **Models** tab. Answers are looked up once per checkpoint and cached locally; anything the lookup cannot identify can be assigned by hand in **Settings → Base Models**, and the whole library updates at once.
- **Similarity stacks (premium)** - Keep your library organized by collapsing near-identical generations into grouped stack cards. Open a stack and further group them by Prompt, Model or Loras, and **Highlight** marks the exact words that differ between the prompts in a stack.
- **Auto-tags (premium) and manual tags** for faster organization and discovery (see [Auto-Tagging Documentation](docs/AUTO-TAGGING.md)).
- **Full image viewer** with zoom and a minimap for navigating large images, `Ctrl+F` to search inside the prompt, and a compact window mode that shows nothing but the image.
- **Collapsible, image-first UI** - panels fold away for an uninterrupted view, the window layout is more compact, and sidebar folders can carry emoji icons.
- **Automatic system theme** - SilkStack follows the OS light/dark setting, with no manual theme switching.
- **Removable drives** - add folders from USB drives, SD cards or mounted encrypted drives; they remain invisible when unmounted and are restored automatically when the drive is reconnected.
- **Drag & Drop to ComfyUI** - drag an image onto ComfyUI to load its prompt and workflow.
- **Albums (premium)** - manual photo collections for favourites, categories or LoRA training sets, viewable as one grid.
- **Lenses (premium)** - automatic concept collections: each Lens watches for a concept across the semantic index, and photos join as they are indexed.
- **Image Compare (premium)** - overlay two same-shaped renders in their own window and wipe between them with a hover slider.
- **AI features (premium)** - [semantic search](#semantic-search---search-by-meaning), [AI auto-tagging](#ai-auto-tagging) and [similarity stacks](#similarity-stacks--prompt-variation-highlighting), all running **fully locally** on your own GPU.
- **…and plenty of usable features** - just try it out 😉.

---


## The viewing experience

![Image viewer with in-prompt search and minimap](docs/Image-View-Ctrl-F-Minimap.jpg)

- **Zoom & minimap** - zoom into the details and a minimap appears in the corner showing which part of the image you are looking at; drag it to move around. The footer keeps your zoom percentage with a one-click reset.
- **`Ctrl+F` in the viewer** - search inside the prompt of the image on screen, however long it is. Matches are highlighted with a match counter; `Enter` and `Shift+Enter` step through them, `Esc` closes the search.
- **Compact window mode** - collapse the viewer into a slim window that shows nothing but the image, so it can sit beside your generation tool while you work.

![Compact window mode viewer](docs/Compact-window-mode-viewer.jpg)

---

## Premium AI features

Every **AI Premium feature** runs locally on your machine via WebGPU (built-in) - no cloud service, no account, no API keys, not even local/external dependencies like Ollama. Your images, prompts and tags do not leave the application.

The AI features are the premium part of SilkStack. They are unlocked with a license key in **Settings → License** - either a **7-day free trial** that turns into a monthly subscription (cancel anytime, ends by itself if you cancel) or a **one-time lifetime license**. Both are sold on Gumroad and email you a key to paste in.

![Semantic search and AI features in SilkStack](docs/Semantic-Search-and-AI%20Features.jpg)

### Semantic search - search by meaning

Keyword search matches words. Semantic search matches *meaning*, so you can describe what you remember about an image and still find it:

- Describe it loosely ("girl with a puppy in a palace") and SilkStack finds images whose prompts mean the same thing, even when they use completely different words.
- Works across languages - a query in Japanese or Chinese can match English prompts.
- Switch it on with the **✨ button in the search bar** — the library starts indexing in the background straight away (progress and cancel in the footer), and later runs only embed new or changed images.
- Semantic results are **merged with your keyword results**: semantic hits come first, keyword-only matches are appended and duplicates removed. Semantic hits are marked with a ✨ badge in the grid and table views.
- While semantic hits are on screen, the sort box offers **Relevance**; clear the search and your normal sort comes back.
- Pick your local embedding model in Settings → AI Intelligence: **Qwen3-Embedding 0.6B / 4B / 8B**, or the lighter **Arctic Embed M / S** if you are short on VRAM.
- Every image is embedded once and cached in a local database, so re-running is instant and indexing resumes where it left off after a restart.

### AI auto-tagging

- A small local LLM reads the prompt embedded in each image and writes up to **15 tags** - subjects, styles, lighting, concepts ("red fox", "snowy forest", "neon lights"). 
- Auto-tags are searchable, and they sit alongside your manual tags. Any tag the model got wrong can simply be deleted.
- The model also writes hidden **synonyms and subject categories** for each image. Keyword search understands them too, even with semantic search off — a result that only matched through this vocabulary is marked with a **tag badge** (hover: *AI tag*) so it never appears unexplained.
- **Generate Tags** only visits images it has not seen yet, and saves each image the moment it finishes - so a cancelled or interrupted run resumes instead of starting over. **Clear Auto-Tags** resets everything for a fresh re-run.

### Similarity stacks & prompt variation highlighting

Near-identical generations are grouped into **stacks**, so a folder full of 40 variations of the same idea becomes a few tidy cards.

**Vector similarity** is what makes the grouping smart. Instead of comparing prompt wording alone, SilkStack embeds each prompt with the same local model that powers semantic search and groups images whose prompts *mean* the same thing - so reworded, translated and synonym-only variations land in the same stack. It only ever adds groupings on top of plain text matching, so stacks still work with AI features off.

![Prompt variation highlighting in a similarity stack](docs/Highlights-in-Similarity-Stack-view.jpg)

- The **Stack (N)** badge on a card tells you how many similar images are hiding behind it; click the blue button to open them all in the similarity stack view.
- Group the results **by Prompt, Model or Loras**, or turn grouping off entirely.
- **Highlight** (with Prompt grouping selected) marks the exact words that differ between the prompts in the stack - ideal for spotting what actually changed between two generations (a colour, an age, an added word).

### Managing AI models (and your VRAM)

![Managing cached AI models in Settings](docs/Manage-AI-Models-Settings.jpg)

- Models are downloaded once from Hugging Face and cached on disk (around 2 GB for the default embedding model, up to ~4 GB for the 8B one). After that, everything runs offline.
- The **footer pill** shows which models are currently loaded in GPU memory and how much VRAM they need, with an **Eject** button. Eject when you are done with AI features to hand the memory back to your GPU - the next AI action loads the models again automatically.
- **Settings → AI Intelligence** lists every cached model with its size, and lets you delete individual models to reclaim disk space. Deleted models are re-downloaded the next time they are needed.
- On a laptop with two GPUs, set the GPU in **Settings → AI Intelligence** to *High performance* so the models run on the discrete GPU instead of the integrated one.

### Albums - manual photo collections

The **Albums** tab is for the collections search cannot make for you: the handful of favourites you keep coming back to, a themed category, or a clean, hand-picked batch of photos for LoRA training.

- **Create an album, then add photos** from its own picker, or select images anywhere in the library and use **Add to Album** in the selection toolbar.
- **View the album as one grid.** Photos use the same justified grid as the Library, with the same selection model: click to open, checkbox or Ctrl/Cmd+click to select, Shift+click for a range, and drag-select. The footer's selection toolbar (count, Deselect, favourite, add to another album, delete, merge) works here too; **Remove from album** sits directly before **Add photos** in the album header. The top bar's search narrows albums by name on the overview and photos by their metadata inside an album, and its sort control (A-Z, Z-A, newest/oldest, random) orders both lists.
- **The library filters stay out of Albums.** Folder, model, base-model, LoRA, scheduler, megapixel, tag/favourite and advanced filters are shown dimmed and non-interactive while Albums is open, because an album is a curated set rather than a filtered library view; hovering any disabled section explains how to return to filtering. They keep their state for when you return to the Library.
- **In the viewer, the Tags section becomes Tags & Albums** (with Albums unlocked) - see every album the photo belongs to, add it from the **Add to album** menu, or remove it with one click, without leaving the viewer.
- **Remove photos one at a time or in bulk**. Rename, re-describe and delete albums whenever you like.
- **Photos are referenced, never copied or moved.** Removing a photo from an album, or deleting the album, leaves every file exactly where it was on disk.
- **Disconnected folders are respected.** Photos on a drive that is not currently connected are not offered when adding and are hidden from the album until the drive is back — the membership itself is never dropped.
- **Stacking works inside albums.** With stacking enabled (the footer's stack toggle in the Library, Albums or Lenses), an album's photos group into the same stack cards as the Library. Clicking a stack opens the familiar drill-down, narrowed to the album's photos.
- **Open an album in its own window.** The **Open in new window** button in the album header pops the album out into a separate desktop window — or **Ctrl+click** (⌘+click) its overview card to open it there directly. The window has the Library's justified grid, stacking, selection and the full right-click menu; copy, show in folder, open in native viewer, drag out, favorite, delete, and open in the viewer all work there. Favorites and deletions sync back to the main library, and membership changes refresh the window live.
- Albums are stored **locally**, survive restarts, and follow in-app moves and renames. No model is loaded for this feature - it runs entirely on your machine.

### Lenses - automatic concept collections

The **Lenses** tab is for collections that follow a concept rather than a hand-picked list. A Lens is defined by a name and a free-text concept such as `neon-lit cyberpunk city`, `golden hour portrait` or `snowy mountain landscape`; the app matches it against the same local semantic index that powers search.

- **Matching runs on text, not pixels.** A Lens reads each photo's prompt, tags and AI auto-tags, so a descriptive prompt or auto-tagging gives the richest results.
- **Three strengths**: **Precise** keeps only strong matches, **Balanced** uses the model's calibrated threshold, and **Broad** takes more photos.
- **Automatic membership.** Existing photos are matched when the Lens is created; new photos join as they finish semantic indexing, and a re-indexed photo is checked again, so a changed prompt can add or remove it. Photos cannot be added by hand.
- **Remove a photo — and keep it out.** Select photos in a Lens and click **Remove from Lens** (or use the hover × on a grid tile). The photo is excluded from that Lens: re-indexing, **Recompute** and concept/strength edits never add it back. Exclusions follow in-app moves and renames and are cleaned up if the file or Lens is deleted.
- **Removed photos can be restored.** The **N removed** button in the Lens header lists them with **Restore** / **Restore all**; a restored photo rejoins if it matches the concept.
- **Created while AI is off?** The Lens is still saved and shows **Waiting for AI features**; matching runs automatically once AI features are switched on.
- **Relevance sort.** Open a Lens and choose **Relevance** in the top bar to order its photos by match score; the usual name/date/random orders are there too.
- **Stacking works inside Lenses.** With stacking enabled, matching photos group into the same stack cards as the Library. Clicking a stack opens the familiar drill-down, narrowed to the Lens's photos.
- **Open a Lens in its own window.** The **Open in new window** button in the Lens header pops it out into a separate desktop window — or **Ctrl+click** (⌘+click) its overview card to open it there directly. The window has the Library grid, stacking, selection and the full right-click menu — copy, show in folder, native viewer, drag out, favorite, remove from the Lens, delete, and the image viewer all work there. Favorites, deletions and removals sync back to the main library; matching updates refresh the window live.
- **Edit the concept or strength** to re-match, or use **Recompute** to refresh on demand. **Delete** removes only the Lens and its list — image files stay on disk.
- **Separate from Albums.** Lenses use their own local database, their own tab, and never change album membership.
- Everything stays **local and private**; concept text is stored on your machine and is never sent anywhere.

### Image Compare - wipe between two renders

Select exactly two images that share an aspect ratio and a **Compare** button appears in the selection toolbar. It opens a separate window with both pictures overlaid, and a split line you move by sliding the pointer across the image - the right-hand image wipes over the left, so a pose tweak, a LoRA's effect or an upscale against its source is visible in place.

- The action is offered only for **two stills of the same shape** (within a 1% ratio tolerance), so the overlay always lines up.
- **Zoom into both at once.** Scroll the wheel (or use the footer's **− / +** controls) and both pictures scale together; the window grows with the zoom so the picture stays whole and in sync with each other.
- **Side-by-side or overlay.** The footer's layout toggle switches between the overlay wipe and two side-by-side panes. Both panes share the same zoom and pan, so equal regions stay matched side by side.
- **The window opens compacted to the picture** — the picture's own size at 1×, or the display's fit for a larger file — rather than as a large empty frame.

### License, privacy & offline use

- The AI section is gated behind a premium license. Once activated, the license state is cryptographically stamped and verified locally.
- Activating a key contacts Gumroad once to verify it. After that, a **lifetime** license is trusted offline indefinitely; a **subscription** is re-verified at most once a day when the app starts and keeps working offline for up to 14 days between successful checks.
- Your images, prompts, tags and search queries never leave your machine - all AI processing happens locally.
- **Anonymous usage ping** - once a day the packaged app sends a random install ID, the app version, the OS and whether a license is active. Nothing from your library is included; the country comes from the connection and the IP is discarded.
- **Base model lookup** (on by default, switched in **Settings → Base Models**) - to show which architecture each image came from, the app asks [civitai.com](https://civitai.com) about the checkpoint that generated it (a file hash if the metadata has one, otherwise the model name) and falls back to [huggingface.co](https://huggingface.co) for checkpoints Civitai does not know. Only the checkpoint is sent - never your prompts, images, folder paths or any identifier of yours. Every answer is cached in an offline table, so each checkpoint is looked up **once, ever**: a library of 18,000 images across 60 checkpoints costs about 60 requests in total, and no requests at all on later runs. Switching the lookup off stops all of it and keeps the table you already have. Checkpoints the lookup cannot find - usually ones whose model file you have since deleted - can be assigned by hand on that same screen, which lists every checkpoint in your library. A hand-written answer applies to every image using that checkpoint, is never overwritten by a later lookup, and is kept when you clear the cached table.
- Network access is limited to the ping above, license activation and subscription re-validation, model downloads on first use, the base model lookups described above and update checks.

---

## Development

This repo contains the full source code for the core app.

- **Tech stack:** Electron, React, TypeScript, Vite
- **License:** MPL 2.0

> **Note:** the `ai-intelligence` module (semantic search, auto-tagging, vector similarity) is *not* part of this repository. When it is absent at build time the entire AI surface is compiled out and the app builds and runs as a plain local image browser - which is exactly what the open-source build does.


If you're interested in contributing (bugfixes, parser support, UX tweaks, etc.), feel free to open an issue or PR.

---

## Credits

SilkStack Image Browser is built by **Saravana (skkut)** using AI and Vibe Coding, feedback from the community is welcome.

Special thanks to the upstream project [Image MetaHub](https://github.com/LuqP2/Image-MetaHub) for the base code, forked from **"Image MetaHub v0.13.0"**.
