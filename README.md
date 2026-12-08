# Inline Comments (`paseo-inline-comments`)

Feishu Docs / Google Docs-style inline margin comments for [Paseo](https://paseo.sh): highlight any sentence in a chat message, leave a comment, and discuss it with the model acting as the document author without interrupting or cluttering the main session.

![Inline Comments Preview](assets/screenshot.png)

## Features

- **Highlight to comment**: Select any sentence in a chat message and click the comment icon (or press `C`) aligned beside Paseo's native selection toolbar.
- **Subtle underline when collapsed**: Commented sentences stay permanently marked with a subtle amber underline (dashed while the author is replying) until deleted.
- **Multi-card margin stacking**: Click or hover any underlined sentence to open floating comment cards right beside the chat column. Multiple cards can stay open at once and automatically push overlapping cards up or down.
- **Independent author session with prior context**: Each comment runs in its own background Paseo session seeded with the main conversation up to that paragraph, supporting multi-turn follow-ups without interrupting the main session.
- **Promote to Fork Session (`⑂`)**: Turn any comment thread into a visible child Fork session in Paseo's sidebar with one click, carrying both the prior context and the comment discussion.
- **LaTeX math & light/dark themes**: Integrates with `advanced-markdown` (`advanced-markdown.math.render`) when installed to render inline and display LaTeX formulas using the active Paseo theme foreground color.
- **Web, Desktop & Mobile + auto EN/ZH UI**: Uses inline margin cards on desktop/web and a native bottom sheet from the composer icon on Paseo iOS/Android, with automatic English/Chinese locale detection.

## Installation

```bash
paseo plugin install https://github.com/ShengdingHu/paseo-inline-comments
```

## License

MIT
