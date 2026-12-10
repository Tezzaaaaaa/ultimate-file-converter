# Skill: separate an image or video into editable layers

Turn a flattened image or video into a layered reconstruction: identify the visible elements, isolate each element with a clean mask, rebuild what was behind it, and deliver independently usable layer assets plus a reconstruction that matches the source.

This is an **agent workflow skill**, not a claim that Convert currently performs AI object segmentation. Convert is a local-first browser converter; this skill defines the analysis, processing and quality-control workflow an agent should follow when asked to separate layers. Do not silently add an upload backend or send source media to a remote service.

## When to use

Use when the user asks to:
- separate, extract, isolate or split every element/layer in an image;
- turn a flattened design, illustration, photograph or graphic into editable layers;
- separate foreground objects, people, text, logos, decorations or backgrounds;
- split video footage into independently editable visual elements across frames.

Do not use for ordinary file-format conversion, image-to-animation combining, frame extraction alone, or background removal when the user only wants a single transparent cutout.

## Required result

Preserve the original composition and provide, where the source allows:

1. **One transparent asset per independently editable element**, in the original canvas dimensions and position.
2. **A reconstructed background plate** with removed foreground elements plausibly filled in.
3. **A layer manifest** listing each layer's filename, description, z-order, bounds, mask/source, and any uncertainty.
4. **A layered project** when a suitable format is available (for example, PSD, ORA, or a documented stack of PNGs).
5. **A flattened preview** composited from the exported layers, for direct comparison with the source.

Never claim that a flattened source contains recoverable original layers. These are inferred masks and reconstructed pixels. Mark uncertain or invented regions honestly.

## Workflow

### 1. Inspect and plan

- Preserve the original file unchanged; record dimensions, colour mode, frame rate and duration where applicable.
- Inspect the full image/video and identify distinct semantic objects, text, effects, shadows, reflections and background regions.
- Separate objects only when they can be edited independently or the user requests finer granularity. Do not fragment a coherent object into arbitrary pieces.
- Establish the layer order from visible occlusion. Record ambiguous overlaps rather than guessing.
- Ask one focused question only if an ambiguity would materially change the requested separation.

### 2. Build masks

- Create a full-canvas alpha mask for every layer.
- Keep soft edges, hair, translucency, motion blur, glow, smoke and shadows where they belong; avoid crude hard-edged cutouts.
- Use separate masks for an object and its cast shadow when they need independent editing.
- Keep antialiasing and edge detail. Inspect masks against both light and dark backgrounds to expose halos and leftover pixels.
- For text and vector-like artwork, prefer exact shape/vector extraction when possible; otherwise preserve the raster appearance at source resolution.
- Do not invent hidden object details. Where an object is occluded, retain the visible boundary and label any reconstructed continuation as inferred.

### 3. Reconstruct the background

- Remove isolated foreground elements from the background plate using surrounding context, repeated patterns, geometry and perspective.
- Preserve gradients, texture, lighting, grain and depth of field.
- Do not simply paint over an object with a flat colour or stretch nearby pixels across a large gap.
- If a clean reconstruction is not supportable, export the best available plate and disclose the affected region.

### 4. Video-specific handling

- Analyse representative frames first, then track each object through the full clip.
- Maintain stable layer identity, mask shape and edge quality over time; avoid flicker, popping, drifting edges and sudden identity swaps.
- Handle occlusion changes, motion blur, camera movement and objects entering or leaving frame.
- Preserve the original frame rate, duration, dimensions and audio unless the user asks otherwise.
- Export a transparent video per layer only when the chosen codec/container supports alpha; otherwise use an image sequence or another alpha-capable intermediate and state the format limitation.
- Do not treat a handful of extracted stills as a complete video separation.

### 5. Export and verify

- Use lossless PNG for still layers unless the user requests another format. Preserve original canvas dimensions and alignment for every layer.
- Name files consistently with zero-padded z-order, for example `01-background.png`, `02-subject.png`, `03-title.png`.
- Include a machine-readable JSON manifest and a human-readable layer list.
- Recompose the exported layers in z-order and compare the result with the source at full size. Check alignment, missing pixels, halos, seams, colour shifts and incorrect overlaps.
- For video, inspect the beginning, middle, end and difficult motion/occlusion sections; verify frame count, timing and audio preservation.
- If a layer cannot be separated reliably, say so and identify the exact limitation instead of presenting a guessed result as exact.

## Privacy and processing rules

- Prefer on-device processing and existing local project dependencies.
- Never upload user media to a third-party service without explicit permission.
- Do not introduce API keys, paid services, remote inference endpoints or new server infrastructure without approval.
- If a local model or external tool is needed but is not installed, explain the dependency and offer the best supported local path.
- Keep temporary frames, masks and intermediate assets separate from source files; clean up only generated temporary files after successful export.

## Convert integration boundaries

- This skill describes an agent workflow; it does not add a new converter panel or segmentation engine by itself.
- Keep the existing browser-first, offline-capable architecture intact.
- If asked to implement this as an in-app feature, first inspect the current architecture and available local libraries/models. Propose the smallest compatible implementation before changing the app.
- Do not route this workflow through `src/combine/`: combining images into an animation is a different operation.
