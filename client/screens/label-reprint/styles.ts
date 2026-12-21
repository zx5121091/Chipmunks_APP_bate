import { StyleSheet } from 'react-native';
import { APP_MODAL_STABLE_LIST_MAX_HEIGHT } from '@/constants/modal';
import { BorderRadius, BorderWidth, getStatusTextColors, Spacing, Typography, withAlpha, type Theme } from '@/constants/theme';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

export const createStyles = (theme: Theme) => StyleSheet.create({
  container: { flex: 1 },
  header: {
    gap: Spacing.sm, paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX, paddingTop: 10,
  },
  headerActions: { flexDirection: 'row', gap: Spacing.xs },
  // AnimatedButton owns an outer View: constrain that View, not only its touch target.
  headerActionSlot: { flex: 1, flexBasis: 0, minWidth: 0 },
  moreSlot: { width: MIN_TOUCH_TARGET, flexShrink: 0 },
  boundedAction: { width: '100%', minWidth: 0 },
  headerButton: { flexDirection: 'row', gap: 2, paddingHorizontal: 1, minHeight: MIN_TOUCH_TARGET },
  accountsRow: { flexDirection: 'row', width: '100%', gap: Spacing.xs },
  labelSummary: { gap: Spacing.xs },
  scanArea: { flexShrink: 0 },
  hint: { ...Typography.caption, color: theme.textMuted, marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX },
  modeHint: { color: theme.primary, fontWeight: '600' },
  feedback: { ...Typography.small, marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX, minHeight: 22 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX, paddingBottom: Spacing.lg, flexGrow: 1 },
  sectionTitle: { ...Typography.smallMedium, color: theme.textPrimary, fontWeight: '700', marginBottom: Spacing.sm },
  card: {
    ...getUiSurface(theme), padding: Spacing.sm, gap: Spacing.xs,
  },
  model: { ...Typography.bodyMedium, color: theme.textPrimary, fontWeight: '700', flexShrink: 1 },
  quantity: { ...Typography.smallMedium, color: theme.textPrimary },
  detail: { ...Typography.small, color: theme.textSecondary },
  trace: { ...Typography.small, color: theme.textPrimary },
  status: { ...Typography.tiny, fontWeight: '600' },
  empty: { flex: 1, minHeight: 190, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, padding: Spacing.md },
  emptyTitle: { ...Typography.bodyMedium, color: theme.textPrimary },
  emptyDescription: { ...Typography.small, color: theme.textMuted, textAlign: 'center' },
  modalOverlay: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'center', alignItems: 'center', padding: Spacing.md },
  modalViewport: { flex: 1, width: '100%', minHeight: 0, justifyContent: 'center', alignItems: 'center' },
  internalLabelViewport: { maxHeight: APP_MODAL_STABLE_LIST_MAX_HEIGHT, justifyContent: 'flex-start' },
  modalBody: { minHeight: 0, flexShrink: 1 },
  quantityBody: { minHeight: 0, flexShrink: 1, paddingTop: Spacing.xs, paddingBottom: 0 },
  stockBody: { paddingTop: 0 },
  quantityContent: { gap: Spacing.xs, paddingBottom: Spacing.xs },
  taskScroll: { flex: 1, minHeight: 0 },
  taskList: { gap: Spacing.xs },
  taskCard: { paddingHorizontal: Spacing.sm, paddingVertical: Spacing.xs, gap: 2, elevation: 0, shadowOpacity: 0 },
  taskType: { ...Typography.captionMedium, color: theme.primary },
  taskMeta: { ...Typography.caption, color: theme.textMuted },
  olderReplacements: { marginTop: Spacing.md },
  taskRow: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.sm },
  taskText: { flex: 1, minWidth: 0 },
  taskStatus: { maxWidth: '48%', textAlign: 'right', flexShrink: 1 },
  taskActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  // Two recovery actions share this row. Leave room for their gap on narrow screens.
  taskActionSlot: { maxWidth: '48%' },
  taskEmpty: { alignItems: 'center', justifyContent: 'center', padding: Spacing.md },
  modalHint: { ...Typography.tiny, color: theme.textMuted, marginBottom: Spacing.sm },
  correctionContent: { gap: Spacing.sm, paddingBottom: Spacing.sm },
  correctionActions: { flexDirection: 'row', gap: Spacing.sm },
  correctionAction: { flex: 1, flexBasis: 0, minWidth: 0 },
  stackedCorrectionActions: { flexDirection: 'column', gap: Spacing.xs },
  stackedCorrectionAction: { flex: 0, flexBasis: 'auto', alignSelf: 'stretch' },
  existingLabelNotice: {
    ...Typography.smallMedium, color: getStatusTextColors(theme).warning, backgroundColor: withAlpha(theme.warning, 0.1),
    borderLeftWidth: 3, borderLeftColor: theme.warning, paddingHorizontal: Spacing.sm, paddingVertical: Spacing.xs,
  },
  compactLabelNotice: { paddingVertical: 0 },
  correctionError: { ...Typography.small, color: theme.error },
  formLabel: { ...Typography.smallMedium, color: theme.textPrimary },
  internalScanner: { marginHorizontal: 0, marginVertical: 0 },
  packageRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  // Keep most of the line for the code or total, even when Android reports a wider label.
  packageActionSlot: { maxWidth: '35%' },
  packageAction: { paddingHorizontal: 10 },
  stockInfo: { flex: 1, minWidth: 0, minHeight: MIN_TOUCH_TARGET, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  groupRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.sm },
  compactGroupActions: { paddingTop: Spacing.md },
  groupCount: { width: '23%', minWidth: MIN_TOUCH_TARGET },
  multiply: { ...Typography.bodyMedium, color: theme.textSecondary, lineHeight: UI_REDESIGN_TOKENS.size.inputHeight, textAlign: 'center' },
  packageQuantity: { flex: 1, minWidth: 0 },
  packageRemoveContainer: { flexGrow: 0, flexShrink: 0, alignSelf: 'flex-end' },
  packageRemove: { width: 'auto', minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET,
    height: UI_REDESIGN_TOKENS.size.inputHeight, paddingHorizontal: Spacing.sm },
});

export const RELABEL_MAX_WIDTH = 520;

export function createRelabelStyles(theme: Theme, width: number, fontScale: number) {
  // The measured form width is in dp. A keyboard opening changes its height only.
  const scale = Math.max(0.9, Math.min(1.4, width / 320));
  const size = (base: number) => Math.round(base * scale);
  const gap = size(4);
  const valueFont = size(15);
  const valueLine = size(20);
  const controlHeight = Math.max(size(39), Math.ceil(valueLine * fontScale) + 2 * gap);
  const input = {
    fontSize: valueFont, lineHeight: valueLine, color: theme.textPrimary, minHeight: controlHeight,
    backgroundColor: theme.backgroundDefault, borderWidth: BorderWidth.normal, borderColor: theme.border,
    borderRadius: BorderRadius.sm, paddingHorizontal: size(6), paddingVertical: 2,
  };
  return StyleSheet.create({
    overlay: { flex: 1, backgroundColor: theme.overlay },
    editor: { width: '100%', maxWidth: RELABEL_MAX_WIDTH, height: '100%', maxHeight: 720, minHeight: 0, gap },
    card: {
      flex: 1, minHeight: 0, overflow: 'hidden', backgroundColor: theme.backgroundElevated,
      borderColor: theme.border, borderWidth: BorderWidth.thin, borderRadius: UI_REDESIGN_TOKENS.radius.modal,
    },
    header: { flexShrink: 0, paddingHorizontal: size(9), paddingVertical: gap },
    grid: { gap, paddingHorizontal: size(6), paddingBottom: size(8) },
    scroll: { flex: 1, minHeight: 0 },
    pair: { flexDirection: 'row', alignItems: 'flex-start', gap },
    stack: { gap },
    cell: { flex: 1, flexBasis: 0, minWidth: 0 },
    full: { alignSelf: 'stretch' },
    line: { flexDirection: 'row', alignItems: 'center', gap },
    caption: { fontSize: size(11), lineHeight: size(15), flexShrink: 0, color: theme.textSecondary, fontWeight: '600' },
    input: { ...input, flex: 1, minWidth: 0 },
    changed: { borderColor: theme.primary },
    note: { fontSize: size(11), lineHeight: size(15), color: theme.textSecondary },
    restoreField: { minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, justifyContent: 'center' },
    restoreText: { ...Typography.smallMedium, color: theme.primary },
    error: { fontSize: size(13), lineHeight: size(18), color: theme.error },
    footer: {
      flexShrink: 0, zIndex: 1, gap: 2, paddingVertical: gap, paddingHorizontal: size(6),
      borderWidth: BorderWidth.thin, borderColor: theme.border, borderRadius: UI_REDESIGN_TOKENS.radius.card,
      backgroundColor: theme.backgroundElevated,
    },
    actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap },
    toggle: { flexDirection: 'row', alignItems: 'center', gap, minHeight: controlHeight },
    icon: { width: size(18) },
    actionText: { fontSize: size(14), lineHeight: size(19), color: theme.textPrimary, fontWeight: '600' },
    count: { ...input, width: Math.max(size(40), valueFont * fontScale * 1.5 + size(14)), textAlign: 'center' },
    printSlot: { flexGrow: 1, flexShrink: 1, flexBasis: size(76) * Math.max(1, fontScale), minWidth: 0 },
    printButton: { minHeight: Math.max(controlHeight, MIN_TOUCH_TARGET) },
  });
}
