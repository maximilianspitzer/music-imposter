const shapes = {
  headphones: <><path d="M3 16v-4a9 9 0 0 1 18 0v4" /><rect x="3" y="12" width="5" height="9" rx="2" /><rect x="16" y="12" width="5" height="9" rx="2" /></>,
  users: <><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1m0-15a3.5 3.5 0 0 1 0 6.5m2 3a5 5 0 0 1 4 5"/></>,
  plus: <path d="M5 12h14m-7-7v14"/>,
  arrow: <path d="M4 12h16m-7-7 7 7-7 7"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  help: <><circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 5 2.25Q12 12.5 12 14m0 3h.01"/></>,
  link: <><path d="m10 14 4-4m-7 1-2 2a4.25 4.25 0 0 0 6 6l2-2m4-4 2-2a4.25 4.25 0 0 0-6-6l-2 2"/></>,
  check: <path d="m4 12 5 5L20 6"/>,
  leave: <path d="M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5"/>,
  clock: <><circle cx="12" cy="13" r="8"/><path d="M10 2h4m-2 8v4l2 1"/></>,
  spotify: <g fill="currentColor" stroke="none"><path fill-rule="evenodd" d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.6 0 12 0Zm5.5 17.3a.75.75 0 0 1-1 .26c-2.8-1.7-6.3-2.09-10.43-1.15a.75.75 0 0 1-.33-1.46c4.51-1.03 8.43-.58 11.54 1.33a.75.75 0 0 1 .22 1.02Zm1.49-3.3a.94.94 0 0 1-1.29.31c-3.19-1.96-8.06-2.53-11.84-1.38a.94.94 0 0 1-.54-1.8c4.3-1.3 9.67-.67 13.36 1.58.44.27.58.85.31 1.29Zm.12-3.42c-3.81-2.26-10.1-2.47-13.75-1.36a1.13 1.13 0 0 1-.65-2.16c4.2-1.27 11.14-1.03 15.55 1.59a1.13 1.13 0 1 1-1.15 1.93Z"/></g>,
}

export function Icon({ name, size = 22 }: { name: keyof typeof shapes; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">{shapes[name]}</svg>
}
