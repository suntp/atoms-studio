// A small DOM adapter shared by the hosted preview and exported projects.
(root, initial) => {
  let patches = [],
    queued = false;
  const original = new Map();
  const style = document.createElement('style');
  document.head.append(style);
  function render() {
    queued = false;
    const desired = new Map();
    for (const patch of patches) {
      if (!patch.texts) continue;
      const el = document.querySelector(patch.selector);
      if (!el || !root.contains(el)) continue;
      for (const [index, value] of Object.entries(patch.texts)) {
        const node = el.childNodes[Number(index)];
        if (!node || node.nodeType !== Node.TEXT_NODE) continue;
        desired.set(node, value);
      }
    }
    for (const [node, value] of desired) {
      if (!original.has(node)) original.set(node, node.data);
      if (node.data !== value) node.data = value;
    }
    for (const [node, value] of original) {
      if (!desired.has(node)) {
        if (root.contains(node) && node.data !== value) node.data = value;
        original.delete(node);
      }
    }
  }
  const observer = new MutationObserver(() => {
    if (!queued) {
      queued = true;
      queueMicrotask(render);
    }
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  function update(next) {
    patches = next;
    style.textContent = patches
      .map(
        (p) =>
          p.selector +
          '{' +
          Object.entries(p.styles || {})
            .map(([k, v]) => k + ':' + v + ' !important')
            .join(';') +
          '}',
      )
      .join('\n');
    render();
  }
  update(initial);
  return { update };
};
