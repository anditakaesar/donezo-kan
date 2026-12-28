// Master Design Tokens & Fixtures for Donezo Kanban (Phases 1–7)
// Strictly aligned to docs/ui/phases/README.md and docs/schema.dbml

export const COLORS = {
  bg: {
    projects: '#1B2025',
    board: '#163A36',
    topbarBoard: '#102A27',
    topbarApp: '#14181C',
    tabbar: '#13322E',
    tabActive: '#1D4A45',
    tile: '#22282F',
    tileBorder: '#303943',
    scrim: '#0B1215AD',
  },
  surface: {
    page: '#F8FAFC',
    modal: '#FFFFFF',
    subtle: '#F4F6F8',
    hover: '#EAEFF4',
  },
  border: {
    light: '#DCE2E8',
    dark: '#2D3640',
    teal: '#255B54',
  },
  text: {
    primary: '#172B4D',
    secondary: '#5E6C84',
    muted: '#8993A4',
    inverse: '#F1F5F9',
    inverseMuted: '#94A3B8',
  },
  brand: {
    primary: '#1E7F74',
    primaryHover: '#17665D',
    accentTeal: '#4FD1C5',
    action: '#2563EB',
  },
  status: {
    synced: '#22C55E',
    syncing: '#3B82F6',
    offline: '#F59E0B',
    danger: '#DC2626',
  },
};

export const LIST_PRESETS = [
  { key: 'neutral', name: 'Neutral', sampleList: 'Triage', fill: '#E5E8EC', dot: '#64748B' },
  { key: 'warmStone', name: 'Warm Stone', sampleList: 'In Progress', fill: '#DEDDD7', dot: '#78716C' },
  { key: 'softRose', name: 'Soft Rose', sampleList: 'Blocked', fill: '#F5C6D4', dot: '#E11D48' },
  { key: 'softSage', name: 'Soft Sage', sampleList: 'Done', fill: '#DBE7B5', dot: '#65A30D' },
  { key: 'softSky', name: 'Soft Sky', sampleList: 'Review', fill: '#CDE3F5', dot: '#0284C7' },
  { key: 'softAmber', name: 'Soft Amber', sampleList: 'Backlog', fill: '#F6E3B4', dot: '#D97706' },
];

export const LABEL_PRESETS = [
  { name: 'DMS', color: '#0F62A5', textColor: '#FFFFFF', colorName: 'Blue' },
  { name: 'LEARN', color: '#C9D24B', textColor: '#172B4D', colorName: 'Lime' },
  { name: 'LEET', color: '#EB8921', textColor: '#FFFFFF', colorName: 'Orange' },
  { name: 'JOB HUNT', color: '#66BD7B', textColor: '#FFFFFF', colorName: 'Green' },
  { name: 'BOOK', color: '#00AEAC', textColor: '#FFFFFF', colorName: 'Teal' },
  { name: 'MISC', color: '#1592C4', textColor: '#FFFFFF', colorName: 'Cyan' },
  { name: 'DESIGN', color: '#8B5CF6', textColor: '#FFFFFF', colorName: 'Violet' },
  { name: 'URGENT', color: '#E11D48', textColor: '#FFFFFF', colorName: 'Crimson' },
];

export const TYPOGRAPHY = {
  display: { fontFamily: 'Inter', fontSize: 24, lineHeight: 32, fontWeight: 700 },
  h1: { fontFamily: 'Inter', fontSize: 20, lineHeight: 28, fontWeight: 600 },
  h2: { fontFamily: 'Inter', fontSize: 15, lineHeight: 22, fontWeight: 600 },
  listHeader: { fontFamily: 'Inter', fontSize: 14, lineHeight: 20, fontWeight: 600 },
  cardTitle: { fontFamily: 'Inter', fontSize: 14, lineHeight: 20, fontWeight: 600 },
  body: { fontFamily: 'Inter', fontSize: 13, lineHeight: 20, fontWeight: 400 },
  control: { fontFamily: 'Inter', fontSize: 13, lineHeight: 18, fontWeight: 500 },
  micro: { fontFamily: 'Inter', fontSize: 11, lineHeight: 14, fontWeight: 600 },
  mono: { fontFamily: 'JetBrains Mono', fontSize: 12, lineHeight: 18, fontWeight: 400 },
};

export const GEOMETRY = {
  desktop: { width: 1440, height: 900, gap: 120 },
  designSystem: { width: 1600, height: 1200, gap: 120 },
  mobile: { width: 390, height: 844, gap: 80 },
  topBarHeight: 52,
  tabBarHeight: 42,
  toolbarHeight: 48,
  columnWidth: 292,
  columnGap: 16,
  cardPadding: 12,
  radii: {
    button: 6,
    input: 6,
    card: 8,
    column: 10,
    modal: 12,
    pill: 999,
  },
};

export const FIXTURES = {
  user: {
    name: 'Andita Fahmi',
    initials: 'AF',
    email: 'andita@donezo.app',
    color: '#1E7F74',
  },
  teammates: [
    { name: 'Sarah Chen', initials: 'SC', color: '#2563EB' },
    { name: 'Marcus Vance', initials: 'MV', color: '#8B5CF6' },
    { name: 'Elena Rostova', initials: 'ER', color: '#EB8921' },
  ],
  projectName: 'Personal Workspace',
  boardName: 'Get To Work',
};
