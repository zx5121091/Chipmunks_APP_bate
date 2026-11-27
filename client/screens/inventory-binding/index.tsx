import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionChevron } from '@/components/AppMotion';
import { MotionCollapse } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { useState, useCallback, useMemo, useRef } from 'react';
import { View, Text, FlatList, TextInput, Keyboard, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as XLSX from 'xlsx';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { AnimatedButton } from '@/components/AnimatedButton';
import { Screen } from '@/components/Screen';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppFormField } from '@/components/AppFormField';
import { UiInput, UiToolbarButton } from '@/components/UiRedesign';
import { createStyles } from './styles';
import { SupplierManager } from './SupplierManager';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { logger } from '@/utils/logger';
import { feedbackClear } from '@/utils/feedback';
import { useCustomAlert } from '@/components/CustomAlert';
import {
  InventoryBinding,
  getAllInventoryBindings,
  getInventoryBindingsPage,
  addInventoryBinding,
  updateInventoryBinding,
  deleteInventoryBinding,
  importInventoryBindings,
} from '@/utils/database';
import { formatDate } from '@/utils/time';
import { getBindingVersions, normalizeBindingVersions } from '@/utils/bindingVersions';
import { readBindingIdentifier, writeBindingWorkbook } from '@/utils/bindingVersionExcel';

const FileSystem = FileSystemLegacy;
const PAGE_SIZE = 10;
type ExcelAction = 'import' | 'export' | 'template';
const normalizeBindingMatchKey = (value?: string): string =>
  (value || '').trim().toUpperCase();

export default function InventoryBindingScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const showBindingConfirm = alert.showConfirm;
  const showBindingError = alert.showError;
  const showBindingSuccess = alert.showSuccess;

  const [bindings, setBindings] = useState<InventoryBinding[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [dataToolsVisible, setDataToolsVisible] = useState(false);
  const [supplierModalMode, setSupplierModalMode] = useState<'manage' | 'select' | null>(null);
  const supplierCloseRef = useRef<(() => void) | null>(null);
  const [editingBinding, setEditingBinding] = useState<InventoryBinding | null>(null);
  const [formData, setFormData] = useState({
    scan_model: '',
    inventory_code: '',
    supplier: '',
    description: '',
  });
  const nextVersionInputId = useRef(1);
  const [versionInputs, setVersionInputs] = useState([{ id: 0, value: '' }]);
  const [excelAction, setExcelAction] = useState<ExcelAction | null>(null);
  const excelBusy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [expandedBindingIds, setExpandedBindingIds] = useState<Set<string>>(new Set());
  const loadBindingsRequestRef = useRef(0);
  const bindingQueryRef = useRef({ page: 1, keyword: '' });

  const toggleBindingExpanded = useCallback((id: string) => {
    setExpandedBindingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  // 加载绑定列表
  const loadBindings = useCallback(async (page = 1, keyword = '') => {
    bindingQueryRef.current = { page, keyword };
    const requestId = loadBindingsRequestRef.current + 1;
    loadBindingsRequestRef.current = requestId;
    setLoading(true);
    try {
      const result = await getInventoryBindingsPage({
        page,
        pageSize: PAGE_SIZE,
        keyword,
      });
      if (requestId !== loadBindingsRequestRef.current) {
        return;
      }
      setBindings(result.items);
      setTotalCount(result.total);
      setCurrentPage(result.page);
      bindingQueryRef.current = { page: result.page, keyword };
    } catch (error) {
      if (requestId !== loadBindingsRequestRef.current) {
        return;
      }
      logger.error('加载物料绑定失败:', error);
      showBindingError('物料绑定加载失败，请重试');
    } finally {
      if (requestId === loadBindingsRequestRef.current) {
        setLoading(false);
      }
    }
  }, [showBindingError]);

  const handleSupplierAssigned = useCallback((bindingId: string, supplier: string) => {
    // A later save of this editor must not restore its old empty supplier value.
    if (editingBinding?.id === bindingId) {
      setEditingBinding(current => current?.id === bindingId ? { ...current, supplier } : current);
      setFormData(current => ({ ...current, supplier }));
    }
    const { page, keyword } = bindingQueryRef.current;
    void loadBindings(page, keyword);
  }, [editingBinding?.id, loadBindings]);

  useFocusEffect(
    useCallback(() => {
      const { page, keyword } = bindingQueryRef.current;
      void loadBindings(page, keyword);
      return () => {
        loadBindingsRequestRef.current += 1;
      };
    }, [loadBindings])
  );

  // 打开添加/编辑弹窗
  const handleOpenModal = useCallback((binding?: InventoryBinding) => {
    const versions = binding ? getBindingVersions(binding) : [];
    setVersionInputs((versions.length ? versions : ['']).map(value => ({
      id: nextVersionInputId.current++, value,
    })));
    if (binding) {
      setEditingBinding(binding);
      setFormData({
        scan_model: binding.scan_model,
        inventory_code: binding.inventory_code,
        supplier: binding.supplier || '',
        description: binding.description || '',
      });
    } else {
      setEditingBinding(null);
      setFormData({
        scan_model: '',
        inventory_code: '',
        supplier: '',
        description: '',
      });
    }
    setModalVisible(true);
  }, []);

  // 保存绑定
  const handleSave = async () => {
    if (saving) {
      return;
    }
    if (!formData.scan_model.trim()) {
      alert.showWarning('请输入扫描型号');
      return;
    }
    if (!formData.inventory_code.trim()) {
      alert.showWarning('请输入存货编码');
      return;
    }

    setSaving(true);
    try {
      // 检查存货编码、型号与版本组合，数据库约束之外也给出清晰提示。
      const allBindings = await getAllInventoryBindings();
      const inventoryCode = formData.inventory_code.trim();
      const scanModel = formData.scan_model.trim();
      const versions = normalizeBindingVersions(versionInputs.map(input => input.value));
      const version = versions[0] || '';
      const inventoryCodeMatchKey = normalizeBindingMatchKey(inventoryCode);
      const modelMatchKey = normalizeBindingMatchKey(scanModel);
      const versionMatchKeys = new Set((versions.length ? versions : ['']).map(normalizeBindingMatchKey));
      const existingCode = allBindings.find(
        (binding) =>
          normalizeBindingMatchKey(binding.inventory_code) === inventoryCodeMatchKey &&
          (!editingBinding || binding.id !== editingBinding.id)
      );
      if (existingCode) {
        alert.showWarning(
          `存货编码「${formData.inventory_code.trim()}」已存在\n\n请使用其他编码或编辑已有记录`
        );
        return;
      }

      const existingModelVersion = allBindings.find(
        (binding) =>
          normalizeBindingMatchKey(binding.scan_model) === modelMatchKey &&
          (getBindingVersions(binding).length ? getBindingVersions(binding) : [''])
            .some(value => versionMatchKeys.has(normalizeBindingMatchKey(value))) &&
          (!editingBinding || binding.id !== editingBinding.id)
      );
      if (existingModelVersion) {
        const existingVersions = getBindingVersions(existingModelVersion);
        const conflictVersion = existingVersions.find(value => versionMatchKeys.has(normalizeBindingMatchKey(value)));
        alert.showWarning(
          `该型号${conflictVersion ? `的版本号「${conflictVersion}」` : '的通用绑定'}已绑定存货编码「${existingModelVersion.inventory_code}」，请编辑已有记录`
        );
        return;
      }

      const payload = {
        scan_model: scanModel,
        version,
        versions,
        inventory_code: inventoryCode,
        supplier: formData.supplier.trim(),
        description: formData.description.trim(),
      };

      if (editingBinding) {
        await updateInventoryBinding(editingBinding.id, payload);
        alert.showSuccess('绑定已更新');
        await loadBindings(currentPage, searchKeyword);
      } else {
        await addInventoryBinding(payload);
        alert.showSuccess('绑定已添加');
        await loadBindings(1, searchKeyword);
      }
      setModalVisible(false);
    } catch (error) {
      logger.error('保存绑定失败:', error);
      alert.showError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  // 删除绑定
  const handleDelete = useCallback((binding: InventoryBinding) => {
    showBindingConfirm(
      '确认删除',
      `确定要删除「${binding.scan_model}」的绑定吗？`,
      async () => {
        try {
          await deleteInventoryBinding(binding.id);
          showBindingSuccess('绑定已删除');
          await loadBindings(currentPage, searchKeyword);
        } catch (error) {
          logger.error('删除绑定失败:', error);
          showBindingError('删除失败，请重试');
        }
      },
      true
    );
  }, [
    currentPage,
    loadBindings,
    searchKeyword,
    showBindingConfirm,
    showBindingError,
    showBindingSuccess,
  ]);

  // 从Excel导入
  const handleImportFromExcel = async () => {
    try {
      const pickerResult = await DocumentPicker.getDocumentAsync({
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        copyToCacheDirectory: true,
      });

      if (pickerResult.canceled || !pickerResult.assets || pickerResult.assets.length === 0) {
        return;
      }

      const fileUri = pickerResult.assets[0].uri;

      // 读取Excel文件
      const fileContent = await FileSystem.readAsStringAsync(fileUri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const workbook = XLSX.read(fileContent, { type: 'base64', cellNF: true });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const start = XLSX.utils.decode_range(worksheet['!ref'] || 'A1').s;
      const jsonData = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, blankrows: true });
      const headers = (jsonData[0] || []).map((value) => String(value ?? '')
        .replace(/\s+/g, '')
        .replace(/[（(](?:可选|选填|必填)[）)]$/, '')
        .replace(/^扫描型号$/, '型号'));
      // 按表头读取，兼容旧版列顺序，避免供应商和版本号错位。
      const [modelColumn, codeColumn, supplierColumn, descriptionColumn] =
        ['型号', '存货编码', '供应商', '描述'].map((header) => {
          const index = headers.indexOf(header);
          if (index !== headers.lastIndexOf(header)) {
            throw new Error(`Excel表头「${header}」重复，请检查后重新导入`);
          }
          return index;
        });
      if (modelColumn < 0 || codeColumn < 0) {
        throw new Error('Excel表头不正确，请使用物料绑定导出文件或导入模板');
      }
      // 新表使用一个版本号列，兼容已导出的旧版编号列。
      const versionColumns = new Map<number, number>();
      headers.forEach((header, column) => {
        const match = /^版本号([1-9]\d*)?$/.exec(header);
        if (!match) return;
        const versionNumber = Number(match[1] || 1);
        if (versionColumns.has(versionNumber)) {
          throw new Error(`Excel表头「版本号${versionNumber === 1 ? '' : versionNumber}」重复，请检查后重新导入`);
        }
        versionColumns.set(versionNumber, column);
      });
      const orderedVersionColumns = [...versionColumns].sort(([a], [b]) => a - b).map(([, column]) => column);

      // 跳过表头，从第二行开始
      const bindingsToImport: Parameters<typeof importInventoryBindings>[0] = [];
      const missingFields: string[] = [];

      for (let i = 1; i < jsonData.length; i++) {
        const row = jsonData[i];
        if (!row?.some(value => String(value ?? '').trim())) continue;
        const rowNumber = start.r + i + 1;
        const readCell = (column: number) => String(row[column] ?? '').trim();
        const identifier = (column: number) => readBindingIdentifier(
          worksheet[XLSX.utils.encode_cell({ r: rowNumber - 1, c: start.c + column })]
        );
        const scanModel = identifier(modelColumn);
        const inventoryCode = identifier(codeColumn);
        if (scanModel && inventoryCode) {
          const versions = normalizeBindingVersions(
            orderedVersionColumns.flatMap((column) => identifier(column).split(/\r\n?|\n/))
          );
          bindingsToImport.push({
            excelRow: rowNumber,
            scan_model: scanModel,
            inventory_code: inventoryCode,
            supplier: readCell(supplierColumn) || undefined,
            version: versions[0] || undefined,
            versions,
            description: readCell(descriptionColumn) || undefined,
          });
        } else {
          const missing = [!scanModel && '型号', !inventoryCode && '存货编码'].filter(Boolean);
          missingFields.push(`第 ${rowNumber} 行：缺少${missing.join('、')}`);
        }
      }

      if (bindingsToImport.length === 0) {
        alert.showWarning(missingFields.length
          ? `没有可导入的绑定，跳过 ${missingFields.length} 行\n\n${missingFields.join('\n')}`
          : '未找到有效的绑定数据\n\n请确保Excel格式正确');
        return;
      }

      const importResult = await importInventoryBindings(bindingsToImport);
      const processedCount = importResult.inserted + importResult.updated;
      let message =
        `导入完成\n\n新增 ${importResult.inserted} 条` +
        `\n更新版本/供应商/描述 ${importResult.updated} 条` +
        `\n内容未变化 ${importResult.unchanged} 条`;

      if (missingFields.length) message += `\n\n缺少必填字段，跳过 ${missingFields.length} 行\n${missingFields.join('\n')}`;
      if (importResult.conflicts.length) message +=
        `\n\n对应关系冲突，跳过 ${importResult.conflicts.length} 行\n${importResult.conflicts.join('\n')}`;

      if (missingFields.length || importResult.conflicts.length) {
        alert.showWarning(message);
      } else if (processedCount > 0) {
        alert.showSuccess(`导入完成：新增 ${importResult.inserted}，更新 ${importResult.updated}，未变 ${importResult.unchanged}`);
      } else {
        alert.showWarning('导入文件中的绑定与现有数据完全一致，无需更新');
      }
      await loadBindings(1, searchKeyword);
    } catch (error) {
      logger.error('导入失败:', error);
      alert.showError(error instanceof Error ? error.message : '导入失败，请检查文件格式');
    }
  };

  // 导出为Excel
  const handleExportToExcel = async () => {
    try {
      const exportBindings = await getAllInventoryBindings();
      if (exportBindings.length === 0) {
        alert.showWarning('暂无数据可导出');
        return;
      }
      const headers = ['扫描型号', '存货编码', '供应商', '版本号', '描述', '创建时间'];
      const rows = exportBindings.map((b) => [
        b.scan_model,
        b.inventory_code,
        b.supplier || '',
        getBindingVersions(b).join('\n'),
        b.description || '',
        b.created_at ? formatDate(b.created_at) : '',
      ]);

      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '物料绑定');

      // 设置列宽
      ws['!cols'] = [
        { wch: 20 },
        { wch: 20 },
        { wch: 15 },
        { wch: 30 },
        { wch: 30 },
        { wch: 12 },
      ];

      const wbout = writeBindingWorkbook(wb, ws);
      const fileName = `物料绑定_${new Date().toLocaleDateString('zh-CN').replace(/\//g, '-')}.xlsx`;
      const filePath = `${FileSystem.cacheDirectory}${fileName}`;

      await FileSystem.writeAsStringAsync(filePath, wbout, {
        encoding: FileSystem.EncodingType.Base64,
      });

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(filePath, {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: '导出物料绑定',
        });
        alert.showSuccess(`已生成绑定文件，共 ${exportBindings.length} 条`);
      } else {
        alert.showError('当前设备不支持文件分享，未能导出绑定');
      }
    } catch (error) {
      logger.error('导出失败:', error);
      alert.showError('导出失败，请重试');
    }
  };

  // 导出导入模板
  const handleExportTemplate = async () => {
    try {
      // 模板表头 + 示例数据行
      const headers = ['扫描型号（必填）', '存货编码（必填）', '供应商（可选）', '版本号（可选）', '描述（可选）'];
      const exampleRow = ['示例型号ABC', 'INV001', '供应商A', 'A1\nA2', '这是示例描述'];

      const ws = XLSX.utils.aoa_to_sheet([headers, exampleRow]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '物料绑定模板');

      // 设置列宽
      ws['!cols'] = [{ wch: 20 }, { wch: 20 }, { wch: 15 }, { wch: 30 }, { wch: 30 }];

      const wbout = writeBindingWorkbook(wb, ws);
      const fileName = `物料绑定导入模板.xlsx`;
      const filePath = `${FileSystem.cacheDirectory}${fileName}`;

      await FileSystem.writeAsStringAsync(filePath, wbout, {
        encoding: FileSystem.EncodingType.Base64,
      });

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(filePath, {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: '导出导入模板',
        });
        alert.showSuccess('导入模板文件已生成');
      } else {
        alert.showError('当前设备不支持文件分享，未能导出模板');
      }
    } catch (error) {
      logger.error('导出模板失败:', error);
      alert.showError('导出失败，请重试');
    }
  };

  const runExcelAction = async (action: ExcelAction) => {
    if (excelBusy.current) return;
    excelBusy.current = true;
    setExcelAction(action);
    setDataToolsVisible(false);
    Keyboard.dismiss();
    try {
      const handlers = { import: handleImportFromExcel, export: handleExportToExcel, template: handleExportTemplate };
      await handlers[action]();
    } finally {
      excelBusy.current = false;
      setExcelAction(null);
    }
  };

  // 渲染单个绑定卡片
  const renderBindingCard = useCallback(
    ({ item: binding }: { item: InventoryBinding }) => {
      const isExpanded = expandedBindingIds.has(binding.id);

      return (
        <View style={styles.bindingCard}>
          <TouchableOpacity
            style={styles.bindingHeaderRow}
            activeOpacity={0.86}
            onPress={() => toggleBindingExpanded(binding.id)}
          >
            <Text style={styles.bindingModel} numberOfLines={1} ellipsizeMode="tail">
              {binding.scan_model}
            </Text>
            <MotionChevron expanded={Boolean(isExpanded)} collapsed="down" size={16} color={theme.textMuted} />
          </TouchableOpacity>

          {<MotionCollapse open={Boolean(isExpanded)}>{isExpanded ? (
            <View style={styles.bindingExpandedContent}>
              <View style={styles.bindingMetaRow}>
                <Text style={styles.bindingMetaLabel}>存货编码</Text>
                <Text style={styles.bindingMetaValue} numberOfLines={1} ellipsizeMode="tail">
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
                <Text style={styles.bindingMetaValue} numberOfLines={1} ellipsizeMode="tail">
                  {binding.supplier || '未设置'}
                </Text>
              </View>

              <View style={styles.bindingFooter}>
                <TouchableOpacity
                  style={styles.actionBtn}
                  activeOpacity={0.86}
                  onPress={() => handleOpenModal(binding)}
                >
                  <Text style={styles.actionBtnText}>编辑</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.actionBtnDanger]}
                  activeOpacity={0.86}
                  onPress={() => handleDelete(binding)}
                >
                  <Text style={[styles.actionBtnText, styles.actionBtnTextDanger]}>删除</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}</MotionCollapse>}
        </View>
      );
    },
    [expandedBindingIds, handleDelete, handleOpenModal, styles, theme.textMuted, toggleBindingExpanded]
  );

  const totalPages = useMemo(() => Math.max(1, Math.ceil(totalCount / PAGE_SIZE)), [totalCount]);

  const handleSearchSubmit = useCallback(async () => {
    const nextKeyword = searchInput.trim();
    setSearchKeyword(nextKeyword);
    await loadBindings(1, nextKeyword);
  }, [loadBindings, searchInput]);

  const handleClearSearch = useCallback(async () => {
    setSearchInput('');
    setSearchKeyword('');
    void feedbackClear();
    await loadBindings(1, '');
  }, [loadBindings]);

  const handlePrevPage = useCallback(async () => {
    if (currentPage <= 1) return;
    await loadBindings(currentPage - 1, searchKeyword);
  }, [currentPage, loadBindings, searchKeyword]);

  const handleNextPage = useCallback(async () => {
    if (currentPage >= totalPages) return;
    await loadBindings(currentPage + 1, searchKeyword);
  }, [currentPage, loadBindings, searchKeyword, totalPages]);

  // 空状态组件
  const renderEmptyState = useCallback(
    () => (
      <AppEmptyState
        icon="hash"
        loading={loading}
        title={loading ? '正在读取数据' : searchKeyword ? '未找到匹配数据' : '暂无绑定数据'}
        description={
          loading
            ? '正在加载物料绑定列表'
            : searchKeyword
              ? '请尝试其他型号、存货编码或供应商关键词'
              : '添加型号与存货编码的对应关系'
        }
        style={styles.emptyState}
      />
    ),
    [loading, searchKeyword, styles.emptyState]
  );

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={styles.container}>
        <FlatList
          data={bindings}
          keyExtractor={(item) => item.id}
          renderItem={renderBindingCard}
          extraData={expandedBindingIds}
          ListEmptyComponent={renderEmptyState}
          contentContainerStyle={[
            styles.scrollContent,
            bindings.length === 0 && styles.emptyContainer,
          ]}
          showsVerticalScrollIndicator={false}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={true}
          ListHeaderComponent={
            <>
              <View style={styles.topSection}>
                <View style={styles.toolbarCard}>
                  <UiInput
                    containerStyle={styles.searchBar}
                    active={searchInput.length > 0}
                    leftElement={
                      <>
                        <TouchableOpacity
                          style={styles.backButton}
                          activeOpacity={0.86}
                          onPress={() => router.back()} accessibilityLabel="返回上一页"
                        >
                          <Feather name="arrow-left" size={18} color={theme.textPrimary} />
                        </TouchableOpacity>
                      </>
                    }
                    rightElement={
                      <>
                        {searchInput ? (
                          <TouchableOpacity
                            style={styles.searchIconBtn}
                            activeOpacity={0.86}
                            onPress={() => {
                              void handleClearSearch();
                            }}
                          >
                            <Feather name="x" size={15} color={theme.textMuted} />
                          </TouchableOpacity>
                        ) : null}
                        <TouchableOpacity
                          style={styles.searchSubmitPill}
                          activeOpacity={0.86}
                          onPress={() => {
                            void handleSearchSubmit();
                          }}
                        >
                          <Text style={styles.searchSubmitPillText}>搜索</Text>
                        </TouchableOpacity>
                      </>
                    }
                    style={styles.searchInput}
                    value={searchInput}
                    onChangeText={setSearchInput}
                    placeholder="型号/编码/版本/供应商"
                    placeholderTextColor={theme.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    onSubmitEditing={() => {
                      void handleSearchSubmit();
                    }}
                  />

                  <View style={styles.toolRow}>
                    <View style={styles.toolButtonWrap}>
                      <UiToolbarButton
                        label="新增"
                        icon="plus"
                        compact
                        variant="primary"
                        style={styles.toolButton}
                        onPress={() => handleOpenModal()}
                      />
                    </View>

                    <View style={styles.toolButtonWrap}>
                      <UiToolbarButton
                        label="维护供应商"
                        icon="truck"
                        compact
                        variant="secondary"
                        style={styles.toolButton}
                        onPress={() => { Keyboard.dismiss(); setSupplierModalMode('manage'); }}
                      />
                    </View>

                    <View style={styles.toolButtonWrap}>
                      <UiToolbarButton
                        label="数据工具"
                        icon="more-horizontal"
                        compact
                        variant="secondary"
                        style={styles.toolButton}
                        disabled={excelAction !== null}
                        onPress={() => {
                          if (excelBusy.current) return;
                          Keyboard.dismiss();
                          setDataToolsVisible(true);
                        }}
                      />
                    </View>
                  </View>
                </View>
              </View>

              {/* 列表区域 */}
              <View style={styles.listSection}>
                <Text style={styles.pageSummary}>
                  共 {totalCount} 条 · 第 {currentPage} / {totalPages} 页
                </Text>
              </View>
            </>
          }
          ListFooterComponent={
            totalCount > 0 ? (
              <View style={styles.paginationBar}>
                <AnimatedButton
                  containerStyle={styles.paginationBtnWrap}
                  style={[styles.paginationBtn, currentPage <= 1 && styles.paginationBtnDisabled]}
                  disabled={currentPage <= 1 || loading}
                  onPress={() => {
                    void handlePrevPage();
                  }}
                  activeScale={0.95}
                >
                  <View style={styles.paginationBtnInner}>
                    <Feather
                      name="chevron-left"
                      size={14}
                      color={currentPage <= 1 ? theme.textMuted : theme.textPrimary}
                    />
                    <Text
                      style={[
                        styles.paginationBtnText,
                        currentPage <= 1 && styles.paginationBtnTextDisabled,
                      ]}
                    >
                      上一页
                    </Text>
                  </View>
                </AnimatedButton>

                <View style={styles.paginationInfo}>
                  <Text style={styles.paginationInfoText}>
                    {currentPage} / {totalPages}
                  </Text>
                  <Text style={styles.paginationInfoSubText}>共 {totalCount} 条</Text>
                </View>

                <AnimatedButton
                  containerStyle={styles.paginationBtnWrap}
                  style={[
                    styles.paginationBtn,
                    currentPage >= totalPages && styles.paginationBtnDisabled,
                  ]}
                  disabled={currentPage >= totalPages || loading}
                  onPress={() => {
                    void handleNextPage();
                  }}
                  activeScale={0.95}
                >
                  <View style={styles.paginationBtnInner}>
                    <Text
                      style={[
                        styles.paginationBtnText,
                        currentPage >= totalPages && styles.paginationBtnTextDisabled,
                      ]}
                    >
                      下一页
                    </Text>
                    <Feather
                      name="chevron-right"
                      size={14}
                      color={currentPage >= totalPages ? theme.textMuted : theme.textPrimary}
                    />
                  </View>
                </AnimatedButton>
              </View>
            ) : null
          }
        />
      </View>

      {/* 添加/编辑弹窗 */}
      {<Modal
        visible={Boolean(modalVisible) && (true)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (supplierModalMode) { supplierCloseRef.current?.(); return; }
          if (!saving) setModalVisible(false);
        }}
      >{modalVisible ? <>
        <AppModalViewport style={[styles.modalOverlay, supplierModalMode ? { display: 'none' } : null]}>
          <AppModalCard
            title={editingBinding ? '编辑绑定' : '添加绑定'}
            onClose={saving ? undefined : () => setModalVisible(false)}
            style={styles.modalContent}
            bodyStyle={styles.modalBody}
            size="largeForm"
            stretchBody
            scrollMode="body"
            footer={
              <AppModalActions
                containerStyle={styles.modalActions}
                secondaryLabel="取消"
                onSecondaryPress={() => setModalVisible(false)}
                secondaryDisabled={saving}
                primaryLabel={saving ? '保存中...' : '保存'}
                onPrimaryPress={handleSave}
                primaryDisabled={saving}
              />
            }
          >
            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ flexGrow: 1 }}
              style={styles.bindingFormScroll}
              showsVerticalScrollIndicator
            >
              <AppFormField label="扫描型号" required>
                <TextInput
                  style={styles.input}
                  value={formData.scan_model}
                  onChangeText={(text) => setFormData({ ...formData, scan_model: text })}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="二维码解析后的型号"
                  placeholderTextColor={theme.textMuted}
                />
              </AppFormField>

              <AppFormField label="存货编码" required>
                <TextInput
                  style={styles.input}
                  value={formData.inventory_code}
                  onChangeText={(text) => setFormData({ ...formData, inventory_code: text })}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="ERP系统中的编码"
                  placeholderTextColor={theme.textMuted}
                />
              </AppFormField>

              <AppFormField label="供应商">
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="选择物料供应商"
                  accessibilityValue={{ text: formData.supplier || '未设置' }}
                  style={[styles.input, styles.supplierPicker]}
                  onPress={() => { Keyboard.dismiss(); setSupplierModalMode('select'); }}
                >
                  <Text style={[styles.supplierPickerText, !formData.supplier && styles.supplierPlaceholder]}>
                    {formData.supplier || '请选择供应商（选填）'}
                  </Text>
                  <Feather name="chevron-down" size={18} color={theme.textMuted} />
                </TouchableOpacity>
              </AppFormField>

              <AppFormField label="版本号" hint="填写的版本号满足任意一个即可，按完整版本匹配；全部留空则不区分版本。">
                <View style={styles.versionInputs}>
                  {versionInputs.map((input, index) => (
                    <View key={input.id} style={styles.versionInputRow}>
                      <TextInput
                        style={[styles.input, styles.versionInput]}
                        value={input.value}
                        onChangeText={(value) => setVersionInputs(current => current.map(row => row.id === input.id ? { ...row, value } : row))}
                        accessibilityLabel={`版本号${index + 1}`}
                        editable={!saving}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={index === 0 ? '同型号多版本时填写' : '输入另一个版本号'}
                        placeholderTextColor={theme.textMuted}
                      />
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={index === 0 ? '添加版本号' : `删除版本号${index + 1}`}
                        disabled={saving}
                        style={styles.versionAction}
                        onPress={() => {
                          if (index === 0) {
                            const id = nextVersionInputId.current++;
                            setVersionInputs(current => [...current, { id, value: '' }]);
                          } else {
                            setVersionInputs(current => current.filter(row => row.id !== input.id));
                          }
                        }}
                      >
                        <Feather name={index === 0 ? 'plus' : 'minus'} size={19} color={index === 0 ? theme.primary : theme.textMuted} />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              </AppFormField>

              <AppFormField label="描述" style={styles.formGroupLast}>
                <TextInput
                  style={styles.input}
                  value={formData.description}
                  onChangeText={(text) => setFormData({ ...formData, description: text })}
                  placeholder="备注说明（选填）"
                  placeholderTextColor={theme.textMuted}
                />
              </AppFormField>
            </ScrollView>
          </AppModalCard>
        </AppModalViewport>
        {<SupplierManager
            embedded
            closeRef={supplierCloseRef}
            mode={supplierModalMode || 'manage'}
            value={formData.supplier}
            onSelect={(supplier) => {
              setFormData(current => ({ ...current, supplier }));
              setSupplierModalMode(null);
            }}
            onDeleted={(supplier) => setFormData(current => normalizeBindingMatchKey(current.supplier) === normalizeBindingMatchKey(supplier) ? { ...current, supplier: '' } : current)}
            onClose={() => setSupplierModalMode(null)}
            onAssigned={handleSupplierAssigned}
           visible={Boolean(supplierModalMode)} />}
      </> : null}</Modal>}

      <Modal visible={dataToolsVisible} transparent animationType="fade"
        onRequestClose={() => setDataToolsVisible(false)}>
        <AppModalViewport style={styles.modalOverlay}>
          <AppModalCard
            title="物料绑定数据工具"
            subtitle="绑定表的多个版本号在同一格内换行填写。出入库和盘点单显示实际扫描版本。"
            onClose={() => setDataToolsVisible(false)}
            style={styles.modalContent}
            bodyStyle={styles.dataToolsBody}
            size="auto"
          >
            <UiToolbarButton label="下载导入模板" icon="download" variant="secondary"
              onPress={() => { void runExcelAction('template'); }} />
            <UiToolbarButton label="从 Excel 导入" icon="upload" variant="primary"
              onPress={() => { void runExcelAction('import'); }} />
            <UiToolbarButton label="导出全部绑定" icon="share" variant="secondary"
              onPress={() => { void runExcelAction('export'); }} />
          </AppModalCard>
        </AppModalViewport>
      </Modal>

      {<SupplierManager
          mode={supplierModalMode || 'manage'}
          value={formData.supplier}
          onSelect={(supplier) => {
            setFormData(current => ({ ...current, supplier }));
            setSupplierModalMode(null);
          }}
          onDeleted={(supplier) => setFormData(current => normalizeBindingMatchKey(current.supplier) === normalizeBindingMatchKey(supplier) ? { ...current, supplier: '' } : current)}
          onClose={() => setSupplierModalMode(null)}
          onAssigned={handleSupplierAssigned}
         visible={Boolean(supplierModalMode && !modalVisible)} />}

      {/* 自定义弹窗 */}
      {alert.AlertComponent}
    </Screen>
  );
}
