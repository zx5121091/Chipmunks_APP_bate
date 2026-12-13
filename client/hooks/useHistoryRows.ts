import { useCallback, useMemo, useState } from 'react';
import type { DocumentDetails } from '@/hooks/useDocumentDetails';

export type HistoryDetailGroup<Row> = {
  key: string;
  inventoryCode: string;
  model: string;
  version: string;
  records: Row[];
  totalQuantity: number;
};

export function useHistoryGroupExpansion() {
  const [expandedDetailGroupKeys, setExpandedDetailGroupKeys] = useState<Set<string>>(new Set());
  const toggleDetailGroup = useCallback((key: string) => {
    setExpandedDetailGroupKeys(previous => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  return { expandedDetailGroupKeys, setExpandedDetailGroupKeys, toggleDetailGroup };
}

export type HistoryDetailRow<Document, Group, Record> =
  | { kind: 'group'; key: string; document: Document; group: Group; groupKey: string; expanded: boolean; lastInDocument: boolean }
  | { kind: 'record'; key: string; document: Document; record: Record; firstInGroup: boolean; lastInGroup: boolean; lastInDocument: boolean };

export function useHistoryRows<Document, Record extends { id: string }, Group extends HistoryDetailGroup<Record>>({
  documents, detailsByKey, expandedKeys, expandedGroupKeys, getDocumentKey,
}: {
  documents: Document[];
  detailsByKey: { [key: string]: DocumentDetails<Record, Group> };
  expandedKeys: ReadonlySet<string>;
  expandedGroupKeys: ReadonlySet<string>;
  getDocumentKey: (document: Document) => string;
}) {
  return useMemo(() => {
    const continuedDocumentKeys = new Set<string>();
    for (const key of expandedKeys) {
      if (detailsByKey[key]?.groups.length) continuedDocumentKeys.add(key);
    }
    if (!continuedDocumentKeys.size) return { rows: documents, continuedDocumentKeys };

    const rows: (Document | HistoryDetailRow<Document, Group, Record>)[] = [];
    for (const document of documents) {
      rows.push(document);
      const documentKey = getDocumentKey(document);
      if (!continuedDocumentKeys.has(documentKey)) continue;
      const groups = detailsByKey[documentKey].groups;
      groups.forEach((group, groupIndex) => {
        const groupKey = `${documentKey}::${group.key}`;
        const expanded = expandedGroupKeys.has(groupKey) && group.records.length > 0;
        const lastGroup = groupIndex === groups.length - 1;
        rows.push({ kind: 'group', key: `group:${groupKey}`, document, group, groupKey, expanded,
          lastInDocument: lastGroup && !expanded });
        if (!expanded) return;

        group.records.forEach((record, index) => {
          const lastInGroup = index === group.records.length - 1;
          rows.push({ kind: 'record', key: `record:${groupKey}::${record.id}`, document, record,
            firstInGroup: index === 0, lastInGroup, lastInDocument: lastGroup && lastInGroup });
        });
      });
    }
    return { rows, continuedDocumentKeys };
  }, [documents, detailsByKey, expandedKeys, expandedGroupKeys, getDocumentKey]);
}
