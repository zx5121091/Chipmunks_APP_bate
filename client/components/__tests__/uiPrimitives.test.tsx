import TestRenderer, { act } from 'react-test-renderer';
import { ActivityIndicator, Animated, Dimensions, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Colors, Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS, getUiActionColors, getUiPrimaryLight, getUiSurface } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import { AppModalActions } from '../AppModalActions';
import { WarehouseChoice } from '../WarehouseChoice';
import { AppPressable } from '../AppPressable';
import { AppFormField } from '../AppFormField';
import { AppPillToast } from '../AppPillToast';
import { CustomAlert } from '../CustomAlert';
import { UiListItem, UiPageHeader, UiToolbarButton } from '../UiRedesign';
import { AnimatedButton } from '../AnimatedButton';
import { UiSwitch, UiSwitchVisual } from '../UiSwitch';

jest.mock('@/hooks/useTheme', () => ({ useTheme: jest.fn() }));
jest.mock('@/utils/feedback', () => ({
  feedbackCancel: jest.fn(),
  feedbackConfirm: jest.fn(),
  feedbackDeleted: jest.fn(),
}));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));

const setTheme = (colorScheme: 'light' | 'dark') => {
  jest.mocked(useTheme).mockReturnValue({
    theme: Colors[colorScheme],
    isDark: colorScheme === 'dark',
    colorScheme,
  });
};

const getTextContent = (value: unknown): string => {
  if (Array.isArray(value)) {
    return value.map(getTextContent).join('');
  }

  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

const findText = (root: TestRenderer.ReactTestRenderer, value: string) =>
  root.root
    .findAll((node) => getTextContent(node.props.children) === value)
    .find((node) => node.props.style !== undefined);

describe('shared UI visual contracts', () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    setTheme('light');
  });

  it('fits inline toolbar actions to content without shrinking touch targets or changing other compact buttons', async () => {
    setTheme('light');
    let root: TestRenderer.ReactTestRenderer | undefined;
    const press = jest.fn();
    try {
      await act(async () => {
        root = TestRenderer.create(<View>
          <UiToolbarButton compact fitContent label="换物料" onPress={press} />
          <UiToolbarButton compact fitContent disabled icon="plus" label="加一组" onPress={press} />
          <UiToolbarButton compact label="确认打印" containerStyle={{ flex: 1 }} onPress={press} />
        </View>);
      });
      const [change, add, print] = root!.root.findAllByType(UiToolbarButton);
      const slot = (button: TestRenderer.ReactTestInstance) => StyleSheet.flatten(button.findByType(Animated.View).props.style);
      const touch = (button: TestRenderer.ReactTestInstance) => button.findByType(AppPressable);
      for (const button of [change, add]) {
        expect(slot(button)).toMatchObject({ flexGrow: 0, flexShrink: 1, maxWidth: '100%', minWidth: MIN_TOUCH_TARGET });
        expect(StyleSheet.flatten(touch(button).props.style)).toMatchObject({
          width: 'auto', minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET,
        });
      }
      expect(touch(add).props.disabled).toBe(true);
      expect(slot(print)).toEqual({ flex: 1 });
      expect(StyleSheet.flatten(touch(print).props.style).width).toBe('100%');
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it('bounds toolbar padding in a fixed-width modal when a small window grows to tablet size', async () => {
    const originalWindow = Dimensions.get('window');
    const originalScreen = Dimensions.get('screen');
    let root: TestRenderer.ReactTestRenderer | undefined;
    const resize = (width: number, height: number) => {
      const viewport = { width, height, scale: 1, fontScale: 1.3 };
      Dimensions.set({ window: viewport, screen: viewport });
    };
    try {
      resize(320, 640);
      const outer = { flex: 1, minWidth: 0 };
      await act(async () => {
        root = TestRenderer.create(<UiToolbarButton label="确认另建并打印" icon="printer" onPress={jest.fn()} containerStyle={outer} />);
      });
      const narrow = StyleSheet.flatten(root!.root.findByType(AnimatedButton).props.style).paddingHorizontal;
      await act(async () => { resize(1024, 1366); });
      const button = root!.root.findByType(AnimatedButton);
      const wide = StyleSheet.flatten(button.props.style);
      expect(wide.paddingHorizontal).toBeGreaterThanOrEqual(narrow);
      expect(wide.paddingHorizontal).toBeLessThanOrEqual(16);
      expect(wide.height).toBe(MIN_TOUCH_TARGET);
      expect(wide.minHeight).toBeGreaterThanOrEqual(48);
      expect(button.props.containerStyle).toBe(outer);
      expect(root!.root.findAllByType(Text).some(node => node.props.children === '确认另建并打印')).toBe(true);
      await act(async () => { resize(320, 640); });
      expect(StyleSheet.flatten(root!.root.findByType(AnimatedButton).props.style).paddingHorizontal).toBe(narrow);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      Dimensions.set({ window: originalWindow, screen: originalScreen });
    }
  });

  it.each(['light', 'dark'] as const)('shares action hierarchy across choices, toolbar and dialog in %s', async scheme => {
    setTheme(scheme);
    const theme = Colors[scheme];
    const press = jest.fn();
    let root: TestRenderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        root = TestRenderer.create(<>
          <UiToolbarButton compact label="打印" primary onPress={press} />
          <AppModalActions primaryLabel="提交" onPrimaryPress={press} secondaryLabel="取消" onSecondaryPress={press} />
          <WarehouseChoice selected label="上海花栗鼠" role="radio" onPress={press} />
          <WarehouseChoice selected={false} label="无锡笃能" disabled onPress={press} />
          <WarehouseChoice selected label="上海花栗鼠" busy onPress={press} />
        </>);
      });
      const [toolbar, cancel, submit, selected, unavailable, switching] = root!.root.findAllByType(AppPressable);
      const style = (node: TestRenderer.ReactTestInstance) => StyleSheet.flatten(node.props.style);
      for (const node of [toolbar, cancel, submit, selected, unavailable]) {
        expect(style(node).minHeight).toBeGreaterThanOrEqual(48);
        expect(style(node).borderRadius).toBe(UI_REDESIGN_TOKENS.radius.control);
      }
      for (const node of [toolbar, submit, selected]) {
        expect(style(node).backgroundColor).toBe(theme.primary);
      }
      expect(style(cancel).backgroundColor).toBe(theme.backgroundDefault);
      expect(style(unavailable).backgroundColor).toBe(theme.backgroundInset);
      expect(unavailable.props.disabled).toBe(true);
      expect(switching.props.disabled).toBe(true);
      expect(style(switching)).toEqual(style(selected));
      expect(selected.props.accessibilityState.checked).toBe(true);
      expect(getUiActionColors(theme, 'danger').backgroundColor).toBe(theme.error);
      expect(getUiActionColors(theme, 'text').color).toBe(theme.accent);
      if (scheme === 'dark') expect(getUiPrimaryLight(theme)).toBeUndefined();
    } finally {
      if (root) await act(async () => root!.unmount());
    }
  });

  it('keeps header hit areas stable and recomputes card geometry on resize', async () => {
    const original = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
    let root: TestRenderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        root = TestRenderer.create(<>
          <UiPageHeader title="出库订单" subtitle="查询订单和出库记录" onBack={jest.fn()} />
          <UiListItem title="同步助手" icon="monitor" color={Colors.light.primary} onPress={jest.fn()} />
        </>);
      });
      for (const [width, fontScale] of [[320, 1.3], [349, 1], [360, 1.3], [600, 1], [768, 1], [1024, 1.3], [320, 1]]) {
        const viewport = { width, height: 640, scale: 1, fontScale };
        await act(async () => { Dimensions.set({ window: viewport, screen: viewport }); });
        const header = root!.root.findByType(UiPageHeader).findByType(AppPressable);
        expect(StyleSheet.flatten(header.props.style)).toMatchObject({ width: 48, height: 48 });
        const item = root!.root.findByType(AnimatedButton);
        expect(StyleSheet.flatten(item.props.style)).toMatchObject(getUiSurface(Colors.light));
      }
    } finally {
      if (root) await act(async () => root!.unmount());
      Dimensions.set(original);
    }
  });

  it('keeps feedback text legible in light and dark themes', async () => {
    let root: TestRenderer.ReactTestRenderer | undefined;

    try {
      await act(async () => {
        root = TestRenderer.create(<AppPillToast text="扫码成功" type="success" />);
      });
      const lightText = findText(root!, '扫码成功');
      expect(lightText).toBeDefined();
      expect(lightText!.props.style[1].color).toBe(Colors.light.black);

      setTheme('dark');
      await act(async () => {
        root!.update(<AppPillToast text="扫码成功" type="success" />);
      });
      const darkText = findText(root!, '扫码成功');
      expect(darkText!.props.style[1].color).toBe(Colors.dark.buttonPrimaryText);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it('emphasizes the supplied error type and replaces both lines on success', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      root = TestRenderer.create(<AppPillToast text="请核对数量后重新扫描" errorTitle="二维码数量无效" type="error" />);
    });
    try {
      const title = findText(root, '二维码数量无效');
      const detail = findText(root, '请核对数量后重新扫描');
      expect(title?.props.style.fontWeight).toBe('800');
      expect(detail?.props.style.fontWeight).toBe('500');
      expect(root.root.findAllByProps({ accessibilityRole: 'alert' }).length).toBeGreaterThan(0);
      await act(async () => { root.update(<AppPillToast text="录入成功" type="success" />); });
      expect(findText(root, '二维码数量无效')).toBeUndefined();
      expect(findText(root, '录入成功')).toBeDefined();
    } finally {
      await act(async () => { root.unmount(); });
    }
  });

  it('keeps long error feedback fully wrapped instead of truncating it', async () => {
    let root: TestRenderer.ReactTestRenderer | undefined;
    const message = '扫码失败：二维码无法解析，请检查识别规则与物料绑定后重新扫描。'.repeat(3);

    try {
      await act(async () => {
        root = TestRenderer.create(<AppPillToast text={message} type="error" />);
      });
      const errorText = root!.root.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert');
      expect(findText(root!, '扫码失败')).toBeDefined();
      expect(findText(root!, message.slice('扫码失败：'.length))).toBeDefined();
      expect(errorText!.props.numberOfLines).toBeUndefined();
      expect(errorText!.props.style).toContainEqual(expect.objectContaining({ flexShrink: 1, textAlign: 'left' }));
      expect(root!.root.findAllByProps({ pointerEvents: 'none' }).length).toBeGreaterThan(0);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it('uses semantic typography in form fields and long dialogs', async () => {
    let root: TestRenderer.ReactTestRenderer | undefined;

    try {
      await act(async () => {
        root = TestRenderer.create(
          <AppFormField label="型号" hint="用于匹配物料绑定">
            <Text>输入框</Text>
          </AppFormField>
        );
      });
      const label = findText(root!, '型号');
      const hint = findText(root!, '用于匹配物料绑定');
      expect(label!.props.style).toMatchObject(Typography.formLabel);
      expect(hint!.props.style).toMatchObject(Typography.formHint);

      await act(async () => {
        root!.update(
          <CustomAlert
            visible
            title="确认操作"
            message={'这是一段需要滚动查看的提示内容。'.repeat(12)}
            onClose={jest.fn()}
          />
        );
      });
      const scrollableMessage = root!.root
        .findAllByType(ScrollView)
        .find((node) => node.props.showsVerticalScrollIndicator);
      expect(scrollableMessage).toBeDefined();
      expect(scrollableMessage!.props.style).toMatchObject({ maxHeight: expect.any(Number) });
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it('keeps header loading feedback accessible and prevents duplicate presses', async () => {
    let root: TestRenderer.ReactTestRenderer | undefined;

    try {
      await act(async () => {
        root = TestRenderer.create(
          <UiPageHeader
            title="采购入库"
            onBack={jest.fn()}
            rightIcon="refresh-cw"
            rightLabel="刷新"
            rightLoading
            onRightPress={jest.fn()}
          />
        );
      });
      const refreshAction = root!.root
        .findAllByType(TouchableOpacity)
        .find((node) => node.props.accessibilityLabel === '刷新');

      expect(refreshAction).toBeDefined();
      expect(refreshAction!.props.disabled).toBe(true);
      expect(refreshAction!.props.accessibilityState).toEqual({ disabled: true, busy: true });
      expect(root!.root.findAllByType(ActivityIndicator)).toHaveLength(1);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it('uses a larger green/gray switch with a white thumb and one accessible toggle action', async () => {
    let root: TestRenderer.ReactTestRenderer | undefined;
    const change = jest.fn();
    const content = (checked: boolean, disabled = false) => <UiListItem
      title="操作提示音" icon="radio" color={Colors.light.primary} compact
      switchValue={checked} onSwitchChange={change} disabled={disabled} />;
    const control = () => root!.root.findAll(node => node.props.accessibilityRole === 'switch' &&
      typeof node.props.onPress === 'function').at(-1)!;
    const track = () => StyleSheet.flatten(root!.root.findByProps({ testID: 'ui-switch-track' }).props.style);
    const thumb = () => StyleSheet.flatten(root!.root.findByProps({ testID: 'ui-switch-thumb' }).props.style);
    try {
      await act(async () => { root = TestRenderer.create(content(false)); });
      expect(track()).toMatchObject({ width: 60, height: 34, borderRadius: 17,
        backgroundColor: Colors.light.tagGray, alignItems: 'flex-start' });
      expect(thumb()).toMatchObject({ width: 28, height: 28, borderRadius: 14, backgroundColor: Colors.light.white });
      expect(control().props.accessibilityState).toEqual({ checked: false, disabled: false });
      expect(control().props['aria-checked']).toBe(false);
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(1);
      expect(change).toHaveBeenLastCalledWith(true);
      setTheme('dark');
      await act(async () => { root!.update(content(true)); });
      expect(track()).toMatchObject({ backgroundColor: Colors.dark.success, alignItems: 'flex-end' });
      expect(thumb().backgroundColor).toBe(Colors.dark.white);
      expect(control().props.accessibilityState.checked).toBe(true);
      expect(control().props['aria-checked']).toBe(true);
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(2);
      expect(change).toHaveBeenLastCalledWith(false);
      await act(async () => { root!.update(content(true, true)); });
      expect(control().props['aria-disabled']).toBe(true);
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(2);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });

  it.each(['light', 'dark'] as const)('keeps the compact %s switch easy to touch and toggles once without a nested visual action', async scheme => {
    setTheme(scheme);
    const change = jest.fn();
    let root: TestRenderer.ReactTestRenderer | undefined;
    const content = (value: boolean, disabled = false) => <UiSwitch size="compact" value={value}
      onValueChange={change} accessibilityLabel="启用规则测试" disabled={disabled} />;
    const control = () => root!.root.findAll(node => node.props.accessibilityRole === 'switch' &&
      typeof node.props.onPress === 'function').at(-1)!;
    const track = () => StyleSheet.flatten(root!.root.findByProps({ testID: 'ui-switch-track' }).props.style);
    try {
      await act(async () => { root = TestRenderer.create(content(false)); });
      const visual = root!.root.findByType(UiSwitchVisual).findAllByType(View)[0];
      expect(visual.props.pointerEvents).toBe('none');
      expect(StyleSheet.flatten(visual.props.style)).toMatchObject({ width: 52, height: 44, flexShrink: 0 });
      expect(track()).toMatchObject({ width: 48, height: 28, borderRadius: 14,
        backgroundColor: Colors[scheme].tagGray, alignItems: 'flex-start' });
      expect(StyleSheet.flatten(root!.root.findByProps({ testID: 'ui-switch-thumb' }).props.style))
        .toMatchObject({ width: 22, height: 22, borderRadius: 11, backgroundColor: Colors[scheme].white });
      expect(control().props.accessibilityState).toEqual({ checked: false, disabled: false });
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(1);
      expect(change).toHaveBeenLastCalledWith(true);
      await act(async () => { root!.update(content(true)); });
      expect(track()).toMatchObject({ backgroundColor: Colors[scheme].success, alignItems: 'flex-end' });
      expect(control().props.accessibilityState.checked).toBe(true);
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(2);
      expect(change).toHaveBeenLastCalledWith(false);
      await act(async () => { root!.update(content(true, true)); });
      await act(async () => { control().props.onPress(); });
      expect(change).toHaveBeenCalledTimes(2);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });
});
