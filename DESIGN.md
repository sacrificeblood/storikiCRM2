# Lanos Club

A Russian-language workspace for buyers, assistants and administrators. The main tasks are comparing campaign results across accounts, diagnosing delivery issues, writing and reading localized copy, and preparing links. The browser title retains Деоланос.

## Interface

- The two angled strokes in public/lanos.svg identify the workspace. Keep the name in sentence case. The rail places the current workspace above analytics and creative tools. Administrative actions stay at the bottom. Keep all controls subject to the existing user permissions.
- public/interface.css defines the current theme roles. Graphite and paper are the base surfaces. Blue marks selection, navigation, focus and primary actions. Status colors belong to measured signs and operational states. Never infer that a cost is good or bad solely from its amount.
- Set Russian copy in the platform sans. Use 12–13 px tabular figures in reports, 16 px comfortable body text in editors, and 18–21 px section headings. Leave room for currency symbols, signs and decimals.
- Reports follow the reading order of period, financial totals, delivery metrics, filters and records. Preserve the full Sub1 value and give the creative name emphasis. Keep column headers and the identifying column pinned to the table viewport. Column sorting and per-user order are independent of this layout.
- Distinguish a stalled spend warning from a disabled campaign. Preserve the account tree and position during background refresh. Put explanatory text behind the status disclosure.
- File lists share search, dates, light separators and compact row actions. Long copy scrolls inside the editor. Keep variation selection separate from the writing area. Group link settings by creative, attribution and destination.
- On phones, move navigation into the drawer. Wrap the date presets separately from date inputs. Let wide tables scroll inside their region. Respect reduced motion and keyboard focus.
- Login renders before authentication and carries its own small set of styles. The admin and activity routes use the same theme tokens as the workspace.
