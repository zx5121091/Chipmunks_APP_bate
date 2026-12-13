import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { ScrollView, Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { AppModalHeader } from '@/components/AppModalHeader';
import { AppModalFlowActions, createModalFlow } from '@/components/AppModalFlow';
import { Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MotionContent } from '@/components/AppMotion';

export interface RuleChoice { value: string; label: string; disabled?: boolean }

export function RuleOptionPicker({ title, options, value, onSelect, onClose, detail, onPrevious, visible = true }: {
  title: string; options: RuleChoice[]; value?: string;
  onSelect: (value: string) => void; onClose: () => void;
  detail?: string; onPrevious?: () => void;
  visible?: boolean;
}) {
  const { theme, isDark } = useTheme();
  const flow = createModalFlow({ onClose });
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => flow.requestBack(onPrevious)}>
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'} safeAreaEdges={['top', 'bottom', 'left', 'right']} disableAutoScroll>
        <View style={{ flex: 1, paddingVertical: 16, paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX, width: '100%', maxWidth: 640, alignSelf: 'center' }}>
          <AppModalHeader title={title} onClose={flow.headerClose} />
          <MotionContent contentKey={title} style={{ flex: 1 }}><ScrollView key={title} keyboardShouldPersistTaps="handled">
            {detail !== undefined && <Text selectable style={{ ...Typography.small, color: theme.textPrimary,
              padding: 12, marginBottom: 12, backgroundColor: theme.backgroundDefault, borderRadius: UI_REDESIGN_TOKENS.radius.card,
              borderWidth: 1, borderColor: theme.border }}>{detail || '【空字段】'}</Text>}
            {options.map(option => (
              <TouchableOpacity key={option.value} accessibilityRole="radio"
                accessibilityState={{ checked: option.value === value, disabled: option.disabled }}
                disabled={option.disabled} onPress={() => onSelect(option.value)}
                style={{ minHeight: 48, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12,
                  borderBottomWidth: 1, borderBottomColor: theme.border, opacity: option.disabled ? 0.4 : 1 }}>
                <AppIcon name={option.value === '__ignore__' ? 'minus-circle' : 'circle'} size={16} color={theme.textMuted} />
                <Text style={{ ...Typography.small, flex: 1, color: theme.textPrimary }}>{option.label}</Text>
                {option.value === value && <AppIcon name="check" size={18} color={theme.primary} />}
              </TouchableOpacity>
            ))}
          </ScrollView></MotionContent>
          {onPrevious && <AppModalFlowActions flow={flow} onPrevious={onPrevious} />}
        </View>
      </Screen>
    </Modal>
  );
}
