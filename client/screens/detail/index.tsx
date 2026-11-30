import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { UiPageHeader } from '@/components/UiRedesign';
import { AppModal as Modal } from '@/components/AppModal';
import { useState, useCallback, useRef, useMemo } from 'react';
import { View, Text, ScrollView, TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/hooks/useTheme';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { Screen } from '@/components/Screen';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppModalActions } from '@/components/AppModalActions';
import { AppFormField } from '@/components/AppFormField';
import { createStyles } from './styles';
import {
  getMaterial,
  getQueryOrder,
  MaterialRecord,
  MaterialRemarkDTO,
  getMaterialRemarks,
  updateSalesReturnNotes,
  getRuleById,
  getAllRules,
  splitContentByRule,
  type QRCodeRule,
} from '@/utils/database';
import { visualizeScanCharacters } from '@/utils/ruleConditions';
import { formatDateTime } from '@/utils/time';
import { useCustomAlert } from '@/components/CustomAlert';
import { rf } from '@/utils/responsive';
import { Spacing } from '@/constants/theme';
import { logger } from '@/utils/logger';
import { packageFieldValue } from '@/utils/packageRecognition';

const selectRecordRemarks = (history: MaterialRemarkDTO[], orderNo: string): MaterialRemarkDTO[] => {
  const seenPairs = new Set<string>();
  return history.filter((item) => {
    if (item.order_no !== orderNo || !item.notes?.trim()) return false;
    const operationId = item.pair_id || item.id;
    if (seenPairs.has(operationId)) return false;
    seenPairs.add(operationId);
    return true;
  });
};

export default function DetailScreen() {
  const { theme, isDark } = useTheme();
  const styles = createStyles(theme);
  const insets = useSafeAreaInsets();
  const router = useSafeRouter();
  const searchParams = useSafeSearchParams<{ id: string }>();
  const alert = useCustomAlert();
  
  const [record, setRecord] = useState<MaterialRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState<string>('');
  const [unpackRemarks, setUnpackRemarks] = useState<MaterialRemarkDTO[]>([]);
  const [remarksLoadError, setRemarksLoadError] = useState<string | null>(null);
  const [notesEditorVisible, setNotesEditorVisible] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSaveError, setNotesSaveError] = useState<string | null>(null);
  const detailSessionRef = useRef(0);
  const notesSaveOwnerRef = useRef<object | null>(null);
  const [detailRule, setDetailRule] = useState<QRCodeRule | null>(null);
  const rawContent = record?.raw_content || '';
  const legacyBracket = ['{}', '()', '[]', '<>'].find(([left, right]) =>
    rawContent.startsWith(left) && rawContent.includes(right + left));
  const separator = record?.separator || detailRule?.separator || legacyBracket || '/';
  const parts = useMemo(() => rawContent ? splitContentByRule(rawContent,
    detailRule?.separator === separator ? detailRule : { separator, fieldOrder: [] }) : [],
  [detailRule, rawContent, separator]);
  const [ruleName, setRuleName] = useState<string>(''); // 规则名称
  
  // 初始化数据库并加载记录
  useFocusEffect(useCallback(() => {
    const sessionId = ++detailSessionRef.current;
    let cancelled = false;

    const updateIfActive = (fn: () => void) => {
      if (!cancelled && detailSessionRef.current === sessionId) {
        fn();
      }
    };

    const loadRecord = async () => {
      updateIfActive(() => {
        setLoading(true);
        setError(null);
        setRecord(null);
        setCustomerName('');
        setUnpackRemarks([]);
        setRemarksLoadError(null);
        setNotesEditorVisible(false);
        setNotesSaving(false);
        setNotesSaveError(null);
        notesSaveOwnerRef.current = null;

        setRuleName('');
        setDetailRule(null);
      });

      if (!searchParams.id) {
        updateIfActive(() => {
          setError('缺少记录ID');
          setLoading(false);
        });
        return;
      }
      
      try {
        const result = await getMaterial(searchParams.id);
        if (!result) {
          updateIfActive(() => {
            setError('记录不存在');
          });
          return;
        }

        updateIfActive(() => {
          setRecord(result);
        });

        // 备注按本笔物料和订单读取，拆包与退货分别取各自记录，不能按型号合并。
        try {
          const unpackHistory = await getMaterialRemarks(result.id, result.order_no, result.warehouse_id);
          const remarks = selectRecordRemarks(unpackHistory, result.order_no);
          updateIfActive(() => {
            setUnpackRemarks(remarks);
          });
        } catch (remarksError) {
          logger.warn('读取物料备注失败:', remarksError);
          updateIfActive(() => {
            setRemarksLoadError('备注读取失败，请重新进入详情重试');
          });
        }

        const warehouseId = result.warehouse_id?.trim() || undefined;
        const order = await getQueryOrder(result.order_no, warehouseId);
        // 旧单据可能缺少仓库，只有仓库归属一致时才采用单据上的客户。
        const orderCustomer = (order?.warehouse_id?.trim() || undefined) === warehouseId
          ? order?.customer_name?.trim() : undefined;
        updateIfActive(() => {
          setCustomerName(orderCustomer || result.customer_name || '');
        });

        // 如果有规则 ID，只加载当时使用的规则信息。
        if (result.rule_id) {
          const rule = await getRuleById(result.rule_id);
          if (rule) {
            updateIfActive(() => {
              setDetailRule(rule);
              setRuleName(rule.name || '');
            });
          }
        } else if (result.separator) {
          // 没有规则ID时，使用记录中存储的分隔符
          // 优先按扫码时保存的规则名称恢复；旧记录再按分隔符兼容查找。
          const rules = await getAllRules();
          const matchedRule =
            rules.find((r) => result.rule_name && r.name === result.rule_name) ||
            rules.find((r) => r.separator === result.separator);
          if (matchedRule) {
            updateIfActive(() => {
              setRuleName(matchedRule.name || '');
              if (result.rule_name === matchedRule.name) setDetailRule(matchedRule);
            });
          }
        }
      } catch (err) {
      logger.error('加载记录失败:', err);
        updateIfActive(() => {
          setError('加载记录失败');
        });
      } finally {
        updateIfActive(() => {
          setLoading(false);
        });
      }
    };

    void loadRecord();

    return () => {
      cancelled = true;
      detailSessionRef.current += 1;
      notesSaveOwnerRef.current = null;
      setNotesEditorVisible(false);
    };
  }, [searchParams.id, setNotesEditorVisible, setNotesSaveError]));
  
  const remarksContent = unpackRemarks
    .map((item) =>
      unpackRemarks.length > 1
        ? `${formatDateTime(item.unpacked_at)}\n${item.notes.trim()}`
        : item.notes.trim()
    )
    .join('\n\n');

  const saveReturnNotes = async () => {
    if (!record || record.operation_type !== 'sales_return' || notesSaveOwnerRef.current) return;
    const owner = {};
    notesSaveOwnerRef.current = owner;
    const sessionId = detailSessionRef.current;
    const target = record;
    const isActive = () => notesSaveOwnerRef.current === owner && detailSessionRef.current === sessionId;
    setNotesSaving(true);
    setNotesSaveError(null);
    let saved = false;
    try {
      await updateSalesReturnNotes(target.id, notesDraft.trim());
      saved = true;
      if (!isActive()) return;
      const [updated, remarks] = await Promise.all([
        getMaterial(target.id),
        getMaterialRemarks(target.id, target.order_no, target.warehouse_id),
      ]);
      if (!isActive()) return;
      if (!updated || updated.operation_type !== 'sales_return' || updated.order_no !== target.order_no) {
        throw new Error('记录已变化，请重新进入详情核对');
      }
      setRecord(updated);
      setUnpackRemarks(selectRecordRemarks(remarks, target.order_no));
      setRemarksLoadError(null);
      setNotesEditorVisible(false);
    } catch (saveError) {
      logger.warn('保存退货补充备注失败:', saveError);
      if (isActive()) setNotesSaveError(saved
        ? '备注已保存，但重新读取失败，请重新进入详情查看'
        : '备注保存失败，请稍后重试');
    } finally {
      if (isActive()) {
        notesSaveOwnerRef.current = null;
        setNotesSaving(false);
      }
    }
  };

  const copyText = async (text: string, successMessage: string) => {
    const sessionId = detailSessionRef.current;
    try {
      if (!(await Clipboard.setStringAsync(text))) throw new Error('剪贴板写入失败');
      if (detailSessionRef.current === sessionId) alert.showSuccess(successMessage);
    } catch (copyError) {
      logger.error('复制内容失败:', copyError);
      if (detailSessionRef.current === sessionId) alert.showError('复制失败，请稍后重试');
    }
  };

  const handleCopy = async () => {
    if (!record) return;
    
    const text = `订单号: ${record.order_no}
客户: ${customerName || '-'}
型号: ${record.model}
批次: ${record.batch}
封装: ${record.package || '-'}
版本号: ${record.version || '-'}
数量: ${record.quantity}
生产日期: ${record.productionDate || '-'}
箱号: ${record.sourceNo || '-'}
扫描时间: ${formatDateTime(record.scanned_at)}
${remarksContent ? `备注: ${remarksContent}\n` : ''}原始内容: ${record.raw_content}`;

    await copyText(text, '内容已复制到剪贴板');
  };

  const renderCopyableField = (label: '订单号' | '退货单号' | '客户名称' | '批次' | '追溯码', value?: string | null, stacked = false) => {
    const text = packageFieldValue(value);
    const rowStyle = stacked ? styles.fieldColumn : styles.fieldRow;
    const content = (
      <>
        <Text style={styles.fieldLabel}>{label}</Text>
        <Text style={stacked ? styles.fieldValueLong : styles.fieldValue}>{text || '-'}</Text>
      </>
    );
    return text ? (
      <TouchableOpacity
        style={rowStyle}
        feedback="none"
        accessibilityRole="button"
        accessibilityLabel={`${label}，${text}`}
        accessibilityHint="长按复制"
        onLongPress={() => copyText(text, `${label}已复制`)}
      >
        {content}
      </TouchableOpacity>
    ) : <View style={rowStyle}>{content}</View>;
  };
  
  // 返回
  const handleBack = () => {
    router.back();
  };
  
  // 加载中
  if (loading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <UiPageHeader title="记录详情" onBack={handleBack} />
        <View style={styles.loadingContainer}>
          <Text style={styles.loadingText}>加载中...</Text>
        </View>
      </Screen>
    );
  }
  
  // 错误状态
  if (error || !record) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <View style={styles.errorContainer}>
          <Text style={styles.errorText}>{error || '记录不存在'}</Text>
          <TouchableOpacity style={styles.backButton} activeOpacity={0.86} onPress={handleBack} accessibilityLabel="返回上一页">
            <Text style={styles.backButtonText}>返回</Text>
          </TouchableOpacity>
        </View>
      </Screen>
    );
  }
  
  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <ScrollView 
        style={styles.container}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 100 }]}
      >
        {/* 头部 */}
        <View style={styles.header}>
          <TouchableOpacity style={styles.headerBack} accessibilityRole="button" accessibilityLabel="返回上一页" onPress={handleBack}>
            <Feather name="arrow-left" size={22} color={theme.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.title}>{record.operation_type === 'sales_return' ? '退货记录详情' : '记录详情'}</Text>
        </View>
        
        {/* 基本信息 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>基本信息</Text>
          
          {renderCopyableField(record.operation_type === 'sales_return' ? '退货单号' : '订单号', record.order_no, true)}
          {renderCopyableField('客户名称', customerName)}
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>扫描时间</Text>
            <Text style={styles.fieldValue}>
              {formatDateTime(record.scanned_at)}
            </Text>
          </View>
          {remarksContent || remarksLoadError ? (
            <View style={styles.fieldColumn}>
              <Text style={styles.fieldLabel}>备注</Text>
              <Text style={[styles.fieldValueLong, remarksLoadError && { color: theme.error }]}>
                {remarksContent || remarksLoadError}
              </Text>
            </View>
          ) : null}
        </View>
        
        {/* 物料信息 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>物料信息</Text>
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>型号</Text>
            <Text style={[styles.fieldValue, styles.modelValue]}>
              {record.model || '-'}
            </Text>
          </View>
          
          {renderCopyableField('批次', record.batch)}
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>封装</Text>
            <Text style={styles.fieldValue}>{record.package || '-'}</Text>
          </View>
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>版本号</Text>
            <Text style={styles.fieldValue}>{record.version || '-'}</Text>
          </View>
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>{record.operation_type === 'sales_return' ? '实收数量' : '数量'}</Text>
            <Text style={[styles.fieldValue, { color: theme.primary, fontWeight: '700' }]}>
              {record.quantity || '-'}
            </Text>
          </View>
          
          <View style={styles.fieldRow}>
            <Text style={styles.fieldLabel}>生产日期</Text>
            <Text style={styles.fieldValue}>{record.productionDate || '-'}</Text>
          </View>
          
          {renderCopyableField('追溯码', record.traceNo)}
          
          <View style={[styles.fieldRow, styles.fieldRowLast]}>
            <Text style={styles.fieldLabel}>箱号</Text>
            <Text style={styles.fieldValue}>{record.sourceNo || '-'}</Text>
          </View>
        </View>
        
        {/* 原始内容 */}
        <View style={[styles.card, styles.rawContentCard]}>
          <Text style={styles.cardTitle}>原始二维码内容</Text>
          <Text style={styles.rawContentText}>
            {record.raw_content || '无'}
          </Text>
          
          {/* 解析诊断信息 */}
          {Boolean(record.raw_content) && (
            <View style={{ marginTop: Spacing.sm }}>
              <Text style={[styles.cardTitle, { fontSize: rf(13), marginBottom: 8 }]}>
                字段拆分结果：
              </Text>
              {parts.map((part, index) => (
                <Text key={index} style={styles.rawContentText}>
                  [{index + 1}] {part || '（空）'}
                </Text>
              ))}
              <Text style={[styles.rawContentText, { marginTop: Spacing.xs, color: theme.textSecondary }]}>
                共 {parts.length} 个字段（分隔符: &quot;{separator === ' ' ? '空格' : visualizeScanCharacters(separator)}&quot;）
              </Text>
            </View>
          )}
          
          {/* 规则信息 */}
          {Boolean(record.rule_name || ruleName) && (
            <View style={{ marginTop: Spacing.sm }}>
              <Text style={[styles.cardTitle, { fontSize: rf(13) }]}>
                使用规则: {record.rule_name || ruleName}
              </Text>
            </View>
          )}
        </View>
        
        {/* 操作按钮 */}
        <View style={styles.actionsContainer}>
          <TouchableOpacity style={styles.button} activeOpacity={0.86} onPress={handleCopy}>
            <Text style={styles.buttonText}>复制内容</Text>
          </TouchableOpacity>
          {record.operation_type === 'sales_return' ? (
            <TouchableOpacity style={styles.secondaryButton} activeOpacity={0.86} onPress={() => {
              setNotesDraft(record.user_notes || '');
              setNotesSaveError(null);
              setNotesEditorVisible(true);
            }}>
              <Text style={styles.secondaryButtonText}>补充退货备注</Text>
            </TouchableOpacity>
          ) : null}
          
          <TouchableOpacity style={styles.secondaryButton} activeOpacity={0.86} onPress={handleBack} accessibilityLabel="返回上一页">
            <Text style={styles.secondaryButtonText}>返回</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {<Modal transparent visible={Boolean(notesEditorVisible) && (true)} animationType="fade" onRequestClose={() => {
          if (!notesSaving) setNotesEditorVisible(false);
        }}>{notesEditorVisible ? <>
          <AppModalViewport style={styles.modalOverlay}>
            <AppModalCard title="补充退货备注" size="auto"
              onClose={notesSaving ? undefined : () => setNotesEditorVisible(false)}
              footer={<AppModalActions primaryLabel={notesSaving ? '保存中...' : '保存'}
                onPrimaryPress={() => { void saveReturnNotes(); }} primaryDisabled={notesSaving}
                secondaryLabel="关闭" onSecondaryPress={() => setNotesEditorVisible(false)} secondaryDisabled={notesSaving}
                containerStyle={styles.modalActions} />}>
                <AppFormField label="补充说明" hint="补充说明可修改，退货来源说明由系统保留。" style={{ marginBottom: 0 }}>
                  <TextInput style={[styles.formInput, { height: 112, textAlignVertical: 'top' }]}
                    value={notesDraft} onChangeText={setNotesDraft} editable={!notesSaving}
                    placeholder="填写本笔退货的补充说明" placeholderTextColor={theme.textMuted} multiline />
                </AppFormField>
                {notesSaveError ? <Text style={[styles.fieldValueLong, { color: theme.error }]}>{notesSaveError}</Text> : null}
            </AppModalCard>
          </AppModalViewport>
        </> : null}</Modal>}
      
      {/* 自定义弹窗 */}
      {alert.AlertComponent}
    </Screen>
  );
}
