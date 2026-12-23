# A Codex image walkthrough

[README](../README.md) · [Getting started](getting-started.md) · [Tool reference](tool-reference.md)

This walkthrough follows one fox postmaster through three Codex calls: a new scene, a weather edit guided by a reference, and a transparent cut-out. Each step gives the full prompt, the other arguments and what came back, so you can reuse the approach for your own images.

The README shows short requests you might give an agent. The prompts here are the longer ones used to make the images.

The images were made with an earlier release. The arguments below are written for the current tools:

- `provider` is added.
- The two edits use `imageedit`. They originally ran through `imagegen`, before `imageedit` existed.
- File paths point to the copies in this repository.

The prompts, sizes and backgrounds are unchanged. `model` and `quality` were left out of all three calls.

## 1. Create the woodland post office

The prompt sets the style and setting, then places the fox and describes its outfit in enough detail to reuse later. It also says what to leave out, such as text and borders.

[Full-size PNG](images/forest-post-office.png)

![The original fox postmaster and tree-house post office in warm afternoon light.](images/forest-post-office.webp)

Arguments for `imagegen`, besides `prompt`:

```json
{
  "provider": "codex",
  "out": "docs/images/forest-post-office.png",
  "size": "1672x941",
  "background": "opaque"
}
```

<details>
<summary>Full prompt</summary>

Create one exceptionally beautiful original illustration for an image-generation plugin's example gallery: a wide, cinematic, hand-painted Japanese fantasy-animation landscape with a Studio Ghibli-inspired atmosphere. An old woodland post office is built into the base of a gigantic camphor tree on a green hillside, with a moss-covered tiled roof, weathered timber walls, a tiny red postbox, warm paper windows, a narrow stone footbridge over a clear stream, ferns, white daisies and wildflowers, and distant blue mountains beneath luminous late-afternoon clouds. In the near foreground beside the bridge stands one original small anthropomorphic rust-red fox postmaster, about one fifth of the image height, with a cream muzzle, large pointed ears, a very bushy cream-tipped tail, a dark teal raincoat, a small ochre cross-body mail satchel, a tiny brass bell on the satchel and a cream envelope in one paw. Make the fox's readable silhouette and distinctive teal coat memorable, to be reused in later images. Give the scene carefully composed foreground, middle distance and background, delicate gouache and watercolor brushwork, rich botanical detail, warm honey light, cool forest greens, a quiet sense of everyday wonder, and exquisite animation-background craftsmanship. Keep the whole house, bridge and fox comfortably in frame. No written words, letters, typography, logo, signature, watermark, collage, border or user interface. No existing film characters. Make this a finished full-bleed narrative illustration, not a mockup.

</details>

The tool reported **1672x941 pixels**. The scene gives the next calls a specific character, outfit, setting and composition to follow.

## 2. Edit the scene with a reference

The prompt says what Image 1 is for and what must stay the same, and asks for one change: a rainy blue hour.

[Full-size PNG](images/forest-post-office-rain.png)

![A reference-guided variation of the post office at rainy blue hour.](images/forest-post-office-rain.webp)

Arguments for `imageedit`, besides `prompt`:

```json
{
  "provider": "codex",
  "out": "docs/images/forest-post-office-rain.png",
  "size": "1672x941",
  "images": ["docs/images/forest-post-office.png"],
  "background": "opaque"
}
```

<details>
<summary>Full prompt</summary>

Image 1 is the approved original illustration: it defines the post office, giant tree, stone footbridge, fox postmaster, landscape composition and hand-painted Japanese fantasy-animation style. Recreate the same scene faithfully with the same camera position, building silhouette, bridge, distant lake and mountains, and the same rust-red fox with cream muzzle and tail tip, dark teal raincoat, ochre mail satchel, tiny brass bell and cream envelope. Apply one coherent edit: change the weather and time to a gentle rainy blue hour. Give the sky luminous indigo and lavender rainclouds, let fine rain cross the scene, add believable wet glints to the stone bridge and leaves, and make the existing paper windows and a few hanging lanterns glow warm amber against the cool forest. Add a small warm reflection in the stream. The fox remains clearly visible, cheerful and recognizable, with its envelope and outfit intact; it may now look up at the rain. Preserve the warm, tender, Studio Ghibli-inspired hand-painted animation-background craftsmanship, delicate gouache and watercolor textures, quiet everyday magic and detailed foliage. Keep all image elements in the same overall locations; do not redesign the post office or replace the character. No written words, typography, logo, signature, watermark, collage, border or interface. Deliver one finished full-bleed landscape illustration.

</details>

The tool again reported **1672x941 pixels**. The fox, building, bridge and landscape remain recognizable, while the sky, rain, reflections and lighting change. The edit regenerated the whole image, so it doesn't preserve the original pixels.

## 3. Make a transparent illustrated icon

The prompt takes only the fox from Image 1, repeats the details that identify it, and asks for one complete figure with clear space around it. The `background` argument requests the transparency.

[Full-size transparent PNG](images/fox-postmaster-icon.png)

<img src="images/fox-postmaster-icon.png" width="360" alt="The fox postmaster extracted as a full-body transparent illustration, retaining its teal coat, satchel, bell and envelope.">

Arguments for `imageedit`, besides `prompt`:

```json
{
  "provider": "codex",
  "out": "docs/images/fox-postmaster-icon.png",
  "size": "1254x1254",
  "images": ["docs/images/forest-post-office-rain.png"],
  "background": "transparent"
}
```

<details>
<summary>Full prompt</summary>

Image 1 is the approved original rainy woodland-post-office illustration. Use ONLY its fox postmaster as the character reference: match the rust-red fur, cream muzzle and cheeks, large pointed ears with dark tips, generous fluffy cream-tipped tail, dark teal raincoat with small brass buttons, ochre leather cross-body mail satchel, tiny hanging brass bell, and cream envelope. Create one beautifully drawn standalone full-body illustrated mascot icon of this exact original fox, in a friendly three-quarter pose looking slightly upward, holding the envelope in one paw. It should feel like a carefully painted character cel from a Studio Ghibli-inspired Japanese fantasy animation: elegant confident silhouette, tender expressive face, richly controlled watercolor and gouache shading, a few beautiful fur strokes, readable shapes at small sizes, lovely warm russet against deep teal. Keep the character's design faithful to Image 1 while simplifying fine detail slightly for an avatar or illustrated icon. Include the complete ears, feet, tail, satchel, bell and envelope, with generous clear margin on every side of a square canvas. One character only, large and centered, no environment, no trees, no bridge, no rain, no scenery, no ground plane, no drop shadow, no circular badge, no app tile, no enclosing shape, no border, no written text, no logo, no signature or watermark. The deliverable is a clean reusable cut-out character illustration, not a screenshot or a mockup.

</details>

The output is **1254x1254 pixels**. It is a raster illustration, suitable for an avatar, sticker or illustrated icon. For vector artwork, use a provider that returns [SVG](tool-reference.md#output-files).

## Transparency check

The icon's original PNG was decoded in a browser canvas and every pixel's alpha was inspected:

| Alpha | Pixels |
| --- | --- |
| 0, fully transparent | 875,997 |
| 1-254, partially transparent | 696,107 |
| 255, fully opaque | 412 |

The background is transparent, and much of the fox is partially transparent. The image was also viewed on warm-white and dark backgrounds. No matting, alpha correction or background removal was applied after generation.

Check your own cut-outs on light and dark backgrounds too. An image can show a painted checkerboard and still have no transparency.

The two landscape images shown on this page are WebP copies encoded at quality 90. The linked full-size PNGs and the icon are the bytes returned by the tool, without resizing, cropping, recoloring or compositing.

## Try your own variation

Use one of these images as a reference and ask for one specific change, such as another season, a different palette or a new expression. In the prompt:

- Say what each reference is for.
- List what must stay the same.
- Describe the change.

Then compare the result with the reference. The [tool reference](tool-reference.md) covers reference limits, supported sizes and transparency behavior.
