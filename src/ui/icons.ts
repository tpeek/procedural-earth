/** 20×20 stroke icons, drawn for this project. */
const wrap = (body: string) =>
  `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  plus: wrap('<path d="M10 4v12M4 10h12"/>'),
  minus: wrap('<path d="M4 10h12"/>'),
  random: wrap('<path d="M10 17.2s-5-4.6-5-8.7a5 5 0 0 1 10 0c0 4.100-5 8.700-5 8.700z"/><path d="M8.700 7.300a1.400 1.400 0 1 1 1.900 1.300c-.4.200-.6.500-.6.900"/><path d="M10 11.400v.01"/>'),
  orbit: wrap('<circle cx="10" cy="10" r="4"/><path d="M4.300 13.700C2.700 15.300 2 16.700 2.600 17.300c1.200 1.200 5.700-1.300 10-5.600s6.800-8.800 5.600-10c-.6-.6-2 .1-3.600 1.700"/>'),
  play: wrap('<path d="M6.500 4.500v11l9-5.500z"/>'),
  stop: wrap('<rect x="5.500" y="5.500" width="9" height="9" rx="1"/>'),
  share: wrap('<path d="M8.300 11.700a3 3 0 0 0 4.300 0l3-3a3 3 0 0 0-4.300-4.300l-1 1"/><path d="M11.700 8.300a3 3 0 0 0-4.300 0l-3 3a3 3 0 0 0 4.300 4.300l1-1"/>'),
  settings: wrap('<path d="M3 6h8M15 6h2M3 14h2M9 14h8"/><circle cx="13" cy="6" r="2"/><circle cx="7" cy="14" r="2"/>'),
  fullscreen: wrap('<path d="M3.500 7.500v-4h4M12.500 3.500h4v4M16.500 12.500v4h-4M7.500 16.500h-4v-4"/>'),
  close: wrap('<path d="M5 5l10 10M15 5L5 15"/>'),
  compass: `<svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true"><g class="needle"><path d="M18 5l4 13h-8z" fill="#f2f5f7"/><path d="M18 31l4-13h-8z" fill="#f2f5f7" opacity=".32"/></g></svg>`,
} as const;
