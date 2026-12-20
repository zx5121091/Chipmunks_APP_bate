import { useCallback, useRef, useState, type RefObject } from 'react';
import { receiptWarning, recordAcceptedDocument, repairAcceptedDocument } from '@/utils/documentSyncReceipt';
import type { ResyncSnapshot } from '@/utils/documentResync';
import { formatSyncErrorMessage, syncExcelToComputer } from '@/utils/excel';
import { feedbackError, feedbackSyncComplete, feedbackWarning } from '@/utils/feedback';
import { loadStoredSyncConfig } from '@/utils/syncConfig';
import type { useToast } from '@/utils/toast';

interface Options<Document, Filter> {
  name: '入库单' | '盘点单';
  getDocumentKey: (item: Document) => string;
  readSnapshot: (item: Document) => Promise<ResyncSnapshot | null>;
  filter: Filter;
  capturePageOwner: (filter: Filter) => () => boolean;
  pageActiveRef: RefObject<boolean>;
  refresh: () => Promise<unknown>;
  showNotice: ReturnType<typeof useToast>['showToast'];
}

/** 同一单据从读取明细到处理回执只允许一笔请求。离页不取消已发送文件的回执记录。 */
export function useDocumentResync<Document, Filter>({
  name, getDocumentKey, readSnapshot, filter, capturePageOwner, pageActiveRef, refresh, showNotice,
}: Options<Document, Filter>) {
  const pending = useRef(new Set<string>());
  const [syncingKeys, setSyncingKeys] = useState<ReadonlySet<string>>(new Set());
  const refreshSyncingKeys = useCallback(() => {
    // 首次聚焦通常没有同步任务，沿用原来的空集合，避免重新渲染整张加载列表。
    const next = new Set(pending.current);
    setSyncingKeys(previous => previous.size === 0 && next.size === 0 ? previous : next);
  }, []);

  const handleResyncDocument = useCallback(async (item: Document) => {
    const key = getDocumentKey(item);
    const ownsPage = capturePageOwner(filter);
    if (!ownsPage() || pending.current.has(key)) return;
    pending.current.add(key);
    refreshSyncingKeys();

    let submitted: ResyncSnapshot | undefined;
    let accepted = false;
    try {
      const snapshot = await readSnapshot(item);
      if (!ownsPage()) return;
      if (!snapshot) {
        showNotice(`该${name}没有可同步明细`, 'warning');
        void feedbackWarning('syncFailed');
        return;
      }
      const { scope, ids, contentVersion } = snapshot;
      // 即使同步助手离线，已接收的同一版文件也只补记状态。
      const repaired = await repairAcceptedDocument(scope, ids, contentVersion);
      if (!ownsPage()) return;
      if (repaired !== 'none') {
        if (repaired === 'saved') {
          accepted = true;
          showNotice('电脑此前已接收文件，本机同步状态已补记', 'success');
          void feedbackSyncComplete();
        } else {
          showNotice(repaired === 'stale' ? receiptWarning(repaired) : '回执待核对，本次未重新发送文件。请稍后重试', 'warning');
          void feedbackWarning('syncNeedsReview');
        }
        if (repaired === 'saved' || repaired === 'stale') await refresh();
        return;
      }

      const saved = await loadStoredSyncConfig();
      if (!ownsPage()) return;
      if (saved.status !== 'ready') {
        if (saved.status === 'invalid') showNotice(saved.message, 'error', '同步配置无效');
        else showNotice('请先在设置中配置电脑同步', 'warning');
        void feedbackWarning('syncFailed');
        return;
      }
      const file = await snapshot.prepareFile(ownsPage);
      if (!file || !ownsPage()) return;
      submitted = snapshot;
      const result = await syncExcelToComputer(
        file.sheets, `/${scope.type}`, saved.config, undefined, undefined, undefined, file.fileName, file.options,
      );
      accepted = result.success;
      if (accepted) {
        const receipt = await recordAcceptedDocument(scope, ids, result.fileName || file.fileName, contentVersion);
        if (!ownsPage()) return;
        if (receipt === 'saved') {
          showNotice(`${name}已重新同步`, 'success');
          void feedbackSyncComplete();
        } else {
          showNotice(receiptWarning(receipt), 'warning');
          void feedbackWarning('syncNeedsReview');
        }
      } else {
        await snapshot.markFailure(result.message).catch(() => {
          // 本机状态写入失败时仍显示实际上传结果，不重复提交或写入。
        });
        if (!ownsPage()) return;
        showNotice(formatSyncErrorMessage(result.message), 'error', '同步失败');
        void feedbackError('syncFailed');
      }
      await refresh();
    } catch (error) {
      if (accepted) {
        if (ownsPage()) {
          showNotice('电脑已接收文件，请重新打开记录页核对本机状态', 'warning');
          void feedbackWarning('syncNeedsReview');
        }
      } else if (!submitted) {
        if (ownsPage()) {
          showNotice('本次未发送文件，请刷新后重试', 'error', `${name}同步准备失败`);
          void feedbackError('syncFailed');
        }
      } else {
        await submitted.markFailure(error instanceof Error ? error.message : String(error)).catch(() => {
          // 业务错误不应被写回失败覆盖。
        });
        if (ownsPage()) {
          showNotice('请检查同步助手', 'error', '重新同步失败');
          void feedbackError('syncFailed');
          await refresh();
        }
      }
    } finally {
      pending.current.delete(key);
      if (pageActiveRef.current) refreshSyncingKeys();
    }
  }, [getDocumentKey, filter, capturePageOwner, name, readSnapshot, pageActiveRef, refresh, refreshSyncingKeys, showNotice]);

  return { handleResyncDocument, syncingKeys, refreshSyncingKeys };
}
