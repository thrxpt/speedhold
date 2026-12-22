const EDITABLE_SELECTOR = 'input, textarea, select, [role="textbox"]';
const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export interface EditableNodeLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly getAttribute?: (name: string) => string | null;
  readonly matches?: (selector: string) => boolean;
  readonly closest?: (selector: string) => unknown;
}

export interface KeyEventTargetLike {
  readonly target?: EventTarget | EditableNodeLike | null;
  readonly composedPath?: () => ReadonlyArray<EventTarget | EditableNodeLike>;
}

function matchesEditableControl(node: EditableNodeLike): boolean {
  if (typeof node.tagName === "string" && EDITABLE_TAGS.has(node.tagName.toUpperCase())) {
    return true;
  }
  if (
    typeof node.getAttribute === "function" &&
    node.getAttribute("role")?.trim().toLowerCase() === "textbox"
  ) {
    return true;
  }
  if (typeof node.matches === "function" && node.matches(EDITABLE_SELECTOR)) {
    return true;
  }
  if (typeof node.closest === "function" && node.closest(EDITABLE_SELECTOR) !== null) {
    return true;
  }
  return false;
}

export function isEditableTarget(event: KeyEventTargetLike): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const candidates = path.length > 0 ? path : event.target ? [event.target] : [];

  let contentEditableBlocked = false;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;

    const node = candidate as EditableNodeLike;
    if (matchesEditableControl(node)) return true;

    if (!contentEditableBlocked) {
      if (node.isContentEditable === true) return true;
      if (node.isContentEditable === false) contentEditableBlocked = true;
    }
  }

  return false;
}
