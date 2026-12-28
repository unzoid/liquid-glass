import { Children, createContext, isValidElement, useContext, useId, useMemo } from "react";
import type { ComponentPropsWithRef, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { GlassButton, useActionPress } from "./button";
import type { GlassButtonProps } from "./button";
import { chain, useControllable, useMergedRef } from "./hooks";
import { GlassMenu, GlassMenuSeparator, MenuPopup, useMenu, useMenuFaceHost } from "./menu";
import type { GlassMenuPopupProps } from "./menu";

/**
 * A select is a menu whose rows are options: it opens from its trigger on the same glass, with the
 * same drop, and the trigger shows the chosen option. It is the menu's machinery with a listbox's
 * roles, so placement, keyboard, typeahead and dismissal behave the same in both.
 */

export type SelectSize = "sm" | "default";

interface OptionMeta {
  readonly label: ReactNode;
  readonly icon?: ReactNode;
}

interface SelectContext {
  readonly value: string | null;
  readonly choose: (value: string) => void;
  readonly placeholder: ReactNode;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly required: boolean;
  /** The chosen option's label and icon, found in the select's children whether or not it is open. */
  readonly selected: OptionMeta | null;
}

const Context = createContext<SelectContext | null>(null);
const useSelect = (part: string) => {
  const context = useContext(Context);
  if (!context) throw new Error(`${part} must be inside a GlassSelect.`);
  return context;
};

export interface GlassSelectProps {
  /** The chosen option's value, controlled. */
  value?: string | null;
  /** The option chosen at first when uncontrolled. Default: none (the placeholder shows). */
  defaultValue?: string | null;
  /** Called when the user chooses an option. */
  onValueChange?: (value: string) => void;
  /** Controlled visibility of the options. */
  open?: boolean;
  /** Initial visibility when uncontrolled. Default: false. */
  defaultOpen?: boolean;
  /** Called when the user opens or closes the options. */
  onOpenChange?: (open: boolean) => void;
  /** What the trigger shows while nothing is chosen. A trigger's own `placeholder` wins. */
  placeholder?: ReactNode;
  /** The trigger can't be pressed. Default: false. */
  disabled?: boolean;
  /** Marks the select invalid (`aria-invalid`). Default: false. */
  invalid?: boolean;
  /** Marks the field required on the trigger and hidden input. Default: false. */
  required?: boolean;
  /** Submit the chosen value with a form under this name. */
  name?: string;
  /** HTML `autocomplete` attribute forwarded to the hidden form input. */
  autoComplete?: string;
  /** Associates the hidden form input with a form element by id. */
  form?: string;
  children?: ReactNode;
}

/**
 * A select: a `GlassSelectTrigger` showing the chosen option and a `GlassSelectPopup` of
 * `GlassSelectOption`s. Like `GlassMenu`, it renders no element of its own (only a hidden input
 * when it has a `name`).
 */
export function GlassSelect({
  value: valueProp,
  defaultValue = null,
  onValueChange,
  open,
  defaultOpen,
  onOpenChange,
  placeholder,
  disabled = false,
  invalid = false,
  required = false,
  name,
  autoComplete,
  form,
  children,
}: GlassSelectProps) {
  const [value, setValue] = useControllable<string | null>(valueProp, defaultValue, (next) => {
    if (next !== null) onValueChange?.(next);
  });
  const selected = useMemo<OptionMeta | null>(() => {
    if (value === null) return null;
    return optionMeta(children, value) ?? { label: value };
  }, [children, value]);
  const context = useMemo<SelectContext>(
    () => ({ value, choose: setValue, placeholder, disabled, invalid, required, selected }),
    [value, setValue, placeholder, disabled, invalid, required, selected],
  );
  return (
    <GlassMenu
      open={disabled && open === undefined ? false : open}
      defaultOpen={disabled ? false : defaultOpen}
      onOpenChange={(next) => {
        if (disabled && next) return;
        onOpenChange?.(next);
      }}
    >
      <Context value={context}>
        {children}
        {name !== undefined && (
          <input
            type="hidden"
            name={name}
            value={value ?? ""}
            disabled={disabled || undefined}
            required={required || undefined}
            autoComplete={autoComplete}
            form={form}
          />
        )}
      </Context>
    </GlassMenu>
  );
}

/** The label and icon of the option with `value` among `node`'s descendants, searched as elements. */
function optionMeta(node: ReactNode, value: string): OptionMeta | undefined {
  if (
    node == null ||
    typeof node === "boolean" ||
    typeof node === "string" ||
    typeof node === "number"
  )
    return undefined;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const found = optionMeta(node[i], value);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) {
    let found: OptionMeta | undefined;
    Children.forEach(node, (child) => {
      if (found === undefined) found = optionMeta(child, value);
    });
    return found;
  }
  if (
    node.type === GlassSelectTrigger ||
    node.type === GlassSelectLabel ||
    node.type === GlassSelectSeparator
  )
    return undefined;
  const props = node.props as Partial<GlassSelectOptionProps>;
  if (node.type === GlassSelectOption && props.value === value)
    return { label: props.children ?? props.textValue ?? value, icon: props.icon };
  return optionMeta(props.children, value);
}

export interface GlassSelectTriggerProps extends Omit<GlassButtonProps, "value"> {
  /** Moving highlights on the trigger. Defaults to false even when enabled on the scene. */
  specular?: boolean;
  /** What it shows while nothing is chosen. Default: the select's `placeholder`. */
  placeholder?: ReactNode;
  /** Trigger height and padding. Default: "default". */
  size?: SelectSize;
  /** Marks the trigger invalid (`aria-invalid`). Default: the select's `invalid`. */
  invalid?: boolean;
  /** Leading symbol shown while empty, or when the chosen option has no `icon`. */
  icon?: ReactNode;
}

/** The button that opens the options, showing the chosen one and a chevron. */
export function GlassSelectTrigger({
  placeholder,
  size = "default",
  invalid,
  icon,
  tint,
  specular = false,
  ref,
  onClick,
  onKeyDown,
  disabled,
  children,
  ...props
}: GlassSelectTriggerProps) {
  const menu = useMenu("GlassSelectTrigger");
  const faceHost = useMenuFaceHost();
  const select = useSelect("GlassSelectTrigger");
  const mergedRef = useMergedRef<HTMLButtonElement>(
    menu.trigger as React.RefObject<HTMLButtonElement | null>,
    ref,
  );
  const empty = select.value === null;
  const isDisabled = disabled ?? select.disabled;
  const ariaInvalidProp = props["aria-invalid"];
  const ariaInvalid =
    ariaInvalidProp !== undefined && ariaInvalidProp !== false && ariaInvalidProp !== "false";
  const isInvalid = invalid ?? (select.invalid || ariaInvalid);
  const shownIcon = empty ? icon : (select.selected?.icon ?? icon);
  const shownLabel = empty ? (placeholder ?? select.placeholder) : select.selected?.label;
  const face = (
    <span data-lg-menu-face="">
      <span data-lg-select-value="">
        {children ?? (
          <>
            {shownIcon !== undefined && (
              <span data-lg-select-icon="" aria-hidden="true">
                {shownIcon}
              </span>
            )}
            <span data-lg-select-text="">{shownLabel}</span>
          </>
        )}
      </span>
      <svg data-lg-select-chevron="" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7.5 9.5L12 5L16.5 9.5M7.5 14.5L12 19L16.5 14.5" />
      </svg>
    </span>
  );
  return (
    <GlassButton
      {...props}
      ref={mergedRef}
      specular={specular}
      tint={tint ?? (isInvalid ? "rgb(255 59 48 / 0.1)" : undefined)}
      id={menu.triggerId}
      role="combobox"
      aria-haspopup="listbox"
      aria-expanded={menu.open}
      aria-controls={menu.open ? menu.popupId : undefined}
      aria-invalid={isInvalid || undefined}
      aria-required={props["aria-required"] ?? (select.required || undefined)}
      disabled={isDisabled}
      data-lg-select-trigger=""
      data-size={size}
      data-invalid={isInvalid ? "" : undefined}
      data-disabled={isDisabled ? "" : undefined}
      data-lg-menu-open={menu.open ? "" : undefined}
      data-lg-face-proxied={faceHost ? "" : undefined}
      data-placeholder={empty ? "" : undefined}
      onClick={chain((event: MouseEvent<HTMLButtonElement>) => {
        if (isDisabled || event.defaultPrevented) return;
        menu.setOpen(!menu.open, "selected");
      }, onClick)}
      onKeyDown={chain((event: KeyboardEvent<HTMLButtonElement>) => {
        if (isDisabled || event.defaultPrevented || menu.open) return;
        // Enter and Space press the button, which opens it.
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          menu.setOpen(true, "selected");
        }
      }, onKeyDown)}
    >
      {face}
      {faceHost && createPortal(face, faceHost)}
    </GlassButton>
  );
}

export interface GlassSelectPopupProps extends GlassMenuPopupProps {
  /**
   * Align the chosen option over the trigger and morph the trigger into the panel. When false, the
   * panel opens beside the trigger and leaves it visible. Default: true.
   */
  alignItemWithTrigger?: boolean;
}

/**
 * The options' panel: the menu's floating glass, grown out of the trigger. It is at least as wide
 * as the trigger, opens on the chosen option, and closes on a choice, Escape, Tab or a click
 * outside. Typing an option's first letters moves to it.
 */
export function GlassSelectPopup({
  radius = 28,
  alignItemWithTrigger = true,
  offset,
  ...props
}: GlassSelectPopupProps) {
  return (
    <MenuPopup
      data-lg-select-popup=""
      data-align-trigger={alignItemWithTrigger ? "true" : "false"}
      {...props}
      offset={offset ?? (alignItemWithTrigger ? 0 : 6)}
      radius={radius}
      role="listbox"
      alignItem={alignItemWithTrigger}
      keepTrigger={!alignItemWithTrigger}
    />
  );
}

export interface GlassSelectOptionProps extends Omit<
  ComponentPropsWithRef<"div">,
  "role" | "onSelect"
> {
  /** What choosing it sets the select's value to. */
  value: string;
  disabled?: boolean;
  /** The text typing an option's first letters matches. Default: its text. */
  textValue?: string;
  /** A symbol before the label, also shown in the trigger while this option is chosen. */
  icon?: ReactNode;
  /** A second line of supporting text beneath the label, shown in the list only. */
  description?: ReactNode;
}

/** One option: its label, optional icon and description, and a checkmark at the end while chosen. */
export function GlassSelectOption({
  value,
  disabled = false,
  textValue,
  icon,
  description,
  children,
  onClick,
  onKeyDown,
  ref,
  ...props
}: GlassSelectOptionProps) {
  const menu = useMenu("GlassSelectOption");
  const press = useActionPress(disabled, "row");
  const select = useSelect("GlassSelectOption");
  const selected = select.value === value;
  return (
    <div
      {...props}
      ref={ref}
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-lg-menu-item=""
      data-lg-select-option=""
      onPointerDown={(event) => {
        props.onPointerDown?.(event);
        press(event);
      }}
      data-lg-label={textValue ?? (typeof children === "string" ? children : undefined)}
      onClick={chain(
        (event: MouseEvent<HTMLDivElement>) => {
          if (disabled || event.defaultPrevented) return;
          select.choose(value);
          menu.closeAll();
        },
        disabled ? undefined : onClick,
      )}
      onKeyDown={chain(
        (event: KeyboardEvent<HTMLDivElement>) => {
          if (!event.defaultPrevented && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            event.currentTarget.click();
          }
        },
        disabled ? undefined : onKeyDown,
      )}
    >
      {icon !== undefined && (
        <span data-lg-menu-icon="" aria-hidden="true">
          {icon}
        </span>
      )}
      <span data-lg-menu-label="">
        <span data-lg-select-option-title="">{children}</span>
        {description != null && <span data-lg-menu-subtitle="">{description}</span>}
      </span>
      <svg data-lg-select-check="" viewBox="0 0 24 24" aria-hidden="true">
        {selected && <path d="M5 13L9.5 17.5L19 7" />}
      </svg>
    </div>
  );
}

const GroupLabel = createContext<string | undefined>(undefined);

export interface GlassSelectGroupProps extends Omit<ComponentPropsWithRef<"div">, "role"> {}

/** Options that belong together, named by the `GlassSelectLabel` inside it. */
export function GlassSelectGroup(props: GlassSelectGroupProps) {
  const id = useId();
  return (
    <GroupLabel value={id}>
      <div role="group" aria-labelledby={id} data-lg-select-group="" {...props} />
    </GroupLabel>
  );
}

export interface GlassSelectLabelProps extends ComponentPropsWithRef<"div"> {}

/** A small title over a group of options. */
export function GlassSelectLabel(props: GlassSelectLabelProps) {
  const id = useContext(GroupLabel);
  return (
    <div id={id} role="presentation" data-lg-menu-heading="" data-lg-select-label="" {...props} />
  );
}

/** A rule between groups of options. */
export const GlassSelectSeparator = GlassMenuSeparator;
export type GlassSelectSeparatorProps = ComponentPropsWithRef<"div">;
