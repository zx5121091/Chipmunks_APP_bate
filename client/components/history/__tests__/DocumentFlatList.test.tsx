import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { FlatList, Platform, ScrollView, Text } from 'react-native';
import { DocumentFlatList } from '../DocumentFlatList';

const mockNavigation = {
  getState: () => ({ index: 1 }),
  isFocused: () => true,
  addListener: () => jest.fn(),
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
jest.mock('@/hooks/useAppMotion', () => ({ useAppMotion: () => false }));

// 使用真实 FlatList 的窗口计算。测试只补上渲染器缺少的原生布局与滚动事件。
const Cell = ({ children }: { children: ReactNode }) => <>{children}</>;
const width = 349;
const layout = (y: number, height: number) => ({ nativeEvent: { layout: { x: 0, y, width, height } } });

it.each([
  { name: 'inventory', count: 38, viewport: 420, height: 136, batch: 4 },
  { name: 'inbound', count: 104, viewport: 420, height: 154, batch: 4 },
  { name: 'orders', count: 80, viewport: 295, height: 80, batch: 12 },
])('keeps $name visible on fast swipes, at rest and after changing scope', async ({ count, viewport, height, batch }) => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  jest.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let root: TestRenderer.ReactTestRenderer;
  const rows = Array.from({ length: count }, (_, id) => ({ key: String(id), height: height + (id % 5 === 0 ? 24 : 0) }));
  let active = rows;
  const render = (scopeKey: string, data: typeof rows) => (
    <DocumentFlatList scopeKey={scopeKey} data={data} CellRendererComponent={Cell}
      windowSize={7} maxToRenderPerBatch={batch} removeClippedSubviews={false}
      renderItem={({ item }) => <Text>{item.key}</Text>} />
  );
  const scroll = () => root.root.findByType(ScrollView).props;
  const cells = () => root.root.findAllByType(Cell);
  const indices = () => cells().map(cell => cell.props.index);
  const bottom = (index: number) => active.slice(0, index + 1).reduce((sum, item) => sum + item.height, 0);
  let measured = 0;
  const settle = async () => {
    for (let pass = 0; pass < 8; pass++) {
      const before = indices();
      await act(async () => {
        for (const { props } of cells()) {
          const end = bottom(props.index);
          props.onLayout(layout(end - props.item.height, props.item.height));
          measured = Math.max(measured, end);
        }
        scroll().onContentSizeChange(width, measured);
        jest.advanceTimersByTime(60);
      });
      if (indices().join() === before.join()) return;
    }
    throw new Error('列表在停止触摸后仍在反复更换行');
  };
  const move = async (y: number) => {
    expect(y + viewport).toBeLessThanOrEqual(measured);
    await act(async () => {
      scroll().onScroll({ timeStamp: Date.now(), nativeEvent: {
        contentOffset: { x: 0, y }, contentSize: { width, height: measured },
        layoutMeasurement: { width, height: viewport },
      } });
    });
    await settle();
    const visible = active.map((_, i) => i).filter(i => bottom(i) > y && bottom(i - 1) < y + viewport);
    expect(indices()).toEqual(expect.arrayContaining(visible));
    expect(cells().length).toBeLessThan(active.length);
  };
  const stop = async () => {
    await act(async () => {
      scroll().onScrollEndDrag({ nativeEvent: { velocity: { x: 0, y: 0 } } });
      scroll().onMomentumScrollEnd({});
    });
    await settle();
    const stopped = indices();
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(indices()).toEqual(stopped);
    return stopped;
  };

  try {
    await act(async () => { root = TestRenderer.create(render('all', rows)); });
    expect(indices()).toEqual([0, 1]);
    await act(async () => { scroll().onLayout(layout(0, viewport)); });
    await settle();
    await act(async () => { jest.advanceTimersByTime(1000); });
    await settle();
    expect(measured).toBeLessThan(viewport * 2);
    await act(async () => { scroll().onScrollBeginDrag({}); });
    await settle();
    expect(measured).toBeGreaterThanOrEqual(viewport * 2.5);
    const step = Math.round(viewport * 1.3);
    const end = bottom(rows.length - 1) - viewport;
    for (let y = step; y < end; y += step) await move(y);
    await move(end);
    expect(indices()).toContain(count - 1);
    for (let y = end - step; y > 0; y -= step) await move(y);
    await move(0);
    await move(1800);
    const stopped = await stop();
    const original = root!.root.findByType(FlatList).instance;
    await act(async () => { root.update(render('all', rows.slice())); });
    expect(root!.root.findByType(FlatList).instance).toBe(original);
    expect(indices()).toEqual(stopped);
    active = rows.filter((_, i) => i !== 7 && i !== count - 1);
    measured = 0;
    await act(async () => { root.update(render('selected', active)); });
    expect(indices()).toEqual([0, 1]);
    expect(root!.root.findByType(FlatList).instance).not.toBe(original);
    await act(async () => { scroll().onLayout(layout(0, viewport)); });
    await settle();
    await move(0);
    await act(async () => { scroll().onScrollBeginDrag({}); });
    for (let i = 1; i <= 5; i++) await move(step * i);
    await stop();
  } finally {
    await act(async () => { root?.unmount(); });
    jest.clearAllTimers();
    jest.useRealTimers();
    Object.defineProperty(Platform, 'OS', descriptor);
  }
});
