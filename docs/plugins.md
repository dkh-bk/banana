# Writing a Plugin

Plugins are optional client-side add-ons stored under `plugins/<id>/` (or any colon-separated directory in `PLUGINS_DIR`). Disabled plugins are never downloaded.

## Directory Layout

```
plugins/<id>/
  plugin.json
  *.js
  *.css
```

## Manifest (`plugin.json`)

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "Short summary shown in Settings.",
  "version": "1.0.0",
  "scripts": ["my-plugin.js"],
  "styles": ["my-plugin.css"],
  "defaultEnabled": false
}
```

- `id`: must match the folder name and `/^[a-z0-9-]+$/`.
- `scripts` / `styles`: filenames in the plugin folder (`.js` / `.css`). Only listed files are served at `/plugins/<id>/<file>`.
- `media`: optional audio filenames in the plugin folder (`.mp3`), served at `/plugins/<id>/<file>` as `audio/mpeg`.
- `defaultEnabled`: initial state when not yet toggled in Settings.

## Client API (`Plugins.register`)

Wrap plugin code in an IIFE `(() => { ... })()` so globals do not leak and live disable/re-enable works cleanly:

```js
(() => {
  Plugins.register("my-plugin", {
    mount(api) {
      api.on("event", (e) => { /* SSE event */ });
      api.on("session", ({ sid, cwd }) => { /* active session changed */ });

      api.addHeaderButton({
        id: "open",
        icon: "info", // Lucide icon name from icons.js or raw <svg>
        title: "My Plugin",
        onClick() {
          api.openView({
            id: "main",
            title: "My Plugin",
            render(el) {
              el.textContent = "Hello";
            },
            onClose() {
              // Clean up timers, observers, or animation frames for this view
            },
          });
        },
      });
    },
    unmount() {
      // Stop any timers, observers, or animation frames
    },
  });
})();
```

### `api` properties

- `api.on(name, fn)`: subscribe to plugin events (automatically cleaned up on unmount).
- `api.state`, `api.runs`, `api.perms`, `api.sessionModels`: read-only references to core state from `core.js`.
- `api.addHeaderButton({ id, icon, title, onClick })`: adds a button to `#pluginBtns` in the header and returns the button element.
- `api.openView({ id, title, render(el), onClose })`: opens `#pluginView` over the chat column (only one view at a time; Esc or the close button closes it). If provided, `onClose()` is called (inside try/catch) when the view closes via the close button, Esc, `closeView()`, another view opening, or plugin unmount.
- `api.closeView()`: closes `#pluginView` and restores the chat column.
- `api.icon(name, size)`: renders a Lucide SVG string from `icons.js`.

### Events

- `"event"`: every raw SSE event from `onEvent` (`{ sid, type, ... }`).
- `"session"`: `{ sid, cwd }` whenever `openSession` or `newSession` completes (`sid` is `null` for a new session).

## Rules

- Never monkey-patch core functions or rely on undocumented internals.
- Stop all timers, `requestAnimationFrame` loops, and animations when your view is closed, when `document.hidden` is true, or in `unmount()`.
- Use the app's CSS variables (`--bg`, `--panel`, `--card`, `--line`, `--text`, `--muted`, `--accent`) so every theme works, light and dark. For type and controls use `--fs-xs` to `--fs-title` and `--ctl`; themes change them too.
