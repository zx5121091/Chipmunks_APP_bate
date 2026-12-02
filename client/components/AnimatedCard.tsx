import React from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { AppPressable } from '@/components/AppPressable';
import { APP_MOTION } from '@/constants/motion';

interface AnimatedCardProps {
  onPress?: () => void;
  onLongPress?: () => void;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  disablePressAnimation?: boolean;
}

export function AnimatedCard({ onPress, onLongPress, children, style, disabled = false,
  disablePressAnimation = false }: AnimatedCardProps) {
  if (disablePressAnimation) {
    // Expandable document cards must not fade or create animated transform layers
    // while their size changes; keep a plain touch target for press/long press.
    const target = (
      <AppPressable feedback="none" onPress={onPress} onLongPress={onLongPress}
        disabled={disabled || (!onPress && !onLongPress)} style={styles.touchTarget}>
        {children}
      </AppPressable>
    );
    return style ? <View style={style}>{target}</View> : target;
  }
  return <Animated.View style={style}>
    <AppPressable onPress={onPress} onLongPress={onLongPress}
      motionScale={APP_MOTION.cardScale}
      disabled={disabled || (!onPress && !onLongPress)} style={styles.touchTarget}>
      {children}
    </AppPressable>
  </Animated.View>;
}

const styles = StyleSheet.create({ touchTarget: { width: '100%' } });
