import { useEffect, useRef, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalViewport } from '@/components/AppModalViewport';
import { UiListItem } from '@/components/UiRedesign';
import { useTheme } from '@/hooks/useTheme';
import { formatDateTimeExport } from '@/utils/time';
import type { IsolatedWorkDraft } from '@/utils/workDraftIsolation';
import type { createStyles } from './styles';

type DialogStyles = ReturnType<typeof createStyles>;

export function DraftArchiveDialog({ styles, archives, selectedId, restoring, error, onClose, onSelect, onRestore }: {
  styles: DialogStyles;
  archives: IsolatedWorkDraft[];
  selectedId: string | null;
  restoring: boolean;
  error?: string;
  onClose: () => void;
  onSelect: (id: string) => void;
  onRestore: () => void;
}) {
  const { theme } = useTheme();
  const [contentHeight, setContentHeight] = useState<number>();
  const list = useRef<FlatList<IsolatedWorkDraft>>(null);
  useEffect(() => {
    if (error) list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [error]);
  return <AppModalViewport style={styles.updateModalOverlay}>
    <AppModalCard title="恢复前作业副本" size="list" bodyContentHeight={contentHeight} stretchBody scrollMode="body"
      subtitle="副本不会自动写回业务记录。请先核对单据和实物，再恢复未完成作业。"
      onClose={restoring ? undefined : onClose}
      footer={<AppModalActions primaryLabel={restoring ? '正在恢复' : '恢复副本'}
        onPrimaryPress={onRestore} primaryDisabled={restoring || !selectedId}
        secondaryLabel="稍后" secondaryDisabled={restoring} onSecondaryPress={onClose} />}>
      <FlatList ref={list} testID="restore-work-copy-list" style={styles.modalScrollArea} data={archives}
        ListHeaderComponent={error ? <Text accessibilityRole="alert" style={styles.dialogError}>{error}</Text> : null}
        onContentSizeChange={(_width, height) => setContentHeight(height)}
        scrollEnabled showsVerticalScrollIndicator keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        keyExtractor={item => item.id}
        renderItem={({ item }) => <UiListItem title={formatDateTimeExport(item.createdAt)}
          subtitle={`${item.databaseFileName} · ${new Set([...item.entries, ...item.lateEntries].map(([key]) => key)).size} 项暂存`}
          icon={selectedId === item.id ? 'check-circle' : 'archive'} color={selectedId === item.id ? theme.primary : theme.textMuted}
          onPress={() => { if (!restoring) onSelect(item.id); }} />} />
    </AppModalCard>
  </AppModalViewport>;
}

export type ApkInstallStage = 'checking' | 'downloading' | 'backup' | 'installer';

const apkInstallerStatus = '请在系统安装器中完成安装；取消后可继续安装。';

export function ApkUpdateDialog({ styles, downloading, cachedReady = false, installStage = 'downloading', info, progress, error, onClose, onDownload }: {
  styles: DialogStyles;
  downloading: boolean;
  cachedReady?: boolean;
  installStage?: ApkInstallStage;
  info: { version: string; changelog: string } | null;
  progress: number;
  error?: string;
  onClose: () => void;
  onDownload: () => void;
}) {
  const stageText: Record<ApkInstallStage, string> = {
    checking: '正在核对安装包…',
    downloading: `下载中… ${progress}%`,
    backup: '安装前正在备份最新数据库…',
    installer: apkInstallerStatus,
  };
  const versionInfo = info ? (
    <View style={styles.updateVersionInfo}>
      <Text style={styles.updateVersionLabel}>新版本</Text>
      <Text style={styles.updateVersionText}>V{info.version}</Text>
    </View>
  ) : null;
  const cardStyle = [styles.modalContent, { maxHeight: 360 }];
  const showProgressBar = installStage === 'downloading';

  return <AppModalViewport style={styles.updateModalOverlay}>
    {downloading ? (
      <AppModalCard title="应用更新" style={cardStyle}>
        {versionInfo}
        <View testID="apk-update-progress">
          <View style={[styles.progressBarContainer, !showProgressBar && styles.updateProgressHidden]} aria-hidden={!showProgressBar}>
            {showProgressBar && <View testID="apk-update-progress-fill" style={[styles.progressBar, { width: `${progress}%` }]} />}
          </View>
          <View style={styles.updateProgressStatus}>
            {/* The longest stage message reserves space at the current font scale. */}
            <Text aria-hidden style={[styles.progressText, styles.updateProgressHidden]}>
              {apkInstallerStatus}
            </Text>
            <Text testID="apk-update-stage" style={[styles.progressText, StyleSheet.absoluteFill]}>
              {stageText[installStage]}
            </Text>
          </View>
        </View>
      </AppModalCard>
    ) : (
      <AppModalCard title="发现新版本"
        subtitle={cachedReady ? '安装包已下载，可继续安装；安装前仍会备份最新数据库。'
          : '请确认版本信息与更新内容，再决定是否下载安装。'}
        onClose={onClose} style={cardStyle} bodyStyle={styles.modalBody}
        size="list" stableListHeight stretchBody scrollMode="body"
        footer={<View style={styles.updateModalFooter}>
          <AppModalActions containerStyle={styles.modalActions} secondaryLabel="关闭" onSecondaryPress={onClose}
            primaryLabel={cachedReady ? '继续安装' : '下载更新'} onPrimaryPress={onDownload} />
        </View>}>
        <ScrollView testID="apk-update-changelog" style={styles.modalScrollArea}
          contentContainerStyle={styles.updateModalBodyContent} keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag" showsVerticalScrollIndicator scrollEventThrottle={16}>
          {!!error && <Text accessibilityRole="alert" style={styles.dialogError}>{error}</Text>}
          {info ? <>
            {versionInfo}
            <Text style={styles.updateChangelogTitle}>更新内容</Text>
            <Text style={styles.updateChangelogText}>{info.changelog}</Text>
          </> : null}
        </ScrollView>
      </AppModalCard>
    )}
  </AppModalViewport>;
}
