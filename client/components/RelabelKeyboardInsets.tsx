import { useEffect, useRef } from 'react';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { Keyboard, Platform, StyleSheet, View, useWindowDimensions, type ViewProps } from 'react-native';

const moduleName = 'WarehouseKeyboardInsets';
const AndroidInsetsView = Platform.OS === 'android' && requireOptionalNativeModule(moduleName)
  ? requireNativeView<ViewProps & { onKeyboardOverlap: (event: { nativeEvent: { height: number } }) => void }>(moduleName)
  : null;

/** Measure in the dialog's stable frame, outside any area reduced by this overlap. */
export function RelabelKeyboardInsets({ onChange }: { onChange: (height: number) => void }) {
  const probe = useRef<View>(null);
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();

  useEffect(() => {
    if (AndroidInsetsView) return;
    let active = true;
    let revision = 0;
    const clearOverlap = () => {
      revision++;
      onChange(0);
    };
    const measureOverlap = (visibleBottom: number) => {
      const measuredRevision = ++revision;
      probe.current?.measureInWindow((_x, y, _width, height) => {
        if (!active || measuredRevision !== revision) return;
        onChange(Math.max(0, Math.min(height, Math.round(y + height - visibleBottom))));
      });
    };

    if (Platform.OS === 'web') {
      const viewport = typeof window === 'undefined' ? undefined : window.visualViewport;
      if (!viewport) return;
      const update = () => {
        if (viewport.scale !== 1) clearOverlap();
        else measureOverlap(viewport.offsetTop + viewport.height);
      };
      update();
      viewport.addEventListener('resize', update);
      viewport.addEventListener('scroll', update);
      return () => {
        active = false;
        viewport.removeEventListener('resize', update);
        viewport.removeEventListener('scroll', update);
      };
    }

    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow',
      ({ endCoordinates }) => measureOverlap(endCoordinates.screenY));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', clearOverlap);
    const metrics = Keyboard.metrics();
    if (metrics) measureOverlap(metrics.screenY);
    else onChange(0);
    return () => { active = false; show.remove(); hide.remove(); };
  }, [onChange, windowHeight, windowWidth]);

  return <View ref={probe} pointerEvents="none" collapsable={false} style={StyleSheet.absoluteFill}>
    {AndroidInsetsView ? <AndroidInsetsView style={StyleSheet.absoluteFill}
      onKeyboardOverlap={({ nativeEvent }) => onChange(nativeEvent.height)} /> : null}
  </View>;
}
