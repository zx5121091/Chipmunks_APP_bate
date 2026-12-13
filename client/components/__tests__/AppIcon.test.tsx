import TestRenderer, { act } from 'react-test-renderer';
import Svg, { Path } from 'react-native-svg';
import { Colors } from '@/constants/theme';
import { iconGlyphs } from '@/constants/iconGlyphs';
import { AppIcon, getIconInk } from '../AppIcon';

describe('warehouse icon rendering', () => {
  let root: TestRenderer.ReactTestRenderer;
  beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
  afterEach(async () => { if (root) await act(async () => { root.unmount(); }); });

  it.each(['outboundScan', 'inboundScan', 'inventoryCount', 'stockQuery'] as const)(
    'draws the %s home glyph with separate ink, accent and fill', async name => {
      const ink = getIconInk(Colors.light);
      const color = Colors.light.accent;
      await act(async () => { root = TestRenderer.create(
        <AppIcon name={name} size={36} strokeWidth={1.5} color={color} ink={ink} />,
      ); });
      expect(root.root.findByType(Svg).props).toMatchObject({
        width: 36, height: 36, viewBox: '0 0 24 24', strokeWidth: 1.5, stroke: ink, pointerEvents: 'none',
      });
      const paths = root.root.findAllByType(Path);
      expect(paths).toHaveLength(3);
      expect(paths[0].props).toMatchObject({ fill: color, fillOpacity: 0.16, stroke: 'none' });
      expect(paths[1].props.d).toBe(iconGlyphs[name].outline);
      expect(paths[2].props).toMatchObject({ d: iconGlyphs[name].accent, stroke: color });
    },
  );

  it('keeps a small action monochrome and forwards its label and margins', async () => {
    const ink = getIconInk(Colors.dark);
    expect(ink).toBe(Colors.dark.textPrimary);
    await act(async () => { root = TestRenderer.create(
      <AppIcon name="check-circle" size={14} color="#ffffff" ink={ink} style={{ marginRight: 2 }} accessibilityLabel="匹配通过" />,
    ); });
    expect(root.root.findByType(Svg).props).toMatchObject({
      stroke: '#ffffff', accessibilityLabel: '匹配通过', accessible: true, style: { marginRight: 2 },
    });
    expect(root.root.findAllByType(Path)).toHaveLength(1);
    expect(root.root.findByType(Path).props.d).toContain(iconGlyphs['check-circle'].accent);
  });
});
