import { habitPeriods } from './model.js';
import { icon } from './ui.js';

// The daily checklist and the full routine in the drawer use the same
// destinations. Only the source and neighbour IDs cross into planner state.
export function installHabitOrder(move) {
  let drag, menu, frame, suppressClick;

  function moveMenu(row, handle) {
    const period = row.closest('[data-period]').dataset.period;
    const up = row.previousElementSibling;
    const down = row.nextElementSibling;
    const popup = document.createElement('div');
    popup.popover = 'auto';
    popup.className = 'habit-move-menu';
    popup.setAttribute('role', 'group');
    popup.setAttribute('aria-label', handle.getAttribute('aria-label'));
    popup.innerHTML = `<button data-step="up" ${up ? '' : 'disabled'}>${icon('up')}Move up</button>
      <button data-step="down" ${down ? '' : 'disabled'}>${icon('down')}Move down</button>
      <div class="section-label">Move to</div>
      ${Object.entries(habitPeriods).map(([key, label]) => `<button data-to="${key}" ${key === period ? 'disabled' : ''}>${icon(key)}${label}${key === period ? icon('check') : ''}</button>`).join('')}`;
    popup.onclick = event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const { step, to } = button.dataset;
      const target = step === 'up' ? up : step === 'down' ? down : null;
      popup.hidePopover();
      move(row.dataset.habit, to || period, target?.dataset.habit, step === 'down', true);
    };
    popup.ontoggle = () => {
      if (popup.matches(':popover-open')) return;
      handle.setAttribute('aria-expanded', 'false');
      if (menu === popup) menu = null;
      popup.remove();
    };
    handle.setAttribute('aria-expanded', 'true');
    (row.closest('dialog') || document.body).append(popup);
    menu = popup;
    popup.showPopover();
    const box = handle.getBoundingClientRect();
    popup.style.left = `${Math.max(8, Math.min(box.left, innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(box.bottom, innerHeight - popup.offsetHeight - 8))}px`;
    popup.querySelector('button:enabled')?.focus({ preventScroll: true });
  }

  function clearMarker() {
    drag.target?.element.classList.remove('habit-before', 'habit-after', 'habit-over');
    drag.target = null;
  }

  function markTarget() {
    const { x, y, row, drawer } = drag;
    clearMarker();
    const hit = document.elementFromPoint(x, y);
    const anchor = hit?.closest('[data-habit]');
    const section = hit?.closest('[data-period]');
    if (!section || section.closest('dialog') !== drawer || anchor === row) return;
    const period = section.dataset.period;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const after = y >= rect.top + rect.height / 2;
      anchor.classList.add(after ? 'habit-after' : 'habit-before');
      drag.target = { element: anchor, period, targetId: anchor.dataset.habit, after };
    } else if (period !== row.closest('[data-period]').dataset.period) {
      section.classList.add('habit-over');
      drag.target = { element: section, period };
    }
  }

  function scrollAtEdge() {
    const scroller = drag.drawer || document.scrollingElement;
    const edge = drag.drawer ? innerHeight : innerHeight - drag.dock.offsetHeight - 10;
    const delta = drag.y < 48 ? -12 : drag.y > edge - 48 ? 12 : 0;
    if (delta && !drag.target?.element.closest('.habit-dock')) {
      scroller.scrollTop += delta;
      markTarget();
    }
    frame = requestAnimationFrame(scrollAtEdge);
  }

  function begin() {
    const { row, drawer } = drag;
    drag.preview = document.createElement('div');
    drag.preview.className = 'habit-preview';
    drag.preview.textContent = row.querySelector('.habit-name').firstChild.textContent;
    (drawer || document.body).append(drag.preview);
    if (!drawer) {
      // Empty periods stay out of the daily list until a drag begins. A fixed
      // strip provides all five targets without shifting any of the rows.
      drag.dock = document.createElement('div');
      drag.dock.className = 'habit-dock';
      drag.dock.setAttribute('aria-hidden', 'true');
      drag.dock.innerHTML = Object.entries(habitPeriods).map(([key, label]) =>
        `<div data-period="${key}">${icon(key)}${label}</div>`).join('');
      document.body.append(drag.dock);
    }
    row.classList.add('habit-moving');
    document.body.classList.add('ordering-habits');
    suppressClick = true;
    frame = requestAnimationFrame(scrollAtEdge);
  }

  function cancel() {
    if (menu?.matches(':popover-open')) menu.hidePopover();
    if (!drag) return;
    cancelAnimationFrame(frame);
    clearMarker();
    drag.preview?.remove();
    drag.dock?.remove();
    drag.row.classList.remove('habit-moving');
    document.body.classList.remove('ordering-habits');
    drag = null;
  }

  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const row = event.target.closest('[data-habit]');
    if (!row || event.target.closest('.habit-toggle')) return;
    // On a touch screen the rest of the row remains a normal scroll surface.
    if (event.pointerType !== 'mouse' && !event.target.closest('.habit-handle')) return;
    const control = event.target.closest('button') || row;
    control.setPointerCapture(event.pointerId);
    drag = { row, drawer: row.closest('dialog'), pointer: event.pointerId, startX: event.clientX, startY: event.clientY };
  });
  document.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.pointer) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.preview) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      begin();
    }
    drag.preview.style.left = `${Math.max(4, Math.min(drag.x + 12, innerWidth - drag.preview.offsetWidth - 6))}px`;
    drag.preview.style.top = `${Math.max(4, drag.y - 48)}px`;
    markTarget();
  });
  document.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.pointer) return;
    if (drag.preview) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      markTarget();
    }
    const { row, target } = drag;
    cancel();
    if (target) move(row.dataset.habit, target.period, target.targetId, target.after);
  });
  document.addEventListener('click', event => {
    if (suppressClick && event.detail) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const handle = event.target.closest('.habit-handle');
    if (handle) moveMenu(handle.closest('[data-habit]'), handle);
  }, true);
  document.addEventListener('pointercancel', event => { if (event.pointerId === drag?.pointer) cancel(); });
  document.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.pointer) cancel(); });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    cancel();
  });
  window.addEventListener('blur', cancel);
  return { cancel, active: () => Boolean(drag || menu?.matches(':popover-open')) };
}
