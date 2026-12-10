# Inline Comments

Comment on any sentence in a Paseo conversation the way you leave margin comments in Feishu Docs or Google Docs.

## How it works

Select any text in an agent or user message and click the comment button (or press `C`) aligned beside Paseo's selection toolbar. Submitting a comment starts an independent background agent in the same workspace using the main session's provider and model, attaches the conversation context up to that message, and has the model reply as the author of that passage without interrupting the main session.

When collapsed, each comment remains permanently marked as a subtle amber underline beneath the selected sentence (dashed while the author is replying) until you delete it. Hovering over an underlined sentence displays a compact preview bar; clicking it opens an in-place floating comment card right beside the chat column. Multiple comment cards can stay open at once, automatically push overlapping cards up or down in the right margin, and can be resized horizontally by dragging either the left or right edge (double-click to reset).

Each card also includes a Fork button that promotes the comment's existing backing session directly into a visible child session in Paseo's sidebar (preserving the exact comment turns without triggering an extra re-understanding turn, or resuming an in-flight reply if forked mid-generation). Once forked, opening the comment card displays a link to jump to that forked session.

Use `↩` on a card or **Merge** on mobile to send feedback to the session where the comment was made. A temporary background session using the main session’s current model summarizes the reader’s requests, corrections, and open questions. The user message starts with `【用户评论文本】` and includes the selected passage. If the main session is busy, Paseo queues the message. **Reply & merge** beside the reply box sends your follow-up and merges when the author finishes replying, even if you close the card. **Stop** interrupts the comment reply and cancels its pending automatic merge.

## LaTeX math and themes

If the `advanced-markdown` plugin is installed and running on the same daemon, inline and display LaTeX expressions inside comment replies are rendered via its `advanced-markdown.math.render` RPC using the active Paseo theme's foreground color, so both light and dark themes remain legible. Without `advanced-markdown`, LaTeX falls back to inline code formatting.

## Data, permissions, and limits

- Local storage: comment anchors, metadata, and forked session links are stored in `~/.paseo/plugin-data/paseo-inline-comments/comments.json`. Discussion transcripts are stored in Paseo's own agent timelines. The preferred margin card width is stored in browser `localStorage` (`paseo-inline-comments.cardWidth`).
- Local daemon RPC: the plugin server reads `~/.paseo/paseo.pid` and `~/.paseo/local-credential` and opens a loopback WebSocket connection to the local Paseo daemon (`127.0.0.1`) for stopping comment replies via `cancel_agent_request`, invoking `advanced-markdown.math.render` when `advanced-markdown` is installed, and promoting a comment's background session in place to a visible Fork session via `delete_agent_request`, `import_agent_request`, and `update_agent_request`. No credentials or chat content are sent to external servers by this plugin (model requests go through your configured Paseo provider as usual).
- Platform support: desktop and web (`Platform.OS === "web"`) render inline selection buttons, sentence underlines, and stacked right-margin cards. Mobile (`ios` and `android`) opens a native bottom sheet from the composer comment icon to view, create, follow up on, fork, and delete comment threads. UI text automatically follows your system locale (English by default, Chinese when the locale starts with `zh`).
