import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Dimensions, StyleSheet, Text, View } from 'react-native';
import { Colors } from '@/constants/theme';
import type { SyncConnectionSnapshot } from '@/utils/syncConnection';
import { WarehouseConnectionStatus } from '../WarehouseConnectionStatus';

const mockListeners = new Set<() => void>();
let mockConnection: SyncConnectionSnapshot;

jest.mock('@/utils/syncConnection', () => ({
  getSyncConnectionSnapshot: () => mockConnection,
  subscribeSyncConnection: (listener: () => void) => {
    mockListeners.add(listener);
    return () => { mockListeners.delete(listener); };
  },
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light }),
}));

const config = { ip: '192.0.2.1', port: '8080' };
const collectText = (children: unknown): string => Array.isArray(children)
  ? children.map(collectText).join('') : typeof children === 'string' ? children : '';
let root: TestRenderer.ReactTestRenderer | undefined;

function statusTexts() {
  return root!.root.findAllByType(Text).map(node => collectText(node.props.children));
}

async function render(props: React.ComponentProps<typeof WarehouseConnectionStatus>) {
  await act(async () => {
    const element = <WarehouseConnectionStatus {...props} />;
    if (root) root.update(element);
    else root = TestRenderer.create(element);
  });
}

async function publish(connection: SyncConnectionSnapshot) {
  await act(async () => {
    mockConnection = connection;
    mockListeners.forEach(listener => listener());
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers();
  mockConnection = { config: null, status: 'idle' };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  mockListeners.clear();
  jest.useRealTimers();
});

it('keeps ERP verification separate from the shared sync assistant connection', async () => {
  await render({ erpStatus: 'waiting' });
  expect(statusTexts()).toEqual(['ERP单据 等待单据', '同步助手 未配置']);
  expect(mockListeners.size).toBe(1);

  await render({ erpStatus: 'checking' });
  await publish({ config, status: 'idle' });
  expect(statusTexts()).toEqual(['ERP单据 核验中', '同步助手 待检测']);
  await publish({ config, status: 'testing' });
  expect(statusTexts()).toEqual(['ERP单据 核验中', '同步助手 检测中']);
  await publish({ config, status: 'success' });
  expect(statusTexts()).toEqual(['ERP单据 核验中', '同步助手 已连接']);

  await render({ erpStatus: 'verified' });
  await publish({ config, status: 'disconnected' });
  expect(statusTexts()).toEqual(['ERP单据 已核验', '同步助手 未连接']);
  await publish({ config, status: 'error' });
  expect(statusTexts()).toEqual(['ERP单据 已核验', '同步助手 未连接']);
  const views = root!.root.findAllByType(View).map(node => StyleSheet.flatten(node.props.style));
  expect(views).toContainEqual(expect.objectContaining({ backgroundColor: Colors.light.error }));
  expect(mockListeners.size).toBe(1);
  await act(async () => root!.unmount());
  root = undefined;
  expect(mockListeners.size).toBe(0);
});

it('ends the verified status at the latest deadline without changing the helper status', async () => {
  await publish({ config, status: 'success' });
  const start = Date.now();
  await render({ erpStatus: 'verified', verifiedUntil: start + 1000 });
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  await render({ erpStatus: 'verified', verifiedUntil: start + 1500 });
  await act(async () => { await jest.advanceTimersByTimeAsync(999); });
  expect(statusTexts()).toEqual(['ERP单据 已核验', '同步助手 已连接']);
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(statusTexts()).toEqual(['ERP单据 待核验', '同步助手 已连接']);
});

it('rechecks elapsed verification on resume and releases the AppState listener', async () => {
  const remove = jest.fn();
  const appState = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove });
  try {
    const start = Date.now();
    await render({ erpStatus: 'verified', verifiedUntil: start + 1000 });
    expect(statusTexts()[0]).toBe('ERP单据 已核验');
    const listeners = appState.mock.calls.filter(([event]) => event === 'change');
    expect(listeners.length).toBeGreaterThan(0);
    jest.setSystemTime(start + 1100);
    await act(async () => { listeners.forEach(([, listener]) => listener('active')); });
    expect(statusTexts()[0]).toBe('ERP单据 待核验');
    await act(async () => root!.unmount());
    root = undefined;
    expect(remove).toHaveBeenCalled();
    expect(mockListeners.size).toBe(0);
  } finally {
    appState.mockRestore();
  }
});

it('uses theme colors and allows both status groups to wrap across responsive widths', async () => {
  const originalWindow = Dimensions.get('window');
  const originalScreen = Dimensions.get('screen');
  const resize = (width: number) => {
    const viewport = { width, height: 640, scale: 1, fontScale: 1.3 };
    Dimensions.set({ window: viewport, screen: viewport });
  };
  try {
    resize(320);
    await publish({ config, status: 'success' });
    await render({ erpStatus: 'cached' });
    for (const width of [320, 360, 600, 768, 1024, 320]) {
      await act(async () => resize(width));
      expect(statusTexts()).toEqual(['ERP单据 缓存待核验', '同步助手 已连接']);
      const viewStyles = root!.root.findAllByType(View).map(node => StyleSheet.flatten(node.props.style));
      expect(viewStyles).toContainEqual(expect.objectContaining({ flexWrap: 'wrap' }));
      expect(viewStyles).toContainEqual(expect.objectContaining({ backgroundColor: Colors.light.warning }));
      expect(viewStyles).toContainEqual(expect.objectContaining({ backgroundColor: Colors.light.success }));
    }
  } finally {
    await act(async () => Dimensions.set({ window: originalWindow, screen: originalScreen }));
  }
});
