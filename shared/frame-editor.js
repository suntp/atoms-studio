// Only the host's MessagePort controls the editing mode.
(root, send) => {
  let mode = 'off',
    selected = [],
    overlay = null;
  const selectionStyle = document.createElement('style');
  document.head.append(selectionStyle);
  function path(el) {
    const parts = [];
    for (let n = el; n && n !== root; n = n.parentElement) {
      if (/^[A-Za-z_][\w-]*$/.test(n.id) && document.querySelectorAll('#' + n.id).length === 1) {
        return '#app #' + n.id + parts.join('');
      }
      const siblings = Array.from(n.parentElement.children).filter((s) => s.localName === n.localName);
      parts.unshift(' > ' + n.localName + ':nth-of-type(' + (siblings.indexOf(n) + 1) + ')');
    }
    return '#app' + parts.join('');
  }
  function publish() {
    selectionStyle.textContent = selected
      .map((x) => x.selector + '{outline:2px solid #6575ff !important;outline-offset:-2px !important}')
      .join('\n');
    send({ type: 'selection', items: selected });
  }
  function closeEditor() {
    if (overlay) {
      const old = overlay;
      overlay = null;
      old.remove();
    }
  }
  function edit(node, selector, index, element) {
    closeEditor();
    const input = document.createElement('textarea'),
      rect = element.getBoundingClientRect(),
      original = node.data;
    overlay = input;
    input.setAttribute('aria-label', '编辑选中文字');
    input.maxLength = 4000;
    input.value = original;
    input.style.cssText =
      'position:fixed;z-index:2147483647;box-sizing:border-box;padding:3px 6px;border:2px solid #6575ff;background:white;color:#17192c;resize:vertical;';
    Object.assign(input.style, {
      left: Math.max(0, Math.min(rect.left, innerWidth - 100)) + 'px',
      top: Math.max(0, Math.min(rect.top, innerHeight - 55)) + 'px',
      width: Math.max(96, Math.min(rect.width, innerWidth - Math.max(0, rect.left))) + 'px',
      height: Math.max(46, Math.min(rect.height, 160)) + 'px',
      font: getComputedStyle(element).font,
    });
    document.body.append(input);
    input.focus();
    input.select();
    send({ type: 'edit-text-begin', selector, index });
    const change = () => send({ type: 'edit-text', selector, index, value: input.value });
    input.addEventListener('input', change);
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        send({ type: 'edit-text-cancel', selector, index });
        closeEditor();
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        closeEditor();
      }
    });
    input.addEventListener('blur', closeEditor);
  }
  window.addEventListener(
    'click',
    (e) => {
      const el = e.target;
      if (mode === 'off' || !(el instanceof Element) || el === root || !root.contains(el)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const selector = path(el),
        item = {
          selector,
          tag: el.localName,
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 160),
          radius: getComputedStyle(el).borderRadius,
          background: getComputedStyle(el).backgroundColor,
        };
      const multi = mode === 'style' && (e.metaKey || e.ctrlKey);
      selected = multi
        ? selected.some((x) => x.selector === selector)
          ? selected.filter((x) => x.selector !== selector)
          : [...selected, item].slice(0, 80)
        : [item];
      publish();
      if (mode === 'text') {
        const caret =
          document.caretPositionFromPoint?.(e.clientX, e.clientY)?.offsetNode ||
          document.caretRangeFromPoint?.(e.clientX, e.clientY)?.startContainer;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node =
          caret && caret.nodeType === Node.TEXT_NODE && el.contains(caret) ? caret : walker.nextNode();
        while (node && !node.data.trim()) node = walker.nextNode();
        if (node?.parentElement)
          edit(
            node,
            path(node.parentElement),
            Array.from(node.parentElement.childNodes).indexOf(node),
            node.parentElement,
          );
      }
    },
    true,
  );
  return {
    mode(value) {
      closeEditor();
      mode = value;
      selected = [];
      publish();
    },
  };
};
