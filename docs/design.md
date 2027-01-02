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

## Look

- The look is [Basecoat](https://basecoatui.com)'s, in its default style. `h()` in `renderer/dom.js` gives an element Basecoat's classes, so a button only needs `class: 'button'`, and `quiet`, `danger` or `small` for its other forms. `renderer/style.css` has the layout, and the parts that Basecoat does not have. Its rules come after Basecoat's in every case, because those are in layers. So a rule for all buttons or fields has to go into the layer `base` there.
- Colors come only from Basecoat's variables, such as `--primary`, `--muted` and `--border`, and these three: `--link` is the main color as text, `--mark` as a bar or a line, and `--second` is behind unread counts. They are set in `renderer/themes.css`.
- Home, private messages, the bar on the left and adding a community are Dawley's own: black, white and gray with crimson. The bar is always dark. Inside a community, everything else has the community's theme, in windows and menus too. That is the same look, called Dawley, until the owner or an admin chooses another one.
- Inside a community, owners, admins and mods have a border around their picture in the theme's main color, `--mark`. The shape tells them apart: a crown, four points, and a shield. The name of the role stays beside it as text. `face()` in `renderer/app.js` adds the border, so use it for every person. Private messages, Home and the card about a person have none, because a role belongs to one community. The card lists the role in each community that both are in, or in all of one's own, with a small crown, points or shield.
- A new theme needs its colors in `renderer/themes.css`, for light and dark, and its name in `renderer/themes.js`. Text has a contrast of at least 4.5 to 1, and bars and switches 3 to 1. A published theme is never taken out again, because communities have it. A version that does not know a theme shows the default one.
- The window loads no pictures from stylesheets and no `style` attributes, see the content security policy in `renderer/index.html`. Whatever Basecoat draws that way is drawn with plain CSS in `renderer/style.css`.
