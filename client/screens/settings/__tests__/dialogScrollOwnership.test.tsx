import TestRenderer, { act } from 'react-test-renderer';
import { Dimensions, FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalActions } from '@/components/AppModalActions';
import { Colors } from '@/constants/theme';
import { createStyles } from '../styles';
import { ApkUpdateDialog, DraftArchiveDialog, type ApkInstallStage } from '../SettingsDialogs';
import type { IsolatedWorkDraft } from '@/utils/workDraftIsolation';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light }) }));
jest.mock('@/components/AppMotion', () => ({ MotionSurface: 'ModalSurface', MotionChevron: 'Chevron' }));
jest.mock('@/components/AppModalHeader', () => ({ AppModalHeader: 'ModalHeader' }));
jest.mock('@/components/AppModalActions', () => ({ AppModalActions: 'Actions' }));
jest.mock('@/components/UiRedesign', () => ({ UiListItem: 'ListItem' }));

const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');
let root: TestRenderer.ReactTestRenderer | undefined;
const archives: IsolatedWorkDraft[] = Array.from({ length: 12 }, (_, index) => ({
  id: `copy-${index}`, createdAt: `2026-11-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
  databaseFileName: `副本-${index}.db`, state: 'isolated', entries: [['key', 'value']], lateEntries: [],
}));

beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  Dimensions.set({ window: originalWindow, screen: originalScreen });
});

it.each([
  { width: 320, height: 480, fontScale: 1.3 },
  { width: 768, height: 1024, fontScale: 1 },
])('keeps long APK update contents in one bounded scrolling body at $width dp', async dimensions => {
  const viewport = { ...dimensions, scale: 1 };
  Dimensions.set({ window: viewport, screen: viewport });
  const styles = createStyles(Colors.light, dimensions.width, dimensions.height);
  const info = { version: '1.2.3', changelog: `${'这是一条需要滚动查看的更新内容。\n'.repeat(40)}更新内容最后一行` };
  const download = jest.fn(); const close = jest.fn();
  const dialog = <ApkUpdateDialog styles={styles} downloading={false}
    info={info} progress={36} onClose={close} onDownload={download} />;
  await act(async () => { root = TestRenderer.create(dialog); });
  const scroll = root!.root.findByType(ScrollView);
  expect(root!.root.findAllByType(ScrollView)).toHaveLength(1);
  expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
  expect(StyleSheet.flatten(scroll.props.style).maxHeight).toBeUndefined();
  expect(root!.root.findByType(AppModalCard).props.scrollMode).toBe('body');
  expect(root!.root.findAllByType(Text).some(node => node.props.children === info.changelog)).toBe(true);
  const footer = root!.root.findByType(AppModalActions);
  expect(scroll.findAllByType(AppModalActions)).toHaveLength(0);
  await act(async () => { footer.props.onPrimaryPress(); });
  expect(download).toHaveBeenCalledTimes(1);
  await act(async () => { footer.props.onSecondaryPress(); });
  expect(close).toHaveBeenCalledTimes(1);
});

it.each([
  { width: 320, height: 480, fontScale: 1.3 },
  { width: 768, height: 1024, fontScale: 1 },
])('gives restore copies a single bounded list at $width dp', async dimensions => {
  const viewport = { ...dimensions, scale: 1 };
  Dimensions.set({ window: viewport, screen: viewport });
  const styles = createStyles(Colors.light, dimensions.width, dimensions.height);
  const select = jest.fn(); const restore = jest.fn(); const close = jest.fn();
  const dialog = (selectedId: string | null = null, restoring = false, error?: string) => <DraftArchiveDialog styles={styles} archives={archives} error={error}
    selectedId={selectedId} restoring={restoring} onSelect={select} onRestore={restore} onClose={close} />;
  await act(async () => { root = TestRenderer.create(dialog()); });
  const list = root!.root.findByType(FlatList);
  expect(list.props.data).toHaveLength(12);
  expect(list.props).toMatchObject({ scrollEnabled: true, showsVerticalScrollIndicator: true });
  expect(StyleSheet.flatten(list.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
  let ancestor = list.parent;
  while (ancestor) { expect(ancestor.type).not.toBe(ScrollView); ancestor = ancestor.parent; }
  expect(root!.root.findByType(AppModalCard).props.scrollMode).toBe('body');
  const frame = root!.root.findByProps({ testID: 'app-modal-card-body-frame' });
  expect(StyleSheet.flatten(frame.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
  const footer = () => root!.root.findByType(AppModalCard).props.footer as React.ReactElement<React.ComponentProps<typeof AppModalActions>>;
  expect(footer().props.primaryDisabled).toBe(true);
  const last = list.props.renderItem({ item: archives[11], index: 11, separators: {} });
  await act(async () => { last.props.onPress(); });
  expect(select).toHaveBeenCalledWith(archives[11].id);
  await act(async () => { root!.update(dialog(archives[11].id)); });
  expect(footer().props.primaryDisabled).toBe(false);
  await act(async () => { footer().props.onPrimaryPress(); });
  expect(restore).toHaveBeenCalledTimes(1);
  await act(async () => { root!.update(dialog(archives[11].id, true)); });
  const blocked = root!.root.findByType(FlatList).props.renderItem({ item: archives[0], index: 0, separators: {} });
  await act(async () => { blocked.props.onPress(); });
  expect(select).toHaveBeenCalledTimes(1);
  expect(footer().props).toMatchObject({ primaryDisabled: true, secondaryDisabled: true });
  expect(root!.root.findByType(AppModalCard).props.closeDisabled).toBe(true);
  await act(async () => { root!.update(dialog(archives[11].id, false, '恢复失败，请核对副本')); });
  expect(list.props.ListHeaderComponent.props.children).toBe('恢复失败，请核对副本');
  expect(footer().props.primaryDisabled).toBe(false);
  expect(root!.root.findAllByType(View).some(node => node.props.testID === 'app-modal-viewport')).toBe(true);
});

it.each([
  { width: 320, height: 480, fontScale: 1.3 },
  { width: 360, height: 640, fontScale: 1 },
  { width: 600, height: 360, fontScale: 1.3 },
  { width: 768, height: 1024, fontScale: 1 },
  { width: 1024, height: 768, fontScale: 1.3 },
])('shrinks into the same progress layout through all APK install stages at $width dp', async dimensions => {
  const viewport = { ...dimensions, scale: 1 };
  Dimensions.set({ window: viewport, screen: viewport });
  const styles = createStyles(Colors.light, viewport.width, viewport.height);
  const onClose = jest.fn();
  const onDownload = jest.fn();
  const dialog = (installStage?: ApkInstallStage, progress = 36, cachedReady = false) => <ApkUpdateDialog styles={styles}
    downloading={Boolean(installStage)} cachedReady={cachedReady} installStage={installStage}
    info={{ version: '1.2.3', changelog: '优化打印' }} progress={progress}
    onClose={onClose} onDownload={onDownload} />;
  await act(async () => { root = TestRenderer.create(dialog()); });
  const card = () => root!.root.findByType(AppModalCard);
  const surface = () => root!.root.findByType('ModalSurface' as React.ElementType);
  const getHeight = () => StyleSheet.flatten(surface().props.style).height;
  const initialHeight = getHeight();
  expect(initialHeight).toBeLessThanOrEqual(360);
  expect(root!.root.findByProps({ testID: 'app-modal-card-header' }).props.onLayout).toBeUndefined();
  expect(root!.root.findByProps({ testID: 'app-modal-card-footer' }).props.onLayout).toBeUndefined();
  expect(card().props).toMatchObject({ size: 'list', stableListHeight: true, scrollMode: 'body' });
  const stages = [
    ['checking', 0, '正在核对安装包'],
    ['downloading', 9, '下载中… 9%'],
    ['downloading', 42, '下载中… 42%'],
    ['downloading', 99, '下载中… 99%'],
    ['backup', 100, '正在备份最新数据库'],
    ['installer', 100, '请在系统安装器中完成安装'],
  ] as const;
  await act(async () => { root!.update(dialog('checking')); });
  const progressBody = root!.root.findByProps({ testID: 'apk-update-progress' });
  for (const [stage, percent, message] of stages) {
    await act(async () => { root!.update(dialog(stage, percent)); });
    const scroll = root!.root.findByType(ScrollView);
    expect(root!.root.findAllByType(ScrollView)).toHaveLength(1);
    expect(scroll.props.testID).toBe('app-modal-card-scroll');
    expect(root!.root.findAllByProps({ testID: 'apk-update-changelog' })).toHaveLength(0);
    expect(root!.root.findByProps({ testID: 'apk-update-progress' })).toBe(progressBody);
    expect(root!.root.findByProps({ testID: 'apk-update-stage' }).props.children).toContain(message);
    expect(root!.root.findAllByType(Text).some(node => node.props.children === '优化打印')).toBe(false);
    expect(card().props.onClose).toBeUndefined();
    expect(card().props.footer).toBeUndefined();
    expect(getHeight()).toBeUndefined();
    if (stage === 'downloading') {
      expect(StyleSheet.flatten(root!.root.findByProps({ testID: 'apk-update-progress-fill' }).props.style).width).toBe(`${percent}%`);
    } else {
      expect(root!.root.findAllByProps({ testID: 'apk-update-progress-fill' })).toHaveLength(0);
    }
  }
  await act(async () => {
    root!.root.findByProps({ testID: 'app-modal-viewport' }).props.onLayout({ nativeEvent: { layout: { height: 108 } } });
    root!.root.findByType(ScrollView).props.onContentSizeChange(250, 176);
  });
  expect(root!.root.findByType(ScrollView).props.scrollEnabled).toBe(true);
  await act(async () => {
    root!.root.findByProps({ testID: 'app-modal-viewport' }).props.onLayout({ nativeEvent: { layout: { height: viewport.height } } });
    root!.update(dialog(undefined, 100, true));
  });
  expect(getHeight()).toBe(initialHeight);
  expect(root!.root.findByType(AppModalActions).props.primaryLabel).toBe('继续安装');
  expect(root!.root.findByType(AppModalActions).props.onPrimaryPress).toBe(onDownload);
});

it('keeps a single restore copy compact and stable through selection, restore and failure', async () => {
  const viewport = { width: 360, height: 640, scale: 1, fontScale: 1 };
  Dimensions.set({ window: viewport, screen: viewport });
  const styles = createStyles(Colors.light, viewport.width, viewport.height);
  await act(async () => {
    root = TestRenderer.create(<DraftArchiveDialog styles={styles} archives={archives.slice(0, 1)} selectedId={null}
      restoring={false} onClose={jest.fn()} onSelect={jest.fn()} onRestore={jest.fn()} />);
  });
  const card = () => root!.root.findByType(AppModalCard);
  const surface = () => root!.root.findByType('ModalSurface' as React.ElementType);
  const list = root!.root.findByType(FlatList);
  const initialHeight = StyleSheet.flatten(surface().props.style).height;
  expect(initialHeight).toBeLessThan(300);
  expect(initialHeight).toBeGreaterThan(220);
  expect(list.props.onContentSizeChange).toBeUndefined();
  for (const id of ['app-modal-card-header', 'app-modal-card-footer']) {
    expect(card().findByProps({ testID: id }).props.onLayout).toBeUndefined();
  }
  for (const restoring of [true, false]) {
    await act(async () => {
      root!.update(<DraftArchiveDialog styles={styles} archives={archives.slice(0, 1)} selectedId={archives[0].id}
        restoring={restoring} error={restoring ? undefined : '恢复失败，请核对副本'} onClose={jest.fn()} onSelect={jest.fn()} onRestore={jest.fn()} />);
    });
    expect(StyleSheet.flatten(surface().props.style).height).toBe(initialHeight);
    expect(card().props.closeDisabled).toBe(restoring);
    expect(root!.root.findByType(FlatList)).toBe(list);
  }
  let ancestor = list.parent;
  while (ancestor) { expect(ancestor.type).not.toBe(ScrollView); ancestor = ancestor.parent; }
  await act(async () => {
    root!.root.findByProps({ testID: 'app-modal-viewport' }).props.onLayout({ nativeEvent: { layout: { height: 240 } } });
  });
  const size = StyleSheet.flatten(surface().props.style);
  expect(size.height).toBe(240);
  expect(size.height).toBeLessThanOrEqual(size.maxHeight);
});
