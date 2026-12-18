export function setToolbarLabel(control, label) {
  if (!label) return;
  control.title = label;
  control.setAttribute('aria-label', label);
}

export function setupTransportToolbar(messages) {
  const bar = document.querySelector('.transport-controls');
  const trigger = document.getElementById('toolbar-more');
  const overflow = document.getElementById('toolbar-overflow');
  const indicatorGroup = overflow.firstElementChild;
  const medium = matchMedia('(max-width: 920px)');
  const compact = matchMedia('(max-width: 680px)');
  const items = [...bar.querySelectorAll('[data-overflow]')].map(element => {
    // Keep a home for each original control, including those with their own popup.
    const home = document.createComment('toolbar position');
    element.before(home);
    return { element, home };
  });

  for (const control of bar.querySelectorAll('[data-toolbar-label]')) {
    const name = messages[control.dataset.toolbarLabel];
    setToolbarLabel(control, name);
    if (name && control.matches('.icon-button') && control !== trigger && control.closest('[data-overflow], #toolbar-overflow')) {
      const label = document.createElement('span');
      label.className = 'toolbar-button-label';
      label.setAttribute('aria-hidden', 'true');
      label.textContent = name;
      control.append(label);
    }
  }
  for (const label of bar.querySelectorAll('[data-toolbar-text]')) {
    label.textContent = messages[label.dataset.toolbarText] ?? '';
  }

  function close(restoreFocus = false) {
    overflow.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }

  function arrange() {
    const focused = document.activeElement;
    if (!overflow.hidden) close(overflow.contains(focused));
    for (const { element, home } of items) {
      const folded = compact.matches || (medium.matches && element.dataset.overflow === 'medium');
      if (folded) {
        if (element.contains(focused)) trigger.focus();
        indicatorGroup.before(element);
      } else if (home.nextSibling !== element) {
        home.after(element);
      }
    }
  }

  function positionOverflow() {
    if (overflow.hidden) return;
    const gap = 8;
    // In a short viewport, give the panel enough room to scroll even if the bar is high.
    const bottom = Math.min(innerHeight - bar.getBoundingClientRect().top + gap, Math.max(gap, innerHeight - 180));
    overflow.style.bottom = `${bottom}px`;
    overflow.style.maxHeight = `${innerHeight - bottom - gap}px`;
  }

  trigger.addEventListener('click', () => {
    if (!overflow.hidden) {
      close(true);
      return;
    }
    overflow.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    overflow.scrollTop = 0;
    positionOverflow();
    overflow.querySelector('.icon-button:not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
  });

  overflow.addEventListener('click', event => {
    const button = event.target.closest('.icon-button');
    if (button && !button.closest('.toolbar-popover-control, #toolbar-recording')) close(true);
  });
  function isOutside(target) {
    return !overflow.contains(target) && !trigger.contains(target);
  }
  document.addEventListener('click', event => {
    if (!overflow.hidden && isOutside(event.target)) close(overflow.contains(document.activeElement));
  });
  document.addEventListener('focusin', event => {
    if (!overflow.hidden && isOutside(event.target)) close();
  });
  window.addEventListener('keydown', event => {
    if (!overflow.hidden && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }, true);
  window.addEventListener('resize', positionOverflow);
  new ResizeObserver(positionOverflow).observe(bar.closest('.transport'));
  medium.addEventListener('change', arrange);
  compact.addEventListener('change', arrange);
  arrange();
}
