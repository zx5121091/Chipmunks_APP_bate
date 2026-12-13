import { CommonActions, TabRouter } from 'expo-router/build/react-navigation/routers';
import { mainTabRouter } from '../mainTabRouter';

const options = {
  routeNames: ['index', 'document-management', 'label-reprint', 'settings'],
  routeParamList: {},
  routeGetIdList: {},
};
const base = TabRouter({ initialRouteName: 'index', backBehavior: 'history' });
const router = { ...base, ...mainTabRouter(base) };
type State = ReturnType<typeof base.getInitialState>;
const back = (state: State) => router.getStateForAction(state, CommonActions.goBack(), options);
const names = (state: State) => state.history.map(item => state.routes.find(route => route.key === item.key)?.name);

it.each(options.routeNames.slice(1))('anchors a direct entry into %s without changing route keys or params', name => {
  const partial = { routes: [{ name, key: 'direct', params: { mode: 'test' } }] };
  const state = router.getRehydratedState(partial, options);
  expect(names(state)).toEqual(['index', name]);
  expect(state.routes[state.index]).toMatchObject(partial.routes[0]);
  const home = back(state);
  expect(home?.index).toBe(0);
  expect(home?.routes).toBe(state.routes);
  expect(back(home as State)).toBeNull();
});

it('repairs an existing Documents-only history on the first back, without needing a new visit', () => {
  const old = base.getRehydratedState({ routes: [{ name: 'document-management' }] }, options);
  expect(base.getStateForAction(old, CommonActions.goBack(), options)).toBeNull();
  expect(back(old)?.index).toBe(0);
  expect(names(old)).toEqual(['document-management']);
});

it('drops entries older than the last Home on restore and on route focus', () => {
  const initial = base.getInitialState(options);
  const [home, documents, labels, settings] = initial.routes;
  const old = { ...initial, index: 3, history: [documents, home, labels, settings].map(
    route => ({ type: 'route' as const, key: route.key }),
  ) };
  const restored = router.getRehydratedState(old, options);
  expect(names(restored)).toEqual(['index', 'label-reprint', 'settings']);
  expect(back(restored)?.index).toBe(2);
  const focused = router.getStateForRouteFocus(restored, home.key);
  expect(names(focused)).toEqual(['index']);
  expect(back(focused)).toBeNull();
  expect(router.getRehydratedState(focused, options)).toBe(focused);
});

it('lets the stack own targeted actions and the navigator finish a partial reset', () => {
  const state = router.getInitialState(options);
  const foreign = { ...CommonActions.navigate('settings'), target: 'other-stack' };
  expect(router.getStateForAction(state, foreign, options)).toBeNull();
  const action = CommonActions.reset({ routes: [{ name: 'settings' }] });
  const reset = router.getStateForAction(state, action, options);
  expect(reset?.stale).not.toBe(false);
  expect(names(router.getRehydratedState(reset!, options))).toEqual(['index', 'settings']);
});
