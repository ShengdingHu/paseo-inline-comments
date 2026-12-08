# Inline Comments

Comment on any sentence in a Paseo conversation the way you leave margin comments in Feishu Docs or Google Docs.

## How it works

Select any text in an agent or user message and click the comment button (or press `C`) aligned beside Paseo's selection toolbar. Submitting a comment starts an independent background agent in the same workspace using the main session's provider and model, attaches the conversation context up to that message, and has the model reply as the author of that passage without interrupting the main session.

When collapsed, each comment remains permanently marked as a subtle amber underline beneath the selected sentence (dashed while the author is replying) until you delete it. Hovering over an underlined sentence displays a compact preview bar; clicking it opens an in-place floating comment card right beside the chat column. Multiple comment cards can stay open at once and automatically push overlapping cards up or down in the right margin.

Each card also includes a Fork button that promotes the comment thread into a visible child session in Paseo's sidebar (carrying both the prior conversation context and the comment history) and archives the background comment agent. Once forked, opening the comment card displays a link to jump to that forked session.

## LaTeX math and themes

If the `advanced-markdown` plugin is installed and running on the same daemon, inline and display LaTeX expressions inside comment replies are rendered via its `advanced-markdown.math.render` RPC using the active Paseo theme's foreground color, so both light and dark themes remain legible. Without `advanced-markdown`, LaTeX falls back to inline code formatting.

## Data, permissions, and limits

- Local storage: comment anchors, metadata, and forked session links are stored in `~/.paseo/plugin-data/paseo-inline-comments/comments.json`. Discussion transcripts are stored in Paseo's own agent timelines.
- Local daemon RPC: to reuse `advanced-markdown` for math rendering, the plugin server reads `~/.paseo/paseo.pid` and `~/.paseo/local-credential` and opens a loopback WebSocket connection to the local Paseo daemon (`127.0.0.1`) solely to invoke `advanced-markdown.math.render`. No credentials or chat content are sent to external servers by this plugin (model requests go through your configured Paseo provider as usual).
- Platform support: desktop and web (`Platform.OS === "web"`) render inline selection buttons, sentence underlines, and stacked right-margin cards. Mobile (`ios` and `android`) opens a native bottom sheet from the composer comment icon to view, create, follow up on, fork, and delete comment threads. UI text automatically follows your system locale (English by default, Chinese when the locale starts with `zh`).
