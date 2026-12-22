import TestRenderer, { act } from 'react-test-renderer';
import { Animated, Dimensions, StyleSheet, Text } from 'react-native';
import { AppPressable } from '@/components/AppPressable';
import { Typography } from '@/constants/theme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import { UpdateAction, UpdatePanel } from './UpdatePanel';

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));

it.each([
  { width: 1080 / 2.75, height: 2400 / 2.75, scale: 2.75, fontScale: 1 },
  { width: 320, height: 440, scale: 1.5, fontScale: 1.3 },
])('centers check and apply actions at the same minimum width and larger type before and during work at $width dp', async viewport => {
  const window = Dimensions.get('window');
  const screen = Dimensions.get('screen');
  const onPress = jest.fn();
  let tree: TestRenderer.ReactTestRenderer | undefined;
  const panel = (busy: boolean) => (
    <UpdatePanel title="应用更新">
      <UpdateAction label={busy ? '检查中…' : '检查 APK 更新'} disabled={busy} onPress={onPress} />
      <UpdateAction label={busy ? '处理中…' : '检查热更新'} disabled={busy} onPress={onPress} />
      <UpdateAction label={busy ? '正在应用…' : '立即应用'} disabled={busy} onPress={onPress} />
    </UpdatePanel>
  );
  try {
    Dimensions.set({ window: viewport, screen: viewport });
    for (const busy of [false, true]) {
      await act(async () => {
        if (tree) tree.update(panel(busy));
        else tree = TestRenderer.create(panel(busy));
      });
      const actions = tree!.root.findAllByType(UpdateAction);
      expect(actions).toHaveLength(3);
      for (const action of actions) {
        const slot = StyleSheet.flatten(action.findByType(Animated.View).props.style);
        const touch = action.findByType(AppPressable);
        const label = StyleSheet.flatten(touch.findByType(Text).props.style);
        expect(slot).toMatchObject({ alignSelf: 'center', flexGrow: 0, minWidth: '60%', maxWidth: '100%' });
        expect(label).toMatchObject({ fontSize: Typography.body.fontSize, lineHeight: Typography.body.lineHeight, fontWeight: '700' });
        expect(label.fontSize).toBeGreaterThan(Typography.smallMedium.fontSize);
        expect(slot.width).toBeUndefined();
        expect(StyleSheet.flatten(touch.props.style)).toMatchObject({
          width: 'auto', minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET,
        });
        expect(touch.props.disabled).toBe(busy);
      }
    }
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    Dimensions.set({ window, screen });
  }
});
