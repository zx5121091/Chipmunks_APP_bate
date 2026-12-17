import { useState, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { RelabelKeyboardInsets } from '@/components/RelabelKeyboardInsets';
import { Spacing } from '@/constants/theme';

type Props = {
  overlayStyle: StyleProp<ViewStyle>;
  maxHeight?: number;
  onClose?: () => void;
  footer: ReactNode;
  children: (keyboardOpen: boolean) => ReactNode;
};

export function LabelQuantityCard({ overlayStyle, maxHeight, onClose, footer, children }: Props) {
  const [overlap, setOverlap] = useState(0);
  // Measure the full dialog. The keyboard already covers its bottom safe area.
  return (
    <View style={{ flex: 1 }}>
      <AppModalViewport style={[overlayStyle, overlap > 0 && { paddingBottom: overlap + Spacing.sm }]}>
        <AppModalCard title="修改标签数量" subtitle="确认后打印两张相同标签" size="auto"
          style={{ maxHeight }} onClose={onClose} footer={footer} pinFooter={overlap > 0}>
          {children(overlap > 0)}
        </AppModalCard>
      </AppModalViewport>
      <RelabelKeyboardInsets onChange={setOverlap} />
    </View>
  );
}
