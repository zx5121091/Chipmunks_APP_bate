import TestRenderer, { act } from 'react-test-renderer';
import { StyleSheet, Text } from 'react-native';
import { AppModalHeader } from '../AppModalHeader';
import { AppPressable } from '../AppPressable';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light }) }));
jest.mock('@/components/AppIcon', () => ({ AppIcon: 'Icon' }));

it('reserves two lines for supplier summaries and exposes the whole selected name', async () => {
  const render = (subtitle: string) => <AppModalHeader title="分配供应商" subtitle={subtitle} subtitleLines={2} />;
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(render('选择供应商后保存')); });
  const description = () => root.root.findAllByType(Text)[1];
  const initialHeight = StyleSheet.flatten(description().props.style).height;
  expect(initialHeight).toBeGreaterThan(0);
  const selected = '将分配给：' + '上海电子配件有限公司'.repeat(6);
  await act(async () => { root.update(render(selected)); });
  expect(description().props).toMatchObject({ numberOfLines: 2, accessibilityLabel: selected });
  expect(StyleSheet.flatten(description().props.style).height).toBe(initialHeight);
  await act(async () => { root.unmount(); });
});

it.each([false, true])('reserves the close target during work even if the callback is withheld (compact=%s)', async compact => {
  const close = jest.fn();
  const header = (busy: boolean, withhold = false) => (
    <AppModalHeader title="改标打印" compact={compact} subtitle="一段在窄屏上需要换行的说明"
      onClose={withhold ? undefined : close} closeDisabled={busy} />
  );
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(header(false)); });
  const button = () => root.root.findByType(AppPressable);
  const initial = button();
  for (const withhold of [true, false]) {
    await act(async () => { root.update(header(true, withhold)); });
    expect(button()).toBe(initial);
    expect(StyleSheet.flatten(initial.props.style)).toMatchObject({ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET });
    expect(initial.props).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
    expect(initial.props.onPress).toBeUndefined();
  }
  expect(close).not.toHaveBeenCalled();
  await act(async () => { root.update(header(false)); });
  expect(button()).toBe(initial);
  expect(initial.props.disabled).toBe(false);
  await act(async () => { initial.props.onPress(); });
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => { root.update(<AppModalHeader title="应用更新" />); });
  expect(root.root.findAllByType(AppPressable)).toHaveLength(0);
  await act(async () => { root.unmount(); });
});
