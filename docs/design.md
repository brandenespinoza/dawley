# Design rules

How Dawley's screens work, so that a new one fits the others. Every screen has to work with a mouse, a keyboard and a finger, in a wide and a narrow window, in light and dark.

1. **One text is written where it belongs. Several fields open a window.** A pencil turns the text into a field in the same place, with ✕ and ✓ inside. Enter saves, Escape cancels, and Shift and Enter start a new line in a longer text. The field stays open until one of them is chosen, and what arrives meanwhile leaves it alone. How long the text can be shows only near the limit. A new room or channel gets its name at the end of the list in the same way, in a row that says **+ Add**. Use `editable()` in `renderer/editable.js`, and `redraw()` for the list around it.
2. **A pencil changes a text, a camera changes a picture, and ⋯ has everything else.** An icon means the same everywhere: the envelope is private messages, the speech bubble leads to the message. All icons come from `renderer/dom.js`, with one line and one color.
3. **What can't be undone has words, not just an icon, and asks first.** The button repeats what happens, such as "Remove and ban".
4. **What has an order is dragged into it.** It moves with the pointer and the others make way, so one sees the result before letting go. There is no menu for it. With a finger, one holds it for a moment first.
5. **Nothing is only there on hover, or only in a wide window.** On a touch screen, buttons are at least 42 pixels wide and high.
6. **The title and the button say what happens.** Text only adds what nobody can see or guess, in one short sentence, or two if it can't be undone. Limits and details go to the [technical notes](technical-notes.md).

## Windows and panels

- A window has a title, then an explanation if it needs one, then fields, then buttons. Only the middle scrolls, so the title and the buttons stay in view. `dialog()` does all of that.
- The rows of a side panel start at the same left edge as its title. Whatever is empty says so in one gray line.
- The button that opened a side panel stays highlighted while it is open, and closes it again.
- Everything about one thing is in one panel: a room behind its **i** button, the community under its name. Whoever can change it does so there, and others see the same panel without the controls.
- What belongs to the person, and not to a community, is in the panel that opens from their name. It is the same on every screen.
