import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Text, TextInput, View, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalHeader } from '@/components/AppModalHeader';
import { Screen } from '@/components/Screen';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { logger } from '@/utils/logger';
import { feedbackClear, feedbackClearFailed } from '@/utils/feedback';
import {
  FIELD_LABELS,
  FieldPrefixes,
  QRCodeRule,
  getRuleById,
  updateRule,
} from '@/utils/database';
import { createStyles } from './styles';
import { isIgnoredRuleField } from '@/utils/ruleConditions';

type FieldRow = {
  key: string;
  index: number;
  label: string;
  subtitle: string;
};

const getFieldMeta = (fieldKey: string, index: number): FieldRow => {
  if (isIgnoredRuleField(fieldKey)) return { key: fieldKey, index, label: '忽略此段', subtitle: '前缀仅用于识别，不保存该段内容' };

  return {
    key: fieldKey,
    index,
    label: FIELD_LABELS[fieldKey] || fieldKey,
    subtitle: fieldKey,
  };
};

export default function RulePrefixEditScreen() {
  const { theme, isDark } = useTheme();
  const styles = createStyles(theme);
  const insets = useSafeAreaInsets();
  const router = useSafeRouter();
  const { showAlert, showError, AlertComponent } = useCustomAlert();
  const { ruleId } = useSafeSearchParams<{ ruleId?: string }>();

  const [rule, setRule] = useState<QRCodeRule | null>(null);
  const [prefixes, setPrefixes] = useState<FieldPrefixes>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activeField, setActiveField] = useState<FieldRow | null>(null);
  const [draftPrefix, setDraftPrefix] = useState('');

  const loadData = useCallback(async () => {
    if (!ruleId) {
      showError('未找到解析规则');
      return;
    }

    setLoading(true);
    try {
      const ruleData = await getRuleById(ruleId);

      if (!ruleData) {
        showError('解析规则不存在');
        return;
      }

      setRule(ruleData);
      setPrefixes(ruleData.fieldPrefixes || {});
    } catch (error) {
      logger.error('加载字段前缀配置失败:', error);
      showError('加载失败');
    } finally {
      setLoading(false);
    }
  }, [ruleId, showError]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  const fields = useMemo(
    () => (rule?.fieldOrder || []).map((fieldKey, index) => getFieldMeta(fieldKey, index)),
    [rule?.fieldOrder]
  );

  const configuredCount = useMemo(
    () => fields.filter((field) => prefixes[field.key]?.trim()).length,
    [fields, prefixes]
  );

  const handleOpenEditor = useCallback(
    (field: FieldRow) => {
      setActiveField(field);
      setDraftPrefix(prefixes[field.key] || '');
    },
    [prefixes]
  );

  const handleCloseEditor = useCallback(() => {
    if (saving) {
      return;
    }
    setActiveField(null);
    setDraftPrefix('');
  }, [saving]);

  const handleApplyField = useCallback(async () => {
    if (!activeField || !rule || saving) {
      return;
    }

    const trimmedValue = draftPrefix.trim();
    const nextPrefixes = { ...prefixes };
    if (trimmedValue) {
      nextPrefixes[activeField.key] = trimmedValue;
    } else {
      delete nextPrefixes[activeField.key];
    }

    const fieldKeys = new Set(fields.map((field) => field.key));
    const cleanedPrefixes = Object.entries(nextPrefixes).reduce<FieldPrefixes>((acc, [fieldKey, value]) => {
      const trimmedValue = value.trim();
      if (fieldKeys.has(fieldKey) && trimmedValue) {
        acc[fieldKey] = trimmedValue;
      }
      return acc;
    }, {});

    setSaving(true);
    try {
      await updateRule(rule.id, { fieldPrefixes: cleanedPrefixes });
      setRule((prev) => (prev ? { ...prev, fieldPrefixes: cleanedPrefixes } : prev));
      setPrefixes(cleanedPrefixes);
      setActiveField(null);
      setDraftPrefix('');
    } catch (error) {
      logger.error('保存字段前缀配置失败:', error);
      showError('保存失败');
    } finally {
      setSaving(false);
    }
  }, [activeField, draftPrefix, fields, prefixes, rule, saving, showError]);

  const handleClearAll = useCallback(() => {
    if (!rule || saving) {
      return;
    }

    showAlert(
      '清空全部',
      '确定清空该规则所有字段的前缀配置吗？清空后立即保存。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: async () => {
            setSaving(true);
            try {
              await updateRule(rule.id, { fieldPrefixes: {} });
              setRule((prev) => (prev ? { ...prev, fieldPrefixes: {} } : prev));
              setPrefixes({});
              void feedbackClear();
            } catch (error) {
              logger.error('清空字段前缀配置失败:', error);
              showError('清空失败');
              void feedbackClearFailed();
            } finally {
              setSaving(false);
            }
          },
        },
      ],
      'warning'
    );
  }, [rule, saving, showAlert, showError]);

  const renderField = useCallback(
    ({ item }: { item: FieldRow }) => {
      const value = prefixes[item.key]?.trim() || '';
      const configured = value.length > 0;

      return (
        <TouchableOpacity
          style={[styles.fieldCard, configured && styles.fieldCardConfigured]}
          activeOpacity={0.86}
          onPress={() => handleOpenEditor(item)}
        >
          <View style={styles.fieldTopRow}>
            <View style={styles.fieldIdentity}>
              <View style={[styles.fieldIndex, configured && styles.fieldIndexConfigured]}>
                <Text style={[styles.fieldIndexText, configured && styles.fieldIndexTextConfigured]}>
                  {item.index + 1}
                </Text>
              </View>
              <View style={styles.fieldTitleWrap}>
                <Text style={styles.fieldLabel}>{item.label}</Text>
                <Text style={styles.fieldSubtitle} numberOfLines={1}>
                  {item.subtitle}
                </Text>
              </View>
            </View>

            <View style={styles.fieldActions}>
              <View style={[styles.statusBadge, configured ? styles.statusBadgeConfigured : styles.statusBadgeEmpty]}>
                <Text
                  style={[
                    styles.statusBadgeText,
                    configured ? styles.statusBadgeTextConfigured : styles.statusBadgeTextEmpty,
                  ]}
                >
                  {configured ? '已配置' : '未配置'}
                </Text>
              </View>
              <Feather name="chevron-right" size={18} color={theme.textMuted} />
            </View>
          </View>

          <View style={[styles.prefixPreview, configured && styles.prefixPreviewConfigured]}>
            <Feather
              name={configured ? 'tag' : 'minus-circle'}
              size={14}
              color={configured ? theme.success : theme.textMuted}
            />
            <Text
              style={[styles.prefixPreviewText, configured && styles.prefixPreviewTextConfigured]}
              numberOfLines={1}
            >
              {configured ? value : '点击设置识别前缀'}
            </Text>
          </View>
        </TouchableOpacity>
      );
    },
    [
      handleOpenEditor,
      prefixes,
      styles.fieldActions,
      styles.fieldCard,
      styles.fieldCardConfigured,
      styles.fieldIdentity,
      styles.fieldIndex,
      styles.fieldIndexConfigured,
      styles.fieldIndexText,
      styles.fieldIndexTextConfigured,
      styles.fieldLabel,
      styles.fieldSubtitle,
      styles.fieldTitleWrap,
      styles.fieldTopRow,
      styles.prefixPreview,
      styles.prefixPreviewConfigured,
      styles.prefixPreviewText,
      styles.prefixPreviewTextConfigured,
      styles.statusBadge,
      styles.statusBadgeConfigured,
      styles.statusBadgeEmpty,
      styles.statusBadgeText,
      styles.statusBadgeTextConfigured,
      styles.statusBadgeTextEmpty,
      theme.success,
      theme.textMuted,
    ]
  );

  const renderHeader = useCallback(
    () => (
      <View style={styles.ruleInfoCard}>
        <View style={styles.ruleTitleRow}>
          <View style={styles.ruleIconBadge}>
            <Feather name="sliders" size={18} color={theme.success} />
          </View>
          <View style={styles.ruleTitleContent}>
            <Text style={styles.ruleName}>{rule?.name || '加载中'}</Text>
            <Text style={styles.ruleDescription}>{rule?.description || '未填写规则描述'}</Text>
          </View>
        </View>

        <View style={styles.summaryRow}>
          <View style={styles.summaryPill}>
            <Text style={styles.summaryPillValue}>{fields.length}</Text>
            <Text style={styles.summaryPillLabel}>字段</Text>
          </View>
          <View style={styles.summaryPill}>
            <Text style={styles.summaryPillValue}>{configuredCount}</Text>
            <Text style={styles.summaryPillLabel}>已配置</Text>
          </View>
          <View style={styles.summaryPill}>
            <Text style={styles.summaryPillValue}>{Math.max(fields.length - configuredCount, 0)}</Text>
            <Text style={styles.summaryPillLabel}>待处理</Text>
          </View>
        </View>
      </View>
    ),
    [
      configuredCount,
      fields.length,
      rule?.description,
      rule?.name,
      styles.ruleDescription,
      styles.ruleIconBadge,
      styles.ruleInfoCard,
      styles.ruleName,
      styles.ruleTitleContent,
      styles.ruleTitleRow,
      styles.summaryPill,
      styles.summaryPillLabel,
      styles.summaryPillValue,
      styles.summaryRow,
      theme.success,
    ]
  );

  const activeFieldConfigured = activeField ? (prefixes[activeField.key]?.trim() || '').length > 0 : false;

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={rule ? ['top', 'left', 'right'] : undefined}>
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.backButton} activeOpacity={0.86} onPress={() => router.back()} accessibilityLabel="返回上一页">
            <Feather name="arrow-left" size={20} color={theme.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.title}>编辑前缀</Text>
        </View>

        <FlatList
          data={fields}
          keyExtractor={(item) => item.key}
          renderItem={renderField}
          refreshing={loading}
          onRefresh={loadData}
          ListHeaderComponent={renderHeader}
          ListEmptyComponent={
            !loading ? (
              <View style={styles.emptyContainer}>
                <View style={styles.emptyIcon}>
                  <Feather name="list" size={28} color={theme.textMuted} />
                </View>
                <Text style={styles.emptyTitle}>该规则暂无字段</Text>
                <Text style={styles.emptyText}>请先到解析规则中补充字段顺序</Text>
              </View>
            ) : null
          }
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
        />

        {rule && (
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <TouchableOpacity
              style={styles.clearAllButton}
              activeOpacity={0.86}
              onPress={handleClearAll}
              disabled={saving}
            >
              <Text style={styles.clearAllButtonText}>
                {saving ? '保存中...' : '清空全部前缀'}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <Modal
        visible={!!activeField}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={handleCloseEditor}
      >
        <Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
          safeAreaEdges={['top', 'left', 'right']}>
          <View style={styles.editorScreen}>
            <View style={styles.editorHeader}>
              <AppModalHeader
                title="编辑字段前缀"
                subtitle={activeField ? `${activeField.label} · 留空则不处理` : undefined}
                onClose={handleCloseEditor}
              />
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
              testID="rule-prefix-editor-scroll"
              style={styles.editorScroll}
              contentContainerStyle={[{ flexGrow: 1 }, styles.editorScrollContent]}
            >
              {activeField && (
                <>
                  <View style={styles.editorInfoCard}>
                    <View style={styles.editorInfoTopRow}>
                      <View style={styles.editorFieldBadge}>
                        <Text style={styles.editorFieldBadgeText}>{activeField.index + 1}</Text>
                      </View>
                      <View style={styles.editorFieldTextWrap}>
                        <Text style={styles.editorFieldLabel}>{activeField.label}</Text>
                        <Text style={styles.editorFieldSubtitle}>{activeField.subtitle}</Text>
                      </View>
                      <View
                        style={[
                          styles.editorStatusBadge,
                          activeFieldConfigured
                            ? styles.editorStatusBadgeConfigured
                            : styles.editorStatusBadgeEmpty,
                        ]}
                      >
                        <Text
                          style={[
                            styles.editorStatusText,
                            activeFieldConfigured
                              ? styles.editorStatusTextConfigured
                              : styles.editorStatusTextEmpty,
                          ]}
                        >
                          {activeFieldConfigured ? '已配置' : '未配置'}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View style={styles.editorInputCard}>
                    <Text style={styles.editorInputLabel}>字段前缀</Text>
                    <View style={styles.editorInputWrap}>
                      <TextInput
                        style={styles.editorInput}
                        value={draftPrefix}
                        onChangeText={setDraftPrefix}
                        placeholder="输入前缀，留空则不处理"
                        placeholderTextColor={theme.textMuted}
                        autoFocus
                        autoCapitalize="none"
                        autoCorrect={false}
                        returnKeyType="done"
                        onSubmitEditing={() => void handleApplyField()}
                      />
                    </View>
                    <Text style={styles.editorHint}>
                      留空则不处理，匹配时不区分大小写；点击保存后立即生效。
                    </Text>
                  </View>
                </>
              )}
            </ScrollView>

            <View style={[styles.editorFooter, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <AppModalActions
                containerStyle={styles.editorActions}
                secondaryLabel="清空当前"
                onSecondaryPress={() => {
                  if (!draftPrefix || saving) return;
                  setDraftPrefix('');
                  void feedbackClear();
                }}
                secondaryDisabled={saving || !draftPrefix}
                primaryLabel={saving ? '保存中...' : '保存'}
                onPrimaryPress={() => void handleApplyField()}
                primaryDisabled={saving}
              />
            </View>
          </View>
        </Screen>
      </Modal>

      {AlertComponent}
    </Screen>
  );
}
