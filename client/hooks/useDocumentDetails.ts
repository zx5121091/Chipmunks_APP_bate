import { useCallback, useRef, useState } from 'react';

/** Keep expanded history rows in step with the latest successful summary read. */
export function useDocumentDetails<Document, Row>(
  getKey: (item: Document) => string,
  readRows: (item: Document) => Promise<Row[]>,
  onReadFailure: () => void,
) {
  const [detailsByKey, setDetails] = useState<Record<string, Row[]>>({});
  const [expandedKeys, setExpanded] = useState(new Set<string>());
  const expandedKeysRef = useRef(expandedKeys);
  const requests = useRef(new Map<string, symbol>());
  const [loadingKeys, setLoading] = useState(new Set<string>());

  const setExpandedKeys = useCallback((keys: Set<string>) => {
    expandedKeysRef.current = keys;
    setExpanded(keys);
  }, []);

  const read = useCallback(async (item: Document, ownsPage: () => boolean) => {
    const key = getKey(item);
    if (requests.current.has(key)) return;
    const request = Symbol();
    requests.current.set(key, request);
    setLoading(new Set(requests.current.keys()));
    const isCurrent = () => ownsPage() && requests.current.get(key) === request;
    try {
      const rows = await readRows(item);
      if (isCurrent()) setDetails(previous => ({ ...previous, [key]: rows }));
    } catch {
      if (isCurrent() && expandedKeysRef.current.has(key)) {
        const next = new Set(expandedKeysRef.current);
        next.delete(key);
        setExpandedKeys(next);
        onReadFailure();
      }
    } finally {
      if (isCurrent()) {
        requests.current.delete(key);
        setLoading(new Set(requests.current.keys()));
      }
    }
  }, [getKey, onReadFailure, readRows, setExpandedKeys]);

  const toggle = useCallback((item: Document, ownsPage: () => boolean) => {
    if (!ownsPage()) return;
    const key = getKey(item);
    const next = new Set(expandedKeysRef.current);
    if (next.delete(key)) {
      setExpandedKeys(next);
      return;
    }
    setExpandedKeys(next.add(key));
    if (!detailsByKey[key]) void read(item, ownsPage);
  }, [detailsByKey, getKey, read, setExpandedKeys]);

  const refreshDetails = useCallback((documents: Document[], ownsPage: () => boolean) => {
    const visible = documents.filter(item => expandedKeysRef.current.has(getKey(item)));
    requests.current.clear();
    setLoading(new Set());
    setDetails({});
    setExpandedKeys(new Set(visible.map(getKey)));
    for (const item of visible) void read(item, ownsPage);
  }, [getKey, read, setExpandedKeys]);

  const discardPending = useCallback(() => {
    const next = new Set(expandedKeysRef.current);
    for (const key of requests.current.keys()) next.delete(key);
    requests.current.clear();
    setLoading(new Set());
    setExpandedKeys(next);
  }, [setExpandedKeys]);

  return { detailsByKey, expandedKeys, expandedKeysRef, loadingKeys, toggle, refreshDetails, discardPending };
}
