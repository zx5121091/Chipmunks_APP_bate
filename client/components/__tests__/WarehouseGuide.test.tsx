import TestRenderer, { act } from 'react-test-renderer';
import { Dimensions, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionSurface } from '../AppMotion';
import { AppPressable } from '../AppPressable';
import { WarehouseGuide, shouldShowWarehouseGuide } from '../WarehouseGuide';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light }) }));
jest.mock('@/hooks/useAppMotion', () => ({ useAppMotion: () => true }));
jest.mock('@/utils/feedback', () => ({ feedbackCancel: jest.fn(), feedbackConfirm: jest.fn() }));

it('shows the guide only for installations without data or a warehouse', () => {
  expect(shouldShowWarehouseGuide({ hasBusinessData: false, hasWarehouseConfig: false })).toBe(true);
  expect(shouldShowWarehouseGuide({ hasBusinessData: false, hasWarehouseConfig: true })).toBe(false);
  expect(shouldShowWarehouseGuide({ hasBusinessData: true, hasWarehouseConfig: false })).toBe(false);
});

it('keeps both actions and the default warehouse hint reachable in a short window with large text', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const original = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
  const small = { width: 320, height: 360, scale: 1, fontScale: 1.3 };
  const onSkip = jest.fn();
  const onCreate = jest.fn();
  let root: TestRenderer.ReactTestRenderer | undefined;
  try {
    Dimensions.set({ window: small, screen: small });
    await act(async () => {
      root = TestRenderer.create(<WarehouseGuide visible onSkip={onSkip} onGoToSettings={onCreate} />);
    });
    const viewport = root!.root.findAllByType(View).find(node => node.props.testID === 'app-modal-viewport')!;
    const scroll = root!.root.findByType(ScrollView);
    await act(async () => {
      viewport.props.onLayout({ nativeEvent: { layout: { height: 248 } } });
      scroll.props.onContentSizeChange(280, 420);
    });
    expect(StyleSheet.flatten(root!.root.findByType(MotionSurface).props.style)).toMatchObject({
      width: 280, maxHeight: 248,
    });
    expect(scroll.props.scrollEnabled).toBe(true);
    expect(scroll.findAllByType(Text).some(node => String(node.props.children).includes('默认仓库'))).toBe(true);
    const actions = scroll.findAllByType(AppPressable);
    expect(actions.map(button => button.findByType(Text).props.children)).toEqual(['跳过并继续', '去建仓库']);
    for (const button of actions) expect(StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(48);
    await act(async () => { actions[0].props.onPress(); });
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onCreate).not.toHaveBeenCalled();
    await act(async () => { actions[1].props.onPress(); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    await act(async () => { root!.root.findByType(Modal).props.onRequestClose(); });
    expect(onSkip).toHaveBeenCalledTimes(2);
    expect(onCreate).toHaveBeenCalledTimes(1);
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    Dimensions.set(original);
  }
});
