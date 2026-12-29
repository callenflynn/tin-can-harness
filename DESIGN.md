# Cal AI Harness: Design

## Character
A quiet, keyboard-first workbench for working with an AI agent. It should feel like a good terminal that grew a GUI: dense, calm, precise. Orange marks what the user can act on or what needs their attention. Nothing else competes with it.

Three priorities, in order: the conversation and code are the interface; the user always knows what the agent is doing; controls stay out of the way until needed.

## Layout
- **Left sidebar, 240px, collapsible:** new session, project folder, session list grouped by date.
- **Main column:** transcript centered, max width 820px. Composer docked at the bottom.
- **Right panel, 400px, hidden by default:** file preview and diffs. Opens only when there is something to show.
- **Status line, 24px, bottom:** model, mode (Plan or Act), tokens used, connection state. Mono, 12px.
- Below 900px wide, the sidebar and right panel become overlays.

## Transcript
- No chat bubbles and no avatars. A user message sits on `surface` with a 2px orange left rule. Agent text sits directly on `bg`.
- A tool call is one mono line: state glyph, tool name, target. Example: `✓ read  src/app.py`. Click to expand output.
- States use glyph and color together: `●` running, `✓` done, `✕` failed, `?` waiting for approval.
- Diffs show line numbers, `+` and `-` markers, and tinted rows. Color is never the only signal.
- Code blocks have a filename or language label and a Copy button.

## Composer
Multiline, grows to 8 lines. Enter sends, Shift+Enter adds a line. Below it: mode switch, model picker, Send (becomes Stop while running).

## Themes
| Token | Dark | Light | Beige | GitHub Dark |
|---|---|---|---|---|
| bg | #0A0807 | #FAF8F6 | #F1E9DA | #0D1117 |
| surface | #12100F | #FFFFFF | #F8F2E6 | #161B22 |
| surface-2 | #1C1917 | #F1EDEA | #E8DDC9 | #21262D |
| border | #2A2625 | #E0DAD6 | #D6C8AE | #30363D |
| text | #E6E2DE | #171311 | #2B2218 | #E6EDF3 |
| muted | #99918B | #6B625C | #695C4B | #8B949E |
| accent (fills, rules) | #FF3B00 | #FF3B00 | #D9480F | #2F81F7 |
| accent-text (links) | #FF7845 | #B93C0B | #9A3412 | #58A6FF |
| on-accent | #0A0807 | #0A0807 | #0A0807 | #0D1117 |
| success | #7FC97F | #1F7A34 | #2F6B2A | #3FB950 |
| warning | #E5C078 | #8A5A00 | #7A4F00 | #D29922 |
| danger | #FF6B6B | #B42318 | #9F1C12 | #FF7B72 |

Syntax: keys/keywords use accent-text, strings success, numbers warning, comments muted.
The default follows the OS (Dark or Light). Beige and GitHub Dark are manual choices.

## Type
The same system stacks as the site. Do not download fonts.

- **UI:** `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, "Helvetica Neue", sans-serif`
- **Mono:** `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`

| Use | Size / line | Weight |
|---|---|---|
| Body, transcript | 14 / 22 | 400 |
| Code, tool lines | 13 / 20 mono | 400 |
| Labels, status | 12 / 16 | 500 |
| Panel titles | 14 / 20 | 600 |
| Empty-state title | 20 / 28 | 650 |

## Shape, space, motion
- 4px spacing grid. Radius 6px for controls, 10px for panels and composer.
- Separate areas with 1px borders and surface steps. Shadows only on menus and dialogs.
- Motion 120 to 180ms, ease-out, only to show a change of state. Respect reduced motion.

## Platform manners
- Clarity first: content leads, controls recede.
- Standard shortcuts (Ctrl on Linux and Windows, Cmd on macOS): N new session, K command palette, comma settings, B sidebar. Esc stops or closes.
- Click targets at least 28px high. Visible 2px focus ring. Full keyboard use.
- Destructive or risky actions name the exact thing: "Run `rm build/`", never "Are you sure?". Cancel is the default.

## States
Every view has loading, empty and error states. Errors say what happened and what to do next. The empty state shows the chosen folder and three real example tasks, as plain buttons that work.

## Do not
- Purple or blue gradients, glows, glass blur, floating blobs, or gradient text.
- Sparkle icons, emoji as icons, robot mascots.
- Pill badges like "beta" or "AI powered", hype copy, invented numbers.
- Card grids inside the app, centered marketing layouts, giant headings.
- Buttons or menu items that do nothing.
- Em dashes in interface text.
