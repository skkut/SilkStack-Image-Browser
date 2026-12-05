# SilkStack Image Browser

> _A beautiful image browser built specially for viewing and organizing ComfyUI generated images._

**SilkStack Image Browser** is a **local image browser and manager** focused on viewing AI-generated images.
It scans your folders, parses metadata from popular tools (ComfyUI, Automatic1111) and lets you search, filter and organize your images by prompt, model, and more - running entirely on your machine, with your images never leaving it.

![SilkStack Image Browser main UI](docs/screenshot-hero-grid.webp)

> This repo is a fork of the upstream **"Image MetaHub v0.13.0"**.

---

## Key features (overview)

- **Fast local browser** for AI images (no accounts, no cloud, your library never leaves your machine)
- **Rich metadata parsing** for ComfyUI and other tools, including WebP format.
- **Beautiful Image Grid** with adaptive layout and smooth scrolling.
- **Auto-Watch functionality** for real-time monitoring of output folders during generation.
- **Powerful search & filters** by prompt text, model, base model, steps, CFG, megapixels, sampler, seed, etc.
- **Smart Library** with clustering stacks and collections
- **Albums (premium)** - manual photo collections for favourites, categories or LoRA training sets, viewable as one grid
- **Image Compare (premium)** - overlay two same-shaped renders in their own window and wipe between them with a hover slider
- **Auto-tags and manual tags** for faster organization and discovery (see [Auto-Tagging Documentation](docs/AUTO-TAGGING.md))
- **Full image viewer** with zoom, a minimap, in-prompt search and a compact window mode
- **Drag & Drop to ComfyUI** - Drag and drop images to ComfyUI to automatically load the prompt and workflow.
- **AI features (premium)** - [semantic search](#semantic-search---search-by-meaning), [AI auto-tagging](#ai-auto-tagging) and [similarity stacks](#similarity-stacks--prompt-variation-highlighting), all running **fully locally** on your own GPU.

## What's new in SilkStack

I have added a lot of new features to this project, notably:

- **An adaptive Image Grid** that automatically adjusts images based on the aspect ratio of the images and reduces white spaces.
- **Collapsible UI** that focuses on providing the best user experience for viewing images.
- **New Window layout** that is more compact and easier to navigate.
- **Compact window mode** - The image viewer can collapse into a slim window that shows just the image, so you can keep working in another app while keeping an eye on your latest generations.
- **Minimap & in-prompt search** - Zoom into a large image and a minimap appears for quick navigation; press `Ctrl+F` to search inside the prompt of the image you are viewing.
- **Prompt variation highlighting** - In similarity stacks, SilkStack shows you exactly which words differ between the prompts behind each image.
- **Base model column** - See which architecture each image came from (`SD 1.5`, `SDXL 1.0`, `Pony`, `Flux.1 D`, `Krea 2`, `Qwen 2.1`, `ZImageTurbo`, …), sort and filter by it, search for it by name, and browse those architectures as cards of their own in the **Models** tab — click one to filter the library to it. The answer is looked up once per checkpoint and cached locally, so a library full of images from a handful of checkpoints costs a handful of requests, ever. Anything the lookup cannot identify — an outdated or deleted model file, say — you can map by hand in **Settings → Base Models**, and the whole library updates at once.
- **Easier Themes** - Removed the need to apply themes manually. The app will now automatically apply the system theme (Light/Dark).
- **Navigation improvements** - Added folders to the sidebar for easier navigation. You can also add emoji icons to folders 😉.
- **Support for Removable Drives** - You can add folders from removable drives (USB drives, SD cards, mount encrypted drives etc.) to the sidebar and the app will automatically restore the folders when the drive is reconnected.
- **& A lot of usability improvements** - Just try it out 😉.

---

## Premium AI features

Everything under **AI Intelligence** runs on your own machine via WebGPU - no cloud service, no account, no API keys, and external dependencies. Your images, prompts and tags are also never uploaded anywhere.

The AI features are the premium part of SilkStack. They are unlocked with a license key in **Settings → License** - either a **7-day free trial** that turns into a monthly subscription (cancel anytime, ends by itself if you cancel) or a **one-time lifetime license**. Both are sold on Gumroad and email you a key to paste in.

![Semantic search and AI features in SilkStack](docs/Semantic-Search-and-AI%20Features.jpg)

### Albums - manual photo collections

The **Albums** tab is for the collections search cannot make for you: the handful of favourites you keep coming back to, a themed category, or a clean, hand-picked batch of photos for LoRA training.

- **Create an album, then add photos** from its own picker, or select images anywhere in the library and use **Add to Album** in the selection toolbar.
- **View the album as one grid.** Photos use the same justified grid as the Library, with the same selection model: click to open, checkbox or Ctrl/Cmd+click to select, Shift+click for a range, and drag-select. The footer's selection toolbar (count, Deselect, favourite, add to another album, delete, merge) works here too; **Remove from album** sits directly before **Add photos** in the album header. The top bar's search narrows albums by name on the overview and photos by their metadata inside an album, and its sort control (A-Z, Z-A, newest/oldest, random) orders both lists.
- **The library filters stay out of Albums.** Folder, model, base-model, LoRA, scheduler, megapixel, tag/favourite and advanced filters are shown dimmed and non-interactive while Albums is open, because an album is a curated set rather than a filtered library view; hovering any disabled section explains how to return to filtering. They keep their state for when you return to the Library.
- **In the viewer, the Tags section becomes Tags & Albums** (with Albums unlocked) - see every album the photo belongs to, add it from the **Add to album** menu, or remove it with one click, without leaving the viewer.
- **Remove photos one at a time or in bulk**. Rename, re-describe and delete albums whenever you like.
- **Photos are referenced, never copied or moved.** Removing a photo from an album, or deleting the album, leaves every file exactly where it was on disk.
- **Disconnected folders are respected.** Photos on a drive that is not currently connected are not offered when adding and are hidden from the album until the drive is back — the membership itself is never dropped.
- Albums are stored **locally**, survive restarts, and follow in-app moves and renames. No model is loaded for this feature - it runs entirely on your machine.

### Image Compare - wipe between two renders

Select exactly two images that share an aspect ratio and a **Compare** button appears in the selection toolbar. It opens a separate window with both pictures overlaid, and a split line you move by sliding the pointer across the image - the right-hand image wipes over the left, so a pose tweak, a LoRA's effect or an upscale against its source is visible in place.

- The action is offered only for **two stills of the same shape** (within a 1% ratio tolerance), so the overlay always lines up.
- **Zoom into both at once.** Scroll the wheel (or use the footer's **− / +** controls) and both pictures scale together; the window grows with the zoom so the picture stays whole — exactly like the viewer's compact mode — until the display's work area runs out, after which drag to pan the zoomed region. Double-click toggles Fit/2×, and **0** returns to Fit. Both images are mapped onto one shared box, so a 512px and a 2048px version of the same shot stay exactly aligned under the split.
- **Side-by-side or overlay.** The footer's layout toggle switches between the overlay wipe and two side-by-side panes. Both panes share the same zoom and pan, so equal regions stay matched side by side; the layout is saved and the next comparison opens in it.
- **Maximise keeps the picture's shape.** Clicking the window's maximise button does not stretch the frame to the screen: it grows to the picture's largest fit at its own aspect ratio (up to the display's work area) and the picture is scaled up to fill it, exactly like the viewer's compact mode. Zooming inside that frame crops and pans rather than resizing the window.
- **Drag the split handle** to place the divider, or hover across the picture as before; **←/→** nudge it (Shift moves 10%), **Home/End** snap to an edge, and **Escape** closes the window.
- **The window opens compacted to the picture** — the picture's own size at 1×, or the display's fit for a larger file — rather than as a large empty frame; a stale maximised state from an earlier session is ignored. It opens centred the first time and returns to the last position after that, and if you enlarge the window by hand the picture stays centred in it. It reads only the two selected files through the same local media protocol as the viewer.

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

### License, privacy & offline use

- The AI section is gated behind a premium license. Once activated, the license state is cryptographically stamped and verified locally.
- Activating a key contacts Gumroad once to verify it. After that, a **lifetime** license is trusted offline indefinitely; a **subscription** is re-verified at most once a day when the app starts and keeps working offline for up to 14 days between successful checks.
- Your images, prompts, tags and search queries never leave your machine - all AI processing happens locally.
- **Anonymous usage ping** - once a day the packaged app sends a random install ID, the app version, the OS and whether a license is active. Nothing from your library is included; the country comes from the connection and the IP is discarded.
- **Base model lookup** (on by default, switched in **Settings → Base Models**) - to show which architecture each image came from, the app asks [civitai.com](https://civitai.com) about the checkpoint that generated it (a file hash if the metadata has one, otherwise the model name) and falls back to [huggingface.co](https://huggingface.co) for checkpoints Civitai does not know. Only the checkpoint is sent - never your prompts, images, folder paths or any identifier of yours. Every answer is cached in an offline table, so each checkpoint is looked up **once, ever**: a library of 18,000 images across 60 checkpoints costs about 60 requests in total, and no requests at all on later runs. Switching the lookup off stops all of it and keeps the table you already have. Checkpoints the lookup cannot find - usually ones whose model file you have since deleted - can be assigned by hand on that same screen, which lists every checkpoint in your library. A hand-written answer applies to every image using that checkpoint, is never overwritten by a later lookup, and is kept when you clear the cached table.
- Network access is limited to the ping above, license activation and subscription re-validation, model downloads on first use, the base model lookups described above and update checks.

---

## The viewing experience

![Image viewer with in-prompt search and minimap](docs/Image-View-Ctrl-F-Minimap.jpg)

- **Zoom & minimap** - zoom into the details and a minimap appears in the corner showing which part of the image you are looking at; drag it to move around. The footer keeps your zoom percentage with a one-click reset.
- **`Ctrl+F` in the viewer** - search inside the prompt of the image on screen, however long it is. Matches are highlighted with a match counter; `Enter` and `Shift+Enter` step through them, `Esc` closes the search.
- **Compact window mode** - collapse the viewer into a slim window that shows nothing but the image, so it can sit beside your generation tool while you work.

![Compact window mode viewer](docs/Compact-window-mode-viewer.jpg)


## Development

This repo contains the full source code for the core app.

- **Tech stack:** Electron, React, TypeScript, Vite
- **License:** MPL 2.0

> **Note:** the `ai-intelligence` module (semantic search, auto-tagging, vector similarity) is *not* part of this repository. When it is absent at build time the entire AI surface is compiled out and the app builds and runs as a plain local image browser - which is exactly what the open-source build does.

Basic dev commands:

```bash
# install dependencies
npm install

# run in dev mode
npm run dev:app

# build production bundle
npm run build

# build desktop app (no publish)
npm run electron-dist
```

If you're interested in contributing (bugfixes, parser support, UX tweaks, etc.), feel free to open an issue or PR.

---

## Credits

SilkStack Image Browser is built by **Saravana (skkut)** using AI and Vibe Coding, feedback from the community is welcome.

Special thanks to the upstream project [Image MetaHub](https://github.com/LuqP2/Image-MetaHub) for the base code.
