# paseo-inline-comments

Feishu-style inline comments for [Paseo](https://paseo.sh): highlight any sentence in a chat message, leave a comment, and discuss it with the model acting as the document author — without interrupting or cluttering the main session.

## Features

- **Highlight to comment**: Select any sentence in a chat message and click `💬 评论` (or press `C`) aligned beside Paseo's native selection bar.
- **Subtle underline when collapsed**: Commented sentences stay permanently marked with a subtle amber underline (dashed while the author is replying).
- **Hover to expand in-place**: Hover any underlined sentence to preview and expand a compact floating comment card anchored right next to the chat column — no separate page or tab.
- **Independent author session with prior context**: Each comment runs in its own background Paseo session seeded with the main conversation up to that paragraph, so you can ask follow-ups in place without interrupting the main session.
- **LaTeX math support**: Integrates with `advanced-markdown` (`advanced-markdown.math.render`) when installed to render inline and display LaTeX formulas inside comment replies.
- **Promote to Fork Session (`⑂`)**: Turn any comment thread into a visible child Fork session in Paseo's sidebar with one click, carrying both the prior context and the comment discussion.

## Installation

```bash
paseo plugin install https://github.com/ShengdingHu/paseo-inline-comments
```

## License

MIT
