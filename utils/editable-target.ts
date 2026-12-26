const EDITABLE_SELECTOR = 'input, textarea, select, [role="textbox"]';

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

function isEditableTagName(tagName: string): boolean {
  switch (tagName) {
    case "INPUT":
    case "TEXTAREA":
    case "SELECT":
    case "input":
    case "textarea":
    case "select":
      return true;
    default: {
      const length = tagName.length;
      if (length !== 5 && length !== 6 && length !== 8) return false;
      const upper = tagName.toUpperCase();
      return upper === "INPUT" || upper === "TEXTAREA" || upper === "SELECT";
    }
  }
}

function isTextboxRole(role: string | null): boolean {
  if (!role) return false;
  if (role === "textbox") return true;
  return role.trim().toLowerCase() === "textbox";
}

function matchesEditableControlDirect(node: EditableNodeLike): boolean {
  const tagName = node.tagName;
  const hasTagName = typeof tagName === "string";
  if (hasTagName && isEditableTagName(tagName)) {
    return true;
  }

  const hasGetAttribute = typeof node.getAttribute === "function";
  if (hasGetAttribute && isTextboxRole(node.getAttribute("role"))) {
    return true;
  }

  if ((!hasTagName || !hasGetAttribute) && typeof node.matches === "function") {
    return node.matches(EDITABLE_SELECTOR);
  }

  return false;
}

export function isEditableTarget(event: KeyEventTargetLike): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : undefined;
  if (path && path.length > 0) {
    let contentEditableBlocked = false;
    for (let i = 0; i < path.length; i++) {
      const candidate = path[i];
      if (!candidate || typeof candidate !== "object") continue;

      const node = candidate as EditableNodeLike;
      if (!contentEditableBlocked) {
        const isContentEditable = node.isContentEditable;
        if (isContentEditable === true) return true;
        if (isContentEditable === false) contentEditableBlocked = true;
      }

      if (matchesEditableControlDirect(node)) return true;
    }

    return false;
  }

  const target = event.target;
  if (!target || typeof target !== "object") return false;

  const node = target as EditableNodeLike;
  if (node.isContentEditable === true) return true;
  if (matchesEditableControlDirect(node)) return true;

  return typeof node.closest === "function" && node.closest(EDITABLE_SELECTOR) !== null;
}
