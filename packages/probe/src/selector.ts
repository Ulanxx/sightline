// 生成稳定、语义化且易读的 CSS 选择器（优先 data-testid / id / aria-label）

function escapeIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/([^\w-])/g, "\\$1");
}

function isStableClass(cls: string): boolean {
  if (!cls || cls.length > 48) return false;
  // 跳过明显随机哈希或动态状态类，减少选择器脆弱性
  if (/^(css|sc|jsx)-[a-z0-9]{5,}$/i.test(cls)) return false;
  if (/[:[\]/!%]/.test(cls)) return false;
  return true;
}

export function buildStableSelector(el: Element): string {
  const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
  if (testId) return `[data-testid="${escapeIdent(testId)}"]`;

  if (el.id && !/^\d/.test(el.id) && el.id.length <= 64) {
    return `#${escapeIdent(el.id)}`;
  }

  const parts: string[] = [];
  let current: Element | null = el;
  let depth = 0;

  while (current && current.nodeType === 1 && depth < 4) {
    const tag = current.tagName.toLowerCase();
    if (tag === "html" || tag === "body") break;

    if (current.id && !/^\d/.test(current.id) && current.id.length <= 64) {
      parts.unshift(`#${escapeIdent(current.id)}`);
      break;
    }

    const currTestId = current.getAttribute("data-testid");
    if (currTestId) {
      parts.unshift(`[data-testid="${escapeIdent(currTestId)}"]`);
      break;
    }

    const classes = Array.from(current.classList).filter(isStableClass).slice(0, 2);
    let seg = tag;
    if (classes.length > 0) {
      seg += "." + classes.map(escapeIdent).join(".");
    } else if (current.getAttribute("aria-label") && depth === 0) {
      const label = current.getAttribute("aria-label")!.slice(0, 40).replace(/"/g, '\\"');
      seg += `[aria-label="${label}"]`;
    }

    // 同一父节点下存在同名兄弟时补充 nth-of-type 保证唯一定位
    const parent: Element | null = current.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter((c) => c.tagName === current!.tagName);
      if (sameTag.length > 1) {
        const idx = sameTag.indexOf(current) + 1;
        seg += `:nth-of-type(${idx})`;
      }
    }

    parts.unshift(seg);
    current = parent;
    depth += 1;
  }

  return parts.join(" > ") || el.tagName.toLowerCase();
}
