import { use, useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { Animated, Modal, Platform, type ModalProps } from 'react-native';
import { SafeAreaFrameContext } from 'react-native-safe-area-context';
import { ModalMotionContext, useMotionPresence, useRetainedValue } from '@/components/AppMotion';
import { useOverlayPresence } from '@/hooks/useOverlayActivity';

type AppModalProps = ModalProps & {
  initialFocusRef?: RefObject<{ focus: () => void } | null>;
};

/** Owns visual dismissal even when business state/selected record is cleared immediately. */
export function AppModal({
  visible = true, children, animationType, onRequestClose, onShow, initialFocusRef, style, ...props
}: AppModalProps) {
  const { present, progress } = useMotionPresence(Boolean(visible));
  useOverlayPresence(present);
  const last = useRetainedValue(Boolean(visible) && children != null, children);
  const nativeModalShown = useRef(false);

  useLayoutEffect(() => {
    if (!present) nativeModalShown.current = false;
    // A reopened modal can reuse the native window while the exit animation is running.
    if (visible && nativeModalShown.current) initialFocusRef?.current?.focus();
  }, [initialFocusRef, present, visible]);

  const handleShow: NonNullable<ModalProps['onShow']> = useCallback(event => {
    nativeModalShown.current = true;
    if (visible) initialFocusRef?.current?.focus();
    onShow?.(event);
  }, [initialFocusRef, onShow, visible]);

  // Android Fabric first subtracts the system bars, then reports the full edge-to-edge dialog.
  // Use the measured activity frame from Expo Router for both passes. Each overlay still owns its padding.
  const frame = present && Platform.OS === 'android' ? use(SafeAreaFrameContext) : null;
  const windowStyle = useMemo<ModalProps['style']>(() => {
    if (!frame || frame.width <= 0 || frame.height <= 0) return style;
    return [{ flex: 0, width: frame.width, height: frame.height }, style];
  }, [frame, style]);

  const motionStyle = useMemo(() => ({
    flex: 1,
    opacity: progress,
    transform: present && animationType === 'slide'
      ? [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }]
      : [],
  }), [animationType, present, progress]);

  if (!present) return null;
  return <Modal {...props} visible animationType="none" style={windowStyle}
    onShow={initialFocusRef ? handleShow : onShow}
    onRequestClose={event => { if (visible) onRequestClose?.(event); }}>
    <ModalMotionContext.Provider value={progress}>
      <Animated.View pointerEvents={visible ? 'auto' : 'none'} accessibilityElementsHidden={!visible} style={motionStyle}>
        {visible && children != null ? children : last}
      </Animated.View>
    </ModalMotionContext.Provider>
  </Modal>;
}
