import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Screen.startTransitionRecursive adds a spacer for AndroidX's refresh spinner.
// Measure can cache its position before Fabric detaches the list during back.
it('appends the Android refresh spacer without moving the spinner at screen removal', () => {
  const screens = dirname(require.resolve('react-native-screens/package.json'));
  const source = readFileSync(join(screens, 'android/src/main/java/com/swmansion/rnscreens/Screen.kt'), 'utf8');
  const branch = source.match(/if \(parent is SwipeRefreshLayout && child is ImageView\) \{([^}]+)\}/)?.[1];
  expect(branch?.replace(/\/\/[^\n]*/g, '').trim()).toBe('it.addView(View(context))');
});
