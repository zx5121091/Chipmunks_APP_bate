import { useCallback, useRef, useState } from 'react';

export type DocumentDetails<Row, Group> = { rows: Row[]; groups: Group[] };

/** Keep expanded history rows in step with the latest successful summary read. */
export function useDocumentDetails<Document, Row, Group>(
  getKey: (item: Document) => string,
  readRows: (item: Document) => Promise<Row[]>,
  groupRows: (rows: Row[]) => Group[],
  onReadFailure: () => void,
) {
  const [detailsByKey, setDetails] = useState<Record<string, DocumentDetails<Row, Group>>>({});
  const detailsRef = useRef(detailsByKey);
  const staleDetails = useRef(new Set<string>());
  const [expandedKeys, setExpanded] = useState(new Set<string>());
  const expandedKeysRef = useRef(expandedKeys);
  const requests = useRef(new Map<string, symbol>());
  const [loadingKeys, setLoading] = useState(new Set<string>());

  const setExpandedKeys = useCallback((keys: Set<string>) => {
    expandedKeysRef.current = keys;
    setExpanded(keys);
  }, []);

  const updateDetails = useCallback((details: Record<string, DocumentDetails<Row, Group>>) => {
    detailsRef.current = details;
    setDetails(details);
  }, []);

  const read = useCallback(async (item: Document, ownsPage: () => boolean) => {
    const key = getKey(item);
    if (requests.current.has(key)) return;
    const request = Symbol();
    const initialLoad = !detailsRef.current[key];
    requests.current.set(key, request);
    if (initialLoad) setLoading(previous => new Set(previous).add(key));
    const isCurrent = () => ownsPage() && requests.current.get(key) === request;
    try {
      const rows = await readRows(item);
      if (isCurrent()) {
        const groups = groupRows(rows);
        staleDetails.current.delete(key);
        updateDetails({ ...detailsRef.current, [key]: { rows, groups } });
      }
    } catch {
      if (!isCurrent()) return;
      if (!initialLoad) staleDetails.current.add(key);
      if (expandedKeysRef.current.has(key)) {
        if (initialLoad) {
          const next = new Set(expandedKeysRef.current);
          next.delete(key);
          setExpandedKeys(next);
        }
        onReadFailure();
      }
    } finally {
      if (isCurrent()) {
        requests.current.delete(key);
        if (initialLoad) {
          setLoading(previous => {
            const next = new Set(previous);
            next.delete(key);
            return next;
          });
        }
      }
    }
  }, [getKey, groupRows, onReadFailure, readRows, setExpandedKeys, updateDetails]);

  const toggle = useCallback((item: Document, ownsPage: () => boolean) => {
    if (!ownsPage()) return;
    const key = getKey(item);
    const next = new Set(expandedKeysRef.current);
    if (next.delete(key)) {
      setExpandedKeys(next);
      return;
    }
    setExpandedKeys(next.add(key));
    if (!detailsRef.current[key] || staleDetails.current.has(key)) void read(item, ownsPage);
  }, [getKey, read, setExpandedKeys]);

  const refreshDetails = useCallback((documents: Document[], ownsPage: () => boolean) => {
    const expanded = expandedKeysRef.current;
    const visible = expanded.size ? documents.filter(item => expanded.has(getKey(item))) : [];
    const visibleKeys = new Set(visible.map(getKey));
    requests.current.clear();
    staleDetails.current.clear();
    setLoading(previous => previous.size ? new Set() : previous);
    const details = detailsRef.current;
    const retained = Object.entries(details).filter(([key]) => visibleKeys.has(key));
    if (retained.length !== Object.keys(details).length) updateDetails(Object.fromEntries(retained));
    if (visibleKeys.size !== expanded.size) setExpandedKeys(visibleKeys);
    for (const item of visible) void read(item, ownsPage);
  }, [getKey, read, setExpandedKeys, updateDetails]);

  const removeCachedRow = useCallback((key: string, matches: (row: Row) => boolean) => {
    const details = detailsRef.current;
    const detail = details[key];
    if (!detail) return;
    // A read started before the deletion could otherwise restore the deleted row.
    requests.current.delete(key);
    staleDetails.current.add(key);
    const rows = detail.rows.filter(row => !matches(row));
    updateDetails({ ...details, [key]: { rows, groups: groupRows(rows) } });
  }, [groupRows, updateDetails]);

  const discardPending = useCallback(() => {
    const next = new Set(expandedKeysRef.current);
    for (const key of requests.current.keys()) {
      if (!detailsRef.current[key]) next.delete(key);
    }
    requests.current.clear();
    setLoading(previous => previous.size ? new Set() : previous);
    if (next.size !== expandedKeysRef.current.size) setExpandedKeys(next);
  }, [setExpandedKeys]);

  return { detailsByKey, expandedKeys, expandedKeysRef, loadingKeys, toggle, refreshDetails, discardPending, removeCachedRow };
}
