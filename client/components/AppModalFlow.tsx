import { useState, type ComponentProps } from 'react';
import { Keyboard } from 'react-native';
import { AppModalActions } from './AppModalActions';

/** In-modal steps only. Business drafts stay with the calling form. */
export function useModalSteps<T>(first: T) {
  const [steps, setSteps] = useState([first]);
  return {
    current: steps[steps.length - 1],
    previous: steps.length > 1 ? steps[steps.length - 2] : undefined,
    push: (step: T) => setSteps(path => path[path.length - 1] === step ? path : [...path, step]),
    pop: () => setSteps(path => path.length > 1 ? path.slice(0, -1) : path),
    reset: () => setSteps([first]),
  };
}

/** Wire headerClose to the card and requestBack to its existing native modal. */
export function createModalFlow({ onClose, busy = false }: {
  onClose: () => void;
  busy?: boolean;
}) {
  const blocked = () => busy;
  const run = (action: () => void) => {
    if (blocked()) return;
    Keyboard.dismiss();
    action();
  };
  const back = (onPrevious?: () => void) => run(onPrevious ?? onClose);
  return {
    busy, back,
    headerClose: busy ? undefined : () => run(onClose),
    requestBack: (onPrevious?: () => void) => {
      if (blocked()) return;
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else back(onPrevious);
    },
  };
}

type Actions = ComponentProps<typeof AppModalActions>;
type FlowActionsProps = Pick<Actions, 'containerStyle' | 'primaryDisabled' | 'primaryVariant'> & {
  flow: ReturnType<typeof createModalFlow>;
  backLabel?: '上一步' | '取消';
  onPrevious?: () => void;
  primary?: { label: string; onPress: () => void };
};

/** Keeps the existing native button tree, dimensions, press feedback and theme. */
export function AppModalFlowActions({ flow, backLabel = '上一步', onPrevious, primary, ...style }: FlowActionsProps) {
  if (!primary && !onPrevious) return null;
  return <AppModalActions {...style}
    primaryLabel={primary?.label ?? backLabel}
    onPrimaryPress={primary?.onPress ?? (() => flow.back(onPrevious))}
    primaryDisabled={flow.busy || style.primaryDisabled}
    secondaryLabel={primary && onPrevious ? backLabel : undefined}
    onSecondaryPress={primary && onPrevious ? () => flow.back(onPrevious) : undefined}
    secondaryDisabled={flow.busy} />;
}
