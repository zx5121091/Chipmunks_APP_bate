import { Animated, Modal, Text } from 'react-native';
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
