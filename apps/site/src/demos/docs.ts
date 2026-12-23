import type { ComponentId } from "../site";

export interface ComponentDoc {
  readonly importLine: string;
  readonly noteTitle: string;
  readonly noteParagraphs: readonly string[];
  readonly exampleFile: string;
  readonly exampleCode: string;
}

export const COMPONENT_DOCS: Readonly<Record<ComponentId, ComponentDoc>> = {
  overview: {
    importLine:
      'import { GlassScene, GlassSurface, GlassSwitch } from "@moerat/liquid-glass/react";',
    noteTitle: "Setting up your first scene",
    noteParagraphs: [
      "Wrap the part of your app that uses glass in `GlassScene`. For example, if you only need glass in a photo viewer, wrap the viewer and its controls together. You can also wrap your whole app, as shown below.",
      "Your text and controls stay in the DOM. The scene captures the page as a list of drawing instructions, then a worker uses WebGL2 to draw the glass over it. This keeps the effect consistent across Chromium, WebKit and Gecko without relying on `backdrop-filter` or SVG filters.",
      "If a link takes you to a page with glass, call `preloadGlassEngine()` when someone hovers over it. That gives the worker a head start before the first surface appears.",
    ],
    exampleFile: "App.tsx",
    exampleCode: `import { GlassScene, preloadGlassEngine } from "@moerat/liquid-glass/react";

// Optional: warm the WebGL2 worker before navigating to a glass view
preloadGlassEngine();

export function Root({ children }: { children: React.ReactNode }) {
  return <GlassScene adaptive>{children}</GlassScene>;
}`,
  },
  surface: {
    importLine: 'import { GlassSurface } from "@moerat/liquid-glass/react";',
    noteTitle: "Rounding the corners of a card",
    noteParagraphs: [
      'Start with `radius` to set the size of the corners. The card below uses 28 pixels on all four corners. You can also pass four values to round each corner separately, or use `"capsule"` for pill-shaped ends.',
      "Try switching between Continuous and Circular in the preview. With `smoothing={1}`, the straight edges ease into the corners like Apple’s squircles. With `smoothing={0}`, each corner follows a circular arc.",
      "If you make the card draggable, move it with `transform: translate(x, y)`. When only the transform changes, `GlassSurface` can reuse the previous DOM capture, which helps keep dragging smooth on 120 Hz displays.",
    ],
    exampleFile: "Card.tsx",
    exampleCode: `<GlassSurface
  radius={28}
  smoothing={1}
  floating
  style={{ width: 240, padding: 16 }}
>
  {children}
</GlassSurface>`,
  },
  materials: {
    importLine: 'import { GlassScene, GlassSurface } from "@moerat/liquid-glass/react";',
    noteTitle: "Keeping text readable over photos",
    noteParagraphs: [
      'For a panel with text, start with `material="regular"`. It softens the details behind the panel and adjusts the tint. If you want a photo to stay sharp all the way up to the curved rim, use `material="clear"`.',
      "A colorful object near a button or panel can light the edge facing it, even across a dark gap. This works automatically when both are in the same `GlassScene`. The `specular` setting controls how highlights follow the pointer or device tilt.",
      'To change how much of the background shows through regular glass, set `tintAmount` on the scene. Choose `"clear"`, `"default"` or `"tinted"`, or pick a value from `0` to `1`.',
      "With `adaptive` enabled, labels switch between dark and light text as the background changes. The CSS below lets you choose the text color for each background.",
    ],
    exampleFile: "styles.css",
    exampleCode: `/* Override adaptive label colors anywhere above a GlassScene */
:root {
  --lg-label-light: #111111;
  --lg-label-dark: #f5f5f4;
}`,
  },
  morph: {
    importLine: 'import { GlassMorph, GlassButton } from "@moerat/liquid-glass/react";',
    noteTitle: "Expanding one button into a group",
    noteParagraphs: [
      "In the code below, Edit stays visible when the group is closed. Click it to reveal Undo, then click it again to fold Undo back into Edit. You can change `expanded` even while the buttons are moving.",
      "Pass each glass control as a separate child, with the toggle first. The group keeps enough room for all the buttons when it collapses, so the content next to it stays put.",
      "If the buttons still touch when the group opens, make `gap` larger than `spacing`. Here the gap is 18 pixels and the glass starts to merge at 12.",
    ],
    exampleFile: "Tools.tsx",
    exampleCode: `<GlassMorph expanded={open} gap={18} spacing={12}>
  <GlassButton onClick={() => setOpen(!open)}>Edit</GlassButton>
  <GlassButton onClick={undo}>Undo</GlassButton>
</GlassMorph>`,
  },
  "page-control": {
    importLine: 'import { GlassPageControl } from "@moerat/liquid-glass/react";',
    noteTitle: "Keeping the dots in sync with a gallery",
    noteParagraphs: [
      "Use the same index for the photo you’re showing and the page control’s `value`. The first photo is at index 0. When someone picks a dot, `onValueChange` gives you the new index so you can update both at once.",
      "Try setting Pages to 12 and moving through the dots with the arrow keys. Smaller dots mean there are more pages in that direction. Press Home to jump to the first page or End to jump to the last.",
    ],
    exampleFile: "Pages.tsx",
    exampleCode: `<GlassPageControl count={photos.length} value={index}
  onValueChange={setIndex} hidesForSinglePage aria-label="Photos" />`,
  },
  popover: {
    importLine:
      'import { GlassPopover, GlassPopoverTrigger, GlassPopoverPopup, GlassSwitch } from "@moerat/liquid-glass/react";',
    noteTitle: "Positioning a popover",
    noteParagraphs: [
      'To open a settings panel below its button, set `side` to `"bottom"`. In the example below, `align` lines up the end of the panel with the end of the button. If there isn’t enough room below, the panel flips to the other side.',
      "To cover the button with the panel, use `replaceTrigger`. This also hides the arrow.",
      "Give the popup a name with `aria-label` or a visible `GlassPopoverTitle`. Press Escape or click outside the panel to close it.",
    ],
    exampleFile: "Preferences.tsx",
    exampleCode: `<GlassPopover open={open} onOpenChange={setOpen}>
  <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
  <GlassPopoverPopup side="bottom" align="end" aria-label="Settings">
    <GlassSwitch aria-label="Automatic updates" />
  </GlassPopoverPopup>
</GlassPopover>`,
  },
  "action-sheet": {
    importLine:
      'import { GlassActionSheet, GlassActionSheetTrigger, GlassActionSheetPopup, GlassActionSheetTitle, GlassActionSheetAction } from "@moerat/liquid-glass/react";',
    noteTitle: "Offering a choice of actions",
    noteParagraphs: [
      "When someone closes an unsent message, you might offer Save Draft and Delete Draft. Give the sheet a title or an accessible label that explains the choice, and put Cancel last.",
      "Choosing an action closes the sheet by default. To keep it open, set `closeOnClick={false}` on the action or call `event.preventDefault()` in its click handler.",
      "The sheet normally covers the viewport. To keep it inside a positioned scene, as in this preview, use `contained`.",
    ],
    exampleFile: "Draft.tsx",
    exampleCode: `<GlassActionSheetAction variant="destructive" onClick={deleteDraft}>
  Delete Draft
</GlassActionSheetAction>`,
  },
  button: {
    importLine: 'import { GlassButton, GlassGroup } from "@moerat/liquid-glass/react";',
    noteTitle: "Styling a toolbar button",
    noteParagraphs: [
      "Drag Cancel toward Save and release it. Buttons in a `GlassGroup` share a glass surface and merge when their edges come within `spacing` pixels (7.33 by default). Turn on `specular` and move your pointer across it to see the highlight follow you. Since `GlassButton` renders a native `<button>`, you can also tab to it to see its focus style.",
      "For a deeper tint, pick a color and select Strong. The `tint` value in the usage example already includes the opacity.",
      "To fit a button into a compact toolbar, adjust `--lg-button-height`, `--lg-button-padding` and `--lg-button-radius`. The glass follows the new shape. The CSS below makes a 32-pixel-tall pill.",
    ],
    exampleFile: "styles.css",
    exampleCode: `.toolbar-btn {
  --lg-button-height: 32px;
  --lg-button-padding: 14px;
  --lg-button-radius: 999px;
}`,
  },
  switch: {
    importLine: 'import { GlassSwitch } from "@moerat/liquid-glass/react";',
    noteTitle: "Connecting a switch to a setting",
    noteParagraphs: [
      "If your app already stores a setting, pass it to `checked` and update it in `onCheckedChange`. If you only need to set the initial position, use `defaultChecked` and let the switch handle changes.",
      "Hold the thumb and drag it slowly. It lifts into a lens that magnifies the track, then springs back when you let go.",
      "The example uses `tint` to turn the track blue when the switch is on. To choose both colors in CSS, set `--lg-switch-off` and `--lg-switch-on`.",
    ],
    exampleFile: "SettingsRow.tsx",
    exampleCode: `const [enabled, setEnabled] = useState(true);

<GlassSwitch
  checked={enabled}
  onCheckedChange={setEnabled}
  tint="#0088ff"
  aria-label="Enable refraction"
/>`,
  },
  slider: {
    importLine: 'import { GlassSlider } from "@moerat/liquid-glass/react";',
    noteTitle: "Step size and drag weight",
    noteParagraphs: [
      "Try changing Step from Continuous to 10. Now the slider snaps to multiples of 10, so one step takes the volume from 40 to 50. Add `ticks` to mark each stop on the track.",
      "For finer control, use `step={0}`. Drag quickly to see the thumb stretch into a lens, then pull past either end to feel it spring back.",
      "Weight controls how closely the thumb follows your drag. Auto uses the standard spring for touch and mouse input. Try `weight={0}` for direct movement or `weight={1.5}` for a heavier feel. The value updates immediately. A quick flick can carry it farther on release.",
      "You can style the empty and filled parts of the track separately with `--lg-slider-track` and `--lg-slider-fill`.",
    ],
    exampleFile: "VolumeSlider.tsx",
    exampleCode: `const [level, setLevel] = useState(40);

<GlassSlider
  value={level}
  onValueChange={setLevel}
  step={10}
  ticks
  aria-label="Volume"
/>`,
  },
  segmented: {
    importLine: 'import { GlassSegmented, GlassSegmentedItem } from "@moerat/liquid-glass/react";',
    noteTitle: "Choosing between radio buttons and tabs",
    noteParagraphs: [
      'Use `kind="radio"` when you’re choosing a value, like the time period for a report. Use `kind="tabs"` when each option opens a different view.',
      "Drag from Week to Month to see the selected pill stretch across the options. You can also change the selection with the arrow keys, `Home` and `End`. The control sets the appropriate roles and updates `aria-checked` for radio buttons or `aria-selected` for tabs.",
    ],
    exampleFile: "PeriodPicker.tsx",
    exampleCode: `const [period, setPeriod] = useState("week");

<GlassSegmented kind="radio" value={period} onValueChange={setPeriod} aria-label="Period">
  <GlassSegmentedItem value="day">Day</GlassSegmentedItem>
  <GlassSegmentedItem value="week">Week</GlassSegmentedItem>
  <GlassSegmentedItem value="month">Month</GlassSegmentedItem>
</GlassSegmented>`,
  },
  toolbar: {
    importLine:
      'import { GlassToolbar, GlassToolbarButton, GlassToolbarSpacer } from "@moerat/liquid-glass/react";',
    noteTitle: "Grouping toolbar buttons",
    noteParagraphs: [
      "Back and Forward belong together, so place them next to each other in `GlassToolbar`. They’ll share one glass pill. Add a `GlassToolbarSpacer` before Share to give it a separate pill that moves with the group.",
      'A flexible spacer pushes Share to the far end of the toolbar. Try `sizing="fixed"` to leave just a small gap. For a tool palette along the side of an editor, set `orientation="vertical"`.',
    ],
    exampleFile: "EditorBar.tsx",
    exampleCode: `<GlassToolbar orientation="horizontal" style={{ width: 320 }}>
  <GlassToolbarButton aria-label="Back">{back}</GlassToolbarButton>
  <GlassToolbarButton aria-label="Forward">{forward}</GlassToolbarButton>
  <GlassToolbarSpacer sizing="flexible" />
  <GlassToolbarButton aria-label="Share">{share}</GlassToolbarButton>
</GlassToolbar>`,
  },
  "tab-bar": {
    importLine: 'import { GlassTabBar, GlassTab } from "@moerat/liquid-glass/react";',
    noteTitle: "Collapsing the tab bar on scroll",
    noteParagraphs: [
      "To give a feed more room as you scroll down, enable `minimizeOnScroll`. Scroll up or tap the selected tab to expand the bar again.",
      "By default, the bar watches the window. If your feed scrolls inside a panel, pass that element to `scrollTarget`. To control when the bar collapses yourself, use `minimized` and `onMinimizedChange`.",
      "`GlassTabBar` sizes the tabs automatically and stretches when you drag past either end. To adjust the fit and highlight the active tab, set `--lg-tab-width`, `--lg-tab-icon-size` and `--lg-tab-selected-color` in CSS.",
    ],
    exampleFile: "styles.css",
    exampleCode: `.app-tabbar {
  --lg-tab-width: 96px;
  --lg-tab-icon-size: 24px;
  --lg-tab-selected-color: #0088ff;
}`,
  },
  menu: {
    importLine:
      'import { GlassMenu, GlassMenuTrigger, GlassMenuPopup, GlassMenuItem, GlassMenuHeading, GlassMenuSeparator } from "@moerat/liquid-glass/react";',
    noteTitle: "Adding a submenu",
    noteParagraphs: [
      'Open the three-dot menu and choose Sort By. The sorting options open over the main menu. To show them beside the row, set `presentation="side"` on `GlassMenuSubmenu`. You can group related commands with `GlassMenuActions`.',
      "Use the arrow keys or start typing an item’s name, then press Enter or Space to choose it. Escape takes you back one level. If you want people to make several choices in a row, set `closeOnSelect={false}`.",
      "The preview shows what you picked and leaves your files and clipboard alone. The example below attaches a context menu to a canvas. You can open it with a long press or Shift+F10.",
    ],
    exampleFile: "ContextArea.tsx",
    exampleCode: `<GlassContextMenu>
  <GlassContextMenuTrigger>{canvas}</GlassContextMenuTrigger>
  <GlassMenuPopup>
    <GlassMenuHeading>Actions</GlassMenuHeading>
    <GlassMenuItem onSelect={duplicate}>Duplicate</GlassMenuItem>
    <GlassMenuSeparator />
    <GlassMenuItem destructive onSelect={remove}>Delete</GlassMenuItem>
  </GlassMenuPopup>
</GlassContextMenu>`,
  },
  select: {
    importLine:
      'import { GlassSelect, GlassSelectTrigger, GlassSelectPopup, GlassSelectOption, GlassSelectGroup, GlassSelectLabel, GlassSelectSeparator } from "@moerat/liquid-glass/react";',
    noteTitle: "Showing the selected option",
    noteParagraphs: [
      "Choose Apple in the example below and its `icon` appears next to the name on the button. When you reopen `GlassSelect`, the button expands into a list with Apple right where you clicked. That’s the default behavior with `alignItemWithTrigger={true}`.",
      "To keep the button visible and open the list beside it, set `alignItemWithTrigger={false}`. The button acts as a combobox and the popup as its listbox.",
      "For longer lists, group options under labels and separate the groups with a divider. The edges of the list show when there’s more to scroll through. Add a `description` for extra context or mark an unavailable option as `disabled`.",
      'In a form, use `name` to identify the submitted value and `required` to mark the field as required. Use `invalid` or `aria-invalid` to flag an error. You can also disable the whole control with `disabled` or use `size="sm"` for a smaller button.',
    ],
    exampleFile: "FruitPicker.tsx",
    exampleCode: `<GlassSelect placeholder="Select a fruit" value={fruit} onValueChange={setFruit} name="fruit" required>
  <GlassSelectTrigger aria-label="Fruit" size="default" />
  <GlassSelectPopup alignItemWithTrigger>
    <GlassSelectGroup>
      <GlassSelectLabel>Fruits</GlassSelectLabel>
      <GlassSelectOption value="apple" icon={appleIcon}>Apple</GlassSelectOption>
      <GlassSelectOption value="banana" icon={bananaIcon}>Banana</GlassSelectOption>
      <GlassSelectOption value="blueberry" disabled>Blueberry</GlassSelectOption>
    </GlassSelectGroup>
    <GlassSelectSeparator />
    <GlassSelectGroup>
      <GlassSelectLabel>Vegetables</GlassSelectLabel>
      <GlassSelectOption value="carrot" icon={carrotIcon}>Carrot</GlassSelectOption>
    </GlassSelectGroup>
  </GlassSelectPopup>
</GlassSelect>`,
  },
  dialog: {
    importLine:
      'import { GlassDialog, GlassDialogTrigger, GlassDialogPopup, GlassDialogTitle, GlassDialogDescription, GlassDialogActions, GlassDialogAction, GlassDialogClose } from "@moerat/liquid-glass/react";',
    noteTitle: "Asking whether to save a draft",
    noteParagraphs: [
      "When someone closes a message they haven’t sent, use `GlassDialog` to ask if they want to save it. In the example below, OK calls `saveDraft`. Cancel closes the dialog and leaves the message alone.",
      "Open the alert and press `Tab` or `Shift+Tab`. Focus moves between the buttons and stays inside the dialog. Press `Escape` or click the backdrop to close it. Focus returns to Show alert.",
      "If you need an explicit choice, set `dismissible={false}` on `GlassDialog`. Escape and backdrop clicks will no longer close the dialog, so keep a Cancel button available.",
      "`GlassDialogTitle` and `GlassDialogDescription` give screen readers the question and its context. The dialog sets `aria-labelledby` and `aria-describedby` for you.",
      "Try closing the alert while it’s still opening. The glass and its contents share one spring animation, so they reverse direction together. The lower corners curve around the buttons.",
    ],
    exampleFile: "DraftAlert.tsx",
    exampleCode: `<GlassDialog role="alertdialog">
  <GlassDialogTrigger>Show alert</GlassDialogTrigger>
  <GlassDialogPopup>
    <GlassDialogTitle>Save this message as a draft?</GlassDialogTitle>
    <GlassDialogDescription>
      This message has not been sent and contains unsaved changes. You can save it as a draft to
      work on later.
    </GlassDialogDescription>
    <GlassDialogActions>
      <GlassDialogClose>Cancel</GlassDialogClose>
      <GlassDialogAction variant="primary" onClick={saveDraft}>
        OK
      </GlassDialogAction>
    </GlassDialogActions>
  </GlassDialogPopup>
</GlassDialog>`,
  },
  callout: {
    importLine: 'import { GlassButton, GlassCallout } from "@moerat/liquid-glass/react";',
    noteTitle: "Pointing a callout at a button",
    noteParagraphs: [
      "Try changing Side from Above to Right. The tip moves from the bottom of the callout to its left edge so it keeps pointing at Info.",
      "To get the same behavior, use the button’s ref to store its DOM element and pass that element to `pointAt`. `GlassCallout` tracks the button’s position and adjusts the tip whenever the layout changes.",
    ],
    exampleFile: "HelpCallout.tsx",
    exampleCode: `const [anchor, setAnchor] = useState<HTMLElement | null>(null);
const [open, setOpen] = useState(true);

<GlassButton ref={setAnchor} onClick={() => setOpen((v) => !v)}>Info</GlassButton>
{open && <GlassCallout pointAt={anchor} radius={22}>{copy}</GlassCallout>}`,
  },
  search: {
    importLine: 'import { GlassSearchField } from "@moerat/liquid-glass/react";',
    noteTitle: "Fitting search into a narrow header",
    noteParagraphs: [
      "Turn on Folded in the preview, then click the search icon. The button expands into a full search field. Add `expandable` to `GlassSearchField` to get the same behavior in your header.",
      "Type a few letters and press `Escape` to clear the query. Press it again while the field is empty to fold it back into a button.",
    ],
    exampleFile: "SearchHeader.tsx",
    exampleCode: `const [query, setQuery] = useState("");

<GlassSearchField
  value={query}
  onValueChange={setQuery}
  placeholder="Search"
  expandable
/>`,
  },
  composer: {
    importLine: 'import { GlassComposer, GlassNotice } from "@moerat/liquid-glass/react";',
    noteTitle: "Showing a notice after sending a message",
    noteParagraphs: [
      "When you press `Enter` or click the send button, `GlassComposer` passes the message text to `onSend`. You can change the button’s tint with `--lg-send`.",
      "In the example below, `onSend` uses that text to show a temporary `GlassNotice`. The Undo button calls your `undo` handler. When someone dismisses the notice, `onDismiss` calls `clear` to remove it.",
    ],
    exampleFile: "MessageBar.tsx",
    exampleCode: `<GlassComposer
  placeholder="Message"
  onSend={(text) => setToast(\`Sent "\${text}"\`)}
/>
{toast && (
  <GlassNotice action={{ label: "Undo", onClick: undo }} onDismiss={clear}>
    {toast}
  </GlassNotice>
)}`,
  },
};
