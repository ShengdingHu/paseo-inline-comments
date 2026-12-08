# Inline Comments

Comment on any sentence in a Paseo chat the way you comment in Feishu Docs.

## How it works

Select any text in an agent message and click the comment button (or press `C`) to leave a note. The plugin creates a background author thread using the same provider and model as the main session, attaches the prior conversation context up to that message, and has the model reply as the author of that passage.

When collapsed, each open comment appears only as a subtle underline beneath the selected sentence. Hovering over an underlined sentence displays a compact preview bar with an expand button; clicking it (or clicking the underlined sentence) opens the right-hand sidebar to that comment thread so you can read the author's reply and keep asking follow-up questions in place.

## Data and storage

Comment anchors and metadata are stored locally in `~/.paseo/plugin-data/paseo-inline-comments/comments.json`. Reply transcripts live in Paseo's own background agent timelines.
