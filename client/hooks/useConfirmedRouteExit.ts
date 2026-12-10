import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigation } from 'expo-router';
import { usePreventRemove, type NavigationAction } from 'expo-router/react-navigation';

/** Replay the original native action only after its removal guard has been released. */
export function useConfirmedRouteExit(
  enabled: boolean,
  requestExit: (proceed: () => void) => void,
) {
  const navigation = useNavigation();
  const [approvedAction, setApprovedAction] = useState<NavigationAction | null>(null);
  const pendingAction = useRef<NavigationAction | null>(null);
  const latestRequest = useRef(0);
  const request = useCallback((action: NavigationAction) => {
    if (pendingAction.current) return;
    const requestId = ++latestRequest.current;
    let used = false;
    requestExit(() => {
      if (used || requestId !== latestRequest.current || pendingAction.current) return;
      used = true;
      pendingAction.current = action;
      setApprovedAction(action);
    });
  }, [requestExit]);
  usePreventRemove(enabled && !approvedAction, ({ data }) => request(data.action));
  useEffect(() => {
    if (!approvedAction || pendingAction.current !== approvedAction) return;
    try {
      navigation.dispatch(approvedAction);
    } finally {
      // dispatch synchronously visits all parent guards. A refused action leaves
      // this route mounted and the next render must protect it again.
      pendingAction.current = null;
      setApprovedAction(null);
    }
  }, [approvedAction, navigation]);
  // Page buttons and hardware back use the same direct navigation dispatch as
  // an intercepted gesture. Expo router.back() queues a second, unapproved action.
  return useCallback(() => request({ type: 'GO_BACK' }), [request]);
}
