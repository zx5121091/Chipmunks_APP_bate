// 24 × 24，轮廓与强调线可同色绘制。填色层仅用于衬底，省略后仍可识别。
const ring = 'M12 2.5 A9.5 9.5 0 1 1 12 21.5 A9.5 9.5 0 1 1 12 2.5 Z';
const frame = 'M6 3 H18 Q21 3 21 6 V18 Q21 21 18 21 H6 Q3 21 3 18 V6 Q3 3 6 3 Z';
const tick = 'M7.5 12 L10.5 15 L16.5 9';
const tray = 'M3 15.5 V19 Q3 21 5 21 H19 Q21 21 21 19 V15.5';
const pencil = 'M4 16 L16.75 3.25 Q18.25 1.75 19.75 3.25 L20.75 4.25 Q22.25 5.75 20.75 7.25 L8 20 L3 21 Z';
const lockBody = 'M6 10 H18 Q20 10 20 12 V19 Q20 21 18 21 H6 Q4 21 4 19 V12 Q4 10 6 10 Z';
const pin = 'M12 22 C10 20 4.5 15.5 4.5 10 A7.5 7.5 0 0 1 19.5 10 C19.5 15.5 14 20 12 22 Z';
const play = 'M6 4.75 Q6 2 8.5 3.5 L20 10.5 Q22.5 12 20 13.5 L8.5 20.5 Q6 22 6 19.25 Z';
const radioCenter = 'M9.5 12 A2.5 2.5 0 1 1 14.5 12 A2.5 2.5 0 1 1 9.5 12 Z';
const warning = 'M10 4.25 Q12 1 14 4.25 L21.25 17.25 Q23 20.5 19.5 20.5 H4.5 Q1 20.5 2.75 17.25 Z';
const star = 'M12 2.5 L15 8.5 L21.75 9.5 L16.9 14.25 L18 21 L12 17.75 L6 21 L7.1 14.25 L2.25 9.5 L9 8.5 Z';
const shield = 'M12 2.5 L20 5.5 V11 C20 16.5 16 20 12 22 C8 20 4 16.5 4 11 V5.5 Z';
const circleMark = (accent: string) => ({ outline: ring, accent, fill: ring });

export const operationGlyphs = {
  'arrow-down': { outline: 'M12 4 V20 M5 13 L12 20 L19 13' },
  'arrow-left': { outline: 'M20 12 H4 M11 5 L4 12 L11 19' },
  'arrow-up': { outline: 'M12 20 V4 M5 11 L12 4 L19 11' },
  'arrow-up-right': { outline: 'M5 19 L19 5 M6 5 H19 V18' },
  'chevron-down': { outline: 'M5.5 9 L12 15.5 L18.5 9' },
  'chevron-right': { outline: 'M9 5.5 L15.5 12 L9 18.5' },
  'chevron-up': { outline: 'M5.5 15 L12 8.5 L18.5 15' },
  'chevrons-down': { outline: 'M6 5.5 L12 11 L18 5.5 M6 13 L12 18.5 L18 13' },
  check: { outline: 'M4 12.5 L9.5 18 L20 6.5' },
  plus: { outline: 'M4 12 H20 M12 4 V20' },
  minus: { outline: 'M4 12 H20' },
  x: { outline: 'M5 5 L19 19 M19 5 L5 19' },
  'more-horizontal': {
    outline: 'M4 12 A0.5 0.5 0 1 0 5 12 A0.5 0.5 0 1 0 4 12 Z M11.5 12 A0.5 0.5 0 1 0 12.5 12 A0.5 0.5 0 1 0 11.5 12 Z M19 12 A0.5 0.5 0 1 0 20 12 A0.5 0.5 0 1 0 19 12 Z',
  },
  menu: { outline: 'M3 5.5 H21 M3 12 H21 M3 18.5 H21' },
  list: { outline: 'M8 5.5 H21 M8 12 H21 M8 18.5 H21', accent: 'M3 5.5 H3.5 M3 12 H3.5 M3 18.5 H3.5' },
  filter: { outline: 'M2.5 4 H21.5 L14 12.5 V19 L10 21 V12.5 Z', fill: 'M2.5 4 H21.5 L14 12.5 H10 Z' },
  sliders: {
    outline: 'M3 6 H6 M10 6 H21 M3 12 H14 M18 12 H21 M3 18 H8 M12 18 H21',
    accent: 'M6 6 A2 2 0 1 1 10 6 A2 2 0 1 1 6 6 Z M14 12 A2 2 0 1 1 18 12 A2 2 0 1 1 14 12 Z M8 18 A2 2 0 1 1 12 18 A2 2 0 1 1 8 18 Z',
  },
  edit: {
    outline: 'M11 4 H5 Q3 4 3 6 V19 Q3 21 5 21 H18 Q20 21 20 19 V13',
    accent: 'M9 12 L18 3 Q19.5 1.5 21 3 Q22.5 4.5 21 6 L12 15 L8 16 Z',
  },
  'edit-2': { outline: pencil, accent: 'M15 5 L19 9', fill: pencil },
  'edit-3': { outline: pencil, accent: 'M13 21 H21', fill: pencil },
  'trash-2': {
    outline: 'M3 6 H21 M9 6 V4 Q9 2.5 10.5 2.5 H13.5 Q15 2.5 15 4 V6 M5 6 L6 19 Q6.2 21.5 8.5 21.5 H15.5 Q17.8 21.5 18 19 L19 6',
    accent: 'M10 10 V17 M14 10 V17',
  },
  search: {
    outline: 'M10.5 2.75 A7.75 7.75 0 1 1 10.5 18.25 A7.75 7.75 0 1 1 10.5 2.75 Z',
    accent: 'M16 16 L21.5 21.5',
  },
  'refresh-cw': {
    outline: 'M3.5 9 A9 9 0 0 1 18.5 5.8 L21 8 M21 3 V8 H16',
    accent: 'M20.5 15 A9 9 0 0 1 5.5 18.2 L3 16 M3 21 V16 H8',
  },
  'rotate-cw': { outline: 'M21 9 L18 6 A8.5 8.5 0 1 0 20 15.5', accent: 'M21 3.5 V9 H15.5' },
  play: { outline: play, fill: play },
  download: { outline: tray, accent: 'M12 3 V15 M7 10 L12 15 L17 10' },
  upload: { outline: tray, accent: 'M12 15 V3 M7 8 L12 3 L17 8' },
  save: {
    outline: 'M5 3 H16 L21 8 V19 Q21 21 19 21 H5 Q3 21 3 19 V5 Q3 3 5 3 Z M8 3 V8 H15 V3',
    accent: 'M8 21 V13 H16 V21',
    fill: 'M8 13 H16 V21 H8 Z',
  },
  'external-link': {
    outline: 'M11 4 H5 Q3 4 3 6 V19 Q3 21 5 21 H18 Q20 21 20 19 V13',
    accent: 'M11 13 L21 3 M14 3 H21 V10',
  },
  share: { outline: 'M8 10 H5 Q3 10 3 12 V19 Q3 21 5 21 H19 Q21 21 21 19 V12 Q21 10 19 10 H16', accent: 'M12 15 V2.5 M7.5 7 L12 2.5 L16.5 7' },
  link: {
    outline: 'M9.5 14.5 L14.5 9.5 M7.5 10.5 L4 14 A4.25 4.25 0 0 0 10 20 L13.5 16.5',
    accent: 'M10.5 7.5 L14 4 A4.25 4.25 0 0 1 20 10 L16.5 13.5',
  },
  'link-2': {
    outline: 'M9 7 H7 A5 5 0 0 0 7 17 H9 M15 7 H17 A5 5 0 0 1 17 17 H15',
    accent: 'M8 12 H16',
  },
  copy: {
    outline: 'M10 8 H19 Q21.5 8 21.5 10.5 V19 Q21.5 21.5 19 21.5 H10 Q7.5 21.5 7.5 19 V10.5 Q7.5 8 10 8 Z',
    accent: 'M3 16 V5 Q3 2.5 5.5 2.5 H16',
  },
  maximize: { outline: 'M3 9 V5 Q3 3 5 3 H9 M15 3 H19 Q21 3 21 5 V9 M21 15 V19 Q21 21 19 21 H15 M9 21 H5 Q3 21 3 19 V15' },
  crosshair: { outline: 'M4 12 A8 8 0 1 1 20 12 A8 8 0 1 1 4 12 Z', accent: 'M2 12 H7 M17 12 H22 M12 2 V7 M12 17 V22' },
  'log-in': { outline: 'M13 3 H19 Q21 3 21 5 V19 Q21 21 19 21 H13', accent: 'M3 12 H15 M10 7 L15 12 L10 17' },
  hash: { outline: 'M10 3 L6 21 M18 3 L14 21', accent: 'M4 9 H21 M3 15 H20' },
  'x-circle': circleMark('M8.5 8.5 L15.5 15.5 M15.5 8.5 L8.5 15.5'),
  'check-circle': circleMark(tick),
  'check-square': { outline: frame, accent: tick, fill: frame },
  circle: { outline: ring },
  square: { outline: frame },
  'minus-circle': circleMark('M7.5 12 H16.5'),
  loader: { outline: 'M12 2 V6 M19 5 L16.25 7.75 M22 12 H18 M19 19 L16.25 16.25 M12 22 V18 M5 19 L7.75 16.25 M2 12 H6', accent: 'M5 5 L7.75 7.75' },
  clock: circleMark('M12 6 V12 L16 14.5'),
  slash: circleMark('M5.3 5.3 L18.7 18.7'),
  star: { outline: star, fill: star },
  lock: { outline: lockBody, accent: 'M7 10 V7.5 A5 5 0 0 1 17 7.5 V10 M12 14 V17', fill: lockBody },
  'map-pin': { outline: pin, accent: 'M9.25 10 A2.75 2.75 0 1 1 14.75 10 A2.75 2.75 0 1 1 9.25 10 Z', fill: pin },
  'wifi-off': { outline: 'M2 9 Q3.5 7.5 6 6.5 M10.5 5 Q17 4.5 22 9 M5.5 12.5 Q8 10 10 10 M15 10 L18.5 12.5 M9 16 Q12 13 15 16 M12 19.5 V19.75', accent: 'M3 3 L21 21' },
  camera: {
    outline: 'M5 7 H7 L9 4 H15 L17 7 H19 Q22 7 22 10 V17 Q22 20 19 20 H5 Q2 20 2 17 V10 Q2 7 5 7 Z',
    accent: 'M8.5 13 A3.5 3.5 0 1 1 15.5 13 A3.5 3.5 0 1 1 8.5 13 Z',
  },
  info: circleMark('M12 7 H12.15 M11 11 H12 V17 M10.5 17 H13.5'),
  'alert-circle': circleMark('M12 7 V13 M12 16.5 V16.75'),
  'alert-triangle': { outline: warning, accent: 'M12 9 V13 M12 16.5 V16.75', fill: warning },
  'help-circle': circleMark('M9 9 A3 3 0 1 1 13.5 11.6 Q12 12.5 12 13.5 M12 17 H12.15'),
  activity: { outline: 'M2 12 H7 L10 3 L14 21 L17 12 H22' },
  shield: { outline: shield, fill: shield },
  radio: {
    outline: 'M5 5 Q-1 12 5 19 M19 5 Q25 12 19 19 M8 8 Q4.5 12 8 16 M16 8 Q19.5 12 16 16',
    accent: radioCenter, fill: radioCenter,
  },
  'battery-charging': {
    outline: 'M4.5 5 H17 Q19.5 5 19.5 7.5 V16.5 Q19.5 19 17 19 H4.5 Q2 19 2 16.5 V7.5 Q2 5 4.5 5 Z M22 10 V14',
    accent: 'M12 8 L8 12 H14 L10 16',
    fill: 'M3 6 H18.5 V18 H3 Z',
  },
} as const;
