import { Animated, Modal, Platform, StyleSheet, Text, TextInput } from 'react-native';
import { SafeAreaFrameContext } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';
import { AppModal } from '../AppModal';

jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));

let root: TestRenderer.ReactTestRenderer | undefined;
let completeAnimation: ((result: { finished: boolean }) => void) | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  completeAnimation = undefined;
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: callback => { completeAnimation = callback; },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  jest.restoreAllMocks();
});

it('focuses only after the native show event and preserves the caller callback', async () => {
  const focus = jest.fn();
  const onShow = jest.fn();
  const initialFocusRef = { current: { focus } };
  const surface = (quantity: string) => (
    <AppModal initialFocusRef={initialFocusRef} onShow={onShow}><Text>{quantity}</Text></AppModal>
  );

  await act(async () => { root = TestRenderer.create(surface('10')); });
  expect(focus).not.toHaveBeenCalled();

  const event = { nativeEvent: {} };
  await act(async () => { root!.root.findByType(Modal).props.onShow(event); });
  expect(focus).toHaveBeenCalledTimes(1);
  expect(onShow).toHaveBeenCalledWith(event);

  await act(async () => { root!.update(surface('20')); });
  expect(focus).toHaveBeenCalledTimes(1);
});

it('skips focus while closing, restores focus on quick reopen, and waits for a fresh window after unmount', async () => {
  const focus = jest.fn();
  const initialFocusRef = { current: { focus } };
  const surface = (visible: boolean) => (
    <AppModal visible={visible} initialFocusRef={initialFocusRef}>
      {visible ? <Text>数量</Text> : null}
    </AppModal>
  );

  await act(async () => { root = TestRenderer.create(surface(true)); });
  await act(async () => { root!.update(surface(false)); });
  await act(async () => { root!.root.findByType(Modal).props.onShow({ nativeEvent: {} }); });
  expect(focus).not.toHaveBeenCalled();

  await act(async () => { root!.update(surface(true)); });
  expect(focus).toHaveBeenCalledTimes(1);

  await act(async () => { root!.update(surface(false)); });
  await act(async () => { completeAnimation?.({ finished: true }); });
  expect(root!.root.findAllByType(Modal)).toHaveLength(0);

  await act(async () => { root!.update(surface(true)); });
  expect(focus).toHaveBeenCalledTimes(1);
  await act(async () => { root!.root.findByType(Modal).props.onShow({ nativeEvent: {} }); });
  expect(focus).toHaveBeenCalledTimes(2);
});

const overlayStyle = { paddingHorizontal: 4 };
function modalInWindow(width: number, height: number, visible = true) {
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}>
      <AppModal transparent visible={visible} animationType="fade" style={overlayStyle}>
        <TextInput testID="modal-input" />
      </AppModal>
    </SafeAreaFrameContext.Provider>
  );
}

it('keeps an Android dialog centered from its first frame when Fabric initially excludes the system bars', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  // Redmi: 96 px status bar + 44 px navigation bar. The native dialog is edge-to-edge.
  const scale = 2.75;
  await act(async () => { root = TestRenderer.create(modalInWindow(1080 / scale, 2400 / scale)); });
  const modal = root!.root.findByType(Modal);
  const style = StyleSheet.flatten(modal.props.style);
  expect(style).toMatchObject({ flex: 0, width: 1080 / scale, height: 2400 / scale, paddingHorizontal: 4 });
  expect(root!.root.findByType(TextInput)).toBeDefined();
});

it('uses the live Android window through resize and quick reopens without remounting the input', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await act(async () => { root = TestRenderer.create(modalInWindow(349, 558)); });
  const input = root!.root.findByType(TextInput);
  const read = () => StyleSheet.flatten(root!.root.findByType(Modal).props.style);
  expect(read()).toMatchObject({ width: 349, height: 558 });
  await act(async () => { root!.update(modalInWindow(558, 320)); });
  expect(read()).toMatchObject({ width: 558, height: 320 });
  expect(root!.root.findByType(TextInput)).toBe(input);
  await act(async () => { root!.update(modalInWindow(558, 320, false)); });
  expect(read()).toMatchObject({ width: 558, height: 320 });
  await act(async () => { root!.update(modalInWindow(320, 480)); });
  expect(read()).toMatchObject({ width: 320, height: 480 });
  expect(root!.root.findByType(TextInput)).toBe(input);
});

it.each(['web', 'ios', 'android'] as const)('preserves native sizing on %s without a usable Android frame', async platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  await act(async () => { root = TestRenderer.create(modalInWindow(360, platform === 'android' ? 0 : 700)); });
  expect(root!.root.findByType(Modal).props.style).toBe(overlayStyle);
});
