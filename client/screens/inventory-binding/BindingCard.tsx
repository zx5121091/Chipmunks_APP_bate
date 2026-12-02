import { memo } from 'react';
import { Text, View } from 'react-native';
import { MotionChevron, MotionCollapse } from '@/components/AppMotion';
import { AppPressable } from '@/components/AppPressable';
import { getBindingVersions } from '@/utils/bindingVersions';
import type { InventoryBinding } from '@/utils/database';
import type { createStyles } from './styles';

type Props = {
  binding: InventoryBinding;
  isExpanded: boolean;
  styles: ReturnType<typeof createStyles>;
  chevronColor: string;
  onToggle: (id: string) => void;
  onEdit: (binding: InventoryBinding) => void;
  onDelete: (binding: InventoryBinding) => void;
};

export const BindingCard = memo(function BindingCard({
  binding, isExpanded, styles, chevronColor, onToggle, onEdit, onDelete,
}: Props) {
  return (
    <View style={styles.bindingCard}>
      <AppPressable
        style={styles.bindingHeaderRow}
        activeOpacity={0.86}
        onPress={() => onToggle(binding.id)}
      >
        <Text style={styles.bindingModel} numberOfLines={isExpanded ? undefined : 1}>
          {binding.scan_model}
        </Text>
        <MotionChevron expanded={isExpanded} collapsed="down" size={16} color={chevronColor} />
      </AppPressable>

      <MotionCollapse open={isExpanded}>{isExpanded ? (
        <View style={styles.bindingExpandedContent}>
          <View style={styles.bindingMetaRow}>
            <Text style={styles.bindingMetaLabel}>存货编码</Text>
            <Text style={styles.bindingMetaValue}>
              {binding.inventory_code}
            </Text>
          </View>

          <View style={styles.bindingMetaRow}>
            <Text style={styles.bindingMetaLabel}>版本号</Text>
            <Text style={styles.bindingMetaValue}>
              {getBindingVersions(binding).join('、') || '未设置'}
            </Text>
          </View>

          <View style={styles.bindingMetaRow}>
            <Text style={styles.bindingMetaLabel}>供应商</Text>
            <Text style={styles.bindingMetaValue}>
              {binding.supplier || '未设置'}
            </Text>
          </View>

          <View style={styles.bindingFooter}>
            <AppPressable
              style={styles.actionBtn}
              activeOpacity={0.86}
              onPress={() => onEdit(binding)}
            >
              <Text style={styles.actionBtnText}>编辑</Text>
            </AppPressable>
            <AppPressable
              style={[styles.actionBtn, styles.actionBtnDanger]}
              activeOpacity={0.86}
              onPress={() => onDelete(binding)}
            >
              <Text style={[styles.actionBtnText, styles.actionBtnTextDanger]}>删除</Text>
            </AppPressable>
          </View>
        </View>
      ) : null}</MotionCollapse>
    </View>
  );
});
