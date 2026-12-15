import { operationGlyphs } from '@/constants/iconOperations';

/** 24 × 24 画布。单色小图只需要轮廓和强调线，填色不承载业务含义。 */
export type IconGlyph = { outline: string; accent?: string; fill?: string };

const truckBody = 'M2 16V6Q2 4 4 4H13Q15 4 15 6V17H8M4 17H3Q2 17 2 16';
const truck = {
  outline: 'M15 8H18L22 12V17H20M16 17H14M8 17A2 2 0 1 1 4 17A2 2 0 1 1 8 17ZM20 17A2 2 0 1 1 16 17A2 2 0 1 1 20 17Z',
  accent: truckBody,
  fill: 'M2 17V6Q2 4 4 4H13Q15 4 15 6V17Z',
};
const flaps = 'M2.5 5.5L8 2.5L21.5 10L16 13.2ZM21.5 5.5L16 2.5L2.5 10L8 13.2Z';
const countClip = 'M10 2.5H14Q16 2.5 16 4.5V6.5H8V4.5Q8 2.5 10 2.5Z';
const glass = 'M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5Z';
const carton = {
  outline: 'M3 7L12 2L21 7V17L12 22L3 17ZM3 7L12 12L21 7M12 12V22',
  accent: 'M7.5 4.5L16.5 9.5V13',
  fill: 'M3 7L12 12L21 7L12 2Z',
};
const file = 'M6 2.5H14L20 8.5V19.5Q20 21.5 18 21.5H6Q4 21.5 4 19.5V4.5Q4 2.5 6 2.5ZM14 2.5V8.5H20';
const folder = 'M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z';
const screen = 'M4 3.5H20Q22 3.5 22 5.5V15Q22 17 20 17H4Q2 17 2 15V5.5Q2 3.5 4 3.5Z';
const scan = {
  outline: 'M3 8V5Q3 3 5 3H8M16 3H19Q21 3 21 5V8M21 16V19Q21 21 19 21H16M8 21H5Q3 21 3 19V16',
  accent: 'M5 12H19',
};
const cloud = 'M6.5 18.5A4.5 4.5 0 0 1 5 9.8A7 7 0 0 1 18.7 9A4.8 4.8 0 0 1 18 18.5';
const documentLines = { outline: file, accent: 'M8 12H16M8 16H14', fill: 'M14 2.5V8.5H20Z' };
const gear = 'M10 2H14L14.7 4.7L17 5.8L19.6 5L21.7 8.5L19.7 10.6V13.4L21.7 15.5L19.6 19L17 18.2L14.7 19.3L14 22H10L9.3 19.3L7 18.2L4.4 19L2.3 15.5L4.3 13.4V10.6L2.3 8.5L4.4 5L7 5.8L9.3 4.7Z';
const hub = 'M15.2 12A3.2 3.2 0 1 1 8.8 12A3.2 3.2 0 1 1 15.2 12Z';

export const iconGlyphs = {
  ...operationGlyphs,
  outboundScan: truck,
  inboundScan: {
    outline: 'M4 13V17L12 21.5L20 17V13M12 11V21.5',
    accent: flaps, fill: flaps,
  },
  inventoryCount: {
    outline: 'M8 4.5H6Q4 4.5 4 6.5V19.5Q4 21.5 6 21.5H18Q20 21.5 20 19.5V6.5Q20 4.5 18 4.5H16',
    accent: countClip + 'M8.5 13.5L11 16L16 11', fill: countClip,
  },
  stockQuery: { outline: 'M16 16L21.5 21.5', accent: glass + 'M8 13V11M10.5 13V7M13 13V9', fill: glass },
  home: {
    outline: 'M3 10L12 2.5L21 10V19Q21 21 19 21H5Q3 21 3 19Z',
    accent: 'M9 21V13H15V21', fill: 'M3 10L12 2.5L21 10V21H3Z',
  },
  'file-text': documentLines,
  documentTab: {
    outline: file,
    accent: 'M8 12H16M8 16H14',
    fill: 'M6 2.5H14L20 8.5V19.5Q20 21.5 18 21.5H6Q4 21.5 4 19.5V4.5Q4 2.5 6 2.5Z',
  },
  printer: {
    outline: 'M6 17H4Q2 17 2 15V10Q2 8 4 8H20Q22 8 22 10V15Q22 17 20 17H18M6 8V3H18V8',
    accent: 'M6 14H18V21H6ZM17 11H18', fill: 'M3 8H21V16H18V14H6V16H3Z',
  },
  settings: { outline: gear, accent: hub, fill: gear },
  warehouse: {
    outline: 'M2 21V8L12 3L22 8V21ZM6 21V11H18V21',
    accent: 'M6 14.5H18M6 18H18', fill: 'M6 11H18V21H6Z',
  },
  building: {
    outline: 'M4 21V3H16V21M16 9H21V21H3M8 21V17H12V21',
    accent: 'M8 7H9M12 7H13M8 10H9M12 10H13M8 13H9M12 13H13',
  },
  layers: { outline: 'M2 12L12 17L22 12M2 16.5L12 21.5L22 16.5', accent: 'M2 7.5L12 2.5L22 7.5L12 12.5Z', fill: 'M2 7.5L12 2.5L22 7.5L12 12.5Z' },
  truck,
  package: carton,
  box: carton,
  archive: { outline: 'M4 8V20H20V8M2 3.5H22V8H2Z', accent: 'M9 12H15', fill: 'M2 3.5H22V8H2Z' },
  inbox: { outline: 'M2 13L6 4H18L22 13V20H2Z', accent: 'M2 13H8L10 16H14L16 13H22' },
  folder: { outline: folder, accent: 'M2 10H22', fill: folder },
  'folder-plus': { outline: folder, accent: 'M9 13.5H15M12 10.5V16.5', fill: folder },
  'book-open': { outline: 'M12 6C9 3 5 3 2 4V19Q7 17.5 12 21Q17 17.5 22 19V4Q16 2.5 12 6Z', accent: 'M12 6V21', fill: 'M12 6Q16 2.5 22 4V19Q17 17.5 12 21Z' },
  briefcase: { outline: 'M2 7H22V20H2ZM8 7V4H16V7', accent: 'M2 12H22M12 12V15', fill: 'M2 7H22V12H2Z' },
  monitor: { outline: screen + 'M12 17V21M8 21H16', accent: 'M3 13.5H21', fill: screen },
  database: {
    outline: 'M4 6V18C4 22.5 20 22.5 20 18V6M4 12C4 16.5 20 16.5 20 12',
    accent: 'M4 6C4 1.5 20 1.5 20 6C20 10.5 4 10.5 4 6Z', fill: 'M4 6C4 1.5 20 1.5 20 6C20 10.5 4 10.5 4 6Z',
  },
  'hard-drive': { outline: 'M2 14L6 5H18L22 14V20H2ZM2 14H22', accent: 'M6 17H7M10 17H11', fill: 'M2 14L6 5H18L22 14Z' },
  cloud: { outline: cloud + 'Z', fill: cloud + 'Z' },
  'download-cloud': { outline: cloud, accent: 'M12 11V21M8 17L12 21L16 17' },
  user: { outline: 'M4 21V19Q4 15 8 15H16Q20 15 20 19V21', accent: 'M16 7A4 4 0 1 1 8 7A4 4 0 1 1 16 7Z' },
  tag: { outline: 'M3 3H12L22 13L13 22L3 12Z', accent: 'M9 7.5A1.5 1.5 0 1 1 6 7.5A1.5 1.5 0 1 1 9 7.5Z' },
  barcode: { outline: 'M3 5V19M7 5V19M10 5V19M15 5V19M17.5 5V19M21 5V19' },
  qrcode: { outline: 'M3 3H9V9H3ZM15 3H21V9H15ZM3 15H9V21H3ZM14 14H17V17H21M14 20H15M20 21H21M21 13V14' },
  scanFrame: scan,
  materialBinding: operationGlyphs['link-2'],
  documentManagement: documentLines,
  syncComputer: { outline: screen + 'M12 17V21M8 21H16', accent: 'M6 8H17L15 6M18 12H7L9 14', fill: screen },
  warningState: operationGlyphs['alert-triangle'],
} as const satisfies Record<string, IconGlyph>;

export type AppIconName = keyof typeof iconGlyphs;
