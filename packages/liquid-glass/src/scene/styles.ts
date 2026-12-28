import { TONE_FADE_S } from "../core/tone";

/**
 * The library's only CSS, injected once per document.
 *
 * Three parts:
 * - Machinery (unlayered): canvas placement, isolation and the invisible iOS helpers. Apps have
 *   no reason to restyle these, and an app rule that did (a layered `canvas { position: ... }`
 *   reset) would break drawing, so they stay out of any layer.
 * - Component defaults. Every selector weighs exactly one attribute, (0,1,0), or (0,1,1) with a
 *   pseudo-element: the rest of it sits in `:where()`. That beats an element reset such as
 *   `button { padding: 0 }` or `* { margin: 0 }`, and ties with a utility or app class, which
 *   wins by coming later.
 * - Invariants, `!important` and always in `@layer liquid-glass`, described below.
 *
 * Where the defaults go depends on how the page uses cascade layers, read from its stylesheets
 * and read again when one is added, removed or finishes loading:
 * - The page declares `liquid-glass` itself (for example `@layer reset, liquid-glass, app;`):
 *   defaults and invariants go in that layer, and the sheet goes last so the page's declaration
 *   comes first and keeps the place it chose.
 * - The page declares other layers (Tailwind v4's `@layer theme, base, components, utilities;`):
 *   the sheet goes first and declares `@layer reset, theme, base, liquid-glass;`, so a reset in
 *   `reset`, `theme` or `base` sits below the defaults and every later layer, such as
 *   `components` and `utilities`, above them.
 * - No layers (Tailwind v3, a plain reset, bare HTML): the sheet goes first, with the defaults
 *   unlayered. An unlayered reset would beat any layer, so the defaults meet it on specificity.
 * The look can also be tuned with the `--lg-*` custom properties read below, set anywhere up the
 * tree.
 *
 * Glass whose tone flipped against the app's appearance (small regular glass over light content
 * in dark mode, clear glass over a photo in light mode) gives its own text the tone's color
 * (`--lg-label-light`, `--lg-label-dark`). The color was chosen for the app's appearance and no longer reads, so it is
 * `!important` (a `button { color: inherit }` reset would otherwise keep it); descendants with a
 * color of their own keep it, and the variables, `adaptive: false` or `[data-lg-tone]` rules
 * are the ways to change it.
 *
 * The tab bar owns its tabs' measure: their icons are drawn at `--lg-tab-icon-size` and the
 * selected tab takes `--lg-tab-selected-color` (system blue by default), `!important` too, so an app's `.icon { width }`
 * or `button { color: inherit }` can't shrink or bleach them; the variables are the way to change
 * them.
 *
 * Hidden labels (`[data-lg-labels]`, where the worker draws the text in the glass) must win over
 * any app `color`, so they are `!important`. Important declarations reverse the layer order:
 * important rules in an earlier layer beat important rules in later layers and unlayered ones,
 * and any important rule beats normal ones, so only an inline `!important` style or an important
 * rule in an earlier layer can show those labels again.
 */

export const rateClass = "lg-rate";
export const rateMarkClass = "lg-rate-mark";
export const padClass = "lg-pad";
export const padScrollerClass = "lg-pad-scroller";

/** These scrollers only supply input. They never move a page anchor. */
export function internalScroll(event: Event): boolean {
  const target = event.target;
  return target instanceof Element && target.classList.contains(padScrollerClass);
}
export const tripwireClass = "lg-tripwire";
export const freshClass = "lg-fresh";

const machineryCss = `
[data-lg-canvas]{position:absolute;display:block;z-index:-1;pointer-events:none;margin:0;padding:0;border:0;max-width:none;max-height:none;background:none}
/* Promoting the 1×1 placeholder can leave the first glass frame blurry on iOS. */
@supports (-webkit-touch-callout:none){[data-lg-canvas]:where(:not([width="1"][height="1"])){will-change:transform}}
[data-lg-surface]{isolation:isolate}
.${rateClass}{position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none}
.${rateMarkClass}{position:absolute;top:0;left:0;width:1px;height:1px;pointer-events:none;background:color-mix(in srgb,currentColor 1%,transparent);animation:lg-rate 1s linear infinite}
@keyframes lg-rate{to{transform:translateX(1px)}}
.${freshClass}{position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none;animation:lg-scroll-fresh linear both;animation-timeline:scroll(root)}
@keyframes lg-scroll-fresh{from,to{outline-color:transparent}}
.${tripwireClass}{position:absolute;left:0;width:1px;pointer-events:none;opacity:0;contain:strict}
.${padClass}{position:absolute;inset:0;z-index:1;overflow:hidden;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.${padScrollerClass}{position:absolute;top:0;left:0;transform-origin:0 0;overflow:scroll;overscroll-behavior:contain;touch-action:pan-x pan-y;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.${padScrollerClass}::-webkit-scrollbar{display:none}
.${padScrollerClass}>*{visibility:hidden}
`;

export const componentCss = `
[data-lg-button]{position:relative;-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--lg-button-gap,4px);box-sizing:border-box;min-height:var(--lg-button-height,28px);padding:0 var(--lg-button-padding,10px);margin:0;border:0;border-radius:var(--lg-button-radius,999px);background:none;color:inherit;font:inherit;line-height:1.2;white-space:nowrap;cursor:pointer;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
[data-lg-button-face]{display:inline-flex;align-items:inherit;justify-content:inherit;gap:inherit;min-width:0}
[data-lg-button]:where(:disabled){cursor:default;opacity:var(--lg-disabled-opacity,.45)}
@keyframes lg-enter{from{opacity:0;transform:translateY(-12px) scale(.93)}}
@media (prefers-reduced-motion:no-preference){
 :where([data-lg-scene]) [data-lg-enter]:where(:not([data-lg-entered],[data-lg-fallback])){opacity:.001}
 [data-lg-enter]:where([data-lg-entered],[data-lg-fallback]){animation:lg-enter 360ms cubic-bezier(.2,.8,.2,1)}
}
[data-lg-field],[data-lg-notice]{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-width:0;min-height:46px;padding:5px 6px 5px 16px;border-radius:999px}
[data-lg-field]>:where(svg){opacity:.7;flex:none}
[data-lg-expand]{padding-left:5px}
[data-lg-expand=false]{pointer-events:none}
[data-lg-expand=false]>:where(button){pointer-events:auto}
[data-lg-expand=false]>:where(input){opacity:0}
[data-lg-expand=false]:where([data-lg-fallback]){clip-path:circle(23px at 23px 50%)}
[data-lg-field=search]{position:relative}
[data-lg-search-ring]{
  position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;
  stroke:#007aff;opacity:0
}
[data-lg-search-ring]>:where(path:first-child){filter:blur(1.25px)}
[data-lg-search-ring]>:where(path:nth-child(2)){filter:blur(.65px)}
:where([data-lg-field]:has(>input:focus-visible))>[data-lg-search-ring]{opacity:1}
/* Without the renderer the field is a circular CSS capsule. */
:where([data-lg-fallback])>[data-lg-search-ring]{
  border-radius:inherit;outline:2px solid #007aff;box-shadow:0 0 3px 3px rgb(0 122 255 / .4)
}
:where([data-lg-fallback])>[data-lg-search-ring]>:where(path){display:none}
/* Keep native outlines for custom focus styles and high contrast. */
[data-lg-field]:where(:has(>[data-lg-search-ring]):has(>input:focus-visible)){outline:var(--lg-focus-ring,none)}
@container style(--lg-focus-ring){
  [data-lg-search-ring]{display:none}
}
@media (forced-colors:active){
  [data-lg-search-ring]{display:none}
  [data-lg-field=search]:where(:has(>input:focus-visible)){outline:2px solid Highlight}
}
@media (prefers-reduced-motion:no-preference){
 [data-lg-expand=true]>:where(input){transition:opacity 140ms ease-out 90ms}
 [data-lg-search-ring]{transition:opacity 140ms ease-out}
 [data-lg-search-ring]>:where(path:first-child){opacity:0;transition:opacity 140ms ease-out}
 :where([data-lg-field]:has(>input:focus-visible))>[data-lg-search-ring]{transition:opacity 180ms ease-out}
 :where([data-lg-field]:has(>input:focus-visible))>[data-lg-search-ring]>:where(path:first-child){opacity:.32;transition:opacity 200ms ease-out 40ms}
}
[data-lg-field]>:where(input){-webkit-appearance:none;appearance:none;min-width:0;flex:1;background:transparent;border:0;padding:0;outline:none;color:inherit;font:inherit;font-size:16px;line-height:1.4}
[data-lg-field]>:where(input)::placeholder{color:currentColor;opacity:.65}
[data-lg-field]>:where(input)::-webkit-search-cancel-button{appearance:none}
[data-lg-field=composer]:where(:has(input:focus-visible)),[data-lg-field]>:where(button:focus-visible),[data-lg-notice]>:where(button:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:2px}
[data-lg-field]>:where(button),[data-lg-notice]>:where(button){-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:36px;min-height:36px;border:none;border-radius:999px;padding:0 6px;color:inherit;font:inherit;font-weight:600;background:none;cursor:pointer;touch-action:manipulation}
:where([data-lg-field])>[data-lg-send]{background:var(--lg-send,#007aff);color:white}
[data-lg-field]>:where(button:disabled),[data-lg-notice]>:where(button:disabled){opacity:.45;cursor:default}
[data-lg-field]>:where(button:active:not(:disabled)),[data-lg-notice]>:where(button:active:not(:disabled)){opacity:.7}
[data-lg-notice]{border-radius:22px;font-size:14px}
[data-lg-notice]>:where(output){flex:1;overflow-wrap:anywhere}
[data-lg-button-ring]{position:absolute;inset:0;border-radius:inherit;pointer-events:none}
[data-lg-button]:where(:focus-visible){outline:none}
:where([data-lg-button]:focus-visible)>[data-lg-button-ring]{outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:2px}
[data-lg-segmented]{--_lg-selection:var(--lg-segment-selected-color,#0091ff);display:inline-flex;align-items:stretch;box-sizing:border-box;padding:var(--lg-segmented-padding,2px);border-radius:var(--lg-segmented-radius,999px);-webkit-tap-highlight-color:transparent;touch-action:pan-y}
[data-lg-segment]{-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--lg-segment-gap,6px);flex:1 1 0;min-width:0;min-height:var(--lg-segment-height,28px);box-sizing:border-box;padding:0 var(--lg-segment-padding,9px);margin:0;border:0;border-radius:999px;background:none;color:inherit;font:inherit;cursor:pointer;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;outline-offset:-3px}
[data-lg-segment]:where(:disabled){cursor:default;opacity:var(--lg-disabled-opacity,.45)}
:where([data-lg-segmented]:active) [data-lg-segment]:where(:focus),[data-lg-segment]:where(:focus:not(:focus-visible)){outline:none}
@media(hover:hover) and (pointer:fine){
  :where([data-lg-fallback]) [data-lg-segment]{transition:background-color 160ms ease-out}
  :where([data-lg-fallback]) [data-lg-segment]:where(:hover:not(:disabled,[data-selected])){background-color:rgb(0 0 0 / .05)}
  :where([data-lg-fallback][data-lg-appearance=dark]) [data-lg-segment]:where(:hover:not(:disabled,[data-selected])){background-color:rgb(255 255 255 / .08)}
}
[data-lg-switch]{
  -webkit-appearance:none;appearance:none;position:relative;display:inline-block;flex:none;box-sizing:border-box;
  width:var(--lg-switch-width,63px);height:var(--lg-switch-height,28px);padding:0;margin:0;border:0;border-radius:999px;
  background:none;cursor:pointer;vertical-align:middle;
  -webkit-tap-highlight-color:transparent
}
[data-lg-switch]:where(:has(>[data-lg-appearance=dark])){color-scheme:dark}
[data-lg-switch]:where(:has(>[data-lg-appearance=light])){color-scheme:light}
[data-lg-switch-track]{
  position:absolute;inset:0;border-radius:inherit;pointer-events:none;
  background:var(--lg-switch-off,light-dark(#e9e9ea,#59595e));
  --_lg-r:min(31.25%,calc(var(--lg-switch-height,28px) / 2))
}
[data-lg-switch-track=on]{background:var(--lg-switch-on,light-dark(#34c759,#30d158))}
:where([data-lg-switch]:not([data-lg-on]))>[data-lg-switch-track=on]{opacity:0}
[data-lg-switch]:where(:disabled){opacity:var(--lg-disabled-opacity,.5);cursor:default}
[data-lg-switch]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:2px}
/* The iOS canvas stays put. The accessible knob moves independently above it. */
[data-lg-thumb-stage]{position:absolute;inset:0;pointer-events:none}
:where([data-lg-switch])>[data-lg-thumb-stage]{inset:var(--lg-switch-inset,2px)}
[data-lg-switch-thumb]{
  position:absolute;top:50%;transform:translateY(-50%);inset-inline-start:var(--lg-switch-inset,2px);
  width:var(--lg-switch-thumb-width,37px);height:calc(100% - 2 * var(--lg-switch-inset,2px));
  border-radius:999px;pointer-events:none
}
[data-lg-thumb-face]{position:absolute;inset:0;border-radius:inherit;background:#fff;box-shadow:var(--lg-thumb-shadow,0 1px 2px rgb(0 0 0 / .1),0 3px 12px rgb(0 0 0 / .1));pointer-events:none}
:where([data-lg-thumb-stage])+[data-lg-switch-thumb]{top:var(--lg-switch-inset,2px);transform:none}
:where([data-lg-switch-thumb])>[data-lg-thumb-face]{background:none;box-shadow:var(--lg-thumb-shadow,0 1px 4px rgb(0 0 0 / .1))}
:where([data-lg-switch-thumb])>[data-lg-thumb-face]::before{
  content:"";position:absolute;inset:0;border-radius:inherit;background:var(--lg-switch-thumb,#fff);
  --_lg-r:31.25%
}
@supports (clip-path:shape(from 0 0,hline to 100%,vline to 100%,close)){
  :where([data-lg-switch-thumb])>[data-lg-thumb-face]::before{border-radius:0}
}
/* A circular end eases into a longer, continuous shoulder over 1.6 radii.
   Clip the paint only, leaving the raised lens, shadow and hit area intact. */
[data-lg-switch-track],:where([data-lg-switch-thumb])>[data-lg-thumb-face]::before{
  --_lg-a:calc(.105 * var(--_lg-r));--_lg-b:calc(.293 * var(--_lg-r));
  --_lg-c:calc(.544 * var(--_lg-r));--_lg-d:calc(.75 * var(--_lg-r));--_lg-e:calc(1.6 * var(--_lg-r));
  clip-path:shape(from 0 50%,
    curve to var(--_lg-b) 14.65% with 0 36.74% / var(--_lg-a) 24%,
    curve to var(--_lg-e) 0 with var(--_lg-c) 2.1% / var(--_lg-d) 0,
    hline to calc(100% - var(--_lg-e)),
    curve to calc(100% - var(--_lg-b)) 14.65% with calc(100% - var(--_lg-d)) 0 / calc(100% - var(--_lg-c)) 2.1%,
    curve to 100% 50% with calc(100% - var(--_lg-a)) 24% / 100% 36.74%,
    curve to calc(100% - var(--_lg-b)) 85.35% with 100% 63.26% / calc(100% - var(--_lg-a)) 76%,
    curve to calc(100% - var(--_lg-e)) 100% with calc(100% - var(--_lg-c)) 97.9% / calc(100% - var(--_lg-d)) 100%,
    hline to var(--_lg-e),
    curve to var(--_lg-b) 85.35% with var(--_lg-d) 100% / var(--_lg-c) 97.9%,
    curve to 0 50% with var(--_lg-a) 76% / 0 63.26%, close)
}
[data-lg-slider]{
  --_lg-half:calc(var(--lg-slider-thumb-width,37px) / 2);
  --_lg-progress:var(--_lg-position,var(--lg-slider-fraction));
  --_lg-pull:0px;
  position:relative;display:block;box-sizing:border-box;min-width:80px;height:var(--lg-slider-height,44px);
  -webkit-tap-highlight-color:transparent;touch-action:pan-y;-webkit-user-select:none;user-select:none
}
[data-lg-slider]:where(:has([data-lg-slider-rail]>[data-lg-appearance=dark])){color-scheme:dark}
[data-lg-slider]:where(:has([data-lg-slider-rail]>[data-lg-appearance=light])){color-scheme:light}
[data-lg-slider]:where([data-disabled]){opacity:var(--lg-disabled-opacity,.5)}
[data-lg-slider-track]{
  position:absolute;inset-inline:calc(.77 * var(--_lg-pull) - .365 * max(var(--_lg-pull),-1 * var(--_lg-pull))) calc(-.77 * var(--_lg-pull) - .365 * max(var(--_lg-pull),-1 * var(--_lg-pull)));top:0;bottom:0;
  height:calc(var(--lg-slider-track-height,6px) * var(--_lg-thickness,1));margin-block:auto;border-radius:999px;
  background:var(--lg-slider-track,light-dark(#00000019,#ffffff19));overflow:hidden;pointer-events:none
}
[data-lg-slider-fill]{
  /* Follow the centre of the thumb, easing into a completely empty or full track at the ends. */
  --_lg-end:calc(var(--_lg-half) * min(1,var(--_lg-progress) * 50,(1 - var(--_lg-progress)) * 50));
  width:calc(var(--_lg-end) + (100% - 2 * var(--_lg-end)) * var(--_lg-progress));
  height:100%;background:var(--lg-slider-fill,light-dark(#0088ff,#0091ff));border-radius:inherit
}
[data-lg-slider-rail]{position:absolute;top:0;bottom:0;inset-inline:var(--_lg-half);pointer-events:none}
[data-lg-slider-thumb]{
  position:absolute;top:0;bottom:0;inset-inline-start:calc(100% * var(--_lg-progress) + 1.135 * var(--_lg-pull));
  width:var(--lg-slider-thumb-width,37px);height:var(--lg-slider-thumb-height,24px);margin-block:auto;
  margin-inline-start:calc(-1 * var(--_lg-half));border-radius:999px;pointer-events:auto
}
:where([data-lg-slider-rail])>[data-lg-thumb-stage]{inset-inline:calc(-1 * var(--_lg-half));height:var(--lg-slider-thumb-height,24px);margin-block:auto}
:where([data-lg-thumb-stage])+[data-lg-slider-thumb]{inset-inline-start:0}
:where([data-lg-slider]:has([data-lg-thumb-stage])) [data-lg-slider-fill]{width:100%;transform-origin:left}
[data-lg-slider-fill]:where(:dir(rtl)){transform-origin:right}
:where([data-lg-slider-thumb])>[data-lg-thumb-face]{
  background:var(--lg-slider-thumb,#fff);
  box-shadow:var(--lg-thumb-shadow,0 1px 10px rgb(0 0 0 / .15))
}
[data-lg-slider-ticks]{position:absolute;inset-inline:calc(var(--_lg-half) - 1px);top:calc(50% + 7px);display:flex;justify-content:space-between;pointer-events:none}
[data-lg-slider-ticks]>:where(span){width:2px;height:2px;border-radius:50%;background:currentColor;opacity:.5}
[data-lg-slider-thumb]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:2px}
[data-lg-toolbar]{display:inline-flex;align-items:center;gap:var(--lg-toolbar-gap,4px);box-sizing:border-box;padding:var(--lg-toolbar-padding,3px);border-radius:999px;--icon-size:14px}
[data-lg-toolbar]:where([data-orientation=vertical]){flex-direction:column}
[data-lg-toolbar-item]{-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;min-width:var(--lg-toolbar-item-size,22px);height:var(--lg-toolbar-item-size,22px);padding:0 var(--lg-toolbar-item-padding,0px);margin:0;border:0;border-radius:999px;background:none;color:inherit;font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;outline-offset:-2px}
[data-lg-toolbar-item]:where([aria-pressed=true]){background:color-mix(in srgb,currentColor 12%,transparent)}
[data-lg-toolbar-item]>:where(svg){width:14px;height:14px}
[data-lg-toolbar-item]:where(:disabled){cursor:default;opacity:var(--lg-disabled-opacity,.45)}
[data-lg-toolbar-spacer]{flex:1 0 var(--lg-toolbar-space,8px);align-self:stretch;pointer-events:none}
[data-lg-toolbar-spacer]:where([data-sizing=fixed]){flex-grow:0}
[data-lg-toolbar-separator]{flex:none;align-self:stretch;width:1px;margin:5px 2px;background:currentColor;opacity:.14}
[data-lg-morph]{position:relative;display:inline-flex;align-items:center;justify-content:center;isolation:isolate}
[data-lg-piece]{display:flex;flex:none;position:relative}
[data-lg-piece]:where(:first-of-type){z-index:1}
[data-lg-button]:where([data-lg-press]),[data-lg-piece]:where(:has([data-lg-press])){z-index:2}
[data-lg-button]:where([data-lg-press=held]),[data-lg-piece]:where(:has([data-lg-press=held])){z-index:3}
[data-lg-pages]{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:8px 14px;box-sizing:border-box;border-radius:999px;cursor:pointer;touch-action:pan-y;user-select:none;-webkit-tap-highlight-color:transparent}
[data-lg-pages]:where([aria-disabled=true]){opacity:var(--lg-disabled-opacity,.45);cursor:default}
[data-lg-pages]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:3px}
[data-lg-dots]{display:flex;align-items:center;pointer-events:none}
[data-lg-dot]{display:grid;place-items:center;width:var(--lg-page-pitch,15.5px);height:16px}
[data-lg-dot]::after{content:"";width:7.5px;height:7.5px;background:currentColor;border-radius:50%;opacity:.32}
[data-lg-dot]:where([data-edge])::after{transform:scale(.62)}
[data-lg-dot]:where([data-selected])::after{opacity:1;transform:scale(1.12);background:var(--lg-page-active,currentColor)}
@media(prefers-reduced-motion:no-preference){
 [data-lg-dot]::after{transition:transform 180ms ease-out,opacity 150ms ease-out}
 [data-lg-dot]:where([data-selected])::after{transition-duration:150ms,15.625ms}
 :where([data-lg-pages][data-lg-scrubbing]) [data-lg-dots]{transform:scale(1.05)}
 [data-lg-dots]{transition:transform 250ms linear(0,0.0401,0.1313,0.2431,0.3577,0.4656,0.562,0.6452,0.7154,0.7736,0.821,0.8594,0.89,0.9144,0.9336,0.9487,0.9605,0.9696,0.9767,0.9822,1)}
 /* Only the CSS fallback resizes during motion. The renderer folds the glass and icons together. */
 [data-lg-tabbar]:where([data-lg-fallback][data-minimizable]){transition:width 320ms cubic-bezier(.2,.82,.22,1)}
 @keyframes lg-tab-reveal{0%,10%{opacity:0;transform:scale(.55)}to{opacity:1;transform:scale(1)}}
 :where([data-lg-tabbar][data-expanding]) [data-lg-tab-label],:where([data-lg-tabbar][data-expanding] [data-lg-tab]:not([data-selected]))>[data-lg-tab-icon]{animation:lg-tab-reveal 160ms ease-out}
 :where([data-lg-tabbar][data-lg-fallback][data-minimizable] [data-selected])>[data-lg-tab-icon]{transition:transform 180ms cubic-bezier(.2,.82,.22,1)}
 :where([data-lg-tabbar][data-lg-fallback][data-minimized]) [data-lg-tab-label]{transition:opacity 90ms ease-out}
}
:where([data-lg-tabbar][data-minimized]) [data-lg-tab-label]{opacity:0}
:where([data-lg-tabbar][data-minimized]) [data-lg-tab-icon]{transform:translateY(calc((12px + var(--lg-tab-gap,1px))/2))}
:where([data-lg-tabbar][data-lg-ink]) [data-lg-tab-icon]{transform:translateX(var(--_lg-tab-start,0px));will-change:transform}
[data-lg-tabbar]{--_lg-selection:var(--lg-tab-selected-color,#0091ff);--lg-segmented-padding:4px;padding-inline:8px;--lg-segment-height:54px;--lg-segment-padding:2px;--lg-segment-gap:0px;width:calc(var(--lg-tab-count,5) * var(--lg-tab-width,86px) + 16px);max-width:100%;font-size:10px;font-weight:600;letter-spacing:.01em}
[data-lg-tab]{flex:1 1 0;min-width:0;flex-direction:column;gap:var(--lg-tab-gap,1px);padding-top:1px}
:where([data-lg-segmented][data-lg-fallback]) [data-lg-segment]:where([data-selected]){background:rgb(0 0 0 / .075)}
:where([data-lg-segmented][data-lg-fallback][data-lg-appearance=dark]) [data-lg-segment]:where([data-selected]){background:rgb(0 0 0 / .34)}
[data-lg-tab-icon]{display:inline-flex;align-items:center;justify-content:center;flex:none;width:var(--lg-tab-icon-size,28px);height:var(--lg-tab-icon-size,28px);--icon-size:var(--lg-tab-icon-size,28px)}
[data-lg-tab-icon]>:where(img){border-radius:50%;object-fit:cover}
[data-lg-tab-label]{max-width:100%;overflow:hidden;text-overflow:ellipsis;line-height:12px;white-space:nowrap}
/* Reserve the compact icon's column as the other tabs grow out beside it. */
:where([data-lg-tabbar][data-expanding]) [data-lg-tab]{padding-inline:0}
:where([data-lg-tabbar][data-expanding]) [data-lg-tab]:where([data-selected]){min-width:min(40px,100%)}
:where([data-lg-tabbar][data-expanding]) [data-lg-tab-label]{transform-origin:center top;max-width:max(100%,40px);text-overflow:clip}
:where([data-lg-tabbar][data-expanding]) [data-lg-tab-icon]{transform-origin:center bottom}
[data-lg-menu-popup]{
  display:flex;flex-direction:column;box-sizing:border-box;width:var(--lg-menu-width,256px);max-width:calc(100vw - 16px);
  outline:none;font:var(--lg-menu-font,400 17px/22px -apple-system,BlinkMacSystemFont,"Inter Variable",system-ui,sans-serif);
  letter-spacing:-.025em;-webkit-font-smoothing:antialiased;transform-origin:top center;
  -webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none
}
[data-lg-menu-clip]{position:relative;z-index:1;display:flex;flex-direction:column;min-height:0;border-radius:inherit;opacity:var(--lg-menu-content,1)}
/* Keep the drop visible even if the worker is still producing its first frame. */
:where([data-lg-menu-popup]:not([data-lg-entered],[data-lg-fallback]))>[data-lg-menu-clip]{
  background:light-dark(rgb(250 250 252 / .9),rgb(43 43 45 / .9))
}
[data-lg-menu-content]{
  position:relative;box-sizing:border-box;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:none;
  padding:var(--lg-menu-padding,6px);border-radius:inherit;
  /* Rows at the panel's top and bottom edge round concentric with it: its radius less its inset. */
  --_lg-edge:max(var(--lg-menu-row-radius,13px),calc(var(--lg-menu-radius,32px) - var(--lg-menu-padding,6px)))
}
[data-lg-menu-content]::-webkit-scrollbar{display:none}
[data-lg-menu-content]:where(:has(>[data-lg-menu-heading]:first-child)){padding-block-start:14px}
[data-lg-menu-active]{background:var(--lg-row-tint,color-mix(in srgb,currentColor 8%,transparent))}
[data-lg-menu-item]:where([data-lg-menu-current]){background:color-mix(in srgb,currentColor 8%,transparent)}
[data-lg-menu-popup]:where([data-lg-menu-covered]){scale:.96875}
:where([data-lg-menu-covered])>[data-lg-menu-clip]{opacity:.5}
[data-lg-stack-source]{opacity:0}
[data-lg-menu-face]{display:inline-flex;align-items:center;justify-content:center;gap:inherit;opacity:var(--lg-menu-icon,1);transform:var(--lg-menu-icon-transform,none)}
[data-lg-button]:where([data-lg-hidden][data-lg-face-proxied]){opacity:0}
:where([data-lg-face-proxied])>[data-lg-button-face]{visibility:hidden}
[data-lg-menu-face-proxy]{position:absolute;z-index:0;box-sizing:border-box;display:inline-flex;align-items:center;white-space:nowrap;pointer-events:none;transform-origin:center}
:where([data-lg-menu-face-proxy])>[data-lg-menu-face]{opacity:1;transform:none}
[data-lg-menu-item]{
  display:flex;position:relative;align-items:center;gap:14px;min-height:var(--lg-menu-row,44px);
  box-sizing:border-box;padding:5px 16px;padding-inline-start:38px;border-radius:var(--lg-menu-row-radius,13px);
  color:inherit;text-decoration:none;cursor:default;outline:none;touch-action:manipulation
}
:where([data-lg-menu-content])>[data-lg-menu-item]:where(:first-child),:where([data-lg-menu-content]>[data-lg-menu-submenu]:first-child)>[data-lg-menu-item]{border-start-start-radius:var(--_lg-edge);border-start-end-radius:var(--_lg-edge)}
:where([data-lg-menu-content])>[data-lg-menu-item]:where(:last-child),:where([data-lg-menu-content]>[data-lg-menu-submenu]:last-child)>[data-lg-menu-item]{border-end-start-radius:var(--_lg-edge);border-end-end-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-menu-actions]:first-child)>[data-lg-menu-item]:where(:first-child){border-start-start-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-menu-actions]:first-child)>[data-lg-menu-item]:where(:last-child){border-start-end-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-menu-actions]:last-child)>[data-lg-menu-item]:where(:first-child){border-end-start-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-menu-actions]:last-child)>[data-lg-menu-item]:where(:last-child){border-end-end-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-select-group]:first-child)>[data-lg-menu-item]:where(:first-child){border-start-start-radius:var(--_lg-edge);border-start-end-radius:var(--_lg-edge)}
:where([data-lg-menu-content]>[data-lg-select-group]:last-child)>[data-lg-menu-item]:where(:last-child){border-end-start-radius:var(--_lg-edge);border-end-end-radius:var(--_lg-edge)}
[data-lg-menu-item]:where([aria-disabled=true]){opacity:var(--lg-disabled-opacity,.32)}
:where([data-lg-menu-popup]:not([data-lg-pointer])>[data-lg-menu-clip]>[data-lg-menu-content]) [data-lg-menu-item]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:-3px}
:where([data-lg-menu-popup][data-lg-pointer]) [data-lg-menu-item]:where(:focus){outline:none}
[data-lg-menu-item]:where(:active:not([aria-disabled=true])){background:color-mix(in srgb,currentColor 10%,transparent)}
[data-lg-menu-destructive]{color:var(--lg-menu-destructive,light-dark(#bd1525,#ff9098))}
[data-lg-menu-icon]{display:inline-flex;width:22px;height:22px;align-items:center;justify-content:center;flex:none}
[data-lg-menu-icon]>:where(svg){width:100%;height:100%}
[data-lg-menu-label]{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-lg-menu-subtitle]{display:block;overflow:hidden;text-overflow:ellipsis;font-size:13px;line-height:18px;opacity:.76}
[data-lg-menu-item]:where(:has([data-lg-menu-subtitle])){min-height:61px}
[data-lg-menu-detail]{flex:none;text-align:end;font-size:14px;opacity:.72}
[data-lg-menu-check],[data-lg-menu-chevron]{flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
[data-lg-menu-check]{position:absolute;inset-inline-start:12px}
[data-lg-menu-chevron]{width:16px;height:16px}
:where([data-lg-menu-subtrigger]:dir(rtl)) [data-lg-menu-chevron]{transform:scaleX(-1)}
[data-lg-menu-heading]{padding:9px 38px 11px;font-size:13px;line-height:18px;font-weight:500;opacity:.73}
[data-lg-menu-separator]{height:1px;margin:10px 18px;background:currentColor;opacity:.12;transform:scaleY(.75)}
[data-lg-menu-actions]{display:flex;align-items:stretch}
:where([data-lg-menu-actions])>[data-lg-menu-item]{flex:1;min-width:0;flex-direction:column;justify-content:center;gap:5px;min-height:58px;padding:4px 1px;font-size:12px;font-weight:550;line-height:16px}
/* A choice in the strip is marked by the tile it sits on: there is no room beside it for a check. */
:where([data-lg-menu-actions])>[data-lg-menu-item]:where([aria-checked=true]){background:color-mix(in srgb,currentColor 7%,transparent)}
:where([data-lg-menu-actions]) [data-lg-menu-check]{display:none}
:where([data-lg-menu-actions]) [data-lg-menu-label]{flex:none;max-width:100%}
:where([data-lg-menu-actions]) [data-lg-menu-icon]{width:24px;height:24px}
[data-lg-menu-back]{padding-inline-start:24px;font-weight:550;min-height:50px}
:where([data-lg-menu-stacked]) [data-lg-menu-chevron]{animation:lg-turn .28s cubic-bezier(.2,.8,.2,1)}
@keyframes lg-turn{from{transform:rotate(-90deg)}}
@media (prefers-reduced-motion:no-preference){
  [data-lg-menu-item]{transition:background-color .1s ease-out}
  [data-lg-menu-active]{transition-duration:45ms}
}
@media (prefers-reduced-motion:reduce){:where([data-lg-menu-stacked]) [data-lg-menu-chevron]{animation:none}}
[data-lg-select-trigger]{justify-content:flex-start;min-width:var(--lg-select-width,180px);min-height:var(--lg-select-height,36px);padding-inline:14px 10px;text-align:start}
[data-lg-select-trigger]:where(:not([data-lg-menu-face-proxy])){position:relative}
[data-lg-select-ring]{transition:box-shadow 140ms ease}
[data-lg-select-trigger]:where([data-size=sm]){min-height:var(--lg-select-height-sm,30px);padding-inline:11px 8px;font-size:13px}
:where([data-lg-select-trigger][data-invalid])>[data-lg-select-ring],[data-lg-menu-face-proxy]:where([data-lg-select-trigger][data-invalid]){box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--lg-invalid,light-dark(#ff3b30,#ff453a)) calc(var(--_lg-ring,1)*100%),transparent),0 0 0 3px color-mix(in srgb,var(--lg-invalid,light-dark(#ff3b30,#ff453a)) calc(var(--_lg-ring,1)*18%),transparent)}
:where([data-lg-select-trigger][data-invalid]:focus-visible)>[data-lg-button-ring]{outline-color:var(--lg-invalid,light-dark(#ff3b30,#ff453a))}
:where([data-lg-select-trigger][data-invalid]) [data-lg-select-chevron]{color:var(--lg-invalid,light-dark(#ff3b30,#ff453a));opacity:.92}
:where([data-lg-select-trigger])>[data-lg-button-face]{flex:1}
:where([data-lg-select-trigger]) [data-lg-menu-face]{flex:1;min-width:0;justify-content:space-between;gap:10px}
[data-lg-select-value]{display:inline-flex;align-items:center;gap:8px;min-width:0;flex:1}
[data-lg-select-text]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-lg-select-icon]{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;opacity:.88}
:where([data-lg-select-trigger][data-size=sm]) [data-lg-select-icon]{width:14px;height:14px}
[data-lg-select-icon]>:where(svg),[data-lg-select-value]>:where(svg){width:100%;height:100%;flex:none}
[data-lg-select-value]>:where(svg){width:16px;height:16px}
:where([data-lg-select-trigger][data-placeholder]) [data-lg-select-value]{opacity:var(--lg-select-placeholder-opacity,.62)}
[data-lg-select-chevron],[data-lg-select-check]{flex:none;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}
[data-lg-select-chevron]{width:14px;height:14px;stroke-width:2.4;opacity:.72}
:where([data-lg-select-trigger][data-size=sm]) [data-lg-select-chevron]{width:13px;height:13px}
[data-lg-select-popup]{width:max-content;min-width:var(--lg-anchor-width,0px);font-size:15px;line-height:20px}
:where([data-lg-select-popup]) [data-lg-menu-content]:where(:has(>[data-lg-select-group]:first-child>[data-lg-select-label]:first-child)){padding-block-start:8px}
[data-lg-select-label]{padding:6px 14px 4px;font-size:12px;line-height:16px}
[data-lg-select-option]{gap:10px;min-height:var(--lg-select-row,36px);padding-block:4px;padding-inline:14px 12px}
:where([data-lg-select-option])>[data-lg-menu-icon]{width:16px;height:16px;opacity:.88}
:where([data-lg-select-option])>[data-lg-menu-label]{display:flex;flex-direction:column;gap:1px}
[data-lg-select-option-title]{display:inline-flex;align-items:center;gap:8px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-lg-select-option-title]>:where(svg){width:16px;height:16px;flex:none}
[data-lg-select-option]:where(:has([data-lg-menu-subtitle])){min-height:54px;padding-block:7px}
[data-lg-select-check]{width:16px;height:16px;stroke-width:2.4}
:where([data-lg-select-popup]) [data-lg-menu-separator]{margin:6px 14px}
[data-lg-menu-content]:where([data-scroll-top]:not([data-scroll-bottom])){mask-image:linear-gradient(to bottom,transparent,black 24px);-webkit-mask-image:linear-gradient(to bottom,transparent,black 24px)}
[data-lg-menu-content]:where([data-scroll-bottom]:not([data-scroll-top])){mask-image:linear-gradient(to top,transparent,black 24px);-webkit-mask-image:linear-gradient(to top,transparent,black 24px)}
[data-lg-menu-content]:where([data-scroll-top][data-scroll-bottom]){mask-image:linear-gradient(to bottom,transparent,black 24px,black calc(100% - 24px),transparent);-webkit-mask-image:linear-gradient(to bottom,transparent,black 24px,black calc(100% - 24px),transparent)}
[data-lg-scroll-cue]{position:absolute;inset-inline:0;z-index:2;height:20px;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:.62;transition:opacity 120ms ease}
[data-lg-scroll-cue=up]{top:2px}
[data-lg-scroll-cue=down]{bottom:2px}
[data-lg-scroll-cue]:where(:hover){opacity:1}
[data-lg-scroll-cue]>:where(svg){width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
[data-lg-dialog-overlay]{position:fixed;inset:0;z-index:45;display:grid;place-items:center;padding:16px;box-sizing:border-box}
[data-lg-popover]{max-width:calc(100vw - 16px);outline:none;box-sizing:border-box;font:var(--lg-popover-font,400 16px/1.35 -apple-system,BlinkMacSystemFont,"Inter Variable",system-ui,sans-serif)}
[data-lg-popover-clip]{border-radius:inherit}
[data-lg-popover-scroll]{overflow:auto;overscroll-behavior:contain;border-radius:inherit}
[data-lg-popover-content]{overflow:clip;padding:var(--lg-popover-padding,18px);display:flex;flex-direction:column;gap:12px}
:where([data-lg-popover]:not([data-lg-entered],[data-lg-fallback]))>[data-lg-popover-clip]{background:light-dark(rgb(250 250 252 / .9),rgb(36 36 40 / .9))}
[data-lg-popover-source]{pointer-events:none;opacity:var(--_lg-source-opacity,0)}
[data-lg-popover]{--_lg-dialog-sec:rgb(128 128 128 / .18);--_lg-dialog-sec-hover:rgb(128 128 128 / .25);--_lg-dialog-sec-active:rgb(128 128 128 / .32)}
[data-lg-dialog-overlay]:where([data-placement=bottom]){align-items:end;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);padding-bottom:max(16px,env(safe-area-inset-bottom));overflow:hidden}
[data-lg-dialog-overlay]:where([data-contained]){position:absolute}
[data-lg-dialog-backdrop]{position:absolute;inset:0;z-index:0}
[data-lg-dialog-backdrop]:where([data-dim]){background:var(--lg-dialog-backdrop,light-dark(rgb(0 0 0 / .2),rgb(0 0 0 / .48)))}
[data-lg-dialog-popup]{
  position:relative;z-index:1;box-sizing:border-box;
  width:min(var(--lg-dialog-width,300px),calc(100% - 8px));max-width:100%;
  outline:none;text-align:start;
  font:var(--lg-dialog-font,400 14.5px/20px -apple-system,BlinkMacSystemFont,"SF Pro Text","Inter Variable",system-ui,sans-serif);
  letter-spacing:-.014em;-webkit-font-smoothing:antialiased;
  --_lg-dialog-sec:rgb(0 0 0 / .09);--_lg-dialog-sec-hover:rgb(0 0 0 / .135);--_lg-dialog-sec-active:rgb(0 0 0 / .17)
}
[data-lg-dialog-popup]:where([data-lg-tone=dark],[data-lg-appearance=dark]:not([data-lg-tone])){
  --_lg-dialog-sec:rgb(255 255 255 / .14);--_lg-dialog-sec-hover:rgb(255 255 255 / .2);--_lg-dialog-sec-active:rgb(255 255 255 / .24)
}
[data-lg-dialog-content]{
  position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;
  padding:var(--lg-dialog-padding,20px 14px 14px);border-radius:inherit
}
:where([data-lg-dialog-popup]:not([data-lg-entered],[data-lg-fallback]))>[data-lg-dialog-content]{
  background:light-dark(rgb(250 250 252 / .9),rgb(36 36 40 / .9))
}
[data-lg-dialog-title]{
  margin:0;padding-inline:8px;font-size:17px;line-height:22px;font-weight:680;letter-spacing:-.022em;text-wrap:balance
}
[data-lg-dialog-description]{
  margin:8px 0 0;padding-inline:8px;font-size:14.5px;line-height:20px;font-weight:400;opacity:.84;text-wrap:pretty
}
[data-lg-dialog-actions]{
  display:flex;align-items:stretch;gap:10px;margin-top:20px
}
[data-lg-dialog-actions]:where([data-direction=vertical]){flex-direction:column;gap:8px}
[data-lg-dialog-action]{
  -webkit-appearance:none;appearance:none;flex:1 1 0;min-width:0;min-height:var(--lg-dialog-action-height,42px);
  padding:0 16px;margin:0;border:0;border-radius:999px;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  font-family:inherit;font-size:16px;line-height:20px;font-weight:550;letter-spacing:-.018em;white-space:nowrap;cursor:pointer;
  -webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation;
  background:var(--lg-dialog-action-bg,var(--_lg-dialog-sec));color:inherit;
  transition:background-color 140ms ease,filter 140ms ease
}
[data-lg-dialog-action=primary]{
  background:var(--lg-dialog-action-bg,var(--lg-dialog-primary,#0088ff));color:#fff;font-weight:580
}
[data-lg-dialog-action=destructive]{
  background:var(--lg-dialog-action-bg,var(--lg-dialog-destructive,light-dark(#ff3b30,#ff453a)));color:#fff;font-weight:580
}
[data-lg-action-sheet]{max-height:100%;display:flex;flex-direction:column;--lg-dialog-padding:10px;--lg-dialog-action-height:48px}
:where([data-lg-action-sheet])>[data-lg-dialog-content]{overflow:auto;overscroll-behavior:contain;gap:7px;text-align:center}
:where([data-lg-action-sheet]) [data-lg-dialog-title]{margin:8px 0 4px;font-size:15px}
:where([data-lg-action-sheet]) [data-lg-dialog-description]{margin:0 0 8px}
[data-lg-sheet-action]{flex:none;white-space:normal;padding-block:10px}
[data-lg-sheet-action=destructive]{color:var(--lg-dialog-destructive,light-dark(#d82321,#ff6961));background:var(--lg-dialog-action-bg,var(--_lg-dialog-sec))}
[data-lg-sheet-action=cancel]{margin-top:7px;font-weight:680}
@media (hover:hover) and (pointer:fine){
  [data-lg-dialog-action=secondary]:where(:hover:not(:disabled)){background:var(--_lg-dialog-sec-hover)}
  [data-lg-dialog-action=primary]:where(:hover:not(:disabled)),[data-lg-dialog-action=destructive]:where(:hover:not(:disabled)){filter:brightness(1.06)}
}
[data-lg-flex],[data-lg-menu-item],[data-lg-dialog-action],[data-lg-toolbar-item],[data-lg-field]>:where(button),[data-lg-notice]>:where(button){--_lg-action-transform:none;transform:var(--_lg-action-transform,none)}
[data-lg-dialog-action]:where(:active:not(:disabled)){transition-duration:80ms}
[data-lg-dialog-action=secondary]:where(:active:not(:disabled)){background:var(--_lg-dialog-sec-active)}
[data-lg-dialog-action]:where(:disabled){cursor:default;opacity:var(--lg-disabled-opacity,.45)}
[data-lg-dialog-action]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:2px}
@media (prefers-reduced-motion:reduce){[data-lg-dialog-action]{transition:none}}
[data-lg-color-picker]{position:relative;display:inline-block;width:var(--lg-color-wheel-size,240px);height:var(--lg-color-wheel-size,240px);-webkit-tap-highlight-color:transparent}
[data-lg-color-picker]:where([data-disabled]){opacity:var(--lg-disabled-opacity,.45);pointer-events:none}
[data-lg-color-wheel-colors],[data-lg-color-wheel]{position:absolute;inset:0;border-radius:50%}
[data-lg-color-wheel-colors]{background:radial-gradient(closest-side,#fff,rgb(255 255 255 / 0)),conic-gradient(from 90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00);box-shadow:0 10px 34px rgb(0 0 0 / .1)}
[data-lg-color-wheel]{cursor:crosshair;touch-action:none;-webkit-user-select:none;user-select:none;outline:none}
[data-lg-color-wheel]:where(:focus-visible){outline:var(--lg-focus-ring,2px solid Highlight);outline-offset:4px}
[data-lg-color-knob],[data-lg-color-point]{position:absolute;translate:-50% -50%;border-radius:50%;pointer-events:none}
[data-lg-color-knob]{width:14px;height:14px;background:var(--lg-color);box-shadow:0 0 0 2px #fff,0 1px 4px rgb(0 0 0 / .3)}
[data-lg-color-point]{width:6px;height:6px;background:var(--lg-color);box-shadow:0 0 0 1.5px rgb(255 255 255 / .95),0 0 0 2.5px rgb(0 0 0 / .16)}
/* After control resets so background:none on buttons cannot erase the fallback. */
[data-lg-fallback],:where([data-lg-group]:not([data-lg-entered])) [data-lg-button]{
  background-color:var(--lg-fallback-light,rgb(250 250 252 / .82));
  box-shadow:inset 0 0 0 1px rgb(255 255 255 / .4),0 1px 5px rgb(0 0 0 / .14);
  -webkit-backdrop-filter:blur(8px) saturate(1.3);backdrop-filter:blur(8px) saturate(1.3)
}
[data-lg-fallback]:where([inert]:is([data-lg-menu-popup],[data-lg-popover],[data-lg-dialog-popup])){
  box-shadow:inset 0 0 0 1px rgb(255 255 255 / .4)
}
[data-lg-fallback]:where([data-lg-tone=dark],[data-lg-appearance=dark]:not([data-lg-tone])),:where([data-lg-group][data-lg-appearance=dark]:not([data-lg-entered])) [data-lg-button]{
  background-color:var(--lg-fallback-dark,rgb(44 44 46 / .82))
}
/* Accessibility modes last, after the fallback, so their backgrounds win. */
@media (prefers-contrast:more),(prefers-reduced-transparency:reduce){
  [data-lg-menu-clip],[data-lg-dialog-content]{background:light-dark(white,#171719);color:light-dark(black,white)}
  [data-lg-menu-heading],[data-lg-menu-subtitle],[data-lg-menu-detail],[data-lg-select-value],[data-lg-select-chevron],[data-lg-dialog-description]{opacity:1}
  [data-lg-menu-active]{outline:2px solid currentColor;outline-offset:-2px}
}
@media (forced-colors:active){
  :where([data-lg-menu-popup],[data-lg-button],[data-lg-dialog-popup])>[data-lg-canvas]{visibility:hidden}
  [data-lg-menu-popup],[data-lg-button],[data-lg-dialog-popup],[data-lg-dialog-action]{background:Canvas;color:CanvasText;border:1px solid CanvasText}
  [data-lg-dialog-action=primary]{background:Highlight;color:HighlightText}
  [data-lg-button]:where([data-lg-hidden]){opacity:0}
  [data-lg-menu-item]:where(:focus){forced-color-adjust:none;background:Highlight;color:HighlightText;outline:none}
  [data-lg-menu-item]:where([aria-disabled=true]){color:GrayText;opacity:1}
  [data-lg-select-value],[data-lg-select-chevron]{opacity:1}
}
`;

const invariantsCss = `
[data-lg-labels],[data-lg-labels] *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}
[data-lg-labels] svg,[data-lg-labels] svg *{fill:transparent!important;stroke:transparent!important}
[data-lg-labels] :is(img,picture,video){opacity:0!important}
/* Keep the DOM thumb visible while there is no lens to replace it. */
:where(:not([data-lg-entered],[data-lg-thumb-stage][data-lg-entered]+*)>[data-lg-thumb-face]){opacity:1!important}
/* Over a page's own rule for every button: without it the browser takes a sideways drag. */
[data-lg-switch]{touch-action:pan-y!important}
[data-lg-absorbed]{opacity:0!important}
[data-lg-segmented]:is([data-lg-native-labels],[data-lg-fallback],[data-lg-ink]) [data-lg-segment][data-selected]{color:var(--_lg-selection)!important}
[data-lg-tab-icon]>:is(svg,img){width:100%!important;height:100%!important;max-width:none!important}
[data-lg-surface][data-lg-appearance=dark][data-lg-tone=light]:not([data-lg-labels]){color:var(--lg-label-light,#000)!important}
[data-lg-surface][data-lg-appearance=light][data-lg-tone=dark]:not([data-lg-labels]){color:var(--lg-label-dark,#fff)!important}
[data-lg-surface][data-lg-fading]:not([data-lg-labels],[data-lg-lifted]){transition:color ${TONE_FADE_S}s cubic-bezier(.45,0,.55,1)!important}
`;

const layer = "liquid-glass";
const layered = `@layer ${layer}{\n${componentCss}\n${invariantsCss}\n}`;

/** How the page's own stylesheets use cascade layers, and so where the library's CSS goes. */
type Cascade = "explicit-layer" | "layered" | "unlayered";

const sheets: Record<Cascade, string> = {
  "explicit-layer": `${machineryCss}\n${layered}`,
  layered: `${machineryCss}\n@layer reset,theme,base,${layer};\n${layered}`,
  // The invariants stay layered so an app's unlayered `!important`, such as Tailwind v3's
  // `!text-red-500`, can't show hidden labels. The page has no layer of its own to outrank them.
  unlayered: `${machineryCss}\n${componentCss}\n@layer ${layer}{\n${invariantsCss}\n}`,
};

const injected = new WeakSet<Document>();

export function injectStyles(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (!doc || injected.has(doc)) return;
  const host = doc.head ?? doc.documentElement;
  if (!host) return;
  injected.add(doc);
  const style = doc.createElement("style");
  style.setAttribute("data-lg-styles", "");
  let cascade: Cascade | undefined;
  const sync = () => {
    const next = pageCascade(doc, style.sheet);
    if (next !== cascade) style.textContent = sheets[next];
    // A layer's priority is fixed where it is first declared. The page's own `liquid-glass`
    // declaration must come before ours; otherwise ours must come before any page layer.
    if (next === "explicit-layer") {
      if (cascade !== next) host.append(style);
    } else if (host.firstChild !== style) host.prepend(style);
    cascade = next;
  };
  const watch = (node: Node) => {
    if (isStylesheetLink(node) && !node.sheet) node.addEventListener("load", sync, { once: true });
  };
  sync();
  for (const node of host.children) watch(node);
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer) return;
  const ownsSheet = (node: Node) =>
    node !== style && (node.nodeName.toLowerCase() === "style" || isStylesheetLink(node));
  new Observer((records) => {
    let changed = false;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!ownsSheet(node)) continue;
        changed = true;
        watch(node);
      }
      for (const node of record.removedNodes) if (ownsSheet(node)) changed = true;
    }
    if (changed) sync();
  }).observe(host, { childList: true });
}

function isStylesheetLink(node: Node): node is HTMLLinkElement {
  return (
    node.nodeName.toLowerCase() === "link" &&
    "rel" in node &&
    typeof node.rel === "string" &&
    node.rel.toLowerCase().split(/\s+/).includes("stylesheet")
  );
}

/** Reads every stylesheet the page can, other than `own`, for cascade layer declarations. */
function pageCascade(doc: Document, own: CSSStyleSheet | null): Cascade {
  const view = doc.defaultView ?? globalThis;
  const is = <T>(rule: CSSRule, type: { prototype: T } | undefined): rule is CSSRule & T =>
    typeof type === "function" && rule instanceof type;
  const ours = (name: string) => name === layer || name.startsWith(`${layer}.`);
  const seen = new Set<CSSStyleSheet>();
  let anyLayer = false;
  const visitSheet = (sheet: CSSStyleSheet | null): boolean => {
    if (!sheet || sheet === own || seen.has(sheet)) return false;
    seen.add(sheet);
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return false; // A cross-origin sheet can't be read.
    }
    return visitRules(rules);
  };
  // True once a rule declares `liquid-glass`. Any other layer declaration only sets `anyLayer`.
  const visitRules = (rules: CSSRuleList): boolean => {
    for (const rule of rules) {
      let names: readonly string[] = [];
      if (is(rule, view.CSSLayerStatementRule)) names = Array.from(rule.nameList);
      else if (is(rule, view.CSSLayerBlockRule)) names = [rule.name];
      else if (is(rule, view.CSSImportRule)) {
        if (rule.layerName !== null) names = [rule.layerName];
        if (visitSheet(rule.styleSheet)) return true;
      } else if (is(rule, view.CSSConditionRule) && visitRules(rule.cssRules)) return true;
      if (names.length > 0) anyLayer = true;
      if (names.some(ours)) return true;
    }
    return false;
  };
  for (const sheet of doc.styleSheets) if (visitSheet(sheet)) return "explicit-layer";
  return anyLayer ? "layered" : "unlayered";
}
