import TestRenderer, { act } from 'react-test-renderer';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Colors } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useTheme } from '@/hooks/useTheme';
import { UiInput } from '@/components/UiInput';

jest.mock('@/hooks/useTheme', () => ({ useTheme: jest.fn() }));

describe('UiInput', () => {
  let root: TestRenderer.ReactTestRenderer;
  const field = () => root.root.findByType(TextInput);
  const shell = () => StyleSheet.flatten(root.root.findByType(View).props.style);
  beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
  afterEach(async () => { if (root) await act(async () => { root.unmount(); }); });

  it.each(['light', 'dark'] as const)('keeps input geometry and event handlers through focus changes in %s mode', async colorScheme => {
    const theme = Colors[colorScheme];
    jest.mocked(useTheme).mockReturnValue({ theme, isDark: theme.isDark, colorScheme });
    const props = { value: 'abc', onFocus: jest.fn(), onBlur: jest.fn(), onSubmitEditing: jest.fn() };
    await act(async () => { root = TestRenderer.create(<UiInput {...props} />); });
    const original = field();
    expect(shell()).toMatchObject({
      minHeight: 48, borderRadius: UI_REDESIGN_TOKENS.radius.card,
      borderColor: theme.border, backgroundColor: theme.backgroundDefault,
    });
    const event = { nativeEvent: { text: 'abc' } };
    await act(async () => { original.props.onFocus(event); });
    expect(props.onFocus).toHaveBeenCalledWith(event);
    expect(shell().borderColor).toBe(theme.accent);
    await act(async () => { root.update(<UiInput {...props} invalid />); });
    expect(field()).toBe(original);
    expect(shell().borderColor).toBe(theme.error);
    await act(async () => { original.props.onSubmitEditing(event); original.props.onBlur(event); });
    expect(props.onSubmitEditing).toHaveBeenCalledWith(event);
    expect(props.onBlur).toHaveBeenCalledWith(event);
    await act(async () => { root.update(<UiInput {...props} active secureTextEntry editable={false} />); });
    expect(field().props).toMatchObject({ editable: false, secureTextEntry: true, value: 'abc' });
    expect(shell()).toMatchObject({ borderColor: theme.border, backgroundColor: theme.backgroundInset });
  });

  it('retains the native field when search actions change, and keeps long text bounds', async () => {
    jest.mocked(useTheme).mockReturnValue({ theme: Colors.light, isDark: false, colorScheme: 'light' });
    await act(async () => { root = TestRenderer.create(<UiInput leftElement={<Text>搜索</Text>} />); });
    const original = field();
    await act(async () => {
      root.update(<UiInput leftElement={<Text>搜索</Text>} rightElement={<Text>清空</Text>} />);
    });
    expect(field()).toBe(original);
    await act(async () => {
      root.update(<UiInput multiline maxLength={4096} style={{ minHeight: 88, maxHeight: 160 }} />);
    });
    expect(field().props).toMatchObject({ multiline: true, maxLength: 4096 });
    expect(StyleSheet.flatten(field().props.style)).toMatchObject({ minHeight: 88, maxHeight: 160, textAlignVertical: 'top' });
  });
});
