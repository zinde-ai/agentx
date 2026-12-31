# changes

Turns the output of `git diff` into rows for a terminal: coloured code, line numbers, and the changed words marked. It is written for agentx, but knows nothing about it, so that it can become a package of its own.

```ts
import { ChangesView, themeFor } from "./index.js";

const view = new ChangesView(diff, { width: 100, theme: themeFor(chalk.level, "dark") });
view.length; // how many rows there are
view.slice(200, 240); // the rows to show now
view.startOf(3); // the row where the fourth file begins
```

- **Fast on large changes**: only the rows you ask for are coloured. Everything else is counted, not built.
- **No screen of its own**: a row is a list of styled texts, which any terminal library can draw. Scrolling and keys belong to whoever uses it.
- **Safe to print**: control characters, and the invisible ones that make code read differently from what it does, are shown as signs.
- **Small**: the only dependency is `string-width`. The colours come from a simple reader of comments, texts, numbers, and keywords, not from a full parser. In rare cases it colours a word wrongly, but it never changes the code.

| File | What it does |
| --- | --- |
| `parse.ts` | Reads the output of `git diff` |
| `text.ts` | Makes a line safe to print, and cuts it to the width of the screen |
| `highlight.ts` | Finds the parts of code to colour. Add a language here |
| `words.ts` | Finds the words that differ between two lines |
| `theme.ts` | The colours, for dark, light, and simple terminals |
| `view.ts` | Puts it all together, row by row |
