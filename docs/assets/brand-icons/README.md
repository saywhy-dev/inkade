# Inkade Brand Icons & Prompt Archive

本目录长期维护 Inkade 品牌应用图标的候选源图、正向提示词与多端派生规格，便于后续继续微调配色、表情或替换其他备选方案。

![Inkade 品牌图标候选对比](./contact-sheet.png)

## 当前生效方案

- **Active Variant**: `4-pixel-gremlin`（D · 熬夜写字戏精像素黑猫）
- **生产源图**: [`candidates/4-pixel-gremlin-padded.png`](./candidates/4-pixel-gremlin-padded.png)（在原图 [`candidates/4-pixel-gremlin.png`](./candidates/4-pixel-gremlin.png) 基础上补齐上/右侧皇家紫净空，确保 macOS Squircle、Android 72dp 圆形与 PWA Maskable 遮罩均不裁切右上角钢笔尖与 4 颗像素星点）
- **矢量源**: [`apps/web/public/icon.svg`](../../../apps/web/public/icon.svg) 与 [`packages/ui/src/icons/BrandIcons.tsx`](../../../packages/ui/src/icons/BrandIcons.tsx) 中的 `InkadeLogo`（64×64 `shape-rendering="crispEdges"` 8 色纯矢量像素标）
- **核心色板**:
  - Background Royal Violet: `#7c30f4`
  - Pixel Outline & Pupils: `#060312`
  - Charcoal Cat Fur: `#242031`
  - Inner Ear Orchid Lavender: `#cf8de3`
  - Eyes / Nib / Fang Cream White: `#fff8ef`
  - Blush & Blep Tongue Pink: `#fa6c9c`
  - Nib Glow & Sparkles Mint Cyan: `#6bf2d6` / `#c9f8ea`

## 候选清单

| ID | 名称 | 状态 | 风格路线 | 主底色 | 源图 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `4-pixel-gremlin` | D · 熬夜写字戏精像素黑猫 | **Active** | 粗像素 16-bit 电子宠物风 | `#7c30f4` | [`candidates/4-pixel-gremlin.png`](./candidates/4-pixel-gremlin.png) |
| `1-pixel-duo` | A · 居中胖团子像素墨猫 | Archived | 粗像素 16-bit 电子宠物风 | `#604efc` | [`candidates/1-pixel-duo.png`](./candidates/1-pixel-duo.png) |
| `2-pixel-peek` | B · 原版斜角仰望像素黑猫 | Archived | 粗像素 16-bit 电子宠物风 | `#5348fc` | [`candidates/2-pixel-peek.png`](./candidates/2-pixel-peek.png) |
| `3-pixel-paper` | C · 奶油墨纸反差像素黑猫 | Archived | 粗像素 16-bit 电子宠物风 | `#fcf4e0` | [`candidates/3-pixel-paper.png`](./candidates/3-pixel-paper.png) |
| `5-riso-cat` | E · 2D 扁平贴纸 / 孔版插画黑猫 | Archived | 2D 扁平孔版插画贴纸风 | `#5c54f9` | [`candidates/5-riso-cat.png`](./candidates/5-riso-cat.png) |

## 风格配方与正向提示词

机读版同步维护在 [`prompts.json`](./prompts.json)。所有方案均以 `1024×1024` 满幅无圆角无阴影正方形生成（由脚本统一裁切各端圆角/遮罩与安全区），统一遵循以下要点：

1. **画幅约束**：`Full-bleed square ... filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text` + `generous padding near edges, zero text`。
2. **粗像素视觉基因**：`Inspired by indie personal AI agent pixel mascots (Tamagotchi and 16-bit desktop pet style like Clawd/OpenClaw). Crisp chunky 2D pixel art on a clean grid (approx 32x32 visible pixel resolution scaled sharply)` + `Ultra-sharp nearest-neighbor pixel edges, zero blur, zero anti-aliasing muddiness`。
3. **Inkade 品牌元素**：丑萌不对称黑猫（折耳/立耳、歪眼或大小眼、腮红方块、小虎牙/吐舌）+ 右上角斜指向左下方的发光像素钢笔尖与 4 颗浮空像素星点。

### D · `4-pixel-gremlin`（Active · 熬夜写字戏精像素黑猫）

```text
Full-bleed square 2D retro pixel-art app icon artwork filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text. Inspired by indie personal AI agent pixel mascots (Tamagotchi and 16-bit desktop pet style like Clawd/OpenClaw). Crisp chunky 2D pixel art on a clean grid (approx 32x32 visible pixel resolution scaled sharply), flat solid vivid royal violet-purple background (#6C35EB). Popping up from the bottom center is a hilariously unhinged ugly-cute scruffy chubby charcoal-black pixel cat (#17192B) with crisp darkest-indigo outlines (#070812), a tiny messy spiky pixel fur tuft between two lopsided cat ears (one straight, one drooping awkwardly with soft lavender inner ears), wildly mismatched expressive cream-white pixel eyes—one huge wide-open startled round eye and one half-lidded squinting unbothered eye—rosy pink pixel blush squares, and a crooked derpy pixel grin with a tiny pink blep tongue sticking out and one tiny white pixel fang. Floating in the upper right is a crisp glowing white pixel fountain pen nib (tilted pointing down-left) with a bright mint-cyan pixel highlight and four tiny floating pixel sparkles. Ultra-sharp nearest-neighbor pixel edges, zero blur, zero anti-aliasing muddiness, hilarious overworked late-night writing buddy desktop-pet vibe, generous padding near edges, zero text.
```

### A · `1-pixel-duo`（居中胖团子像素墨猫）

```text
Full-bleed square 2D retro pixel-art app icon artwork filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text. Inspired by indie personal AI agent pixel mascots (Tamagotchi and 16-bit desktop pet style like Clawd/OpenClaw). Crisp chunky 2D pixel art on a clean grid (approx 32x32 visible pixel resolution scaled sharply), flat solid bright electric indigo-violet background (#534CF2). Centered from the bottom is a hilarious ugly-cute chubby black pixel cat with deep charcoal-ink fur (#1A1D33) and crisp darkest-navy pixel outlines (#070812), two tiny stubby pixel paws resting near the bottom edge and a small curled pixel tail poking out on the right side: one crooked floppy bent cat ear and one pointed upright cat ear with soft lavender-periwinkle pixel inner ears, uneven wide-set goofy cream-white pixel eyes with tiny black pixel pupils staring slightly wall-eyed in an empty-head stare, bright pink pixel blush squares, a tiny lavender pixel nose, and a goofy open coral-pink pixel mouth showing two tiny blocky white pixel vampire fangs. In the upper right floats a crisp glowing white pixel fountain pen nib (classic diamond nib with central keyhole slit, tilted pointing down-left) rimmed with bright mint-cyan pixel glow and four tiny floating cyan pixel sparkles. Ultra-sharp nearest-neighbor pixel edges, zero blur, zero anti-aliasing muddiness, charming indie hacker desktop-pet vibe, generous padding near edges, zero text.
```

### B · `2-pixel-peek`（原版斜角仰望像素黑猫）

```text
Full-bleed square 2D retro pixel-art app icon artwork filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text. Inspired by indie personal AI agent pixel mascots (Tamagotchi and 16-bit desktop pet style like Clawd/OpenClaw). Crisp chunky 2D pixel art on a clean grid (approx 32x32 visible pixel resolution scaled sharply), flat solid bright royal indigo-blue background (#4E46EB). Peeking up diagonally from the lower-left corner is a hilarious ugly-cute chubby round black pixel cat head with deep ink-charcoal body (#181B2E) and crisp near-black pixel outlines (#060710): two pointed cat ears with one ear clumsily bent at the tip and bright periwinkle-violet pixel inner ears, huge mismatched wide-set cream-white pixel eyes (left eye slightly larger than right) gazing up-right in a blank fascinated derpy stare with dark pupils, bright rosy-pink pixel blush squares, a tiny violet pixel nose, and a silly tiny pink pixel blep tongue sticking out the side of its mouth. Floating in the upper right is a bold crisp glowing pure-white pixel fountain pen nib (diamond calligraphy nib with keyhole slit and flat collar, angled pointing down-left toward the cat) surrounded by a bright icy-cyan pixel glow outline and four tiny floating pixel sparkle dots. Ultra-sharp nearest-neighbor pixel edges, zero blur, zero anti-aliasing muddiness, charming indie hacker desktop-pet vibe, generous padding near edges, zero text.
```

### C · `3-pixel-paper`（奶油墨纸反差像素黑猫）

```text
Full-bleed square 2D retro pixel-art app icon artwork filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text. Inspired by indie personal AI agent pixel mascots (Tamagotchi and 16-bit desktop pet style like Clawd/OpenClaw). Crisp chunky 2D pixel art on a clean grid (approx 32x32 visible pixel resolution scaled sharply), flat solid warm creamy ivory paper background (#F6F1E4) for maximum ink-on-paper contrast. Centered from the bottom is a hilarious ugly-cute chubby jet-black ink pixel cat (#121424) with two tiny stubby paws at the bottom and a crooked little curled ink-drop tail peeking out on the right: one clumsily folded floppy ear and one straight pointed ear with soft pink pixel inner ears, absurdly wide-set big white pixel eyes with black outlines and tiny black pupils drifting slightly wall-eyed, bright pink pixel blush squares, and a goofy wide-open pink pixel mouth showing two tiny blocky white cat fangs. Floating in the upper right is a crisp vibrant cobalt-indigo pixel fountain pen nib (angled down-left, with bright white keyhole slit) surrounded by four tiny floating electric-cyan pixel ink sparkles. Ultra-sharp nearest-neighbor pixel edges, zero blur, zero anti-aliasing muddiness, charming indie hacker desktop-pet vibe, generous padding near edges, zero text.
```

### E · `5-riso-cat`（2D 扁平贴纸 / 孔版插画黑猫）

```text
Full-bleed square 2D illustrated app icon artwork filling the entire canvas edge to edge, no rounded corners, no border, no drop shadow, no frame, no text. A 2D flat editorial sticker / Japanese picture-book risograph illustration translating a goofy chubby black cat mascot into crisp flat 2D graphic art (no 3D rendering, no realistic lighting). A plump potato-shaped charcoal-black cat popping up from the bottom center with bold uniform near-black hand-inked contours and clean flat color fills with subtle riso print grain: one floppy ear folding clumsily to the left, one stubby pointed ear upright with flat lavender-periwinkle inner ears, absurdly wide-set uneven cream-white cartoon eyes slightly cross-eyed in a deadpan empty-head stare, smudgy flat salmon-pink cheeks, tiny violet nose, and a bewildered little open mouth showing a tiny pink blep tongue and two uneven tiny white fangs. Bright rich electric indigo-violet flat background (#5249F0) with a slightly wobbly flat crisp white glowing fountain pen nib (pointing down-left with subtle mint-cyan offset halo) floating in the upper right. Playful Tokyo indie studio mascot aesthetic, charmingly awkward and ugly-cute, crisp 2D silhouette, generous breathing room near edges, zero text.
```

## 全端派生资产清单

后续更换或微调图标时，需同步更新以下 21 个静态资产 + 2 处代码引用：

- **Web (`apps/web/public/`)**: `icon.svg`, `icon-512.png`, `icon-192.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `favicon-32.png`, `favicon.ico`
- **Desktop (`apps/desktop/src-tauri/icons/`)**: `icon.icns`, `icon.ico`, `icon.png`, `32x32.png`, `128x128.png`, `128x128@2x.png`, `tray-icon-template.png`（macOS 菜单栏纯黑透明二值模板图，`128×128`，由 `python3 docs/assets/brand-icons/generate-tray-icon.py` 从 `apps/web/public/icon.svg` 自动直出，同步生成 [`tray-icon-template.svg`](./tray-icon-template.svg)；在 `apps/desktop/src-tauri/src/lib.rs` 中仅 macOS 启用 `.icon_templated(...)`，Windows/Linux 继续使用彩色主图标）
- **Mobile (`apps/mobile/assets/` & `app.config.ts`)**: `icon.png`, `adaptive-icon.png`, `adaptive-background.png`, `splash-icon.png`, `android.adaptiveIcon.backgroundColor`
- **Clipper (`apps/clipper/assets/icons/`)**: `icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-128.png`
- **Shared UI (`packages/ui/src/icons/BrandIcons.tsx`)**: `InkadeLogo`
