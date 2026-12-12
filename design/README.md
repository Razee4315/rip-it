# RIP IT! brand assets

## App icon

`icon.svg` is the single source for every icon size. A stitched red flag and a yellow lightning bolt on a mountain-blue background.

- Full-bleed sky gradient, no transparency.
- The central bolt stays visible under round launcher masks.
- Shapes and gradients only. No text and no fonts, so it renders the same everywhere.

Generate the platform icons from it:

```bash
npx tauri icon design/icon.svg --output src-tauri/icons
```

The release workflows run this themselves. `public/icon.svg` is a copy used as the web favicon; keep the two in sync.

## Colour

| Token | Hex | Use |
|-------|-----|-----|
| Ink | `#0b2033` | Background, launcher background |
| Cream | `#fff9e9` | Text |
| Signal red | `#ff4824` | Progress and alerts |
| Ember | `#ff9442` | Progress, heat |
| Gold | `#ffcf50` | Stars, primary actions and the selected tool |

The tokens live at the top of `src/styles/app.css`.

## Type

- **Lilita One** for menus and display text. The title uses custom paths printed directly on the linen.
- **Caveat Brush** for the pull gesture.
- **Anton** for block lettering printed on other cloth.
- **Outfit** for everything else.

All four fonts are bundled with the app (`@fontsource`), so nothing is fetched at runtime.

## Motifs

- The flag’s lightning bolt reappears on the launcher icon and the Laundry Day illustration.
- Buttons and cards carry a dashed line just inside their edge, like stitching on a sewn-on patch.
