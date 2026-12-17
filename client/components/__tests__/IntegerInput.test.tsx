import { useState } from 'react';
import { Platform, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { IntegerInput } from '../IntegerInput';

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: jest.requireActual('@/constants/theme').Colors.light }),
}));

describe('IntegerInput', () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });

  afterEach(async () => {
    await act(async () => { renderer?.unmount(); });
    renderer = undefined;
  });

  async function renderInput(maxDigits?: number) {
    const onAcceptedChange = jest.fn();

    function ControlledInput() {
      const [value, setValue] = useState('50');

      return (
        <IntegerInput value={value} maxDigits={maxDigits} onChangeText={(nextValue) => {
          onAcceptedChange(nextValue);
          setValue(nextValue);
        }} />
      );
    }

    await act(async () => { renderer = TestRenderer.create(<ControlledInput />); });
    return { input: renderer!.root.findByType(TextInput), onAcceptedChange };
  }

  it('requests the number pad and accepts ASCII digits and clearing the field', async () => {
    const { input, onAcceptedChange } = await renderInput();
    expect(input.props.keyboardType).toBe('number-pad');
    expect(input.props.showSoftInputOnFocus).toBe(true);

    await act(async () => { input.props.onChangeText('0123456789'); });
    expect(input.props.value).toBe('0123456789');

    await act(async () => { input.props.onChangeText(''); });
    expect(input.props.value).toBe('');
    expect(onAcceptedChange.mock.calls).toEqual([['0123456789'], ['']]);
  });

  it('selects only the previous Android value on focus, never during typing or a delayed layout', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const onFocus = jest.fn();
    const setSelection = jest.fn();
    const render = (value: string) => <IntegerInput value={value} onChangeText={jest.fn()} selectTextOnFocus onFocus={onFocus} />;
    const input = () => renderer!.root.findByType(TextInput);
    const focus = (focused = true) => input().props.onFocus({ currentTarget: { isFocused: () => focused, setSelection } });
    try {
      await act(async () => { renderer = TestRenderer.create(render('250')); });
      expect(input().props.selectTextOnFocus).toBe(false);
      focus();
      expect(setSelection).toHaveBeenCalledWith(0, 3);
      await act(async () => { renderer!.update(render('8')); });
      expect(input().props.selectTextOnFocus).toBe(false);
      expect(setSelection).toHaveBeenCalledTimes(1);
      focus(false);
      expect(setSelection).toHaveBeenCalledTimes(1);
      focus();
      expect(setSelection).toHaveBeenLastCalledWith(0, 1);
      await act(async () => { renderer!.update(render('')); });
      focus();
      expect(setSelection).toHaveBeenCalledTimes(2);
      expect(onFocus).toHaveBeenCalledTimes(4);
    } finally { os.restore(); }
  });

  it.each(['ios', 'web'] as const)('keeps the original select-on-focus behavior on %s', async platform => {
    const os = jest.replaceProperty(Platform, 'OS', platform);
    const onFocus = jest.fn();
    try {
      await act(async () => {
        renderer = TestRenderer.create(<IntegerInput value="120" selectTextOnFocus onChangeText={jest.fn()} onFocus={onFocus} />);
      });
      expect(renderer!.root.findByType(TextInput).props).toMatchObject({ selectTextOnFocus: true, onFocus });
    } finally { os.restore(); }
  });

  it('keeps the previous value when an edit contains a non-ASCII-digit character', async () => {
    const { input, onAcceptedChange } = await renderInput();
    const rejectedChanges = ['一二一三', '12A3', '12a3', '１２３', '12.3', '-12', '12 13', ' 1213', '1213\n'];

    for (const value of rejectedChanges) {
      await act(async () => { input.props.onChangeText(value); });
      expect(input.props.value).toBe('50');
    }
    expect(onAcceptedChange).not.toHaveBeenCalled();
  });

  it('checks the entire edit before limiting the length of a port number', async () => {
    const { input, onAcceptedChange } = await renderInput(5);
    expect(input.props.maxLength).toBeUndefined();

    await act(async () => { input.props.onChangeText('12345A'); });
    expect(input.props.value).toBe('50');
    expect(onAcceptedChange).not.toHaveBeenCalled();

    await act(async () => { input.props.onChangeText('123456'); });
    expect(input.props.value).toBe('12345');
    expect(onAcceptedChange).toHaveBeenCalledWith('12345');
  });
});
