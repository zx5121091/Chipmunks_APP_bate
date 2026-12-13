import { memo, useState } from 'react';
import { Text } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppPressable } from '@/components/AppPressable';
import { UiInput } from '@/components/UiRedesign';
import type { Theme } from '@/constants/theme';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import type { createStyles } from './styles';

type Props = {
  styles: ReturnType<typeof createStyles>;
  theme: Theme;
  onSubmit: (searchInput: string) => Promise<void>;
  onClear: () => Promise<void>;
};

export const BindingSearchInput = memo(function BindingSearchInput({ styles, theme, onSubmit, onClear }: Props) {
  const [searchInput, setSearchInput] = useState('');
  const router = useSafeRouter();
  return (
    <UiInput
      containerStyle={styles.searchBar}
      active={searchInput.length > 0}
      leftElement={
        <>
          <AppPressable
            style={styles.backButton}
            activeOpacity={0.86}
            onPress={() => router.back()} accessibilityLabel="返回上一页"
          >
            <AppIcon name="arrow-left" size={18} color={theme.textPrimary} />
          </AppPressable>
        </>
      }
      rightElement={
        <>
          {searchInput ? (
            <AppPressable
              style={styles.searchIconBtn}
              accessibilityLabel="清空物料搜索"
              activeOpacity={0.86}
              onPress={() => {
                setSearchInput('');
                void onClear();
              }}
            >
              <AppIcon name="x" size={15} color={theme.textMuted} />
            </AppPressable>
          ) : null}
          <AppPressable
            style={styles.searchSubmitPill}
            accessibilityLabel="搜索物料绑定"
            activeOpacity={0.86}
            onPress={() => {
              void onSubmit(searchInput);
            }}
          >
            <Text style={styles.searchSubmitPillText}>搜索</Text>
          </AppPressable>
        </>
      }
      value={searchInput}
      onChangeText={setSearchInput}
      placeholder="型号/编码/版本/供应商"
      placeholderTextColor={theme.textMuted}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="search"
      onSubmitEditing={() => {
        void onSubmit(searchInput);
      }}
    />
  );
});
