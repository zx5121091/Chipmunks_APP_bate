import TestRenderer, { act } from 'react-test-renderer';
import { Button } from 'react-native';
import { useConfirmedRouteExit } from '../useConfirmedRouteExit';

let mockBlocked = false;
let mockRemove: (event: { data: { action: { type: string } } }) => void;
const mockDispatch = jest.fn();
const mockNavigation = { dispatch: mockDispatch };
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
jest.mock('expo-router/react-navigation', () => ({
  usePreventRemove: (enabled: boolean, callback: typeof mockRemove) => {
    mockBlocked = enabled;
    mockRemove = callback;
  },
}));
function Harness({ request }: { request: (proceed: () => void) => void }) {
  const back = useConfirmedRouteExit(true, request);
  return <Button title="返回" onPress={back} />;
}
let root: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  mockDispatch.mockImplementation(() => { expect(mockBlocked).toBe(false); });
});
afterEach(async () => { await act(async () => root.unmount()); });
it('keeps the native action blocked while work is busy or the user cancels', async () => {
  const request = jest.fn();
  await act(async () => { root = TestRenderer.create(<Harness request={request} />); });
  await act(async () => { mockRemove({ data: { action: { type: 'POP' } } }); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(mockBlocked).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled();
});
it('replays the exact native action after confirmation and after disabling protection', async () => {
  let confirm!: () => void;
  const request = (proceed: () => void) => { confirm = proceed; };
  const action = { type: 'POP', payload: { count: 1 }, target: 'original-stack' };
  await act(async () => { root = TestRenderer.create(<Harness request={request} />); });
  await act(async () => { mockRemove({ data: { action } }); });
  expect(mockDispatch).not.toHaveBeenCalled();
  await act(async () => { confirm(); });
  expect(mockDispatch).toHaveBeenCalledTimes(1);
  expect(mockDispatch).toHaveBeenCalledWith(action);
  // If a parent refuses the action, the remaining screen is protected again.
  expect(mockBlocked).toBe(true);
});

it('dispatches only the most recent approval once, and accepts a new back request if still mounted', async () => {
  const request = jest.fn<void, [() => void]>();
  await act(async () => { root = TestRenderer.create(<Harness request={request} />); });
  const back = () => root.root.findByType(Button).props.onPress();
  await act(async () => { back(); });
  const obsolete = request.mock.calls[0][0];
  const action = { type: 'POP', payload: { count: 2 }, target: 'parent-stack' };
  await act(async () => { mockRemove({ data: { action } }); });
  const confirm = request.mock.calls[1][0];
  await act(async () => { obsolete(); confirm(); confirm(); back(); });
  expect(mockDispatch.mock.calls).toEqual([[action]]);
  expect(mockBlocked).toBe(true);
  await act(async () => { back(); });
  await act(async () => { request.mock.calls[2][0](); });
  expect(mockDispatch.mock.calls).toEqual([[action], [{ type: 'GO_BACK' }]]);
});
