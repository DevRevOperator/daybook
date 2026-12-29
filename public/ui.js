import { parseDate } from './model.js';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const paths = {
  waiting: '<circle cx="9" cy="7" r="3.5"/><path d="M2.5 20v-1.5a6.5 6.5 0 0 1 8-6.3"/><circle cx="17" cy="16" r="5"/><path d="M17 13.5V16l1.7 1"/>',
  agents: '<path d="M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2"/>',
  enter: '<path d="M20 5v8H5m5-5-5 5 5 5"/>',
  expand: '<path d="m6 9 6 6 6-6"/>',
  morning: '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 3v4m-3-1 3-3 3 3M3 9l2 2m16-2-2 2"/>',
  afternoon: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  evening: '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 3v4m-3-2 3 3 3-3M3 9l2 2m16-2-2 2"/>',
  night: '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11ZM17 3v5m-2.5-2.5h5"/>',
  other: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  up: '<path d="M12 20V4m-6 6 6-6 6 6"/>', down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
  tasks: '<path d="m3 6 1.8 1.8L8 4.6M11 6h10M3 12l1.8 1.8L8 10.6M11 12h10M3 18l1.8 1.8L8 16.6M11 18h10"/>',
  habits: '<path d="M12 3a9 9 0 1 0 9 9M16 4l.5.25M19.5 7l.25.5M8 12l3 3 5-6"/>',
  streak: '<path d="M13 2c1 6-4 6-3 11-2-1-3-2-3-5-2 2-3 4-3 7a8 8 0 0 0 16-1c0-4-3-9-7-12Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  left: '<path d="m14 6-6 6 6 6"/>', right: '<path d="m10 6 6 6-6 6"/>',
  previous: '<path d="m11 6-6 6 6 6m7-12-6 6 6 6"/>', next: '<path d="m6 6 6 6-6 6m7-12 6 6-6 6"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 11h16"/>',
  settings: '<path d="M10 2h4l.7 3 2 .9 2.7-.9 2 3.5-2 2.1v2.8l2 2.1-2 3.5-2.7-.9-2 .9-.7 3h-4l-.7-3-2-.9-2.7.9-2-3.5 2-2.1v-2.8l-2-2.1 2-3.5 2.7.9 2-.9Z"/><circle cx="12" cy="12" r="3"/>',
  grip: '<circle cx="9" cy="5" r=".8"/><circle cx="15" cy="5" r=".8"/><circle cx="9" cy="12" r=".8"/><circle cx="15" cy="12" r=".8"/><circle cx="9" cy="19" r=".8"/><circle cx="15" cy="19" r=".8"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  repeat: '<path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4m14-1v3a2 2 0 0 1-2 2H3"/>',
  moon: '<path d="M20.5 13A9 9 0 0 1 11 3.5 9 9 0 1 0 20.5 13Z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  note: '<path d="M6 6h12M6 10h12M6 14h8M6 18h5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3v.5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  inbox: '<path d="m4 4-2 10v6h20v-6L20 4H4Z"/><path d="M2 14h6l2 3h4l2-3h6"/>',
  pause: '<path d="M9 5v14m6-14v14"/>', play: '<path d="m8 5 11 7-11 7Z"/>'
};
export const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.more}</svg>`;
export const iconButton = (name, label, action, extra = '') => `<button class="icon" title="${escape(label)}" aria-label="${escape(label)}" data-action="${action}" ${extra}>${icon(name)}</button>`;

export function formatDate(day, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
  return parseDate(day).toLocaleDateString('en-GB', options);
}
