import { useContext, useState, type ReactNode } from 'react';
import { View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalAvailableHeight, AppModalViewport } from '@/components/AppModalViewport';
import { RelabelKeyboardInsets } from '@/components/RelabelKeyboardInsets';
import { APP_MODAL_STABLE_LIST_MAX_HEIGHT } from '@/constants/modal';
import { Spacing } from '@/constants/theme';

type Props = {
  overlayStyle: StyleProp<ViewStyle>;
  maxHeight?: number;
  compact?: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  footer: ReactNode;
  children: (keyboardOpen: boolean) => ReactNode;
};

export function LabelQuantityCard({ overlayStyle, ...props }: Props) {
  return <AppModalViewport style={overlayStyle}>
    <QuantityFrame {...props} />
  </AppModalViewport>;
}

function QuantityFrame({ maxHeight, compact, onClose, closeDisabled, footer, children }: Omit<Props, 'overlayStyle'>) {
  const [overlap, setOverlap] = useState(0);
  const { height, fontScale } = useWindowDimensions();
  const viewport = useContext(AppModalAvailableHeight);
  // The management form has no trace preview. Allow space for feedback in both forms.
  const frameHeight = Math.min(
    viewport ?? height, maxHeight ?? height * 0.82, APP_MODAL_STABLE_LIST_MAX_HEIGHT,
    (compact ? 368 : 464) * Math.max(1, fontScale),
  );
  // Probe the unchanging frame itself. Its overlap already excludes the gap below it.
  const visibleHeight = Math.max(0, frameHeight - (overlap > 0 ? overlap + Spacing.sm : 0));
  return <View testID="label-quantity-frame" style={{ height: frameHeight, width: '100%', alignItems: 'center' }}>
    <AppModalCard title="修改标签数量" subtitle="确认后打印两张相同标签" size="auto"
      style={{ height: visibleHeight, maxHeight: visibleHeight }} onClose={onClose} closeDisabled={closeDisabled}
      footer={footer} compactHeader compactFooter pinFooter>
      {children(overlap > 0)}
    </AppModalCard>
    <RelabelKeyboardInsets onChange={setOverlap} />
  </View>;
}
