import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { Animated, Modal, type ModalProps } from 'react-native';
import { ModalMotionContext, useMotionPresence, useRetainedValue } from '@/components/AppMotion';
import { useOverlayPresence } from '@/hooks/useOverlayActivity';

type AppModalProps = ModalProps & {
  initialFocusRef?: RefObject<{ focus: () => void } | null>;
};

/** Owns visual dismissal even when business state/selected record is cleared immediately. */
export function AppModal({ visible = true, children, animationType, onRequestClose, onShow, initialFocusRef, ...props }: AppModalProps) {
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

  const motionStyle = useMemo(() => ({
    flex: 1,
    opacity: progress,
    transform: present && animationType === 'slide'
      ? [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }]
      : [],
  }), [animationType, present, progress]);

  if (!present) return null;
  return <Modal {...props} visible animationType="none"
    onShow={initialFocusRef ? handleShow : onShow}
    onRequestClose={event => { if (visible) onRequestClose?.(event); }}>
    <ModalMotionContext.Provider value={progress}>
      <Animated.View pointerEvents={visible ? 'auto' : 'none'} accessibilityElementsHidden={!visible} style={motionStyle}>
        {visible && children != null ? children : last}
      </Animated.View>
    </ModalMotionContext.Provider>
  </Modal>;
}
