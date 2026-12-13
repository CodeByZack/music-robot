# JS Theme migration

All mobile colors now come from the JS ThemeProvider. Do not use DynamicColorIOS or PlatformColor.

## API

```ts
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius, type } from '@/theme'; // non-color tokens only
```

`useTheme()` returns `{ mode, scheme, colors, setMode }`.

```ts
const { colors, scheme } = useTheme();
const styles = useThemedStyles(createStyles);
```

At the bottom of the file:

```ts
const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { backgroundColor: colors.card },
  });
```

## Rules

- Every component function that renders `styles.*` must call `useThemedStyles(createStyles)`.
- If a component also needs colors for icons/gradients, call `useTheme()` as well.
- Replace hardcoded backgrounds/text/borders with tokens: `bg, fg, card, secondary, muted, primary, primaryFg, danger, border, input, ring, lyric, heroDim, playerBg, playerDim, textShadow`.
- For light/dark-only values (gradient strings, vinyl colors), branch on `scheme === 'light'`.
- Keep layout/radius/typography unchanged.
- Do not edit files outside your assigned list; another agent owns them.
- `colors` import from `@/theme` is being removed from UI files.
