# SilkStack Image Browser v2.7.0

SilkStack 2.7.0 is the release where your collections start filling themselves. Lenses are a new premium tab that watch for a concept you describe in plain words, and every photo that fits joins automatically. Albums and Lenses can now open in their own windows, group photos into stacks like the Library does, and turn an album into a training set for a LoRA with generated descriptions. Deleting is no longer forever either: Undo brings files back from the Recycle Bin. You can pick a Light, Dark or System appearance, and five new efficient AI models — several of which can actually look at your pictures for you.

Everything the app does with AI runs on your own computer. Your images, prompts and tags stay on your machine, and the app only makes the network calls listed in the README.

## Features

### Lenses — collections that build themselves

Albums are for the photos you pick by hand. Lenses are the opposite: you describe a concept and the app finds the photos for you. Create a Lens with a name and a plain description such as "neon-lit cyberpunk city", "golden hour portrait" or "snowy mountain landscape", and the Lens watches for that idea across your library.

Matching works from the text the app already knows about each photo — the prompt, its tags, and the AI auto-tags — not from the pixels. It uses the same on-device AI search behind "search by meaning", so a descriptive prompt gives the best results. Choose how strict a Lens should be: **Precise** keeps only strong matches, **Balanced** uses the model's normal cut-off, and **Broad** lets more photos in.

You never add photos to a Lens by hand. Existing photos are matched when you create it, new photos join as they finish indexing, and a photo whose prompt changes is checked again. An open Lens can be sorted by **Relevance** (the best matches first) as well as by name, date or random.

If a match is wrong, select the photo and choose **Remove from Lens**, or click the small × on its tile. Removed photos are excluded from that Lens for good: re-indexing, **Recompute** and edits to the concept will never add them back. The **N removed** button in the Lens header lists them and lets you **Restore** one or **Restore all** — a restored photo comes back if it still matches.

Lenses live in their own tab with their own local database, separate from Albums. If you create a Lens while AI features are switched off, it is saved and marked **Waiting for AI features**; matching starts on its own once AI is switched on. Everything stays on your computer. Lenses are a premium feature.

### Albums and Lenses in their own window

On desktop, an Album or a Lens can now be popped out into a separate window. Use the **Open in new window** button in its header, or **Ctrl+click** (Command+click on macOS) its card in the overview to open it there directly.

The new window is the full collection: the same grid as the Library, with stacking, selection, keyboard navigation and the right-click menu. Copy, show in folder, open in the normal image viewer, drag files out, favorite, remove from the collection and delete all work there. A popped-out Album window also carries the album's own controls — its name and description, **LoRA captions**, **Add photos** and **Edit album** (with **Delete album** inside it) — plus the footer toggles and the selection bar's **Add to Album** and **Compare** buttons. A popped-out Lens window mirrors the Lenses tab: its name, concept, match strength, **Removed photos** with **Restore**, **Recompute** and **Edit Lens** (with **Delete Lens** inside it).

Favorites, deletions and album changes sync back to the main library, and membership or matching changes refresh any open window as they happen. Each window remembers its own size and position.

### LoRA captions and dataset export in Albums

Training a LoRA for your own style or character needs two things: a folder of images, and a short text file describing each image beside it. Albums now helps you make both. Open an album and click **LoRA captions** in its header. You can type a caption for each photo yourself, or let a vision-capable Auto-Tag model look at the picture and write one for you.

Captions are stored per album and per image, kept separately from the photo's tags and annotations. That means the same photo can have one caption in one album and a different caption in another, and the captions follow renames and removals and disappear with the album.

The captions window has a **Trigger word (optional)** box at the top — the word that will activate your LoRA, added in front of every caption on export — and the export summary and a short explanation of the file layout in the footer. **Export LoRA dataset…** opens a folder chooser and copies each captioned photo into it next to a `.txt` file of the same name holding its caption. Duplicate file names get a suffix, and existing files are never overwritten. It is available in a popped-out Album window too, and in Albums only — not Lenses.

### Undo now restores deleted images

Deleting images no longer means losing them. **File → Undo** (or **Ctrl+Z** / **Command+Z**, also from the viewer, stack and collection windows) moves the files back out of the system Recycle Bin or Trash into their original folders and puts them back in the library, with their favorites, tags and stack membership intact.

Undo reverses the last action, whether that was a delete or a stack merge or unmerge, so it always undoes the most recent thing you did. Undoing a delete works without a licence. Because it restores from the Recycle Bin, it only works while the files are still in the trash — if the trash has been emptied, Undo tells you which files could not be restored. The delete confirmation now mentions that a delete can be undone while the files remain in the trash.

### Light, Dark or System appearance

**Settings → General → Display** now has a **Theme** control with **Light**, **Dark** and **System**. **System** is the default and keeps following your operating system's appearance as before. Choosing **Light** or **Dark** pins the whole app — the main window, popped-out viewer, stack, collection and compare windows, and the window title bars too — regardless of the system setting. Your choice is remembered across restarts.

### New vision models for Auto-Tag and captions

Five more models can now be chosen in **Settings → AI Intelligence → Choose Auto Tag and Caption Model**, the Auto-Tag and Vision testers, and Albums LoRA captions. Several of them are vision models: besides tagging from the prompt text, they can look at the image itself and describe what is in it — which is what the new LoRA captions use.

- **Gemma 4 E2B** — a vision build made for this app: text tagging plus image understanding, about 3.7 GB of VRAM and roughly 3 GB to download the first time.
- **Phi 3.5 Vision** — a vision model that tags text and understands images, about 4.5 GB of VRAM and roughly 2.8 GB to download. It is older and less accurate than Gemma 4 E2B.
- **Qwen3.5 0.8B VL** — the lightest vision option: about 1.8 GB of VRAM, roughly 0.6 GB to download.
- **Qwen3.5 2B VL** — about 2.8 GB of VRAM, roughly 1.7 GB to download.
- **Qwen3.5 4B VL** — about 4.3 GB of VRAM, roughly 3 GB to download.

The three Qwen3.5 models and Gemma 4 E2B look at a fixed-size version of the image (448×448 for Qwen3.5, 768×768 for Gemma), which keeps them fast and predictable. Model pickers now show what each model can do (for example **Vision**), and list the selected model's capabilities underneath. As always, the models run entirely on your own GPU and are downloaded once.

### Group the Models tab by base model

A new **Group by base model** checkbox in the Models footer — just before the file-name toggle — splits the model cards into labelled sections such as **SDXL 1.0** or **SD 1.5**, so an architecture and the checkpoints built on it read as one group. When a group has more than one checkpoint underneath, the base model's own card leads it; with only one, the heading already names the base model and the card steps aside. Checkpoints the app cannot identify, and images with no model, collect in a final **Unknown base model** section instead of disappearing. The choice is remembered across restarts.

### Newer base models in the manual picker

**Settings → Base Models** now offers **MOSS Image** (OpenMOSS), **Fibo 2.0** (Bria AI), **HappyWan**, **MiniMax H3 Image** and **Ideogram 4.6** alongside the existing Civitai values when you assign a base model to a checkpoint by hand. The audio-only **MiniMax Music 3** and **YuE2** entries are no longer offered, since they never describe an image model.

## Fixes

### Keyboard shortcuts stay out of the way while typing

Delete now erases text in every text field — the tag box, rename, search and settings — instead of being swallowed or acting on the selected image. The other shortcuts (Enter, Ctrl+A, `/`, Ctrl+Y, and the viewer's arrow, Delete and Escape keys) also step aside while a text field has focus. Sliders and checkboxes keep their keyboard shortcuts.

### The Lens and Album dialogs are readable in light mode

In the New/Edit Lens and Album dialogs, the selected **Match strength** option now uses a dark blue label instead of pale blue on a light background, and error messages switch to a readable dark red. Dark mode is unchanged.

### Starred photos come first in Albums and Lenses

With **Settings → General → Display starred images first** turned on (or the footer star toggle), starred photos now lead an open album or Lens in the Albums and Lenses tabs and in popped-out windows, ahead of the chosen A-Z, date or random order. Viewing a Lens sorted by **Relevance** keeps its pure best-match order, matching how semantic search works in the Library.

### Better auto-tags, without the echo

The auto-tag instructions used to name sample subjects in their category rules, and the model tended to copy those example words instead of describing what was really in the prompt. The instructions now describe the rules without examples, so prompts tagged from now on get concepts, synonyms and categories that fit their actual content. Images already tagged keep their tags, and cached results are kept too.

### Semantic search keeps working on the newer WebLLM runtime

Semantic indexing, search and Lenses now run on the updated WebLLM 0.2.89 runtime. The Qwen3 Embedding model libraries (4B, 8B and 0.6B) were rebuilt for it and produce the same results as before, so nothing about your index changes. Only a small library file is downloaded — the existing model downloads are reused.

### Compare works across folders

You can now select two images from different folders — for example one from the folder you were in and another from a folder you switched to — and the **Compare** button appears and opens the compare window with both pictures. The selection toolbar now looks at your whole library selection rather than only what is on screen, so **Favorite** and the stack-merge check also see images that are scrolled out of view.

### The stack's back button names where you came from

Opening a stack from Albums, Lenses, the Stacks tab or a search now labels the back button **Album**, **Lens**, **Stacks** or **Search** instead of always saying **Library**. The label follows the current search, and the popped-out stack window is unchanged because it has no back button.

### Starring and deleting in the viewer now show a message

Pressing **S** in the viewer with the metadata panel collapsed no longer changes a favorite silently. The viewer now shows the same notification card as the main window in its top-right corner: green for **Added to favorites** and red for **Removed from favorites**. Deleting shows a red notice naming the file that was removed, since the viewer has already moved on to the next image. Each notice slides in, can be dismissed with its ×, and fades after three seconds. This works in popped-out viewer windows too, and screen readers announce it.

### The stacking toggle leaves the footer while a stack is open

When you open a stack in the Library drill-down, the footer no longer shows the stack/unstack button. Opening a stack already pauses stacking, so the button had nothing useful to do there. It comes back when you leave the stack.

### The compare window zooms toward the pointer

Scrolling the mouse wheel in the compare window now magnifies the spot under the cursor rather than the corner of the frame, in both the overlaid wipe and the side-by-side layout. Both pictures still share one zoom and position, so they stay exactly lined up. When the window is still growing to show the whole picture, the picture stays centered.

### Sort works inside an open stack

Changing **Sort** while a stack is open now reorders the images inside it, both in the Library drill-down and in the Stacks tab. Newest/Oldest, A-Z/Z-A, Random (with **Reshuffle**) and Relevance order the cards and their prompt panels; starred-first still applies, and the stack's cover and prompt title stay unchanged.

## Enhancements

### A tighter Lenses header

An open Lens now shows its concept beside the Lens name on the left and the **N removed** button with the action controls on the right, all in the same header row instead of on a separate line. The long explanation sentence underneath is gone, leaving more room for photos. The removal and restore behavior is still explained in the tooltips, the creation dialog and the notice shown when you remove a photo.

---

## License & Build Provenance

This release contains Mozilla Public License 2.0 code. The corresponding source ships in the attached `silkstack-mpl-covered-sources-v2.7.0.zip` and in the repository's `mpl-covered-sources/` directory. Built from the private ai-intelligence revision `517d1cc`. Covered-sources ZIP SHA-256: `CA825478E0D92382B4DA71C1B35FD8C1210B03628FF64B3B38C36B3DFBC67B09`.

## Feedback

Found a bug or have a feature request? [Open an issue on GitHub](https://github.com/skkut/SilkStack-Image-Browser/issues).
