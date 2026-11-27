import TestRenderer, { act } from 'react-test-renderer';
import { Keyboard, Text } from 'react-native';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalFlowActions, createModalFlow, useModalSteps } from '../AppModalFlow';

jest.mock('@/utils/feedback', () => ({ feedbackCancel: jest.fn(), feedbackConfirm: jest.fn() }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));

function StepsHarness({ onRender }: { onRender: (current: string, previous?: string) => void }) {
  const steps = useModalSteps('home');
  onRender(steps.current, steps.previous);
  return <>
    <Text onPress={() => steps.push('details')}>details</Text>
    <Text onPress={() => steps.push('confirm')}>confirm</Text>
    <Text onPress={steps.pop}>back</Text>
    <Text onPress={steps.reset}>reset</Text>
  </>;
}

it('closes the keyboard before moving back one step, then closes the whole flow from the header', () => {
  const onClose = jest.fn();
  const onPrevious = jest.fn();
  const isKeyboardVisible = jest.spyOn(Keyboard, 'isVisible');
  const dismissKeyboard = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  const flow = createModalFlow({ onClose });

  isKeyboardVisible.mockReturnValue(true);
  act(() => flow.requestBack(onPrevious));
  expect(dismissKeyboard).toHaveBeenCalledTimes(1);
  expect(onPrevious).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  isKeyboardVisible.mockReturnValue(false);
  act(() => flow.requestBack(onPrevious));
  expect(onPrevious).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();

  act(() => flow.headerClose?.());
  expect(onClose).toHaveBeenCalledTimes(1);

  isKeyboardVisible.mockRestore();
  dismissKeyboard.mockRestore();
});

it('blocks header and back actions while a save is busy', () => {
  const onClose = jest.fn();
  const onPrevious = jest.fn();
  const flow = createModalFlow({ onClose, busy: true });

  expect(flow.headerClose).toBeUndefined();
  flow.requestBack(onPrevious);
  expect(onClose).not.toHaveBeenCalled();
  expect(onPrevious).not.toHaveBeenCalled();
});

it('uses the existing footer action component and labels for a one-step return', () => {
  const flow = createModalFlow({ onClose: jest.fn() });
  const onPrevious = jest.fn();
  const element = AppModalFlowActions({ flow, backLabel: '取消', onPrevious });

  expect(element?.type).toBe(AppModalActions);
  expect(element?.props.primaryLabel).toBe('取消');
  element?.props.onPrimaryPress();
  expect(onPrevious).toHaveBeenCalledTimes(1);
  expect(element?.props.secondaryLabel).toBeUndefined();
});

it('returns one step at a time through the modal stack', () => {
  let rendered: Array<string | undefined> = [];
  let root: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<StepsHarness onRender={(current, previous) => { rendered = [current, previous]; }} />);
  });
  const press = (label: string) => root!.root.findAllByType(Text).find(button => button.props.children === label)!.props.onPress();

  act(() => press('details'));
  expect(rendered).toEqual(['details', 'home']);
  act(() => press('confirm'));
  expect(rendered).toEqual(['confirm', 'details']);
  act(() => press('back'));
  expect(rendered).toEqual(['details', 'home']);
  act(() => press('back'));
  expect(rendered).toEqual(['home', undefined]);
  root!.unmount();
});
