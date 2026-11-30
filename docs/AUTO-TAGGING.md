# Auto-Tagging in SilkStack Image Browser

SilkStack Image Browser features an intelligent, fully local **Auto-Tagging** system designed to help you quickly organize and discover your AI-generated images.

## Overview
The Auto-Tagging engine analyzes the prompts used to generate your images and automatically extracts relevant, descriptive tags (such as subjects, styles, lighting, and concepts). These tags are then added to your images alongside any manual tags and metadata tags you already have.

## How It Works

### Local AI Model (WebGPU)
By default, the auto-tagging system utilizes a small, efficient local Large Language Model (LLM) — typically a Llama-based model (like Llama 3.2 3B). 
- **Privacy First:** The model runs entirely offline directly on your machine via WebGPU. No image or text data is ever sent to the cloud.
- **Hardware Acceleration:** Since it runs on WebGPU, it offloads the work to your local graphics card, making tag generation fast.
- **Rule-Based Fallback:** If your hardware does not support WebGPU, or if the AI model fails to load, the system will automatically fall back to a rule-based extraction engine (unless fallback is disabled in Settings).

### Smart Processing & Status Tracking
To save time and compute resources, the auto-tagging process is highly optimized:
1. **New Images Only:** When you initiate an auto-tagging run, the system checks the database and only processes *new images* that haven't been processed before.
2. **"Processed" Flag:** Once an image passes through the engine, it receives a hidden `isAutoTagged` flag. This applies **even if the model yields 0 tags** for a specific prompt. Because of this, the engine won't needlessly retry parsing an empty or un-taggable prompt on every run.
3. **Per-Image Incremental Persistence:** Each image's tags and `isAutoTagged` flag are committed to the local database (IndexedDB) **the moment that image finishes** — the engine doesn't wait for the whole run. The UI updates live, and an interrupted run (cancel, crash, app close) resumes from the first un-tagged image on the next run instead of restarting from the beginning. Persisted data survives app restarts perfectly.

### Prompt-level reuse
AI output depends on the prompt, not on the file. Auto-tagging therefore processes each **distinct prompt once**: one representative image per prompt is sent to the model, and its concepts and hidden search vocabulary are written to every image that shares the prompt. Results are kept in the local `silkstack-prompt-cache` database and survive **Reprocess Images** and **Re-index**, so a library of seed variations from a few prompts costs a few model calls — and a re-run over known prompts loads no model at all. On the first start after updating, the cache fills itself automatically from the annotations already in the library — the speed-up applies without re-running the model and without any user action.

**Clear Auto-Tags** also drops the affected prompts from the cache, so the clear stays durable. **Settings → AI Intelligence → Processed prompts** shows what is stored and offers **Clear prompt cache**; everything stays on this device.

## Managing Auto-Tags

### Running Auto-Tagging
You can start generating tags by selecting the "Generate Tags" option. The progress will be shown as the model works through your untagged library. You can cancel the process at any time; progress on already completed images will be saved.

### Clearing Auto-Tags
If you want to start fresh or re-evaluate your library with a different tagging threshold:
- You can use the **Clear Auto-Tags** function.
- This will remove all automatically generated tags from your images.
- It will also **reset the processed flag**. This means the next time you run "Generate Tags", the system will re-process those images as if they were new.

### Integration with Manual Tags
Auto-tags coexist seamlessly with your manual tags. When you view an image, you will see a unified list of tags. You can manually remove an auto-generated tag if it's incorrect, and that removal will be saved to the database.

### Concepts, synonyms and categories
Auto-tagging makes ONE model call per image and returns three lists. The **concepts** (up to 10) are the visible auto-tags: subjects, clothing, objects, settings and styles, cleaned of quality keywords, `<lora:...>` tokens and weighted syntax like `(cyberpunk city:1.2)` → `cyberpunk city`. The **synonyms** (up to 10) and main-subject **categories** (up to 4, e.g. a zebra → "mammal" and "animal") are hidden search vocabulary: they are not shown as chips, but the keyword search box matches them and they are included in each image's semantic-index text, so alternate-vocabulary and cross-language queries can find the image. Each image is tagged exactly once; running auto-tag again only processes images the gate still admits, and clearing auto-tags re-opens it (the gate treats any `searchTagVersion` stamp as done, whatever its value). Prompt changes never re-enrich the library: images already tagged keep their tags, cached prompt results keep serving, and the new prompt applies only to prompts the library has never seen.

> **Note:** Auto-tagging relies primarily on the `prompt` metadata embedded in the generated images. Images without any embedded prompt metadata cannot be effectively auto-tagged.
